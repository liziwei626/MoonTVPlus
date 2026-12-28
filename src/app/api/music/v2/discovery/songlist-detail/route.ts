import { NextRequest, NextResponse } from 'next/server';

import { withCachedGET } from '@/lib/server/edge-cache';

import { getMusicV2Config, isMusicSource, lxGetJson, MusicV2Song, normalizeLxSong, unwrapLxArray } from '@/lib/music-v2';
import { fetchNativeSonglistDetail } from '@/lib/music/native-search';
import { badRequest, internalError } from '@/lib/music-v2-api';

export const runtime = 'nodejs';

async function handleGET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const source = searchParams.get('source') || 'wy';
    const id = searchParams.get('id') || '';
    const page = Number(searchParams.get('page') || '1');

    if (!isMusicSource(source)) return badRequest('不支持的音源');
    if (!id) return badRequest('缺少歌单 ID');

    const cfg = await getMusicV2Config();
    let info: any = {};
    let songs: MusicV2Song[] = [];
    let total = 0;
    let limit = 0;

    if (cfg.enabled && cfg.baseUrl) {
      try {
        const payload = await lxGetJson<any>(
          `/api/music/songList/detail?source=${source}&id=${encodeURIComponent(id)}&page=${page}`,
          'none'
        );
        const list = unwrapLxArray<any>(payload);
        info = payload?.info || payload?.data?.info || {};
        songs = list.map(normalizeLxSong);
        total = payload?.total ?? list.length;
        limit = payload?.limit ?? list.length;
      } catch (error) {
        console.warn('[music-v2] lxserver 获取歌单详情失败:', (error as Error).message);
      }
    }

    if (songs.length === 0 && source === 'wy') {
      const native = await fetchNativeSonglistDetail(id);
      info = native.info;
      songs = native.list;
      total = native.total;
      limit = songs.length;
    }

    return NextResponse.json({
      success: true,
      data: {
        info,
        list: songs,
        page,
        total,
        limit,
      },
    });
  } catch (error) {
    return internalError('获取歌单详情失败', (error as Error).message);
  }
}


export const GET = withCachedGET('music-songlist-detail', 1800, handleGET);
