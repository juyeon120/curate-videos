// 평론가 점수 수집. 관객·사용자 점수는 가져오지 않는다.
//  - Wikidata: TMDB ID 로 Metacritic 메타스코어, Rotten Tomatoes 평론가 지수를 찾는다.
//  - Wikipedia(영문): Wikidata 에 점수가 없을 때 본문의 평가 문장에서 읽는다.
import { fetchJson, UA } from './util.mjs';

const WD = 'https://query.wikidata.org/sparql';
const TMDB_PROP = { movie: 'P4947', tv: 'P4983' };
const METACRITIC = 'Q150248';
const ROTTEN = 'Q105584';

/** ids 의 Wikidata 정보를 한 번에 묻는다. 반환: Map(id → {enwiki, mc, rt, rtAvg}) */
export async function wikidataBatch(type, ids) {
  const values = ids.map((i) => `"${Number(i)}"`).join(' ');
  const query = `SELECT ?tmdb ?enwiki ?score ?by ?ml ?date WHERE {
  VALUES ?tmdb { ${values} }
  ?item wdt:${TMDB_PROP[type]} ?tmdb .
  OPTIONAL { ?a schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> ; schema:name ?enwiki . }
  OPTIONAL {
    ?item p:P444 ?s . ?s ps:P444 ?score ; pq:P447 ?by .
    FILTER(?by IN (wd:${METACRITIC}, wd:${ROTTEN}))
    OPTIONAL { ?s pq:P459 ?m . ?m rdfs:label ?ml . FILTER(LANG(?ml) = "en") }
    OPTIONAL { ?s pq:P585 ?date }
  }
}`;
  const j = await fetchJson(WD, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      Accept: 'application/sparql-results+json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'query=' + encodeURIComponent(query),
  });

  const raw = new Map();
  for (const b of j.results.bindings) {
    const id = b.tmdb.value;
    if (!raw.has(id)) raw.set(id, { enwiki: null, mc: [], rt: [], rtAvg: [] });
    const r = raw.get(id);
    if (b.enwiki) r.enwiki = b.enwiki.value;
    if (!b.score) continue;
    if (/audience|user/i.test(b.ml?.value || '')) continue; // 대중 평점은 버린다
    const s = b.score.value.trim();
    const date = b.date?.value || '';
    const by = b.by.value.split('/').pop();
    let m;
    if (by === METACRITIC && (m = s.match(/^(\d{1,3})(?:\s*\/\s*100)?$/))) r.mc.push({ v: Number(m[1]), date });
    else if (by === ROTTEN && (m = s.match(/^(\d{1,3})\s*%$/))) r.rt.push({ v: Number(m[1]), date });
    else if (by === ROTTEN && (m = s.match(/^(\d{1,2}(?:\.\d+)?)\s*\/\s*10$/))) r.rtAvg.push({ v: Number(m[1]), date });
  }

  const latest = (arr) => (arr.length ? arr.sort((a, b) => (a.date < b.date ? 1 : -1))[0].v : null);
  const out = new Map();
  for (const [id, r] of raw) out.set(id, { enwiki: r.enwiki, mc: latest(r.mc), rt: latest(r.rt), rtAvg: latest(r.rtAvg) });
  return out;
}

const inRange = (n, lo, hi) => Number.isFinite(n) && n >= lo && n <= hi;
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

/**
 * 영문 위키백과 본문에서 평론가 점수 문장을 읽는다.
 * 영화는 처음 나온 값, 시리즈는 시즌별 값의 평균을 쓴다.
 */
export function parseReception(text, type) {
  const sentences = text.split(/\n+|(?<=[.!?]["”']?)\s+(?=[A-Z"“])/);
  const rt = [];
  const rtAvg = [];
  const mc = [];
  for (const s of sentences) {
    if (/Rotten Tomatoes/.test(s) && !/audience score|Popcornmeter|audience rating/i.test(s)) {
      const p = s.match(/(\d{1,3})\s*%/);
      const a = s.match(/(\d{1,2}(?:\.\d+)?)\s*(?:\/|out of)\s*10(?![\d.])/);
      if (p && inRange(Number(p[1]), 0, 100)) rt.push(Number(p[1]));
      if (a && inRange(Number(a[1]), 0, 10)) rtAvg.push(Number(a[1]));
    }
    if (/Metacritic/.test(s) && !/user (score|rating)/i.test(s)) {
      const m = s.match(/(\d{1,3})\s*(?:\/|out of)\s*100(?![\d.])/);
      if (m && inRange(Number(m[1]), 0, 100)) mc.push(Number(m[1]));
    }
  }
  const pick = (a) => (a.length ? (type === 'tv' ? mean(a) : a[0]) : null);
  return { mc: r1(pick(mc)), rt: r1(pick(rt)), rtAvg: r1(pick(rtAvg)) };
}

const r1 = (n) => (n == null ? null : Math.round(n * 10) / 10);

/** 시리즈 문서의 시즌별 평가 표(Television critical response)에서 시즌 평균을 읽는다. */
export function parseSeasonTable(wikitext) {
  const grab = (name, re) =>
    [...wikitext.matchAll(new RegExp(`\\|\\s*${name}\\d*\\s*=\\s*${re}`, 'gi'))].map((m) => Number(m[1])).filter((n) => inRange(n, 0, 100));
  return { mc: r1(mean(grab('metacritic', '(\\d{1,3})\\b(?!\\s*%)'))), rt: r1(mean(grab('rotten_tomatoes', '(\\d{1,3})\\s*%'))) };
}

/** 위키 문법을 걷어 내고 문장만 남긴다. */
function stripWiki(wt) {
  let s = wt
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<ref[^>]*\/>/gi, '')
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '')
    .replace(/&nbsp;/g, ' ');
  for (let i = 0; i < 4; i++) s = s.replace(/\{\{[^{}]*\}\}/g, ' ');
  return s
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/'{2,}/g, '')
    .replace(/<[^>]+>/g, '');
}

/** 문서 원문(위키 문법)에서 평론가 점수를 읽는다. */
export function fromWikitext(wt, type) {
  const nums = (re, idx, lo, hi) => [...wt.matchAll(re)].map((m) => Number(m[idx])).filter((n) => inRange(n, lo, hi));
  const pick = (a) => (a.length ? r1(type === 'tv' ? mean(a) : a[0]) : null);
  // 점수를 틀로 적은 문서: {{Rotten Tomatoes prose|93|8.3/10|27}}, {{Metacritic film prose|88|7}}
  const rtRe = /\{\{\s*(?:Rotten Tomatoes prose|RT prose)\s*\|\s*(\d{1,3})\s*%?\s*\|\s*(\d{1,2}(?:\.\d+)?)?/gi;
  const mcRe = /\{\{\s*(?:Metacritic (?:film |TV |television )?prose|MC (?:film|TV))\s*\|\s*(\d{1,3})\b/gi;
  const s = parseReception(stripWiki(wt), type);
  const r = {
    mc: pick(nums(mcRe, 1, 0, 100)) ?? s.mc,
    rt: pick(nums(rtRe, 1, 0, 100)) ?? s.rt,
    rtAvg: pick(nums(rtRe, 2, 0, 10)) ?? s.rtAvg,
  };
  if (type === 'tv') {
    // 시즌별 표가 있으면 그 평균이 문장에서 읽은 값보다 정확하다
    const t = parseSeasonTable(wt);
    if (t.mc != null) r.mc = t.mc;
    if (t.rt != null) r.rt = t.rt;
  }
  return r.mc == null && r.rt == null && r.rtAvg == null ? null : r;
}

/**
 * 문서 여러 개(최대 50)를 한 번에 가져와 점수를 읽는다. 반환: Map(요청한 제목 → 점수 | null)
 * 위키백과는 요청 수를 제한하므로 한 편씩 묻지 않는다.
 */
export async function wikipediaBatch(titles, type) {
  const texts = new Map();
  const alias = new Map();
  let cont = {};
  for (let guard = 0; guard < 60; guard++) {
    const body = new URLSearchParams({
      action: 'query',
      format: 'json',
      formatversion: '2',
      prop: 'revisions',
      rvprop: 'content',
      rvslots: 'main',
      redirects: '1',
      maxlag: '5',
      titles: titles.join('|'),
      ...cont,
    });
    const j = await fetchJson('https://en.wikipedia.org/w/api.php', {
      method: 'POST',
      headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (j.error) throw new Error(`Wikipedia: ${j.error.code}`);
    for (const m of [...(j.query?.normalized || []), ...(j.query?.redirects || [])]) alias.set(m.from, m.to);
    for (const p of j.query?.pages || []) {
      const c = p.revisions?.[0]?.slots?.main?.content;
      if (c != null) texts.set(p.title, c);
    }
    if (!j.continue) break;
    cont = j.continue;
  }
  const out = new Map();
  for (const t of titles) {
    let k = t;
    for (let i = 0; i < 4 && alias.has(k); i++) k = alias.get(k);
    out.set(t, texts.has(k) ? fromWikitext(texts.get(k), type) : null);
  }
  return out;
}

export async function wikipediaCritics(title, type) {
  const u = new URL('https://en.wikipedia.org/w/api.php');
  u.search = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    prop: type === 'tv' ? 'extracts|revisions' : 'extracts',
    explaintext: '1',
    redirects: '1',
    titles: title,
    ...(type === 'tv' ? { rvprop: 'content', rvslots: 'main' } : {}),
  });
  const j = await fetchJson(u, { headers: { 'User-Agent': UA } });
  const page = j.query?.pages?.[0];
  if (!page || page.missing) return null;
  const r = parseReception(page.extract || '', type);
  if (type === 'tv') {
    // 시즌별 표가 있으면 그 평균이 문장에서 읽은 값보다 정확하다
    const t = parseSeasonTable(page.revisions?.[0]?.slots?.main?.content || '');
    if (t.mc != null) r.mc = t.mc;
    if (t.rt != null) r.rt = t.rt;
  }
  return r.mc == null && r.rt == null && r.rtAvg == null ? null : r;
}
