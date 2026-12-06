# trip-planner 작업 지침

- 정적 앱(HTML/CSS/JS, 빌드 없음). GitHub Pages가 `main` 루트를 배포한다.
- 일정 데이터는 `trip.json`이 원본. 무료 지도용 좌표는 `data/places-geo.json`, 미리 계산한 경로는 `data/routes-osm.json`(`node tools/build-osm-routes.mjs`).
- API 키·예약번호·이름·여권정보는 절대 커밋하지 않는다(공개 저장소).
- Google 경로 결과는 브라우저에 저장하지 않는다(메모리만). Place ID는 저장 가능, 좌표는 30일.
- 확인되지 않은 요금·운영시간은 단정하지 않고 `null`(미확인)로 둔다.
- 외부 무료 서비스: OSM 타일, FOSSGIS OSRM(자동차·도보), Transitous(대중교통, 하루 720회 이하·출처 링크 필수), Open-Meteo(날씨, CC BY 4.0), Nominatim(장소·숙소 검색, 버튼 누를 때·지도에서 고를 때만, 초당 1회 이하), Frankfurter(환율, 유럽중앙은행 기준, 12시간 캐시). 출처 표기를 지우지 않는다.
- 사건 통계: SFPD 사건 보고서(DataSF, PDDL)를 `node tools/build-sf-incidents.mjs`로 미리 받아 `data/sf-incidents-grid.json`(150m 칸, 최근 12개월)에 둔다. 앱에서는 "신고 건수"로만 말하고 위험을 단정하지 않는다.
- 앱 파일을 바꾸면 `sw.js`의 `VERSION`을 올린다.
- 로드맵은 `ROADMAP.md`.
- 작업이 끝나면 묻지 않고 PR을 만들고, `mergeable_state`가 `clean`이면 바로 병합한다(사용자 상시 지시). 충돌·검사 실패가 있으면 병합하지 말고 알린다.
