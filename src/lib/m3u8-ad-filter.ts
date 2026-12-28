/* 增强去广告过滤算法（纯函数，无 eval，可在 Worker / 浏览器共用）
   - 关键字命中：直接丢分段
   - 广告标记注释（如 "# ppvod-ad-injected v1"）：标记其后的下一个 DISCONTINUITY 块整块丢弃
   - 异质块识别：跨主机/跨目录/跨加密/时长均匀/CUE-OUT 广告块；跨主机同路径视为 CDN 轮换不删
   - 安全阀：若剔除后剩余不足 50%，回滚所有软判定
   签名与原 filterAdsFromM3U8(type, m3u8Content) 一致。 */

const AD_KEYWORDS = [
  'sponsor', '/ad/', '/ads/', 'advert', 'advertisement', '/adjump', 'redtraffic',
  'adobserv', 'ad.mp4', 'ads.mp4', '_ad_', '/ad0', 'adstream', '/adserv', 'adserver',
  '/adx/', '/ssp/', '/adg/', '/adapi', 'doubleclick', 'googlesyndication',
  'miaozhen', 'umeng', 'commercial', 'promotion', 'guanggao', '/tui/', 'tracking',
];

const AD_MARKERS = ['ad-injected', 'ppvod-ad', 'ad-inject', 'adstag', 'adv-block', 'insert-ad'];

// 片头硬贴片：广告烧在正片前几秒的分段里、每段时长又和正片一致（无法从 m3u8 统计区分），
// 只能按播放源 key 配「开头删几秒」。数值只写实测过的源，改源后重测再加。
//   baidu ：0~7 段顶部字幕「本节目由【皇冠现金网 1802.com】…」+ 台标，16s 起是正片
//   dzzy  ：0~4 段「2026世界杯官方指定投注网站【皇冠现金网 992026.com】」，15s 起是正片
//   wujin ：0~9 段底部「本片由 txh559.com 千万广告费赞助 主营：足球 篮球 棋牌…」，20s 起是正片
const HEAD_AD_SECONDS: Record<string, number> = {
  baidu: 16,
  dzzy: 15,
  wujin: 19,
  // 红牛族（红牛/金鹰/光速/红牛2 共用同一上游）：片头 0~20s 为
  // 「本片由 69850.com 赞助播出 主营：棋牌 体育 真人娱乐 电子 捕鱼」赌博贴片。
  hongniu: 20,
  hongniu2: 20,
  jinying: 20,
  guangsu: 20,
};

function isAdUrl(u: string): boolean {
  if (!u) return false;
  const lu = u.toLowerCase();
  for (const k of AD_KEYWORDS) {
    if (lu.includes(k)) return true;
  }
  return false;
}

function isMarkerComment(line: string): boolean {
  const ll = line.toLowerCase();
  return AD_MARKERS.some((m) => ll.includes(m));
}

function dirOf(u: string): string {
  const s = (u || '').split('#')[0].split('?')[0];
  const i = s.lastIndexOf('/');
  return i > 0 ? s.slice(0, i) : '.';
}

// 取路径末 4 级目录作为内容家族签名（忽略主机，兼容 CDN 轮换）
function pathDirOf(u: string): string {
  let s = (u || '').split('#')[0].split('?')[0];
  const m = /^https?:\/\/[^/]+(\/.*)$/i.exec(s);
  if (m) s = m[1];
  const i = s.lastIndexOf('/');
  const dir = i > 0 ? s.slice(0, i) : '.';
  const parts = dir.split('/').filter((x) => x !== '');
  return parts.slice(-4).join('/') || '.';
}

interface Seg {
  extIdx: number;
  url: string;
  dur: number;
  keyed: boolean;
  drop: boolean;
  cue: boolean;
}

interface Block {
  lines: string[];
  segs: Seg[];
  marker: boolean;
  keyed: boolean;
}

interface Signature {
  dir: string;
  dirShare: number;
  pathDir: string;
  pathShare: number;
  uniformShare: number;
  keyed: boolean;
  cueShare: number;
}

export function filterAdsFromM3U8Smart(type: string, m3u8Content: string): string {
  if (!m3u8Content) return '';

  const lines = m3u8Content.split('\n');
  const blocks: Block[] = [];
  let cur: Block = { lines: [], segs: [], marker: false, keyed: false };
  let pendingKey = false;
  let pendingMarker = false;
  let segmentsTotal = 0;
  let inCueOut = false;
  let cueOutSeen = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (
      trimmed.indexOf('#EXT-X-DISCONTINUITY') === 0 &&
      trimmed.indexOf('#EXT-X-DISCONTINUITY-SEQUENCE') !== 0
    ) {
      blocks.push(cur);
      cur = { lines: [], segs: [], marker: pendingMarker, keyed: false };
      pendingMarker = false;
      continue;
    }

    if (trimmed.indexOf('#EXT-X-CUE-OUT') === 0) {
      inCueOut = true;
      cueOutSeen = true;
      cur.lines.push(line);
      continue;
    }
    if (trimmed.indexOf('#EXT-X-CUE-IN') === 0) {
      inCueOut = false;
      cur.lines.push(line);
      continue;
    }

    if (trimmed.indexOf('#') === 0 && isMarkerComment(trimmed)) {
      pendingMarker = true;
      continue;
    }

    if (trimmed.indexOf('#EXT-X-KEY') === 0 && /AES-128|SAMPLE-AES/i.test(trimmed)) {
      pendingKey = true;
      cur.keyed = true;
    }

    if (trimmed.indexOf('#EXTINF:') === 0) {
      let j = i + 1;
      while (j < lines.length && lines[j].trim().indexOf('#') === 0) j++;
      if (j >= lines.length) {
        cur.lines.push(line);
        continue;
      }
      const url = lines[j].trim();
      const dur = parseFloat((trimmed.split(':')[1] || '0').split(',')[0]) || 0;
      const seg: Seg = {
        extIdx: cur.lines.length,
        url,
        dur,
        keyed: pendingKey,
        drop: isAdUrl(url),
        cue: inCueOut,
      };
      cur.lines.push(line);
      cur.lines.push(url);
      cur.segs.push(seg);
      segmentsTotal++;
      i = j;
      pendingKey = false;
      continue;
    }

    cur.lines.push(line);
  }
  blocks.push(cur);
  if (segmentsTotal === 0) return m3u8Content;

  // 全局段时长中位数（用于识别时长异常的片头贴片广告）
  const allDurs: number[] = [];
  for (const b of blocks) for (const s of b.segs) if (s.dur > 0) allDurs.push(s.dur);
  allDurs.sort((a, b) => a - b);
  const med = allDurs.length ? allDurs[allDurs.length >> 1] : 0;

  let maxN = 0;
  for (const b of blocks) if (b.segs.length > maxN) maxN = b.segs.length;
  let dominantIdx = 0;
  for (let b2 = 1; b2 < blocks.length; b2++) {
    if (blocks[b2].segs.length > blocks[dominantIdx].segs.length) dominantIdx = b2;
  }

  const softDrops: Seg[] = [];

  // 0) 片头贴片广告：播放列表开头连续若干段时长远大于中位时长
  //    （例如红牛族 10.42s + 5.96s，而正片段中位 2.25s），且播放列表基本没有断点（<=2 块）
  //    → 判为片头贴片，删掉开头这几段（广告在分段内部，断点块规则识别不到）。
  const nonEmptyCount = blocks.reduce((a, b) => a + (b.segs.length > 0 ? 1 : 0), 0);
  const firstBlock = blocks.find((b) => b.segs.length > 0);
  if (firstBlock && med > 0 && nonEmptyCount <= 2) {
    const fsegs = firstBlock.segs;
    if (fsegs.length >= 4 && fsegs[0].dur >= Math.max(6, med * 2.2)) {
      let k = 0;
      while (k < fsegs.length - 1 && fsegs[k].dur >= med * 1.8) k++;
      if (k >= 1 && k <= Math.max(3, Math.floor(fsegs.length * 0.1))) {
        for (let x = 0; x < k; x++) {
          if (!fsegs[x].drop) {
            fsegs[x].drop = true;
            softDrops.push(fsegs[x]);
          }
        }
      }
    }
  }

  // 0b) 稀疏小断点广告块：整表以单个主块为主（>=50% 段数），零星（<=3 块）且很小
  //     （<=6 段、总时长 <=30s、段数占比 <=10%）的断点块是广告插播
  //     （如优质/非凡资源的 4~5 段 098098/701701 广告块）。
  //     断点很多的小块（西瓜/电影天堂/如意等把正片切碎）不满足 <=3 块，不会被误删。
  const smallBlocks: Block[] = [];
  for (let bi = 0; bi < blocks.length; bi++) {
    const blk = blocks[bi];
    if (bi === dominantIdx || blk.segs.length === 0 || blk.marker) continue;
    if (blk.segs.length > 10) continue;
    let sum = 0;
    for (const s of blk.segs) sum += s.dur;
    if (sum <= 45) smallBlocks.push(blk);
  }
  let smallSegN = 0;
  for (const b of smallBlocks) smallSegN += b.segs.length;
  let bigSegN = 0;
  for (const b of blocks) if (b.segs.length >= 20) bigSegN += b.segs.length;
  if (
    smallBlocks.length > 0 &&
    smallBlocks.length <= 4 &&
    smallSegN <= segmentsTotal * 0.1 &&
    bigSegN >= segmentsTotal * 0.8
  ) {
    for (const blk of smallBlocks) {
      for (const s of blk.segs) {
        if (!s.drop) {
          s.drop = true;
          softDrops.push(s);
        }
      }
    }
  }

  // 0b2) 重复广告块：同一时长序列（四舍五入到 0.5s）的小块出现 >=2 次，
  //      且这些块合计 <=10% 分段、正片大块仍占 >=70%，判定为反复插播的广告。
  //      典型：量子资源 7 段 25.8s、森林资源 9 段 25.8s、优质/360 的 4 段 16s 广告。
  //      森林/量子这类源正片常被切成多段大块，旧规则「最大块 >=50%」会失效。
  const repeatGroups = new Map<string, Block[]>();
  for (let bi = 0; bi < blocks.length; bi++) {
    const blk = blocks[bi];
    if (blk.segs.length === 0 || blk.segs.length > 12 || blk.marker) continue;
    let sum = 0;
    for (const s of blk.segs) sum += s.dur;
    if (sum > 60) continue;
    const sig = blk.segs
      .map((s) => Math.round(s.dur * 2))
      .join(',');
    const arr = repeatGroups.get(sig) || [];
    arr.push(blk);
    repeatGroups.set(sig, arr);
  }
  repeatGroups.forEach((sameBlocks) => {
    if (sameBlocks.length < 2) return;
    let n = 0;
    for (const b of sameBlocks) n += b.segs.length;
    if (n > segmentsTotal * 0.1) return;
    if (bigSegN < segmentsTotal * 0.7) return;
    for (const b of sameBlocks) {
      for (const s of b.segs) {
        if (!s.drop) {
          s.drop = true;
          softDrops.push(s);
        }
      }
    }
  });

  // 0c) 片头硬贴片（按源配置，按秒累计）：广告烧在开头几秒画面里、段时长与正片一致，
  //     统计上分不出来，只能按实测秒数吃掉开头累计时长（跨集段长略变也能对得上）。
  const headSec = HEAD_AD_SECONDS[type] || 0;
  if (headSec > 0) {
    let acc = 0;
    for (const blk of blocks) {
      for (const s of blk.segs) {
        if (acc >= headSec) break;
        if (!s.drop) {
          s.drop = true;
          softDrops.push(s);
        }
        acc += s.dur;
      }
      if (acc >= headSec) break;
    }
  }

  // 0d) 跨断点连片广告：正常切片一块 >=5 段；若某块 <4 段且紧邻块也 <4 段、
  //     两块合计 5 段左右，是「广告被切到两个小断点块」（西瓜/电影天堂实测：
  //     blk 3 段 + blk 2 段 = 5 段 20s 的 澳门新葡京 818818.com / 884466.com 广告）。
  //     只收「小块后面紧跟另一小块」这一种组合，正常 5/10/15/20 段的正片块不受影响。
  for (let bi = 1; bi < blocks.length - 1; bi++) {
    const curB = blocks[bi];
    const nextB = blocks[bi + 1];
    if (curB.marker) continue;
    if (curB.segs.length === 0 || curB.segs.length >= 4) continue;
    if (nextB.segs.length === 0 || nextB.segs.length >= 4) continue;
    const pairN = curB.segs.length + nextB.segs.length;
    if (pairN < 4 || pairN > 6) continue;
    // 必须整表有大量常规块（>=8 块），排除 3 块结构的普通源
    if (blocks.length < 8) continue;
    for (const s of curB.segs) {
      if (!s.drop) {
        s.drop = true;
        softDrops.push(s);
      }
    }
    for (const s of nextB.segs) {
      if (!s.drop) {
        s.drop = true;
        softDrops.push(s);
      }
    }
    bi++; // 跳过已配对的下一块
  }

  // 1) 标记块整块丢弃（不删最大块，防误判正片）
  for (const blk of blocks) {
    if (!blk.marker) continue;
    if (blk.segs.length >= maxN && blocks.length > 1) continue;
    for (const s of blk.segs) s.drop = true;
  }

  // 2) 异质块识别（软判定可回滚）
  const signatures: Signature[] = blocks.map((b) => {
    const dirc: Record<string, number> = {};
    for (const s of b.segs) {
      const d = dirOf(s.url);
      dirc[d] = (dirc[d] || 0) + 1;
    }
    let topDir = '.';
    let topN = 0;
    for (const d2 in dirc) {
      if (dirc[d2] > topN) {
        topN = dirc[d2];
        topDir = d2;
      }
    }
    const durc: Record<string, number> = {};
    for (const s of b.segs) {
      const key = String(Math.round(s.dur * 20) / 20);
      durc[key] = (durc[key] || 0) + 1;
    }
    let topDurN = 0;
    for (const k3 in durc) {
      if (durc[k3] > topDurN) topDurN = durc[k3];
    }
    const pc: Record<string, number> = {};
    for (const s of b.segs) {
      const pd = pathDirOf(s.url);
      pc[pd] = (pc[pd] || 0) + 1;
    }
    let topPath = '.';
    let topPathN = 0;
    for (const p2 in pc) {
      if (pc[p2] > topPathN) {
        topPathN = pc[p2];
        topPath = p2;
      }
    }
    let cueN = 0;
    for (const s of b.segs) if (s.cue) cueN++;
    const n = b.segs.length;
    return {
      dir: topDir,
      dirShare: n ? topN / n : 0,
      pathDir: topPath,
      pathShare: n ? topPathN / n : 0,
      uniformShare: n ? topDurN / n : 0,
      keyed: b.keyed,
      cueShare: n ? cueN / n : 0,
    };
  });

  const dom = signatures[dominantIdx];
  const dropLimit = Math.max(4, Math.floor(segmentsTotal * 0.35));

  for (let b3 = 0; b3 < blocks.length; b3++) {
    const blk = blocks[b3];
    const sig = signatures[b3];
    if (blk.segs.length === 0) continue;
    if (blk.marker) continue;
    if (b3 === dominantIdx) continue;
    if (blk.segs.length > dropLimit) continue;

    const isUniform = sig.uniformShare >= 0.8 && blk.segs.length >= 3;
    const diffDir = sig.dir !== dom.dir;
    const diffKey = sig.keyed !== dom.keyed;
    const samePath = sig.pathDir === dom.pathDir && sig.pathShare >= 0.8;
    const cdnRotation = diffDir && samePath && !diffKey;
    const isCueAd = cueOutSeen && sig.cueShare >= 0.8;
    if ((diffDir && !cdnRotation) || diffKey || isCueAd || (isUniform && sig.dirShare < 0.8 && !samePath)) {
      for (const s of blk.segs) {
        if (!s.drop) {
          s.drop = true;
          softDrops.push(s);
        }
      }
    }
  }

  // 3) 安全阀：剩余不足 50% 回滚软判定
  let keptAfter = 0;
  for (const b of blocks) for (const s of b.segs) if (!s.drop) keptAfter++;
  if (keptAfter < segmentsTotal * 0.5 && softDrops.length > 0) {
    for (const s of softDrops) s.drop = false;
  }

  // 4) 重建播放列表
  const out: string[] = [];
  for (const block of blocks) {
    if (block.segs.length === 0) {
      for (const l of block.lines) out.push(l);
      continue;
    }
    const dropSet: Record<number, boolean> = {};
    for (const s of block.segs) {
      if (s.drop) {
        dropSet[s.extIdx] = true;
        dropSet[s.extIdx + 1] = true;
      }
    }
    const allDropped = block.segs.every((s) => s.drop);
    if (allDropped) {
      for (let h2 = 0; h2 < block.lines.length; h2++) {
        const l2 = block.lines[h2].trim();
        if (l2.indexOf('#EXT-X-KEY') === 0) continue;
        if (l2.indexOf('#EXT-X-CUE-OUT') === 0 || l2.indexOf('#EXT-X-CUE-IN') === 0) continue;
        if (l2.indexOf('#EXTINF') === 0) {
          h2++;
          continue;
        }
        out.push(block.lines[h2]);
      }
      continue;
    }
    for (let l3 = 0; l3 < block.lines.length; l3++) {
      if (dropSet[l3]) continue;
      out.push(block.lines[l3]);
    }
  }
  return out.join('\n');
}
