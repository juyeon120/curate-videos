// 애니메이션 시리즈용 평론 자료를 모아 data/anime-critics.json 을 만든다. 실행: npm run anime
// 일본 TV 애니메이션은 메타크리틱·로튼토마토 점수가 거의 없어서, 심사위원 상과 평론 매체의 베스트 목록을 점수로 바꿔 쓴다.
// 이용자 평점과 팬 투표(애니메 팬상, 독자 투표 등)는 넣지 않는다.
//
// 자료
//  - data/raw/anime/jawiki-*.wiki.txt : 일본어 위키백과의 수상작 목록 (문화청 미디어예술제, 애니메이션 고베, 도쿄 애니메 어워드)
//  - data/anime-lists.json            : 평론 매체의 베스트 목록 (직접 옮겨 적은 것)
//  - data/anime-aliases.json          : 제목이 자동으로 이어지지 않는 작품을 직접 이어 준 것 { "목록의 제목": TMDB 번호 | null }
// 세 서비스의 카탈로그(data/cache/discover.json)에 있는 애니메이션 시리즈만 남긴다. `npm run data` 를 먼저 돌려야 한다.
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT, loadEnv, readJson, writeJson, fetchJson, JsonCache, norm, log, sleep } from './lib/util.mjs';

// 100점 기준 환산값. 한 작품에 여럿이면 가장 높은 값에 나머지 하나당 2점(최대 6점)을 더한다.
// 같은 상을 시즌마다 받았거나 같은 목록에 두 번 나와도 한 번으로 센다. 80 이상이면 이것 하나만으로 최소 점수 75를 넘는다.
export const VALUES = {
  jmaf: { grand: 95, excellence: 90, newface: 86, social: 86, selection: 80 }, // 문화청 미디어예술제 (심사위원)
  kobe: { tv: 88 }, // 애니메이션 고베 작품상 TV 부문 (심사위원)
  taaf: { grand: 82, excellence: 76 }, // 도쿄 애니메 어워드 TV 부문 (업계 선정이라 낮게 잡는다. 팬상은 제외)
  alltime: (r) => (r == null ? 86 : r <= 10 ? 93 : 90),
  decade: (r) => (r == null ? 80 : r <= 10 ? 90 : 86),
  year: (r) => (r == null ? 76 : r === 1 ? 88 : r <= 5 ? 85 : r <= 10 ? 82 : 78),
};

const raw = (name) => fs.readFile(path.join(ROOT, 'data', 'raw', 'anime', `jawiki-${name}.wiki.txt`), 'utf8');

/** 위키 문법의 한 칸에서 작품 제목 후보를 뽑는다. [[문서|표시]] 는 표시와 문서 이름 둘 다 후보다. */
function titlesOf(cell) {
  const out = [];
  const s = cell.replace(/<ref[^>]*>.*?<\/ref>|<ref[^>]*\/>/g, '').replace(/'''/g, '');
  const links = [...s.matchAll(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g)];
  if (links.length) {
    const [, target, shown] = links[0];
    const base = target.replace(/#.*$/, '').replace(/\s*[（(][^（()）]*[）)]\s*$/, '');
    out.push(shown || base, base);
  } else {
    out.push(s.replace(/[（(][^（()）]*[）)]\s*$/, '').trim());
  }
  return [...new Set(out.map((t) => t.trim()).filter(Boolean))];
}

function parseJmaf(text) {
  const out = [];
  const section = (from, to) => text.slice(text.indexOf(from), to ? text.indexOf(to) : undefined);
  // 대상·우수상, 신인상: 표. 제목 줄 다음 줄이 분류다.
  for (const [from, to, level] of [['== 大賞・優秀賞 ==', '== 新人賞 ==', null], ['== 新人賞 ==', '== ソーシャル・インパクト賞 ==', 'newface']]) {
    const lines = section(from, to).split('\n');
    let year = null;
    let grand = false;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i].trim();
      const y = l.match(/^!(?:rowspan="\d+"\s*\|)?\s*((?:19|20)\d\d)\s*$/);
      if (y) year = Number(y[1]);
      if (l.startsWith('|-')) grand = /FAEB86/i.test(l);
      if (/^\|[^-}]/.test(l) && /^\|\s*テレビアニメーション/.test((lines[i + 1] || '').trim())) {
        out.push({ src: 'jmaf', level: level || (grand ? 'grand' : 'excellence'), year, titles: titlesOf(l.slice(1)) });
      }
    }
  }
  // 소셜 임팩트상: 목록. 제목 줄 다음 줄이 분류다.
  {
    const lines = section('== ソーシャル・インパクト賞 ==', '== 審査委員会推薦作品 ==').split('\n');
    let n = null;
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/第(\d+)回/);
      if (m) n = Number(m[1]);
      if (/^\*\*[^*]/.test(lines[i]) && /テレビアニメーション/.test(lines[i + 1] || '')) {
        out.push({ src: 'jmaf', level: 'social', year: n ? 1996 + n : null, titles: titlesOf(lines[i].replace(/^\*+/, '')) });
      }
    }
  }
  // 심사위원회 추천작: 해마다 "장편(극장, TV, OVA)" 줄에 쉼표로 나열. 극장판도 섞여 있지만 시리즈 카탈로그와 맞춰 보면서 걸러진다.
  {
    const lines = section('== 審査委員会推薦作品 ==', '== 脚注 ==').split('\n');
    let year = null;
    let longForm = false;
    for (const l of lines) {
      const y = l.match(/^===\s*第\d+回（((?:19|20)\d\d)年）/);
      if (y) year = Number(y[1]);
      if (/^\*[^*]/.test(l)) longForm = /長編|テレビ|TV/.test(l);
      if (longForm && /^\*\*/.test(l)) {
        for (const cell of l.replace(/^\*+/, '').split('、')) if (cell.trim()) out.push({ src: 'jmaf', level: 'selection', year, titles: titlesOf(cell) });
      }
    }
  }
  return out;
}

function parseKobe(text) {
  const sec = text.slice(text.indexOf('=== 作品賞・テレビ部門 ==='), text.indexOf('=== 作品賞・パッケージ部門 ==='));
  const out = [];
  const lines = sec.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^!第(\d+)回/);
    if (m && lines[i + 1]?.startsWith('|')) out.push({ src: 'kobe', level: 'tv', year: 1995 + Number(m[1]), titles: titlesOf(lines[i + 1].slice(1)) });
  }
  return out;
}

function parseTaaf(text) {
  const sec = text.slice(text.indexOf('== 各年度 =='), text.indexOf('== 関連項目 =='));
  // 해마다 목록의 모양이 다르다 ("優秀賞 > テレビ部門：", "テレビ部門 > グランプリ：", "作品賞 > TVシリーズ部門：").
  // 그래서 줄의 깊이로 윗줄 제목들을 따라가며, 그 경로에 TV 부문이 있는 줄만 받는다.
  const out = [];
  let year = null;
  let stack = [];
  for (const l of sec.split('\n')) {
    const y = l.match(/^===\s*((?:19|20)\d\d)年\s*===/);
    if (y) {
      year = Number(y[1]);
      stack = [];
      continue;
    }
    const depth = (l.match(/^\*+/) || [''])[0].length;
    if (!depth) continue;
    const label = l.slice(depth).replace(/<ref.*$/, '').split(/[：:]/)[0].trim();
    stack = stack.slice(0, depth - 1);
    stack[depth - 1] = label;
    const trail = stack.filter(Boolean).join(' > ');
    if (/ファン賞|個人賞|公募|コンペティション|功労/.test(trail)) continue;
    const names = [...l.matchAll(/『([^』]+)』/g)].map((m) => m[1]);
    const isTv = /テレビ部門|TVシリーズ部門/.test(trail);
    const isTop = depth === 1 && /^アニメーション\s*オブ\s*ザ\s*イヤー$/.test(label);
    if (!names.length || (!isTv && !isTop)) continue;
    const level = /優秀/.test(trail) ? 'excellence' : 'grand';
    for (const n of names) out.push({ src: 'taaf', level, year, titles: titlesOf(n) });
  }
  return out;
}

// ── 카탈로그와 잇기 ─────────────────────────────────
const cfg = await readJson('curation.config.json');
const discover = await new JsonCache('discover').load();
const catalog = new Map(); // tmdb id → 애니메이션 시리즈
for (const pk of Object.keys(cfg.providers)) {
  for (const x of discover.get(`${cfg.region}:${pk}:tv`) || []) if (x.g.includes(16) && !x.g.includes(99)) catalog.set(x.tmdb, x);
}
if (!catalog.size) {
  console.error('카탈로그 보관 파일이 없습니다. npm run data 를 먼저 실행하세요.');
  process.exit(1);
}
const byOrig = new Map();
for (const x of catalog.values()) {
  for (const k of new Set([norm(x.orig), norm(x.title)])) {
    if (!k) continue;
    if (!byOrig.has(k)) byOrig.set(k, []);
    byOrig.get(k).push(x);
  }
}
const aliases = await readJson('data/anime-aliases.json', {});
const honors = new Map(); // tmdb id → [{ src, level, year, v, as }]
const unmatched = [];
const add = (x, h) => {
  if (!honors.has(x.tmdb)) honors.set(x.tmdb, []);
  const list = honors.get(x.tmdb);
  const i = list.findIndex((o) => o.key === h.key);
  if (i < 0) list.push(h);
  else if (h.v > list[i].v) list[i] = h; // 같은 상·같은 목록은 가장 높은 것 하나만
};

// 일본어 제목(상): 원제가 정확히 같은 작품. 같은 제목이 여럿이면 수상 연도 이전에 나온 것 중 가장 가까운 것.
for (const a of [...parseJmaf(await raw('jmaf')), ...parseKobe(await raw('kobe')), ...parseTaaf(await raw('taaf'))]) {
  if (/^(劇場版|劇場アニメ|映画)/.test(a.titles[0])) continue; // 극장판에 준 상은 시리즈에 붙이지 않는다
  const h = { key: a.src, src: a.src, level: a.level, year: a.year, v: VALUES[a.src][a.level], as: a.titles[0] };
  const alias = a.titles.map((t) => aliases[t]).find((v) => v !== undefined);
  if (alias !== undefined) {
    if (alias && catalog.has(alias)) add(catalog.get(alias), h);
    continue;
  }
  let cands = [...new Set(a.titles.flatMap((t) => byOrig.get(norm(t)) || []))];
  if (a.year) cands = cands.filter((x) => !x.year || x.year <= a.year + 1).sort((p, q) => (q.year || 0) - (p.year || 0));
  if (cands.length) {
    add(cands[0], h);
    continue;
  }
  // 앞부분만 같은 작품(속편 표기 등)은 자동으로 잇지 않고, 직접 확인하도록 적어 둔다
  const n = norm(a.titles[0]);
  const near = n.length >= 4 ? [...catalog.values()].filter((x) => { const o = norm(x.orig); return o.length >= 4 && (o.startsWith(n) || n.startsWith(o)); }) : [];
  if (near.length) unmatched.push({ ...h, near: near.slice(0, 4).map((x) => `${x.tmdb} ${x.orig} (${x.year})`) });
}

// 영어 제목(평론 매체 목록): TMDB 검색의 첫 애니메이션 결과가 카탈로그에 있을 때만 잇는다.
const key = process.env.TMDB_API_KEY || (await loadEnv()).TMDB_API_KEY;
const search = await new JsonCache('anime-search').load();
const lists = await readJson('data/anime-lists.json', []);
for (const list of lists) {
  for (const e of list.entries) {
    const h = { key: `${list.id}`, src: list.id, level: e.r == null ? 'mention' : `#${e.r}`, year: list.year ?? null, v: VALUES[list.kind](e.r), as: e.t };
    if (aliases[e.t] !== undefined) {
      if (aliases[e.t] && catalog.has(aliases[e.t])) add(catalog.get(aliases[e.t]), h);
      continue;
    }
    const q = e.q || e.t;
    let res = search.get(q, 60);
    if (res === undefined) {
      const u = new URL('https://api.themoviedb.org/3/search/tv');
      u.searchParams.set('query', q);
      u.searchParams.set('language', 'en-US');
      const headers = key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {};
      if (!key.startsWith('eyJ')) u.searchParams.set('api_key', key);
      res = (await fetchJson(u, { headers })).results.map((r) => ({ id: r.id, name: r.name, year: Number((r.first_air_date || '').slice(0, 4)) || null, g: r.genre_ids }));
      search.set(q, res);
      await sleep(60);
    }
    let anim = res.filter((r) => r.g.includes(16));
    if (e.y) anim = anim.filter((r) => r.year && Math.abs(r.year - e.y) <= 1);
    const top = anim[0];
    if (top && catalog.has(top.id)) add(catalog.get(top.id), { ...h, tmdbName: top.name });
    else unmatched.push({ ...h, near: top ? [`검색 첫 결과 ${top.id} ${top.name} (${top.year}) 는 세 서비스에 없음`] : ['검색 결과 없음'] });
  }
}
await search.save();

const items = {};
for (const [id, list] of [...honors].sort((a, b) => a[0] - b[0])) {
  list.sort((a, b) => b.v - a.v);
  const x = catalog.get(id);
  items[`tv:${id}`] = {
    title: x.title,
    orig: x.orig,
    year: x.year,
    value: Math.min(97, list[0].v + Math.min(6, 2 * (list.length - 1))),
    honors: list.map(({ key: _k, ...h }) => h),
  };
}
await writeJson('data/anime-critics.json', { items }, true);
await writeJson('data/cache/anime-unmatched.json', unmatched, true);
log(`애니메이션 평론 자료: ${Object.keys(items).length}편 (카탈로그의 애니메이션 시리즈 ${catalog.size}편 중). 직접 확인할 것 ${unmatched.length}건 → data/cache/anime-unmatched.json`);
