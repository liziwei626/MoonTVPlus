/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

import { NextRequest, NextResponse } from 'next/server';

import { requireFeaturePermission } from '@/lib/permissions';
import { validateProxyUrlServerSide } from '@/lib/server/ssrf';

export const runtime = 'nodejs';

const BLOCKED_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'upgrade',
  'expect',
]);

/**
 * 落雪音源脚本的网络请求代理。
 * 脚本运行在浏览器端沙箱 Worker 里，跨域请求通过本路由转发（服务端出网，不受 CORS 限制）。
 * 仅登录且拥有音乐权限的用户可调用；目标地址做 SSRF 校验。
 */
export async function POST(request: NextRequest) {
  const authResult = await requireFeaturePermission(
    request,
    'music',
    '无权限访问音乐功能'
  );
  if (authResult instanceof NextResponse) return authResult;

  try {
    const payload = (await request.json()) as Record<string, any>;
    const target = typeof payload.url === 'string' ? payload.url.trim() : '';
    if (!/^https?:\/\//i.test(target)) {
      return NextResponse.json({ error: '无效的请求地址' }, { status: 400 });
    }
    const isSafe = await validateProxyUrlServerSide(target);
    if (!isSafe) {
      return NextResponse.json({ error: '禁止访问内网或非法地址' }, { status: 403 });
    }

    const method = String(payload.method || 'GET').toUpperCase();
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(method)) {
      return NextResponse.json({ error: '不支持的请求方法' }, { status: 400 });
    }

    const headers = new Headers();
    if (payload.headers && typeof payload.headers === 'object') {
      for (const [key, value] of Object.entries(payload.headers)) {
        if (BLOCKED_HEADERS.has(key.toLowerCase())) continue;
        if (value == null) continue;
        headers.set(key, String(value));
      }
    }
    if (!headers.has('user-agent')) {
      headers.set(
        'user-agent',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
      );
    }

    let body: BodyInit | undefined;
    if (method !== 'GET' && method !== 'HEAD') {
      if (payload.formData && typeof payload.formData === 'object') {
        const fd = new FormData();
        for (const [key, value] of Object.entries(payload.formData)) {
          if (Array.isArray(value)) {
            for (const item of value) fd.append(key, String(item));
          } else if (value != null) {
            fd.append(key, String(value));
          }
        }
        body = fd;
      } else if (payload.form && typeof payload.form === 'object') {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(payload.form)) {
          if (value != null) params.set(key, String(value));
        }
        body = params.toString();
        if (!headers.has('content-type')) {
          headers.set('content-type', 'application/x-www-form-urlencoded');
        }
      } else if (typeof payload.body === 'string') {
        body = payload.body;
      } else if (payload.body != null) {
        body = JSON.stringify(payload.body);
        if (!headers.has('content-type')) {
          headers.set('content-type', 'application/json');
        }
      }
    }

    const timeout = Math.min(
      Math.max(Number(payload.timeout) || 30000, 1000),
      60000
    );
    const response = await fetch(target, {
      method,
      headers,
      body,
      redirect: payload.followMax === 0 ? 'manual' : 'follow',
      signal: AbortSignal.timeout(timeout),
    });

    const raw = await response.text();
    if (raw.length > 8 * 1024 * 1024) {
      return NextResponse.json({ error: '响应过大' }, { status: 502 });
    }

    let parsed: any = raw;
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('json') || /^\s*[[{]/.test(raw)) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        // 保留原始文本
      }
    }

    return NextResponse.json(
      {
        statusCode: response.status,
        statusMessage: response.statusText,
        headers: Object.fromEntries(response.headers.entries()),
        body: parsed,
        raw,
        bytes: raw.length,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    return NextResponse.json(
      { error: (error as Error).message || '代理请求失败' },
      { status: 502 }
    );
  }
}
