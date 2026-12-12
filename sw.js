// 오프라인 지원 서비스 워커
// - 앱 파일: 캐시 우선(새 버전은 VERSION을 올리면 교체)
// - 일정·좌표 데이터(trip.json, data/*): 네트워크 우선, 실패하면 캐시
// - OSM 지도 타일: 본 타일만 저장(최대 TILE_MAX장). 대량 미리받기는 하지 않는다(OSM 타일 정책)
// - 오프라인 준비(설정 버튼): 일정 장소 주변 타일만 줌 16 이하·최대 OFFLINE_TILE_MAX장, 동시 2개로 받아 OFFLINE_TILE_CACHE에 보관.
//   이미 받은 타일은 다시 받지 않고, 저장본이 있으면 네트워크에 묻지 않는다
// - Google·경로 API 응답은 서비스 워커에 저장하지 않는다(경로는 앱이 약관 범위에서 따로 관리)
const VERSION = 'v52';
const APP_CACHE = `tp-app-${VERSION}`;
const DATA_CACHE = 'tp-data';
const TILE_CACHE = 'tp-tiles';
const FONT_CACHE = 'tp-fonts';
const TILE_MAX = 600;
const OFFLINE_TILE_CACHE = 'tp-tiles-offline';
const OFFLINE_TILE_MAX = 500;
const OFFLINE_TILE_RE = /^https:\/\/tile\.openstreetmap\.org\/(\d+)\/\d+\/\d+\.png$/;
const APP_FILES = [
  './', 'index.html', 'app.css', 'app.js', 'manifest.webmanifest',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css',
  'icons/icon-192.png', 'icons/apple-touch-icon.png',
];
const DATA_FILES = ['trip.json', 'data/places-geo.json', 'data/routes-osm.json', 'data/nearby.json', 'data/caution-zones.json', 'data/sf-incidents-grid.json'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const app = await caches.open(APP_CACHE);
    await app.addAll(APP_FILES);
    const data = await caches.open(DATA_CACHE);
    await Promise.all(DATA_FILES.map((f) => fetch(f, { cache: 'no-cache' }).then((r) => r.ok && data.put(f, r)).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('tp-app-') && k !== APP_CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function trimTiles() {
  const c = await caches.open(TILE_CACHE);
  const keys = await c.keys();
  for (let k = 0; k < keys.length - TILE_MAX; k++) await c.delete(keys[k]);
}

async function prefetchTiles(urls, port) {
  const c = await caches.open(OFFLINE_TILE_CACHE);
  const want = new Set(urls);
  for (const k of await c.keys()) if (!want.has(k.url)) await c.delete(k); // 일정에서 빠진 곳의 타일 정리
  let ok = 0, fail = 0, next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const u = urls[next++];
      try {
        if (await c.match(u, { ignoreVary: true })) ok++;
        else { const r = await fetch(u, { mode: 'cors' }); if (r.ok) { await c.put(u, r); ok++; } else fail++; }
      } catch { fail++; }
      port.postMessage({ ok, fail, total: urls.length });
    }
  };
  await Promise.all([worker(), worker()]);
  port.postMessage({ done: true, ok, fail, total: urls.length });
}

self.addEventListener('message', (e) => {
  const d = e.data, port = e.ports?.[0];
  if (d?.type !== 'prefetch-tiles' || !port || !Array.isArray(d.urls)) return;
  const urls = [...new Set(d.urls)].filter((u) => { const m = OFFLINE_TILE_RE.exec(u); return m && +m[1] <= 16; }).slice(0, OFFLINE_TILE_MAX);
  e.waitUntil(prefetchTiles(urls, port).catch(() => port.postMessage({ done: true, ok: 0, fail: urls.length, total: urls.length })));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.hostname === 'tile.openstreetmap.org') {
    e.respondWith((async () => {
      const saved = await (await caches.open(OFFLINE_TILE_CACHE)).match(req.url, { ignoreVary: true });
      if (saved) return saved;
      const c = await caches.open(TILE_CACHE);
      const hit = await c.match(req);
      const net = fetch(req).then((r) => { if (r.ok) { c.put(req, r.clone()).then(trimTiles); } return r; });
      if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
      return net;
    })());
    return;
  }

  // 웹 글꼴(Google Fonts): 한 번 받은 것은 오프라인에서도 쓰도록 저장
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith((async () => {
      const c = await caches.open(FONT_CACHE);
      const hit = await c.match(req);
      if (hit) return hit;
      const r = await fetch(req);
      if (r.ok || r.type === 'opaque') c.put(req, r.clone());
      return r;
    })());
    return;
  }

  if (url.origin !== self.location.origin) return; // 외부 API는 그대로 네트워크

  const rel = url.pathname.slice(self.registration.scope.replace(self.location.origin, '').length);
  if (DATA_FILES.includes(rel)) {
    e.respondWith((async () => {
      const c = await caches.open(DATA_CACHE);
      try {
        const r = await fetch(req);
        if (r.ok) c.put(rel, r.clone());
        return r;
      } catch {
        return (await c.match(rel)) || Response.error();
      }
    })());
    return;
  }

  // 앱 파일: 저장본을 바로 보여주고 뒤에서 새 버전을 받아 둔다(다음 실행 때 반영)
  e.respondWith((async () => {
    const c = await caches.open(APP_CACHE);
    const key = req.mode === 'navigate' ? 'index.html' : req;
    const hit = await c.match(key, { ignoreSearch: true });
    const net = fetch(req).then((r) => { if (r.ok && r.type === 'basic') c.put(key, r.clone()); return r; });
    if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
    try { return await net; } catch { return Response.error(); }
  })());
});
