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

export function filterAdsFromM3U8Smart(_type: string, m3u8Content: string): string {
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

  // 1) 标记块整块丢弃（不删最大块，防误判正片）
  let maxN = 0;
  for (const b of blocks) if (b.segs.length > maxN) maxN = b.segs.length;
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

  let dominantIdx = 0;
  for (let b2 = 1; b2 < blocks.length; b2++) {
    if (blocks[b2].segs.length > blocks[dominantIdx].segs.length) dominantIdx = b2;
  }
  const dom = signatures[dominantIdx];
  const dropLimit = Math.max(4, Math.floor(segmentsTotal * 0.35));
  const softDrops: Seg[] = [];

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
