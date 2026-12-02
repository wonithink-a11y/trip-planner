// 무료 지도 모드용 경로를 미리 계산해 data/routes-osm.json에 저장한다.
// 사용: node tools/build-osm-routes.mjs   (Node 18 이상, 인터넷 필요)
// - 자동차(렌터카·우버)와 도보 구간만 계산한다. 대중교통은 무료 경로 서버가 없어 제외.
// - trip.json을 고친 뒤 다시 실행하면 새 구간만 추가로 계산한다.
//   실행하지 않아도 앱이 없는 구간을 브라우저에서 직접 조회한다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const trip = JSON.parse(fs.readFileSync(path.join(root, 'trip.json'), 'utf8'));
const geo = JSON.parse(fs.readFileSync(path.join(root, 'data/places-geo.json'), 'utf8'));
const outFile = path.join(root, 'data/routes-osm.json');
const out = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, 'utf8')) : {};

const PROFILE = { DRIVE: 'car', WALK: 'foot' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r6 = (n) => Math.round(n * 1e5) / 1e5;
export const osmKey = (profile, a, b) => `${profile}:${r6(a.lat)},${r6(a.lng)};${r6(b.lat)},${r6(b.lng)}`;

// 숙소 선택지(trip.lodging)마다: 숙소 좌표를 바꾸고, 그 선택지에 따로 있는 일차 일정을 쓴다
const variants = trip.lodging ? [] : [{ label: '', geo, days: trip.days }]; // 숙소 선택지가 있으면 선택지마다 전체 일정을 계산
for (const [slot, L] of Object.entries(trip.lodging || {})) {
  for (const [key, o] of Object.entries(L.options)) {
    const g = { ...geo, [slot]: { lat: o.place.lat, lng: o.place.lng } };
    const days = trip.days.map((d) => (o.days?.[d.day] ? { ...d, ...o.days[d.day] } : d));
    variants.push({ label: `[${slot}=${key}] `, geo: g, days });
  }
}
for (const p of Object.keys(trip.places)) if (trip.places[p].lat != null && !geo[p]) geo[p] = { lat: trip.places[p].lat, lng: trip.places[p].lng };

let added = 0;
const used = new Set();
for (const { label, geo: G, days } of variants) for (const day of days) {
  for (let i = 1; i < day.stops.length; i++) {
    const mode = trip.modes[day.stops[i].mode];
    const profile = mode && PROFILE[mode.routeMode];
    if (!profile) continue;
    const a = G[day.stops[i - 1].place];
    const b = G[day.stops[i].place];
    if (!a || !b) { if (label) continue; console.warn('좌표 없음', day.day, i); continue; }
    const key = osmKey(profile, a, b);
    used.add(key);
    if (out[key]) continue;
    const url = `https://routing.openstreetmap.de/routed-${profile}/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=full&geometries=polyline`;
    const res = await fetch(url, { headers: { 'User-Agent': 'trip-planner-build/1.0' } });
    const j = await res.json();
    if (j.code !== 'Ok') { console.warn('실패', key, j.code); continue; }
    const rt = j.routes[0];
    out[key] = { m: Math.round(rt.distance), s: Math.round(rt.duration), p: rt.geometry };
    added++;
    console.log(`${label}${day.day}일차 ${day.stops[i - 1].place} → ${day.stops[i].place} (${profile}) ${(rt.distance / 1000).toFixed(1)}km ${Math.round(rt.duration / 60)}분`);
    await sleep(1100);
  }
}
for (const k of Object.keys(out)) if (!used.has(k)) delete out[k]; // 일정에서 빠진 구간 정리
fs.writeFileSync(outFile, JSON.stringify(out) + '\n');
console.log(`추가 ${added}개, 전체 ${Object.keys(out).length}개 → data/routes-osm.json`);
