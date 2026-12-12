// 여행 동선 앱 — 정적 단일 모듈. 일정은 trip.json, 좌표는 data/places-geo.json.
// 지도 엔진: 무료(Leaflet + OSM + OSRM) 기본, Google Maps API 키가 있으면 Google(Maps JS + Places + Routes).

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------------- 저장소(localStorage) ---------------- */
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 불가 환경 */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* noop */ } },
};
const KEY = { wx: 'tp.weather.v1', checks: 'tp.checks.v1', transit: 'tp.transitRoutes.v1', settings: 'tp.settings.v1', fares: 'tp.fares.v1', osm: 'tp.osmRoutes.v1', gplaces: 'tp.gPlaces.v1', day: 'tp.day.v1', mapBig: 'tp.mapBig.v1', nearby: 'tp.nearby.v1', minRating: 'tp.minRating.v1', gUsage: 'tp.gUsage.v1', edits: 'tp.edits.v1', lodging: 'tp.lodging.v1', quotes: 'tp.lodgingQuotes.v1', fx: 'tp.fx.v1', customLodging: 'tp.customLodging.v1', resv: 'tp.resv.v1', dom: 'tp.domestic.v1', zones: 'tp.zones.v1', offline: 'tp.offline.v1', progress: 'tp.progress.v1', simNow: 'tp.simNow.v1', catHide: 'tp.catHide.v1', dayOrder: 'tp.dayOrder.v1', compact: 'tp.compact.v1', sos: 'tp.sosMemo.v1' };
const DEFAULT_SETTINGS = { people: 3, engine: 'auto', apiKey: '', currency: 'USD', fxManual: null, uber: { base: 3, mile: 2, min: 0.4, floor: 10 } };
const GPLACE_COORD_TTL = 30 * 864e5; // Google 좌표는 30일까지만 보관 (Place ID는 무기한 허용)

const state = {
  minRating: LS.get(KEY.minRating, 0),
  gLive: {},
  gHours: {},
  showNearby: LS.get(KEY.nearby, true), nearby: [],
  trip: null, geo: {}, osmPre: {}, osmLive: LS.get(KEY.osm, {}), trLive: LS.get(KEY.transit, {}),
  settings: { ...DEFAULT_SETTINGS, ...LS.get(KEY.settings, {}), uber: { ...DEFAULT_SETTINGS.uber, ...(LS.get(KEY.settings, {}).uber || {}) } },
  fares: LS.get(KEY.fares, {}), fx: LS.get(KEY.fx, null), customLodging: LS.get(KEY.customLodging, {}),
  dayIdx: 0, engine: 'osm', view: null, segs: [], token: 0,
  gRouteMem: new Map(), gPlaceCoords: {},
  baseDays: {}, edits: { days: {}, places: {} }, editing: false,
  defaultDays: [], dayOrder: LS.get(KEY.dayOrder, {}), dayOrderOff: false, swapSel: null, compact: LS.get(KEY.compact, true), openStops: new Set(), openSegs: new Set(), lodgingSel: LS.get(KEY.lodging, {}), quotes: LS.get(KEY.quotes, {}), optUber: {},
};
const saveSettings = () => LS.set(KEY.settings, state.settings);

/* ---------------- 유틸 ---------------- */
const WD = ['일', '월', '화', '수', '목', '금', '토'];
/** "2027-02-20"에서 n일 앞뒤 날짜 */
function shiftISO(iso, n) { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); }
function dateParts(iso) { const [y, m, d] = iso.split('-').map(Number); return { y, m, d, wd: WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] }; }
function fmtDur(sec) {
  if (sec == null) return '—';
  const m = Math.round(sec / 60);
  if (m < 60) return `${m}분`;
  return `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}`;
}
function fmtDist(m) { if (m == null) return '—'; return m < 1000 ? `${Math.round(m / 10) * 10}m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)}km`; }
/** 달러 금액을 표시 통화(설정: USD 또는 KRW)로. 원화는 100원 단위 */
function fmtUSD(n) {
  if (n == null) return '—';
  const rate = fxRate();
  if (state.settings.currency === 'KRW' && rate) return `₩${(Math.round((n * rate) / 100) * 100).toLocaleString('ko-KR')}`;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
}
const fxRate = () => state.settings.fxManual || state.fx?.rate || null;
const round2 = (n) => Math.round(n * 100) / 100;
const SMOOTH = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
const r5 = (n) => Math.round(n * 1e5) / 1e5;

function tzOffsetMin(dt, tz) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(dt);
  const g = (t) => +p.find((x) => x.type === t).value;
  return (Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - dt.getTime()) / 60000;
}
function zonedDate(date, time, tz) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  return new Date(guess - tzOffsetMin(new Date(guess), tz) * 60000);
}
function decodePolyline(str, precision = 5) {
  let idx = 0, lat = 0, lng = 0; const out = []; const f = 10 ** precision;
  while (idx < str.length) {
    for (const which of [0, 1]) {
      let shift = 0, result = 0, b;
      do { b = str.charCodeAt(idx++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta; else lng += delta;
    }
    out.push([lat / f, lng / f]);
  }
  return out;
}
let toastTimer;
/** Google API 호출 횟수를 이 기기 기준으로 세어 Cloud 콘솔 값과 비교할 수 있게 한다(월별, 100회 단위 알림). */
const monthKey = () => new Date().toISOString().slice(0, 7);
/* Google 공식 가격표(developers.google.com/maps/billing-and-pricing/pricing, 2026-12 확인): 무료 한도는 SKU별로 매달 따로 주어진다. */
const G_SKU = {
  maps: { api: 'Maps JavaScript', name: 'Dynamic Maps(지도 로드)', cap: 10000 },
  routes: { api: 'Routes', name: 'Compute Routes Essentials', cap: 10000 },
  ts_pro: { api: 'Places', name: 'Text Search Pro(장소 찾기·좌표)', cap: 5000 },
  pd_ess: { api: 'Places', name: 'Place Details Essentials(좌표)', cap: 10000 },
  pd_ent: { api: 'Places', name: 'Place Details Enterprise(평점·운영시간)', cap: 1000 },
  ts_ent: { api: 'Places', name: 'Text Search Enterprise(주변 평점)', cap: 1000 },
};
const G_API_ORDER = ['Maps JavaScript', 'Routes', 'Places'];
function gUsage() {
  const u = LS.get(KEY.gUsage, null);
  const cur = u && u.month === monthKey() ? u : { month: monthKey(), places: 0, routes: 0, console: u?.console || null };
  cur.sku ||= {}; cur.maps ||= 0; return cur;
}
function gCount(kind, n = 1, sku) {
  const u = gUsage(); const before = u[kind] || 0; u[kind] = before + n;
  if (sku) u.sku[sku] = (u.sku[sku] || 0) + n;
  LS.set(KEY.gUsage, u);
  const label = kind === 'places' ? 'Places' : kind === 'routes' ? 'Routes' : 'Maps';
  const g = G_SKU[sku || kind];
  const sb = (u.sku[sku] || 0), sa = sb - n;
  if (g && sku !== 'maps' && sa < g.cap * 0.8 && sb >= g.cap * 0.8) {
    toast(`Google ${g.api} ‘${g.name}’ 무료 한도(${g.cap.toLocaleString()}회)의 80%를 넘었어요(이 기기 기준)`, 9000);
    $('#btnSettings')?.classList.add('alert');
  } else if (kind !== 'maps' && Math.floor(u[kind] / 100) > Math.floor(before / 100)) {
    toast(`Google ${label} API를 이번 달 ${Math.floor(u[kind] / 100) * 100}회 넘게 불렀어요(이 기기 기준). 설정에서 Cloud 콘솔 횟수와 비교해 보세요`, 9000);
    $('#btnSettings')?.classList.add('alert');
  }
  renderUsage();
}
function renderUsage() {
  const el = $('#usageOut'); if (!el) return;
  const u = gUsage();
  const cnt = { ...u.sku, routes: u.routes || 0, maps: u.maps || 0 };
  const row = (k) => {
    const g = G_SKU[k], c = cnt[k] || 0, pct = Math.min(100, (c / g.cap) * 100);
    return `<div class="u-row${pct >= 80 ? ' hot' : ''}"><div class="u-top"><span>${esc(g.name)}</span><b class="num">${c.toLocaleString()} / ${g.cap.toLocaleString()}</b></div><div class="u-bar" aria-hidden="true"><i style="width:${pct.toFixed(1)}%"></i></div></div>`;
  };
  const groups = G_API_ORDER.map((api) => {
    const keys = Object.keys(G_SKU).filter((k) => G_SKU[k].api === api);
    const sum = keys.reduce((a, k) => a + (cnt[k] || 0), 0);
    let total = sum, extra = '';
    if (api === 'Places') {
      const rest = Math.max(0, (u.places || 0) - sum); total = sum + rest;
      if (rest > 0) extra = `<div class="u-row"><div class="u-top"><span>SKU 구분 전에 센 호출(어느 SKU인지 모름)</span><b class="num">${rest.toLocaleString()}회</b></div></div>`;
    }
    return `<div class="u-group"><h4>${esc(api)} <span class="u-total num">이번 달 합계 ${total.toLocaleString()}회</span></h4>${keys.map(row).join('')}${extra}</div>`;
  }).join('');
  el.innerHTML = `<p class="hint">${esc(u.month)} · 이 기기 기준 · 무료 한도는 SKU마다 매달 따로 적용돼요(한도 안이면 무료)</p>${groups}`;
  const c = u.console, cmp = $('#usageCmp'); if (!cmp) return;
  if (!c) { cmp.textContent = ''; return; }
  const d = (k) => (c[k] == null ? '' : `${k === 'places' ? 'Places' : 'Routes'}: 콘솔 ${c[k]} − 이 기기 ${u[k] || 0} = ${c[k] - (u[k] || 0)}`);
  cmp.textContent = [d('places'), d('routes')].filter(Boolean).join(' · ');
}
function toast(msg, ms = 3200) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

/* ---------------- 구간 모델 ---------------- */
function placeOf(id) { return state.trip.places[id] || { name: id, query: id }; }
function coordOf(id) {
  const p = state.trip.places[id];
  // freeCoords: 오프라인 준비 중엔 무료 지도 좌표로 계산해야 오프라인(무료 지도)에서 같은 저장 키를 찾는다
  return (!state.freeCoords && state.gPlaceCoords[id]) || state.geo[id] || (p && p.lat != null ? { lat: p.lat, lng: p.lng } : null);
}
function fareKind(modeKey) { return modeKey === 'transit' ? 'perPerson' : (modeKey === 'uber' || modeKey === 'rental') ? 'total' : null; }

function buildSegs(day) {
  const segs = [];
  for (let i = 1; i < day.stops.length; i++) {
    const a = day.stops[i - 1], b = day.stops[i];
    const mode = state.trip.modes[b.mode] || { label: b.mode || '이동', color: '#888', dashed: false, routeMode: 'DRIVE' };
    segs.push({
      i, from: a.place, to: b.place, modeKey: b.mode, mode,
      key: `${day.date}:${i}:${a.place}>${b.place}`,
      transitModes: Array.isArray(b.transitModes) && b.transitModes.length ? b.transitModes : null,
      status: 'pending', source: null, meters: null, seconds: null, path: null, lines: null, gFarePP: null,
      depTime: depTimeFor(day, i - 1),
    });
  }
  return segs;
}
function depTimeFor(day, stopIdx) {
  // leave(떠나는 시각)가 있으면 그것을, 없으면 도착 시각(time)을 다음 구간의 출발 기준으로 쓴다
  for (let k = stopIdx; k >= 0; k--) { const s = day.stops[k]; if (s.leave || s.time) return s.leave || s.time; }
  return '09:00';
}
/* ---------------- 시간표: 이동시간 + 머무는 시간으로 도착·출발 예상 ---------------- */
const DEFAULT_STAY = 60;
const hm2min = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const min2hm = (n) => { const v = ((Math.round(n) % 1440) + 1440) % 1440; return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`; };
/** 머무는 시간(분): 장소별 stay → 장소 기본값 → 숙소 0, 그 외 60. 마지막 장소는 0 */
function stayOf(day, idx) {
  if (idx === day.stops.length - 1) return 0;
  const s = day.stops[idx];
  if (s.stay != null) return s.stay;
  const p = placeOf(s.place);
  return p.stay ?? (p.type === 'hotel' ? 0 : DEFAULT_STAY);
}
/** 장소마다 { arr, start, dep, late, wait } (분 단위, 모르면 null). 정한 시각(time)이나 떠나는 시각(leave)이 있으면 그 지점에서 다시 맞춘다 */
function dayTimeline(day, segs) {
  const out = []; let t = null;
  day.stops.forEach((s, idx) => {
    const seg = idx > 0 ? segs[idx - 1] : null;
    const arr = idx > 0 && t != null && seg?.status === 'ok' ? t + seg.seconds / 60 : null;
    const fixed = s.time ? hm2min(s.time) : null;
    let start = arr, late = 0, wait = 0;
    if (fixed != null) {
      if (arr != null && arr > fixed + 5) late = Math.round(arr - fixed);
      if (arr != null && arr < fixed) wait = Math.round(fixed - arr);
      start = arr != null ? Math.max(arr, fixed) : fixed;
    }
    const dep = s.leave ? hm2min(s.leave) : start != null ? start + stayOf(day, idx) : null;
    out.push({ arr, start, dep, late, wait, stay: stayOf(day, idx) });
    t = dep;
  });
  return out;
}

function uberEstimate(seg) {
  if (seg.meters == null || seg.seconds == null) return null;
  const u = state.settings.uber;
  const v = u.base + (seg.meters / 1609.34) * u.mile + (seg.seconds / 60) * u.min;
  return Math.max(u.floor, Math.round(v));
}
/** 구간 요금: { total, src: 'input'|'estimate'|'google'|null, perPerson } */
function segFare(seg) {
  const kind = fareKind(seg.modeKey);
  if (!kind) return { total: 0, src: null };
  const people = state.settings.people;
  const input = state.fares[seg.key];
  if (input != null && input !== '') return { total: kind === 'perPerson' ? round2(input * people) : +input, src: 'input', perPerson: kind === 'perPerson' ? +input : null };
  if (seg.modeKey === 'uber') { const e = uberEstimate(seg); return { total: e, src: e == null ? null : 'estimate' }; }
  if (kind === 'perPerson' && seg.gFarePP != null) return { total: round2(seg.gFarePP * people), src: 'google', perPerson: seg.gFarePP };
  return { total: null, src: null };
}

/* ---------------- 경로: 무료(OSRM) ---------------- */
const OSM_PROFILE = { DRIVE: 'car', WALK: 'foot' };
const osmKey = (profile, a, b) => `${profile}:${r5(a.lat)},${r5(a.lng)};${r5(b.lat)},${r5(b.lng)}`;

async function routeOSM(seg) {
  const profile = OSM_PROFILE[seg.mode.routeMode];
  const a = coordOf(seg.from), b = coordOf(seg.to);
  if (!profile || !a || !b) return null;
  const key = osmKey(profile, a, b);
  // 미리 계산한 경로(data/routes-osm.json) → 브라우저에 저장한 경로 → 실시간 조회 순
  let r = state.osmPre[key] || state.osmLive[key];
  if (!r) {
    const url = `https://routing.openstreetmap.de/routed-${profile}/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=full&geometries=polyline`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`OSRM ${res.status}`);
    const j = await res.json();
    if (j.code !== 'Ok' || !j.routes?.length) throw new Error(`OSRM ${j.code}`);
    r = { m: Math.round(j.routes[0].distance), s: Math.round(j.routes[0].duration), p: j.routes[0].geometry };
    state.osmLive[key] = r; LS.set(KEY.osm, state.osmLive);
  }
  return { meters: r.m, seconds: r.s, path: decodePolyline(r.p), source: 'osm' };
}

/* ---------------- 경로: Google ---------------- */
function loadGoogle(key) {
  // 키가 틀리거나 리퍼러 제한에 걸리면 Google이 이 함수를 부른다
  window.gm_authFailure = () => { state.gAuthFailed = true; onGoogleFailure('API 키 인증에 실패했어요'); };
  if (window.google?.maps?.importLibrary) return Promise.resolve();
  return new Promise((resolve, reject) => {
    /* eslint-disable */
    (g=>{var h,a,k,p="The Google Maps JavaScript API",c="google",l="importLibrary",q="__ib__",m=document,b=window;b=b[c]||(b[c]={});var d=b.maps||(b.maps={}),r=new Set,e=new URLSearchParams,u=()=>h||(h=new Promise(async(f,n)=>{await (a=m.createElement("script"));e.set("libraries",[...r]+"");for(k in g)e.set(k.replace(/[A-Z]/g,t=>"_"+t[0].toLowerCase()),g[k]);e.set("callback",c+".maps."+q);a.src=`https://maps.${c}apis.com/maps/api/js?`+e;d[q]=f;a.onerror=()=>h=n(Error(p+" could not load."));a.nonce=m.querySelector("script[nonce]")?.nonce||"";m.head.append(a)}));d[l]?console.warn(p+" only loads once. Ignoring:",g):d[l]=(f,...n)=>r.add(f)&&u().then(()=>d[l](f,...n))})({ key, v: 'weekly', language: 'ko', region: 'US' });
    /* eslint-enable */
    const timer = setTimeout(() => reject(new Error('Google 지도 로딩 시간 초과')), 12000);
    google.maps.importLibrary('maps').then(() => { clearTimeout(timer); resolve(); }, (e) => { clearTimeout(timer); reject(e); });
  });
}
const llOf = (p) => [typeof p.lat === 'function' ? p.lat() : p.lat, typeof p.lng === 'function' ? p.lng() : p.lng];

async function gResolvePlaces(ids) {
  const cache = LS.get(KEY.gplaces, {});
  const { Place } = await google.maps.importLibrary('places');
  for (const id of ids) {
    if (state.gPlaceCoords[id]) continue;
    const p = placeOf(id);
    const c = cache[id];
    if (c && c.q === p.query && c.lat != null && Date.now() - c.t < GPLACE_COORD_TTL) { state.gPlaceCoords[id] = { lat: c.lat, lng: c.lng }; continue; }
    try {
      let loc, pid = c && c.q === p.query ? c.pid : null;
      if (pid) {
        const place = new Place({ id: pid });
        gCount('places', 1, 'pd_ess'); await place.fetchFields({ fields: ['location'] });
        loc = place.location;
      } else {
        const osm = state.geo[id];
        const req = { textQuery: p.query, fields: ['id', 'location'], maxResultCount: 1, region: 'us' };
        if (osm) req.locationBias = { center: osm, radius: 5000 };
        gCount('places', 1, 'ts_pro'); const { places } = await Place.searchByText(req);
        if (!places?.length) throw new Error('검색 결과 없음');
        pid = places[0].id; loc = places[0].location;
      }
      const [lat, lng] = llOf(loc);
      state.gPlaceCoords[id] = { lat, lng };
      cache[id] = { q: p.query, pid, lat, lng, t: Date.now() };
    } catch (e) {
      console.warn('Places 실패', id, e);
      if (c && c.q === p.query) cache[id] = { q: c.q, pid: c.pid, t: 0 }; // 만료 좌표는 지우고 ID만 유지
    }
  }
  LS.set(KEY.gplaces, cache);
}

async function gCompute(req) {
  const memKey = JSON.stringify(req);
  if (state.gRouteMem.has(memKey)) return state.gRouteMem.get(memKey);
  const { Route } = await google.maps.importLibrary('routes');
  gCount('routes', 1, 'routes');
  const p = Route.computeRoutes(req).then((r) => r.routes?.[0] || null);
  state.gRouteMem.set(memKey, p); // 세션 메모리에만 보관 (Google 약관상 경로 결과는 저장하지 않음)
  p.catch(() => state.gRouteMem.delete(memKey));
  return p;
}
const TRANSIT_MAX_AHEAD = 100 * 864e5, TRANSIT_MAX_BEHIND = 7 * 864e5;

async function routeDayGoogle(day, segs, onSeg) {
  const pt = (id) => coordOf(id);
  // 1) 연속 자동차 구간은 경유지로 묶어 한 번에
  let k = 0;
  while (k < segs.length) {
    const s = segs[k];
    if (s.mode.routeMode === 'DRIVE') {
      let e = k; while (e + 1 < segs.length && segs[e + 1].mode.routeMode === 'DRIVE') e++;
      const run = segs.slice(k, e + 1);
      try {
        const req = {
          origin: pt(run[0].from), destination: pt(run[run.length - 1].to), travelMode: 'DRIVING',
          fields: ['legs', 'path', 'distanceMeters', 'durationMillis'],
        };
        if (run.length > 1) req.intermediates = run.slice(1).map((x) => ({ location: pt(x.from), via: false }));
        const route = await gCompute(req);
        if (!route || (route.legs?.length || 0) !== run.length) throw new Error('구간 수 불일치');
        run.forEach((x, j) => { const L = route.legs[j]; onSeg(x, { meters: L.distanceMeters, seconds: Math.round((L.durationMillis ?? 0) / 1000), path: (L.path || []).map(llOf), source: 'google' }); });
      } catch (err) { console.warn('Google DRIVE 실패', err); for (const x of run) onSeg(x, await safeOSM(x)); }
      k = e + 1; continue;
    }
    if (s.mode.routeMode === 'WALK') {
      try {
        const route = await gCompute({ origin: pt(s.from), destination: pt(s.to), travelMode: 'WALKING', fields: ['path', 'distanceMeters', 'durationMillis'] });
        if (!route) throw new Error('결과 없음');
        onSeg(s, { meters: route.distanceMeters, seconds: Math.round(route.durationMillis / 1000), path: route.path.map(llOf), source: 'google' });
      } catch (err) { console.warn('Google WALK 실패', err); onSeg(s, await safeOSM(s)); }
    } else if (s.mode.routeMode === 'TRANSIT') {
      refineDepTime(day, segs, s); // 앞 구간 도착·머무름으로 출발 예상 시각을 맞춘다(무료 모드와 동일)
      const dep = zonedDate(day.date, s.depTime, state.trip.timezone);
      const dt = dep.getTime() - Date.now();
      if (dt > TRANSIT_MAX_AHEAD || dt < -TRANSIT_MAX_BEHIND) { const alt = await safeTransitous(day, s); onSeg(s, alt.unknown ? { unknown: 'range' } : alt); }
      else {
        try {
          const route = await gCompute({
            origin: pt(s.from), destination: pt(s.to), travelMode: 'TRANSIT', departureTime: dep,
            ...(s.transitModes?.includes('RAIL') ? { transitPreference: { allowedTransitModes: ['RAIL'] } } : {}),
            fields: ['legs', 'path', 'distanceMeters', 'durationMillis', 'travelAdvisory', 'localizedValues'],
          });
          if (!route) throw new Error('결과 없음');
          const steps = route.legs?.flatMap((L) => L.steps || []) || [];
          const lines = [...new Set(steps.filter((x) => x.transitDetails).map((x) => { const tl = x.transitDetails.transitLine || {}; return tl.shortName || tl.name || tl.vehicle?.name; }).filter(Boolean))];
          const pieces = steps.filter((x) => x.path?.length).map((x) => ({ walk: /WALK/.test(String(x.travelMode)), path: x.path.map(llOf) }));
          onSeg(s, { meters: route.distanceMeters, seconds: Math.round(route.durationMillis / 1000), path: route.path.map(llOf), pieces: pieces.length ? pieces : null, source: 'google', lines, gFarePP: moneyToNum(route.travelAdvisory?.transitFare, route.localizedValues?.transitFare) });
        } catch (err) { console.warn('Google TRANSIT 실패', err); onSeg(s, await safeTransitous(day, s)); }
      }
    } else onSeg(s, { unknown: 'fail' });
    k++;
  }
}
function moneyToNum(m, localized) {
  try {
    if (m && (m.units != null || m.nanos != null)) return round2(Number(m.units || 0) + Number(m.nanos || 0) / 1e9);
    const txt = typeof localized === 'string' ? localized : localized?.text;
    const n = txt && parseFloat(String(txt).replace(/[^0-9.]/g, ''));
    return Number.isFinite(n) ? n : null;
  } catch { return null; }
}
async function safeOSM(seg) { try { return (await routeOSM(seg)) || { unknown: 'fail' }; } catch { return { unknown: 'fail' }; } }

/** 그 장소에 정한 시각이 없으면, 앞 구간 결과로 계산한 출발 예상 시각(15분 단위)을 대중교통 조회에 쓴다 */
function refineDepTime(day, segs, seg) {
  const k = segs.indexOf(seg); // 전체 탭에서는 seg.i가 일차별로 다르게 매겨져 있어 위치로 찾는다
  const from = day.stops[k];
  if (!from || from.time || from.leave) return;
  const dep = dayTimeline(day, segs)[k]?.dep;
  if (dep != null) seg.depTime = min2hm(Math.round(dep / 15) * 15);
}
async function routeDayOSM(day, segs, onSeg) {
  for (const s of segs) {
    if (s.mode.routeMode === 'TRANSIT') { refineDepTime(day, segs, s); onSeg(s, await safeTransitous(day, s)); continue; }
    onSeg(s, await safeOSM(s));
  }
}

/* ---------------- 경로: 무료 대중교통(Transitous, GTFS 기반 오픈소스) ---------------- */
// 2027년 2월 시간표는 아직 공개되지 않으므로, 여행일이 가까우면 그 날짜로,
// 멀면 "가장 가까운 같은 요일·같은 시각"의 현재 시간표로 조회해 추정한다.
const TRANSITOUS_CACHE_MS = 7 * 864e5;
const TRANSITOUS_EXACT_WITHIN_MS = 45 * 864e5;
function transitQueryTime(day, seg, forceProxy = false) {
  const tz = state.trip.timezone;
  const exact = zonedDate(day.date, seg.depTime, tz);
  const now = Date.now();
  if (!forceProxy && exact.getTime() > now + 36e5 && exact.getTime() - now < TRANSITOUS_EXACT_WITHIN_MS) return { at: exact, proxy: false };
  const wd = new Date(`${day.date}T12:00:00Z`).getUTCDay();
  for (let k = 1; k <= 8; k++) {
    const d = new Date(now + k * 864e5);
    const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    if (new Date(`${ymd}T12:00:00Z`).getUTCDay() === wd) return { at: zonedDate(ymd, seg.depTime, tz), proxy: true, ymd };
  }
  return { at: exact, proxy: false };
}
function pathLength(path) {
  let m = 0;
  for (let k = 1; k < path.length; k++) {
    const [a1, o1] = path[k - 1], [a2, o2] = path[k];
    const x = ((o2 - o1) * Math.PI / 180) * Math.cos(((a1 + a2) / 2) * Math.PI / 180), y = (a2 - a1) * Math.PI / 180;
    m += Math.sqrt(x * x + y * y) * 6371e3;
  }
  return m;
}
const AGENCY_SHORT = {
  'San Francisco Municipal Transportation Agency': 'Muni', 'Bay Area Rapid Transit': 'BART', 'SFO Airport': 'AirTrain',
  'Golden Gate Ferry': '골든게이트 페리', 'Golden Gate Transit': '골든게이트 버스', 'San Francisco Bay Ferry': 'SF Bay 페리',
};
const MODE_KO = { FUNICULAR: '케이블카', CABLE_CAR: '케이블카', FERRY: '페리', BUS: '버스', TRAM: '트램', SUBWAY: '', REGIONAL_RAIL: '', RAIL: '', SUBURBAN: '' };
function legLabel(l) {
  const agency = AGENCY_SHORT[l.agencyName] ?? (l.agencyName || '');
  let name = l.routeShortName || l.routeLongName || '';
  if (/^(Local|Limited|Express|Baby Bullet)/i.test(name) && /Caltrain/i.test(agency)) name = name.replace(/\s*(Weekday|Weekend)$/i, '');
  const kind = MODE_KO[l.mode] ?? '';
  if (agency === 'AirTrain') return 'AirTrain';
  return [agency, agency.includes(kind) ? '' : kind, name].filter(Boolean).join(' ');
}
async function routeTransitous(day, seg) {
  const a = coordOf(seg.from), b = coordOf(seg.to);
  if (!a || !b) return null;
  let q = transitQueryTime(day, seg);
  const modes = seg.transitModes ? seg.transitModes.join(',') : '';
  const key = `tr:${r5(a.lat)},${r5(a.lng)};${r5(b.lat)},${r5(b.lng)}@${q.proxy ? `wd${new Date(`${day.date}T12:00:00Z`).getUTCDay()}` : day.date}T${seg.depTime}${modes ? `/${modes}` : ''}`;
  const hit = state.trLive[key];
  if (hit && Date.now() - hit.t < TRANSITOUS_CACHE_MS) return hit.r;
  const get = async (url) => { const res = await fetch(url); if (!res.ok) throw new Error(`Transitous ${res.status}`); return (await res.json()).itineraries?.filter((x) => x.legs?.length) || []; };
  let its, modeMiss = false;
  try {
    const search = async () => {
      const base = `https://api.transitous.org/api/v5/plan?fromPlace=${a.lat},${a.lng}&toPlace=${b.lat},${b.lng}&time=${q.at.toISOString()}&numItineraries=3`;
      // trip.json의 transitModes(예: ["FERRY"])가 있으면 그 수단으로 먼저 찾고, 없으면 제한 없이 다시 찾는다
      let r = await get(modes ? `${base}&transitModes=${modes}` : base);
      if (!r.length && modes) { r = await get(base); modeMiss = r.length > 0; }
      return r;
    };
    its = await search();
    // 여행일 시간표가 아직 없으면 같은 요일 현재 시간표로 다시 조회
    if (!its.length && !q.proxy) { q = transitQueryTime(day, seg, true); modeMiss = false; its = await search(); }
  } catch (e) {
    const old = hit || trFallback(key); // 오프라인이면 오래된 결과(다른 날짜·요일 기준이라도)를 보여준다
    if (old) return { ...old.r, stale: true };
    throw e;
  }
  if (!its.length) return null;
  // 도착이 가장 이른 경로를 고르되, 환승 1회마다 6분 손해로 쳐서 단순한 경로를 우선한다
  const score = (x) => new Date(x.endTime).getTime() + (x.transfers || 0) * 6 * 60e3;
  const best = its.reduce((p, c) => (score(c) < score(p) ? c : p));
  const pieces = best.legs.map((l) => ({ walk: l.mode === 'WALK', path: l.legGeometry?.points ? decodePolyline(l.legGeometry.points, l.legGeometry.precision ?? 6) : [] }));
  const path = pieces.flatMap((pc) => pc.path);
  const meters = Math.round(best.legs.reduce((sum, l, k) => sum + (l.distance ?? pathLength(pieces[k].path)), 0));
  const lines = [...new Set(best.legs.filter((l) => l.mode !== 'WALK').map(legLabel))];
  const r = {
    meters, seconds: Math.round((new Date(best.endTime) - new Date(best.startTime)) / 1000), path, pieces,
    lines: lines.length ? lines : ['도보가 더 빠름'], source: 'transitous', asOf: q.proxy ? q.ymd : null, modeMiss,
  };
  state.trLive[key] = { t: Date.now(), r }; LS.set(KEY.transit, state.trLive);
  return r;
}
/** 같은 출발·도착·수단으로 저장한 결과 중 같은 시각 것 → 가장 최근 것 */
function trFallback(key) {
  const at = key.indexOf('@'), head = key.slice(0, at + 1), rest = key.slice(at + 1);
  const tail = (r) => r.slice(r.indexOf('T')); // "T09:00/FERRY"
  let best = null;
  for (const [k, v] of Object.entries(state.trLive)) {
    if (!k.startsWith(head) || (k.split('/')[1] || '') !== (rest.split('/')[1] || '')) continue;
    const score = (tail(k.slice(at + 1)) === tail(rest) ? 1e15 : 0) + v.t;
    if (!best || score > best.score) best = { score, ...v };
  }
  return best;
}
async function safeTransitous(day, seg) {
  try { return (await routeTransitous(day, seg)) || { unknown: 'fail' }; } catch (e) { console.warn('Transitous 실패', e); return { unknown: 'fail' }; }
}

/* ---------------- 날씨 (Open-Meteo, 키 없음, 16일 이내 예보만) ---------------- */
const WX_TTL = 3 * 36e5;
function wxText(code) {
  if (code == null) return '';
  if (code === 0) return '맑음'; if (code <= 2) return '구름 조금'; if (code === 3) return '흐림';
  if (code <= 48) return '안개'; if (code <= 57) return '이슬비'; if (code <= 67) return '비';
  if (code <= 77) return '눈'; if (code <= 82) return '소나기'; return '뇌우';
}
function todayYMD(tz) { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
const wxDaysAhead = (day) => (Date.parse(`${day.date}T00:00:00Z`) - Date.parse(`${todayYMD(state.trip.timezone)}T00:00:00Z`)) / 864e5;
/** 하루 예보(마지막 장소 기준). 저장본이 3시간 안이면 그대로, 실패하면 오래된 저장본 */
async function fetchWeather(day, force = false) {
  const c = coordOf(day.stops[day.stops.length - 1].place) || coordOf(day.stops[0].place); if (!c) return null;
  const tz = state.trip.timezone;
  const key = `${day.date}@${r5(c.lat)},${r5(c.lng)}`;
  const cache = LS.get(KEY.wx, {});
  if (!force && cache[key] && Date.now() - cache[key].t < WX_TTL) return cache[key].w;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${c.lat}&longitude=${c.lng}&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&timezone=${encodeURIComponent(tz)}&start_date=${day.date}&end_date=${day.date}`;
    const j = await (await fetch(url)).json();
    if (j.error || !j.daily) throw new Error(j.reason || 'no data');
    const d = j.daily;
    const w = { max: d.temperature_2m_max[0], min: d.temperature_2m_min[0], pop: d.precipitation_probability_max?.[0], code: d.weather_code?.[0] };
    cache[key] = { t: Date.now(), w }; LS.set(KEY.wx, cache);
    return w;
  } catch (e) { console.warn('날씨 실패', e); return cache[key]?.w || null; }
}
async function loadWeather(day) {
  const el = $('#wx'); if (!el) return;
  const climate = state.trip.climate ? `<span>${esc(state.trip.climate)}</span>` : '';
  const ahead = wxDaysAhead(day);
  if (ahead < 0 || ahead > 15) { el.innerHTML = climate ? `${climate}<span class="wx-src">예보는 16일 전부터</span>` : ''; return; }
  const w = await fetchWeather(day);
  if (!$('#wx') || state.trip.days[state.dayIdx] !== day) return;
  $('#wx').innerHTML = w
    ? `<b>${wxText(w.code)}</b><span>${Math.round(w.max)}° / ${Math.round(w.min)}°</span>${w.pop != null ? `<span>강수 ${w.pop}%</span>` : ''}<a class="wx-src" href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo 예보</a>`
    : climate;
}

/* ---------------- 지도 뷰 ---------------- */
// 아이콘: lucide 선 아이콘(stroke 1.5)을 인라인으로
const ICON = {
  bed: '<path d="M2 4v16"/><path d="M2 8h18a2 2 0 0 1 2 2v10"/><path d="M2 17h20"/><path d="M6 8v9"/>',
  ext: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  nav: '<polygon points="3 11 22 2 13 21 11 13 3 11"/>',
  drag: '<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"/>',
  up: '<path d="m18 15-6-6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
};
const icon = (name, size = 16, sw = 1.5) => `<svg class="ic" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;
const BED = icon('bed', 14, 2);
// 서명: 노선도식 역 표시. 방문지는 흰 원 + 진한 테두리 + 번호, 숙소는 둥근 사각 '종점'
/* 장소 종류별 색: 지도 핀·목록 번호·범례에 같은 색을 쓴다 */
const CAT = { hotel: { label: '숙소', color: '#4f46e5' }, food: { label: '식당', color: '#d9480f' }, sight: { label: '관광지', color: '#0b7285' }, shop: { label: '쇼핑·마트', color: '#c2255c' }, transit: { label: '교통', color: '#1c7ed6' } };
const NEAR_CAT = { food: 'food', mart: 'shop', wholesale: 'shop', clothes: 'shop', outlet: 'shop' };
function catOf(id) {
  const pl = state.trip.places[id] || {};
  if (pl.cat && CAT[pl.cat]) return pl.cat;
  if (pl.type === 'hotel') return 'hotel';
  if (pl.food) return 'food';
  if (pl.area === '공항' || /역$|Caltrain|BART|선착장|승차장|공항/.test(pl.name || '')) return 'transit';
  return 'sight';
}
function markerHTML(m) { const c = CAT[m.cat]; return `<div data-cat="${esc(m.cat || '')}" class="marker${c ? ' cat' : ''}${m.hotel ? ' hotel' : ''}${m.label.length > 2 ? ' wide' : ''}${m.small ? ' sm' : ''}${m.near ? ' near' : ''}"${c ? ` style="--cat:${c.color}"` : ''}>${m.hotel ? BED : esc(m.label)}</div>`; }
// 이동수단 색이 아주 어두우면(우버 검정) 다크 화면의 목록에서는 밝은 회색으로 보이게 표시
function modeAttrs(mode) {
  const c = String(mode.color || '#888').replace('#', '');
  const v = c.length === 3 ? c.split('').map((x) => x + x).join('') : c;
  const lum = [0, 2, 4].map((k) => parseInt(v.slice(k, k + 2), 16) / 255).reduce((a, x, k) => a + x * [0.2126, 0.7152, 0.0722][k], 0);
  return `style="--mc:${mode.color}"${lum < 0.12 ? ' data-ink' : ''}`;
}
const isInk = (mode) => modeAttrs(mode).includes('data-ink');
function segStyle(seg) {
  if (seg.status === 'unknown') return { color: seg.mode.color, weight: 3, opacity: 0.55, dash: 'long' };
  return { color: seg.mode.color, weight: 5, opacity: 0.92, dash: seg.mode.dashed ? 'dot' : null };
}
/** 구간을 그릴 조각들. 대중교통 경로 안의 걷는 구간(환승·역까지)은 도보 스타일로 그린다. */
function segPieces(seg) {
  if (!seg.path?.length) return [];
  const base = segStyle(seg);
  if (!seg.pieces?.length || seg.status !== 'ok') return [{ path: seg.path, st: base }];
  const walk = state.trip.modes.walk || { color: '#f29900' };
  return seg.pieces.filter((pc) => pc.path?.length > 1).map((pc) => ({ path: pc.path, st: pc.walk && seg.mode.routeMode !== 'WALK' ? { color: walk.color, weight: 4, opacity: 0.9, dash: 'dot' } : base }));
}

/** 겹치는 핀 펼치기: 화면에서 30px 안에 모인 핀을 중심 둘레의 원에 나눠 놓는다(줌에 따라 다시 계산, 실제 좌표는 그대로) */
const SPREAD_PX = 30;
function spreadLayout(items, zoom) {
  const W = 256 * 2 ** zoom, toRad = Math.PI / 180;
  const px = (it) => ({ x: ((it.lng + 180) / 360) * W, y: (0.5 - Math.log(Math.tan(Math.PI / 4 + (it.lat * toRad) / 2)) / (2 * Math.PI)) * W });
  const P = items.map(px), par = items.map((_, i) => i);
  const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    if (Math.hypot(P[i].x - P[j].x, P[i].y - P[j].y) < SPREAD_PX) par[find(i)] = find(j);
  }
  let out = new Map();
  for (let round = 0; round < 4; round++) { // 펼친 핀이 옆 핀과 다시 겹치면 그 무리까지 묶어 다시 펼친다
    const groups = new Map(); items.forEach((_, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); });
    const F = P.map((q) => ({ ...q }));
    groups.forEach((idxs) => {
      if (idxs.length < 2) return;
      idxs.sort((a, c) => String(items[a].id).localeCompare(String(items[c].id)));
      const cx = idxs.reduce((t, i) => t + P[i].x, 0) / idxs.length, cy = idxs.reduce((t, i) => t + P[i].y, 0) / idxs.length;
      const R = Math.max(24, 12 * idxs.length), a0 = idxs.length === 2 ? Math.PI : -Math.PI / 2;
      idxs.forEach((i, k) => { const a = a0 + (2 * Math.PI * k) / idxs.length; F[i] = { x: cx + R * Math.cos(a), y: cy + R * Math.sin(a) }; });
    });
    let merged = false;
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      if (find(i) !== find(j) && Math.hypot(F[i].x - F[j].x, F[i].y - F[j].y) < 24) { par[find(i)] = find(j); merged = true; }
    }
    out = new Map(items.map((it, i) => {
      if (F[i].x === P[i].x && F[i].y === P[i].y) return [it.id, { lat: it.lat, lng: it.lng }];
      const n = Math.PI - (2 * Math.PI * F[i].y) / W;
      return [it.id, { lat: (Math.atan(Math.sinh(n)) * 180) / Math.PI, lng: (F[i].x / W) * 360 - 180 }];
    }));
    if (!merged) break;
  }
  return out;
}
class LeafletView {
  constructor(el) {
    this.map = L.map(el, { zoomControl: false, attributionControl: true }).setView([37.6, -122.2], 9);
    L.control.zoom({ position: 'topright' }).addTo(this.map);
    this.map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, crossOrigin: true, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(this.map);
    this.lines = L.layerGroup().addTo(this.map);
    this.pins = L.layerGroup().addTo(this.map);
    this.segLayers = new Map(); this.markerById = new Map(); this.items = new Map();
    this.map.on('zoomend', () => this.relayout());
  }
  setZones(list, hot = []) {
    this.zoneLayer ||= L.layerGroup().addTo(this.map); this.zoneLayer.clearLayers();
    hot.forEach((h) => L.rectangle(h.bounds, { color: HOT_COLOR, weight: 0, fillColor: HOT_COLOR, fillOpacity: hotOpacity(h) }).addTo(this.zoneLayer).bindPopup(hotInfo(h)));
    list.forEach((z) => L.polygon(z.polygon, { color: z.color, weight: 3, fillColor: z.color, fillOpacity: 0.3 }).addTo(this.zoneLayer).bindPopup(zoneInfo(z)).bindTooltip(`⚠ ${z.label || z.name}`, { permanent: true, direction: 'center', className: 'zone-label' }));
  }
  clear() { this.lines.clearLayers(); this.pins.clearLayers(); this.segLayers.clear(); this.markerById.clear(); this.items.clear(); }
  removeMarker(id) { const mk = this.markerById.get(id); if (mk) { this.pins.removeLayer(mk); this.markerById.delete(id); this.items.delete(id); } }
  relayout() {
    const pos = spreadLayout([...this.items.values()], this.map.getZoom());
    this.markerById.forEach((mk, id) => { const p = pos.get(id); if (p) mk.setLatLng([p.lat, p.lng]); });
  }
  addMarker(m) {
    const icon = L.divIcon({ className: 'pin-icon', html: markerHTML(m), iconSize: null, iconAnchor: m.small ? [10, 10] : [13, 13] });
    const mk = L.marker([m.lat, m.lng], { icon, zIndexOffset: m.hotel ? 0 : 100, title: m.title }).addTo(this.pins);
    mk.bindPopup(typeof m.popup === 'function' ? () => m.popup() : m.popup, { closeButton: false, offset: [0, -8], maxWidth: 300 });
    this.markerById.set(m.id, mk); this.items.set(m.id, { id: m.id, lat: m.lat, lng: m.lng });
    clearTimeout(this._rl); this._rl = setTimeout(() => this.relayout(), 0);
  }
  setSeg(seg) {
    const old = this.segLayers.get(seg.i); if (old) old.forEach((l) => this.lines.removeLayer(l));
    const ls = [];
    for (const { path, st } of segPieces(seg)) {
      const dash = st.dash === 'dot' ? '1 9' : st.dash === 'long' ? '6 8' : null;
      if (!st.dash) ls.push(L.polyline(path, { color: '#fff', weight: st.weight + 4, opacity: 0.8, lineCap: 'round', interactive: false, casing: true }));
      const line = L.polyline(path, { color: st.color, weight: st.weight, opacity: st.opacity, dashArray: dash, lineCap: 'round', lineJoin: 'round', baseW: st.weight });
      line.on('click', () => focusSeg(seg.i, false));
      ls.push(line);
    }
    ls.forEach((l) => l.addTo(this.lines));
    this.segLayers.set(seg.i, ls);
  }
  showFlight(g, f) { // Leaflet은 경도를 이어 붙인 점으로 그려 날짜변경선을 건넌다
    const pop = flightPopup(f, g);
    L.polyline(g.pts, { color: '#fff', weight: 7, opacity: 0.8, lineCap: 'round', interactive: false }).addTo(this.lines);
    L.polyline(g.pts, { color: '#1c7ed6', weight: 3, opacity: 0.95, dashArray: '8 8', lineCap: 'round' }).addTo(this.lines).bindPopup(pop);
    const end = g.pts[g.pts.length - 1];
    this.addMarker({ id: 'fl-a', lat: g.pts[0][0], lng: g.pts[0][1], label: f.from, cat: 'transit', title: g.A.name, popup: pop });
    this.addMarker({ id: 'fl-b', lat: end[0], lng: end[1], label: f.to, cat: 'transit', title: g.B.name, popup: pop });
    this.addMarker({ id: 'fl-m', lat: g.mid[0], lng: g.mid[1], label: '✈', cat: 'transit', small: true, title: f.flightNo || '항공편', popup: pop });
    this.fit(g.pts);
  }
  fit(points) { if (points.length) this.map.fitBounds(L.latLngBounds(points), { paddingTopLeft: [24, 44], paddingBottomRight: [24, 56], maxZoom: 16 }); }
  focusMarker(id) { const mk = this.markerById.get(id); if (mk) { this.map.setView(mk.getLatLng(), Math.max(this.map.getZoom(), 15)); mk.openPopup(); } }
  highlight(i) {
    this.segLayers.forEach((ls, k) => ls.forEach((l) => { if (!l.options.casing) l.setStyle({ weight: k === i ? l.options.baseW + 3 : l.options.baseW }); }));
  }
  resize() { this.map.invalidateSize(); }
  showMe(lat, lng, acc) {
    if (!this.me) {
      this.meAcc = L.circle([lat, lng], { radius: acc, color: '#1a73e8', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(this.map);
      this.me = L.circleMarker([lat, lng], { radius: 7, color: '#fff', weight: 2, fillColor: '#1a73e8', fillOpacity: 1 }).addTo(this.map).bindPopup('현재 위치');
    } else { this.me.setLatLng([lat, lng]); this.meAcc.setLatLng([lat, lng]).setRadius(acc); }
    this.map.setView([lat, lng], Math.max(this.map.getZoom(), 15));
  }
  /** 숙소 위치 고르기: 다음 한 번의 클릭(휴대폰은 탭) 위치를 넘긴다 */
  pickOnce(cb) {
    this.cancelPick();
    this.map.getContainer().classList.add('picking');
    this.pickHandler = (e) => { this.cancelPick(); cb(e.latlng.lat, e.latlng.lng); };
    this.map.once('click', this.pickHandler);
  }
  cancelPick() {
    if (this.pickHandler) this.map.off('click', this.pickHandler);
    this.pickHandler = null; this.map.getContainer().classList.remove('picking');
  }
}

class GoogleView {
  async init(el) {
    const { Map: GMap } = await google.maps.importLibrary('maps'); // 내장 Map과 이름이 겹치지 않게
    const { AdvancedMarkerElement } = await google.maps.importLibrary('marker');
    this.AME = AdvancedMarkerElement;
    this.map = new GMap(el, { center: { lat: 37.6, lng: -122.2 }, zoom: 9, mapId: 'DEMO_MAP_ID', disableDefaultUI: true, zoomControl: true, zoomControlOptions: { position: google.maps.ControlPosition?.RIGHT_TOP }, gestureHandling: 'greedy', clickableIcons: false });
    gCount('maps', 1, 'maps'); // 지도 로드 1회(Dynamic Maps)
    this.info = new google.maps.InfoWindow({ headerDisabled: true, maxWidth: 260 }); // 위쪽 빈 머리글 영역을 없앤다
    this.map.addListener('click', () => this.info.close()); // 머리글(닫기 버튼)이 없으니 지도를 누르면 닫힌다
    this.segLayers = new Map(); this.markers = new Map();
    this.map.addListener('zoom_changed', () => this.relayout());
    return this;
  }
  showFlight(g, f) { // Google은 geodesic 선이 날짜변경선을 알아서 건넌다
    const pop = flightPopup(f, g);
    const line = new google.maps.Polyline({ path: [{ lat: g.A.lat, lng: g.A.lng }, { lat: g.B.lat, lng: g.B.lng }], geodesic: true, map: this.map, strokeOpacity: 0, zIndex: 2,
      icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 0.95, strokeColor: '#1c7ed6', scale: 3 }, offset: '0', repeat: '14px' }] });
    line.addListener('click', (e) => { this.info.setContent(pop); this.info.setPosition(e.latLng); this.info.open({ map: this.map }); });
    this.extra = [...(this.extra || []), line];
    const [mla, mlo] = g.wrapped[32];
    this.addMarker({ id: 'fl-a', lat: g.A.lat, lng: g.A.lng, label: f.from, cat: 'transit', title: g.A.name, popup: pop });
    this.addMarker({ id: 'fl-b', lat: g.B.lat, lng: g.B.lng, label: f.to, cat: 'transit', title: g.B.name, popup: pop });
    this.addMarker({ id: 'fl-m', lat: mla, lng: mlo, label: '✈', cat: 'transit', small: true, title: f.flightNo || '항공편', popup: pop });
    this.fit(g.wrapped);
  }
  setZones(list, hot = []) {
    (this.zonePolys || []).forEach((p) => { p.setMap(null); if (p._label) p._label.map = null; });
    (this.hotRects || []).forEach((r) => r.setMap(null));
    this.hotRects = hot.map((h) => { const r = new google.maps.Rectangle({ bounds: { south: h.bounds[0][0], west: h.bounds[0][1], north: h.bounds[1][0], east: h.bounds[1][1] }, strokeWeight: 0, fillColor: HOT_COLOR, fillOpacity: hotOpacity(h), map: this.map, zIndex: 0 });
      r.addListener('click', (e) => { this.info.setContent(hotInfo(h)); this.info.setPosition(e.latLng); this.info.open({ map: this.map }); }); return r; });
    this.zonePolys = list.map((z) => { const p = new google.maps.Polygon({ paths: z.polygon.map(([lat, lng]) => ({ lat, lng })), strokeColor: z.color, strokeWeight: 3, strokeOpacity: 0.95, fillColor: z.color, fillOpacity: 0.3, map: this.map, zIndex: 1 });
      const c = z.polygon.reduce((a, [la, lo]) => [a[0] + la / z.polygon.length, a[1] + lo / z.polygon.length], [0, 0]);
      const el = document.createElement('div'); el.className = 'zone-label'; el.textContent = `⚠ ${z.label || z.name}`;
      p._label = new this.AME({ map: this.map, position: { lat: c[0], lng: c[1] }, content: el, zIndex: 1 });
      p.addListener('click', (e) => { this.info.setContent(zoneInfo(z)); this.info.setPosition(e.latLng); this.info.open({ map: this.map }); }); return p; });
  }
  removeMarker(id) { const r = this.markers.get(id); if (r) { r.mk.map = null; this.markers.delete(id); } }
  relayout() {
    const pos = spreadLayout([...this.markers.entries()].map(([id, r]) => ({ id, lat: r.m.lat, lng: r.m.lng })), this.map.getZoom() || 10);
    this.markers.forEach((r, id) => { const p = pos.get(id); if (p) r.mk.position = { lat: p.lat, lng: p.lng }; });
  }
  clear() { this.segLayers.forEach((ls) => ls.forEach((l) => l.setMap(null))); this.markers.forEach((m) => (m.map = null)); this.segLayers.clear(); this.markers.clear(); this.info.close(); (this.extra || []).forEach((l) => l.setMap(null)); this.extra = []; }
  addMarker(m) {
    const el = document.createElement('div'); el.innerHTML = markerHTML(m);
    const content = el.firstElementChild;
    content.style.transform = 'translateY(50%)'; // 기본 기준점(아래 가운데)을 원 중심으로 맞춤
    const mk = new this.AME({ map: this.map, position: { lat: m.lat, lng: m.lng }, content, title: m.title, zIndex: m.hotel ? 1 : 10 });
    mk.addListener('click', () => { this.info.setContent(typeof m.popup === 'function' ? m.popup() : m.popup); this.info.open({ map: this.map, anchor: mk }); });
    this.markers.set(m.id, { mk, m });
    clearTimeout(this._rl); this._rl = setTimeout(() => this.relayout(), 0);
  }
  setSeg(seg) {
    const old = this.segLayers.get(seg.i); if (old) old.forEach((l) => l.setMap(null));
    const ls = [];
    for (const pc of segPieces(seg)) {
      const st = pc.st;
      const path = pc.path.map(([lat, lng]) => ({ lat, lng }));
      const opts = { path, map: this.map, strokeColor: st.color, strokeWeight: st.weight, strokeOpacity: st.opacity, zIndex: 2 };
      if (st.dash === 'dot') Object.assign(opts, { strokeOpacity: 0, icons: [{ icon: { path: google.maps.SymbolPath.CIRCLE, fillOpacity: 1, fillColor: st.color, strokeOpacity: 0, scale: 3 }, offset: '0', repeat: '11px' }] });
      if (st.dash === 'long') Object.assign(opts, { strokeOpacity: 0, icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: st.opacity, strokeColor: st.color, scale: 3 }, offset: '0', repeat: '14px' }] });
      if (!st.dash) ls.push(new google.maps.Polyline({ path, map: this.map, strokeColor: '#fff', strokeWeight: st.weight + 4, strokeOpacity: 0.8, zIndex: 1, clickable: false }));
      const line = new google.maps.Polyline(opts); line.addListener('click', () => focusSeg(seg.i, false));
      line.baseW = st.dash ? null : st.weight; ls.push(line);
    }
    this.segLayers.set(seg.i, ls);
  }
  fit(points) {
    if (!points.length) return;
    const b = new google.maps.LatLngBounds(); points.forEach(([lat, lng]) => b.extend({ lat, lng }));
    this.map.fitBounds(b, { top: 44, right: 24, bottom: 56, left: 24 });
    if (points.length === 1) this.map.setZoom(15);
  }
  focusMarker(id) { const r = this.markers.get(id); if (r) { this.map.panTo({ lat: r.m.lat, lng: r.m.lng }); if (this.map.getZoom() < 15) this.map.setZoom(15); this.info.setContent(r.m.popup); this.info.open({ map: this.map, anchor: r.mk }); } }
  highlight(i) { this.segLayers.forEach((ls, k) => ls.forEach((l) => { if (l.baseW) l.setOptions({ strokeWeight: k === i ? l.baseW + 3 : l.baseW }); })); }
  resize() { /* Google 지도는 자동으로 크기 조정 */ }
  showMe(lat, lng) {
    if (!this.me) { const el = document.createElement('div'); el.className = 'me-dot'; el.style.transform = 'translateY(50%)'; this.me = new this.AME({ map: this.map, position: { lat, lng }, content: el, title: '현재 위치', zIndex: 100 }); }
    else this.me.position = { lat, lng };
    this.map.panTo({ lat, lng }); if (this.map.getZoom() < 15) this.map.setZoom(15);
  }
  pickOnce(cb) {
    this.cancelPick();
    this.pickL = google.maps.event.addListenerOnce(this.map, 'click', (e) => { this.pickL = null; cb(e.latLng.lat(), e.latLng.lng()); });
  }
  cancelPick() { if (this.pickL) google.maps.event.removeListener(this.pickL); this.pickL = null; }
}

/* ---------------- 렌더링 ---------------- */
function renderTabs() {
  const tabs = $('#tabs');
  tabs.innerHTML = `<button class="tab tab-all" role="tab" id="tabAll" aria-selected="${state.dayIdx === -1}" aria-controls="day" data-idx="-1"><b>전체</b><span>${state.trip.days.length}일</span></button>` + state.trip.days.map((d, idx) => {
    const p = dateParts(d.date);
    const today = d.date === tripNow().date;
    return `<button class="tab${today ? ' is-today' : ''}" role="tab" id="tab${idx}" aria-selected="${idx === state.dayIdx}" aria-controls="day" data-idx="${idx}"><b>${d.day}일차</b><span>${today ? '오늘' : `${p.m}/${p.d} ${p.wd}`}</span></button>`;
  }).join('');
}
/* ---------------- 주의 구역: 대략적인 범위를 지도에 겹쳐 그리고, 도보 경로가 지나면 알린다 ---------------- */
state.zones = [];
const zonesOn = () => LS.get(KEY.zones, true) !== false;
function inPoly(lat, lng, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i], [yj, xj] = poly[j];
    if ((xi > lng) !== (xj > lng) && lat < ((yj - yi) * (lng - xi)) / (xj - xi) + yi) c = !c;
  }
  return c;
}
function zonePathHits(path, withHot) {
  const hit = new Set();
  for (const z of state.zones) for (const [la, lo] of path) if (inPoly(la, lo, z.polygon)) { hit.add(z.name); break; }
  if (withHot && state.inc?.hotOut.size) { // 주의 구역 밖의 "사건 많은 칸"(밤에만 알림): 50m 간격으로 촘촘히 확인
    outer: for (let k = 1; k < path.length; k++) {
      const [a1, o1] = path[k - 1], [a2, o2] = path[k], n = Math.max(1, Math.ceil(distM({ lat: a1, lng: o1 }, { lat: a2, lng: o2 }) / 50));
      for (let j = 0; j <= n; j++) if (state.inc.hotOut.has(incKey(a1 + ((a2 - a1) * j) / n, o1 + ((o2 - o1) * j) / n))) { hit.add(HOT_NAME); break outer; }
    }
  }
  return [...hit];
}
/** 걸어서 지나는 주의 구역 이름. dep(출발 분)이 밤이면 통계상 강도·폭행 신고가 많은 칸도 넣는다 */
function segZoneNames(seg, dep = null) {
  if ((!state.zones.length && !state.inc) || seg.status !== 'ok') return [];
  const paths = [];
  if (seg.mode.routeMode === 'WALK' && seg.path) paths.push(seg.path);
  (seg.pieces || []).forEach((p) => { if (p.walk && p.path) paths.push(p.path); });
  const night = isNight(dep);
  return [...new Set(paths.flatMap((p) => zonePathHits(p, night)))];
}
const zoneInfo = (z) => `<b>${esc(z.name)}</b><br>${esc(z.why)}${z.stat ? `<br><span class="zone-stat">${esc(z.stat)}</span>` : ''}<br><span class="muted">대략적인 범위예요. 특히 밤에는 이 구역 밖 길로 돌아가는 걸 권해요.</span>`;
function applyZones() { state.view?.setZones?.(zonesOn() ? state.zones : [], zonesOn() ? state.inc?.hot || [] : []); }

/* ---------------- 공식 사건 통계: SFPD 사건 보고서(DataSF, PDDL) → data/sf-incidents-grid.json ---------------- */
// 약 150m 칸별 최근 12개월 신고 건수(강도·폭행 p, 그중 밤 pn, 절도 t, 그중 밤 tn, 차량 털이 tv). tools/build-sf-incidents.mjs로 갱신.
// 신고 기준이라 실제 위험과 같지 않다. 문구는 "신고 건수"로만 말하고 단정하지 않는다.
const HOT_COLOR = '#e8590c', HOT_NAME = '강도·폭행 신고가 많은 곳';
const NIGHT_FROM = 17 * 60 + 50, NIGHT_TO = 6 * 60; // 2월 샌프란시스코 일몰 17:50 전후 ~ 06:00
const isNight = (min) => min != null && (((min % 1440) + 1440) % 1440 >= NIGHT_FROM || ((min % 1440) + 1440) % 1440 < NIGHT_TO);
let incKey = () => '';
function initIncidents(G) {
  if (!G?.cells?.length) return;
  const C = G.cell, at = new Map(G.cells.map((c) => [`${c[0]},${c[1]}`, c]));
  incKey = (lat, lng) => `${Math.floor((lng - C.lng0) / C.lng)},${Math.floor((lat - C.lat0) / C.lat)}`;
  const center = (c) => ({ lat: C.lat0 + (c[1] + 0.5) * C.lat, lng: C.lng0 + (c[0] + 0.5) * C.lng });
  const cut = Object.fromEntries(G.pct.cellP)[98];
  const inZone = (p) => state.zones.some((z) => inPoly(p.lat, p.lng, z.polygon));
  const hot = G.cells.filter((c) => c[2] >= cut).map((c) => {
    const ctr = center(c);
    return { key: `${c[0]},${c[1]}`, p: c[2], pn: c[3], t: c[4], ctr, inZone: inZone(ctr), bounds: [[C.lat0 + c[1] * C.lat, C.lng0 + c[0] * C.lng], [C.lat0 + (c[1] + 1) * C.lat, C.lng0 + (c[0] + 1) * C.lng]] };
  });
  state.inc = { G, at, hot, hotOut: new Set(hot.filter((h) => !h.inZone).map((h) => h.key)), cut };
  // 주의 구역마다: 칸 평균 대비 몇 배, 밤 비중
  const mean = G.cells.reduce((a, c) => a + c[2], 0) / G.cells.length;
  state.zones.forEach((z) => {
    const cs = G.cells.filter((c) => { const m = center(c); return inPoly(m.lat, m.lng, z.polygon); });
    const p = cs.reduce((a, c) => a + c[2], 0), pn = cs.reduce((a, c) => a + c[3], 0);
    if (cs.length && p) z.stat = `SFPD 신고(${G.period.from}~${G.period.to}): 강도·폭행이 시 평균의 약 ${(p / cs.length / mean).toFixed(1)}배, 그중 ${Math.round((pn / p) * 100)}%가 밤(18~06시)`;
  });
}
/** 좌표 주변 반경(기본 300m)의 12개월 신고 건수와 시 전체에서의 위치. SF 자료 범위 밖이면 null */
function incAround(c, R) {
  const I = state.inc; if (!I || !c) return null;
  const { G, at } = I, C = G.cell; R ||= G.radius;
  if (c.lat < 37.70 || c.lat > 37.84 || c.lng < -122.53 || c.lng > -122.35) return null;
  const [ix, iy] = incKey(c.lat, c.lng).split(',').map(Number);
  const kx = 111320 * Math.cos((c.lat * Math.PI) / 180), rx = Math.ceil(R / (C.lng * kx)), ry = Math.ceil(R / (C.lat * 111320));
  const o = { p: 0, pn: 0, t: 0, tn: 0, tv: 0 };
  for (let dx = -rx; dx <= rx; dx++) for (let dy = -ry; dy <= ry; dy++) {
    if (Math.hypot(dx * C.lng * kx, dy * C.lat * 111320) > R) continue;
    const x = at.get(`${ix + dx},${iy + dy}`); if (x) { o.p += x[2]; o.pn += x[3]; o.t += x[4]; o.tn += x[5]; o.tv += x[6]; }
  }
  const top = (v, q) => { let k = 0; for (const [pc, th] of q) if (v >= th && th > 0) k = pc; return k; };
  return { ...o, pTop: top(o.p, G.pct.radiusP), tTop: top(o.t, G.pct.radiusT) };
}
const topTxt = (k) => (k ? `시 상위 ${100 - k}%` : '시 중간 이하');
/** "주변 300m 강도·폭행 139건(시 상위 5%, 밤 46%) · 절도 633건(시 상위 1%)" */
function incText(a) {
  if (!a) return '';
  return `주변 ${state.inc.G.radius}m 12개월 신고: 강도·폭행 ${a.p}건(${topTxt(a.pTop)}${a.p ? `, 밤 ${Math.round((a.pn / a.p) * 100)}%` : ''}) · 절도 ${a.t}건(${topTxt(a.tTop)})`;
}
const hotOpacity = (h) => Math.min(0.5, 0.18 + (h.p / (state.inc.cut * 4)) * 0.3);
const hotInfo = (h) => `<b>${HOT_NAME}</b><br>이 칸(약 150m) 12개월 강도·폭행 신고 ${h.p}건(밤 ${Math.round((h.pn / Math.max(1, h.p)) * 100)}%), 절도 ${h.t}건. 시 전체 칸 중 상위 2%예요.<br><span class="muted">SFPD 신고 기준(DataSF, ${esc(state.inc.G.period.from)}~${esc(state.inc.G.period.to)}). 실제 위험과 다를 수 있어요.</span>`;
/** 장소 안내 한 줄: 숙소는 항상, 다른 장소는 강도·폭행이 시 상위 10% 안일 때만 */
function incStopHTML(id) {
  const pl = placeOf(id), a = incAround(coordOf(id)); if (!a) return '';
  if (pl.type !== 'hotel' && a.pTop < 90) return '';
  return `<div class="inc-note${a.pTop >= 95 ? ' high' : ''}">${esc(incText(a))}${a.pTop >= 90 ? '. 휴대폰·가방은 몸 앞쪽에, 밤에는 큰길로' : ''}</div>`;
}
function renderLegend() {
  $('#legend').innerHTML = Object.values(state.trip.modes).map((m) => `<span><i style="border-color:${m.color}" class="${m.dashed ? 'dash' : ''}"></i>${esc(m.label)}</span>`).join('')
    + Object.entries(CAT).map(([k, c]) => `<button type="button" class="cat-toggle" data-cat-toggle="${k}" aria-pressed="${!catHidden().includes(k)}" title="${esc(c.label)} 핀 ${catHidden().includes(k) ? '보이기' : '숨기기'}"><b class="dot" style="background:${c.color}"></b>${esc(c.label)}</button>`).join('')
    + (catHidden().length ? '<button type="button" class="cat-toggle all" data-cat-toggle="*">모두 보기</button>' : '')
    + (state.zones.length ? `<button type="button" class="zone-toggle" data-zones-toggle aria-pressed="${zonesOn()}" title="빨간 범위: 여행 안내 기준 주의 구역 · 주황 칸: SFPD 강도·폭행 신고 상위 2% 칸"><b class="dot zone"></b>주의 구역 ${zonesOn() ? '켬' : '끔'}</button>` : '');
}
function feeText(p) {
  if (!('feeUSD' in p)) return '';
  if (p.feeUSD === null) return '<span>입장료 미확인</span>';
  if (p.feeUSD === 0) return '<span>무료</span>';
  const n = state.settings.people;
  return `<span class="num">입장료 ${fmtUSD(p.feeUSD)} × ${n}명 = ${fmtUSD(round2(p.feeUSD * n))}</span>`;
}
const PRICE_TXT = { FREE: '무료', INEXPENSIVE: '$', MODERATE: '$$', EXPENSIVE: '$$$', VERY_EXPENSIVE: '$$$$' };
/** 식당 정보 줄. Google 모드에서 받은 평점·가격대는 메모리에만 두고 저장하지 않는다. */
function foodHTML(id, pl) {
  const f = pl.food; if (!f) return '';
  const live = state.gLive[id];
  const rating = live?.rating != null ? `<span class="num">★ ${live.rating.toFixed(1)}${live.count ? ` (${live.count.toLocaleString()})` : ''}</span><span class="muted">Google</span>` : f.rating != null ? `<span class="num">★ ${f.rating}</span>` : '<span class="muted">평점 미확인</span>';
  const price = live?.price ? `<span class="num">${PRICE_TXT[live.price] || ''}</span>` : f.priceLevel != null ? `<span class="num">${'$'.repeat(f.priceLevel)}</span>` : '<span class="muted">가격 미확인</span>';
  const open = live?.open != null ? `<span class="${live.open ? '' : 'caution-text'}">${live.open ? '영업 중' : '영업 종료'}</span>` : '';
  return `<div class="food" data-food="${esc(id)}"><span>${esc(f.cuisine || '')}</span>${rating}${price}${open}
    ${f.dishes?.length ? `<div class="dishes">대표 메뉴(미확인): ${f.dishes.map(esc).join(' · ')}</div>` : ''}
    ${f.note ? `<div class="muted">${esc(f.note)}</div>` : ''}</div>`;
}
/** 버튼을 눌렀을 때만 이 날 식당 평점·가격대를 불러온다(메모리 보관만, 호출 횟수는 설정에서 확인). */
/** Google 모드: 식당이 아닌 장소의 운영시간을 불러온다(메모리 보관만, 저장 안 함). */
async function gLoadHours(day) {
  if (state.engine !== 'google') return;
  const ids = hoursTargets(day); if (!ids.length) return;
  try {
    await gResolvePlaces(ids);
    const cache = LS.get(KEY.gplaces, {});
    const { Place } = await google.maps.importLibrary('places');
    for (const id of ids) {
      const pid = cache[id]?.pid; if (!pid) { state.gHours[id] = null; continue; }
      try { const pl = new Place({ id: pid }); gCount('places', 1, 'pd_ent'); await pl.fetchFields({ fields: ['regularOpeningHours'] }); state.gHours[id] = hoursFromGoogle(pl.regularOpeningHours); }
      catch (e) { console.warn('운영시간 실패', id, e); state.gHours[id] = null; }
    }
  } catch (e) { console.warn('운영시간 실패', e); }
}
const hoursTargets = (day) => [...new Set(day.stops.map((s) => s.place))].filter((id) => { const p = state.trip.places[id]; return p && !p.food && p.type !== 'hotel' && !normHours(p.hours) && !(id in state.gHours); });
async function loadHours() {
  const day = state.trip.days[state.dayIdx];
  const btn = document.querySelector('[data-load-hours]'); if (btn) { btn.disabled = true; btn.textContent = '불러오는 중…'; }
  await gLoadHours(day);
  if (state.trip.days[state.dayIdx] === day) { const keep = $('#day').scrollTop; renderDay(); $('#day').scrollTop = keep; }
}
async function loadRatings() {
  const day = state.trip.days[state.dayIdx];
  const btn = document.querySelector('[data-load-ratings]'); if (btn) { btn.disabled = true; btn.textContent = '불러오는 중…'; }
  await gLoadFood(day); await gLoadNearFood(day);
  if (state.trip.days[state.dayIdx] === day) { const keep = $('#day').scrollTop; renderDay(); $('#day').scrollTop = keep; }
}
function ratingCostEstimate(day) {
  const stops = [...new Set(day.stops.map((s) => s.place))].filter((id) => state.trip.places[id]?.food && !(id in state.gLive)).length;
  const near = nearbyOf(day).filter((n) => n.cat === 'food' && !(`near-${n.id}` in state.gLive)).length;
  return stops * 2 + near; // 식당 일정당 최대 2건(ID 확인, 평점·영업시간), 후보당 1건
}
/** Google 모드일 때 식당 평점·가격대를 불러온다(메모리 보관만). */
async function gLoadFood(day) {
  if (state.engine !== 'google') return;
  const ids = [...new Set(day.stops.map((s) => s.place))].filter((id) => state.trip.places[id]?.food && !(id in state.gLive));
  if (!ids.length) return;
  try {
    await gResolvePlaces(ids);
    const cache = LS.get(KEY.gplaces, {});
    const { Place } = await google.maps.importLibrary('places');
    for (const id of ids) {
      const pid = cache[id]?.pid; if (!pid) { state.gLive[id] = {}; continue; }
      try {
        const pl = new Place({ id: pid });
        gCount('places', 1, 'pd_ent'); await pl.fetchFields({ fields: ['rating', 'userRatingCount', 'priceLevel', 'regularOpeningHours'] });
        const hours = hoursFromGoogle(pl.regularOpeningHours); state.gHours[id] = hours; // 영업 여부는 같은 요청의 영업시간으로 계산(별도 호출 없음)
        state.gLive[id] = { rating: pl.rating ?? null, count: pl.userRatingCount ?? null, price: pl.priceLevel || null, open: hours ? openNow(hours) : null };
      } catch (e) { console.warn('식당 정보 실패', id, e); state.gLive[id] = {}; }
      document.querySelectorAll(`[data-food="${CSS.escape(id)}"]`).forEach((el) => { el.outerHTML = foodHTML(id, placeOf(id)); });
    }
  } catch (e) { console.warn('식당 정보 실패', e); }
}
function stopMetaHTML(pl, id, day) {
  const cl = id && pl.type !== 'hotel' ? closedHTML(id, day) : '';
  return `${feeText(pl)}${cl}<a class="quiet-link" href="${mapsSearchURL(pl)}" target="_blank" rel="noopener">지도${icon('ext', 12)}</a>`;
}
const isCaution = (note) => /확인|휴관|주의/.test(note || ''); // 진짜 확인이 필요한 메모만 경고색
function mapsSearchURL(p) { return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.query)}`; }
function mapsDirURL(seg) {
  const tm = { DRIVE: 'driving', WALK: 'walking', TRANSIT: 'transit' }[seg.mode.routeMode] || 'driving';
  return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(placeOf(seg.from).query)}&destination=${encodeURIComponent(placeOf(seg.to).query)}&travelmode=${tm}`;
}
/** 하루 전체를 Google 지도 앱에서 한 번에 연다(자동차 기준, 경유지 최대 9곳, 호출 아님·무료). */
function mapsDayURL(day) {
  const qs = day.stops.map((st) => placeOf(st.place).query).filter((q, i, a) => q && q !== a[i - 1]);
  if (qs.length < 2) return '';
  const mid = qs.slice(1, -1).slice(0, 9);
  const u = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(qs[0])}&destination=${encodeURIComponent(qs[qs.length - 1])}&travelmode=driving`;
  return mid.length ? `${u}&waypoints=${encodeURIComponent(mid.join('|'))}` : u;
}
function stopLabels(day) {
  // 숙소는 H 마커, 나머지는 방문 순서 번호
  let n = 0; return day.stops.map((s) => (placeOf(s.place).type === 'hotel' ? null : String(++n)));
}

function renderDay() {
  const day = state.trip.days[state.dayIdx];
  const p = dateParts(day.date);
  const labels = stopLabels(day);
  const last = day.stops[day.stops.length - 1];
  const stay = placeOf(last.place).type === 'hotel' ? placeOf(last.place) : null;
  state.segs = buildSegs(day);

  const items = [];
  const ed = state.editing;
  day.stops.forEach((s, idx) => {
    if (idx > 0) items.push(segHTML(state.segs[idx - 1]));
    const pl = placeOf(s.place);
    const hotel = pl.type === 'hotel';
    const open = state.openStops.has(`${day.day}:${idx}`);
    items.push(`<li class="stop${ed ? ' editing' : ''}${open ? ' open' : ''}" data-place="${esc(s.place)}" data-stop="${idx}">
      <span class="marker cat${hotel ? ' hotel' : ''}" style="--cat:${CAT[catOf(s.place)].color}">${hotel ? BED : labels[idx]}</span>
      <div class="stop-body"><div class="name">${esc(pl.name)}<span class="more-ic" aria-hidden="true">${icon(open ? 'up' : 'down', 14)}</span></div>
        <div class="eta" data-eta="${idx}"></div>
        <div class="stop-more">
        <div class="meta">${stopMetaHTML(pl, s.place, day)}</div>
        ${foodHTML(s.place, pl)}
        ${s.note ? `<div class="note${isCaution(s.note) ? ' caution' : ''}">${esc(s.note)}</div>` : ''}
        ${day.stops.findIndex((x) => x.place === s.place) === idx ? incStopHTML(s.place) : ''}
        ${guideOf(s.place) ? `<button type="button" class="guide-btn" data-guide="${esc(s.place)}" aria-expanded="${state.openGuides.has(s.place)}">볼 것·주의할 것${icon(state.openGuides.has(s.place) ? 'up' : 'down', 14)}</button>${state.openGuides.has(s.place) ? guideHTML(s.place) : ''}` : ''}
        ${resvBtnHTML(resvKey(day, s.place))}
        </div>
        ${ed ? editRowHTML(day, idx) : ''}</div>
      <span class="time" data-time="${idx}"></span>
    </li>`);
  });

  $('#day').innerHTML = `
    <div id="live">${liveHTML(day)}</div>
    <div class="day-head">
      <div class="eyebrow">${day.day}일차 <span>${p.m}월 ${p.d}일 ${p.wd}요일</span>
        <button class="btn-ghost sm edit-toggle" type="button" data-act="edit" aria-pressed="${ed}">${ed ? '편집 끝내기' : '일정 편집'}</button></div>
      <h2>${esc(day.title || '')}</h2>
      <div class="head-meta">
        ${stay ? `<span class="stay">${BED}${esc(stay.name)}</span>` : '<span class="stay">숙박 없음</span>'}
        ${lodgingPickHTML(day)}
        ${swapPickHTML(day)}
        <span class="wx" id="wx"></span>
        ${tzNote(day)}
        <button class="btn-ghost sm" type="button" data-act="share-day">일정 공유</button>
        <button class="btn-ghost sm" type="button" data-act="print-day">인쇄·PDF</button>
        <button class="btn-ghost sm" type="button" data-act="sos">긴급 연락처</button>
        ${mapsDayURL(day) ? `<a class="quiet-link day-dir" href="${mapsDayURL(day)}" target="_blank" rel="noopener" title="자동차 기준, 경유지 최대 9곳. 대중교통 구간은 반영되지 않아요">${icon('nav', 13)}Google 지도로 하루 열기</a>` : ''}
      </div>
    </div>
    <section class="today" aria-label="이날 이동 요약">
      <div class="strip" id="strip"></div>
      <dl class="summary" id="summary"></dl>
      <ul class="summary-note" id="summaryNote"></ul>
    </section>
    ${editBannerHTML(day)}
    ${flightsOfDay(day).filter((f) => !f.from.startsWith('SFO')).map(flightHTML).join('')}
    <div class="tl-head"><span>${state.compact && !ed ? '장소를 누르면 자세히 보여요' : ''}</span>${ed ? '' : `<button class="btn-ghost sm" type="button" data-act="compact" aria-pressed="${!state.compact}">${state.compact ? '모두 펼치기' : '간단히 보기'}</button>`}</div>
    <ol class="timeline${state.compact && !ed ? ' compact' : ''}">${items.join('')}</ol>
    ${flightsOfDay(day).filter((f) => f.from.startsWith('SFO')).map(flightHTML).join('')}
    ${ed ? addPanelHTML(day) : ''}
    ${nearbyHTML(day)}
    <div class="foot">
      <p>시각은 제안값이에요. 시각을 정하지 않은 장소는 이동시간과 머무는 시간으로 도착 시각을 계산해요(앞에 정한 시각이 있을 때만). 자동차 시간은 ${state.engine === 'google' ? 'Google 경로 기준이에요' : '교통 정체를 반영하지 않은 OpenStreetMap 추정치예요'}.</p>
      <p>대중교통은 ${state.engine === 'google' ? 'Google 경로를 쓰고, 조회 기간 밖이면 ' : ''}<a href="https://transitous.org/sources/" target="_blank" rel="noopener">Transitous</a>(공개 시간표 데이터)로 찾아요. 여행일 시간표가 아직 없으면 가장 가까운 같은 요일 시간표로 추정해요.</p>
      <p>입장료는 성인 1인 요금 × 인원이에요. 요금과 운영시간은 출발 전에 다시 확인하세요.</p>
      <p>소스·문의: <a href="https://github.com/wonithink-a11y/trip-planner" target="_blank" rel="noopener">github.com/wonithink-a11y/trip-planner</a></p>
    </div>`;
  updateSummary();
  updateStrip();
  updateTimes();
  markLive();
  drawDayOnMap(day, labels);
  resolveRoutes(day);
  loadWeather(day);
  const tab = $(`#tab${state.dayIdx}`); tab?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: SMOOTH() });
}

function sourceNote(seg) {
  if (seg.source === 'transitous') return seg.asOf ? '같은 요일 시간표 기준' : '';
  return '';
}
/** 이동 구간의 직선에서 가까운 곳(마트·식당 후보)을 찾는다. 호출·요금 없음, data/nearby.json만 쓴다 */
const VIA_MAX_M = 300, VIA_MIN_SEG_M = 400;
function viaCandidates(seg) {
  const day = state.trip.days[state.dayIdx];
  const a = coordOf(seg.from), b = coordOf(seg.to);
  if (!day || !a || !b || seg.i >= 1000 || !['DRIVE', 'WALK'].includes(seg.mode?.routeMode)) return []; // 열차·버스 구간은 중간에 내릴 수 없어 제외
  const k = Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180), R = 111320;
  const ax = a.lng * k * R, ay = a.lat * R, dx = b.lng * k * R - ax, dy = b.lat * R - ay, len2 = dx * dx + dy * dy;
  if (Math.sqrt(len2) < VIA_MIN_SEG_M) return [];
  const used = day.stops.map((x) => coordOf(x.place)).filter(Boolean);
  return (state.nearby || []).map((n) => {
    if (used.some((c) => distM(c, n) < 30)) return null;
    const t = ((n.lng * k * R - ax) * dx + (n.lat * R - ay) * dy) / len2;
    if (t < -0.05 || t > 1.05) return null;
    const tt = Math.max(0, Math.min(1, t));
    const m = Math.hypot(n.lng * k * R - (ax + tt * dx), n.lat * R - (ay + tt * dy));
    return m <= VIA_MAX_M ? { ...n, m, from: seg.from } : null;
  }).filter(Boolean).sort((x, y) => x.m - y.m).slice(0, 3);
}
function viaHTML(seg) {
  const list = viaCandidates(seg); if (!list.length) return '';
  return `<details class="via"><summary>가는 길에 들를 곳 ${list.length}</summary><ul>${list.map((n) => `<li><span class="near-ic" aria-hidden="true">${NEAR_ICON[n.cat] || '·'}</span><span><b>${esc(n.name)}</b> <span class="muted">${NEAR_LABEL[n.cat] || ''} · 길에서 약 ${Math.max(10, Math.round(n.m / 10) * 10)}m</span></span><button type="button" class="btn-ghost sm" data-near-add="${esc(n.id)}" data-near-pos="${seg.i + 1}">여기 들르기</button></li>`).join('')}</ul></details>`;
}
/** 이 구간의 출발 예상 시각(분). 일차 화면에서만 계산된다 */
function segDepMin(seg) {
  const k = state.segs.indexOf(seg); if (k < 0 || state.dayIdx < 0) return null;
  return dayTimeline(state.trip.days[state.dayIdx], state.segs)[k]?.dep ?? null;
}
function segZoneHTML(seg) {
  const dep = segDepMin(seg), night = isNight(dep);
  const names = segZoneNames(seg, dep); if (!names.length) return '';
  return `<div class="zone-warn${night ? ' night' : ''}">⚠ 걸어서 ${names.map(esc).join(', ')}을 지나요.${night ? ` 출발 예상 ${min2hm(dep)}, 해가 진 뒤라 우버나 다른 길을 권해요.` : ' 대략적인 범위예요.'}</div>`;
}
function segHTML(seg) {
  const kind = fareKind(seg.modeKey);
  const rail = `<span class="rail${seg.mode.dashed ? ' dash' : ''}${seg.status === 'unknown' ? ' unknown' : ''}"></span>`;
  let stat;
  if (seg.status === 'pending') stat = '<span class="muted">경로 계산 중…</span>';
  else if (seg.status === 'unknown') stat = `<span class="caution-text">경로 미확인</span><span class="muted">${esc(seg.unknownWhy || '')}</span>`;
  else stat = `<span class="num">${fmtDur(seg.seconds)}</span><span class="muted num">${fmtDist(seg.meters)}</span>`;
  const extra = [seg.modeMiss ? `<span class="caution-text">지정 수단(${esc(seg.transitModes.join(', '))}) 경로 없음</span>` : '', seg.stale ? '<span class="muted">오프라인 저장본</span>' : ''].join('');
  const linesTxt = seg.lines?.length ? esc(seg.lines.join(' → ')) : '';
  const srcTxt = sourceNote(seg);
  const lines = linesTxt || srcTxt ? `<div class="seg-lines">${linesTxt}${srcTxt ? `<span class="muted">${srcTxt}</span>` : ''}</div>` : '';
  let fareUI = '';
  if (kind) {
    const f = segFare(seg); const input = state.fares[seg.key];
    const est = seg.modeKey === 'uber' ? uberEstimate(seg) : null;
    const ph = seg.modeKey === 'uber' ? (est != null ? `추정 ${est}` : '') : kind === 'perPerson' ? (seg.gFarePP != null ? String(seg.gFarePP) : '') : '';
    const label = kind === 'perPerson' ? '1인 $' : '$';
    const res = f.total == null || kind !== 'perPerson' ? '' : `<span class="muted num">× ${state.settings.people}명 = ${fmtUSD(f.total)}</span>`;
    fareUI = `<label class="fare"><span>${label}</span><input inputmode="decimal" data-fare="${esc(seg.key)}" value="${input ?? ''}" placeholder="${esc(ph)}" aria-label="${esc(seg.mode.label)} 요금"></label>${res}`;
  }
  return `<li class="seg${state.openSegs.has(seg.i) ? ' open' : ''}" data-seg="${seg.i}" ${modeAttrs(seg.mode)}>${rail}
    <div class="seg-card" data-seg-card="${seg.i}">
      <div class="seg-top"><span class="mode">${esc(seg.mode.label)}</span>${stat}${extra}</div>${lines}
      <div class="seg-more">
      <div class="seg-row">${fareUI}<a class="quiet-link dir" href="${mapsDirURL(seg)}" target="_blank" rel="noopener">${icon('nav', 13)}길찾기</a></div>
      ${segZoneHTML(seg)}
      ${viaHTML(seg)}
      </div>
    </div></li>`;
}

/* ---------------- 장소 안내: 볼 것·주의할 것·팁 (trip.json의 guide) ---------------- */
function guideOf(id) { const g = state.trip.guide?.[id]; return g && (g.see?.length || g.caution?.length || g.tip?.length) ? g : null; }
function guideHTML(id) {
  const g = guideOf(id); if (!g) return '';
  const pl = placeOf(id);
  const sec = (title, list, cls) => (list?.length ? `<dt class="${cls}">${title}</dt><dd><ul>${list.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></dd>` : '');
  return `<div class="guide">
    <dl>${sec('볼 것', g.see, 'see')}${sec('주의할 것', g.caution, 'caution')}${sec('팁', g.tip, 'tip')}</dl>
    <div class="links"><a class="quiet-link" href="${mapsSearchURL(pl)}" target="_blank" rel="noopener">Google 지도·후기${icon('ext', 12)}</a>${g.web ? `<a class="quiet-link" href="${esc(g.web)}" target="_blank" rel="noopener">공식 사이트${icon('ext', 12)}</a>` : ''}</div>
  </div>`;
}
/* ---------------- 예약 메모: 이 기기에만 저장(공개 저장소·공유 링크·trip.json 내보내기에는 넣지 않는다) ---------------- */
state.openResv = new Set();
const resvKey = (day, place) => `${srcDay(day)}|${place}`; // 예약 메모는 일정 내용을 따라간다(날짜 바꾸기)
const resvOf = (k) => LS.get(KEY.resv, {})[k] || null;
function resvLabel(k) { const r = resvOf(k); return r && (r.t || r.m) ? `예약 ${r.t ? esc(r.t) : '메모'} 있음` : '예약·메모'; }
function resvBtnHTML(k) {
  const open = state.openResv.has(k);
  return `<button type="button" class="guide-btn resv-btn" data-resv-btn="${esc(k)}" aria-expanded="${open}">${resvLabel(k)}${icon(open ? 'up' : 'down', 14)}</button>${open ? resvFormHTML(k) : ''}`;
}
function resvFormHTML(k) {
  const r = resvOf(k) || {};
  return `<div class="resv"><label>예약 시각<input type="time" data-resv="t" data-k="${esc(k)}" value="${esc(r.t || '')}" step="300"></label>
    <label>메모<input type="text" maxlength="200" data-resv="m" data-k="${esc(k)}" value="${esc(r.m || '')}" placeholder="예: 3명, 창가 요청, 확인 메일 확인"></label>
    <p class="hint">이 기기에만 저장돼요. 공유 링크·trip.json 내보내기에는 들어가지 않아요. 예약번호·여권 정보는 적지 않는 걸 권해요.</p></div>`;
}
function toggleResv(k) {
  if (state.openResv.has(k)) state.openResv.delete(k); else state.openResv.add(k);
  const btn = [...document.querySelectorAll('[data-resv-btn]')].find((b) => b.dataset.resvBtn === k); if (!btn) return;
  const open = state.openResv.has(k);
  btn.setAttribute('aria-expanded', String(open));
  btn.innerHTML = `${resvLabel(k)}${icon(open ? 'up' : 'down', 14)}`;
  btn.nextElementSibling?.classList.contains('resv') && btn.nextElementSibling.remove();
  if (open) btn.insertAdjacentHTML('afterend', resvFormHTML(k));
}
function saveResv(input) {
  const k = input.dataset.k, all = LS.get(KEY.resv, {});
  const r = { ...(all[k] || {}) }; r[input.dataset.resv] = input.value.trim().slice(0, 200);
  if (!r.t && !r.m) delete all[k]; else all[k] = { t: r.t || '', m: r.m || '' };
  LS.set(KEY.resv, all);
  const btn = [...document.querySelectorAll('[data-resv-btn]')].find((b) => b.dataset.resvBtn === k);
  if (btn) btn.innerHTML = `${resvLabel(k)}${icon(state.openResv.has(k) ? 'up' : 'down', 14)}`;
}
state.openGuides = new Set();
function toggleGuide(id, openOnly = false) {
  if (state.openGuides.has(id)) { if (openOnly) return; state.openGuides.delete(id); } else state.openGuides.add(id);
  document.querySelectorAll(`.stop[data-place="${CSS.escape(id)}"]`).forEach((li) => {
    const btn = li.querySelector('[data-guide]'); if (!btn) return;
    const open = state.openGuides.has(id);
    btn.setAttribute('aria-expanded', String(open));
    btn.innerHTML = `볼 것·주의할 것${icon(open ? 'up' : 'down', 14)}`;
    li.querySelector('.guide')?.remove();
    if (open) btn.insertAdjacentHTML('afterend', guideHTML(id));
  });
}

/* ---------------- 항공편 ---------------- */
const AIRPORT = { ICN: { name: '인천', tz: 'Asia/Seoul', lat: 37.4602, lng: 126.4407 }, SFO: { name: '샌프란시스코', tz: 'America/Los_Angeles', lat: 37.6213, lng: -122.379 } };
function fmtAt(iso, tz) {
  const dt = new Date(iso);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(dt).map((x) => [x.type, x.value]));
  const dp = dateParts(`${p.year}-${p.month}-${p.day}`);
  return `${dp.m}/${dp.d}(${dp.wd}) ${p.hour}:${p.minute}`;
}
function flightHTML(f) {
  const A = AIRPORT[f.from] || { name: f.from, tz: state.trip.timezone }, B = AIRPORT[f.to] || { name: f.to, tz: state.trip.timezone };
  const dur = (new Date(f.arrive) - new Date(f.depart)) / 1000;
  const other = (iso, tz) => (tz === 'Asia/Seoul' ? `SF 시간 ${fmtAt(iso, state.trip.timezone)}` : `한국 시간 ${fmtAt(iso, 'Asia/Seoul')}`);
  return `<section class="flight" aria-label="${esc(f.dir)} 항공편">
    <div class="flight-head"><b>${esc(f.dir)}</b><span>${esc(f.airline || '')} ${esc(f.flightNo || '편명 미확인')}</span></div>
    <div class="flight-legs">
      <div><span class="ap">${esc(A.name)} ${esc(f.from)}</span><span class="num">${fmtAt(f.depart, A.tz)}${f.departEstimated ? ' <em>추정</em>' : ''}</span><small>${other(f.depart, A.tz)}</small></div>
      <div class="arrow" aria-hidden="true">→<small>${fmtDur(dur)}</small></div>
      <div><span class="ap">${esc(B.name)} ${esc(f.to)}</span><span class="num">${fmtAt(f.arrive, B.tz)}${f.arriveEstimated ? ' <em>추정</em>' : ''}</span><small>${other(f.arrive, B.tz)}</small></div>
    </div>
    ${f.note ? `<p class="hint">${esc(f.note)}</p>` : ''}
    ${AIRPORT[f.from]?.lat != null && AIRPORT[f.to]?.lat != null ? `<div class="row"><button type="button" class="btn-ghost sm" data-flight-map="${state.trip.flights.indexOf(f)}">항로를 지도에서 보기</button></div>` : ''}
    ${domHTML(f)}
  </section>`;
}
/* ---------------- 국내 이동(집 ↔ 인천공항): 이 기기에만 저장. 주소는 받지 않고 소요 분만 적는다 ---------------- */
const DOM_MODES = [['rail', '공항철도'], ['bus', '공항버스'], ['car', '자가용·택시'], ['etc', '기타']];
const DOM_BUFFER_MIN = 180; // 국제선 출발 3시간 전 공항 도착(일반 권장. 항공사 안내로 확인)
const domOf = (i) => LS.get(KEY.dom, {})[i] || {};
function domNote(f, i) {
  const d = domOf(i), min = +d.min; if (!(min > 0)) return '<span class="muted">이동 시간을 적으면 집에서 나갈 시각을 계산해요</span>';
  const out = f.from === 'ICN';
  const base = new Date(out ? new Date(f.depart) - DOM_BUFFER_MIN * 60000 : +new Date(f.arrive) + 60 * 60000);
  const at = new Date(out ? base - min * 60000 : +base + min * 60000);
  return out
    ? `공항 도착 목표 <b class="num">${fmtAt(base, 'Asia/Seoul')}</b> → 집 출발 <b class="num">${fmtAt(at, 'Asia/Seoul')}</b>`
    : `입국·수하물 약 1시간 가정 → 집 도착 예상 <b class="num">${fmtAt(at, 'Asia/Seoul')}</b>`;
}
function domHTML(f) {
  if (f.from !== 'ICN' && f.to !== 'ICN') return '';
  const i = state.trip.flights.indexOf(f), d = domOf(i), out = f.from === 'ICN';
  const ICN = AIRPORT.ICN, ext = (h, t) => `<a class="quiet-link" href="${h}" target="_blank" rel="noopener">${t}${icon('ext', 12)}</a>`;
  return `<div class="dom" data-dom="${i}">
    <b>${out ? '집 → 인천공항' : '인천공항 → 집'}</b>
    <div class="dom-row"><label>이동수단<select data-dom-f="mode">${DOM_MODES.map(([k, l]) => `<option value="${k}"${d.mode === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
    <label>걸리는 시간(분)<input type="number" inputmode="numeric" min="0" max="600" step="5" data-dom-f="min" value="${esc(d.min || '')}" placeholder="예: 90"></label></div>
    <label>메모<input type="text" maxlength="200" data-dom-f="memo" value="${esc(d.memo || '')}" placeholder="예: 6:20 공항버스, 주차 예약"></label>
    <p class="dom-calc" aria-live="polite">${domNote(f, i)}</p>
    <div class="links">${ext(`https://map.kakao.com/link/${out ? 'to' : 'from'}/${encodeURIComponent('인천국제공항')},${ICN.lat},${ICN.lng}`, '카카오맵 길찾기')}${ext(`https://map.naver.com/p/search/${encodeURIComponent('인천국제공항')}`, '네이버 지도')}${ext(`https://www.google.com/maps/dir/?api=1&${out ? 'destination' : 'origin'}=${ICN.lat},${ICN.lng}`, 'Google 지도')}</div>
    <p class="hint">요금·시간표·터미널은 확인되지 않은 값이라 넣지 않았어요. 예약 내역과 운행사 안내로 확인하세요. 이 기기에만 저장돼요.</p></div>`;
}
function saveDom(el) {
  const box = el.closest('[data-dom]'), i = box.dataset.dom, all = LS.get(KEY.dom, {}), d = { ...(all[i] || {}) };
  d[el.dataset.domF] = el.value.trim().slice(0, 200);
  if (!d.mode && !d.min && !d.memo) delete all[i]; else all[i] = d;
  LS.set(KEY.dom, all); box.querySelector('.dom-calc').innerHTML = domNote(state.trip.flights[i], i);
}
const flightsOfDay = (day) => (state.trip.flights || []).filter((f) => f.day === day.day);

/* 순간: 오늘의 노선도 띠. 정류장을 역 점으로, 사이를 이동수단 색으로 소요시간에 비례해 그린다 */
function stripHTML(day, segs) {
  if (!segs.length) return '';
  const labels = stopLabels(day);
  const w = segs.map((s) => (s.status === 'ok' ? Math.max(4, s.seconds / 60) : 10));
  const total = w.reduce((a, x) => a + x, 0);
  const parts = [];
  day.stops.forEach((st, k) => {
    const hotel = placeOf(st.place).type === 'hotel';
    parts.push(`<button class="st marker sm${hotel ? ' hotel' : ''}" data-place="${esc(st.place)}" aria-label="${esc(placeOf(st.place).name)}">${hotel ? BED : labels[k]}</button>`);
    const s = segs[k]; if (!s) return;
    const share = w[k] / total;
    const cap = s.status === 'ok' && share > 0.16 ? fmtDur(s.seconds) : '';
    parts.push(`<button class="sg${s.mode.dashed ? ' dash' : ''}${s.status !== 'ok' ? ' unknown' : ''}"${isInk(s.mode) ? ' data-ink' : ''} style="--mc:${s.mode.color};flex-grow:${w[k].toFixed(1)}" data-seg-strip="${s.i}" aria-label="${esc(s.mode.label)} ${s.status === 'ok' ? fmtDur(s.seconds) : ''}"><i></i>${cap ? `<span>${cap}</span>` : ''}</button>`);
  });
  return `<div class="strip-track">${parts.join('')}</div>`;
}
function updateStrip() {
  const el = $('#strip'); if (!el || state.dayIdx < 0) return;
  el.innerHTML = stripHTML(state.trip.days[state.dayIdx], state.segs);
}
function updateSeg(seg) {
  const li = $(`[data-seg="${seg.i}"]`);
  if (li) {
    const focused = document.activeElement?.dataset?.fare === seg.key;
    if (!focused) li.outerHTML = segHTML(seg);
  }
  state.view?.setSeg(seg);
  updateSummary();
  updateStrip();
  updateTimes();
  updateLive();
}

/* 장소별 시각: 정한 시각은 그대로, 없으면 "약 HH:MM"(계산값). 늦거나 여유가 많으면 알려준다 */
/** 현지와 한국의 시차 안내(여행 타임존이 한국이면 표시하지 않는다) */
function tzNote(day) {
  const tz = state.trip.timezone; if (!tz || tz === 'Asia/Seoul' || !day.date) return '';
  const noon = new Date(`${day.date}T12:00:00Z`);
  const diff = (tzOffsetMin(noon, 'Asia/Seoul') - tzOffsetMin(noon, tz)) / 60; // 한국이 몇 시간 빠른가
  if (!Number.isFinite(diff) || diff === 0) return '';
  const kr = 12 * 60 + diff * 60, next = kr >= 1440, prev = kr < 0;
  const hm = min2hm(((kr % 1440) + 1440) % 1440);
  return `<span class="tz" title="현지 시각에 ${diff}시간을 더하면 한국 시각이에요">한국은 ${Math.abs(diff)}시간 ${diff > 0 ? '빠름' : '느림'} · 현지 정오 = 한국 ${next ? '다음 날 ' : prev ? '전날 ' : ''}${hm}</span>`;
}
/* ---------------- 운영시간: 확인한 값(trip.json hours)이나 Google에서 불러온 값으로만 경고한다 ---------------- */
// hours 형식: { "0": [["10:00","17:00"]], ..., "6": [...] }  키=요일(0=일요일). 빈 배열=그날 휴무, 키 없음=미확인. 닫는 시각이 여는 시각보다 이르면 다음 날 새벽까지.
function normHours(h) {
  if (!h || typeof h !== 'object') return null;
  const out = {}; let any = false;
  for (let d = 0; d < 7; d++) {
    const v = h[d] ?? h[String(d)]; if (!Array.isArray(v)) continue;
    out[d] = v.filter((r) => Array.isArray(r) && /^\d\d:\d\d$/.test(r[0]) && /^\d\d:\d\d$/.test(r[1])).map(([a, b]) => { const o = hm2min(a); let c = hm2min(b); if (c <= o) c += 1440; return [o, c]; });
    any = true;
  }
  return any ? out : null;
}
function hoursFromGoogle(roh) {
  const periods = roh?.periods; if (!periods?.length) return null;
  const out = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
  for (const pr of periods) {
    if (!pr.open) continue;
    const o = pr.open.hour * 60 + pr.open.minute;
    if (!pr.close) { if (periods.length === 1) for (let d = 0; d < 7; d++) out[d] = [[0, 1440]]; continue; } // 24시간 영업
    let c = pr.close.hour * 60 + pr.close.minute + 1440 * ((pr.close.day - pr.open.day + 7) % 7);
    if (c <= o) c += 1440;
    out[pr.open.day].push([o, c]);
  }
  return out;
}
const hoursOf = (id) => normHours(state.trip.places[id]?.hours) || state.gHours[id] || null;
/** 휴무 요일(확인된 값만): 운영시간에 빈 배열인 요일 */
function closedWds(id) { const h = hoursOf(id); if (!h) return []; return [0, 1, 2, 3, 4, 5, 6].filter((d) => Array.isArray(h[d]) && !h[d].length); }
const wdOf = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay();
/** 그날(date) 휴무인 장소 id 목록 */
function closedOnDate(stops, iso) { const wd = wdOf(iso); return [...new Set(stops.map((s) => s.place))].filter((id) => placeOf(id).type !== 'hotel' && closedWds(id).includes(wd)); }
/** 장소 줄의 휴무 표시: 휴무 요일, 그날이 휴무면 경고. 확인 못 한 정보는 trip.json hoursNote로(미확인 표시) */
function closedHTML(id, day) {
  const h = hoursOf(id), pl = placeOf(id), cw = closedWds(id), bits = [];
  if (cw.length) {
    const hit = day?.date && cw.includes(wdOf(day.date));
    bits.push(`<span class="closed${hit ? ' hit' : ''}">${hit ? '이날 휴무 · ' : ''}${cw.map((d) => WD[d]).join('·')}요일 휴무</span>`);
  } else if (h && [0, 1, 2, 3, 4, 5, 6].every((d) => h[d]?.length)) bits.push('<span class="closed open">휴무일 없음</span>');
  if (pl.hoursNote) bits.push(`<span class="closed unk" title="${esc(pl.hoursNote)}">${esc(pl.hoursNote)}</span>`);
  return bits.join('');
}
function hoursSource(id) { return normHours(state.trip.places[id]?.hours) ? '입력한 운영시간' : 'Google 운영시간'; }
function dayIntervals(hours, wd) {
  const today = hours[wd] || [], prev = (hours[(wd + 6) % 7] || []).filter(([, c]) => c > 1440).map(([, c]) => [0, c - 1440]);
  return [...prev, ...today].sort((a, b) => a[0] - b[0]);
}
function openNow(hours) {
  const tz = state.trip.timezone, now = new Date(Date.now() + tzOffsetMin(new Date(), tz) * 60000);
  const m = now.getUTCHours() * 60 + now.getUTCMinutes();
  return dayIntervals(hours, now.getUTCDay()).some(([o, c]) => m >= o && m < c);
}
/** 도착 예상 시각이 운영시간과 맞지 않으면 문구를 돌려준다. 운영시간을 모르면 아무 말도 하지 않는다 */
function hoursNote(day, idx, x) {
  const id = day.stops[idx].place, pl = placeOf(id);
  if (pl.type === 'hotel') return null;
  const hours = hoursOf(id); if (!hours || !day.date) return null;
  const wd = new Date(`${day.date}T12:00:00Z`).getUTCDay();
  if (!(wd in hours) && !hours[(wd + 6) % 7]?.some(([, c]) => c > 1440)) return null;
  const iv = dayIntervals(hours, wd), src = hoursSource(id);
  const txt = iv.map(([o, c]) => `${min2hm(o)}~${min2hm(c)}`).join(', ');
  if (!iv.length) return { warn: true, html: `이 요일은 휴무로 나와요 (${src})` };
  const a = x.start; if (a == null) return { warn: false, html: `운영 ${txt}` };
  const stay = x.stay || 0;
  const hit = iv.find(([o, c]) => a >= o && a < c);
  if (hit) return stay && a + stay > hit[1] + 5 ? { warn: true, html: `${min2hm(hit[1])}에 닫아요. 머무는 시간이 모자라요 (운영 ${txt}, ${src})` } : { warn: false, html: `운영 ${txt}` };
  const next = iv.find(([o]) => o > a);
  return next ? { warn: true, html: `도착 예상 ${min2hm(a)}엔 아직 닫혀 있고 ${min2hm(next[0])}에 열어요 (운영 ${txt}, ${src})` } : { warn: true, html: `도착 예상 ${min2hm(a)}엔 이미 닫아요 (운영 ${txt}, ${src})` };
}
function updateTimes() {
  if (state.dayIdx < 0) return;
  const day = state.trip.days[state.dayIdx];
  const tl = dayTimeline(day, state.segs);
  tl.forEach((x, idx) => {
    const s = day.stops[idx];
    const tEl = $(`[data-time="${idx}"]`), eEl = $(`[data-eta="${idx}"]`);
    if (!tEl || !eEl) return;
    const shown = s.time || (x.start != null ? `약 ${min2hm(x.start)}` : '');
    const leave = s.leave || (idx < day.stops.length - 1 && x.dep != null && x.stay >= 30 ? min2hm(x.dep) : '');
    tEl.className = `time${shown ? '' : ' none'}${s.time ? '' : ' calc'}`;
    tEl.innerHTML = shown ? `${esc(shown)}${leave ? `<small>~${esc(leave)}</small>` : ''}` : '';
    const bits = [];
    if (idx > 0 && idx < day.stops.length - 1 && x.stay && !s.leave) bits.push(`<span>머무름 ${fmtDur(x.stay * 60)}</span>`);
    if (x.late) bits.push(`<span class="caution-text">도착 예상 ${min2hm(x.arr)}, ${fmtDur(x.late * 60)} 늦음</span>`);
    else if (x.wait >= 30) bits.push(`<span>도착 예상 ${min2hm(x.arr)}, 여유 ${fmtDur(x.wait * 60)}</span>`);
    const hn = hoursNote(day, idx, x);
    if (hn) bits.push(`<span class="${hn.warn ? 'caution-text' : ''}">${esc(hn.html)}</span>`);
    eEl.innerHTML = bits.join('');
  });
}

function dayStats(day, segs) {
  let sec = 0, m = 0, transport = 0, estimated = false, fareMissing = 0;
  const unknown = segs.filter((s) => s.status === 'unknown').length;
  const pending = segs.filter((s) => s.status === 'pending').length;
  for (const s of segs) {
    if (s.status === 'ok') { sec += s.seconds || 0; m += s.meters || 0; }
    const f = segFare(s);
    if (f.total != null) { transport += f.total; if (f.src === 'estimate') estimated = true; }
    else if (fareKind(s.modeKey) && s.modeKey !== 'rental') fareMissing++;
  }
  const seen = new Set(); let adm = 0; const admUnknown = [];
  for (const st of day.stops) {
    if (seen.has(st.place)) continue; seen.add(st.place);
    const pl = placeOf(st.place);
    if (!('feeUSD' in pl)) continue;
    if (pl.feeUSD == null) admUnknown.push(pl.name); else adm += pl.feeUSD * state.settings.people;
  }
  return { sec, m, transport: round2(transport), adm: round2(adm), estimated, fareMissing, admUnknown, unknown, pending, n: segs.length };
}
function updateSummary() {
  if (state.dayIdx < 0) return;
  const day = state.trip.days[state.dayIdx];
  const segs = state.segs;
  const { sec, m, transport, adm, estimated, fareMissing, admUnknown, unknown, pending } = dayStats(day, segs);
  $('#summary').innerHTML = `
    <div><dt>이동</dt><dd>${pending === segs.length ? '…' : fmtDur(sec)}</dd></div>
    <div><dt>거리</dt><dd>${pending === segs.length ? '…' : fmtDist(m)}</dd></div>
    <div><dt>교통비</dt><dd>${fmtUSD(round2(transport))}</dd></div>
    <div><dt>입장료</dt><dd>${fmtUSD(round2(adm))}</dd></div>`;
  const notes = [`<li class="total">${state.settings.people}명 합계 <b class="num">${fmtUSD(round2(transport + adm))}</b></li>`];
  const tl = dayTimeline(day, segs); const end = tl[tl.length - 1];
  if (end?.start != null && day.stops.length > 1) {
    const late = tl.filter((x) => x.late).length;
    notes.push(`<li>일정 끝 약 <b class="num">${min2hm(end.start)}</b>${late ? `<span class="caution-text">정한 시각보다 늦는 곳 ${late}곳</span>` : ''}</li>`);
  }
  if (unknown) notes.push(`<li class="caution-text">경로 미확인 ${unknown}구간은 이동 합계에서 빠졌어요</li>`);
  if (estimated) notes.push('<li>우버 요금은 가정 단가로 추정했어요</li>');
  if (fareMissing) notes.push(`<li>요금 미입력 ${fareMissing}구간</li>`);
  if (admUnknown.length) notes.push(`<li>입장료 미확인 ${admUnknown.map(esc).join(', ')}</li>`);
  $('#summaryNote').innerHTML = notes.join('');
}

/* ---------------- 항공 항로를 지도에 그린다(대권 항로, 날짜변경선은 연속으로 펼쳐 그림) ---------------- */
function flightGeo(f) {
  const A = AIRPORT[f.from], B = AIRPORT[f.to]; if (A?.lat == null || B?.lat == null) return null;
  const r = Math.PI / 180, p1 = A.lat * r, l1 = A.lng * r, p2 = B.lat * r, l2 = B.lng * r;
  const d = 2 * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2));
  const pts = [];
  for (let i = 0; i <= 64; i++) {
    const t = i / 64, a = Math.sin((1 - t) * d) / Math.sin(d), b = Math.sin(t * d) / Math.sin(d);
    const x = a * Math.cos(p1) * Math.cos(l1) + b * Math.cos(p2) * Math.cos(l2), y = a * Math.cos(p1) * Math.sin(l1) + b * Math.cos(p2) * Math.sin(l2), z = a * Math.sin(p1) + b * Math.sin(p2);
    let lng = Math.atan2(y, x) / r; const prev = pts.length ? pts[pts.length - 1][1] : lng;
    while (lng - prev > 180) lng -= 360; while (lng - prev < -180) lng += 360; // 경도를 끊김 없이 이어 붙임
    pts.push([Math.atan2(z, Math.hypot(x, y)) / r, lng]);
  }
  const wrap = (lng) => ((((lng + 180) % 360) + 360) % 360) - 180;
  return { A, B, pts, wrapped: pts.map(([la, lo]) => [la, wrap(lo)]), km: Math.round(d * 6371), mid: pts[32] };
}
function showFlightMap(i) {
  const f = state.trip.flights?.[i], v = state.view; const g = f && flightGeo(f); if (!g || !v?.showFlight) return;
  if (state.mapHits?.length) closeMapSearch();
  v.clear(); v.showFlight(g, f);
  state.flightMap = true; $('#btnFlightBack').hidden = false; $('#mapSearch').hidden = true;
  $('#mapWrap').scrollIntoView({ block: 'nearest', behavior: SMOOTH() });
}
function endFlightMap() {
  if (!state.flightMap) return;
  state.flightMap = false; $('#btnFlightBack').hidden = true; $('#mapSearch').hidden = false;
}
const flightPopup = (f, g) => `<b>${esc(f.dir)} ${esc(f.airline || '')} ${esc(f.flightNo || '편명 미확인')}</b><br>${esc(g.A.name)} ${esc(f.from)} → ${esc(g.B.name)} ${esc(f.to)}<br>약 ${g.km.toLocaleString()}km · 비행 ${fmtDur((new Date(f.arrive) - new Date(f.depart)) / 1000)}`;
document.addEventListener('click', (e) => {
  const ct = e.target.closest('[data-cat-toggle]'); if (ct) { toggleCat(ct.dataset.catToggle); return; }
  const pl = e.target.closest('[data-pop-lodging]'); if (pl) { e.preventDefault(); const [slot, k] = pl.dataset.popLodging.split(':'); state.view?.map?.closePopup?.(); setLodging(slot, k); return; }
  const pf = e.target.closest('[data-pop-food]'); if (pf) { e.preventDefault(); loadPopFood(pf.dataset.popFood, pf); return; }
});
document.addEventListener('click', (e) => { if (e.target.closest('[data-zones-toggle]')) { LS.set(KEY.zones, !zonesOn()); renderLegend(); applyZones(); return; } const b = e.target.closest('[data-flight-map]'); if (b) showFlightMap(+b.dataset.flightMap); });

function drawDayOnMap(day, labels) {
  const v = state.view; if (!v) return;
  endFlightMap(); v.clear(); applyZones();
  const groups = new Map();
  day.stops.forEach((s, idx) => {
    const c = coordOf(s.place); if (!c) return;
    const pl = placeOf(s.place);
    const g = groups.get(s.place) || { id: s.place, lat: c.lat, lng: c.lng, hotel: pl.type === 'hotel', cat: catOf(s.place), labels: [], title: pl.name, times: [] };
    if (labels[idx]) g.labels.push(labels[idx]);
    if (s.time) g.times.push(s.time);
    groups.set(s.place, g);
  });
  const pts = [];
  groups.forEach((g) => {
    const pl = placeOf(g.id);
    g.label = g.hotel ? 'H' : g.labels.join('·');
    const gd = guideOf(g.id);
    g.popup = hotelPopupFn(g.id) || foodPopupFn(g.id, pl, g) || `<b>${esc(pl.name)}</b>${gd?.see?.length ? `<br><span class="pop-see">${gd.see.slice(0, 2).map(esc).join(' · ')}</span>` : ''}${g.times.length ? `<br>${g.times.map(esc).join(', ')}` : ''}${'feeUSD' in pl ? `<br>${pl.feeUSD == null ? '입장료 미확인' : pl.feeUSD === 0 ? '무료' : `입장료 ${fmtUSD(pl.feeUSD)}`}` : ''}`;
    v.addMarker(g); pts.push([g.lat, g.lng]);
  });
  state.dayPoints = pts;
  v.fit(pts);
  if (state.showNearby !== false) nearbyOf(day).forEach((n) => v.addMarker({ id: `near-${n.id}`, lat: n.lat, lng: n.lng, label: NEAR_ICON[n.cat] || '·', small: true, near: true, cat: NEAR_CAT[n.cat], title: n.name,
    popup: n.cat === 'food' ? () => foodPopupHTML(`near-${n.id}`, { name: n.name, lat: n.lat, lng: n.lng, note: n.note, query: n.query }, `<br><a href="#" data-near-add="${esc(n.id)}">일정에 넣기</a>`) : `<b>${esc(n.name)}</b><br>${NEAR_LABEL[n.cat] || ''} · ${nearDist(n)}${nearRating(n)}${n.note ? `<br><span class="pop-see">${esc(n.note)}</span>` : ''}<br><a href="${mapsSearchURL(n)}" target="_blank" rel="noopener">Google 지도</a> · <a href="#" data-near-add="${esc(n.id)}">일정에 넣기</a>` }));
}

/* ---------------- 지도 핀 팝업: 숙소 요금, 식당·근처 식당 가격 ---------------- */
/** 숙소 슬롯 핀이면 지금 숙소와 다른 후보의 1박·총액·평점을 보여 주는 팝업(열 때마다 새로 만든다) */
function hotelPopupFn(pid, extra = '') {
  const id = slotOfPlace(pid), L = id && state.trip.lodging[id]; if (!L) return null;
  return () => {
    const cur = lodgingChoice(id), keys = [cur, ...Object.keys(L.options).filter((k) => k !== cur)];
    const row = (k) => {
      const o = L.options[k], n = nightlyLabel(o, L), c = lodgingCost(id, k);
      const price = n != null ? `1박 ${n}${nightlyShowApprox(o) ? '(3명 요금)' : ''}` : '1박 미확인';
      const total = c.total != null ? ` · ${L.nights}박 ${c.src === 'quote' ? '견적' : '약'} ${fmtUSD(c.total)}` : '';
      return `<li${k === cur ? ' class="on"' : ''}><b>${esc(optName(o))}</b><br><span class="num">${price}${total}</span>${o.rating != null ? ` · ★${o.rating.toFixed(1)}` : ''}${o.booking ? `<br><small>${esc(bookingText(o, L, true))}</small>` : ''} ${k === cur ? '<em>지금 일정</em>' : `<a href="#" data-pop-lodging="${esc(id)}:${esc(k)}">이 숙소로</a>`}</li>`;
    };
    const here = placeOf(pid);
    const b = `https://www.booking.com/searchresults.html?ss=${encodeURIComponent(here.name)}&checkin=${L.checkin}&checkout=${L.checkout}&group_adults=${L.guests}&group_children=0&no_rooms=1`;
    return `<div class="pop"><b>${esc(here.name)}</b>${extra}<div class="pop-sub">${esc(L.label)} · ${state.settings.people}명 기준 요금</div>
      <ul class="pop-list">${keys.map(row).join('')}</ul>
      <div class="pop-note">요금은 Google 호텔 조회값(${esc((L.priceNote || '').match(/\d{4}-\d{2}-\d{2}/)?.[0] || '조회일 미상')}), 총액은 세금 포함 추정.${L.bookingNote ? ` ${esc(L.bookingNote)}.` : ''} 예약 전 다시 확인하세요.</div>
      <a href="${b}" target="_blank" rel="noopener">Booking.com 요금</a> · <a href="${mapsSearchURL(here)}" target="_blank" rel="noopener">Google 지도</a></div>`;
  };
}
/** 이 지도에서 보이는 식당 전체: 일정의 식당 장소 + 근처 식당 후보. key는 gLive 키와 같다 */
function allFoods() {
  const out = [];
  for (const [id, p] of Object.entries(state.trip.places)) { const c = coordOf(id); if (p.food && c) out.push({ key: id, name: p.name, lat: c.lat, lng: c.lng, query: p.query, lvl: p.food.priceLevel, cuisine: p.food.cuisine }); }
  for (const n of state.nearby || []) if (n.cat === 'food') out.push({ key: `near-${n.id}`, name: n.name, lat: n.lat, lng: n.lng, query: n.query, lvl: null, cuisine: '' });
  return out;
}
const POP_FOOD_RADIUS = 1200, POP_FOOD_MAX = 6;
function priceInfo(key, lvl) {
  const l = state.gLive[key];
  if (l?.range) return `<span class="num">${esc(l.range)}</span>`;
  if (l?.price) return `<span class="num">${PRICE_TXT[l.price] || ''}</span>`;
  if (lvl != null) return `<span class="num">${'$'.repeat(lvl)}</span>`;
  return '<span class="muted">가격 미확인</span>';
}
function ratingInfo(key) { const l = state.gLive[key]; return l?.rating != null ? ` · ★${l.rating.toFixed(1)}${l.count ? ` (${l.count.toLocaleString()})` : ''}` : ''; }
function foodPopupFn(id, pl, g, extra = '') {
  if (!pl?.food) return null;
  return () => foodPopupHTML(id, { name: pl.name, lat: g.lat, lng: g.lng, note: pl.food.note, cuisine: pl.food.cuisine, lvl: pl.food.priceLevel, query: pl.query }, extra);
}
/** 식당 팝업: 이 식당 가격대·평점 + 반경 1.2km 안 다른 식당의 가격대. Google 모드에서만 버튼으로 불러온다(메모리 보관) */
function foodPopupHTML(key, f, extra = '') {
  const near = allFoods().filter((x) => x.key !== key).map((x) => ({ ...x, m: distM(f, x) })).filter((x) => x.m <= POP_FOOD_RADIUS).sort((a, b) => a.m - b.m).slice(0, POP_FOOD_MAX);
  const need = [key, ...near.map((x) => x.key)].filter((k) => !(k in state.gLive)).length;
  const load = state.engine === 'google'
    ? (need ? `<button type="button" class="pop-btn" data-pop-food="${esc(key)}">가격·평점 불러오기 (약 ${need}건 호출)</button>` : '')
    : '<div class="pop-note">가격대·평점은 Google 모드(설정에 API 키)에서 불러올 수 있어요. 지금은 각 식당의 Google 지도 링크로 확인하세요.</div>';
  state.popFood ||= {}; state.popFood[key] = { f, extra, items: [{ key, name: f.name, lat: f.lat, lng: f.lng, query: f.query }, ...near] };
  return `<div class="pop" data-pop-food-wrap="${esc(key)}"><b>${esc(f.name)}</b>${extra}
    <div class="pop-sub">${f.cuisine ? `${esc(f.cuisine)} · ` : ''}${priceInfo(key, f.lvl)}${ratingInfo(key)}</div>
    ${f.note ? `<div class="pop-see">${esc(f.note)}</div>` : ''}
    ${near.length ? `<div class="pop-h">근처 식당 ${near.length}곳 <small>(가까운 순, 거리는 길 따라 추정)</small></div>
    <ul class="pop-list">${near.map((x) => `<li><a href="${mapsSearchURL(x)}" target="_blank" rel="noopener">${esc(x.name)}</a><br><span class="muted num">약 ${fmtDist(x.m * 1.3)}</span> · ${priceInfo(x.key, x.lvl)}${ratingInfo(x.key)}</li>`).join('')}</ul>` : '<div class="pop-note">근처에 저장한 식당 후보가 없어요.</div>'}
    ${load}<div class="pop-note">$ ~ $$$$는 Google 가격대 표시예요. 실제 금액은 메뉴판으로 확인하세요.</div></div>`;
}
/** Google 모드: 팝업의 식당들 가격대(가능하면 1인 가격 범위)·평점을 불러온다. 결과는 메모리에만 */
async function loadPopFood(key, btn) {
  const P = state.popFood?.[key]; if (!P || state.engine !== 'google') return;
  btn.disabled = true; btn.textContent = '불러오는 중…';
  try {
    const { Place } = await google.maps.importLibrary('places');
    for (const x of P.items) {
      if (x.key in state.gLive) continue;
      try {
        const base = { textQuery: x.query || x.name, maxResultCount: 1, region: 'us', locationBias: { center: { lat: x.lat, lng: x.lng }, radius: 300 } };
        const fields = ['id', 'rating', 'userRatingCount', 'priceLevel'];
        gCount('places', 1, 'ts_ent');
        let res;
        if (!state.gNoPriceRange) { try { res = await Place.searchByText({ ...base, fields: [...fields, 'priceRange'] }); } catch (e) { state.gNoPriceRange = true; console.warn('priceRange 미지원, 가격대만', e); } }
        if (!res) res = await Place.searchByText({ ...base, fields });
        const pl = res.places?.[0];
        const money = (m) => (m == null ? null : Number(m.units ?? m.amount ?? NaN));
        const lo = money(pl?.priceRange?.startPrice), hi = money(pl?.priceRange?.endPrice);
        state.gLive[x.key] = pl ? { rating: pl.rating ?? null, count: pl.userRatingCount ?? null, price: pl.priceLevel || null, range: Number.isFinite(lo) ? `1인 $${lo}${Number.isFinite(hi) ? `–${hi}` : '+'}` : null } : {};
      } catch (e) { console.warn('식당 가격 실패', x.key, e); state.gLive[x.key] = {}; }
    }
  } catch (e) { console.warn('식당 가격 실패', e); toast('식당 정보를 불러오지 못했어요'); }
  document.querySelectorAll(`[data-pop-food-wrap="${CSS.escape(key)}"]`).forEach((el) => { el.outerHTML = foodPopupHTML(key, P.f, P.extra); });
  document.querySelectorAll('[data-food]').forEach((el) => { el.outerHTML = foodHTML(el.dataset.food, placeOf(el.dataset.food)); });
}

/* ---------------- 카테고리별 핀 보기(범례를 눌러 켜고 끔, 이 기기 저장) ---------------- */
const catHidden = () => LS.get(KEY.catHide, []).filter((k) => CAT[k]);
function applyCatFilter() { const h = catHidden(); Object.keys(CAT).forEach((k) => $('#app')?.classList.toggle(`hide-cat-${k}`, h.includes(k))); }
function toggleCat(k) {
  let h = catHidden();
  if (k === '*') h = []; else h = h.includes(k) ? h.filter((x) => x !== k) : [...h, k];
  LS.set(KEY.catHide, h); applyCatFilter(); renderLegend();
  state.view?.map?.closePopup?.(); state.view?.info?.close?.();
  if (k !== '*') toast(`${CAT[k].label} 핀을 ${h.includes(k) ? '숨겼어요' : '다시 보여요'}`, 1800);
}

/* ---------------- 주변 마트·쇼핑 ---------------- */
const NEAR_LABEL = { mart: '마트', wholesale: '회원제 창고형', clothes: '의류', outlet: '아울렛', food: '식당 후보' };
const NEAR_ICON = { mart: '마', wholesale: '창', clothes: '옷', outlet: '아', food: '식' };
const NEAR_RADIUS = { mart: 1500, clothes: 1500, food: 1500, wholesale: 12000, outlet: 12000 }; // 직선 거리(m)
/** 이 날 일정 장소 가까이에 있는 주변 마트·쇼핑. 가장 가까운 일정 장소까지의 직선 거리 순 */
function nearbyOf(day) {
  const pts = [...new Set(day.stops.map((s) => s.place))].map((id) => ({ id, c: coordOf(id) })).filter((x) => x.c);
  return (state.nearby || []).map((n) => {
    let best = null;
    for (const p of pts) { const m = distM(p.c, n); if (!best || m < best.m) best = { m, id: p.id }; }
    return best && best.m <= (NEAR_RADIUS[n.cat] || 1500) ? { ...n, m: best.m, from: best.id } : null;
  }).filter(Boolean).filter((n) => !(n.cat === 'food' && state.gLive[`near-${n.id}`]?.rating != null && state.gLive[`near-${n.id}`].rating < state.minRating)).sort((a, b) => a.m - b.m).slice(0, 12);
}
function nearRating(n) {
  const l = state.gLive[`near-${n.id}`];
  if (n.cat !== 'food') return '';
  if (l?.rating != null) return ` · ★ ${l.rating.toFixed(1)}${l.count ? ` (${l.count.toLocaleString()})` : ''}${l.price ? ` · ${PRICE_TXT[l.price] || ''}` : ''}`;
  return ' · 평점 미확인';
}
function nearDist(n) {
  const km = n.m * 1.3 / 1000; // 직선 × 1.3 ≈ 도로 거리 추정
  return km < 1 ? `${Math.round(km * 1000 / 10) * 10}m` : `${km.toFixed(1)}km`;
}
function addNearToDay(id, posArg) {
  const day = state.trip.days[state.dayIdx];
  const n = (state.nearby || []).find((x) => x.id === id); if (!n) return;
  const lat = r5(n.lat), lng = r5(n.lng);
  let pid = Object.keys(state.edits.places).find((x) => { const p = state.edits.places[x]; return p.lat === lat && p.lng === lng; });
  if (!pid) {
    pid = `u${Date.now().toString(36)}`;
    const p = { name: n.name, query: n.query || n.name, lat, lng, custom: true, cat: NEAR_CAT[n.cat] || 'shop', area: NEAR_LABEL[n.cat] || '주변', stay: n.cat === 'food' ? 60 : 45 };
    if (n.cat === 'food') p.food = { meal: null, cuisine: '', dishes: [], rating: null, priceLevel: null, note: n.note || '' };
    state.edits.places[pid] = p; state.trip.places[pid] = p; saveEdits();
  }
  // 가장 가까운 일정 장소 다음에 넣는다(마지막 장소가 가까우면 그 앞에 넣어 숙소 복귀를 마지막으로 유지)
  const idx = day.stops.map((s) => s.place).lastIndexOf(n.from);
  const pos = posArg != null ? posArg : idx < 0 ? day.stops.length - 1 : idx >= day.stops.length - 1 ? day.stops.length - 1 : idx + 1;
  insertStop(day, pid, pos, null);
}
/** Google 모드: 식당 후보의 평점·가격대를 불러온다(메모리 보관만, 저장 안 함). */
async function gLoadNearFood(day) {
  if (state.engine !== 'google') return;
  const list = nearbyOf(day).filter((n) => n.cat === 'food' && !(`near-${n.id}` in state.gLive));
  if (!list.length) return;
  try {
    const { Place } = await google.maps.importLibrary('places');
    for (const n of list) {
      try {
        gCount('places', 1, 'ts_ent'); const { places } = await Place.searchByText({ textQuery: n.query || n.name, fields: ['id', 'rating', 'userRatingCount', 'priceLevel'], maxResultCount: 1, region: 'us', locationBias: { center: { lat: n.lat, lng: n.lng }, radius: 800 } });
        const pl = places?.[0];
        state.gLive[`near-${n.id}`] = pl ? { rating: pl.rating ?? null, count: pl.userRatingCount ?? null, price: pl.priceLevel || null } : {};
      } catch (e) { console.warn('식당 후보 평점 실패', n.id, e); state.gLive[`near-${n.id}`] = {}; }
    }
  } catch (e) { console.warn('식당 후보 평점 실패', e); }
}
function nearbyHTML(day) {
  const list = nearbyOf(day); if (!list.length) return '';
  const on = state.showNearby !== false;
  return `<section class="nearby" aria-label="근처 마트·쇼핑">
    <div class="nearby-head"><h3>근처 마트·쇼핑</h3>
      <button class="btn-ghost sm" type="button" data-act="nearby" aria-pressed="${on}">${on ? '지도에서 숨기기' : '지도에 표시'}</button></div>
    <ul>${list.map((n) => `<li><span class="near-ic" aria-hidden="true">${NEAR_ICON[n.cat] || '·'}</span>
      <div><b>${esc(n.name)}</b><span class="muted"> ${NEAR_LABEL[n.cat] || ''} · ${esc(placeOf(n.from).name)}에서 약 ${nearDist(n)}${nearRating(n)}</span>${n.note ? `<div class="muted">${esc(n.note)}</div>` : ''}</div>
      <span class="near-acts"><button class="btn-ghost sm" type="button" data-near-add="${esc(n.id)}">일정에 넣기</button><a class="quiet-link" href="${mapsSearchURL(n)}" target="_blank" rel="noopener">지도${icon('ext', 12)}</a></span></li>`).join('')}</ul>
    ${state.engine === 'google' ? `<div class="near-load"><button class="btn-ghost sm" type="button" data-load-ratings${ratingCostEstimate(day) ? '' : ' disabled'}>Google 평점 불러오기${ratingCostEstimate(day) ? ` (약 ${ratingCostEstimate(day)}건 호출)` : ' (불러옴)'}</button> <button class="btn-ghost sm" type="button" data-load-hours${hoursTargets(day).length ? '' : ' disabled'}>운영시간 불러오기${hoursTargets(day).length ? ` (약 ${hoursTargets(day).length * 2}건 호출)` : ' (불러옴)'}</button></div><label class="near-filter">식당 Google 평점 <select data-near-min aria-label="식당 최소 평점">${[0, 4, 4.3, 4.5].map((v) => `<option value="${v}"${v === state.minRating ? ' selected' : ''}>${v ? `${v} 이상` : '전체'}</option>`).join('')}</select></label>` : '<p class="muted">Google 모드(설정에 API 키)를 켜면 식당 평점·가격대를 불러와 최소 평점으로 걸러 볼 수 있어요.</p>'}
    <p class="muted">거리는 직선×1.3 추정이고 운영시간은 미확인이에요. 위치는 OpenStreetMap 기준이에요.</p></section>`;
}

function applyRoute(seg, r) {
  if (!r || r.unknown) {
    const a = coordOf(seg.from), b = coordOf(seg.to);
    Object.assign(seg, { status: 'unknown', path: a && b ? [[a.lat, a.lng], [b.lat, b.lng]] : null, pieces: null, meters: null, seconds: null,
      unknownWhy: r?.unknown === 'range' ? '조회 가능 기간(100일 이내) 밖' : '경로 조회 실패' });
  } else Object.assign(seg, { status: 'ok', ...r });
}
/** 하루치 구간 경로를 계산한다. onSeg는 구간 하나가 끝날 때마다 호출된다. */
async function routeDay(day, segs, onSeg, isCurrent = () => true) {
  try {
    if (state.engine === 'google') {
      await gResolvePlaces([...new Set(day.stops.map((s) => s.place))]);
      if (!isCurrent()) return;
      await routeDayGoogle(day, segs, onSeg);
    } else await routeDayOSM(day, segs, onSeg);
  } catch (e) {
    console.error(e);
    segs.filter((s) => s.status === 'pending').forEach((s) => onSeg(s, { unknown: 'fail' }));
  }
}
async function resolveRoutes(day) {
  const token = ++state.token;
  const isCurrent = () => token === state.token;
  let redrawn = state.engine !== 'google';
  await routeDay(day, state.segs, (seg, r) => {
    if (!isCurrent()) return;
    if (!redrawn) { redrawn = true; drawDayOnMap(day, stopLabels(day)); } // Google 좌표로 마커 다시 그림
    applyRoute(seg, r); updateSeg(seg);
  }, isCurrent);
}

function focusSeg(i, fitMap = true) {
  const seg = state.segs.find((s) => s.i === i); if (!seg) return;
  document.querySelectorAll('.seg-card.focus').forEach((el) => el.classList.remove('focus'));
  const card = $(`[data-seg-card="${i}"]`);
  card?.classList.add('focus');
  if (!fitMap) card?.scrollIntoView({ block: 'nearest', behavior: SMOOTH() });
  if (fitMap && seg.path?.length) state.view?.fit(seg.path);
  state.view?.highlight(i);
}

function selectDay(idx) {
  if (pickSlot) cancelMapPick();
  state.orderSug = null; if (state.mapHits?.length) closeMapSearch(false);
  state.dayIdx = Math.max(-1, Math.min(state.trip.days.length - 1, idx));
  LS.set(KEY.day, state.dayIdx);
  history.replaceState(null, '', state.dayIdx < 0 ? '#all' : `#d${state.trip.days[state.dayIdx].day}`);
  document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(+t.dataset.idx === state.dayIdx)));
  $('#day').setAttribute('aria-labelledby', state.dayIdx < 0 ? 'tabAll' : `tab${state.dayIdx}`);
  $('#day').scrollTop = 0;
  if (state.dayIdx < 0) renderOverview(); else renderDay();
}

/* ---------------- 일정 편집: 장소 넣기·빼기·순서·이동수단·시각 ---------------- */
// 편집한 날은 이 브라우저(localStorage)에 일차별로 저장한다. trip.json(원본)은 그대로 두고,
// 설정에서 편집 결과를 trip.json 형식으로 내보내 저장소에 반영할 수 있다.
const STAY_CHOICES = [0, 15, 30, 45, 60, 90, 120, 150, 180, 240];
const WALK_AUTO_M = 1200; // 직선거리 이 안쪽이면 도보, 밖이면 우버로 자동 선택
const clone = (o) => JSON.parse(JSON.stringify(o));
const stopsSig = (stops) => JSON.stringify(stops);

function loadEdits() {
  state.defaultDays = clone(state.trip.days);
  const e = LS.get(KEY.edits, null);
  state.edits = { days: e?.days || {}, places: e?.places || {} };
  Object.entries(state.edits.places).forEach(([id, p]) => { if (!state.trip.places[id]) state.trip.places[id] = p; });
  mergeCustomLodging();
  buildDays();
}

/* ---------------- 숙소 선택: 고른 숙소에 맞춰 그날 일정(trip.json의 lodging.options.*.days)을 바꾼다 ---------------- */
const lodgingSlots = () => Object.entries(state.trip.lodging || {});
/* 나눠 묵기 선택지: options.*.stay2 = { place, nights, moveDay, nightlyUSD, taxRate, rating, reviews }.
   두 번째 숙소는 일정에서 장소 id "<슬롯>2"(예: hotelSF2)로 쓴다 */
const slot2Id = (slot) => `${slot}2`;
/** 장소 id가 숙소 슬롯(또는 나눠 묵기의 두 번째 숙소)이면 그 슬롯 이름 */
const slotOfPlace = (id) => (state.trip.lodging?.[id] ? id : (/2$/.test(id) && state.trip.lodging?.[id.slice(0, -1)] ? id.slice(0, -1) : null));
const optName = (o) => (o.stay2 ? `${o.place.name} → ${o.stay2.place.name}` : o.place.name);
function lodgingChoice(slot) {
  const L = state.trip.lodging?.[slot]; if (!L) return null;
  const c = state.lodgingSel[slot];
  return L.options[c] ? c : L.default;
}
/** 그날이 숙소 슬롯을 쓰는지(기본 일정이나 어느 선택지의 일정에든 나오면) */
function daySlots(dayNum) {
  return lodgingSlots().filter(([slot, L]) => {
    const d0 = state.defaultDays.find((d) => d.day === dayNum);
    if (d0?.stops.some((s) => s.place === slot)) return true;
    return Object.values(L.options).some((o) => o.days?.[dayNum]);
  }).map(([slot]) => slot);
}
function editKey(dayNum) {
  const sig = daySlots(dayNum).map((slot) => `${slot}=${lodgingChoice(slot)}`).join(',');
  return sig ? `${dayNum}@${sig}` : String(dayNum);
}
function isDefaultLodging(dayNum) { return daySlots(dayNum).every((slot) => lodgingChoice(slot) === state.trip.lodging[slot].default); }
function applyLodgingPlaces() {
  lodgingSlots().forEach(([slot, L]) => {
    const o = L.options[lodgingChoice(slot)];
    state.trip.places[slot] = { ...o.place, type: 'hotel' };
    state.geo[slot] = { lat: o.place.lat, lng: o.place.lng };
    delete state.gPlaceCoords[slot];
    const s2 = slot2Id(slot);
    if (o.stay2) { state.trip.places[s2] = { ...o.stay2.place, type: 'hotel' }; state.geo[s2] = { lat: o.stay2.place.lat, lng: o.stay2.place.lng }; }
    else { delete state.trip.places[s2]; delete state.geo[s2]; }
    delete state.gPlaceCoords[s2];
  });
}
const currentChoices = () => Object.fromEntries(lodgingSlots().map(([slot]) => [slot, lodgingChoice(slot)]));
/** 숙소 선택(choices)에 맞는 그날 기본 일정. 선택지에 따로 짠 일정이 있으면 그것을 쓰고,
 *  기본 숙소가 아닌 숙소에 닿는 구간은 거리에 맞춰 이동수단을 고친다(먼 도보 → 우버, 가까운 우버·대중교통 → 도보) */
/** 직접 고른 숙소는 가장 가까운 기본 숙소 선택지의 일정을 바탕으로 쓴다(예: 팰로앨토에 고르면 팰로앨토 일정) */
function templateOption(slot, key) {
  const L = state.trip.lodging[slot], o = L.options[key];
  if (!o?.custom) return key;
  let best = L.default, bestM = Infinity;
  Object.entries(L.options).forEach(([k, x]) => {
    if (x.custom || x.stay2) return;
    const m = distM(o.place, x.place);
    if (m < bestM) { bestM = m; best = k; }
  });
  return best;
}
function baseDayFor(d0, choices) {
  let d = clone(d0);
  daySlots(d.day).forEach((slot) => {
    const v = state.trip.lodging[slot].options[templateOption(slot, choices[slot])]?.days?.[d.day];
    if (v) d = { ...d, ...clone(v) };
  });
  const moved = new Set(daySlots(d.day).filter((slot) => choices[slot] !== state.trip.lodging[slot].default).flatMap((slot) => [slot, slot2Id(slot)]));
  if (moved.size) {
    const co = (id) => {
      const slot = slotOfPlace(id); if (!slot) return coordOf(id);
      const o = state.trip.lodging[slot].options[choices[slot]], pl = id === slot ? o.place : (o.stay2?.place || o.place);
      return { lat: pl.lat, lng: pl.lng };
    };
    d.stops.forEach((b, i) => {
      if (i === 0) return;
      const a = d.stops[i - 1];
      if (!moved.has(a.place) && !moved.has(b.place)) return;
      const ca = co(a.place), cb = co(b.place); if (!ca || !cb) return;
      const m = distM(ca, cb);
      if (b.mode === 'walk' && m > 1300) b.mode = 'uber'; // 직선 1.3km ≈ 걸어서 20분 넘음
      else if (b.mode === 'uber' && m <= 1200) b.mode = 'walk';
      else if (b.mode === 'transit' && m <= 800) { b.mode = 'walk'; delete b.transitModes; }
    });
  }
  return d;
}
function buildDays() {
  applyLodgingPlaces();
  const choices = currentChoices();
  state.trip.days = state.defaultDays.map((d0) => {
    const d = baseDayFor(d0, choices);
    state.baseDays[d.day] = clone(d.stops);
    // 편집은 "일차@숙소선택"별로 따로 저장. 예전 형식("일차")은 기본 숙소일 때만 쓴다
    const ed = state.edits.days[editKey(d.day)] || (isDefaultLodging(d.day) ? state.edits.days[String(d.day)] : null);
    if (ed?.stops?.length) { d.stops = clone(ed.stops); d.edited = true; d.baseChanged = ed.base !== stopsSig(state.baseDays[d.day]); }
    return d;
  });
  state.trip.days = applyDayOrder(state.trip.days);
}
/* ---------------- 날짜 바꾸기: 고정일이 아닌 날끼리 일정 내용을 통째로 바꾼다 ----------------
   tp.dayOrder.v1 = { "<날짜의 일차>": <가져올 일정의 일차> }. 날짜(요일·날씨·운영시간 판단)는 그대로, 내용만 옮긴다.
   옮긴 날은 day.src = 원래 일차. 편집·예약 메모는 원래 일차(내용)를 따라간다.
   숙소 id는 그 날짜의 숙소로 바꾼다(나눠 묵기에서 워프 날 일정을 유니언 스퀘어 날로 옮기는 경우 등) */
const homeOf = (stops) => stops?.[0]?.place;
/** 같은 숙소 슬롯 계열(hotelSF·hotelSF2)의 숙소 id를 home으로 바꾼 복사본 */
function remapHome(stops, home) {
  const fam = slotOfPlace(home);
  return stops.map((st) => (fam && slotOfPlace(st.place) === fam ? { ...st, place: home } : { ...st }));
}
/** 그날을 다른 날과 바꿀 수 없는 이유(없으면 null). trip.json days[].fixed, 숙소가 바뀌는 날, 숙소에서 시작·끝나지 않는 날 */
function dayFixedReason(dayNum) {
  const d0 = state.defaultDays.find((d) => d.day === dayNum); if (d0?.fixed) return d0.fixed;
  const b = state.baseDays[dayNum]; if (!b?.length) return '일정 없음';
  const first = b[0].place, last = b[b.length - 1].place;
  if (!slotOfPlace(first)) return '숙소에서 시작하지 않는 날';
  if (first !== last) return '숙소를 옮기는 날';
  return null;
}
const movableDayNums = () => state.defaultDays.map((d) => d.day).filter((n) => !dayFixedReason(n));
function applyDayOrder(days) {
  state.dayOrderOff = false;
  const ent = Object.entries(state.dayOrder || {}).map(([t, v]) => [+t, +v]).filter(([t, v]) => t !== v);
  if (!ent.length) return days;
  const M = new Set(movableDayNums()), tg = new Set(ent.map(([t]) => t)), src = new Set(ent.map(([, v]) => v));
  // 바꿀 수 있는 날끼리의 순열일 때만 적용(숙소를 바꿔 고정일이 달라지면 원래 순서로 보이고 안내)
  if (!ent.every(([t, v]) => M.has(t) && M.has(v)) || src.size !== ent.length || [...src].some((v) => !tg.has(v))) { state.dayOrderOff = true; return days; }
  const byDay = new Map(days.map((d) => [d.day, d]));
  return days.map((d) => {
    const v = state.dayOrder[d.day]; if (v == null || +v === d.day) return d;
    const c = byDay.get(+v), home = homeOf(state.baseDays[d.day]);
    const stops = remapHome(c.stops, home);
    if (home !== homeOf(c.stops)) { // 숙소가 달라졌으면 숙소에 닿는 구간 이동수단을 거리에 맞춰 고친다
      stops.forEach((b, i) => {
        if (!i) return; const a = stops[i - 1];
        if (a.place !== home && b.place !== home) return;
        const ca = coordOf(a.place), cb = coordOf(b.place); if (!ca || !cb) return;
        const m = distM(ca, cb);
        if (b.mode === 'walk' && m > 1300) b.mode = 'uber';
        else if (b.mode === 'uber' && m <= 1200) b.mode = 'walk';
        else if (b.mode === 'transit' && m <= 800) { b.mode = 'walk'; delete b.transitModes; }
      });
    }
    return { ...c, day: d.day, date: d.date, src: c.day, stops };
  });
}
const srcDay = (day) => day.src ?? day.day;
/** 날짜 a와 b의 일정 내용을 맞바꾼다(날짜의 일차 번호) */
function swapDays(a, b) {
  if (a === b) return;
  const o = { ...(state.dayOrderOff ? {} : state.dayOrder) }, cur = (n) => +(o[n] ?? n);
  const ca = cur(a), cb = cur(b); o[a] = cb; o[b] = ca;
  Object.keys(o).forEach((k) => { if (+o[k] === +k) delete o[k]; });
  state.dayOrder = o; LS.set(KEY.dayOrder, o);
  buildDays();
}
function resetDayOrder() { state.dayOrder = {}; LS.set(KEY.dayOrder, {}); buildDays(); }
/* ---------------- 간단히 보기: 장소·시각·이동만 보이고 누르면 펼친다 ---------------- */
const compactOn = () => state.compact && !state.editing && state.dayIdx >= 0;
function toggleStopOpen(li) {
  const day = state.trip.days[state.dayIdx], k = `${day.day}:${li.dataset.stop}`;
  const open = li.classList.toggle('open');
  open ? state.openStops.add(k) : state.openStops.delete(k);
  const ic = li.querySelector('.more-ic'); if (ic) ic.innerHTML = icon(open ? 'up' : 'down', 14);
}
/** 일차 화면 머리의 "날짜 바꾸기" 선택 */
function swapPickHTML(day) {
  if (dayFixedReason(day.day)) return '';
  const others = state.trip.days.filter((d) => d.day !== day.day && !dayFixedReason(d.day));
  if (!others.length) return '';
  return `<label class="lodging-pick swap-pick"><span>날짜 바꾸기</span><select data-swap="${day.day}"><option value="">다른 날과 바꾸기…</option>${others.map((d) => { const p = dateParts(d.date); const clash = closedOnDate(day.stops, d.date).length || closedOnDate(d.stops, day.date).length; return `<option value="${d.day}">${d.day}일차(${p.m}/${p.d} ${p.wd}) ${esc(d.title || '')}${clash ? ' · 바꾸면 휴무 겹침' : ''}</option>`; }).join('')}</select></label>`;
}
/** 전체 탭: 날짜별 일정 순서. 바꿀 수 있는 날은 위·아래로 옮기고, 예보가 나오면(16일 전부터) 날씨를 같이 보여 준다 */
function dayOrderHTML() {
  const days = state.trip.days, mov = days.filter((d) => !dayFixedReason(d.day)).map((d) => d.day);
  if (mov.length < 2) return '';
  const changed = days.some((d) => d.src != null), sel = mov.includes(state.swapSel) ? state.swapSel : null;
  const selDay = sel != null ? days.find((d) => d.day === sel) : null;
  const closedTxt = (stops, iso) => closedOnDate(stops, iso).map((id) => `${placeOf(id).name} ${WD[wdOf(iso)]}요일 휴무`).join(', ');
  const rows = days.map((d) => {
    const p = dateParts(d.date), why = dayFixedReason(d.day), now = closedTxt(d.stops, d.date);
    let prev = '';
    if (selDay && !why && d.day !== sel) { // 고른 날과 바꾸면 휴무에 걸리는지 미리 보기
      const a = closedTxt(selDay.stops, d.date), b = closedTxt(d.stops, selDay.date), t = [a, b].filter(Boolean).join(', ');
      prev = `<span class="order-prev${t ? ' warn' : ''}">${t ? `바꾸면 ${esc(t)}` : '바꿔도 휴무 없음'}</span>`;
    }
    const body = `<span class="order-date"><b>${d.day}일차</b> ${p.m}/${p.d} ${p.wd}</span><span class="order-title">${esc(d.title || '')}${d.src != null ? ` <em class="edited">원래 ${d.src}일차</em>` : ''}<span class="order-wx" data-order-wx="${d.day}"></span>${now ? `<span class="order-closed">${esc(now)}</span>` : ''}${prev}</span>`;
    if (why) return `<li class="fixed">${body}<span class="order-fixed">고정 · ${esc(why)}</span></li>`;
    const label = sel == null ? '누르고 바꿀 날 고르기' : d.day === sel ? '고름 · 다시 누르면 취소' : '여기와 바꾸기';
    return `<li class="movable${d.day === sel ? ' sel' : ''}"><button type="button" data-swap-sel="${d.day}" aria-pressed="${d.day === sel}">${body}<span class="order-act">${label}</span></button></li>`;
  }).join('');
  return `<section class="day-order" id="dayOrder"><h3>날짜 바꾸기</h3>
    <p class="hint">바꾸고 싶은 날을 누른 다음, 바꿀 날을 누르면 두 날의 일정이 통째로 맞바뀌어요. 실리콘밸리·워리어스 경기·출국처럼 날짜가 정해진 날은 그대로예요. 날씨 예보(16일 전부터)와 휴무일을 같이 보여 줘요. 이 기기에만 저장돼요.</p>
    ${state.dayOrderOff ? '<p class="hint caution">지금 숙소 선택에서는 저장해 둔 순서를 쓸 수 없어 원래 순서로 보여요(숙소를 옮기는 날이 바뀜).</p>' : ''}
    <ol>${rows}</ol>
    ${changed ? '<button type="button" class="btn-ghost sm" data-act="order-reset">원래 순서로</button>' : ''}</section>`;
}
async function loadOrderWeather() {
  for (const d of state.trip.days) {
    const el = document.querySelector(`[data-order-wx="${d.day}"]`); if (!el) return;
    const ahead = wxDaysAhead(d); if (ahead < 0 || ahead > 15) continue;
    const w = await fetchWeather(d); const el2 = document.querySelector(`[data-order-wx="${d.day}"]`);
    if (w && el2) el2.textContent = ` · ${wxText(w.code)} ${Math.round(w.max)}°${w.pop != null ? ` 강수 ${w.pop}%` : ''}`;
  }
}
function setLodging(slot, key) {
  if (lodgingChoice(slot) === key) return;
  state.lodgingSel[slot] = key; LS.set(KEY.lodging, state.lodgingSel);
  buildDays();
  const L = state.trip.lodging[slot];
  toast(`${L.options[key].title}(으)로 바꾸고 그 숙소에 맞춰 일정을 다시 짰어요`);
  selectDay(state.dayIdx);
}
/** 인원별 1박 요금. trip.json의 nightlyUSD는 {"2": 요금, "3": 요금}. 1명은 2명 요금, 모르는 인원은 null */
function nightlyFor(o, people = state.settings.people) {
  const n = o?.nightlyUSD; if (n == null) return null;
  if (typeof n === 'number') return n;
  if (n[people] != null) return n[people];
  if (people <= 2) return n[2] ?? n[3] ?? null; // 2명 요금을 못 찾았으면 3명 요금(보통 같거나 더 비쌈)으로
  return null;
}
/** 지금 인원 요금이 없어 다른 인원 요금을 쓰는 중인지 */
const nightlyApprox = (o, people = state.settings.people) => typeof o?.nightlyUSD === 'object' && o.nightlyUSD != null && o.nightlyUSD[people] == null && nightlyFor(o, people) != null;
const quoteKey = (slot, key) => `${slot}:${key}:${state.settings.people}`;
/* ---------------- 직접 고른 숙소: 지도에서 위치를 누르거나 이름으로 검색 ---------------- */
function mergeCustomLodging() {
  lodgingSlots().forEach(([slot, L]) => {
    Object.keys(L.options).forEach((k) => { if (L.options[k].custom) delete L.options[k]; });
    Object.entries(state.customLodging[slot] || {}).forEach(([k, o]) => { L.options[k] = { ...o, custom: true }; });
  });
}
function saveCustomLodging() { LS.set(KEY.customLodging, state.customLodging); mergeCustomLodging(); }
function addCustomLodging(slot, { name, query, lat, lng, p2, p3, rating }) {
  const L = state.trip.lodging[slot], def = L.options[L.default];
  const key = `c${Date.now().toString(36)}`;
  const nightly = {}; if (p2 != null) nightly[2] = p2; if (p3 != null) nightly[3] = p3;
  (state.customLodging[slot] ||= {})[key] = {
    title: '직접 고른 숙소',
    place: { name: name || '고른 위치', query: query || `${r5(lat)},${r5(lng)}`, lat: r5(lat), lng: r5(lng), area: def.place.area },
    nightlyUSD: Object.keys(nightly).length ? nightly : null, rating: rating ?? null, reviews: null,
    taxRate: def.taxRate, perks: '', summary: '직접 고른 숙소예요. 숙소에 닿는 구간은 거리에 맞춰 도보·우버가 바뀌어요.',
  };
  saveCustomLodging();
  state.lodgingSel[slot] = key; LS.set(KEY.lodging, state.lodgingSel);
  buildDays(); rerender();
  toast(`${name || '고른 위치'}을(를) ${L.label} 숙소로 정하고 일정을 다시 짰어요`);
}
function updateCustomLodging(slot, key, field, value) {
  const o = state.customLodging[slot]?.[key]; if (!o) return;
  if (field === 'rating') o.rating = value;
  else { o.nightlyUSD = { ...(o.nightlyUSD || {}) }; if (value == null) delete o.nightlyUSD[field]; else o.nightlyUSD[field] = value; }
  saveCustomLodging(); rerender();
}
function deleteCustomLodging(slot, key) {
  if (!state.customLodging[slot]?.[key]) return;
  delete state.customLodging[slot][key]; saveCustomLodging();
  if (state.lodgingSel[slot] === key) { delete state.lodgingSel[slot]; LS.set(KEY.lodging, state.lodgingSel); }
  buildDays(); rerender(); toast('직접 고른 숙소를 지웠어요');
}

let pickSlot = null;
function startMapPick(slot) {
  if (!state.view?.pickOnce) { toast('지도를 불러오지 못해 위치를 고를 수 없어요'); return; }
  pickSlot = slot;
  const wrap = $('#mapWrap');
  if (!$('#mapPick')) wrap.insertAdjacentHTML('beforeend', '<div class="map-pick" id="mapPick"><span></span><button type="button" class="btn-ghost sm" id="btnPickCancel">취소</button></div>');
  $('#mapPick span').textContent = `${state.trip.lodging[slot].label} 숙소 위치를 지도에서 누르세요`;
  $('#btnPickCancel').onclick = cancelMapPick;
  if ($('#app').classList.contains('map-big') === false) wrap.scrollIntoView({ block: 'nearest', behavior: SMOOTH() });
  state.view.pickOnce(async (lat, lng) => {
    $('#mapPick')?.remove();
    let name = '', query = '';
    try { // 고른 자리의 건물 이름(있으면)
      const r = await (await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&accept-language=ko,en&lat=${lat}&lon=${lng}`)).json();
      name = r.name || ''; query = r.display_name || '';
    } catch (e) { console.warn(e); }
    openHotelDialog(slot, { name, query, lat, lng });
  });
}
function cancelMapPick() { state.view?.cancelPick?.(); $('#mapPick')?.remove(); pickSlot = null; }

function openHotelDialog(slot, place) {
  const d = $('#hotelDlg'), f = $('#hotelForm');
  f.reset();
  f.hname.value = place.name || '';
  $('#hotelWhere').textContent = place.query || `${r5(place.lat)}, ${r5(place.lng)}`;
  $('#hotelSlot').textContent = state.trip.lodging[slot].label;
  d.dataset.slot = slot; d._place = place;
  d.showModal();
  if (matchMedia('(pointer: fine)').matches) f.hname.focus(); // 휴대폰에선 키보드가 바로 뜨지 않게
}
function bindHotelDialog() {
  const d = $('#hotelDlg'), f = $('#hotelForm');
  const num = (v) => { const x = parseFloat(String(v).replace(/[$,\s]/g, '')); return Number.isFinite(x) && x >= 0 ? x : null; };
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const place = d._place; if (!place) return;
    addCustomLodging(d.dataset.slot, { name: f.hname.value.trim() || place.name, query: place.query, lat: place.lat, lng: place.lng, p2: num(f.hp2.value), p3: num(f.hp3.value), rating: num(f.hrating.value) });
    d.close();
  });
}
let hotelSearchAt = 0;
async function searchHotels(slot, q) {
  const ul = $(`[data-hotel-results="${slot}"]`); if (!ul || !q.trim()) return;
  if (Date.now() - hotelSearchAt < 1100) { toast('잠시 후 다시 검색해 주세요'); return; } // Nominatim 이용 정책: 초당 1회 이하
  hotelSearchAt = Date.now();
  ul.innerHTML = '<li class="muted">찾는 중…</li>';
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=ko,en&viewbox=-123.2,38.2,-121.5,37.0&bounded=1&q=${encodeURIComponent(q.trim())}`;
    const res = await fetch(url); if (!res.ok) throw new Error(`Nominatim ${res.status}`);
    const list = await res.json();
    state.hotelHits = list;
    ul.innerHTML = list.length
      ? list.map((r, k) => `<li><div><b>${esc(r.name || r.display_name.split(',')[0])}</b><span>${esc(r.display_name)}</span></div><button type="button" class="btn-ghost sm" data-hotel-pick="${esc(slot)}:${k}">이 숙소</button></li>`).join('')
      : '<li class="muted">찾지 못했어요. 영어 이름이나 주소로 다시 찾거나, 지도에서 위치를 골라 주세요.</li>';
  } catch (e) { console.warn(e); ul.innerHTML = '<li class="caution-text">검색하지 못했어요. 잠시 후 다시 해 보거나 지도에서 위치를 골라 주세요.</li>'; }
}

/** Booking.com 조회 스냅샷(trip.json의 booking: 성인 3명 총액). short면 팝업용 한 줄 */
function bookingText(o, L, short) {
  const b = o?.booking; if (!b) return '';
  const md = (d) => { const p = dateParts(d); return `${p.m}/${p.d}`; };
  const free = b.free != null ? `무료취소 ${fmtUSD(b.free)}${b.freeBy ? `(${md(b.freeBy)}까지)` : ''}` : '';
  const nonref = b.nonref != null ? `환불불가 ${fmtUSD(b.nonref)}` : '';
  if (short) return `Booking 3명 ${L.nights}박 ${b.free != null ? fmtUSD(b.free) + ' 무료취소' : fmtUSD(b.nonref) + ' 환불불가'}${b.score != null ? ` · ${b.score.toFixed(1)}/10` : ''}`;
  return `Booking.com 3명 ${L.nights}박: ${[free, nonref].filter(Boolean).join(' · ')}${b.room ? ` · ${b.room}` : ''}${b.breakfast ? ' · 조식 포함' : ''}${b.score != null ? ` · 평점 ${b.score.toFixed(1)}/10${b.reviews != null ? `(${b.reviews.toLocaleString()})` : ''}` : ''}`;
}
/** 1박 요금. 나눠 묵기는 두 숙소를 박수로 가중 평균 */
function nightlyShow(o, L) {
  if (!o?.stay2) return nightlyFor(o);
  const n1 = nightlyFor(o), n2 = nightlyFor(o.stay2), k = o.stay2.nights;
  return n1 == null || n2 == null ? null : Math.round((n1 * (L.nights - k) + n2 * k) / L.nights);
}
const nightlyShowApprox = (o) => nightlyApprox(o) || (o?.stay2 ? nightlyApprox(o.stay2) : false);
const nightlyLabel = (o, L) => { const n = nightlyShow(o, L); return n == null ? null : `${fmtUSD(n)}${o?.stay2 ? ' 평균' : ''}`; };
function lodgingCost(slot, key) {
  const L = state.trip.lodging[slot], o = L.options[key];
  const q = state.quotes[quoteKey(slot, key)];
  if (q != null) return { total: q, src: 'quote' };
  const n = nightlyFor(o);
  if (n == null) return { total: null, src: null };
  if (o.stay2) {
    const n2 = nightlyFor(o.stay2), k = o.stay2.nights; if (n2 == null) return { total: null, src: null };
    return { total: Math.round(n * (L.nights - k) * (1 + (o.taxRate || 0)) + n2 * k * (1 + (o.stay2.taxRate || 0))), src: 'estimate' };
  }
  return { total: Math.round(n * L.nights * (1 + (o.taxRate || 0))), src: 'estimate' };
}
function hotelLinks(name, query, L) {
  const q = encodeURIComponent(query || name);
  const n = encodeURIComponent(name);
  return [
    ['Google 지도 평점', `https://www.google.com/maps/search/?api=1&query=${q}`],
    [`Booking.com (${L.guests}명·날짜)`, `https://www.booking.com/searchresults.html?ss=${n}&checkin=${L.checkin}&checkout=${L.checkout}&group_adults=${L.guests}&group_children=0&no_rooms=1`],
    ['Tripadvisor 후기', `https://www.tripadvisor.com/Search?q=${n}`],
  ].map(([t, u]) => `<a class="quiet-link" href="${u}" target="_blank" rel="noopener">${esc(t)}${icon('ext', 12)}</a>`).join('');
}
/** 자동차 구간(미리 계산·저장한 OSRM 결과 우선) */
async function carLeg(a, b) {
  const key = osmKey('car', a, b);
  let r = state.osmPre[key] || state.osmLive[key];
  if (!r) {
    const res = await fetch(`https://routing.openstreetmap.de/routed-car/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=full&geometries=polyline`);
    const j = await res.json(); if (j.code !== 'Ok') throw new Error(`OSRM ${j.code}`);
    r = { m: Math.round(j.routes[0].distance), s: Math.round(j.routes[0].duration), p: j.routes[0].geometry };
    state.osmLive[key] = r; LS.set(KEY.osm, state.osmLive);
  }
  return { meters: r.m, seconds: r.s };
}
/** 숙소 선택지별 우버 추정 합계(그 숙소를 쓰는 날, 편집 전 기본 일정 기준) */
async function optionUber(slot, key) {
  const o = state.trip.lodging[slot].options[key];
  const choices = { ...currentChoices(), [slot]: key };
  const p2 = o.stay2?.place || o.place;
  const co = (id) => (id === slot ? { lat: o.place.lat, lng: o.place.lng } : id === slot2Id(slot) ? { lat: p2.lat, lng: p2.lng } : state.geo[id] || coordOf(id));
  let sum = 0;
  for (const d0 of state.defaultDays) {
    if (!daySlots(d0.day).includes(slot)) continue;
    const stops = baseDayFor(d0, choices).stops;
    for (let i = 1; i < stops.length; i++) {
      if (stops[i].mode !== 'uber') continue;
      const a = co(stops[i - 1].place), b = co(stops[i].place); if (!a || !b) continue;
      sum += uberEstimate(await carLeg(a, b)) || 0;
    }
  }
  return sum;
}
function daysOfSlot(slot) {
  const n = state.defaultDays.filter((d) => daySlots(d.day).includes(slot)).map((d) => d.day);
  return n.length > 1 ? `${n[0]}~${n[n.length - 1]}일차` : `${n[0]}일차`;
}
function lodgingPickHTML(day) {
  return daySlots(day.day).map((slot) => {
    const L = state.trip.lodging[slot]; const cur = lodgingChoice(slot);
    return `<label class="lodging-pick"><span>${esc(L.label)} 숙소</span><select data-lodging="${esc(slot)}">${Object.entries(L.options).map(([k, o]) => `<option value="${esc(k)}"${k === cur ? ' selected' : ''}>${esc(o.title)}${nightlyLabel(o, L) != null ? ` · 1박 ${nightlyLabel(o, L)}` : ''}</option>`).join('')}</select></label>`;
  }).join('');
}
function lodgingCompareHTML() {
  return lodgingSlots().map(([slot, L]) => {
    const cur = lodgingChoice(slot);
    const ci = dateParts(L.checkin), co = dateParts(L.checkout);
    const cards = Object.entries(L.options).map(([k, o]) => {
      const c = lodgingCost(slot, k);
      const q = state.quotes[quoteKey(slot, k)];
      const alts = (o.alts || []).map((a) => `<li><b>${esc(a.name)}</b> <span class="num">1박 ${nightlyFor(a) != null ? fmtUSD(nightlyFor(a)) : '미확인'}${nightlyApprox(a) ? '(3명 요금)' : ''}</span> · ★${a.rating.toFixed(1)} (${a.reviews})${a.note ? ` · ${esc(a.note)}` : ''}<div class="links">${hotelLinks(a.name, `${a.name}, ${o.place.area || ''} CA`, L)}</div></li>`).join('');
      return `<article class="lodge${k === cur ? ' on' : ''}">
        <div class="lodge-head"><div><b>${esc(o.title)}</b><span>${esc(optName(o))}</span></div>
          ${k === cur ? '<span class="lodge-badge">지금 일정</span>' : `<button type="button" class="btn-ghost sm" data-lodging-set="${esc(slot)}:${esc(k)}">이 숙소로 일정 보기</button>`}</div>
        <dl class="lodge-nums">
          <div><dt>1박 ${state.settings.people}명</dt><dd class="num">${nightlyLabel(o, L) ?? (state.settings.people > 3 ? '방 2개 필요할 수 있음' : '미확인')}${nightlyShowApprox(o) ? ' <small>3명 요금</small>' : ''}</dd></div>
          <div><dt>평점</dt><dd class="num">★${o.rating != null ? o.rating.toFixed(1) : '—'}${o.reviews != null ? ` <small>(${o.reviews})</small>` : ''}</dd></div>
          <div><dt>${L.nights}박${c.src === 'quote' ? ' 견적' : '+세금'}</dt><dd class="num">${c.total != null ? `${c.src === 'estimate' ? '약 ' : ''}${fmtUSD(c.total)}` : '—'}</dd></div>
          <div><dt>우버(추정)</dt><dd class="num" data-opt-uber="${esc(slot)}:${esc(k)}">…</dd></div>
          <div><dt>합계</dt><dd class="num" data-opt-total="${esc(slot)}:${esc(k)}">…</dd></div>
        </dl>
        ${[o.place, o.stay2?.place].filter(Boolean).map((pl) => { const a = incAround(pl), who = o.stay2 ? `${pl.name}: ` : ''; return a ? `<p class="inc-note${a.pTop >= 95 ? ' high' : ''}">${esc(who + incText(a))}${a.tv ? `, 그중 차량 털이 ${a.tv}건` : ''}</p>` : (pl.lat < 37.70 ? '<p class="inc-note muted">SF 밖이라 SFPD 사건 통계는 없어요</p>' : ''); }).join('')}
        ${o.booking ? `<p class="lodge-bk">${esc(bookingText(o, L))}</p>` : ''}
        <p class="lodge-note">${esc(o.summary || '')}${o.custom ? ` 가장 가까운 "${esc(L.options[templateOption(slot, k)].title)}" 일정을 바탕으로 짰어요.` : ''}${o.perks ? `<br>${esc(o.perks)}` : ''}</p>
        ${o.stay2 ? (() => { const mid = shiftISO(L.checkout, -o.stay2.nights); return `<div class="links"><small>${esc(o.place.name)}</small> ${hotelLinks(o.place.name, o.place.query, { ...L, checkout: mid })}</div><div class="links"><small>${esc(o.stay2.place.name)}</small> ${hotelLinks(o.stay2.place.name, o.stay2.place.query, { ...L, checkin: mid })}</div>`; })() : `<div class="links">${hotelLinks(o.place.name, o.place.query, L)}</div>`}
        ${o.custom ? `<div class="cprice">
          <label>1박 2명 $<input inputmode="decimal" data-cprice="${esc(slot)}:${esc(k)}:2" value="${o.nightlyUSD?.[2] ?? ''}"></label>
          <label>1박 3명 $<input inputmode="decimal" data-cprice="${esc(slot)}:${esc(k)}:3" value="${o.nightlyUSD?.[3] ?? ''}"></label>
          <label>평점<input inputmode="decimal" data-cprice="${esc(slot)}:${esc(k)}:rating" value="${o.rating ?? ''}" placeholder="4.3"></label>
          <button type="button" class="btn-ghost sm danger" data-lodging-del="${esc(slot)}:${esc(k)}">지우기</button></div>` : ''}
        <label class="fare quote">실제 견적(${state.settings.people}명, ${L.nights}박 총액, 세금 포함) $<input inputmode="decimal" data-quote="${esc(quoteKey(slot, k))}" value="${q ?? ''}" placeholder="${c.src === 'estimate' ? c.total : ''}"></label>
        ${alts ? `<details><summary>같은 지역 다른 후보</summary><ul class="alts">${alts}</ul></details>` : ''}
      </article>`;
    }).join('');
    return `<section class="lodging" aria-label="숙소 비교"><h3>숙소 비교: ${esc(L.label)} <small>${ci.m}/${ci.d}~${co.m}/${co.d}, ${L.guests}명</small></h3>
      <div class="lodge-list">${cards}</div>
      <div class="lodge-add">
        <b>다른 숙소 직접 고르기</b>
        <p class="hint">지도에서 위치를 누르거나 호텔 이름으로 찾으면 선택지에 더해지고, 그 숙소에 맞춰 일정이 바뀌어요. 요금은 숙소 앱에서 본 값을 넣어 주세요.</p>
        <div class="row wrap"><button type="button" class="btn-ghost sm" data-pick-map="${esc(slot)}">지도에서 위치 고르기</button></div>
        <form class="row" data-hotel-search="${esc(slot)}"><input type="text" placeholder="호텔 이름 (예: Hotel Nikko)" aria-label="호텔 이름" enterkeyhint="search"><button type="submit" class="btn-ghost">검색</button></form>
        <ul class="search-results" data-hotel-results="${esc(slot)}"></ul>
      </div>
      <p class="hint">${esc(L.priceNote || '')}.${L.bookingNote ? ` ${esc(L.bookingNote)}.` : ''} 세금은 지역 세율로 더한 추정이에요. 우버는 앱의 가정 단가로, 이 숙소에 묵는 날(${daysOfSlot(slot)})의 기본 일정만 계산했어요. 숙소를 바꾸면 그 숙소에 맞춰 일정과 이동수단이 바뀌고, 편집한 내용은 숙소별로 따로 저장돼요.</p></section>`;
  }).join('');
}
function updateLodgingNums() {
  lodgingSlots().forEach(([slot, L]) => Object.keys(L.options).forEach(async (k) => {
    const id = `${slot}:${k}`;
    if (state.optUber[id] == null) { try { state.optUber[id] = await optionUber(slot, k); } catch (e) { console.warn(e); return; } }
    const u = $(`[data-opt-uber="${id}"]`), t = $(`[data-opt-total="${id}"]`); if (!u || !t) return;
    const c = lodgingCost(slot, k);
    u.textContent = fmtUSD(state.optUber[id]);
    t.textContent = c.total != null ? `약 ${fmtUSD(c.total + state.optUber[id])}` : '—';
  }));
}
function saveEdits() { LS.set(KEY.edits, state.edits); }
function commitDay(day) {
  const n = srcDay(day), base = state.baseDays[n];
  const key = editKey(n);
  if (key !== String(n) && isDefaultLodging(n)) delete state.edits.days[String(n)]; // 예전 형식 키 정리
  // 다른 날짜로 옮긴 일정이면 숙소 id를 원래 날의 숙소로 되돌려 저장(순서를 되돌려도 맞게)
  const stops = day.src != null ? remapHome(day.stops, homeOf(base)) : day.stops;
  if (stopsSig(stops) === stopsSig(base)) { delete state.edits.days[key]; day.edited = false; day.baseChanged = false; }
  else { state.edits.days[key] = { stops: clone(stops), base: stopsSig(base), at: new Date().toISOString() }; day.edited = true; }
  saveEdits();
  const keep = $('#day').scrollTop;
  renderDay();
  $('#day').scrollTop = keep;
}
function resetDay(day) {
  const n = srcDay(day);
  delete state.edits.days[editKey(n)];
  if (isDefaultLodging(n)) delete state.edits.days[String(n)];
  saveEdits(); buildDays(); renderDay(); toast(`${day.day}일차를 원래 일정으로 되돌렸어요`);
}
function resetAllEdits() {
  state.edits.days = {}; saveEdits(); buildDays();
}

function distM(a, b) {
  const R = 6371e3, toR = Math.PI / 180;
  const x = (b.lng - a.lng) * toR * Math.cos(((a.lat + b.lat) / 2) * toR), y = (b.lat - a.lat) * toR;
  return Math.sqrt(x * x + y * y) * R;
}
function autoMode(fromId, toId) {
  const a = coordOf(fromId), b = coordOf(toId);
  if (a && b && distM(a, b) <= WALK_AUTO_M) return 'walk';
  return state.trip.modes.uber ? 'uber' : Object.keys(state.trip.modes)[0];
}
/** 순서가 바뀐 뒤 첫 장소의 이동수단은 비우고, 이동수단이 빈 나머지 장소는 거리로 정한다 */
function normalizeModes(day) {
  day.stops.forEach((s, k) => {
    if (k === 0) { s.mode = null; delete s.transitModes; return; }
    if (!s.mode) s.mode = autoMode(day.stops[k - 1].place, s.place);
  });
}

function editBannerHTML(day) {
  if (state.editing) {
    return `<div class="edit-banner"><span>편집 중이에요. 바꾼 내용은 이 기기에 바로 저장되고 경로·시간·합계를 다시 계산해요.</span>
      ${day.edited ? '<button class="btn-ghost sm" type="button" data-act="reset-day">이 날 원래대로</button>' : ''}</div>`;
  }
  if (!day.edited) return '';
  return `<div class="edit-banner quiet"><span>편집한 일정이에요(이 기기에 저장).${day.baseChanged ? ' 그 뒤 원본 일정도 바뀌었어요.' : ''}</span>
    <button class="btn-ghost sm" type="button" data-act="reset-day">원래대로</button></div>`;
}
function editRowHTML(day, idx) {
  const s = day.stops[idx];
  const n = day.stops.length;
  const pl = placeOf(s.place);
  const defStay = pl.stay ?? (pl.type === 'hotel' ? 0 : DEFAULT_STAY);
  const modeSel = idx > 0
    ? `<label>오는 방법<select data-edit="mode" data-idx="${idx}">${Object.entries(state.trip.modes).map(([k, m]) => `<option value="${k}"${k === s.mode ? ' selected' : ''}>${esc(m.label)}</option>`).join('')}</select></label>`
    : '';
  const staySel = idx < n - 1
    ? `<label>머무름<select data-edit="stay" data-idx="${idx}"><option value=""${s.stay == null ? ' selected' : ''}>기본 ${fmtDur(defStay * 60)}</option>${STAY_CHOICES.map((m) => `<option value="${m}"${s.stay === m ? ' selected' : ''}>${m ? fmtDur(m * 60) : '안 머묾'}</option>`).join('')}</select></label>`
    : '';
  return `<div class="edit-row">
    ${modeSel}
    <label>시각<input type="time" data-edit="time" data-idx="${idx}" value="${esc(s.time || '')}" step="300"></label>
    ${staySel}
    <span class="edit-btns">
      <button type="button" class="icon-btn sm drag-handle" data-drag="${idx}" aria-label="끌어서 순서 바꾸기" title="끌어서 순서 바꾸기">${icon('drag', 16)}</button>
      <button type="button" class="icon-btn sm" data-act="up" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''} aria-label="위로">${icon('up', 16)}</button>
      <button type="button" class="icon-btn sm" data-act="down" data-idx="${idx}" ${idx === n - 1 ? 'disabled' : ''} aria-label="아래로">${icon('down', 16)}</button>
      <button type="button" class="icon-btn sm danger" data-act="del" data-idx="${idx}" ${n <= 1 ? 'disabled' : ''} aria-label="${esc(pl.name)} 빼기">${icon('x', 16)}</button>
    </span>
  </div>`;
}
function placeUseDays(id) { return state.trip.days.filter((d) => d.stops.some((s) => s.place === id)).map((d) => d.day); }
function addPanelHTML(day) {
  const groups = new Map();
  Object.entries(state.trip.places).forEach(([id, p]) => {
    const area = p.type === 'hotel' ? '숙소' : p.custom ? '직접 추가한 장소' : (p.area || '기타');
    if (!groups.has(area)) groups.set(area, []);
    groups.get(area).push([id, p]);
  });
  // 그날 지나는 지역을 먼저, 숙소·공항은 맨 뒤. 기본 선택은 아직 어느 날에도 없는 첫 장소
  const dayAreas = new Set(day.stops.map((s) => placeOf(s.place).area).filter(Boolean));
  const cities = new Set([...dayAreas].map((a) => a.split(' ')[0]));
  const rank = (area) => (area === '직접 추가한 장소' ? 0 : dayAreas.has(area) ? 1 : area === '숙소' || area === '공항' ? 4 : cities.has(area.split(' ')[0]) ? 2 : 3);
  const sorted = [...groups.entries()].sort((x, y) => rank(x[0]) - rank(y[0]));
  let picked = false;
  const opts = sorted.map(([area, list]) => `<optgroup label="${esc(area)}${dayAreas.has(area) ? ' · 이날 동선' : ''}">${list.map(([id, p]) => {
    const used = placeUseDays(id);
    const sel = !picked && !used.length && p.type !== 'hotel' ? (picked = true) : false;
    return `<option value="${esc(id)}"${sel ? ' selected' : ''}>${esc(p.name)}${used.length ? ` (${used.join('·')}일차)` : ''}</option>`;
  }).join('')}</optgroup>`).join('');
  const labels = stopLabels(day);
  const last = day.stops.length - 1;
  const defPos = placeOf(day.stops[last]?.place).type === 'hotel' && last > 0 ? last : last + 1; // 숙소 귀가 앞
  const pos = day.stops.map((s, k) => `<option value="${k + 1}"${k + 1 === defPos ? ' selected' : ''}>${labels[k] ? `${labels[k]}. ` : '숙소 '}${esc(placeOf(s.place).name)} 다음</option>`).join('');
  return `<section class="add-stop" aria-label="장소 추가">
    <h3>방문 순서 추천</h3>
    <div class="row"><button type="button" class="btn-ghost" data-act="suggest-order">이동거리가 짧은 순서 찾기</button></div>
    ${orderSugHTML(day)}
    <h3>다른 일차 일정 가져오기</h3>
    <div class="row"><select id="copySrc" aria-label="가져올 일차">${state.trip.days.filter((d) => d.day !== day.day).map((d) => `<option value="${d.day}">${d.day}일차 · ${esc(d.title || '')} (${d.stops.filter((x) => placeOf(x.place).type !== 'hotel').length}곳)</option>`).join('')}</select><button type="button" class="btn-ghost" data-act="copy-day">가져오기</button></div>
    <p class="hint">출발·귀가 숙소는 이 일차 것을 그대로 두고 방문 장소만 가져와요. 되돌리려면 "원래 일정으로".</p>
    <h3>장소 넣기</h3>
    <div class="add-grid">
      <label>장소<select id="addPlace">${opts}</select></label>
      <label>위치<select id="addPos"><option value="0">맨 앞</option>${pos}</select></label>
      <label>오는 방법<select id="addMode"><option value="">자동(${WALK_AUTO_M / 1000}km 안은 도보)</option>${Object.entries(state.trip.modes).map(([k, m]) => `<option value="${k}">${esc(m.label)}</option>`).join('')}</select></label>
    </div>
    <div class="row"><button type="button" class="btn" data-act="add">이 장소 넣기</button></div>
    <h3>목록에 없는 장소 찾기</h3>
    <form class="row" id="placeSearch"><input type="text" id="placeQ" placeholder="이름 입력 또는 Google 지도 공유 텍스트 붙여넣기" enterkeyhint="search" aria-label="장소 검색"><button type="submit" class="btn-ghost">검색</button></form>
    <ul class="search-results" id="searchResults"></ul>
    <p class="hint">검색은 <a href="https://nominatim.openstreetmap.org/" target="_blank" rel="noopener">OpenStreetMap Nominatim</a>(© OpenStreetMap contributors, ODbL)을 쓰고, 샌프란시스코 베이 지역만 찾아요. Google 지도에서 식당을 <b>공유 → 복사</b>한 뒤 붙여넣어도 돼요(앱을 홈 화면에 설치하면 공유 시트에서 바로 보낼 수 있어요). 고른 장소는 이 기기에만 저장돼요.</p>
  </section>`;
}

function insertStop(day, placeId, pos, mode) {
  const at = Math.max(0, Math.min(day.stops.length, pos));
  const stop = { place: placeId, time: null, mode: null };
  day.stops.splice(at, 0, stop);
  if (at > 0) stop.mode = mode || autoMode(day.stops[at - 1].place, placeId);
  const next = day.stops[at + 1];
  if (next) { next.mode = next.mode && next.mode !== 'walk' ? next.mode : autoMode(placeId, next.place); } // 다음 구간 도보가 멀어졌으면 다시 정함
  normalizeModes(day);
  commitDay(day);
  toast(`${placeOf(placeId).name}을(를) 넣었어요`);
}
/** 방문 순서 추천: 첫 장소·숙소로 끝나는 마지막 장소·시각을 정해 둔 장소는 제자리에 두고, 나머지만 직선거리(×1.3)가 가장 짧게 다시 놓는다. 호출·요금 없음 */
function suggestOrder(day) {
  const st = day.stops, n = st.length;
  const pts = st.map((x) => coordOf(x.place));
  const endHotel = n > 1 && placeOf(st[n - 1].place).type === 'hotel';
  const free = st.map((x, k) => k).filter((k) => k > 0 && !(endHotel && k === n - 1) && !st[k].time && pts[k]);
  if (free.length < 2) return null;
  const total = (order) => { let t = 0; for (let k = 1; k < n; k++) { const a = pts[order[k - 1]], b = pts[order[k]]; if (a && b) t += distM(a, b) * 1.3; } return t; };
  const place = (perm) => { const o = st.map((x, k) => k); free.forEach((slot, i) => { o[slot] = perm[i]; }); return o; };
  const before = total(st.map((x, k) => k));
  let best = free.slice(), bestCost = total(place(best));
  if (free.length <= 8) { // 8곳 이하면 모든 순서를 따져 가장 짧은 것을 고른다
    const rec = (cur, rest) => {
      if (!rest.length) { const c = total(place(cur)); if (c < bestCost - 1e-6) { bestCost = c; best = cur.slice(); } return; }
      rest.forEach((v, i) => rec([...cur, v], [...rest.slice(0, i), ...rest.slice(i + 1)]));
    };
    rec([], free.slice());
  } else { // 많으면 가까운 곳부터 잇고 2-opt로 다듬는다
    let improved = true;
    while (improved) {
      improved = false;
      for (let i = 0; i < best.length - 1; i++) for (let j = i + 1; j < best.length; j++) {
        const cand = [...best.slice(0, i), ...best.slice(i, j + 1).reverse(), ...best.slice(j + 1)];
        const c = total(place(cand)); if (c < bestCost - 1e-6) { best = cand; bestCost = c; improved = true; }
      }
    }
  }
  return { order: place(best), before, after: bestCost };
}
function orderSugHTML(day) {
  const sg = state.orderSug; if (!sg || sg.day !== day.day) return '';
  const km = (m) => (m / 1000).toFixed(1);
  return `<div class="order-sug"><b>추천 순서</b> <span class="muted">직선거리 기준 ${km(sg.before)}km → ${km(sg.after)}km (${Math.round((1 - sg.after / sg.before) * 100)}% 짧음)</span>
    <ol>${sg.order.map((k) => `<li>${esc(placeOf(day.stops[k].place).name)}</li>`).join('')}</ol>
    <div class="row"><button type="button" class="btn" data-act="apply-order">이 순서로 바꾸기</button><button type="button" class="btn-ghost" data-act="close-order">닫기</button></div>
    <p class="hint">시각을 정한 장소와 출발·숙소 귀가는 그대로 두고, 이동시간이 아닌 직선거리로 비교한 제안이에요. 영업시간·예약 시간은 직접 확인해 주세요.</p></div>`;
}
/* ---------------- 하루 일정 공유(링크에 일정을 담는다. 서버·저장 없음) ---------------- */
const b64u = (str) => { const b = new TextEncoder().encode(str); let bin = ''; b.forEach((c) => { bin += String.fromCharCode(c); }); return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64u = (t) => { const bin = atob(t.replace(/-/g, '+').replace(/_/g, '/')); return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))); };
function sharePayload(day) {
  const c = {};
  day.stops.forEach((s) => { const p = state.trip.places[s.place]; if (p?.custom) c[s.place] = { name: p.name, query: p.query, lat: p.lat, lng: p.lng }; });
  return { v: 1, day: day.day, c, stops: day.stops.map((s) => { const o = { p: s.place }; if (s.time) o.t = s.time; if (s.mode) o.m = s.mode; if (s.stay != null) o.s = s.stay; if (s.transitModes) o.tm = s.transitModes; return o; }) };
}
function shareURL(day) { return `${location.origin}${location.pathname}?plan=${b64u(JSON.stringify(sharePayload(day)))}#d${day.day}`; }
async function shareDay(day) {
  const url = shareURL(day), title = `${day.day}일차 ${day.title || ''}`.trim();
  try { if (navigator.share) { await navigator.share({ title, text: title, url }); return; } } catch (e) { if (e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(url); toast('링크를 복사했어요. 메신저에 붙여넣어 보내세요'); } catch { prompt('이 링크를 복사해 보내세요', url); }
}
/** 받은 링크의 내용을 검사해 쓸 수 있는 것만 남긴다(외부 입력이므로 형식·범위를 확인) */
function parsePlan(t) {
  try {
    const o = JSON.parse(unb64u(t));
    if (o?.v !== 1 || !Number.isInteger(o.day) || !Array.isArray(o.stops) || !o.stops.length || o.stops.length > 30) return null;
    const custom = {};
    for (const [id, p] of Object.entries(o.c || {})) {
      if (!/^u[a-z0-9]{1,16}$/.test(id) || typeof p.name !== 'string' || typeof p.query !== 'string' || !(Math.abs(p.lat) <= 90) || !(Math.abs(p.lng) <= 180)) continue;
      custom[id] = { name: p.name.slice(0, 100), query: p.query.slice(0, 200), lat: r5(+p.lat), lng: r5(+p.lng), custom: true, area: '직접 추가한 장소' };
    }
    const stops = [];
    for (const x of o.stops) {
      if (typeof x?.p !== 'string' || !(Object.hasOwn(state.trip.places, x.p) || Object.hasOwn(custom, x.p))) continue;
      const s = { place: x.p, time: /^\d\d:\d\d$/.test(x.t) ? x.t : null, mode: typeof x.m === 'string' && Object.hasOwn(state.trip.modes, x.m) ? x.m : null };
      if (Number.isFinite(x.s) && x.s >= 0 && x.s <= 600) s.stay = x.s;
      if (Array.isArray(x.tm)) s.transitModes = x.tm.filter((v) => typeof v === 'string').slice(0, 6);
      stops.push(s);
    }
    return stops.length ? { day: o.day, stops, custom } : null;
  } catch { return null; }
}
function applyPlan(pl) {
  const idx = state.trip.days.findIndex((d) => d.day === pl.day); if (idx < 0) return;
  Object.entries(pl.custom).forEach(([id, p]) => { if (!state.trip.places[id]) { state.edits.places[id] = p; state.trip.places[id] = p; } });
  saveEdits();
  selectDay(idx);
  const day = state.trip.days[idx];
  day.stops = pl.stops; normalizeModes(day); commitDay(day);
  toast(`${day.day}일차에 받은 일정을 적용했어요`);
}
function handleSharedPlan() {
  const t = new URLSearchParams(location.search).get('plan'); if (!t) return;
  history.replaceState(null, '', location.pathname + location.hash);
  const pl = parsePlan(t);
  if (!pl || !state.trip.days.some((d) => d.day === pl.day)) { toast('공유 링크를 읽지 못했어요'); return; }
  const idx = state.trip.days.findIndex((d) => d.day === pl.day); selectDay(idx);
  const box = document.createElement('div'); box.className = 'share-banner'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', '받은 일정');
  box.innerHTML = `<b>${pl.day}일차 일정을 받았어요</b>
    <ol>${pl.stops.map((x) => `<li>${x.time ? `${esc(x.time)} ` : ''}${esc((state.trip.places[x.place] || pl.custom[x.place]).name)}</li>`).join('')}</ol>
    <p class="muted">적용하면 이 기기의 ${pl.day}일차 일정이 바뀌어요. 원래 일정으로 되돌릴 수 있어요.</p>
    <div class="row"><button type="button" class="btn" data-share="apply">내 일정에 적용</button><button type="button" class="btn-ghost" data-share="close">닫기</button></div>`;
  box.addEventListener('click', (e) => {
    const a = e.target.closest('[data-share]'); if (!a) return;
    if (a.dataset.share === 'apply') applyPlan(pl);
    box.remove();
  });
  document.body.append(box);
}

/* ---------------- 끌어서 순서 바꾸기(마우스·터치 공통, 손잡이를 잡고 끈다) ---------------- */
function moveStop(day, from, to) {
  const st = day.stops, [x] = st.splice(from, 1); st.splice(to, 0, x);
  st.forEach((s, k) => { if (k > 0 && s.mode === 'walk') s.mode = autoMode(st[k - 1].place, s.place); });
  normalizeModes(day); commitDay(day);
}
function startDrag(e, handle) {
  if (e.button != null && e.button !== 0) return;
  const li = handle.closest('.stop'); const box = $('#day'); if (!li || !box) return;
  e.preventDefault();
  const items = [...box.querySelectorAll('.stop')], from = items.indexOf(li); if (from < 0) return;
  const st0 = box.scrollTop, y0 = e.clientY;
  const mid = items.map((el) => { const r = el.getBoundingClientRect(); return r.top + st0 + r.height / 2; });
  let target = from, last = e.clientY, raf = 0;
  handle.setPointerCapture?.(e.pointerId);
  li.classList.add('dragging'); document.body.classList.add('is-dragging');
  const paint = () => {
    const dy = last - y0 + (box.scrollTop - st0);
    li.style.transform = `translateY(${dy}px)`;
    const cur = mid[from] + dy; target = 0;
    items.forEach((_, k) => { if (k !== from && mid[k] < cur) target++; });
    items.forEach((el, k) => el.classList.remove('drop-before', 'drop-after'));
    const others = items.filter((_, k) => k !== from);
    if (target === 0) others[0]?.classList.add('drop-before'); else others[target - 1]?.classList.add('drop-after');
  };
  const tick = () => { // 위·아래 가장자리에 가까우면 목록을 스크롤
    const r = box.getBoundingClientRect();
    if (last < r.top + 48) box.scrollTop -= 8; else if (last > r.bottom - 48) box.scrollTop += 8;
    paint(); raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  const move = (ev) => { last = ev.clientY; };
  const end = (ev) => {
    cancelAnimationFrame(raf);
    handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', end); handle.removeEventListener('pointercancel', end);
    document.body.classList.remove('is-dragging');
    items.forEach((el) => { el.classList.remove('dragging', 'drop-before', 'drop-after'); el.style.transform = ''; });
    if (ev.type === 'pointerup' && target !== from) moveStop(state.trip.days[state.dayIdx], from, target);
  };
  handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', end); handle.addEventListener('pointercancel', end);
}
document.addEventListener('pointerdown', (e) => { const h = e.target.closest('[data-drag]'); if (h) startDrag(e, h); });

function onEditAction(act, idx) {
  const day = state.trip.days[state.dayIdx];
  if (act === 'share-day') { shareDay(day); return; }
  if (act === 'print-day') { printDays([state.dayIdx]); return; }
  if (act.startsWith('live-')) { liveAction(act, day); return; }
  if (act === 'print-all') { printDays(state.trip.days.map((_, k) => k)); return; }
  if (act === 'order-reset') { resetDayOrder(); toast('일정을 원래 날짜로 되돌렸어요'); renderOverview(); return; }
  if (act === 'goto-order') { if (state.dayIdx >= 0) selectDay(-1); requestAnimationFrame(() => $('#dayOrder')?.scrollIntoView({ block: 'start', behavior: SMOOTH() })); return; }
  if (act === 'sos') { selectDay(-1); requestAnimationFrame(() => $('#sos')?.scrollIntoView({ block: 'start' })); return; }
  if (act === 'nearby') { state.showNearby = state.showNearby === false; LS.set(KEY.nearby, state.showNearby); const keep = $('#day').scrollTop; renderDay(); $('#day').scrollTop = keep; return; }
  if (act === 'compact') { state.compact = !state.compact; LS.set(KEY.compact, state.compact); state.openStops.clear(); state.openSegs.clear(); const keep = $('#day').scrollTop; renderDay(); $('#day').scrollTop = keep; return; }
  if (act === 'edit') { state.editing = !state.editing; const keep = $('#day').scrollTop; renderDay(); $('#day').scrollTop = keep; return; }
  if (act === 'reset-day') { if (confirm(`${day.day}일차를 원래 일정으로 되돌릴까요?`)) resetDay(day); return; }
  if (act === 'suggest-order') {
    const r = suggestOrder(day);
    if (!r) { toast('순서를 바꿀 장소가 2곳 이상 필요해요'); return; }
    if (r.after >= r.before * 0.98) { state.orderSug = null; toast('지금 순서가 이미 가장 짧아요(직선거리 기준)'); renderDay(); return; }
    state.orderSug = { day: day.day, ...r }; const keep = $('#day').scrollTop; renderDay(); $('#day').scrollTop = keep; return;
  }
  if (act === 'copy-day') {
    const src = state.trip.days.find((d) => String(d.day) === $('#copySrc')?.value); if (!src) return;
    const mid = src.stops.filter((x) => placeOf(x.place).type !== 'hotel').map((x) => ({ ...clone(x), mode: null }));
    if (!mid.length) { toast('가져올 방문 장소가 없어요'); return; }
    if (!confirm(`${day.day}일차의 방문 장소를 ${src.day}일차의 ${mid.length}곳으로 바꿀까요?`)) return;
    const st = day.stops, head = placeOf(st[0].place).type === 'hotel' ? [st[0]] : [], tail = st.length > 1 && placeOf(st[st.length - 1].place).type === 'hotel' ? [st[st.length - 1]] : [];
    day.stops = [...head, ...mid, ...tail]; state.orderSug = null;
    normalizeModes(day); commitDay(day); toast(`${src.day}일차 장소를 가져왔어요`); return;
  }
  if (act === 'close-order') { state.orderSug = null; const keep = $('#day').scrollTop; renderDay(); $('#day').scrollTop = keep; return; }
  if (act === 'apply-order') {
    const sg = state.orderSug; if (!sg || sg.day !== day.day) return;
    const old = day.stops, prev = old.map((x) => x.place);
    const next = sg.order.map((k) => old[k]);
    next.forEach((x, k) => { if (k > 0 && x.mode === 'walk' && next[k - 1].place !== prev[prev.indexOf(x.place) - 1]) x.mode = autoMode(next[k - 1].place, x.place); });
    day.stops = next; state.orderSug = null;
    normalizeModes(day); commitDay(day); toast('추천 순서로 바꿨어요. 되돌리려면 "원래 일정으로"를 누르세요'); return;
  }
  if (act === 'add') { insertStop(day, $('#addPlace').value, +$('#addPos').value, $('#addMode').value || null); return; }
  const st = day.stops;
  if (act === 'up' && idx > 0) [st[idx - 1], st[idx]] = [st[idx], st[idx - 1]];
  else if (act === 'down' && idx < st.length - 1) [st[idx + 1], st[idx]] = [st[idx], st[idx + 1]];
  else if (act === 'del' && st.length > 1) {
    const name = placeOf(st[idx].place).name;
    st.splice(idx, 1);
    if (st[idx] && idx > 0 && st[idx].mode === 'walk') st[idx].mode = autoMode(st[idx - 1].place, st[idx].place);
    toast(`${name}을(를) 뺐어요`);
  } else return;
  if (act !== 'del') st.forEach((s, k) => { if (k > 0 && (k === idx || k === idx - 1 || k === idx + 1) && s.mode === 'walk') s.mode = autoMode(st[k - 1].place, s.place); });
  normalizeModes(day);
  commitDay(day);
}
function onEditChange(el) {
  const day = state.trip.days[state.dayIdx];
  const s = day.stops[+el.dataset.idx]; if (!s) return;
  const f = el.dataset.edit;
  if (f === 'mode') { s.mode = el.value; if (s.mode !== 'transit') delete s.transitModes; }
  else if (f === 'time') { if (el.value) s.time = el.value; else s.time = null; }
  else if (f === 'stay') { if (el.value === '') delete s.stay; else s.stay = +el.value; }
  commitDay(day);
}

let lastSearchAt = 0;
/** Google 지도 공유 텍스트("식당 이름\n주소\nhttps://maps.app.goo.gl/…")에서 이름·좌표를 뽑는다 */
function parseShared(raw) {
  const urls = raw.match(/https?:\/\/\S+/g) || [];
  const lines = raw.replace(/https?:\/\/\S+/g, '\n').split(/\n+/).map((x) => x.trim()).filter(Boolean);
  let name = lines[0] || '', ll = null;
  for (const u of urls) {
    const m = u.match(/\/maps\/place\/([^/@?]+)\/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (m) { try { name = decodeURIComponent(m[1].replace(/\+/g, ' ')); } catch { name = m[1].replace(/\+/g, ' '); } ll = { lat: +m[2], lon: +m[3] }; break; }
  }
  return { name, ll };
}
async function gSearchHits(q) {
  const { Place } = await google.maps.importLibrary('places');
  gCount('places', 1, 'ts_pro');
  const { places } = await Place.searchByText({ textQuery: q, fields: ['displayName', 'formattedAddress', 'location'], maxResultCount: 5, region: 'us', locationBias: { center: { lat: 37.77, lng: -122.42 }, radius: 50000 } });
  return (places || []).map((pl) => { const [lat, lon] = llOf(pl.location); return { lat, lon, name: pl.displayName, display_name: `${pl.displayName}, ${pl.formattedAddress || ''}`.replace(/, $/, '') }; });
}
/** 장소 검색 공통: Nominatim(무료, 초당 1회 이하) → 결과가 없고 Google 모드면 Google 검색(1회 호출). 공유 텍스트도 이름을 뽑아 찾는다 */
async function findPlaces(q) {
  let pre = null;
  if (/https?:\/\//i.test(q)) { // Google 지도에서 공유(복사)한 텍스트
    const sh = parseShared(q);
    if (!sh.name) return { err: '링크만으로는 장소를 알 수 없어요. 식당 이름이 함께 복사되도록 공유해 주세요.' };
    q = sh.name;
    if (sh.ll) pre = { ...sh.ll, name: sh.name, display_name: sh.name };
  }
  if (Date.now() - lastSearchAt < 1100) return { throttled: true, q }; // Nominatim 이용 정책: 초당 1회 이하
  lastSearchAt = Date.now();
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=ko,en&viewbox=-123.2,38.2,-121.5,37.0&bounded=1&q=${encodeURIComponent(q.trim())}`;
    const res = await fetch(url); if (!res.ok) throw new Error(`Nominatim ${res.status}`);
    let list = await res.json(), viaGoogle = false;
    if (!list.length && !pre && state.engine === 'google') {
      try { list = await gSearchHits(q.trim()); viaGoogle = list.length > 0; } catch (e) { console.warn('Google 장소 검색 실패', e); }
    }
    if (pre) list = [pre, ...list];
    return { q, list, viaGoogle };
  } catch (e) { console.warn(e); return { err: '검색하지 못했어요. 검색 서버가 바쁘거나 연결이 약해요. 잠시 후 다시 해 보세요.', caution: true }; }
}
/** 검색 결과의 종류(Nominatim category/type)를 앱의 장소 종류로 바꾼다 */
function hitCat(r) {
  const c = r.category, t = r.type;
  if (['restaurant', 'cafe', 'fast_food', 'bar', 'pub', 'food_court', 'ice_cream', 'biergarten'].includes(t) || ['bakery', 'confectionery', 'deli', 'coffee'].includes(t)) return 'food';
  if (c === 'shop' || ['mall', 'marketplace', 'department_store', 'supermarket'].includes(t)) return 'shop';
  if (c === 'railway' || c === 'public_transport' || ['aerodrome', 'station', 'ferry_terminal'].includes(t)) return 'transit';
  if (c === 'tourism' && ['hotel', 'motel', 'guest_house', 'hostel'].includes(t)) return 'hotel';
  return 'sight';
}
async function searchPlaces(q) {
  const ul = $('#searchResults'); if (!ul || !q.trim()) return;
  ul.innerHTML = '<li class="muted">찾는 중…</li>';
  const r = await findPlaces(q);
  if (r.throttled) { toast('잠시 후 다시 검색해 주세요'); ul.innerHTML = ''; return; }
  if (r.err) { ul.innerHTML = `<li class="${r.caution ? 'caution-text' : 'muted'}">${esc(r.err)}</li>`; return; }
  const inp = $('#placeQ'); if (inp && r.q !== q) inp.value = r.q;
  state.searchHits = r.list;
  ul.innerHTML = r.list.length
    ? r.list.map((h, k) => `<li><div><b>${esc(h.name || h.display_name.split(',')[0])}</b><span>${esc(h.display_name)}</span></div><button type="button" class="btn-ghost sm" data-act="pick" data-idx="${k}">넣기</button></li>`).join('') + (r.viaGoogle ? '<li class="muted">무료 검색에 없어 Google 검색으로 찾았어요.</li>' : '')
    : '<li class="muted">찾지 못했어요. 영어 이름이나 주소로 다시 찾아보세요.</li>';
}
/** 검색 결과를 "직접 추가한 장소"로 저장하고 ID를 돌려준다(같은 좌표가 있으면 재사용) */
function customPlaceFromHit(r) {
  const lat = r5(+r.lat), lng = r5(+r.lon);
  let id = Object.keys(state.edits.places).find((x) => { const p = state.edits.places[x]; return p.lat === lat && p.lng === lng; });
  if (!id) {
    id = `u${Date.now().toString(36)}`;
    const cat = hitCat(r);
    const p = { name: r.name || r.display_name.split(',')[0], query: r.display_name, lat, lng, custom: true, cat, area: '직접 추가한 장소' };
    if (cat === 'food') { p.food = { meal: null, cuisine: '', dishes: [], rating: null, priceLevel: null, note: '' }; p.stay = 60; }
    state.edits.places[id] = p; state.trip.places[id] = p; saveEdits();
  }
  return id;
}
function pickSearchHit(k) {
  const r = state.searchHits?.[k]; if (!r) return;
  insertStop(state.trip.days[state.dayIdx], customPlaceFromHit(r), +$('#addPos').value, $('#addMode').value || null);
}

/* ---------------- 지도 안에서 장소 찾기: 결과를 핀으로 보여 주고 바로 일정에 넣는다 ---------------- */
state.mapHits = [];
function clearHitMarkers() { state.mapHits.forEach((_, k) => state.view?.removeMarker?.(`hit-${k}`)); }
function closeMapSearch(hide = true) {
  clearHitMarkers(); state.mapHits = [];
  const ul = $('#mapHits'); if (ul) { ul.innerHTML = ''; ul.hidden = true; }
  if (hide) { $('#mapSearchForm').hidden = true; $('#btnMapSearch').hidden = false; $('#btnMapSearch').setAttribute('aria-expanded', 'false'); }
}
async function runMapSearch(q) {
  q = q.trim(); if (!q) return;
  const ul = $('#mapHits'); ul.hidden = false; ul.innerHTML = '<li class="muted">찾는 중…</li>';
  const r = await findPlaces(q);
  if (r.throttled) { ul.innerHTML = '<li class="muted">잠시 후 다시 검색해 주세요</li>'; return; }
  if (r.err) { ul.innerHTML = `<li class="${r.caution ? 'caution-text' : 'muted'}">${esc(r.err)}</li>`; return; }
  clearHitMarkers(); state.mapHits = r.list;
  if (!r.list.length) { ul.innerHTML = '<li class="muted">찾지 못했어요. 영어 이름이나 주소로 다시 찾아보세요.</li>'; return; }
  const pts = [];
  r.list.forEach((h, k) => {
    const lat = +h.lat, lng = +h.lon; pts.push([lat, lng]);
    const name = h.name || h.display_name.split(',')[0];
    state.view?.addMarker({ id: `hit-${k}`, lat, lng, label: String(k + 1), cat: hitCat(h), title: name, small: true,
      popup: `<b>${esc(name)}</b><br><span class="pop-see">${esc(h.display_name)}</span><br><a href="#" data-hit-add="${k}">일정에 넣기</a> · <a href="${mapsSearchURL({ query: h.display_name })}" target="_blank" rel="noopener">Google 지도</a>` });
  });
  state.view?.fit(pts);
  ul.innerHTML = r.list.map((h, k) => `<li data-hit-show="${k}"><span class="hit-n" style="background:${CAT[hitCat(h)].color}">${k + 1}</span><div><b>${esc(h.name || h.display_name.split(',')[0])}</b><span>${esc(h.display_name)}</span></div><button type="button" class="btn-ghost sm" data-hit-add="${k}">넣기</button></li>`).join('') + (r.viaGoogle ? '<li class="muted">무료 검색에 없어 Google 검색으로 찾았어요.</li>' : '');
}
function addHitToDay(k) {
  const h = state.mapHits[k]; if (!h) return;
  if (state.dayIdx < 0) { toast('일차 탭을 먼저 골라 주세요'); return; }
  const day = state.trip.days[state.dayIdx], last = day.stops.length - 1;
  const pos = placeOf(day.stops[last].place).type === 'hotel' && last > 0 ? last : last + 1; // 숙소 귀가 앞
  const id = customPlaceFromHit(h);
  closeMapSearch();
  insertStop(day, id, pos, null);
}
function bindMapSearch() {
  const btn = $('#btnMapSearch'), form = $('#mapSearchForm'), q = $('#mapSearchQ');
  $('#btnFlightBack').addEventListener('click', () => { endFlightMap(); rerender(); });
  btn.addEventListener('click', () => { btn.hidden = true; form.hidden = false; btn.setAttribute('aria-expanded', 'true'); q.focus(); });
  $('#mapSearchClose').addEventListener('click', () => closeMapSearch());
  form.addEventListener('submit', (e) => { e.preventDefault(); runMapSearch(q.value); });
  $('#mapHits').addEventListener('click', (e) => {
    const add = e.target.closest('button[data-hit-add]'); if (add) { addHitToDay(+add.dataset.hitAdd); return; }
    const li = e.target.closest('li[data-hit-show]'); if (li) state.view?.focusMarker(`hit-${li.dataset.hitShow}`);
  });
  document.addEventListener('click', (e) => { const a = e.target.closest('a[data-hit-add]'); if (a) { e.preventDefault(); addHitToDay(+a.dataset.hitAdd); state.view?.map?.closePopup?.(); } });
}

/** 안드로이드 공유 시트(PWA share_target)로 들어온 Google 지도 장소를 장소 찾기에 채운다 */
function handleShare() {
  const sp = new URLSearchParams(location.search);
  const raw = [...new Set(['title', 'text', 'url'].map((k) => (sp.get(k) || '').trim()).filter(Boolean))].join('\n');
  if (!raw) return;
  history.replaceState(null, '', location.pathname + location.hash);
  if (state.dayIdx < 0) selectDay(0);
  state.editing = true; renderDay();
  const inp = $('#placeQ'); if (!inp) return;
  inp.value = raw; inp.scrollIntoView({ block: 'center' });
  toast('공유받은 장소를 찾는 중이에요');
  searchPlaces(raw);
}
/** 편집 결과를 trip.json 형식으로 내보낸다(직접 추가한 장소는 좌표를 장소에 넣어 둔다) */
function exportTripJSON() {
  // 숙소와 상관없는 날은 지금 일정(편집 포함), 숙소를 쓰는 날은 숙소 선택지마다 편집한 일정을 제자리(기본 일정 또는 lodging.options.*.days)에 넣는다
  const t = clone(state.trip);
  t.days = state.trip.days.map((d) => {
    const x = daySlots(d.day).length ? clone(state.defaultDays.find((d0) => d0.day === d.day)) : clone(d);
    delete x.edited; delete x.baseChanged; return x;
  });
  lodgingSlots().forEach(([slot]) => { delete t.places[slot]; }); // 숙소 장소는 lodging에서 채운다
  // 편집 키 "일차@슬롯=선택,…": 모두 기본 숙소면 기본 일정에, 기본이 아닌 숙소가 하나면 그 선택지의 days에 넣는다.
  // 기본이 아닌 숙소가 둘 이상인 조합(예: 3일차 팰로앨토+피셔맨스 워프)은 trip.json 형식으로 나타낼 수 없어 건너뛴다
  let skipped = 0;
  Object.entries(state.edits.days).forEach(([key, ed]) => {
    const [dayStr, sig] = key.split('@');
    const d = t.days.find((x) => String(x.day) === dayStr); if (!d) return;
    const picks = (sig ? sig.split(',') : []).map((x) => x.split('=')).filter(([slot, k]) => t.lodging[slot] && k !== t.lodging[slot].default);
    if (!picks.length) { d.stops = clone(ed.stops); return; }
    if (picks.length > 1) { skipped++; return; }
    const [slot, k] = picks[0];
    const o = t.lodging[slot].options[k]; o.days = o.days || {};
    o.days[d.day] = { title: o.days[d.day]?.title || d.title, stops: clone(ed.stops) };
  });
  if (skipped) toast(`숙소를 두 곳 다 바꾼 날의 편집 ${skipped}건은 trip.json에 넣지 못했어요`);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(t, null, 2) + '\n'], { type: 'application/json' }));
  a.download = 'trip.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------------- 긴급 연락처(trip.json emergency + 이 기기 메모) ---------------- */
const telHref = (t) => `tel:${String(t).replace(/[^\d+]/g, '')}`;
function sosHTML() {
  const E = state.trip.emergency; if (!E?.items?.length) return '';
  return `<section class="sos" id="sos"><h3>긴급 연락처</h3>
    <ul>${E.items.map((x) => `<li><div class="sos-name"><b>${esc(x.name)}</b>${x.hours ? `<span>${esc(x.hours)}</span>` : ''}</div>
      <div class="sos-tels">${(x.tels || []).map((t) => `<a class="btn-ghost sm" href="${telHref(t.tel)}">${esc(t.label ? `${t.label} ` : '')}${esc(t.tel)}</a>`).join('')}</div>
      ${x.note ? `<p>${esc(x.note)}</p>` : ''}
      ${x.addr ? `<p><a class="quiet-link" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(x.addr)}" target="_blank" rel="noopener">${esc(x.addr)}</a></p>` : ''}
      ${x.url ? `<p><a class="quiet-link" href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.urlLabel || '공식 사이트')}${icon('ext', 12)}</a></p>` : ''}</li>`).join('')}</ul>
    ${(E.tips || []).length ? `<ul class="sos-tips">${E.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
    <label class="sos-memo"><span>내 연락처 메모(여행자보험·카드 분실신고·항공사 등)</span><textarea data-sos-memo rows="3" placeholder="예: 여행자보험 긴급지원 +82-…">${esc(LS.get(KEY.sos, ''))}</textarea></label>
    <p class="hint">${esc(E.note || '')} 메모는 이 기기에만 저장돼요.</p></section>`;
}

/* ---------------- 전체 요약 ---------------- */
function renderOverview() {
  const token = ++state.token;
  state.segs = [];
  const days = state.trip.days;
  const first = dateParts(days[0].date), last = dateParts(days[days.length - 1].date);
  const checklist = state.trip.checklist || [];
  const checks = LS.get(KEY.checks, {});
  $('#day').innerHTML = `
    <div class="day-head">
      <div class="eyebrow">전체 <span>${days.length}일, ${state.settings.people}명</span></div>
      <h2>${first.m}월 ${first.d}일 ${first.wd}요일 ~ ${last.m}월 ${last.d}일 ${last.wd}요일</h2>
      <div class="head-meta head-btns"><button class="btn-ghost sm" type="button" data-act="goto-order">날짜 바꾸기</button><button class="btn-ghost sm" type="button" data-act="sos">긴급 연락처</button><button class="btn-ghost sm" type="button" data-act="print-all">전체 일정 인쇄·PDF</button></div>
    </div>
    <section class="today" aria-label="전체 이동 요약">
      <dl class="summary" id="summary"></dl>
      <ul class="summary-note" id="summaryNote"><li>경로 계산 중…</li></ul>
    </section>
    <table class="ov">
      <thead><tr><th>일차</th><th>이동</th><th>교통비</th><th>입장료</th></tr></thead>
      <tbody>${days.map((d, k) => { const p = dateParts(d.date); return `<tr data-idx="${k}" tabindex="0"><td><b>${d.day}일차</b> <span>${p.m}/${p.d} ${p.wd}</span><div class="ov-title">${esc(d.title || '')}${d.edited ? ' <em class="edited">편집함</em>' : ''}</div></td><td data-c="time">…</td><td data-c="fare">…</td><td data-c="adm">…</td></tr>`; }).join('')}</tbody>
    </table>
    ${dayOrderHTML()}
    ${sosHTML()}
    ${(state.trip.flights || []).length ? `<section class="flights"><h3>항공편</h3>${state.trip.flights.map(flightHTML).join('')}</section>` : ''}
    ${lodgingCompareHTML()}
    ${(state.trip.extras || []).length ? `<section class="extras"><h3>요금 말고 더 드는 돈</h3><ul>${state.trip.extras.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></section>` : ''}
    ${checklist.length ? `<section class="checklist"><h3>출발 전 확인할 것 <small id="checkCount" class="num"></small></h3>
      <ul>${checklist.map((t, k) => { const id = `c${k}:${t.slice(0, 24)}`; return `<li><label><input type="checkbox" data-check="${esc(id)}" ${checks[id] ? 'checked' : ''}><span>${esc(t)}</span></label></li>`; }).join('')}</ul>
      <p class="hint">체크 상태는 이 브라우저에만 저장됩니다.</p></section>` : ''}
    <div class="foot">
      <p>전체 탭을 한 번 열면 8일치 경로가 이 기기에 저장되어, 현지에서 데이터가 약해도 일차별 경로를 볼 수 있습니다(지도 타일은 본 곳만 저장).</p>
      <p>소스·문의: <a href="https://github.com/wonithink-a11y/trip-planner" target="_blank" rel="noopener">github.com/wonithink-a11y/trip-planner</a></p>
    </div>`;
  updateCheckCount();
  updateLodgingNums();
  loadOrderWeather();
  // 지도: 모든 날의 장소(번호 = 일차)와 동선
  const v = state.view;
  endFlightMap(); v?.clear(); applyZones();
  const groups = new Map();
  days.forEach((d) => d.stops.forEach((st) => {
    const c = coordOf(st.place); if (!c) return;
    const pl = placeOf(st.place);
    const g = groups.get(st.place) || { id: st.place, lat: c.lat, lng: c.lng, hotel: pl.type === 'hotel', cat: catOf(st.place), days: new Set(), title: pl.name, small: true };
    g.days.add(d.day); groups.set(st.place, g);
  }));
  const pts = [];
  groups.forEach((g) => {
    g.label = g.hotel ? 'H' : [...g.days].join('·');
    const days = `<br>${[...g.days].map((n) => `${n}일차`).join(', ')}`;
    g.popup = hotelPopupFn(g.id, days) || foodPopupFn(g.id, placeOf(g.id), g, days) || `<b>${esc(g.title)}</b>${days}`;
    v?.addMarker(g); pts.push([g.lat, g.lng]);
  });
  state.dayPoints = pts; v?.fit(pts);

  const all = days.map((d, k) => ({ d, segs: buildSegs(d).map((sg) => ({ ...sg, i: (k + 1) * 1000 + sg.i })) }));
  state.overview = all;
  const isCurrent = () => token === state.token;
  updateOverview();
  (async () => {
    for (const { d, segs } of all) {
      if (!isCurrent()) return;
      await routeDay(d, segs, (seg, r) => { if (!isCurrent()) return; applyRoute(seg, r); v?.setSeg(seg); }, isCurrent);
      if (isCurrent()) updateOverview();
    }
  })();
}
function updateOverview() {
  if (state.dayIdx >= 0 || !state.overview) return;
  let T = { sec: 0, m: 0, transport: 0, adm: 0, unknown: 0, pending: 0, estimated: false, admUnknown: [] };
  state.overview.forEach(({ d, segs }, k) => {
    const st = dayStats(d, segs);
    const row = $(`.ov tr[data-idx="${k}"]`); if (!row) return;
    const done = st.pending === 0;
    row.querySelector('[data-c="time"]').innerHTML = done ? `${fmtDur(st.sec)}<span>${fmtDist(st.m)}${st.unknown ? ` · 미확인 ${st.unknown}` : ''}</span>` : '…';
    row.querySelector('[data-c="fare"]').innerHTML = done ? `${fmtUSD(st.transport)}${st.fareMissing ? `<span>미입력 ${st.fareMissing}</span>` : ''}` : '…';
    row.querySelector('[data-c="adm"]').innerHTML = `${fmtUSD(st.adm)}${st.admUnknown.length ? '<span>+미확인</span>' : ''}`;
    T.sec += st.sec; T.m += st.m; T.transport += st.transport; T.adm += st.adm; T.unknown += st.unknown; T.pending += st.pending;
    T.estimated ||= st.estimated; T.fareMissing = (T.fareMissing || 0) + st.fareMissing; T.admUnknown.push(...st.admUnknown);
  });
  $('#summary').innerHTML = `
    <div><dt>이동</dt><dd>${fmtDur(T.sec)}</dd></div>
    <div><dt>거리</dt><dd>${fmtDist(T.m)}</dd></div>
    <div><dt>교통비</dt><dd>${fmtUSD(round2(T.transport))}</dd></div>
    <div><dt>입장료</dt><dd>${fmtUSD(round2(T.adm))}</dd></div>`;
  let lodg = 0; const lodgNames = [];
  lodgingSlots().forEach(([slot, L]) => { const c = lodgingCost(slot, lodgingChoice(slot)); if (c.total != null) { lodg += c.total; lodgNames.push(L.label); } });
  const notes = [`<li class="total">${state.settings.people}명 합계 <b class="num">${fmtUSD(round2(T.transport + T.adm + lodg))}</b><span class="muted">${lodg ? `숙박(${lodgNames.map(esc).join(', ')}) ${fmtUSD(lodg)} 포함. ` : '숙박, '}항공, 식비 제외</span></li>`];
  if (T.pending) notes.push(`<li>경로 계산 중, 남은 구간 ${T.pending}</li>`);
  if (T.unknown) notes.push(`<li class="caution-text">경로 미확인 ${T.unknown}구간은 이동 합계에서 빠졌어요</li>`);
  if (T.estimated) notes.push('<li>우버 요금은 가정 단가로 추정했어요</li>');
  if (T.fareMissing) notes.push(`<li>요금 미입력 ${T.fareMissing}구간</li>`);
  if (T.admUnknown.length) notes.push(`<li>입장료 미확인 ${[...new Set(T.admUnknown)].map(esc).join(', ')}</li>`);
  $('#summaryNote').innerHTML = notes.join('');
}
function updateCheckCount() {
  const boxes = document.querySelectorAll('[data-check]'); if (!boxes.length) return;
  const n = [...boxes].filter((b) => b.checked).length;
  $('#checkCount').textContent = `${n}/${boxes.length}`;
}

/* ---------------- 지도 엔진 전환 ---------------- */
async function startMap() {
  const el = $('#map');
  // 오프라인으로 열면 Google 스크립트를 받을 수 없으니 바로 무료 지도(미리 받은 타일·경로)로 연다
  const wantGoogle = state.settings.engine === 'auto' && state.settings.apiKey && navigator.onLine !== false;
  if (wantGoogle) {
    try {
      await loadGoogle(state.settings.apiKey);
      if (state.gAuthFailed) throw new Error('인증 실패');
      state.view = await new GoogleView().init(el);
      state.engine = 'google';
    } catch (e) {
      console.warn(e);
      toast('Google 지도를 불러오지 못해 무료 지도로 보여드려요');
    }
  }
  if (!state.view) {
    if (!window.L) { el.innerHTML = '<div class="map-empty">지도를 불러오지 못했습니다. 아래 목록은 그대로 볼 수 있습니다.</div>'; state.engine = 'none'; }
    else { state.view = new LeafletView(el); state.engine = 'osm'; }
  }
  renderBadge();
}
function onGoogleFailure(msg) {
  if (state.engine !== 'google') return;
  toast(`${msg}. 무료 지도로 바꿀게요`, 4500);
  state.view?.clear();
  const el = $('#map'); const fresh = el.cloneNode(false); el.replaceWith(fresh);
  state.view = window.L ? new LeafletView(fresh) : null; state.engine = state.view ? 'osm' : 'none';
  state.gPlaceCoords = {}; state.gLive = {}; state.gHours = {};
  renderBadge(); renderDay();
}
function renderBadge() {
  const off = navigator.onLine === false;
  const name = state.engine === 'google' ? 'Google 지도' : state.engine === 'osm' ? (state.settings.apiKey && state.settings.engine === 'auto' && !off ? '무료 지도(Google 연결 실패)' : '무료 지도') : '지도 없음';
  $('#engineBadge').textContent = off ? `${name} · 오프라인` : name;
  $('#engineBadge').classList.toggle('off', off);
}

/* ---------------- 환율(Frankfurter, 유럽중앙은행 기준, 키 없음)·빠른 전환 ---------------- */
const FX_TTL = 12 * 36e5;
async function loadFx(force = false) {
  if (!force && state.fx && Date.now() - state.fx.t < FX_TTL) return;
  try {
    const j = await (await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=KRW')).json();
    const rate = j?.rates?.KRW; if (!rate) throw new Error('KRW 없음');
    state.fx = { rate, date: j.date, t: Date.now() }; LS.set(KEY.fx, state.fx);
    if (state.settings.currency === 'KRW') rerender();
  } catch (e) { console.warn('환율 실패', e); }
}
function rerender() { const keep = $('#day').scrollTop; selectDay(state.dayIdx); $('#day').scrollTop = keep; }
function renderQuick() {
  document.querySelectorAll('[data-people]').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.people === state.settings.people)));
  document.querySelectorAll('[data-cur]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cur === (state.settings.currency || 'USD'))));
}
function setPeople(n) {
  state.settings.people = Math.max(1, Math.min(20, n)); saveSettings();
  $('#peopleOut').textContent = state.settings.people; renderQuick(); rerender();
}
function setCurrency(c) {
  if (c === 'KRW' && !fxRate()) { toast('환율을 아직 불러오지 못했어요. 설정에서 직접 입력할 수 있어요'); loadFx(); return; }
  state.settings.currency = c; saveSettings(); renderQuick(); rerender();
}
function fxInfoText() {
  const auto = state.fx ? `자동 환율 1달러 = ${Math.round(state.fx.rate).toLocaleString('ko-KR')}원(${state.fx.date}, 유럽중앙은행 기준, Frankfurter).` : '자동 환율을 아직 불러오지 못했어요.';
  return `${auto} 직접 입력하면 그 값을 써요. 카드 결제는 해외 결제 수수료로 1~2% 더 나올 수 있어요.`;
}

/* ---------------- 설정 ---------------- */
/** 앱 버전은 서비스 워커 캐시 이름(tp-app-vNN)에서 읽는다. 시작 때 값이 "실행 중", 지금 값이 "받아 둔 최신" */
const cacheVersion = async () => { try { const k = (await caches.keys()).find((x) => x.startsWith('tp-app-')); return k ? k.slice(7) : null; } catch { return null; } };
const bootVersion = cacheVersion();
async function renderVersion() {
  const el = $('#appVersion'); if (!el) return;
  const run = await bootVersion, now = await cacheVersion();
  if (!run && !now) { el.textContent = '앱 버전: 확인할 수 없어요(저장본을 아직 받지 못했어요)'; return; }
  el.textContent = run && now && run !== now ? `앱 버전: ${run} 실행 중 · 새 버전 ${now}을 받았어요. 앱을 완전히 닫았다 다시 열면 적용돼요` : `앱 버전: ${run || now}`;
}
/* ---------------- 여행 중 모드 ---------------- */
// 오늘(여행지 시각)이 일정에 있는 날이면 그날 화면 맨 위에 "지금" 카드를 띄운다: 다음 장소, 출발까지 남은 시간, 현재 위치에서 길찾기.
// 진행은 계산한 시간표와 시계로 추정하고, "도착했어요"를 누르면 그 기준으로 바꾼다(이 기기에만 저장).
// 미리 보기: 설정의 "미리 보기 시각" 또는 주소 ?now=2027-02-16T10:30 (여행지 시각)
const SIM_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
state.simNow = (() => { const q = new URLSearchParams(location.search).get('now'); const v = q || LS.get(KEY.simNow, null); return SIM_RE.test(v || '') ? v : null; })();
function tripNow() {
  if (state.simNow) { const [date, t] = state.simNow.split('T'); return { date, min: hm2min(t), sim: true }; }
  const tz = state.trip?.timezone || 'America/Los_Angeles';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute, sim: false };
}
function setSimNow(v) {
  state.simNow = v && SIM_RE.test(v) ? v : null;
  if (state.simNow) LS.set(KEY.simNow, state.simNow); else LS.del(KEY.simNow);
  if (new URLSearchParams(location.search).has('now')) history.replaceState(null, '', location.pathname + location.hash);
  renderTabs();
  const idx = state.trip.days.findIndex((d) => d.date === tripNow().date);
  if (idx >= 0) selectDay(idx); else rerender();
  toast(state.simNow ? `${state.simNow.replace('T', ' ')}(현지) 기준으로 미리 봐요` : '실제 시각으로 돌아왔어요');
}
/** { now, tl, cur(지금 있는 곳 또는 막 떠난 곳), manual } — 오늘이 아니면 null */
function liveState(day, segs) {
  const now = tripNow(); if (!day || day.date !== now.date || day.stops.length < 2) return null;
  const tl = dayTimeline(day, segs);
  const manual = LS.get(KEY.progress, {})[day.day];
  let cur = 0;
  if (manual != null) cur = Math.max(0, Math.min(manual, day.stops.length - 1));
  else tl.forEach((x, i) => { if (i > 0 && x.start != null && x.start <= now.min) cur = i; });
  return { now, tl, cur, manual: manual != null };
}
function liveDirURL(seg) {
  const tm = { DRIVE: 'driving', WALK: 'walking', TRANSIT: 'transit' }[seg.mode.routeMode] || 'driving';
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(placeOf(seg.to).query)}&travelmode=${tm}`; // 출발지를 비우면 현재 위치
}
function uberURL(seg) {
  const c = coordOf(seg.to); if (!c) return '';
  return `https://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff[latitude]=${c.lat}&dropoff[longitude]=${c.lng}&dropoff[nickname]=${encodeURIComponent(placeOf(seg.to).name)}`;
}
function liveHTML(day) {
  const ls = liveState(day, state.segs); if (!ls) return '';
  const { now, tl, cur } = ls, last = day.stops.length - 1;
  const head = `<div class="live-head"><span class="live-dot" aria-hidden="true"></span><b>여행 중</b><span class="num">지금 ${min2hm(now.min)}</span>${now.sim ? '<span class="live-sim">미리 보기 시각 <button type="button" class="link-btn" data-act="live-sim-off">끄기</button></span>' : ''}</div>`;
  const reset = ls.manual ? '<button type="button" class="btn-ghost sm" data-act="live-reset">시계 기준으로</button>' : '';
  if (cur >= last) {
    return `<section class="live done" aria-label="여행 중">${head}<p class="live-next">오늘 일정을 마쳤어요</p><p class="live-sub">${esc(placeOf(day.stops[last].place).name)}</p><div class="live-acts">${reset || '<button type="button" class="btn-ghost sm" data-act="live-back">한 곳 되돌리기</button>'}</div></section>`;
  }
  const seg = state.segs[cur], next = day.stops[cur + 1], pl = placeOf(next.place);
  let dep = tl[cur].dep;
  // 다음 장소에 정한 시각이 있으면 "늦지 않게 떠날 시각"(이동시간 + 10분 여유)까지는 기다려도 된다
  if (next.time && seg?.status === 'ok' && dep != null) dep = Math.max(dep, hm2min(next.time) - Math.ceil(seg.seconds / 60) - 10);
  const moving = !ls.manual && dep != null && now.min >= dep; // 시간표상 이동 중(도착 전)
  const left = dep != null ? Math.round(dep - now.min) : null;
  let leftTxt = '';
  if (moving) leftTxt = `<b>이동 중일 시간이에요</b> <span class="muted num">(시간표상 ${min2hm(dep)} 출발)</span>`;
  else if (left != null) leftTxt = left > 0 ? `출발까지 <b class="num">${fmtDur(left * 60)}</b> <span class="num">(${min2hm(dep)} 출발)</span>` : left > -5 ? '<b>지금 출발하세요</b>' : `<span class="caution-text">출발 예정 ${min2hm(dep)}에서 ${fmtDur(-left * 60)} 지났어요</span>`;
  const arr = seg?.status === 'ok' ? (moving ? dep : Math.max(now.min, dep ?? now.min)) + seg.seconds / 60 : null;
  const bits = [];
  if (seg?.status === 'ok') bits.push(`${esc(seg.mode.label)} ${fmtDur(seg.seconds)} · ${fmtDist(seg.meters)}${seg.lines?.length ? ` · ${esc(seg.lines.join(' → '))}` : ''}`);
  else if (seg?.status === 'pending') bits.push('경로 계산 중…');
  else if (seg) bits.push(`${esc(seg.mode.label)} · 경로 미확인`);
  if (arr != null) bits.push(`도착 예상 <span class="num">${min2hm(arr)}</span>`);
  const warns = [];
  if (next.time && arr != null && arr > hm2min(next.time) + 5) warns.push(`정한 시각 ${esc(next.time)}보다 약 ${fmtDur((arr - hm2min(next.time)) * 60)} 늦어요`);
  const hn = hoursNote(day, cur + 1, { ...tl[cur + 1], start: arr ?? tl[cur + 1].start }); if (hn?.warn) warns.push(esc(hn.html));
  const segDep = moving ? dep : Math.max(now.min, dep ?? now.min), zn = seg ? segZoneNames(seg, segDep) : [];
  if (zn.length) warns.push(`걸어서 ${zn.map(esc).join(', ')}을 지나요${isNight(segDep) ? '. 해가 진 뒤라 우버를 권해요' : ''}`);
  const r = resvOf(resvKey(day, next.place));
  return `<section class="live" aria-label="여행 중: 다음 장소">${head}
    <p class="live-label">다음 장소</p>
    <p class="live-next">${esc(pl.name)}</p>
    ${leftTxt ? `<p class="live-left">${leftTxt}</p>` : ''}
    <p class="live-sub">${bits.join(' · ')}</p>
    ${r && (r.t || r.m) ? `<p class="live-sub"><b>예약${r.t ? ` ${esc(r.t)}` : ''}</b>${r.m ? ` ${esc(r.m)}` : ''}</p>` : ''}
    ${next.note ? `<p class="live-sub">${esc(next.note)}</p>` : ''}
    ${warns.map((w) => `<p class="live-warn">⚠ ${w}</p>`).join('')}
    <div class="live-acts">
      ${seg ? `<a class="btn live-go" href="${liveDirURL(seg)}" target="_blank" rel="noopener">${icon('nav', 16)}길찾기</a>` : ''}
      ${seg?.modeKey === 'uber' && uberURL(seg) ? `<a class="btn-ghost sm" href="${uberURL(seg)}" target="_blank" rel="noopener">우버 부르기</a>` : ''}
      <button type="button" class="btn-ghost sm" data-act="live-arrive">도착했어요</button>
      <button type="button" class="btn-ghost sm" data-act="live-map">지도에서 보기</button>
      ${reset}
    </div>
    <p class="live-hint">길찾기는 현재 위치에서 Google 지도 앱으로 열어요. ${ls.manual ? '"도착했어요" 기준으로 보여요.' : '시간표와 시계로 추정한 위치예요. 도착하면 "도착했어요"를 눌러 주세요.'}</p>
  </section>`;
}
function markLive() {
  document.querySelectorAll('.stop.live-cur, .stop.live-to').forEach((el) => el.classList.remove('live-cur', 'live-to'));
  if (state.dayIdx < 0) return;
  const ls = liveState(state.trip.days[state.dayIdx], state.segs); if (!ls) return;
  $(`[data-stop="${ls.cur}"]`)?.classList.add('live-cur');
  $(`[data-stop="${ls.cur + 1}"]`)?.classList.add('live-to');
}
function updateLive() {
  const el = $('#live'); if (!el || state.dayIdx < 0) return;
  if (el.contains(document.activeElement) && document.activeElement !== document.body) return; // 버튼을 누르는 중엔 그대로
  el.innerHTML = liveHTML(state.trip.days[state.dayIdx]); markLive();
}
function liveAction(act, day) {
  const all = LS.get(KEY.progress, {}), ls = liveState(day, state.segs);
  if (act === 'live-sim-off') { setSimNow(null); return; }
  if (!ls) return;
  if (act === 'live-map') { focusSeg(ls.cur + 1); return; }
  if (act === 'live-arrive') all[day.day] = ls.cur + 1;
  else if (act === 'live-back') all[day.day] = Math.max(0, ls.cur - 1);
  else if (act === 'live-reset') delete all[day.day];
  LS.set(KEY.progress, all);
  $('#live').innerHTML = liveHTML(day); markLive();
  if (act === 'live-arrive') toast(`${placeOf(day.stops[ls.cur + 1].place).name} 도착`);
}
function bindLive() {
  setInterval(() => { if (!document.hidden) updateLive(); }, 30000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    const was = $('.tab.is-today')?.dataset.idx; renderTabs();
    const idx = state.trip.days.findIndex((d) => d.date === tripNow().date);
    if (idx >= 0 && String(idx) !== was && state.dayIdx === +was) selectDay(idx); else updateLive(); // 자정을 넘기면 다음 날로
  });
}

/* ---------------- 인쇄·PDF: 하루(또는 전체) 일정을 종이 한 장 형식으로 ---------------- */
// 브라우저 인쇄 창을 쓴다(대상에서 "PDF로 저장"을 고르면 PDF). 예약 메모는 이 기기 것을 그대로 넣는다.
const plain = (html) => { const d = document.createElement('div'); d.innerHTML = html; return d.textContent.trim(); };
/** 인쇄할 날의 구간 경로: 화면에 이미 계산한 결과를 우선 쓰고, 없으면 새로 계산한다(무료 경로는 저장본) */
async function printSegs(k) {
  const day = state.trip.days[k];
  if (state.dayIdx === k && state.segs.length && state.segs.every((x) => x.status !== 'pending')) return state.segs;
  const ov = state.dayIdx < 0 && state.overview?.[k];
  if (ov && ov.d === day && ov.segs.every((x) => x.status !== 'pending')) return ov.segs;
  const segs = buildSegs(day);
  await routeDay(day, segs, (seg, r) => applyRoute(seg, r));
  return segs;
}
function printFlightHTML(f) {
  const A = AIRPORT[f.from] || { name: f.from, tz: state.trip.timezone }, B = AIRPORT[f.to] || { name: f.to, tz: state.trip.timezone };
  const dur = (new Date(f.arrive) - new Date(f.depart)) / 1000;
  const i = state.trip.flights.indexOf(f), dom = (f.from === 'ICN' || f.to === 'ICN') && +domOf(i).min > 0 ? plain(domNote(f, i)) : '';
  return `<div class="p-flight"><b>${esc(f.dir)}</b> ${esc(f.airline || '')} ${esc(f.flightNo || '편명 미확인')} · ${esc(A.name)} ${esc(f.from)} ${fmtAt(f.depart, A.tz)}${f.departEstimated ? '(추정)' : ''} → ${esc(B.name)} ${esc(f.to)} ${fmtAt(f.arrive, B.tz)}${f.arriveEstimated ? '(추정)' : ''} · 비행 ${fmtDur(dur)}${dom ? `<br>${esc(dom)}` : ''}</div>`;
}
function printDayHTML(k, segs) {
  const day = state.trip.days[k], p = dateParts(day.date), tl = dayTimeline(day, segs), st = dayStats(day, segs);
  const last = placeOf(day.stops[day.stops.length - 1].place);
  const flights = flightsOfDay(day);
  const rows = [];
  day.stops.forEach((s, idx) => {
    const x = tl[idx], pl = placeOf(s.place);
    if (idx > 0) {
      const g = segs[idx - 1], f = segFare(g);
      const what = g.status === 'ok' ? `${fmtDur(g.seconds)} · ${fmtDist(g.meters)}` : '경로 미확인';
      const fare = fareKind(g.modeKey) && f.total != null ? ` · ${fmtUSD(f.total)}${f.src === 'estimate' ? '(추정)' : ''}` : '';
      const zn = segZoneNames(g, tl[idx - 1]?.dep), zone = zn.length ? ` · ⚠ 걸어서 ${zn.join(', ')} 지남${isNight(tl[idx - 1]?.dep) ? '(해 진 뒤)' : ''}` : '';
      rows.push(`<tr class="p-seg"><td></td><td colspan="2">↓ ${esc(g.mode.label)} ${what}${esc(fare)}${g.lines?.length ? ` · ${esc(g.lines.join(' → '))}` : ''}${esc(zone)}${g.stale ? ' · 오프라인 저장본' : ''}</td></tr>`);
    }
    const time = s.time || (x.start != null ? `약 ${min2hm(x.start)}` : '');
    const leave = s.leave || (idx < day.stops.length - 1 && x.dep != null && x.stay >= 30 ? min2hm(x.dep) : '');
    const notes = [];
    const r = resvOf(resvKey(day, s.place));
    if (r && (r.t || r.m)) notes.push(`<b>예약${r.t ? ` ${esc(r.t)}` : ''}</b>${r.m ? ` ${esc(r.m)}` : ''}`);
    if (s.note) notes.push(`<span class="${isCaution(s.note) ? 'p-warn' : ''}">${esc(s.note)}</span>`);
    if (x.late) notes.push(`<span class="p-warn">도착 예상 ${min2hm(x.arr)}, ${fmtDur(x.late * 60)} 늦음</span>`);
    const hn = hoursNote(day, idx, x); if (hn) notes.push(`<span class="${hn.warn ? 'p-warn' : ''}">${esc(hn.html)}</span>`);
    if ('feeUSD' in pl) notes.push(pl.feeUSD == null ? '입장료 미확인' : pl.feeUSD === 0 ? '무료' : `입장료 1인 ${fmtUSD(pl.feeUSD)}`);
    rows.push(`<tr class="p-stop"><td class="p-time">${esc(time)}${leave ? `<small>~${esc(leave)}</small>` : ''}</td><td class="p-name">${esc(pl.name)}${pl.type === 'hotel' ? ' <small>(숙소)</small>' : ''}</td><td class="p-note">${notes.join('<br>')}</td></tr>`);
  });
  const end = tl[tl.length - 1];
  return `<section class="p-day">
    <header><h1>${day.day}일차 · ${p.m}월 ${p.d}일 ${p.wd}요일</h1><h2>${esc(day.title || '')}</h2>
      <p>${last.type === 'hotel' ? `숙소 ${esc(last.name)}` : '숙박 없음'}${tzNote(day) ? ` · ${esc(plain(tzNote(day)))}` : ''}</p></header>
    ${flights.filter((f) => !f.from.startsWith('SFO')).map(printFlightHTML).join('')}
    <table class="p-table"><thead><tr><th>시각</th><th>장소·이동</th><th>예약·메모·주의</th></tr></thead><tbody>${rows.join('')}</tbody></table>
    ${flights.filter((f) => f.from.startsWith('SFO')).map(printFlightHTML).join('')}
    <p class="p-sum">이동 ${fmtDur(st.sec)} · ${fmtDist(st.m)} · 교통비 ${fmtUSD(st.transport)}${st.estimated ? '(우버 추정 포함)' : ''} · 입장료 ${fmtUSD(st.adm)} · <b>${state.settings.people}명 합계 ${fmtUSD(round2(st.transport + st.adm))}</b>${end?.start != null && day.stops.length > 1 ? ` · 일정 끝 약 ${min2hm(end.start)}` : ''}${st.unknown ? ` · 경로 미확인 ${st.unknown}구간 제외` : ''}${st.admUnknown.length ? ` · 입장료 미확인 ${esc(st.admUnknown.join(', '))}` : ''}</p>
  </section>`;
}
async function printDays(idxs) {
  if (state.printing) return;
  state.printing = true; toast('인쇄할 일정을 준비하고 있어요…');
  try {
    const parts = [];
    for (const k of idxs) parts.push(printDayHTML(k, await printSegs(k)));
    const src = state.engine === 'google' ? 'Google 경로' : 'OpenStreetMap(FOSSGIS OSRM)·Transitous';
    const now = new Date().toLocaleString('ko-KR', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    let area = $('#printArea');
    if (!area) { area = document.createElement('div'); area.id = 'printArea'; document.body.append(area); }
    area.innerHTML = `${parts.join('')}<footer class="p-foot">${esc(state.trip.title || '여행 동선')} · ${now} 출력 · ${state.settings.people}명 기준. 시각은 제안값, 우버 요금은 가정 단가 추정이에요. 요금·운영시간은 출발 전에 다시 확인하세요. 경로 ${esc(src)} · 지도 데이터 © OpenStreetMap contributors</footer>`;
    document.body.classList.add('printing');
    window.addEventListener('afterprint', () => { document.body.classList.remove('printing'); area.innerHTML = ''; }, { once: true });
    window.print();
  } catch (e) { console.warn('인쇄 실패', e); toast('인쇄를 준비하지 못했어요'); }
  finally { state.printing = false; }
}

/* ---------------- 오프라인 준비 ---------------- */
// 출발 전에 한 번 눌러 두면 일정 데이터·무료 경로(OSRM·Transitous)·날씨·환율·지도 타일을 이 기기에 받아 둔다.
// Google 경로는 약관상 저장하지 않으므로, 오프라인에서는 무료 지도와 무료 경로 저장본으로 보여준다.
// 지도 타일은 OSM 타일 정책에 맞춰 줌 16 이하, 일정 장소 주변만, 최대 OFFLINE_TILE_MAX장(서비스 워커가 동시 2개씩 받음).
const OFFLINE_TILE_MAX = 500;
const OFFLINE_DATA = ['trip.json', 'data/places-geo.json', 'data/routes-osm.json', 'data/nearby.json', 'data/caution-zones.json', 'data/sf-incidents-grid.json'];
const OFFLINE_RADIUS = { 13: 1500, 14: 1000, 15: 700, 16: 450 }; // 장소 주변 반경(m)
function offlineTileUrls() {
  const ids = [...new Set(state.trip.days.flatMap((d) => d.stops.map((s) => s.place)))];
  const pts = ids.map(coordOf).filter(Boolean);
  if (!pts.length) return [];
  const tx = (lng, z) => Math.floor(((lng + 180) / 360) * 2 ** z);
  const ty = (lat, z) => { const r = (lat * Math.PI) / 180; return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z); };
  const out = new Set();
  const box = (z, s, w, n, e) => { for (let x = tx(w, z); x <= tx(e, z); x++) for (let y = ty(n, z); y <= ty(s, z); y++) out.add(`${z}/${x}/${y}`); };
  const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng);
  for (let z = 9; z <= 12; z++) box(z, Math.min(...lats), Math.min(...lngs), Math.max(...lats), Math.max(...lngs)); // 전체 개요
  for (const z of [13, 14, 15, 16]) for (const p of pts) { // 장소 주변
    const dLat = OFFLINE_RADIUS[z] / 111320, dLng = OFFLINE_RADIUS[z] / (111320 * Math.cos((p.lat * Math.PI) / 180));
    box(z, p.lat - dLat, p.lng - dLng, p.lat + dLat, p.lng + dLng);
  }
  return [...out].slice(0, OFFLINE_TILE_MAX).map((t) => `https://tile.openstreetmap.org/${t}.png`);
}
/** 서비스 워커에 타일 받기를 맡긴다(페이지 fetch로 받으면 일반 타일 캐시에도 중복 저장되므로) */
function swPrefetchTiles(urls, onProgress) {
  return new Promise((resolve, reject) => {
    const sw = navigator.serviceWorker?.controller; if (!sw) { reject(new Error('no-sw')); return; }
    const ch = new MessageChannel();
    ch.port1.onmessage = (e) => { if (e.data?.done) resolve(e.data); else onProgress?.(e.data); };
    sw.postMessage({ type: 'prefetch-tiles', urls }, [ch.port2]);
  });
}
async function prepareOffline() {
  if (navigator.onLine === false) { toast('인터넷에 연결된 상태에서 눌러 주세요'); return; }
  const urls = (() => { state.freeCoords = true; try { return offlineTileUrls(); } finally { state.freeCoords = false; } })();
  const hasSW = !!navigator.serviceWorker?.controller;
  if (!confirm(`일정 경로와 지도 타일 약 ${urls.length}장(약 ${Math.max(1, Math.round(urls.length * 0.02))}MB)을 이 기기에 받아요. Wi-Fi에서 진행하세요.${hasSW ? '' : '\n(지금은 지도 타일을 받을 수 없어요. 앱을 한 번 닫았다 다시 연 뒤 누르면 함께 받아요)'}`)) return;
  const btn = $('#btnOffline'), out = $('#offlineProgress');
  const say = (t) => { out.textContent = t; };
  const res = { t: Date.now(), routes: 0, routeFail: 0, wx: 0, tiles: 0, tileFail: 0, tileTotal: urls.length };
  btn.disabled = true; state.freeCoords = true;
  try {
    say('일정 데이터 받는 중…');
    await Promise.all(OFFLINE_DATA.map((f) => fetch(f, { cache: 'no-cache' }).catch(() => null))); // 서비스 워커가 저장

    const days = state.trip.days, total = days.reduce((n, d) => n + Math.max(0, d.stops.length - 1), 0);
    for (const day of days) {
      const segs = buildSegs(day);
      await routeDayOSM(day, segs, (seg, r) => {
        applyRoute(seg, r);
        if (seg.status === 'ok') res.routes++; else res.routeFail++;
        say(`경로 받는 중 ${res.routes + res.routeFail}/${total}`);
      });
    }

    say('날씨·환율 받는 중…');
    for (const day of days) { const a = wxDaysAhead(day); if (a >= 0 && a <= 15 && (await fetchWeather(day, true))) res.wx++; }
    await loadFx(true);

    if (hasSW && urls.length) {
      const r = await swPrefetchTiles(urls, (p) => say(`지도 타일 받는 중 ${p.ok + p.fail}/${p.total}`));
      res.tiles = r.ok; res.tileFail = r.fail;
    }
  } catch (e) { console.warn('오프라인 준비 실패', e); toast('일부를 받지 못했어요. 다시 눌러 주세요'); }
  finally { state.freeCoords = false; btn.disabled = false; }
  LS.set(KEY.offline, res); say(''); renderOfflineInfo();
  toast(res.routeFail || res.tileFail ? '오프라인 준비를 마쳤어요(못 받은 항목은 설정에서 확인)' : '오프라인 준비를 마쳤어요');
}
function renderOfflineInfo() {
  const el = $('#offlineInfo'); if (!el) return;
  const o = LS.get(KEY.offline, null);
  if (!o) { el.textContent = '아직 준비하지 않았어요.'; return; }
  const when = new Date(o.t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const ago = Math.floor((Date.now() - o.t) / 864e5);
  el.textContent = `마지막 준비 ${when}${ago >= 1 ? `(${ago}일 전)` : ''} · 경로 ${o.routes}구간${o.routeFail ? `(못 받음 ${o.routeFail})` : ''} · 지도 타일 ${o.tiles}장${o.tileFail ? `(못 받음 ${o.tileFail})` : ''}${o.wx ? ` · 날씨 ${o.wx}일` : ''}`;
}
function bindNetwork() {
  window.addEventListener('offline', () => { renderBadge(); toast('인터넷 연결이 끊겼어요. 미리 받아 둔 일정·경로·지도로 보여드려요', 4500); });
  window.addEventListener('online', () => { renderBadge(); toast('인터넷에 다시 연결됐어요'); });
}

function openSettings() {
  const f = $('#settingsForm'); const s = state.settings;
  $('#peopleOut').textContent = s.people;
  f.engine.value = s.engine;
  $('#apiKey').value = s.apiKey || '';
  f.currency.value = s.currency || 'USD';
  f.fx_manual.value = s.fxManual || ''; f.fx_manual.placeholder = state.fx ? String(Math.round(state.fx.rate)) : '';
  $('#fxInfo').textContent = fxInfoText();
  $('#btnSettings')?.classList.remove('alert'); renderUsage();
  { const c = gUsage().console || {}; f.cons_places.value = c.places ?? ''; f.cons_routes.value = c.routes ?? ''; }
  f.ub_base.value = s.uber.base; f.ub_mile.value = s.uber.mile; f.ub_min.value = s.uber.min; f.ub_floor.value = s.uber.floor;
  renderVersion(); renderOfflineInfo(); f.sim_now.value = state.simNow || '';
  $('#settings').showModal();
}
function bindSettings() {
  const f = $('#settingsForm');
  $('#btnSettings').addEventListener('click', openSettings);
  $('#btnOffline').addEventListener('click', prepareOffline);
  f.sim_now.addEventListener('change', () => setSimNow(f.sim_now.value || null));
  $('#btnSimOff').addEventListener('click', () => { f.sim_now.value = ''; setSimNow(null); });
  f.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => {
    state.settings.people = Math.max(1, Math.min(20, state.settings.people + +b.dataset.step));
    $('#peopleOut').textContent = state.settings.people; saveSettings(); renderQuick(); rerender();
  }));
  f.querySelectorAll('input[name="engine"]').forEach((r) => r.addEventListener('change', () => {
    state.settings.engine = f.engine.value; saveSettings(); toast('지도 설정을 적용하려고 다시 불러와요'); setTimeout(() => location.reload(), 700);
  }));
  f.querySelectorAll('input[name="currency"]').forEach((r) => r.addEventListener('change', () => { setCurrency(f.currency.value); f.currency.value = state.settings.currency; }));
  f.fx_manual.addEventListener('change', () => {
    const v = parseFloat(f.fx_manual.value);
    state.settings.fxManual = Number.isFinite(v) && v > 0 ? v : null; saveSettings(); rerender();
    toast(state.settings.fxManual ? `환율 1달러 = ${state.settings.fxManual}원으로 계산해요` : '자동 환율로 계산해요');
  });
  ['ub_base', 'ub_mile', 'ub_min', 'ub_floor'].forEach((n) => f[n].addEventListener('change', () => {
    const v = parseFloat(f[n].value); if (!Number.isFinite(v) || v < 0) return;
    state.settings.uber[{ ub_base: 'base', ub_mile: 'mile', ub_min: 'min', ub_floor: 'floor' }[n]] = v; saveSettings(); refreshDayNumbers();
  }));
  $('#btnShowKey').addEventListener('click', () => { const i = $('#apiKey'); i.type = i.type === 'password' ? 'text' : 'password'; $('#btnShowKey').textContent = i.type === 'password' ? '보기' : '숨기기'; });
  $('#btnSaveKey').addEventListener('click', () => {
    const v = $('#apiKey').value.trim();
    if (v && !/^[A-Za-z0-9_-]{20,}$/.test(v)) { toast('API 키 형식이 맞지 않아요'); return; }
    state.settings.apiKey = v; if (v) state.settings.engine = 'auto'; saveSettings(); location.reload();
  });
  $('#btnDelKey').addEventListener('click', () => { state.settings.apiKey = ''; saveSettings(); LS.del(KEY.gplaces); location.reload(); });
  ['cons_places', 'cons_routes'].forEach((n) => f[n].addEventListener('change', () => {
    const u = gUsage(); const v = (k) => { const x = parseInt(f[k].value, 10); return Number.isFinite(x) && x >= 0 ? x : null; };
    u.console = { places: v('cons_places'), routes: v('cons_routes') }; LS.set(KEY.gUsage, u); renderUsage();
  }));
  $('#btnResetUsage').addEventListener('click', () => { if (!confirm('이 기기의 호출 횟수를 0으로 되돌릴까요? Cloud 콘솔 값은 그대로예요.')) return; LS.set(KEY.gUsage, { month: monthKey(), places: 0, routes: 0, maps: 0, sku: {}, console: null }); f.cons_places.value = ''; f.cons_routes.value = ''; renderUsage(); });
  $('#btnClearFares').addEventListener('click', () => { if (!confirm('입력한 요금을 모두 지울까요?')) return; state.fares = {}; LS.del(KEY.fares); refreshDayNumbers(); toast('입력한 요금을 지웠어요'); });
  $('#btnExport').addEventListener('click', () => {
    const { apiKey, ...settings } = state.settings; // API 키는 파일에 넣지 않는다
    const data = { app: 'trip-planner', v: 2, exportedAt: new Date().toISOString(), settings, fares: state.fares, checks: LS.get(KEY.checks, {}), edits: state.edits, resv: LS.get(KEY.resv, {}), lodging: state.lodgingSel, quotes: state.quotes, customLodging: state.customLodging };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = `trip-planner-data-${todayYMD(state.trip.timezone)}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('#importFile').addEventListener('change', async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (d.app !== 'trip-planner') throw new Error('형식');
      if (d.settings) { const { apiKey, ...rest } = d.settings; state.settings = { ...state.settings, ...rest, uber: { ...state.settings.uber, ...(rest.uber || {}) } }; saveSettings(); }
      if (d.fares) { state.fares = { ...state.fares, ...d.fares }; LS.set(KEY.fares, state.fares); }
      if (d.checks) LS.set(KEY.checks, { ...LS.get(KEY.checks, {}), ...d.checks });
      if (d.lodging) LS.set(KEY.lodging, { ...state.lodgingSel, ...d.lodging });
      if (d.customLodging) LS.set(KEY.customLodging, { ...state.customLodging, ...d.customLodging });
      if (d.quotes) LS.set(KEY.quotes, { ...state.quotes, ...d.quotes });
      if (d.resv && typeof d.resv === 'object') {
        const ok = {}; Object.entries(d.resv).forEach(([k, r]) => { if (/^\d+\|[\w-]+$/.test(k) && r && typeof r.t === 'string' && typeof r.m === 'string') ok[k] = { t: r.t.slice(0, 5), m: r.m.slice(0, 200) }; });
        LS.set(KEY.resv, { ...LS.get(KEY.resv, {}), ...ok });
      }
      if (d.edits) LS.set(KEY.edits, { days: { ...state.edits.days, ...(d.edits.days || {}) }, places: { ...state.edits.places, ...(d.edits.places || {}) } });
      toast('가져왔어요. 다시 불러올게요'); setTimeout(() => location.reload(), 800);
    } catch { toast('이 앱에서 내보낸 파일이 아니에요'); }
    e.target.value = '';
  });
  $('#btnExportTrip').addEventListener('click', exportTripJSON);
  $('#btnResetEdits').addEventListener('click', () => {
    if (!Object.keys(state.edits.days).length) { toast('편집한 일정이 없어요'); return; }
    if (!confirm('편집한 일정을 모두 원래대로 되돌릴까요?')) return;
    resetAllEdits(); $('#settings').close(); selectDay(state.dayIdx); toast('원래 일정으로 되돌렸어요');
  });
  $('#btnClearCache').addEventListener('click', () => { state.osmLive = {}; LS.del(KEY.osm); state.trLive = {}; LS.del(KEY.transit); LS.del(KEY.gplaces); state.gRouteMem.clear(); toast('캐시를 지웠어요'); });
}
function refreshDayNumbers() {
  // 인원·단가·요금 변경: 경로는 다시 계산하지 않고 표시만 갱신
  if (state.dayIdx < 0) { updateOverview(); return; }
  const day = state.trip.days[state.dayIdx];
  state.segs.forEach((s) => { const li = $(`[data-seg="${s.i}"]`); if (li && document.activeElement?.dataset?.fare !== s.key) li.outerHTML = segHTML(s); });
  document.querySelectorAll('.stop').forEach((li, idx) => { const meta = li.querySelector('.meta'); const pl = placeOf(day.stops[idx].place); meta.innerHTML = stopMetaHTML(pl, day.stops[idx].place, day); });
  updateSummary();
}

/* ---------------- 이벤트 ---------------- */
function bindUI() {
  $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('.tab'); if (b) selectDay(+b.dataset.idx); });
  $('#tabs').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); selectDay(state.dayIdx + (e.key === 'ArrowRight' ? 1 : -1)); $(state.dayIdx < 0 ? '#tabAll' : `#tab${state.dayIdx}`).focus(); }
  });
  $('#day').addEventListener('click', (e) => {
    const row = e.target.closest('.ov tr[data-idx]'); if (row) { selectDay(+row.dataset.idx); return; }
    const pm = e.target.closest('[data-pick-map]'); if (pm) { startMapPick(pm.dataset.pickMap); return; }
    const hp = e.target.closest('[data-hotel-pick]');
    if (hp) {
      const [slot, k] = hp.dataset.hotelPick.split(':'); const r = state.hotelHits?.[+k]; if (!r) return;
      openHotelDialog(slot, { name: r.name || r.display_name.split(',')[0], query: r.display_name, lat: +r.lat, lng: +r.lon }); return;
    }
    const ld = e.target.closest('[data-lodging-del]');
    if (ld) { const [slot, k] = ld.dataset.lodgingDel.split(':'); if (confirm('직접 고른 숙소를 지울까요?')) deleteCustomLodging(slot, k); return; }
    const ls = e.target.closest('[data-lodging-set]');
    if (ls) { const [slot, k] = ls.dataset.lodgingSet.split(':'); setLodging(slot, k); return; }
    const ss = e.target.closest('[data-swap-sel]');
    if (ss) {
      const n = +ss.dataset.swapSel, keep = $('#day').scrollTop;
      if (state.swapSel == null || state.swapSel === n) { state.swapSel = state.swapSel === n ? null : n; $('#dayOrder').outerHTML = dayOrderHTML(); loadOrderWeather(); return; }
      const a = state.swapSel; state.swapSel = null; swapDays(a, n); toast(`${a}일차와 ${n}일차 일정을 맞바꿨어요`);
      renderOverview(); $('#day').scrollTop = keep; return;
    }
    const act = e.target.closest('[data-act]');
    if (act && !act.disabled) {
      if (act.dataset.act === 'pick') pickSearchHit(+act.dataset.idx); else onEditAction(act.dataset.act, +act.dataset.idx);
      return;
    }
    const rb = e.target.closest('[data-resv-btn]'); if (rb) { toggleResv(rb.dataset.resvBtn); return; }
    const gb = e.target.closest('[data-guide]'); if (gb) { toggleGuide(gb.dataset.guide); return; }
    if (e.target.closest('a, input, label, select, button, .add-stop, .edit-banner')) return;
    const sgs = e.target.closest('[data-seg-strip]'); if (sgs) { focusSeg(+sgs.dataset.segStrip); return; }
    if (e.target.closest('.guide')) return;
    const st = e.target.closest('.stop, .st');
    if (st) {
      state.view?.focusMarker(st.dataset.place);
      if (st.classList.contains('stop') && compactOn()) { if (!e.target.closest('.stop-more')) toggleStopOpen(st); return; }
      if (st.classList.contains('stop') && guideOf(st.dataset.place) && !state.editing) toggleGuide(st.dataset.place, true);
      return;
    }
    const sc = e.target.closest('[data-seg-card]');
    if (sc) { focusSeg(+sc.dataset.segCard); if (compactOn() && !e.target.closest('.seg-more')) { const li = sc.closest('.seg'), i = +sc.dataset.segCard; li.classList.toggle('open') ? state.openSegs.add(i) : state.openSegs.delete(i); } }
  });
  $('#day').addEventListener('keydown', (e) => { const row = e.target.closest('.ov tr[data-idx]'); if (row && e.key === 'Enter') selectDay(+row.dataset.idx); });
  $('#day').addEventListener('submit', (e) => {
    if (e.target.id === 'placeSearch') { e.preventDefault(); searchPlaces($('#placeQ').value); return; }
    const hs = e.target.closest('[data-hotel-search]'); if (hs) { e.preventDefault(); searchHotels(hs.dataset.hotelSearch, hs.querySelector('input').value); }
  });
  $('#day').addEventListener('change', (e) => {
    const dm = e.target.closest('[data-dom-f]'); if (dm) { saveDom(dm); return; }
    const rv = e.target.closest('[data-resv]'); if (rv) { saveResv(rv); return; }
    const edit = e.target.closest('[data-edit]'); if (edit) { onEditChange(edit); return; }
    const lp = e.target.closest('[data-lodging]'); if (lp) { setLodging(lp.dataset.lodging, lp.value); return; }
    const sw = e.target.closest('[data-swap]');
    if (sw) { if (!sw.value) return; const a = +sw.dataset.swap, b = +sw.value; swapDays(a, b); toast(`${a}일차와 ${b}일차 일정을 맞바꿨어요`); selectDay(state.trip.days.findIndex((d) => d.day === b)); return; }
    const sm = e.target.closest('[data-sos-memo]'); if (sm) { LS.set(KEY.sos, sm.value); toast('이 기기에 저장했어요'); return; }
    const cp = e.target.closest('[data-cprice]');
    if (cp) {
      const [slot, k, field] = cp.dataset.cprice.split(':');
      const raw = cp.value.trim().replace(/[$,\s]/g, ''); const v = raw === '' ? null : parseFloat(raw);
      if (v != null && (!Number.isFinite(v) || v < 0)) { toast('숫자로 입력해 주세요'); return; }
      updateCustomLodging(slot, k, field, v); return;
    }
    const qi = e.target.closest('[data-quote]');
    if (qi) {
      const raw = qi.value.trim().replace(/[$,\s]/g, '');
      if (raw === '') delete state.quotes[qi.dataset.quote];
      else { const v = parseFloat(raw); if (!Number.isFinite(v) || v < 0) { toast('숫자로 입력해 주세요'); return; } state.quotes[qi.dataset.quote] = v; }
      LS.set(KEY.quotes, state.quotes); renderOverview(); return;
    }
    const cb = e.target.closest('[data-check]');
    if (cb) { const c = LS.get(KEY.checks, {}); if (cb.checked) c[cb.dataset.check] = 1; else delete c[cb.dataset.check]; LS.set(KEY.checks, c); updateCheckCount(); return; }
    const inp = e.target.closest('[data-fare]'); if (!inp) return;
    const raw = inp.value.trim().replace(/[$,\s]/g, '');
    if (raw === '') delete state.fares[inp.dataset.fare];
    else { const v = parseFloat(raw); if (!Number.isFinite(v) || v < 0) { toast('숫자로 입력해 주세요'); return; } state.fares[inp.dataset.fare] = v; }
    LS.set(KEY.fares, state.fares);
    inp.blur(); refreshDayNumbers();
  });
  document.querySelector('.quick')?.addEventListener('click', (e) => {
    const pb = e.target.closest('[data-people]'); if (pb) { setPeople(+pb.dataset.people); return; }
    const cb = e.target.closest('[data-cur]'); if (cb) setCurrency(cb.dataset.cur);
  });
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog')?.close()));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && pickSlot) cancelMapPick(); });
  $('#btnLocate').addEventListener('click', () => {
    if (!navigator.geolocation) { toast('이 브라우저는 위치를 지원하지 않아요'); return; }
    toast('현재 위치를 찾는 중', 2000);
    navigator.geolocation.getCurrentPosition(
      (pos) => state.view?.showMe(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy || 30),
      (err) => toast(err.code === 1 ? '위치 권한이 거부됐어요' : '현재 위치를 찾지 못했어요'),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
    );
  });
  $('#btnMapSize').addEventListener('click', () => {
    const big = $('#app').classList.toggle('map-big'); LS.set(KEY.mapBig, big);
    setTimeout(() => { state.view?.resize(); if (state.dayPoints) state.view?.fit(state.dayPoints); }, 220);
  });
  window.addEventListener('resize', () => state.view?.resize());
  window.addEventListener('hashchange', () => { const d = dayFromHash(); if (d != null && d !== state.dayIdx) selectDay(d); });
}
function dayFromHash() {
  if (location.hash === '#all') return -1;
  const m = location.hash.match(/^#d(\d+)$/); if (!m) return null;
  const idx = state.trip.days.findIndex((d) => d.day === +m[1]); return idx >= 0 ? idx : null;
}

/* ---------------- 시작 ---------------- */
async function main() {
  try {
    const [trip, geo, pre, nb, zn, inc] = await Promise.all([
      fetch('trip.json', { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error('trip.json'); return r.json(); }),
      fetch('data/places-geo.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      fetch('data/routes-osm.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      fetch('data/nearby.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      fetch('data/caution-zones.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
      fetch('data/sf-incidents-grid.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    state.zones = zn.zones || []; state.zoneNote = zn.note || ''; initIncidents(inc);
    state.trip = trip; state.geo = geo; state.osmPre = pre; state.nearby = nb.items || [];
    loadEdits();
  } catch (e) {
    $('#day').innerHTML = '<p>trip.json을 읽지 못했습니다. 파일을 직접 열지 말고 웹 서버(GitHub Pages 등)로 열어 주세요.</p>';
    return;
  }
  document.title = state.trip.title || '여행 동선';
  $('#tripTitle').textContent = state.trip.title || '여행 동선';
  if (LS.get(KEY.mapBig, false)) $('#app').classList.add('map-big');
  const todayIdx = state.trip.days.findIndex((d) => d.date === tripNow().date); // 여행 중이면 오늘 탭부터(미리 보기 시각 포함)
  state.dayIdx = dayFromHash() ?? (todayIdx >= 0 ? todayIdx : Math.max(-1, Math.min(LS.get(KEY.day, 0), state.trip.days.length - 1)));
  renderTabs(); renderLegend(); applyCatFilter(); bindUI(); bindMapSearch(); bindSettings(); bindHotelDialog(); bindNetwork(); bindLive(); renderQuick(); loadFx();
  await startMap();
  selectDay(state.dayIdx);
  handleShare();
  handleSharedPlan();
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-near-add]');
  if (b) { e.preventDefault(); addNearToDay(b.dataset.nearAdd, b.dataset.nearPos != null ? +b.dataset.nearPos : undefined); state.view?.map?.closePopup?.(); }
});
document.addEventListener('click', (e) => { if (e.target.closest('[data-load-ratings]')) loadRatings(); else if (e.target.closest('[data-load-hours]')) loadHours(); });
document.addEventListener('change', (e) => {
  const sel = e.target.closest('[data-near-min]'); if (!sel) return;
  state.minRating = +sel.value; LS.set(KEY.minRating, state.minRating);
  const keep = $('#day').scrollTop; renderDay(); $('#day').scrollTop = keep;
});
main();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW 등록 실패', e)));
}
