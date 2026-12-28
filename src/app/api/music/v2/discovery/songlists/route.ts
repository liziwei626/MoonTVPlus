import { NextRequest, NextResponse } from 'next/server';

import { withCachedGET } from '@/lib/server/edge-cache';

import { getMusicV2Config, isMusicSource, lxGetJson, unwrapLxArray } from '@/lib/music-v2';
import { fetchNativeSonglists } from '@/lib/music/native-search';
import { badRequest, internalError } from '@/lib/music-v2-api';

export const runtime = 'nodejs';

async function handleGET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const source = searchParams.get('source') || 'wy';
    const tagId = searchParams.get('tagId') || '';
    const sortId = searchParams.get('sortId') || 'hot';
    const page = Number(searchParams.get('page') || '1');

    if (!isMusicSource(source)) return badRequest('不支持的音源');

    const cfg = await getMusicV2Config();
    let list: any[] = [];
    let total = 0;
    let limit = 0;
    let actualSource: string = source;

    if (cfg.enabled && cfg.baseUrl) {
      try {
        const payload = await lxGetJson<any>(
          `/api/music/songList/list?source=${source}&tagId=${encodeURIComponent(tagId)}&sortId=${encodeURIComponent(sortId)}&page=${page}`,
          'none'
        );
        list = unwrapLxArray<any>(payload);
        total = payload?.total ?? payload?.data?.total ?? list.length;
        limit = payload?.limit ?? payload?.data?.limit ?? list.length;
      } catch (error) {
        console.warn('[music-v2] lxserver 获取歌单失败:', (error as Error).message);
      }
    }

    if (list.length === 0) {
      try {
        const native = await fetchNativeSonglists({ tagId, sortId, page, limit: 30 });
        if (native.list.length > 0) {
          actualSource = 'wy';
          list = native.list.map((item) => ({
            ...item,
            source: 'wy',
          }));
          total = native.total;
          limit = 30;
        }
      } catch {
        // 保持空列表
      }
    }

    return NextResponse.json({
      success: true,
      data: {
        source: actualSource,
        page,
        tagId,
        sortId,
        total,
        limit,
        list: list.map((item) => ({
          id: item.id || item.songlistId || item.listId || '',
          name: item.name || item.title || '未命名歌单',
          pic: item.img || item.cover || item.pic || item.coverImgUrl,
          source: item.source || source,
          author: item.author || item.creator?.nickname || item.uname || '',
          desc: item.desc || item.description || '',
          play_count: item.play_count || item.playCount || item.listencnt || item.visitnum || '',
          total: item.total || item.trackCount || item.songCount || 0,
          updateFrequency: item.updateFrequency || item.update_frequency || item.time || '',
        })),
      },
    });
  } catch (error) {
    return internalError('获取歌单失败', (error as Error).message);
  }
}


export const GET = withCachedGET('music-songlists', 1800, handleGET);
