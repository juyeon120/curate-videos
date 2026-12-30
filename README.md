# Fxxxtrash

넷플릭스·디즈니+·티빙에서 볼 수 있는 영화, 드라마, 다큐멘터리, 애니메이션을 **평론가 점수만으로** 고르는 큐레이션 사이트.
관객 평점과 인기 순위는 수집하지 않는다. 비상업용.

- 사이트: https://curation.kimseongmo.com (Vercel 프로젝트 `hate-trash`)
- 레포: GitHub `juyeon120/hate-trash` (공개). main 에 올리면 Vercel 이 자동으로 배포한다.

## 실행

```
npm run data              # 카탈로그와 평론가 점수를 모아 public/data/catalog.json, today.json 생성 (.env.local 의 TMDB_API_KEY 필요)
npm run anime             # 애니메이션 평론 자료를 다시 만든다 (자료를 고쳤을 때만. 그 뒤 npm run data)
npm run dev               # 미리보기 http://localhost:5600
npm run push -- "메시지"   # GitHub 에 올린다 → 자동 배포
```

이 PC 에는 git 이 없어서 `npm run push` 가 gh 로그인을 빌려 GitHub API 로 커밋한다 (`scripts/push.mjs`).
`.gitignore` 에 적힌 경로와 `.env` 로 시작하는 파일은 올리지 않는다.

## 아키텍처

서버와 데이터베이스가 없다. 데이터를 미리 모아 JSON 파일로 만들어 두고, 사이트는 그 파일만 읽는 정적 구조다.

```mermaid
flowchart LR
  subgraph SRC["데이터 출처"]
    TMDB["TMDB API<br/>카탈로그·상세 정보"]
    WD["Wikidata SPARQL<br/>메타크리틱·로튼토마토"]
    WP["영문 위키백과 API<br/>없는 점수 보충"]
    LDJ["data/raw, data/*.json<br/>이동진 평점"]
    ANI["data/anime-critics.json<br/>애니메이션 평론 자료"]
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
  ANI --> B
  B <--> C
  B --> J -->|"커밋하면 자동 배포"| V --> U
  U -.->|"포스터 이미지"| IMG["image.tmdb.org"]
```

수집은 다음 순서로 진행된다.

1. TMDB 에서 세 서비스의 한국 카탈로그를 전부 가져온다. 한 조건에 500페이지까지만 주므로, 넘으면 날짜 구간을 반으로 나눠 다시 묻는다.
2. TMDB ID 로 Wikidata 에서 평론가 점수를 찾고, 메타스코어가 없는 영화와 모든 시리즈는 영문 위키백과 본문에서도 읽는다. Wikidata 값이 먼저이고, 위키백과 값은 빈 곳만 채운다.
3. 이동진 평점을 제목과 연도로, 애니메이션 평론 자료를 TMDB ID 로 카탈로그에 붙인다.
4. 종합 점수를 계산해 최소 점수(75) 이상인 작품만 남기고, 그 작품만 상세 정보(감독, 출연, 예고편)를 받는다.
5. `catalog.json` 과 `today.json` 으로 내보낸다.

| 영역 | 사용한 것 |
|---|---|
| 화면 | HTML, CSS, JavaScript (프레임워크·빌드 없음). 주소의 `#` 뒤로 화면을 나누고, 카드는 스크롤하는 만큼 이어 그린다 |
| 브라우저 저장 | `localStorage` (고른 서비스, MY 목록, 정렬 방식) |
| 수집 | Node.js ES 모듈. 외부 npm 패키지 없음 (내장 `fetch`) |
| 안정성 | 요청 제한(429)·서버 오류는 간격을 늘려 재시도, 동시 요청 수 제한, 유효 기간이 있는 파일 캐시 |
| 자동화 | GitHub Actions (매일 수집·커밋) |
| 배포 | Vercel 정적 호스팅 (`vercel.json`) |

## 점수 계산

출처마다 100점 기준으로 바꾼 뒤, 있는 것만 가중 평균한다. 출처가 하나도 없는 작품은 싣지 않는다.

| 출처 | 100점 환산 | 가중치 | 대상 |
|---|---|---|---|
| 이동진 별점 (5점 만점) | × 20 | 3 | 영화 |
| 메타크리틱 | 그대로 | 1.5 | 전부 |
| 로튼토마토 | 평균 평점 × 10. 긍정 비율만 있으면 0.6 × % + 20. 시리즈는 긍정 비율이 있으면 그쪽을 쓴다 | 1 | 전부 |
| 애니메이션 평론 자료 | 아래 표 | 1.5 | 애니메이션 시리즈 |

가중 평균에는 기준 점수 70을 가중치 1.5만큼 섞는다. 출처가 하나뿐인 작품이 여러 평론가가 고르게 높게 준 작품보다 위에 오는 것을 막기 위해서다. 그래서 종합 점수는 원래 점수보다 70 쪽으로 눌려 나오고, 최소 점수 75는 이 눌린 점수에 건다.

애니메이션 시리즈는 출처가 로튼토마토 긍정 비율 하나뿐인 작품이 많은데, 이 경우 100% 여도 74점이라 통과하지 못한다. 그래서 애니메이션 시리즈에 한해, 출처가 그것 하나뿐이고 95% 이상이면 기준 점수의 가중치를 0.4로 낮춘다 (`animeSeries`).

이동진 별점과 애니메이션 평론 자료는 계산에만 쓰고 `catalog.json` 에는 넣지 않는다. 화면에는 종합 점수와 메타크리틱·로튼토마토 점수만 나온다.

가중치와 기준은 모두 `curation.config.json` 에 있다.

### 애니메이션 평론 자료

일본 TV 애니메이션은 메타크리틱·로튼토마토 점수가 거의 없어서, 심사위원이 뽑는 상과 평론 매체의 베스트 목록을 점수로 바꿔 쓴다. 이용자 평점과 팬 투표는 넣지 않는다.

| 자료 | 환산값 |
|---|---|
| 문화청 미디어예술제 애니메이션 부문 (심사위원, 1997~2022) | 대상 95, 우수상 90, 신인상·소셜 임팩트상 86, 심사위원회 추천작 80 |
| 애니메이션 고베 작품상 TV 부문 (심사위원, 1996~2015) | 88 |
| 도쿄 애니메 어워드 TV 부문 (업계 선정, 팬상 제외) | 그랑프리 82, 우수상 76 |
| IGN 역대 25선 | 1~10위 93, 11~25위 90 |
| Paste 2020년대 25선 | 1~10위 90, 11~25위 86, 가작 80 |
| 연말 베스트: Paste 2022~2024, The A.V. Club 2025, Anime News Network 편집부 2025·2026 | 1위 88, 2~5위 85, 6~10위 82, 11위 이하 78, 가작 76 |

한 작품에 여럿이면 가장 높은 값에 나머지 하나당 2점(최대 6점)을 더하고, 97을 넘지 않게 한다. 같은 상을 시즌마다 받았어도 한 번으로 센다. 환산값이 80 이상이면 이것 하나만으로 최소 점수를 넘는다.

- 수상작 원본: `data/raw/anime/` (일본어 위키백과의 수상작 목록)
- 베스트 목록: `data/anime-lists.json` (직접 옮겨 적는다)
- 제목이 자동으로 이어지지 않는 작품: `data/anime-aliases.json` 에 TMDB 번호를 적는다
- 환산값: `scripts/build-anime.mjs` 의 `VALUES`

`npm run anime` 이 위 자료를 세 서비스의 카탈로그와 맞춰 `data/anime-critics.json` 을 만든다. 잇지 못한 제목은 `data/cache/anime-unmatched.json` 에 남는다.

### 무조건 봐야 할 작품

| 조건 | 기준 |
|---|---|
| 이동진 만점 | 항상 |
| 이동진 별 4개 반 | 메타크리틱 70 이상. 메타크리틱이 없으면 로튼토마토 80% 이상. 해외 점수가 없으면 포함 |
| 이동진 별 4개 | 메타크리틱 88 이상 |
| 이동진 별 3개 반 이하 | 제외 |
| 이동진 평가 없음 | 메타크리틱 88 이상이면서 로튼토마토 90% 이상 |
| 애니메이션 시리즈 | 위 조건에 더해, 애니메이션 평론 자료의 환산값이 92 이상이면 포함 |

### 이동진 별점 직접 추가

`data/leedongjin-manual.json` 에 적고 `npm run data` 를 다시 실행한다. 여기 적은 값이 가장 우선한다.

```json
[
  { "title": "추락의 해부", "year": 2023, "kind": "movie", "stars": 4.5, "source": "https://..." },
  { "tmdbId": 496243, "kind": "movie", "stars": 4.5 }
]
```

동명 작품이 여럿이면 `tmdbId` 로 적는다. 제목이 겹쳐 자동으로 붙이지 못한 평점은 `data/cache/report.json` 의 `ldjAmbiguous` 에 남는다.

부제를 떼고서야 찾은 짝("판의 미로" → "판의 미로: 오필리아와 세 개의 열쇠")은 틀리기 쉬워서, `data/leedongjin-loose-ok.json` 에 적어 둔 것만 붙인다. 새로 생긴 후보는 `report.json` 의 `ldjLooseHits` 에서 `approved: false` 로 보인다.

## 화면의 분류

| 메뉴 | 들어가는 작품 |
|---|---|
| 영화 | 다큐멘터리를 뺀 영화 전부. 애니메이션 영화도 여기에 들어간다 |
| 드라마 | 애니메이션과 다큐멘터리를 뺀 시리즈 |
| 다큐멘터리 | 다큐멘터리 영화와 시리즈 |
| 애니메이션 | 애니메이션 시리즈 |
| TODAY | 날마다 영화·드라마·애니·다큐 한 편씩. 오늘과 지난 6일치를 보여 준다 |
| MY | 브라우저에 저장한 작품 |

## 매일 자동 갱신

`.github/workflows/refresh.yml` 이 매일 새벽 4시(한국 시간)에 수집을 돌리고, `catalog.json` 이나 `today.json` 이 바뀌면 커밋한다.
그 커밋을 Vercel 이 받아 다시 배포한다. TMDB 키는 레포의 Actions 비밀 값 `TMDB_API_KEY` 에 있다.

- TODAY: 수집할 때마다 오늘과 내일(한국 날짜)의 영화·드라마·애니·다큐 한 편씩을 정해 `public/data/today.json` 에 적는다. 한번 정한 날은 그 작품이 그 분류에 남아 있는 한 바꾸지 않고, 지난 7일치와 내일 것만 남긴다.
- 직접 돌리기: `gh workflow run refresh.yml -R juyeon120/hate-trash`
- 작품 수가 지난 결과보다 15% 넘게 줄면 저장하지 않고 실패한다 (수집 오류로 무더기로 빠지는 것을 막는다). 기준을 바꿔서 줄어든 것이면 `npm run data -- --force`.
- 평론가 점수 조회 결과는 Actions 캐시로 이어 쓰고, 캐시가 없으면 `data/seed/` 의 사본에서 시작한다.
- 애니메이션 평론 자료는 자동 갱신에서 다시 만들지 않고, 레포에 있는 `data/anime-critics.json` 을 읽기만 한다.

## 구조

| 경로 | 내용 |
|---|---|
| `curation.config.json` | 가중치, 최소 점수, 무조건 봐야 할 작품 기준, 서비스 이름 |
| `scripts/build-data.mjs` | 수집 순서 전체. `lib/tmdb.mjs` 카탈로그, `lib/critics.mjs` 평론가 점수, `lib/leedongjin.mjs` 이동진 평점, `lib/score.mjs` 종합 점수 |
| `scripts/build-anime.mjs` | 애니메이션 평론 자료를 카탈로그와 잇는다 |
| `scripts/push.mjs`, `scripts/serve.mjs` | GitHub 에 올리기, 로컬 미리보기 |
| `data/raw/` | 원본 자료 (기사에서 옮긴 이동진 별점, 애니메이션 수상작 목록). 덮어쓰지 않는다 |
| `data/*.json` | 직접 관리하는 자료와 `npm run anime` 의 결과 |
| `data/seed/` | 자동 갱신이 처음 돌 때 쓰는 조회 결과 사본 |
| `data/cache/` | 조회 결과 보관, 실행 결과 요약 `report.json`. 레포에 올리지 않는다 |
| `public/` | 사이트 (빌드 없는 정적 파일). 화면에 쓰는 데이터는 `data/catalog.json` 과 `data/today.json` 이 전부 |

## 데이터 출처와 조건

- TMDB API: 비상업용 무료. 사이트에 TMDB, JustWatch 출처 표기 필수 (`public/credits.html`).
- 메타크리틱·로튼토마토 점수: Wikidata, 영문 위키백과에 기록된 값.
- 이동진 평점: 공개 기사에 실린 것만. 왓챠피디아는 약관상 자동 수집을 금지해 쓰지 않는다.
- 애니메이션 수상작: 일본어 위키백과의 목록. 베스트 목록은 각 매체의 공개 기사에서 제목과 순위만 옮겼다. IGN 목록은 원문 대신 그것을 옮겨 실은 기사 두 곳에서 확인했다.
