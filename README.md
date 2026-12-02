# 여행 동선 (trip-planner)

날짜 탭을 누르면 그날의 숙소, 방문 순서, 이동수단별 동선이 지도에 보이는 모바일 웹앱입니다.
샘플 일정: 샌프란시스코·실리콘밸리 2027-02-13 ~ 02-20 (8일차 SFO 출국까지).

- 배포 주소: https://wonithink-a11y.github.io/trip-planner/
- HTML/CSS/JS 정적 앱입니다. 빌드 도구가 없습니다.

## 화면 구성
- **전체 탭**
  - 8일치 이동시간·거리·교통비·입장료 합계와 일차별 표
  - 출발 전 확인할 것 체크리스트
  - 한 번 열면 8일치 경로가 기기에 저장되어 오프라인에서도 볼 수 있습니다.
- **날짜 탭 1~8일차**
  - 주소 끝의 `#d3`처럼 일차를 지정해 바로 열 수 있고, `#all`은 전체 탭입니다.
  - 여행 기간 중에는 오늘 날짜 탭이 먼저 열립니다.
- **날씨**: 여행일이 16일 안으로 들어오면 그날 예보(Open-Meteo)를 보여주고, 그 전에는 2월 평균 기온 안내를 보여줍니다.
- **현재 위치**: 지도 오른쪽의 ◎ 버튼을 누르면 내 위치를 표시합니다.
- **홈 화면에 추가(PWA)**: 앱처럼 실행되고, 한 번 본 일정·경로·지도 타일은 데이터가 약해도 보입니다.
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
  - 기기 간 옮기기: 입력한 요금·체크리스트를 파일로 내보내고 가져옵니다. API 키는 포함하지 않습니다.
  - 저장 데이터 지우기

## 지도 엔진 2가지

| | 무료 지도(기본) | Google 지도(API 키 입력 시) |
|---|---|---|
| 지도 | Leaflet + OpenStreetMap | Maps JavaScript API |
| 장소 좌표 | `data/places-geo.json`(OSM에서 미리 검색) | Places Text Search로 `query` 검색 |
| 자동차·도보 | OSRM(FOSSGIS) 경로. **교통 정체 미반영 추정** | Routes: 연속 자동차 구간은 경유지로 묶어 1회 호출 |
| 대중교통 | [Transitous](https://transitous.org/sources/)(공개 GTFS 시간표). 여행일 시간표가 아직 없으면 **같은 요일 현재 시간표로 추정** | Routes TRANSIT, **구간별** 호출. 출발 100일 이내만 조회, 실패하면 Transitous로 대체 |
| 대중교통 요금 | 직접 입력(1인) | 응답에 요금이 있으면 표시 |

Google 호출이 실패하면 그 구간만 무료 경로로 대신 계산합니다. 키 인증이 실패하면 무료 지도로 전환합니다.

대중교통 구간 안에서 역까지 걷는 부분은 도보 점선으로 그립니다. 경로는 도착이 이른 것을 고르되, 환승 1회를 6분 손해로 쳐서 단순한 경로를 우선합니다.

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
| Transitous 대중교통 경로 | localStorage | 7일 후 다시 조회. 오프라인이면 오래된 저장본 사용 |
| 날씨 예보 | localStorage | 3시간 |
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
- `leave`(선택)는 그 장소를 떠나는 시각입니다. 있으면 다음 구간의 출발 시각으로 `time` 대신 씁니다(예: 경기 끝나고 돌아오는 대중교통).
- `transitModes`(선택)는 대중교통 수단을 지정합니다. 예: `["RAIL"]`(Caltrain·BART), `["FERRY"]`(페리), `["FUNICULAR"]`(SF 케이블카), `["RAIL", "TRAM"]`(BART + SFO AirTrain). 그 수단으로 경로가 없으면 제한 없이 다시 찾고 "지정 수단 경로 없음"을 표시합니다. Google 모드에서는 `RAIL`만 반영됩니다.
- `checklist`는 전체 탭의 체크리스트 항목이고, `climate`는 예보가 없을 때 보여줄 기후 안내입니다.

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

## 개발 메모
- 오프라인 캐시: `sw.js`. 앱 파일을 바꾸면 `VERSION`을 올리면 좋습니다(올리지 않아도 다음 실행 때 새 파일이 반영됩니다).
- Google 모드는 실제 키 없이 가짜 `google.maps` 객체로 코드 경로만 확인했습니다.

## 주의
- 이 저장소는 공개입니다. 여행 날짜와 후보 호텔명이 노출됩니다. 예약번호, 이름, 여권정보는 넣지 마세요.
- 요금과 운영시간은 2026년에 조회한 값입니다. 출발 전에 다시 확인하세요.
- 우버 추정 요금은 설정의 **가정 단가**로 계산한 참고값입니다. 실제 견적을 입력하면 그 값을 씁니다.

## 데이터 출처·라이선스
- 이 앱의 코드: [MIT License](LICENSE). 단, `vendor/leaflet`(BSD-2)과 아래 데이터는 각자의 라이선스를 따릅니다.
- 지도·좌표·경로 데이터 © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL)
- 경로 서버 [FOSSGIS routing.openstreetmap.de](https://routing.openstreetmap.de/about.html) (OSRM)
- 대중교통 [Transitous](https://transitous.org/sources/) (비상업·오픈소스 프로젝트에 허용, 하루 720회 이하 권장)
- 날씨 [Open-Meteo](https://open-meteo.com/) (CC BY 4.0, 비상업 무료)
- [Leaflet](https://leafletjs.com) 1.9.4 (BSD-2, `vendor/leaflet`)

다음 단계는 [ROADMAP.md](ROADMAP.md)를 보세요.
