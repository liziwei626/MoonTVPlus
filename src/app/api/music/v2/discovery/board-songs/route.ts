import { NextRequest, NextResponse } from 'next/server';

import { withCachedGET } from '@/lib/server/edge-cache';

import { getMusicV2Config, isMusicSource, lxGetJson, MusicV2Song, normalizeLxSong, unwrapLxArray } from '@/lib/music-v2';
import { fetchNativeBoardSongs } from '@/lib/music/native-search';
import { badRequest, internalError } from '@/lib/music-v2-api';

export const runtime = 'nodejs';

async function handleGET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const source = searchParams.get('source') || 'kw';
    const boardId = searchParams.get('boardId') || searchParams.get('bangid') || '';
    const page = Number(searchParams.get('page') || '1');

    if (!isMusicSource(source)) return badRequest('不支持的音源');
    if (!boardId) return badRequest('缺少榜单 ID');

    const cfg = await getMusicV2Config();
    let songs: MusicV2Song[] = [];
    let total = 0;

    if (cfg.enabled && cfg.baseUrl) {
      try {
        const payload = await lxGetJson<any>(
          `/api/music/leaderboard/list?source=${source}&bangid=${encodeURIComponent(boardId)}&page=${page}`,
          'none'
        );
        const list = unwrapLxArray<any>(payload);
        songs = list.map(normalizeLxSong);
        total =
          payload?.total ??
          payload?.data?.total ??
          payload?.data?.data?.total ??
          list.length;
      } catch (error) {
        console.warn('[music-v2] lxserver 获取榜单歌曲失败:', (error as Error).message);
      }
    }

    if (songs.length === 0 && source === 'wy') {
      const native = await fetchNativeBoardSongs(boardId, page, 100);
      songs = native.list;
      total = native.total;
    }

    return NextResponse.json({
      success: true,
      data: {
        board: { id: boardId },
        list: songs,
        total,
        page,
      },
    });
  } catch (error) {
    return internalError('获取榜单歌曲失败', (error as Error).message);
  }
}


export const GET = withCachedGET('music-board-songs', 1800, handleGET);
