# 인수인계 (2026-12-12 기준, `main`, sw.js VERSION v56)

다음 작업자(또는 이어서 할 나)가 바로 이어갈 수 있게 현재 상태와 남은 일을 적는다. API 키·예약번호·개인정보는 이 문서에도 쓰지 않는다.

## 1. 프로젝트 한 줄 요약
- 정적 웹앱(HTML/CSS/JS, 빌드 없음). GitHub Pages가 `main` 루트를 배포: https://wonithink-a11y.github.io/trip-planner/
- 2027-02-13~20(인천 도착 21일) 샌프란시스코 여행, 3명. 기본은 무료 지도(OSM), Google 키를 설정에 넣으면 Google 지도 모드.
- 일정 원본은 `trip.json`. 작업 규칙은 `CLAUDE.md`, 로드맵은 `ROADMAP.md`.

## 2. 지금 일정 (기본 숙소 기준, `trip.json`)
| 일차 | 날짜 | 고정 | 동선 |
|---|---|---|---|
| 1 | 2/13(토) | 도착일 | SFO 09:40 도착 → 산호세 호텔 → 산 페드로 스퀘어 |
| 2 | 2/14(일) | 실리콘밸리 | 스탠퍼드 메모리얼 처치 → 캔터 미술관 → 컴퓨터역사박물관 → 구글 방문센터 |
| 3 | 2/15(월, 프레지던츠 데이) | SF 이동 | **The Tech Interactive(월요일 휴무와 겹침, 미해결)** → 산 페드로 → 디리돈역 → Caltrain → SF 호텔 → 유니언 스퀘어 → Tadich Grill |
| 4 | 2/16(화) | | 팰리스 오브 파인아트 → 금문교 → 페리빌딩 → 대중교통으로 복귀 (v56에서 7일차와 맞바꿈) |
| 5 | 2/17(수) | 워리어스 경기 | 과학아카데미 → 재패니즈 티 가든 → 드영 → 호텔 휴식 → 체이스 센터(펠리컨스전 19:00) |
| 6 | 2/18(목) | | 걸어서 차이나타운(점심) → SFMOMA 13:00 → 예르바 부에나 → 호텔 휴식 → R&G Lounge 18:00 |
| 7 | 2/19(금) | | 파월 케이블카 → 롬바드 → 기라델리 → 부댕 → 뮤제 메카니크 → 피어 39 |
| 8 | 2/20(토) | 출국 | 호텔 08:00 → SFO(KE024 11:40 출발) |
- 4·6·7일차는 앱의 "날짜 바꾸기"로 서로 맞바꿀 수 있다(이 기기에만 저장).
- 숙소(예약 전, 요금은 2026-12-12 Booking.com 3명 총액 스냅샷)
  - 실리콘밸리 2박(2/13~15): 산호세 TownePlace Suites(기본, 무료취소 $554) / 팰로앨토 Sheraton($740) / 마운틴뷰 Hampton Inn($505)
  - SF 5박(2/15~20): 유니언 스퀘어 Handlery(기본, $1,467) / 피셔맨스 워프 Zephyr($1,179) / 엠바카데로 Griffon($2,001) / 유니언 스퀘어 3박 → 워프 2박(Handlery → Zephyr, $1,408)
  - 대화에서 추천한 안: 팰로앨토 2박 + 유니언 스퀘어 3박 + 워프 2박(무료취소 합계 약 $2,147). 고르기는 사용자 몫
- 항공: KE023(ICN 16:00 → SFO 2/13 09:40), KE024(SFO 2/20 11:40 → ICN 2/21 17:20). 시간표 기준이라 예약 내역으로 확인

## 3. 구현한 기능 (모두 `main` 병합 완료, 최근 것은 버전 표시)
- Google 지도 연동(Maps JS·Places New·Routes), 글자 가독성, InfoWindow 빈 공간 제거, 카테고리 핀 색상과 범례
- 구글 지도에서 공유한 장소 가져오기(PWA share_target), 하루 전체 Google 지도 링크, 일정 공유 링크(`?plan=`)
- 경로 순서 제안, 경유지 제안, 다른 날 정차지 복사, 시차 표시, 예약 메모(이 기기에만 저장)
- 겹치는 핀 펼치기, 드래그로 순서 바꾸기, 운영시간 경고(`hours` 필드), 지도 안 장소 검색
- 설정 화면에 앱 버전(캐시 이름 `tp-app-vNN`) 표시
- **비행 항로 지도**: 항공편 카드의 "항로를 지도에서 보기"(대권 곡선, 날짜변경선 처리, 돌아가기 버튼)
- **국내 이동 카드**: 집↔인천공항 이동수단·소요 분 입력(이 기기에만 저장), 집 출발/도착 시각 계산, 카카오맵·네이버·Google 길찾기 링크
- **공식 사이트 기준 운영시간**: SFMOMA, 애플파크 방문센터, 인텔 박물관, 메모리얼 처치의 `hours`와 주의사항·공식 링크
- **Google 모드 대중교통 출발 시각 자동 계산**(앞 구간 결과 기준, `refineDepTime`)
- **주의 구역 표시**: 텐더로인·마켓 6~10번가 주변(`data/caution-zones.json`, 대략적인 범위, 기본 켜짐, 범례에서 끔), 도보 경로가 지나면 구간 카드에 경고
- **오프라인 준비**(v45): 설정 → "일정·지도 미리 받기". 무료 경로(OSRM·Transitous)·데이터·날씨·환율·장소 주변 OSM 타일(줌 16 이하·최대 500장, 서비스 워커가 동시 2개). 오프라인이면 Google을 건너뛰고 무료 지도로 시작, 대중교통은 날짜가 달라도 같은 구간 저장본(`trFallback`)을 보여 줌
- **일정 인쇄·PDF**(v46): 일차 "인쇄·PDF", 전체 탭 "전체 일정 인쇄·PDF". 화면에 계산된 경로를 재사용하고 없으면 새로 계산. 하루 A4 1쪽, 예약 메모 포함(이 기기 값)
- **여행 중 모드**(v47): 오늘 탭 "오늘" 표시, 일차 화면 맨 위 "지금" 카드(다음 장소·출발까지 남은 시간·도착 예상·예약·경고, 현재 위치에서 Google 길찾기, 우버 구간은 우버 앱 링크, 도착했어요/시계 기준으로). 다음 장소에 정한 시각이 있으면 이동시간+10분 전까지 기다려도 되는 것으로 계산. 30초마다 갱신
- **공식 사건 통계**(v48): SFPD 사건 보고서(DataSF, PDDL) 12개월 → 150m 칸. 주의 구역 팝업에 "시 평균의 N배, 밤 N%", 시 상위 2% 칸을 주황 칸으로(주의 구역 버튼으로 같이 켜고 끔), 숙소(비교 카드·일차 첫 등장)와 강도·폭행 시 상위 10% 장소에 주변 300m 신고 건수. 통계 칸 경고는 해 진 뒤(17:50~06:00) 걷는 구간만. 확인 결과: 파월 케이블카 승차장 주변 시 상위 1%, Handlery(유니언스퀘어) 상위 5%, Zephyr·Griffon 상위 25%
- **지도 핀 팝업·카테고리 보기**(v49): `hotelPopupFn`(숙소 슬롯 핀: 후보별 1박·총액·평점, "이 숙소로"), `foodPopupHTML`·`loadPopFood`(식당 핀: 근처 식당 가격대, Google 모드 버튼으로 searchByText. `priceRange` 필드가 되면 1인 가격 범위, 안 되면 가격대만), `toggleCat`(범례로 카테고리 숨기기, `tp.catHide.v1`). Google 모드 가격 불러오기는 키로 확인 전
- **숙소 Booking 요금**(v50): `trip.json` 숙소 후보마다 `booking` {free, freeBy(현지 날짜), nonref, room, breakfast, score, reviews}, 슬롯에 `bookingNote`. Booking.com 커넥터로 대화 중에 조회한 성인 3명 총액 스냅샷(앱은 Booking을 부르지 않음). `bookingText`가 카드(`.lodge-bk`)와 숙소 핀 팝업에 표시. 요금을 다시 받으면 이 값과 조회일만 바꾼다
- **숙소 나눠 묵기**(v51): 후보에 `stay2` {place, nights, moveDay, nightlyUSD, taxRate, rating, reviews}가 있으면 두 번째 숙소를 장소 id `<슬롯>2`(예: `hotelSF2`)로 쓴다. `slotOfPlace`·`optName`·`nightlyShow`(박수 가중 평균)·`shiftISO`(링크 날짜 나누기). 후보 하나가 일정 전체(`days`)를 갖는 완결된 안이라 SJ/PA/MV × us/fw/emb/usfw 12가지 조합을 슬롯 선택으로 바꿀 수 있다. `usfw`(Handlery 3박 → Zephyr 2박): 4일차 팰리스·금문교·페리빌딩, 6일차 이동·워프·케이블카, 7일차 워프에서 우버로 차이나타운·SFMOMA(v56). `fw`의 워프 출발 케이블카 일정은 7일차 덮어쓰기
- **날짜 바꾸기**(v53): `tp.dayOrder.v1` = {날짜 일차: 가져올 일정 일차}. `buildDays` 끝에서 `applyDayOrder`가 내용(제목·장소)만 옮기고 날짜는 그대로, 옮긴 날은 `day.src`. 고정일은 `trip.json` days[].fixed(사유)와 숙소가 바뀌는 날(`dayFixedReason`). 편집(`commitDay`/`resetDay`)과 예약 메모(`resvKey`)는 `srcDay(day)` 기준, 저장할 때 숙소 id를 원래 날 숙소로 되돌림(`remapHome`). 숙소 선택이 바뀌어 순서가 맞지 않으면 원래 순서로 보이고 안내(`dayOrderOff`). 전체 탭 "날짜 바꾸기"(v54부터 날짜를 눌러 고르고 다른 날을 눌러 교환, `state.swapSel`. 고른 날과 바꾸면 휴무에 걸리는지 미리 보기, 16일 전부터 날씨), 일차 머리 선택 상자
- **긴급 연락처**(v53): `trip.json` `emergency` {note, items[{name, hours, tels[{label, tel}], note, addr, url}], tips}. 전체 탭 `#sos`, 일차 머리 "긴급 연락처" 버튼. 개인 메모는 `tp.sosMemo.v1`(이 기기만)
- **휴무일**(v54): `closedWds`(hours의 빈 배열 요일)·`closedOnDate`·`closedHTML`이 장소 줄에 "월요일 휴무"·"이날 휴무" 표시. 확인 못 한 정보는 places[].hoursNote(미확인 문구 그대로 표시). 2026-12 검색으로 넣은 값: 과학아카데미(매일, 일 11시), 드영(월 휴무), 컴퓨터역사박물관(월·화 휴무), 테크 인터랙티브(2026-06부터 월·화 휴무 → 3일차 2/15 월요일과 겹침), 캔터(화 휴무)
- **간단히 보기**(v55): 일차 일정 기본은 접힌 흐름(`.timeline.compact`, `tp.compact.v1`, 기본 켬). 장소는 이름·시각·도착 예상(`.eta`)만, 구간은 수단·시간·노선만 보이고 누르면 `.stop-more`/`.seg-more`가 펼쳐짐(`state.openStops` "일차:순서", `state.openSegs`). "모두 펼치기"로 전환, 일정 편집 중에는 항상 펼침. 전체 탭 머리에 "날짜 바꾸기"(`goto-order`)·"긴급 연락처" 버튼
- **API 횟수 표시**: 설정에서 Maps·Routes·Places를 SKU별 "현재 / 무료 한도"와 이번 달 합계로 표시, 80% 넘으면 알림

## 4. 아직 못 해본 것 (검증 불가)
키·실기기가 없어 다음은 **한 번도 실행해 보지 못했다**. 오류가 나면 아래 함수부터 본다.
- 식당 핀 팝업 가격 불러오기 `loadPopFood`(특히 `priceRange` 필드 지원 여부)
- Google 모드 전반: `loadGoogle`, `gResolvePlaces`, `gCompute`, `routeDayGoogle`, `gLoadFood`, `gLoadHours`, `gLoadNearFood`
- Google 모드 InfoWindow 빈 공간 제거, 핀 펼치기, 주의 구역 오버레이(`GoogleView.setZones`), 항로(`GoogleView.showFlight`, geodesic)
- SKU별 호출 집계(`gCount`, `G_SKU`): 호출 위치별 SKU 분류는 Google 문서 기준 추정. 콘솔 사용량과 맞는지 확인 필요
- 실제 폰 터치 드래그, 공유 시트 연동, 카카오맵·네이버 링크 동작

## 5. 남은 일
### A. 사용자가 확인·결정해야 하는 것 (출발 전)
- **3일차 The Tech Interactive**: 2026-06부터 월·화 휴무(공식 발표), 2/15는 월요일. 사용자가 "일단 그대로 두고 앱을 써 보면서 확인"하기로 함 → 휴일 운영 여부 확인 후 대체 일정(예: 산호세 시내·산타나 로) 결정
- **숙소 확정**(위 추천안 포함): 예약하면 요금을 다시 조회해 `booking` 값 갱신. 조식·냉장고·전자레인지 여부
- 총영사관 번호 재확인: 대표 +1-415-921-2251, 근무시간 외 +1-415-265-4859는 검색 결과로 확인(이 환경에서 mofa.go.kr이 열리지 않음). 국문 페이지에 다른 대표번호가 있다는 결과도 있음
- 후버타워 전망대: 2027-01-25까지 닫음, 2월 운영시간 미확인(이 일정엔 없음, 후보)
- 스탠퍼드 메모리얼 처치 일요일(2/14) 관람 가능 여부(공식 안내는 월~금뿐)
- 미확인 운영시간: 티 가든·뮤제 메카니크·익스플로라토리움·코이트 타워(`hoursNote`로 표시 중)
- Caltrain 2/15 공휴일 시간표(1월 말쯤 공개), 워리어스 2/17 경기 공식 일정·티켓
- 식당(Tadich·부댕·R&G) 영업일·예약·평점·가격
- Google 키 점검: 설정의 호출 횟수와 Cloud 콘솔 비교. 예산 알림·할당량·리퍼러 제한은 **이미 설정했다고 했으니 다시 묻지 않는다**

### B. 코드로 할 수 있는 다음 작업
1. **Google 모드 실제 점검**: 키를 넣은 화면에서 4번 항목을 확인하고 어긋난 부분 수정(화면 캡처를 받으면 바로 가능)
2. 3일차 대체 일정이 정해지면 `trip.json` days[2] 수정 → `node tools/build-osm-routes.mjs` → `sw.js` VERSION 올림
3. 제안했지만 답을 못 받은 것: 일차 화면 아래 "근처 마트·쇼핑" 목록도 접어 두기(간단히 보기와 같은 방식)
4. 출발 1~2주 전: `node tools/build-sf-incidents.mjs`로 사건 통계 갱신, Booking 요금 재조회
5. 실기기 확인: 오프라인 준비(비행기 모드), iOS 인쇄 창, 터치 드래그, 날짜 바꾸기·간단히 보기 터치 동작

## 6. 코드·데이터 위치
| 무엇 | 어디 |
|---|---|
| 일정·장소·안내·항공편·확인 목록 | `trip.json` (`hours`: 요일별 운영시간, `feeUSD`: 입장료) |
| 지도용 좌표 | `data/places-geo.json` |
| 미리 계산한 경로 | `data/routes-osm.json` (일정 바꾸면 `node tools/build-osm-routes.mjs`) |
| 주변 마트·쇼핑·식당 후보 | `data/nearby.json` |
| 주의 구역 | `data/caution-zones.json` |
| 항공·국내 이동 | `app.js`의 `flightHTML`, `flightGeo`, `showFlightMap`, `domHTML` |
| 주의 구역 | `app.js`의 `applyZones`, `segZoneNames`, `setZones` |
| API 횟수·무료 한도 | `app.js`의 `G_SKU`, `gCount`, `renderUsage` |
| 지도 엔진 | `LeafletView`(무료), `GoogleView`(키 있을 때) |
| 사건 통계(SFPD 150m 칸) | `data/sf-incidents-grid.json` (`node tools/build-sf-incidents.mjs`) |
| 숙소 선택·나눠 묵기 | `app.js`의 `applyLodgingPlaces`, `baseDayFor`, `lodgingCost`, `lodgingCompareHTML`, `hotelPopupFn` |
| 날짜 바꾸기 | `app.js`의 `applyDayOrder`, `dayFixedReason`, `swapDays`, `dayOrderHTML` |
| 휴무일·운영시간 | `app.js`의 `hoursOf`, `hoursNote`, `closedWds`, `closedHTML` / `trip.json` places[].hours·hoursNote |
| 긴급 연락처 | `trip.json` `emergency`, `app.js`의 `sosHTML` |
| 간단히 보기 | `app.js`의 `renderDay`(`.stop-more`), `segHTML`(`.seg-more`), `toggleStopOpen` |

## 7. 지켜야 할 규칙 (`CLAUDE.md` 요약)
- API 키·예약번호·이름·여권정보 커밋 금지(공개 저장소)
- Google 경로·평점 결과는 브라우저에 저장하지 않음(메모리만). Place ID는 저장 가능, 좌표는 30일
- 확인되지 않은 요금·운영시간·평점은 단정하지 않고 `null`(미확인). 운영시간은 확인한 요일만 `hours`에, 나머지는 `hoursNote`
- 외부 서비스 출처 표기 유지(OSM, FOSSGIS OSRM, Transitous, Open-Meteo, Nominatim, Frankfurter, SFPD/DataSF)
- 사건 통계는 "신고 건수"로만 말하고 위험을 단정하지 않는다
- **앱 파일을 바꾸면 `sw.js`의 `VERSION`을 올린다.** `trip.json`은 `json.dump`로 다시 쓰지 말고 텍스트로 고친 뒤 `json.loads`로 검사
- `sw.js`를 고칠 때는 먼저 읽고 쓴다(`open('w')`를 먼저 열면 파일이 비워짐, v39 사고)
- 일정·숙소 일정을 바꾸면 `node tools/build-osm-routes.mjs`로 경로를 다시 계산
- 작업 흐름: 새 작업마다 `git fetch origin main && git checkout -B claude/dazzling-goodall-fvkbmk origin/main` → 작업·검증(Playwright, `python3 -m http.server 8765`) → 커밋·푸시 → PR → `mergeable_state`가 `clean`이면 **묻지 않고 병합**(사용자 상시 지시). 충돌·검사 실패면 병합하지 말고 알림
- GitHub은 `gh api`(REST)만 됨. 병합 후 브랜치를 main에 맞춰 푸시
- 응답은 인사말·서론·결론 요약 생략, 핵심부터. 코드는 변경 핵심 위주로 이유 2~3줄

## 8. 이어서 시작하는 법
1. 설정 화면에서 버전이 `tp-app-v56` 이상인지 확인(아니면 새로고침)
2. 사용자가 앱을 써 보고 남긴 피드백이나 화면 캡처가 있으면 그것부터
3. 없으면 5-A의 3일차 결정 → 5-B 순서로
