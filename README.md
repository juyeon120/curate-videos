# Fxxxtrash

넷플릭스·디즈니+·티빙에서 볼 수 있는 영화, 시리즈, 다큐멘터리, 애니메이션을 **평론가 점수만으로** 고르는 큐레이션 사이트.
관객 평점과 인기 순위는 수집하지 않는다. 이동진 별점의 가중치가 가장 높다. 비상업용.

- 사이트: https://curation.kimseongmo.com (Vercel 프로젝트 `hate-trash`)
- 레포: GitHub `juyeon120/hate-trash` (비공개). main 에 올리면 Vercel 이 자동으로 배포한다.

## 아키텍처

서버와 데이터베이스가 없다. 데이터를 미리 모아 JSON 파일로 만들어 두고, 사이트는 그 파일만 읽는 정적 구조다.

```mermaid
flowchart LR
  subgraph SRC["데이터 출처"]
    TMDB["TMDB API<br/>카탈로그·상세 정보"]
    WD["Wikidata SPARQL<br/>메타크리틱·로튼토마토"]
    WP["영문 위키백과 API<br/>없는 점수 보충"]
    LDJ["data/raw, data/*.json<br/>이동진 평점"]
  end
  subgraph BUILD["수집 (Node.js)"]
    B["scripts/build-data.mjs"]
    C[("data/cache<br/>조회 결과 보관")]
  end
  J["public/data/<br/>catalog.json, today.json"]
  V["Vercel CDN"]
  U["브라우저<br/>app.js"]
  GA["GitHub Actions<br/>매일 04:00"] --> B
  TMDB --> B
  WD --> B
  WP --> B
  LDJ --> B
  B <--> C
  B --> J -->|"커밋하면 자동 배포"| V --> U
  U -.->|"포스터 이미지"| IMG["image.tmdb.org"]
```

수집은 다음 순서로 진행된다.

1. TMDB 에서 세 서비스의 한국 카탈로그를 전부 가져온다. 한 조건에 500페이지까지만 주므로, 넘으면 날짜 구간을 반으로 나눠 다시 묻는다.
2. TMDB ID 로 Wikidata 에서 평론가 점수를 찾고, 메타스코어가 없는 영화와 모든 시리즈는 영문 위키백과 본문에서도 읽는다. Wikidata 값이 먼저이고, 위키백과 값은 빈 곳만 채운다.
3. 이동진 평점을 제목과 연도로 카탈로그에 붙인다.
4. 종합 점수를 계산해 최소 점수(75) 이상인 작품만 남기고, 그 작품만 상세 정보(감독, 출연, 예고편)를 받는다.
5. `catalog.json` 과 `today.json` 으로 내보낸다.

**종합 점수**는 점수를 100점 기준으로 맞춘 뒤 가중 평균하고, 기준 점수 70을 가중치 1.5만큼 섞는다. 출처가 하나뿐인 작품이 여러 평론가가 고르게 높게 준 작품보다 위에 오는 것을 막기 위해서다.

| 출처 | 100점 환산 | 가중치 |
|---|---|---|
| 이동진 별점 (5점 만점) | × 20 | 3 |
| 메타크리틱 | 그대로 | 1.5 |
| 로튼토마토 | 평균 평점 × 10. 긍정 비율만 있으면 0.6 × % + 20. 시리즈는 긍정 비율이 있으면 평균 평점 대신 그쪽을 쓴다 | 1 |

이동진 별점 자체는 `catalog.json` 에 넣지 않는다. 종합 점수와 무조건 봐야 할 작품 표시에만 반영된다.

**애니메이션 시리즈 예외**: 출처가 로튼토마토 긍정 비율 하나뿐인 시리즈는 위 보정 때문에 100% 여도 74점이라 최소 점수 75를 넘지 못한다.
일본 애니메이션이 대부분 여기에 걸려서, 애니메이션 시리즈만 긍정 비율이 95% 이상이면 보정 가중치를 0.4로 낮춰 통과시킨다 (`curation.config.json` 의 `animeSeries`). 드라마에는 적용하지 않는다.

## 기술

| 영역 | 사용한 것 |
|---|---|
| 화면 | HTML, CSS, JavaScript (프레임워크·빌드 없음). 주소의 `#` 뒤로 화면을 나누고, 카드는 스크롤하는 만큼 이어 그린다 |
| 브라우저 저장 | `localStorage` (고른 서비스, MY 목록, 정렬 방식) |
| 수집 | Node.js ES 모듈. 외부 npm 패키지 없음 (내장 `fetch`) |
| 안정성 | 요청 제한(429)·서버 오류는 간격을 늘려 재시도, 동시 요청 수 제한, 유효 기간이 있는 파일 캐시 |
| 자동화 | GitHub Actions (매일 수집·커밋) |
| 배포 | Vercel 정적 호스팅 (`vercel.json`) |

## 실행

```
npm run data              # 카탈로그와 평론가 점수를 모아 public/data/catalog.json 생성 (.env.local 의 TMDB_API_KEY 필요)
npm run dev               # 미리보기 http://localhost:5600
npm run push -- "메시지"   # GitHub 에 올린다 → 자동 배포
```

이 PC 에는 git 이 없어서 `npm run push` 가 gh 로그인을 빌려 GitHub API 로 커밋한다 (`scripts/push.mjs`).
`.gitignore` 에 적힌 경로는 올리지 않는다.

## 매일 자동 갱신

`.github/workflows/refresh.yml` 이 매일 새벽 4시(한국 시간)에 수집을 돌리고, `catalog.json` 이나 `today.json` 이 바뀌면 커밋한다.
그 커밋을 Vercel 이 받아 다시 배포한다. TMDB 키는 레포의 Actions 비밀 값 `TMDB_API_KEY` 에 있다.

- TODAY: 수집할 때마다 오늘과 내일(한국 날짜)의 영화·드라마·애니·다큐 한 편씩을 정해 `public/data/today.json` 에 적는다. 한번 정한 날은 그 작품이 목록에 남아 있는 한 바꾸지 않고, 지난 7일치와 내일 것만 남긴다.
- 직접 돌리기: `gh workflow run refresh.yml -R juyeon120/hate-trash`
- 작품 수가 지난 결과보다 15% 넘게 줄면 저장하지 않고 실패한다 (수집 오류로 무더기로 빠지는 것을 막는다). 기준을 바꿔서 줄어든 것이면 `npm run data -- --force`.
- 평론가 점수 조회 결과는 Actions 캐시로 이어 쓰고, 캐시가 없으면 `data/seed/` 의 사본에서 시작한다.

## 구조

| 경로 | 내용 |
|---|---|
| `curation.config.json` | 가중치(이동진 3, 메타크리틱 1.5, 로튼토마토 1), 최소 점수(75), 무조건 봐야 할 작품 기준, 서비스 이름 |
| `scripts/build-data.mjs` | 수집 순서 전체. `lib/tmdb.mjs` 카탈로그, `lib/critics.mjs` 평론가 점수, `lib/leedongjin.mjs` 이동진 평점, `lib/score.mjs` 종합 점수 |
| `data/raw/` | 이동진 평점 원본 (2013 정리본 HTML, 그 뒤 기사에서 모은 `leedongjin-articles.json`, `leedongjin-articles-2.json`). 덮어쓰지 않는다 |
| `data/leedongjin-manual.json` | 직접 추가하는 별점. 가장 우선한다 |
| `data/cache/` | 조회 결과 보관, 실행 결과 요약 `report.json` |
| `public/` | 사이트 (빌드 없는 정적 파일). 화면에 쓰는 데이터는 `data/catalog.json` 과 `data/today.json` 이 전부 |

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
