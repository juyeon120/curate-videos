// 세 서비스의 한국 카탈로그를 모으고, 평론가 점수가 있는 작품만 골라 public/data/catalog.json 을 만든다.
// 실행: npm run data   (.env.local 에 TMDB_API_KEY 필요)
import { loadEnv, readJson, writeJson, JsonCache, pool, log, sleep } from './lib/util.mjs';
import { makeTmdb } from './lib/tmdb.mjs';
import { wikidataBatch, wikipediaBatch } from './lib/critics.mjs';
import { loadEntries, matchEntries } from './lib/leedongjin.mjs';
import { criticScore, isMustWatch } from './lib/score.mjs';

const cfg = await readJson('curation.config.json');
const env = await loadEnv();
const key = env.TMDB_API_KEY || env.TMDB_READ_TOKEN;
if (!key) {
  console.error('TMDB 키가 없습니다. .env.local 의 TMDB_API_KEY= 뒤에 키를 붙여 넣고 다시 실행하세요.');
  process.exit(1);
}
const tmdb = makeTmdb(key);

// 1. 서비스 ID
const providers = await tmdb.resolveProviders(cfg.region, cfg.providers);
for (const [k, p] of Object.entries(providers)) log(`서비스 ${k}: ${p.names.join(', ') || '찾지 못함'} [${p.ids.join(',')}]`);

// 2. 카탈로그 전체 (서비스 × 영화/시리즈). 대중 평점과 인기도는 저장하지 않는다.
const discoverCache = await new JsonCache('discover').load();
const items = new Map();
const catalogCount = {};
for (const [pk, p] of Object.entries(providers)) {
  if (!p.ids.length) continue;
  for (const type of ['movie', 'tv']) {
    const ck = `${cfg.region}:${pk}:${type}`;
    let list = discoverCache.get(ck, 0.8);
    if (!list) {
      const raw = await tmdb.discoverAll(type, p.ids, cfg.region);
      list = raw.map((r) => ({
        type,
        tmdb: r.id,
        title: r.title || r.name || '',
        orig: r.original_title || r.original_name || '',
        year: Number((r.release_date || r.first_air_date || '').slice(0, 4)) || null,
        poster: r.poster_path || null,
        backdrop: r.backdrop_path || null,
        ov: r.overview || '',
        g: r.genre_ids || [],
        lang: r.original_language || null,
      }));
      discoverCache.set(ck, list);
      await discoverCache.save();
    }
    catalogCount[`${pk}:${type}`] = list.length;
    log(`카탈로그 ${pk} ${type}: ${list.length}편`);
    for (const x of list) {
      const id = `${type}:${x.tmdb}`;
      if (!items.has(id)) items.set(id, { ...x, p: [] });
      items.get(id).p.push(pk);
    }
  }
}
const all = [...items.values()];
log(`카탈로그 합계(중복 제거): ${all.length}편`);

// 3. Wikidata 에서 평론가 점수와 영문 위키백과 문서 이름
const wdCache = await new JsonCache('wikidata').load();
for (const type of ['movie', 'tv']) {
  const need = all.filter((x) => x.type === type && wdCache.get(`${type}:${x.tmdb}`, 14) === undefined);
  const batches = [];
  for (let i = 0; i < need.length; i += 250) batches.push(need.slice(i, i + 250));
  let done = 0;
  await pool(batches, 2, async (batch) => {
    try {
      const res = await wikidataBatch(type, batch.map((x) => x.tmdb));
      for (const x of batch) wdCache.set(`${type}:${x.tmdb}`, res.get(String(x.tmdb)) || null);
    } catch (e) {
      log(`Wikidata 묶음 실패 (다음 실행 때 다시 시도): ${e.message}`);
    }
    done += batch.length;
    if (batches.length > 1) log(`Wikidata ${type}: ${done}/${need.length}`);
    await wdCache.save();
  });
}

// 4. Wikidata 에 메타스코어가 없는 작품과 모든 시리즈는 위키백과 본문에서 읽는다
const wpCache = await new JsonCache('wikipedia').load();
const wpNeed = all.filter((x) => {
  const wd = wdCache.get(`${x.type}:${x.tmdb}`);
  return wd?.enwiki && (x.type === 'tv' || wd.mc == null) && wpCache.get(`${x.type}:${wd.enwiki}`, 30) === undefined;
});
log(`위키백과 확인 대상: ${wpNeed.length}편`);
// 위키백과는 요청 수를 제한한다. 50편씩 묶어 한 번에 하나씩만 보낸다.
let wpDone = 0;
for (const type of ['movie', 'tv']) {
  const titles = [...new Set(wpNeed.filter((x) => x.type === type).map((x) => wdCache.get(`${type}:${x.tmdb}`).enwiki))];
  for (let i = 0; i < titles.length; i += 50) {
    const batch = titles.slice(i, i + 50);
    try {
      for (const [title, r] of await wikipediaBatch(batch, type)) wpCache.set(`${type}:${title}`, r);
    } catch (e) {
      log(`위키백과 묶음 실패 (다음 실행 때 다시 시도): ${e.message}`);
    }
    wpDone += batch.length;
    if ((i / 50) % 10 === 9) {
      log(`위키백과: ${wpDone}/${wpNeed.length}`);
      await wpCache.save();
    }
    await sleep(250);
  }
}
await wpCache.save();

// 5. 이동진 평점 붙이기
const ldj = matchEntries(await loadEntries(), all, await readJson('data/leedongjin-loose-ok.json', []));
log(`이동진 평점: 수집 ${ldj.total}건 중 카탈로그와 일치 ${ldj.matched.size}편, 동명 작품이라 보류 ${ldj.ambiguous.length}건`);

// 6. 점수 계산. 평론가 점수가 하나도 없는 작품은 여기서 빠진다.
// 애니메이션 시리즈의 평론 자료 (심사위원 상, 평론 매체 베스트 목록). npm run anime 로 만든다.
const animeCritics = (await readJson('data/anime-critics.json', { items: {} })).items;
const stats = { catalog: all.length, withCritic: 0, curated: 0, byType: {}, byProvider: {}, catalogCount };
const curated = [];
for (const x of all) {
  const wd = wdCache.get(`${x.type}:${x.tmdb}`) || {};
  const wp = (wd.enwiki && wpCache.get(`${x.type}:${wd.enwiki}`)) || {};
  const l = ldj.matched.get(x);
  const c = {
    ldj: l?.stars ?? null,
    mc: wd.mc ?? wp.mc ?? null,
    rt: wd.rt ?? wp.rt ?? null,
    rtAvg: wd.rtAvg ?? wp.rtAvg ?? null,
    ani: animeCritics[`${x.type}:${x.tmdb}`]?.value ?? null,
  };
  // 시리즈의 평균 평점은 한 시즌 값만 잡히는 일이 많아, 시즌 평균을 낸 긍정 비율이 있으면 그쪽만 쓴다
  if (x.type === 'tv' && c.rt != null) c.rtAvg = null;
  let s = criticScore(c, cfg.weights, cfg.prior, cfg.priorWeight);
  if (s == null) continue;
  // 애니메이션 시리즈는 해외 평론가 점수가 로튼토마토 하나뿐인 작품이 대부분이라, 기준 점수 쪽으로 당기는 보정을 받으면
  // 100% 여도 최소 점수를 넘지 못한다. 출처가 로튼토마토뿐이고 긍정 비율이 animeSeries.minRt 이상이면 보정을 약하게 걸어 통과시킨다.
  // 보정을 아예 빼지 않는 것은, 출처가 둘인 작품보다 위로 올라가지 않게 하기 위해서다.
  const ar = cfg.animeSeries;
  const isAnimeSeries = x.type === 'tv' && x.g.includes(16) && !x.g.includes(99);
  if (ar && isAnimeSeries && c.ldj == null && c.mc == null && c.ani == null && c.rt != null && c.rt >= ar.minRt) {
    s = Math.max(cfg.minScore, criticScore(c, cfg.weights, cfg.prior, ar.priorWeight));
  }
  stats.withCritic++;
  if (s < cfg.minScore) continue;
  if (l?.note) c.ldjNote = l.note;
  if (l?.ranking) c.ldjRank = l.ranking;
  if (l?.source) c.ldjSrc = l.source;
  for (const k of Object.keys(c)) if (c[k] == null) delete c[k];
  curated.push({ ...x, s: Math.round(s * 10) / 10, c, must: isMustWatch(c, cfg.mustWatch) ? 1 : null });
}
stats.curated = curated.length;
log(`평론가 점수 있음 ${stats.withCritic}편 → ${cfg.minScore}점 이상 ${curated.length}편`);

// 7. 고른 작품만 상세 정보
const detailCache = await new JsonCache('details').load();
let dDone = 0;
await pool(curated, 8, async (x) => {
  const ck = `${x.type}:${x.tmdb}`;
  let d = detailCache.get(ck, 30);
  if (d === undefined) {
    try {
      d = await tmdb.details(x.type, x.tmdb);
      detailCache.set(ck, d);
    } catch (e) {
      log(`상세 실패 ${ck}: ${e.message}`);
      d = null;
    }
  }
  Object.assign(x, d || {});
  if (++dDone % 500 === 0) await detailCache.save();
});
await detailCache.save();

// 8. 내보내기
curated.sort((a, b) => b.s - a.s);
const out = {
  generatedAt: new Date().toISOString(),
  minScore: cfg.minScore,
  weights: cfg.weights,
  providers: Object.fromEntries(Object.entries(providers).map(([k, p]) => [k, { label: p.label, logo: p.logo }])),
  genres: await tmdb.genres(),
  items: curated.map((x) => {
    const o = { id: (x.type === 'movie' ? 'm' : 't') + x.tmdb, ...x };
    delete o.type;
    o.t = x.type;
    // 화면에는 종합 점수와 해외 평론가 점수만 보여 준다. 국내 평론가 평점은 계산에만 쓰고 내보내지 않는다.
    o.c = Object.fromEntries(Object.entries(x.c).filter(([k]) => ['mc', 'rt', 'rtAvg'].includes(k)));
    for (const k of Object.keys(o)) if (o[k] == null || (Array.isArray(o[k]) && !o[k].length && k !== 'g')) delete o[k];
    return o;
  }),
};
// 수집이 일부 실패하면 작품이 무더기로 빠진다. 지난 결과보다 크게 줄었으면 덮어쓰지 않는다.
const prev = await readJson('public/data/catalog.json', null);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
if (prev && prev.minScore === out.minScore && out.items.length < prev.items.length * 0.85 && !process.argv.includes('--force')) {
  console.error(`작품 수가 ${prev.items.length} → ${out.items.length} 로 크게 줄어 저장하지 않았습니다. 의도한 변화면 --force 를 붙여 다시 실행하세요.`);
  process.exit(1);
}
if (prev && same(prev.items, out.items) && same(prev.providers, out.providers) && same(prev.genres, out.genres)) {
  log('지난 결과와 같아 catalog.json 을 그대로 둡니다.');
} else {
  await writeJson('public/data/catalog.json', out);
}

// TODAY: 날마다 영화·드라마·애니·다큐를 한 편씩 고른다 (한국 날짜 기준).
// 자정에 바로 바뀌도록 오늘과 내일 것을 미리 정해 두고, 한번 정한 날은 다시 고르지 않는다. 기록은 7일치만 남긴다.
{
  const picks = (await readJson('public/data/today.json', { days: {} })).days;
  const kstDate = (offset = 0) => new Date(Date.now() + 9 * 3600e3 + offset * 864e5).toISOString().slice(0, 10);
  const isDoc = (x) => x.g.includes(99);
  const isAni = (x) => x.g.includes(16);
  const cats = {
    // 사이트의 분류와 같다: 애니메이션 영화는 영화, 애니메이션 시리즈만 애니
    movie: (x) => x.type === 'movie' && !isDoc(x),
    tv: (x) => x.type === 'tv' && !isDoc(x) && !isAni(x),
    anime: (x) => x.type === 'tv' && isAni(x) && !isDoc(x),
    doc: isDoc,
  };
  const idOf = (x) => (x.type === 'movie' ? 'm' : 't') + x.tmdb;
  // 후보: 그 분류의 "무조건 봐야 할 작품"이 30편 이상이면 그 안에서, 아니면 점수 상위 40편에서
  const poolOf = (k) => {
    const list = curated.filter(cats[k]);
    const must = list.filter((x) => x.must);
    return (must.length >= 30 ? must : list.slice(0, 40)).map(idOf);
  };
  const byId = new Map(curated.map((x) => [idOf(x), x]));
  const fits = (k, id) => byId.has(id) && cats[k](byId.get(id)); // 사이트에 남아 있고 그 분류에 맞는 작품인가
  for (const d of Object.keys(picks)) if (d < kstDate(-6)) delete picks[d];
  for (const d of [kstDate(0), kstDate(1)]) {
    const day = (picks[d] ||= {});
    for (const k of Object.keys(cats)) {
      if (day[k] && fits(k, day[k])) continue;
      const used = new Set(Object.values(picks).flatMap((v) => Object.values(v)));
      const pool = poolOf(k);
      const fresh = pool.filter((id) => !used.has(id)); // 남아 있는 기록과 겹치지 않게
      const from = fresh.length ? fresh : pool;
      if (from.length) day[k] = from[Math.floor(Math.random() * from.length)];
    }
  }
  const days = Object.fromEntries(Object.keys(picks).sort().map((d) => [d, picks[d]]));
  await writeJson('public/data/today.json', { days }, true);
  log(`TODAY ${kstDate(0)}: ${Object.values(days[kstDate(0)]).join(', ')}`);
}

for (const x of curated) {
  stats.byType[x.type] = (stats.byType[x.type] || 0) + 1;
  for (const p of x.p) stats.byProvider[p] = (stats.byProvider[p] || 0) + 1;
}
stats.docs = curated.filter((x) => x.g.includes(99)).length;
stats.animation = curated.filter((x) => x.g.includes(16)).length;
stats.withLeeDongjin = curated.filter((x) => x.c.ldj != null).length;
stats.mustWatch = curated.filter((x) => x.must).length;
await writeJson('data/cache/report.json', { ...stats, ldjAmbiguous: ldj.ambiguous, ldjLooseHits: ldj.looseHits, ldjArticleHits: ldj.articleHits }, true);
log('완료', JSON.stringify(stats));
