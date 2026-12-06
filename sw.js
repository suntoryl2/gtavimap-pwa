/* GTA VI 互动地图 — Service Worker
 * 架构：
 *   SHELL_CACHE  静态壳（HTML/CSS/JS/manifest/图标）—— Cache First，秒开
 *   TILE_CACHE   地图瓦片 + PMTiles 分段 —— Cache First + LRU 上限 1500
 *   标点数据 *.json —— Network First，失败回退缓存
 * 仅处理 GET 与 http(s) 请求。
 */

const SW_VERSION = 'v21';
const SHELL_CACHE = 'gta-map-shell-v21';
const TILE_CACHE = 'gta-map-tiles-v21';
const TILE_CACHE_LIMIT = 1500;

/* ---------- 预缓存清单（构建时由 tools/gen_precache.py 写入 precache-manifest.js） ---------- */
try {
  importScripts('./precache-manifest.js');
} catch (_) {
  /* 清单缺失时退回内置最小集 */
}

const PRECACHE_URLS = (self.__PRECACHE_MANIFEST__ || [
  './',
  './index.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './images/logo.png',
  './images/layer-icon.png',
  './images/markers-base.png',
  './data/datasets.json',
  './data/marker-icons.json',
  './data/gtavi/regions.json'
]).map((u) => new URL(u, self.registration ? self.registration.scope : self.location.href).href);

const SHELL_ASSET_RE = /\.(?:css|js|mjs|html|woff2?|ttf|otf|eot|png|jpe?g|webp|svg|ico|gif)$/i;
const DATA_RE = /\.json(?:$|\?)/i;
const TILE_RE = /(?:\/tiles\/|\/tile\/|\.pmtiles(?:$|\?)|[?&]tile=|\/(?:day|night)\/\d+\/\d+_\d+\.(?:jpg|jpeg|png|webp)$|[?&][zxy]=|\/\d+\/\d+\/\d+\.(?:png|jpg|jpeg|webp)$)/i;

/* 3D 地图资源（native-3d-v3）：
 *   geometry.glb 约 55MB —— 绝不进 Cache API（会挤爆配额），交给浏览器 HTTP 缓存
 *   day.json / night.json 各约 570KB —— 走瓦片缓存（Cache First + LRU） */
const BIG_BINARY_RE = /\.(?:glb|gltf|bin|ktx2|hdr|exr)$/i;

/* ES module 脚本（*.js / *.mjs）：
 *   Safari/WebKit 不允许把 Cache API 里拿到的 Response 交给 `import()` 消费 ——
 *   即使 status 200、content-type: text/javascript、body 完整，动态 import 仍抛
 *   `TypeError: Importing a module script failed.`（3D 分块 Native3DLayer-*.js 就是这条路径）。
 *   表现为点「3D」直接弹「无法加载 3D 地图，请重试。」。
 *   因此模块脚本一律**透传 fetch**：不响应缓存、不写缓存，离线时回退到已存的壳缓存。 */
const MODULE_SCRIPT_RE = /\.(?:m?js)$/i;
const NATIVE_3D_DATA_RE = /\/native-3d-v3\/[^/]+\.json(?:$|\?)/i;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // 逐个添加，单个 404 不会让整个安装失败
      await Promise.all(
        PRECACHE_URLS.map(async (url) => {
          try {
            const already = await cache.match(url, { ignoreSearch: true });
            if (already) return;
            const res = await fetch(url, { cache: 'reload', credentials: 'same-origin' });
            if (res && (res.ok || res.type === 'opaque')) await cache.put(url, res);
          } catch (_) {
            /* 网络或缺失资源忽略，运行期再加缓存 */
          }
        })
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL_CACHE, TILE_CACHE]);
      const names = await caches.keys();
      await Promise.all(names.filter((n) => !keep.has(n)).map((n) => caches.delete(n)));
      if (self.registration.navigationPreload) {
        try { await self.registration.navigationPreload.disable(); } catch (_) {}
      }
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') self.skipWaiting();
  if (data.type === 'CLEAR_TILES') {
    event.waitUntil(caches.delete(TILE_CACHE).then(() => event.source?.postMessage({ type: 'TILES_CLEARED' })));
  }
  if (data.type === 'GET_CACHE_STATS') {
    event.waitUntil(
      (async () => {
        const cache = await caches.open(TILE_CACHE);
        const keys = await cache.keys();
        event.source?.postMessage({ type: 'CACHE_STATS', tiles: keys.length, limit: TILE_CACHE_LIMIT });
      })()
    );
  }
});

/* ---------- 工具函数 ---------- */

function isCacheable(response) {
  return !!response && (response.ok || response.type === 'opaque');
}

/** LRU：Cache API 的 keys() 按插入顺序返回，删除最早写入的条目
 *  一次性削到 TILE_CACHE_LOW_WATER，避免每写一条都全量扫 keys()。 */
const TILE_CACHE_LOW_WATER = Math.floor(TILE_CACHE_LIMIT * 0.9);

async function trimTileCache() {
  try {
    const cache = await caches.open(TILE_CACHE);
    const keys = await cache.keys();
    if (keys.length <= TILE_CACHE_LIMIT) return;
    const overflow = keys.length - TILE_CACHE_LOW_WATER;
    for (let i = 0; i < overflow; i += 1) {
      await cache.delete(keys[i]);
    }
  } catch (_) {}
}

/** 命中后把条目重新插到队尾，近似 LRU 保活 */
async function touchTile(cacheKey, response) {
  try {
    const cache = await caches.open(TILE_CACHE);
    await cache.put(cacheKey, response.clone());
  } catch (_) {}
}

/* ---------- 策略：缓存优先 ---------- */
async function cacheFirst(request, cacheName, cacheKeyOverride) {
  const cacheKey = cacheKeyOverride || request;
  const cache = await caches.open(cacheName);
  const hit = await cache.match(cacheKey, { ignoreSearch: false });
  if (hit) return hit;
  const response = await fetch(request);
  if (isCacheable(response)) {
    await cache.put(cacheKey, response.clone());
    if (cacheName === TILE_CACHE) trimTileCache();
  }
  return response;
}

/* ---------- 策略：网络优先（标点 JSON） ---------- */
async function networkFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (isCacheable(response)) {
      await cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    throw err;
  }
}

/* ---------- 策略：PMTiles Range 分段缓存 ----------
 * PMTiles 通过 fetch + Range 头按需读取 .pmtiles 的字节区间。Cache API 拒绝保存 206，
 * 所以把每段响应归一化成 200 存入 TILE_CACHE，命中后用缓存字节重建 206 交还解析器。
 *
 * 关键点（踩过的坑）：缓存键绝不能用 URL 的 #fragment —— Request 构造会丢弃 fragment，
 * 导致所有 Range 共用同一个键互相覆盖，PMTiles 读到错位字节，瓦片 PNG 解码失败。
 * 这里改用查询参数 ?__pmtiles_range=start-end 作为键。
 */
function parseRange(rangeHeader) {
  if (!rangeHeader) return null;
  const m = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
  if (!m || (m[1] === '' && m[2] === '')) return null;
  return { start: m[1] === '' ? 0 : Number(m[1]), end: m[2] === '' ? null : Number(m[2]) };
}

/** 为某个 Range 段生成独立缓存键（查询参数可被 Request 保留，fragment 不行） */
function rangeCacheKey(url, start, end) {
  const u = new URL(url);
  u.searchParams.set('__pmtiles_range', `${start}-${end === null ? '' : end}`);
  return new Request(u.href, { method: 'GET' });
}

/** 用缓存里的字节重建一个合法的 206 响应 */
function buildPartialResponse(buf, start, end, total, contentType) {
  const headers = new Headers();
  headers.set('content-type', contentType || 'application/octet-stream');
  headers.set('content-length', String(buf.byteLength));
  headers.set('content-range', `bytes ${start}-${end}/${total || '*'}`);
  headers.set('accept-ranges', 'bytes');
  return new Response(buf, { status: 206, statusText: 'Partial Content', headers });
}

async function rangeCacheFirst(request) {
  const spec = parseRange(request.headers.get('range'));
  if (!spec) return cacheFirst(request, TILE_CACHE);

  const cache = await caches.open(TILE_CACHE);
  const key = rangeCacheKey(request.url, spec.start, spec.end);

  const hit = await cache.match(key);
  if (hit) {
    const total = hit.headers.get('x-total-length') || '*';
    const ct = hit.headers.get('x-content-type') || 'application/octet-stream';
    const s = Number(hit.headers.get('x-range-start'));
    const e = Number(hit.headers.get('x-range-end'));
    const buf = await hit.arrayBuffer();
    // 重新写回以维持 LRU 队尾顺序（用独立副本，避免 body 被消费）
    try {
      await cache.put(key, new Response(buf.slice(0), { status: 200, headers: hit.headers }));
    } catch (_) {}
    return buildPartialResponse(buf, s, e, total, ct);
  }

  const response = await fetch(request);

  if (response.status === 206) {
    const body = await response.arrayBuffer();
    // 以响应头声明的区间为准（服务器可能返回比请求更长的整段）
    const cr = response.headers.get('content-range') || '';
    const crMatch = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/.exec(cr);
    const actualStart = crMatch ? Number(crMatch[1]) : spec.start;
    const actualEnd = crMatch ? Number(crMatch[2]) : actualStart + body.byteLength - 1;
    const total = crMatch ? crMatch[3] : '*';

    // 若服务器返回的字节数与声明区间不符，丢弃缓存（数据不可信），但原样交还
    const expected = actualEnd - actualStart + 1;
    if (body.byteLength === expected) {
      const meta = new Headers();
      meta.set('content-type', response.headers.get('content-type') || 'application/octet-stream');
      meta.set('content-length', String(body.byteLength));
      meta.set('x-range-start', String(actualStart));
      meta.set('x-range-end', String(actualEnd));
      meta.set('x-total-length', total);
      meta.set('x-content-type', response.headers.get('content-type') || 'application/octet-stream');
      try {
        await cache.put(key, new Response(body, { status: 200, headers: meta }));
        await trimTileCache();
      } catch (_) {}
    } else {
      console.warn('[sw] pmtiles range mismatch', actualStart, actualEnd, body.byteLength);
    }
    return new Response(body, {
      status: 206,
      statusText: 'Partial Content',
      headers: {
        'content-type': response.headers.get('content-type') || 'application/octet-stream',
        'content-length': String(body.byteLength),
        'content-range': `bytes ${actualStart}-${actualEnd}/${total}`,
        'accept-ranges': 'bytes',
      },
    });
  }

  // 服务器忽略 Range 直接给了完整文件：不缓存（可能是整包 260MB）
  return response;
}

/* ---------- 导航请求：壳优先，离线回退 index.html ---------- */
async function handleNavigation(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    if (isCacheable(response)) await cache.put(request, response.clone());
    return response;
  } catch (_) {
    const cached =
      (await cache.match(request, { ignoreSearch: true })) ||
      (await cache.match(new URL('./index.html', self.registration.scope).href)) ||
      (await cache.match(new URL('./', self.registration.scope).href));
    if (cached) return cached;
    return new Response(
      '<!doctype html><meta charset="utf-8"><title>离线</title><body style="background:#121212;color:#eee;font:16px system-ui;padding:2rem">离线状态且尚未缓存页面，请联网打开一次以完成缓存。</body>',
      { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } }
    );
  }
}

/* ---------- 主路由 ---------- */
self.addEventListener('fetch', (event) => {
  const { request } = event;

  // 只处理 GET；跳过 chrome-extension://、file://、data:、blob: 等
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  // 跳过浏览器的 Range 之外的视屏流式请求等噪声（保留 pmtiles 的 range）
  if (request.headers.has('range') && !/\.pmtiles/i.test(url.pathname) && !TILE_RE.test(url.pathname + url.search)) {
    // 其它 Range 请求直接放行，避免污染缓存
    return;
  }

  // 1) 页面导航
  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }

  const path = url.pathname + url.search;
  const sameOrigin = url.origin === self.location.origin;

  /*
   * 1.5) ES module 脚本：只透传，绝不从 Cache API 返回。
   *      Safari 会对「缓存来源的 Response」拒绝 module 解析，见 MODULE_SCRIPT_RE 注释。
   *      fetch 透传保留网络优先语义；离线时回退到壳缓存（此时页面已加载完，模块通常已在内存）。
   */
  if (sameOrigin && MODULE_SCRIPT_RE.test(url.pathname)) {
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(SHELL_CACHE);
        const hit = await cache.match(request, { ignoreSearch: true });
        return hit || new Response('', { status: 504, headers: { 'content-type': 'text/javascript; charset=utf-8' } });
      })
    );
    return;
  }

  // 2) 3D 地图大二进制（geometry.glb 55MB）：只走浏览器 HTTP 缓存，Service Worker 不接管
  if (BIG_BINARY_RE.test(url.pathname)) {
    if (request.headers.has('range')) return;
    return;
  }

  // 2.1) 3D 材质 JSON：Cache First，进瓦片缓存（体积可控）
  if (NATIVE_3D_DATA_RE.test(url.pathname)) {
    event.respondWith(cacheFirst(request, TILE_CACHE).catch(() => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })));
    return;
  }

  // 3) PMTiles 分段
  if (/\.pmtiles$/i.test(url.pathname)) {
    event.respondWith(rangeCacheFirst(request).catch(() => new Response('', { status: 504 })));
    return;
  }

  // 4) 标点 / 数据集 JSON：Network First
  if (DATA_RE.test(url.pathname)) {
    event.respondWith(networkFirst(request).catch(() => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })));
    return;
  }

  // 5) 地图瓦片（含外部 CDN 的 /tiles/、/day/、/night/、z/x/y 结构）
  if (TILE_RE.test(path)) {
    event.respondWith(cacheFirst(request, TILE_CACHE).catch(() => new Response('', { status: 504 })));
    return;
  }

  // 6) 同源静态壳资源：Cache First
  if (sameOrigin && (SHELL_ASSET_RE.test(url.pathname) || url.pathname.endsWith('/'))) {
    event.respondWith(
      cacheFirst(request, SHELL_CACHE).catch(async () => {
        const cache = await caches.open(SHELL_CACHE);
        const fallback = await cache.match(request, { ignoreSearch: true });
        return fallback || new Response('', { status: 504 });
      })
    );
    return;
  }

  // 7) 其它（第三方统计、广告 iframe 等）：网络优先，不写缓存
  event.respondWith(
    fetch(request).catch(async () => {
      const cache = await caches.open(SHELL_CACHE);
      const cached = await cache.match(request, { ignoreSearch: true });
      return cached || new Response('', { status: 504 });
    })
  );
});
