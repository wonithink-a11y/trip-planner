// 샌프란시스코 경찰(SFPD) 사건 보고서(DataSF 공식 공개 데이터, PDDL 1.0)를 받아
// 약 150m 칸별 건수로 줄여 data/sf-incidents-grid.json에 저장한다. 앱은 이 파일로
// 주의 구역 통계, 통계상 사건이 많은 칸, 숙소·장소 주변 안내, 밤 시간대 비중을 계산한다.
// 사용: node tools/build-sf-incidents.mjs   (Node 18 이상, 인터넷 필요. 키 필요 없음)
// - 기간: 실행 시점 기준 데이터의 마지막 날짜에서 거꾸로 12개월
// - 강도·폭행(Robbery, Assault)과 절도(Larceny Theft)만 센다. 같은 사건번호(incident_id)는 1건으로
// - 밤: 18:00~05:59 (2월 일몰 17:50 전후)
// - 신고된 사건 기준이라 실제 위험과 같지 않다. 관광지는 사람이 많아 절도 건수가 높게 나온다
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://data.sfgov.org/resource/wg3w-h783.json';
const PAGE = 50000;
const CELL = { lat: 0.00135, lng: 0.0017 }; // 약 150m × 150m (북위 37.77도)
const ORIGIN = { lat: 37.70, lng: -122.52 };
const RADIUS_M = 300;

const q = async (params) => {
  const url = `${API}?${new URLSearchParams(params)}`;
  for (let k = 0; k < 4; k++) {
    try { const r = await fetch(url); if (r.ok) return r.json(); console.warn('HTTP', r.status); } catch (e) { console.warn(e.cause?.code || e.message); }
    await new Promise((res) => setTimeout(res, 2000 * (k + 1)));
  }
  throw new Error('DataSF 조회 실패');
};

const [{ max }] = await q({ $select: 'max(incident_date) as max' });
const end = new Date(max.slice(0, 10) + 'T00:00:00Z'); end.setUTCDate(end.getUTCDate() + 1);
const start = new Date(end); start.setUTCFullYear(start.getUTCFullYear() - 1);
const ymd = (d) => d.toISOString().slice(0, 10);
console.log(`기간 ${ymd(start)} ~ ${max.slice(0, 10)}`);

const where = `incident_date >= '${ymd(start)}' AND incident_date < '${ymd(end)}' AND incident_category in ('Robbery','Assault','Larceny Theft') AND latitude IS NOT NULL`;
const rows = [];
for (let off = 0; ; off += PAGE) {
  const page = await q({ $select: 'incident_id,incident_time,incident_category,incident_subcategory,latitude,longitude', $where: where, $order: 'incident_id', $limit: PAGE, $offset: off });
  rows.push(...page); console.log(`  ${rows.length}건`);
  if (page.length < PAGE) break;
}

const seen = new Map(); // incident_id → 대표 1건 (강도·폭행이 섞이면 강도·폭행 우선)
for (const r of rows) {
  const kind = r.incident_category === 'Larceny Theft' ? 't' : 'p';
  const prev = seen.get(r.incident_id);
  if (!prev || (prev.kind === 't' && kind === 'p')) seen.set(r.incident_id, { ...r, kind });
}
const cells = new Map();
let total = { p: 0, t: 0 };
for (const r of seen.values()) {
  const lat = +r.latitude, lng = +r.longitude;
  if (!(lat > 37.6 && lat < 37.84 && lng > -122.55 && lng < -122.34)) continue;
  const ix = Math.floor((lng - ORIGIN.lng) / CELL.lng), iy = Math.floor((lat - ORIGIN.lat) / CELL.lat);
  const key = `${ix},${iy}`;
  const c = cells.get(key) || { ix, iy, p: 0, pn: 0, t: 0, tn: 0, tv: 0 };
  const h = +String(r.incident_time || '12').slice(0, 2), night = h >= 18 || h < 6;
  if (r.kind === 'p') { c.p++; if (night) c.pn++; total.p++; } else { c.t++; if (night) c.tn++; if (/Vehicle/i.test(r.incident_subcategory || '')) c.tv++; total.t++; }
  cells.set(key, c);
}
const list = [...cells.values()].sort((a, b) => a.iy - b.iy || a.ix - b.ix);

// 반경 300m 합계의 분포(사건이 1건 이상 있는 칸 중심 기준) → 장소·숙소의 "시 상위 몇 %" 계산용
const kx = 111320 * Math.cos((37.77 * Math.PI) / 180), ky = 111320;
const rx = Math.ceil(RADIUS_M / (CELL.lng * kx)), ry = Math.ceil(RADIUS_M / (CELL.lat * ky));
const at = new Map(list.map((c) => [`${c.ix},${c.iy}`, c]));
const sums = { p: [], t: [] };
for (const c of list) {
  let p = 0, t = 0;
  for (let dx = -rx; dx <= rx; dx++) for (let dy = -ry; dy <= ry; dy++) {
    if (Math.hypot(dx * CELL.lng * kx, dy * CELL.lat * ky) > RADIUS_M) continue;
    const o = at.get(`${c.ix + dx},${c.iy + dy}`); if (o) { p += o.p; t += o.t; }
  }
  sums.p.push(p); sums.t.push(t);
}
const quant = (arr) => { const s = [...arr].sort((a, b) => a - b); return [50, 75, 90, 95, 98, 99].map((q) => [q, s[Math.min(s.length - 1, Math.floor((q / 100) * s.length))]]); };
const cellQuant = (k) => quant(list.map((c) => c[k]));

const out = {
  source: { name: 'SFPD 사건 보고서(Police Department Incident Reports: 2018 to Present)', publisher: 'DataSF(샌프란시스코시)', url: 'https://data.sfgov.org/d/wg3w-h783', license: 'ODC PDDL 1.0' },
  period: { from: ymd(start), to: max.slice(0, 10) },
  generated: new Date().toISOString().slice(0, 10),
  note: '신고된 사건 기준(실제 위험과 다를 수 있음). 같은 사건번호는 1건. 관광지·상가는 사람이 많아 절도가 많게 나옴',
  cats: { p: '강도·폭행', t: '절도(차량 털이 포함)' },
  night: '18:00~06:00',
  cell: { lat: CELL.lat, lng: CELL.lng, lat0: ORIGIN.lat, lng0: ORIGIN.lng },
  radius: RADIUS_M,
  total, cellCount: list.length,
  pct: { radiusP: quant(sums.p), radiusT: quant(sums.t), cellP: cellQuant('p') },
  cells: list.map((c) => [c.ix, c.iy, c.p, c.pn, c.t, c.tn, c.tv]),
};
fs.writeFileSync(path.join(root, 'data/sf-incidents-grid.json'), JSON.stringify(out));
console.log(`칸 ${list.length}개, 강도·폭행 ${total.p}, 절도 ${total.t}, 파일 ${(fs.statSync(path.join(root, 'data/sf-incidents-grid.json')).size / 1024).toFixed(0)}KB`);
console.log('반경 300m 강도·폭행 분위', JSON.stringify(out.pct.radiusP), '칸 분위', JSON.stringify(out.pct.cellP));
