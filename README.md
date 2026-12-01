# 여행 동선 (trip-planner)

날짜 탭을 누르면 그날의 숙소, 방문 순서, 이동수단별 동선이 지도에 보이는 모바일 웹앱입니다.
샘플 일정: 샌프란시스코·실리콘밸리 2027-02-13 ~ 02-20 (8일차 SFO 출국까지).

- 배포 주소: https://wonithink-a11y.github.io/trip-planner/
- HTML/CSS/JS 정적 앱입니다. 빌드 도구가 없습니다.

## 화면 구성
- **날짜 탭 1~8일차**: 주소 끝의 `#d3`처럼 일차를 지정해 바로 열 수 있습니다.
- **지도**: 숙소는 보라색 침대 마커, 방문지는 순서 번호 핀으로 표시합니다. 선 색은 이동수단을 나타냅니다.

  | mode | 표시 | 색 | 선 |
  |---|---|---|---|
  | rental | 렌터카 | 파랑 `#1a73e8` | 실선 |
  | uber | 우버 | 검정 `#111111` | 실선 |
  | transit | 대중교통 | 초록 `#188038` | 실선 |
  | walk | 도보 | 주황 `#f29900` | 점선 |

  경로를 확인하지 못한 구간은 같은 색의 옅은 파선 직선과 "경로 미확인"으로 표시합니다.
- **목록**: 장소마다 제안 시각, 입장료(성인 1인 × 인원), 메모를 보여줍니다. 구간마다 이동시간·거리·요금과 "길찾기 ↗"(Google 지도 앱 열기)가 있습니다.
- **하루 합계**: 이동시간, 거리, 교통비, 입장료를 더해 보여줍니다. 미확인 구간과 추정값이 섞이면 합계 아래에 그 사실을 적습니다.
- **설정(⚙)**
  - 인원
  - 지도 엔진
  - Google API 키
  - 우버 추정 단가
  - 저장 데이터 지우기

## 지도 엔진 2가지

| | 무료 지도(기본) | Google 지도(API 키 입력 시) |
|---|---|---|
| 지도 | Leaflet + OpenStreetMap | Maps JavaScript API |
| 장소 좌표 | `data/places-geo.json`(OSM에서 미리 검색) | Places Text Search로 `query` 검색 |
| 자동차·도보 | OSRM(FOSSGIS) 경로. **교통 정체 미반영 추정** | Routes: 연속 자동차 구간은 경유지로 묶어 1회 호출 |
| 대중교통 | 지원 안 함 → "경로 미확인" | Routes TRANSIT, **구간별** 호출. 출발 100일 이내만 조회 |
| 대중교통 요금 | 직접 입력(1인) | 응답에 요금이 있으면 표시 |

Google 호출이 실패하면 그 구간만 무료 경로로 대신 계산합니다. 키 인증이 실패하면 무료 지도로 전환합니다.

## Google Maps API 키 설정 (선택)
1. [Google Cloud 콘솔](https://console.cloud.google.com/)에서 프로젝트를 만들고 결제 계정을 연결합니다.
2. **Maps JavaScript API**, **Places API (New)**, **Routes API**를 사용 설정합니다.
3. API 키를 만들고 아래처럼 제한합니다.
   - 애플리케이션 제한: 웹사이트(HTTP 리퍼러) `https://wonithink-a11y.github.io/*`
   - API 제한: 위 3개 API만 허용
   - 할당량(쿼터)에 하루 상한을 걸어 두면 과금 사고를 막을 수 있습니다.
4. 앱의 ⚙ 설정에 키를 붙여넣고 **저장하고 다시 불러오기**를 누릅니다.

키는 그 브라우저의 localStorage에만 저장되고 저장소에는 올라가지 않습니다. 휴대폰과 PC에서 각각 한 번씩 입력해야 합니다.

지도 스타일 ID로 `DEMO_MAP_ID`(테스트용)를 씁니다. 실제로 오래 쓸 때는 Cloud 콘솔에서 Map ID를 만들어 `app.js`의 `mapId`를 바꾸세요.

### 저장(캐시) 정책
| 데이터 | 저장 위치 | 기간 |
|---|---|---|
| Google Place ID | localStorage | 무기한 (약관상 허용) |
| Google 장소 좌표 | localStorage | 30일 후 다시 조회 |
| Google 경로 결과 | 메모리 | 탭을 닫으면 삭제. 날짜 탭을 다시 눌러도 재호출하지 않음 |
| OSM 경로 | `data/routes-osm.json` + localStorage | 무기한 (ODbL) |
| 입력한 요금·인원·설정 | localStorage | 직접 지울 때까지 |

## 일정 고치기 (`trip.json`)
일정은 `trip.json`만 고치면 바뀝니다.

```jsonc
"places": {
  "tech": { "name": "The Tech Interactive", "query": "The Tech Interactive, San Jose", "feeUSD": 38 },
  "hotelSJ": { "name": "산호세 호텔(후보)", "query": "Hyatt Place San Jose Downtown", "type": "hotel" }
},
"days": [
  { "day": 1, "date": "2027-02-13", "title": "도착·산호세", "stops": [
    { "place": "sfo", "time": null, "mode": null },
    { "place": "hotelSJ", "time": null, "mode": "uber", "note": "짐 맡기기" }
  ] }
]
```
- `stops[]`는 방문 순서입니다.
- `mode`는 **직전 장소에서 이 장소까지**의 이동수단입니다. 첫 장소는 `null`입니다.
- `type: "hotel"`이면 숙소 마커로 표시하고 번호를 매기지 않습니다. 그날 마지막 장소가 호텔이면 "숙소"로 표시합니다.
- `feeUSD`는 성인 1인 입장료입니다. `0`은 무료, `null`은 미확인이고, 필드가 없으면 표시하지 않습니다.
- `time`은 제안 시각입니다. 대중교통 출발 시각은 그 구간 이전의 가장 가까운 시각으로 정하고, 없으면 09:00으로 씁니다.

**새 장소를 추가했을 때** 무료 지도용 좌표가 필요합니다. `data/places-geo.json`에 `"id": { "lat": .., "lng": .. }`를 넣으세요. Google 지도 모드는 `query`로 직접 찾습니다.
그다음 아래 명령을 실행하면 새 구간의 경로를 미리 계산합니다(선택). 실행하지 않아도 앱이 처음 열 때 직접 조회합니다.

```bash
node tools/build-osm-routes.mjs
```

## 로컬 실행
`trip.json`을 fetch로 읽기 때문에 파일을 더블클릭해서는 열리지 않고, 웹 서버가 필요합니다.
```bash
python3 -m http.server 8000   # http://localhost:8000
```

## 주의
- 이 저장소는 공개입니다. 여행 날짜와 후보 호텔명이 노출됩니다. 예약번호, 이름, 여권정보는 넣지 마세요.
- 요금과 운영시간은 2026년에 조회한 값입니다. 출발 전에 다시 확인하세요.
- 우버 추정 요금은 설정의 **가정 단가**로 계산한 참고값입니다. 실제 견적을 입력하면 그 값을 씁니다.

## 데이터 출처·라이선스
- 지도·좌표·경로 데이터 © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL)
- 경로 서버 [FOSSGIS routing.openstreetmap.de](https://routing.openstreetmap.de/about.html) (OSRM)
- [Leaflet](https://leafletjs.com) 1.9.4 (BSD-2, `vendor/leaflet`)

다음 단계는 [ROADMAP.md](ROADMAP.md)를 보세요.
