/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { db } from '@/lib/db';
import {
  listLxSourceRecords,
  saveLxSourceRecords,
  toLxSourceSummary,
  upsertLxSourceRecord,
} from '@/lib/music/lx-source-store';

export const runtime = 'nodejs';

async function assertAdmin(request: NextRequest): Promise<string | null> {
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  if (storageType === 'localstorage') {
    throw new Error('不支持本地存储进行管理员配置');
  }
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo?.username) return null;
  if (authInfo.username === process.env.USERNAME) return authInfo.username;
  const userInfoV2 = await db.getUserInfoV2(authInfo.username);
  if (
    !userInfoV2 ||
    (userInfoV2.role !== 'admin' && userInfoV2.role !== 'owner') ||
    userInfoV2.banned
  ) {
    return null;
  }
  return authInfo.username;
}

export async function GET(request: NextRequest) {
  try {
    const username = await assertAdmin(request);
    if (!username) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const includeScript =
      new URL(request.url).searchParams.get('includeScript') === '1';
    const records = await listLxSourceRecords();
    return NextResponse.json(
      {
        sources: records.map((record) => ({
          ...toLxSourceSummary(record),
          ...(includeScript ? { script: record.script } : {}),
        })),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    return NextResponse.json(
      { error: (error as Error).message || '读取落雪音源失败' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const username = await assertAdmin(request);
    if (!username) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = (await request.json()) as Record<string, any>;
    const action = String(body.action || 'import');

    if (action === 'import') {
      const script = typeof body.script === 'string' ? body.script : '';
      if (!script.trim()) {
        return NextResponse.json({ error: '脚本内容不能为空' }, { status: 400 });
      }
      const record = await upsertLxSourceRecord({
        script,
        name: typeof body.name === 'string' ? body.name : undefined,
        enabled: body.enabled !== false,
        sources:
          body.sources && typeof body.sources === 'object'
            ? body.sources
            : undefined,
      });
      return NextResponse.json({
        ok: true,
        source: toLxSourceSummary(record),
      });
    }

    const records = await listLxSourceRecords();
    const id = typeof body.id === 'string' ? body.id : '';
    const index = records.findIndex((item) => item.id === id);
    if (index < 0) {
      return NextResponse.json({ error: '音源不存在' }, { status: 404 });
    }

    if (action === 'delete') {
      const removed = records.splice(index, 1)[0];
      await saveLxSourceRecords(records);
      return NextResponse.json({ ok: true, deleted: removed.id });
    }

    if (action === 'toggle') {
      records[index] = {
        ...records[index],
        enabled: body.enabled !== false,
        updatedAt: Date.now(),
      };
      await saveLxSourceRecords(records);
      return NextResponse.json({ ok: true, source: toLxSourceSummary(records[index]) });
    }

    if (action === 'rename') {
      const name = String(body.name || '').trim();
      if (!name) {
        return NextResponse.json({ error: '名称不能为空' }, { status: 400 });
      }
      records[index] = { ...records[index], name, updatedAt: Date.now() };
      await saveLxSourceRecords(records);
      return NextResponse.json({ ok: true, source: toLxSourceSummary(records[index]) });
    }

    if (action === 'updateSources') {
      records[index] = {
        ...records[index],
        sources:
          body.sources && typeof body.sources === 'object'
            ? body.sources
            : undefined,
        updatedAt: Date.now(),
      };
      await saveLxSourceRecords(records);
      return NextResponse.json({ ok: true, source: toLxSourceSummary(records[index]) });
    }

    return NextResponse.json({ error: '不支持的操作' }, { status: 400 });
  } catch (error) {
    return NextResponse.json(
      { error: (error as Error).message || '操作失败' },
      { status: 500 }
    );
  }
}
