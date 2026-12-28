/* 服务端解析音乐播放地址：优先 lxserver，未配置/失败时回落到原生接口（wy/kw）。
 * 浏览器端导入的落雪音源脚本优先于本模块，由 MusicClient 在播放前解析。
 */
import {
  extractSongmid,
  getMusicV2Config,
  lxPostJson,
  MusicV2Song,
} from '@/lib/music-v2';
import { resolveNativeStreamUrl } from '@/lib/music/native-search';

export async function resolveMusicUrlServer(
  song: MusicV2Song,
  quality: string
): Promise<{ url: string; type?: string; attempts?: any[] } | null> {
  const cfg = await getMusicV2Config();

  if (cfg.enabled && cfg.baseUrl) {
    try {
      const urlResult = await lxPostJson<{
        url?: string;
        type?: string;
        attempts?: any[];
        error?: string;
      }>(
        '/api/music/url',
        {
          songInfo: {
            id: song.songId,
            name: song.name,
            singer: song.artist,
            source: song.source,
            songmid: extractSongmid(song),
            hash: song.hash,
            interval: song.durationText,
            copyrightId: song.copyrightId,
            albumId: song.albumId,
            lrcUrl: song.lrcUrl,
            mrcUrl: song.mrcUrl,
            trcUrl: song.trcUrl,
          },
          quality,
        },
        'auto'
      );
      if (urlResult?.url) {
        return {
          url: urlResult.url,
          type: urlResult.type,
          attempts: urlResult.attempts,
        };
      }
    } catch (error) {
      console.warn(
        '[music] lxserver 解析播放地址失败，尝试原生兜底:',
        (error as Error).message
      );
    }
  }

  try {
    const nativeUrl = await resolveNativeStreamUrl(song);
    if (nativeUrl) return { url: nativeUrl, type: quality };
  } catch (error) {
    console.warn('[music] 原生播放地址解析失败:', (error as Error).message);
  }

  return null;
}
