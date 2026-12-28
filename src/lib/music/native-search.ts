/* 不依赖 lxserver 的原生音乐搜索/播放兜底（网易云 + 酷我）。
 *
 * lxserver 未配置或不可用时，音乐页仍能搜索并播放这两个源；
 * 导入落雪音源脚本后，播放地址会优先由浏览器端脚本解析（可拿到更高音质/VIP 曲目），
 * 本模块只作为兜底。
 */
import { MusicSource, MusicV2Song, normalizeSong } from '@/lib/music-v2';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const NATIVE_SOURCES: MusicSource[] = ['wy', 'kw', 'tx', 'kg', 'mg'];

export function isNativeMusicSource(source: string): source is MusicSource {
  return (NATIVE_SOURCES as string[]).includes(source);
}

function formatDuration(sec: number): string | undefined {
  if (!Number.isFinite(sec) || sec <= 0) return undefined;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function decodeHtml(text: string): string {
  return String(text || '')
    .replace(/\\+u([0-9a-fA-F]{4})/g, (_m, hex) =>
      String.fromCharCode(parseInt(hex, 16))
    )
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/\s+/g, ' ')
    .trim();
}

/** 酷我搜索接口返回的是单引号 JS 字面量，这里转成 JSON。 */
function parseKuwoLooseJson(text: string): any {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!inString) {
      if (ch === "'") {
        inString = true;
        out += '"';
      } else {
        out += ch;
      }
      continue;
    }
    if (ch === '\\') {
      out += ch;
      if (i + 1 < text.length) out += text[++i];
      continue;
    }
    if (ch === "'") {
      const prev = text[i - 1] || '';
      const next = text[i + 1] || '';
      // 英文撇号（如 Don't）保留，其余视为字符串结束
      if (/[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next)) {
        out += "'";
      } else {
        inString = false;
        out += '"';
      }
      continue;
    }
    if (ch === '"') {
      out += '\\"';
      continue;
    }
    out += ch;
  }
  return JSON.parse(out);
}

async function searchNetEase(q: string, page: number, limit: number): Promise<MusicV2Song[]> {
  const offset = (page - 1) * limit;
  // 旧 /api/search/get/web 会对 Cloudflare 出口返回加密串，cloudsearch/pc 正常返回 JSON
  const url = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(
    q
  )}&type=1&offset=${offset}&limit=${limit}`;
  const response = await fetch(url, {
    headers: {
      'User-Agent': UA,
      Referer: 'https://music.163.com/',
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`网易云搜索失败: ${response.status}`);
  const data: any = await response.json();
  const songs: any[] = data?.result?.songs || [];
  return songs.map(mapNetEaseTrack);
}

async function searchKuwo(q: string, page: number, limit: number): Promise<MusicV2Song[]> {
  const pn = Math.max(0, page - 1);
  const url = `https://search.kuwo.cn/r.s?all=${encodeURIComponent(
    q
  )}&ft=music&itemset=web_2013&client=kt&pn=${pn}&rn=${limit}&rformat=json&encoding=utf8`;
  const response = await fetch(url, {
    headers: {
      'User-Agent': UA,
      Referer: 'http://www.kuwo.cn/',
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`酷我搜索失败: ${response.status}`);
  const text = await response.text();
  let data: any;
  try {
    data = parseKuwoLooseJson(text);
  } catch {
    data = JSON.parse(text);
  }
  const list: any[] = data?.abslist || [];
  return list.map((item) => {
    const rid = String(item.MUSICRID || '').replace(/^MUSIC_/i, '') || String(item.DC_TARGETID || '');
    const durationSec = Number(item.DURATION) || 0;
    return normalizeSong({
      songId: `kw_${rid}`,
      source: 'kw',
      songmid: rid,
      name: decodeHtml(item.SONGNAME || item.NAME || ''),
      artist: decodeHtml(item.ARTIST || ''),
      album: decodeHtml(item.ALBUM || '') || undefined,
      cover: item.web_albumpic_short || undefined,
      durationSec,
      durationText: formatDuration(durationSec),
    });
  });
}

async function searchQQ(q: string): Promise<MusicV2Song[]> {
  const url = `https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?key=${encodeURIComponent(
    q
  )}&format=json`;
  const response = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`QQ 音乐搜索失败: ${response.status}`);
  const data: any = await response.json();
  const items: any[] = data?.data?.song?.itemlist || [];
  return items.map((item) => {
    const mid = String(item.mid || item.id || '');
    return normalizeSong({
      songId: `tx_${mid}`,
      source: 'tx',
      songmid: mid,
      name: decodeHtml(item.name || ''),
      artist: decodeHtml(item.singer || ''),
    });
  });
}

async function searchKugou(
  q: string,
  page: number,
  limit: number
): Promise<MusicV2Song[]> {
  const url = `https://songsearch.kugou.com/song_search_v2?keyword=${encodeURIComponent(
    q
  )}&page=${page}&pagesize=${limit}&platform=WebFilter&userid=0&clientver=2000`;
  const response = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://www.kugou.com/' },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`酷狗搜索失败: ${response.status}`);
  const data: any = await response.json();
  const lists: any[] = data?.data?.lists || [];
  return lists.map((item) => {
    const hash = String(item.HQFileHash || item.FileHash || item.SQFileHash || '');
    const durationSec = Number(item.Duration || item.HQDuration) || 0;
    const image = String(item.AlbumImage || item.Image || '').replace('{size}', '400');
    return normalizeSong({
      songId: `kg_${hash}`,
      source: 'kg',
      songmid: hash,
      hash,
      name: decodeHtml(item.SongName || ''),
      artist: decodeHtml(item.SingerName || ''),
      album: decodeHtml(item.AlbumName || '') || undefined,
      cover: image || undefined,
      durationSec,
      durationText: formatDuration(durationSec),
    });
  });
}

async function searchMigu(
  q: string,
  page: number,
  limit: number
): Promise<MusicV2Song[]> {
  const searchSwitch = encodeURIComponent(
    JSON.stringify({
      song: 1,
      album: 0,
      singer: 0,
      tagSong: 1,
      mvSong: 0,
      bestShow: 1,
      songlist: 1,
    })
  );
  const url = `https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do?text=${encodeURIComponent(
    q
  )}&pageNo=${page}&pageSize=${limit}&searchSwitch=${searchSwitch}`;
  const response = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://music.migu.cn/' },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`咪咕搜索失败: ${response.status}`);
  const data: any = await response.json();
  const results: any[] = data?.songResultData?.result || [];
  return results.map((item) => {
    const copyrightId = String(item.copyrightId || '');
    const id = copyrightId || String(item.id || item.contentId || '');
    const singers = (item.singers || []).map((s: any) => s?.name).filter(Boolean);
    const album = item.albums?.[0]?.name;
    const imgItems: any[] = item.imgItems || [];
    const cover =
      imgItems.find((img) => img?.imgSizeType === '02')?.img ||
      imgItems.find((img) => img?.imgSizeType === '03')?.img ||
      imgItems[0]?.img;
    return normalizeSong({
      songId: `mg_${id}`,
      source: 'mg',
      songmid: id,
      copyrightId: copyrightId || undefined,
      name: decodeHtml(item.name || ''),
      artist: singers.join(' / '),
      album: album ? decodeHtml(album) : undefined,
      cover,
      lrcUrl: item.lyricUrl || undefined,
      trcUrl: item.trcUrl || undefined,
    });
  });
}

export async function searchNativeMusic(
  source: MusicSource,
  q: string,
  page = 1,
  limit = 20
): Promise<MusicV2Song[]> {
  if (source === 'wy') return searchNetEase(q, page, limit);
  if (source === 'kw') return searchKuwo(q, page, limit);
  if (source === 'tx') return searchQQ(q);
  if (source === 'kg') return searchKugou(q, page, limit);
  if (source === 'mg') {
    const migu = await searchMigu(q, page, limit);
    // 咪咕接口对海外/部分 Cloudflare 出口返回空数据，此时回退网易云结果（ID 带 wy 前缀仍可播放）
    if (migu.length > 0) return migu;
    return searchNetEase(q, page, limit);
  }
  return [];
}

export async function resolveNativeStreamUrl(
  song: Pick<MusicV2Song, 'source' | 'songmid' | 'songId'>
): Promise<string | null> {
  const songmid =
    song.songmid || (song.songId || '').split('_').slice(1).join('_');
  if (!songmid) return null;

  if (song.source === 'wy') {
    // 官方 outer 链接对 Cloudflare 出口会返回 HTML 反爬页，改走 enhance 接口拿真实地址；
    // 拿不到时返回 null，由客户端落雪音源脚本解析，避免把 HTML 当音频播放。
    try {
      const response = await fetch(
        `https://music.163.com/api/song/enhance/player/url?ids=%5B${encodeURIComponent(
          songmid
        )}%5D&br=320000`,
        {
          headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
          signal: AbortSignal.timeout(8000),
        }
      );
      if (response.ok) {
        const data: any = await response.json();
        const url = data?.data?.[0]?.url;
        if (typeof url === 'string' && /^https?:\/\//.test(url)) return url;
      }
    } catch {
      // ignore
    }
    return null;
  }

  if (song.source === 'kw') {
    const url = `https://antiserver.kuwo.cn/anti.s?type=convert_url&format=mp3&response=url&rid=MUSIC_${encodeURIComponent(
      songmid
    )}`;
    const response = await fetch(url, {
      headers: { 'User-Agent': UA, Referer: 'http://www.kuwo.cn/' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const text = (await response.text()).trim();
    return /^https?:\/\//i.test(text) ? text : null;
  }

  return null;
}

export async function fetchNativeLyric(song: {
  source: MusicSource;
  songmid?: string;
  songId: string;
}): Promise<{ lyric?: string; tlyric?: string } | null> {
  const songmid =
    song.songmid || (song.songId || '').split('_').slice(1).join('_');
  if (!songmid) return null;

  if (song.source === 'wy') {
    try {
      const response = await fetch(
        `https://music.163.com/api/song/lyric?id=${encodeURIComponent(
          songmid
        )}&lv=1&kv=1&tv=-1`,
        {
          headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
          signal: AbortSignal.timeout(8000),
        }
      );
      if (!response.ok) return null;
      const data: any = await response.json();
      return {
        lyric: data?.lrc?.lyric || '',
        tlyric: data?.tlyric?.lyric || '',
      };
    } catch {
      return null;
    }
  }

  if (song.source === 'kw') {
    try {
      const response = await fetch(
        `https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${encodeURIComponent(
          songmid
        )}`,
        {
          headers: { 'User-Agent': UA, Referer: 'https://m.kuwo.cn/' },
          signal: AbortSignal.timeout(8000),
        }
      );
      if (!response.ok) return null;
      const data: any = await response.json();
      const list: any[] = data?.data?.lrclist || [];
      if (!list.length) return null;
      const lyric = list
        .map((item) => {
          const seconds = Number(item.time);
          if (!Number.isFinite(seconds)) return '';
          const min = Math.floor(seconds / 60);
          const sec = seconds % 60;
          const stamp = `${String(min).padStart(2, '0')}:${sec
            .toFixed(2)
            .padStart(5, '0')}`;
          return `[${stamp}]${item.line ?? ''}`;
        })
        .filter(Boolean)
        .join('\n');
      return { lyric, tlyric: '' };
    } catch {
      return null;
    }
  }

  return null;
}

// ---------------- 原生榜单 / 热搜 / 歌单（网易云） ----------------

const WY_HEADERS = {
  'User-Agent': UA,
  Referer: 'https://music.163.com/',
  Accept: 'application/json',
};

function mapNetEaseTrack(song: any): MusicV2Song {
  const durationSec = Math.round((song.duration || song.dt || 0) / 1000);
  return normalizeSong({
    songId: `wy_${song.id}`,
    source: 'wy',
    songmid: String(song.id),
    name: decodeHtml(song.name || ''),
    artist: (song.artists || song.ar || [])
      .map((a: any) => a?.name)
      .filter(Boolean)
      .join(' / '),
    album: song.album?.name || song.al?.name,
    cover: song.album?.picUrl || song.al?.picUrl,
    durationSec,
    durationText: formatDuration(durationSec),
  });
}

export async function fetchNativeBoards(): Promise<
  Array<{ id: string; name: string; cover?: string; source: 'wy'; updateFrequency?: string }>
> {
  const response = await fetch('https://music.163.com/api/toplist', {
    headers: WY_HEADERS,
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`获取榜单失败: ${response.status}`);
  const data: any = await response.json();
  const list: any[] = data?.list || [];
  return list.map((item) => ({
    id: String(item.id),
    name: String(item.name || '未命名榜单'),
    cover: item.coverUrl || undefined,
    source: 'wy' as const,
    updateFrequency: item.updateFrequency || '',
  }));
}

export async function fetchNativeBoardSongs(
  boardId: string,
  page = 1,
  limit = 100
): Promise<{ list: MusicV2Song[]; total: number }> {
  const response = await fetch(
    `https://music.163.com/api/playlist/detail?id=${encodeURIComponent(boardId)}`,
    { headers: WY_HEADERS, signal: AbortSignal.timeout(10000) }
  );
  if (!response.ok) throw new Error(`获取榜单歌曲失败: ${response.status}`);
  const data: any = await response.json();
  const tracks: any[] = data?.playlist?.tracks || data?.result?.tracks || [];
  const start = Math.max(0, (page - 1) * limit);
  return {
    list: tracks.slice(start, start + limit).map(mapNetEaseTrack),
    total: tracks.length,
  };
}

export async function fetchNativeHotSearch(): Promise<
  Array<{ keyword: string; name: string; artist: string; source: 'wy' }>
> {
  const response = await fetch('https://music.163.com/api/hotsearchlist/get', {
    headers: WY_HEADERS,
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`获取热搜失败: ${response.status}`);
  const data: any = await response.json();
  const list: any[] = data?.data || [];
  return list
    .map((item) => ({
      keyword: String(item.searchWord || item.query || ''),
      name: String(item.searchWord || item.query || ''),
      artist: String(item.content || ''),
      source: 'wy' as const,
    }))
    .filter((item) => item.keyword);
}

export async function fetchNativeSonglists(options: {
  tagId?: string;
  sortId?: string;
  page?: number;
  limit?: number;
}): Promise<{
  list: Array<{
    id: string;
    name: string;
    pic?: string;
    source: 'wy';
    author?: string;
    desc?: string;
    play_count?: number | string;
    total?: number;
    updateFrequency?: string;
  }>;
  total: number;
}> {
  const page = Math.max(1, options.page || 1);
  const limit = Math.min(100, Math.max(1, options.limit || 30));
  const offset = (page - 1) * limit;
  const cat = options.tagId ? decodeURIComponent(options.tagId) : '全部';
  const order = options.sortId === 'new' ? 'new' : 'hot';
  const url = `https://music.163.com/api/playlist/list?cat=${encodeURIComponent(
    cat
  )}&limit=${limit}&offset=${offset}&order=${order}`;
  const response = await fetch(url, {
    headers: WY_HEADERS,
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`获取歌单失败: ${response.status}`);
  const data: any = await response.json();
  const list: any[] = data?.playlists || [];
  const total = Number(data?.more ? offset + list.length + 1 : offset + list.length);
  return {
    list: list.map((item) => ({
      id: String(item.id),
      name: String(item.name || '未命名歌单'),
      pic: item.coverImgUrl || item.picUrl || undefined,
      source: 'wy' as const,
      author: item.creator?.nickname || '',
      desc: item.description || '',
      play_count: item.playCount ?? item.subscribedCount ?? 0,
      total: item.trackCount || 0,
      updateFrequency: item.updateFrequency || '',
    })),
    total,
  };
}

export async function fetchNativeSonglistDetail(
  id: string
): Promise<{ info: any; list: MusicV2Song[]; total: number }> {
  const response = await fetch(
    `https://music.163.com/api/playlist/detail?id=${encodeURIComponent(id)}`,
    { headers: WY_HEADERS, signal: AbortSignal.timeout(10000) }
  );
  if (!response.ok) throw new Error(`获取歌单详情失败: ${response.status}`);
  const data: any = await response.json();
  const playlist = data?.playlist || data?.result || {};
  const tracks: any[] = playlist.tracks || [];
  return {
    info: {
      id: String(playlist.id || id),
      name: playlist.name || '歌单',
      cover: playlist.coverImgUrl,
      desc: playlist.description,
      author: playlist.creator?.nickname,
    },
    list: tracks.map(mapNetEaseTrack),
    total: playlist.trackCount || tracks.length,
  };
}
