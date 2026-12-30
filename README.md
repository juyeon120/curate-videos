# Fxxxtrash

넷플릭스·디즈니+·티빙에서 볼 수 있는 영화, 시리즈, 다큐멘터리, 애니메이션을 **평론가 점수만으로** 고르는 큐레이션 사이트.
관객 평점과 인기 순위는 수집하지 않는다. 이동진 별점의 가중치가 가장 높다. 비상업용.

배포: Vercel, https://curation.kimseongmo.com

## 실행

```
npm run data     # 카탈로그와 평론가 점수를 모아 public/data/catalog.json 생성 (.env.local 의 TMDB_API_KEY 필요)
npm run dev      # 미리보기 http://localhost:5600
npm run deploy   # vercel deploy --prod
```

작품이 서비스에 들어오고 빠지는 것을 반영하려면 `npm run data` 후 다시 배포한다.

## 구조

| 경로 | 내용 |
|---|---|
| `curation.config.json` | 가중치(이동진 3, 메타크리틱 1.5, 로튼토마토 1), 최소 점수(75), 무조건 봐야 할 작품 기준, 서비스 이름 |
| `scripts/build-data.mjs` | 수집 순서 전체. `lib/tmdb.mjs` 카탈로그, `lib/critics.mjs` 평론가 점수, `lib/leedongjin.mjs` 이동진 평점, `lib/score.mjs` 종합 점수 |
| `data/raw/` | 이동진 평점 원본 (2013 정리본 HTML, 그 뒤 기사에서 모은 `leedongjin-articles.json`). 덮어쓰지 않는다 |
| `data/leedongjin-manual.json` | 직접 추가하는 별점. 가장 우선한다 |
| `data/cache/` | API 응답 보관, 실행 결과 요약 `report.json` |
| `public/` | 사이트 (빌드 없는 정적 파일). `data/catalog.json` 이 화면에 쓰는 전부 |

## 이동진 별점 직접 추가

`data/leedongjin-manual.json` 에 적고 `npm run data` 를 다시 실행한다.

```json
[
  { "title": "추락의 해부", "year": 2023, "kind": "movie", "stars": 4.5, "source": "https://..." },
  { "tmdbId": 496243, "kind": "movie", "stars": 4.5 }
]
```

동명 작품이 여럿이면 `tmdbId` 로 적는다. 제목이 겹쳐 자동으로 붙이지 못한 평점은 `data/cache/report.json` 의 `ldjAmbiguous` 에 남는다.

부제를 떼고서야 찾은 짝("판의 미로" → "판의 미로: 오필리아와 세 개의 열쇠")은 틀리기 쉬워서, `data/leedongjin-loose-ok.json` 에 적어 둔 것만 붙인다. 새로 생긴 후보는 `report.json` 의 `ldjLooseHits` 에서 `approved: false` 로 보인다.

## 데이터 출처와 조건

- TMDB API: 비상업용 무료. 사이트에 TMDB, JustWatch 출처 표기 필수 (`public/credits.html`).
- 메타크리틱·로튼토마토 점수: Wikidata, 영문 위키백과에 기록된 값.
- 이동진 평점: 공개 기사에 실린 것만. 왓챠피디아는 약관상 자동 수집을 금지해 쓰지 않는다.
