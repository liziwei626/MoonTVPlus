import { NextRequest, NextResponse } from 'next/server';

import { withEdgeCache } from '@/lib/server/edge-cache';
import { suwayomiClient } from '@/lib/suwayomi.client';

import { getAuthorizedUsername } from '../_utils';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const username = await getAuthorizedUsername(request);
  if (username instanceof NextResponse) return username;

  try {
    const { searchParams } = new URL(request.url);
    const q = searchParams.get('q')?.trim();
    const sourceId = searchParams.get('sourceId')?.trim() || undefined;
    const page = Number(searchParams.get('page') || '1');

    if (!q) {
      return NextResponse.json({ results: [] });
    }

    return withEdgeCache(
      'manga-search',
      `${q}|${sourceId || ''}|${page}`,
      600,
      async () => NextResponse.json(await suwayomiClient.searchManga(q, sourceId, page))
    );
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 500 });
  }
}
