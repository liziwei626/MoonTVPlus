import { NextRequest, NextResponse } from 'next/server';

import { listLxSourceRecords } from '@/lib/music/lx-source-store';
import { requireFeaturePermission } from '@/lib/permissions';

export const runtime = 'nodejs';

/**
 * 列出启用的落雪音源。
 * 默认只返回元数据；带 ?include=script 时返回脚本正文，供浏览器端沙箱执行。
 * 路由受全局登录中间件保护，不缓存脚本正文。
 */
export async function GET(request: NextRequest) {
  try {
    const authResult = await requireFeaturePermission(
      request,
      'music',
      '无权限访问音乐功能'
    );
    if (authResult instanceof NextResponse) return authResult;

    const includeScript =
      new URL(request.url).searchParams.get('include') === 'script';
    const records = await listLxSourceRecords();
    const enabled = records.filter((record) => record.enabled);
    return NextResponse.json(
      {
        success: true,
        sources: enabled.map((record) => ({
          id: record.id,
          name: record.name,
          description: record.description,
          version: record.version,
          author: record.author,
          homepage: record.homepage,
          sources: record.sources,
          ...(includeScript ? { script: record.script } : {}),
        })),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    return NextResponse.json(
      { success: false, error: (error as Error).message || '获取音源失败' },
      { status: 500 }
    );
  }
}
