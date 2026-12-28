import { NextRequest, NextResponse } from 'next/server';

import { withCachedGET } from '@/lib/server/edge-cache';

import {
  getMusicV2Config,
  isMusicSource,
  lxGetJson,
  LxServerSong,
  MusicSource,
  normalizeLxSong,
} from '@/lib/music-v2';
import { badRequest, internalError } from '@/lib/music-v2-api';
import {
  isNativeMusicSource,
  searchNativeMusic,
} from '@/lib/music/native-search';

export const runtime = 'nodejs';

async function handleGET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const q = searchParams.get('q')?.trim() || '';
    const source = searchParams.get('source') || 'kw';
    const type = searchParams.get('type') || 'song';
    const page = Number(searchParams.get('page') || '1');
    const limit = Number(searchParams.get('limit') || '20');

    if (!q) return badRequest('缺少搜索关键词');
    if (!isMusicSource(source)) return badRequest('不支持的音源');
    if (!['song', 'singer', 'album'].includes(type)) return badRequest('不支持的搜索类型');
    if ((type === 'singer' || type === 'album') && source !== 'wy' && source !== 'tx') {
      return badRequest('当前音源不支持歌手/专辑搜索');
    }

    const cfg = await getMusicV2Config();
    let list: any[] | null = null;
    let lxServerError = '';

    if (cfg.enabled && cfg.baseUrl) {
      try {
        list = await lxGetJson<any[]>(
          `/api/music/search?name=${encodeURIComponent(q)}&source=${source}&type=${type}&page=${page}&limit=${limit}`,
          'none'
        );
      } catch (error) {
        lxServerError = (error as Error).message;
        console.warn('[music-v2] lxserver 搜索失败，尝试原生搜索:', lxServerError);
      }
    }

    if ((!Array.isArray(list) || list.length === 0) && type === 'song') {
      if (isNativeMusicSource(source)) {
        const nativeSongs = await searchNativeMusic(
          source as MusicSource,
          q,
          page,
          limit
        );
        return NextResponse.json(
          {
            success: true,
            data: {
              list: nativeSongs,
              type,
              page,
              limit,
              hasMore: nativeSongs.length >= limit,
            },
          },
          {
            headers: {
              'Cache-Control':
                'public, max-age=1800, s-maxage=1800, stale-while-revalidate=3600',
            },
          }
        );
      }
    }

    if (!Array.isArray(list)) {
      // 既没有 lxserver 又没有原生兜底（如 tx/kg/mg 且未配置 lxserver）
      return NextResponse.json(
        {
          success: true,
          data: { list: [], type, page, limit, hasMore: false },
          message: lxServerError || '未配置音乐服务，且当前音源没有原生搜索兜底',
        },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return NextResponse.json(
      {
        success: true,
        data: {
          list: type === 'song' ? (list as LxServerSong[]).map(normalizeLxSong) : list,
          type,
          page,
          limit,
          hasMore: Array.isArray(list) && list.length >= limit,
        },
      },
      {
        headers: {
          'Cache-Control': 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=3600',
        },
      }
    );
  } catch (error) {
    return internalError('搜索歌曲失败', (error as Error).message);
  }
}


export const GET = withCachedGET('music-search', 1800, handleGET);
