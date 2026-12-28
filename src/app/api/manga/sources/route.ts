import { NextRequest, NextResponse } from 'next/server';

import { withEdgeCache } from '@/lib/server/edge-cache';
import { suwayomiClient } from '@/lib/suwayomi.client';

import { getAuthorizedUsername } from '../_utils';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const username = await getAuthorizedUsername(request);
  if (username instanceof NextResponse) return username;

  try {
    const lang = new URL(request.url).searchParams.get('lang') || process.env.SUWAYOMI_DEFAULT_LANG || 'zh';
    return withEdgeCache('manga-sources', lang, 3600, async () => {
      const sources = await suwayomiClient.getSources(lang);
      return NextResponse.json({ sources });
    });
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 500 });
  }
}
