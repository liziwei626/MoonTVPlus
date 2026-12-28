import { NextRequest, NextResponse } from 'next/server';

import { withCachedGET } from '@/lib/server/edge-cache';

import { getMusicV2Config, isMusicSource, lxGetJson, unwrapLxArray } from '@/lib/music-v2';
import { fetchNativeBoards } from '@/lib/music/native-search';
import { badRequest, internalError } from '@/lib/music-v2-api';

export const runtime = 'nodejs';

async function handleGET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const source = searchParams.get('source') || 'kw';
    if (!isMusicSource(source)) return badRequest('不支持的音源');

    const fallbackSources = [source, 'kg', 'kw', 'tx', 'wy', 'mg'].filter(
      (item, index, arr) => arr.indexOf(item) === index
    );

    let actualSource = source as typeof source;
    let list: Array<{ id?: string; bangid?: string; name: string; img?: string; updateFrequency?: string }> = [];
    const errors: string[] = [];

    const cfg = await getMusicV2Config();
    for (const candidate of cfg.enabled && cfg.baseUrl ? fallbackSources : []) {
      try {
        const candidatePayload = await lxGetJson<any>(
          `/api/music/leaderboard/boards?source=${candidate}`,
          'none'
        );
        const candidateList = unwrapLxArray<{ id?: string; bangid?: string; name: string; img?: string }>(candidatePayload);
        if (Array.isArray(candidateList) && candidateList.length > 0) {
          actualSource = candidate as typeof source;
          list = candidateList;
          break;
        }
      } catch (error) {
        const message = (error as Error).message;
        errors.push(`${candidate}: ${message}`);
        console.error(`[music-v2] 获取榜单源失败: ${candidate}`, error);
      }
    }

    // 未配置 lxserver 时用网易云原生榜单兜底
    if (list.length === 0) {
      try {
        const nativeBoards = await fetchNativeBoards();
        if (nativeBoards.length > 0) {
          actualSource = 'wy' as typeof source;
          list = nativeBoards.map((item) => ({
            id: item.id,
            name: item.name,
            img: item.cover,
            updateFrequency: item.updateFrequency,
          }));
        }
      } catch (error) {
        errors.push(`native: ${(error as Error).message}`);
      }
    }

    return NextResponse.json({
      success: true,
      data: {
        list: list.map(item => ({
          id: item.bangid || item.id || '',
          name: item.name,
          cover: item.img,
          source: actualSource,
          updateFrequency: item.updateFrequency || '',
        })),
        source: actualSource,
        errors,
      },
    });
  } catch (error) {
    console.error('[music-v2] 获取榜单失败:', error);
    return internalError('获取榜单失败', (error as Error).message);
  }
}


export const GET = withCachedGET('music-boards', 1800, handleGET);
