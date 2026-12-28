import { NextRequest, NextResponse } from 'next/server';

import { withCachedGET } from '@/lib/server/edge-cache';

import { fetchDoubanData } from '@/lib/douban';

export const runtime = 'nodejs';

interface DoubanSearchResult {
  id: string;
  title: string;
  year: string;
  type?: string;
  sub_title?: string;
  episode?: string;
  img?: string;
}

interface DoubanSearchResponse {
  code: number;
  data?: DoubanSearchResult[];
}

/**
 * GET /api/douban/search?q=<query>
 * 搜索豆瓣影视作品
 */
async function handleGET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const query = searchParams.get('q');

  if (!query) {
    return NextResponse.json({ error: '缺少搜索关键词' }, { status: 400 });
  }

  try {
    const target = `https://movie.douban.com/j/subject_suggest?q=${encodeURIComponent(query)}`;
    const data = await fetchDoubanData<DoubanSearchResult[]>(target);

    const response: DoubanSearchResponse = {
      code: 200,
      data: data,
    };

    return NextResponse.json(response);
  } catch (error) {
    return NextResponse.json(
      { error: '搜索豆瓣数据失败', details: (error as Error).message },
      { status: 500 }
    );
  }
}


export const GET = withCachedGET('douban-search', 600, async (request: any) => handleGET(request));
