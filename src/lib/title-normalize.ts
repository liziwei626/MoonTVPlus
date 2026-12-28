/* 搜索标题归一化：把不同源对同一部影视的命名差异折叠成同一个 key。
 *
 * 解决的实际问题：不同采集源对同一部剧常写成
 *   「庆余年 第二季」「庆余年第二季」「庆余年2」「庆余年 Season 2」
 * 或繁体「慶餘年 第二季」、带装饰「庆余年第二季 全集」「庆余年(2024) 高清」，
 * 以前按原始标题分组会出现两张实际相同的卡片。
 *
 * 规则只做「确定等价」的折叠，不做模糊相似度，避免把不同作品误合并：
 *  - 繁 → 简（内置紧凑字符映射，不引入 opencc 大字典）
 *  - 全角/半角、大小写、标点、空格统一
 *  - 第X季/部/辑、Season X、Sx、罗马数字 → #N（第 1 季折叠回裸标题）
 *  - 末尾 1~2 位数字 → #N（「庆余年2」≡「庆余年 第二季」）
 *  - 去掉年份、画质、语言、集数等装饰词（仅括号内或独立装饰词）
 */
import { toSimplifiedChars } from './title-t2s';

const CN_NUM: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  十一: 11,
  十二: 12,
  十三: 13,
  十四: 14,
  十五: 15,
  十六: 16,
  十七: 17,
  十八: 18,
  十九: 19,
  二十: 20,
};

const ROMAN_UNICODE: Record<string, number> = {
  'Ⅰ': 1,
  'Ⅱ': 2,
  'Ⅲ': 3,
  'Ⅳ': 4,
  'Ⅴ': 5,
  'Ⅵ': 6,
  'Ⅶ': 7,
  'Ⅷ': 8,
  'Ⅸ': 9,
  'Ⅹ': 10,
};

const ROMAN_WORDS: Record<string, number> = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
  x: 10,
};

function seasonNumber(raw: string): number | null {
  const s = raw.trim();
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (CN_NUM[s] !== undefined) return CN_NUM[s];
  const lower = s.toLowerCase();
  if (ROMAN_WORDS[lower] !== undefined) return ROMAN_WORDS[lower];
  return null;
}

// 装饰词：年份单独处理；这里只列几乎不会出现在片名里的修饰
const DECORATION_RE =
  /(全集|完结|已完结|连载中?|更新至第?\d+集?|全\d+集|共\d+集|高清|超清|蓝光|4k|1080p|720p|hdr|国语版?|粤语版?|普通话|中字|中文字幕|中英字幕|双语|未删减|无删减|完整版|电影版|电视剧|剧集|动画版?|动漫|纪录片|综艺|tv版|bd|web-dl|抢先版|枪版|清晰版|免费|在线观看|热播|独播|简体|繁体|珍藏版|修复版)/gi;

// 括号内出现这些内容时，整个括号视为装饰
const BRACKET_DECORATION_RE =
  /(第\s*[0-9零一二三四五六七八九十两]+\s*[季部辑期]|season\s*[0-9ivxlcdm]+|全集|全\d+集|共\d+集|更新至|国语|粤语|普通话|中字|中文字幕|中英字幕|双语|高清|超清|蓝光|4k|1080p|720p|hd|未删减|无删减|完整版|电影版|电视剧|动画|动漫|纪录片|综艺|版$|集$|篇$|季$|(19|20)\d{2})/i;

export function canonicalTitle(title: string): string {
  if (!title) return '';

  let t = title.normalize('NFKC').toLowerCase().trim();
  t = toSimplifiedChars(t);

  // 1) 第X季 / 第X部 / 第X辑 → #N
  t = t.replace(
    /第\s*([0-9]+|[零一二三四五六七八九十两]+)\s*[季部辑]/g,
    (_m, n: string) => {
      const num = seasonNumber(n);
      return num ? `#${num}` : ' ';
    }
  );

  // 2) Season X → #N
  t = t.replace(/season\s*([0-9]+|[ivxlcdm]+)/g, (_m, n: string) => {
    const num = seasonNumber(n);
    return num ? `#${num}` : ' ';
  });

  // 3) S1 / S02（前后不能是字母数字）
  t = t.replace(
    /(^|[^a-z0-9])s\s*0*([1-9][0-9]?)(?=$|[^a-z0-9])/g,
    (_m, pre: string, n: string) => `${pre}#${parseInt(n, 10)}`
  );

  // 4) Unicode 罗马数字（Ⅰ Ⅱ …）→ #N
  t = t.replace(/[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]/g, (ch) => `#${ROMAN_UNICODE[ch]}`);

  // 5) 括号内容：装饰/年份整段丢弃，含季号保留季号，其余保留内容
  t = t.replace(/[（(\[【]([^）)\]】]*)[）)\]】]/g, (_m, inner: string) => {
    const i = (inner || '').trim();
    if (!i) return ' ';
    const seasonMatch = i.match(/#\d+/);
    if (seasonMatch) return ` ${seasonMatch[0]} `;
    if (BRACKET_DECORATION_RE.test(i)) return ' ';
    return ` ${i} `;
  });

  // 6) 去掉独立装饰词
  t = t.replace(DECORATION_RE, ' ');

  // 7) 末尾 1~2 位数字 → #N（「庆余年2」→「庆余年#2」）
  //    纯数字标题（如「1917」「007」）与 4 位年份不做处理。
  if (!/^\s*\d+\s*$/.test(t)) {
    t = t.replace(/([^\d#])(\d{1,2})\s*$/, (_m, pre: string, n: string) => {
      return `${pre}#${parseInt(n, 10)}`;
    });
  }

  // 8) 去掉标点/空白，只留中文、字母、数字、#
  t = t.replace(/[^\w\u4e00-\u9fa5#]/g, '');

  // 9) 第 1 季折叠回裸标题：三体#1 ≡ 三体
  t = t.replace(/#1$/, '');

  return t;
}

/** 判断标题是否只是同一作品第 1 季的写法（供需要区分时使用） */
export function isFirstSeasonTitle(title: string): boolean {
  const t = title.normalize('NFKC').toLowerCase();
  return /第\s*(1|一)\s*[季部辑]|season\s*1\b|(^|[^a-z0-9])s0?1(?=$|[^a-z0-9])/.test(
    t
  );
}
