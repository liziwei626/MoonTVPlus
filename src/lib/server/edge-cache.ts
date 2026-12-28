/* Cloudflare Cache API 边缘缓存工具。
 *
 * 线上站点跑在 Cloudflare Worker 上，Next 路由默认不会进 Cloudflare 边缘缓存。
 * 这里用 caches.default 做一层短 TTL 缓存，把搜索、详情、播放列表、音乐/漫画/直播
 * 等读多写少的数据缓存到就近节点，减少回源（上游源站/第三方接口）耗时。
 *
 * 注意：
 *  - 只用于 GET、且响应不依赖用户私有数据的接口；调用方负责把用户名等并入 key。
 *  - 不缓存 no-store 响应；默认单条上限 2MB，避免把大文件塞进缓存。
 *  - 非 Cloudflare 环境（本地 next dev）自动退化为直接执行 loader。
 */

type EdgeCacheLike = {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
};

type WithEdgeCacheOptions = {
  /** 单条响应体上限，默认 2MB */
  maxBodyBytes?: number;
  /** 额外判断是否允许缓存（例如只缓存 m3u8 文本） */
  shouldCache?: (response: Response) => boolean;
};

function getEdgeCache(): EdgeCacheLike | null {
  try {
    const cache = (globalThis as unknown as { caches?: { default?: EdgeCacheLike } })
      .caches?.default;
    return cache || null;
  } catch {
    return null;
  }
}

function scheduleWait(work: Promise<unknown>) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('@opennextjs/cloudflare') as {
      getCloudflareContext?: () => { ctx?: { waitUntil?: (p: Promise<unknown>) => void } };
    };
    const ctx = mod.getCloudflareContext?.();
    if (ctx?.ctx?.waitUntil) {
      ctx.ctx.waitUntil(work);
      return;
    }
  } catch {
    // 非 Cloudflare 环境忽略
  }
  work.catch(() => {});
}

// 代码行为变化时递增版本号，让旧缓存自动失效
const EDGE_CACHE_VERSION = 'v3';

function cacheKeyFor(namespace: string, key: string): string {
  return `https://edge-cache.internal/${EDGE_CACHE_VERSION}/${namespace}/${encodeURIComponent(key)}`;
}

export async function withEdgeCache(
  namespace: string,
  key: string,
  ttlSeconds: number,
  loader: () => Promise<Response>,
  options: WithEdgeCacheOptions = {}
): Promise<Response> {
  const cache = getEdgeCache();
  if (!cache) return loader();

  const cacheRequest = new Request(cacheKeyFor(namespace, key), {
    method: 'GET',
  });

  try {
    const hit = await cache.match(cacheRequest);
    if (hit) {
      const headers = new Headers(hit.headers);
      headers.set('X-Edge-Cache', 'HIT');
      return new Response(hit.body, {
        status: hit.status,
        statusText: hit.statusText,
        headers,
      });
    }
  } catch {
    // 缓存读取失败时直接回源
  }

  const response = await loader();

  try {
    if (response.status !== 200) return response;
    if (/no-store/i.test(response.headers.get('cache-control') || '')) {
      return response;
    }
    if (options.shouldCache && !options.shouldCache(response)) {
      return response;
    }

    const maxBytes = options.maxBodyBytes ?? 2 * 1024 * 1024;
    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > maxBytes) return response;

    const body = await response.arrayBuffer();
    if (body.byteLength > maxBytes) {
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }

    const headers = new Headers(response.headers);
    headers.delete('Set-Cookie');
    headers.set(
      'Cache-Control',
      `public, max-age=${ttlSeconds}, s-maxage=${ttlSeconds}`
    );

    const cachedResponse = new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
    scheduleWait(cache.put(cacheRequest, cachedResponse.clone()));

    const outHeaders = new Headers(headers);
    outHeaders.set('X-Edge-Cache', 'MISS');
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: outHeaders,
    });
  } catch {
    return response;
  }
}

/** 给 GET 路由加边缘缓存的包装器：默认用 pathname+search 作缓存 key。 */
export function withCachedGET<TRequest extends Request = Request>(
  namespace: string,
  ttlSeconds: number,
  handler: (request: TRequest) => Promise<Response>,
  options: WithEdgeCacheOptions & {
    key?: (request: TRequest) => string | null;
  } = {}
): (request: TRequest) => Promise<Response> {
  return async (request: TRequest) => {
    if (request.method !== 'GET') return handler(request);
    const url = new URL(request.url);
    const key = options.key ? options.key(request) : `${url.pathname}${url.search}`;
    if (!key) return handler(request);
    return withEdgeCache(namespace, key, ttlSeconds, () => handler(request), options);
  };
}
