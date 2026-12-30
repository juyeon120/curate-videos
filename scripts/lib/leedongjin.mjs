// 이동진 평점: 공개 기사에 실린 것만 쓴다 (출처 주소를 함께 보관).
//  1) data/raw/wikitree-131015.html     2013년 7월까지의 평점 정리본 (10점 만점 → 별 5개로 환산)
//  2) data/raw/leedongjin-articles.json 그 뒤 기사에서 모은 별점
//  3) data/leedongjin-manual.json       직접 적어 넣는 별점 (가장 우선)
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT, norm, mainPart, readJson } from './util.mjs';

const SRC_2013 = 'https://www.wikitree.co.kr/articles/131015';

const decode = (s) =>
  s
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .trim();

/** 끝에 붙은 "(감독 이름)" 같은 구분 표시를 뗀다. */
function splitHint(title) {
  const m = title.match(/^(.*\S)\s*\(([^()]+)\)$/);
  return m ? { title: m[1], hint: m[2] } : { title, hint: null };
}

export function parse2013(html) {
  const out = [];
  let stars = null;
  for (const m of html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)) {
    const text = decode(m[1]);
    const band = text.match(/^(\d{1,2})\s*점\s*\(\s*[★☆]+\s*\)$/);
    if (band) {
      stars = Number(band[1]) / 2;
      continue;
    }
    if (stars == null) continue;
    // 대부분 "☆ 제목 - 한줄평" 이고, 드물게 구분자가 " : " 나 ". " 인 줄이 있다
    const e =
      text.match(/^[☆★]\s*(.+?)\s+-\s+(.*)$/) ||
      text.match(/^[☆★]\s*(.+)\s+:\s+(.*)$/) ||
      text.match(/^[☆★]\s*(.+?)\.\s+(.*)$/) ||
      text.match(/^[☆★]\s*(.+)$/);
    if (!e) continue;
    const { title, hint } = splitHint(e[1].trim());
    out.push({ title, hint, note: e[2]?.trim() || null, stars, kind: 'movie', maxYear: 2013, source: SRC_2013, date: '2013-07-31' });
  }
  return out;
}

export async function loadEntries() {
  const entries = [];
  try {
    entries.push(...parse2013(await fs.readFile(path.join(ROOT, 'data/raw/wikitree-131015.html'), 'utf8')));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const articles = [
    ...(await readJson('data/raw/leedongjin-articles.json', [])),
    ...(await readJson('data/raw/leedongjin-articles-2.json', [])),
  ];
  for (const a of articles) {
    if (!a.titleKo) continue;
    const { title, hint } = splitHint(a.titleKo);
    entries.push({
      title,
      orig: a.titleOrig || null,
      hint: hint || a.director || null,
      note: null,
      stars: typeof a.stars === 'number' ? a.stars : null,
      ranking: a.ranking || null,
      kind: a.kind || null,
      year: a.year || null,
      source: a.source,
      date: a.sourceDate || '',
    });
  }
  for (const a of await readJson('data/leedongjin-manual.json', [])) {
    if (!a.title && !a.tmdbId) continue;
    entries.push({
      title: a.title || '',
      tmdbId: a.tmdbId || null,
      note: a.note || null,
      stars: a.stars,
      kind: a.kind || null,
      year: a.year || null,
      source: a.source || null,
      date: '9999',
      manual: true,
    });
  }
  return entries;
}

/** 카탈로그 항목(type, tmdb, title, orig, year)에 평점을 붙인다. */
export function matchEntries(entries, items, looseOk = []) {
  // looseOk: 부제를 떼고 찾은 짝 가운데 맞다고 확인한 것. [{ title, id: "movie:123" }]
  const okPairs = new Set(looseOk.map((r) => `${r.title}|${r.id}`));
  const looseHits = [];
  const articleHits = [];
  const exact = new Map();
  const loose = new Map();
  const add = (map, key, it) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    if (!map.get(key).includes(it)) map.get(key).push(it);
  };
  const byId = new Map();
  for (const it of items) {
    byId.set(`${it.type}:${it.tmdb}`, it);
    add(exact, norm(it.title), it);
    add(exact, norm(it.orig), it);
    add(loose, norm(mainPart(it.title)), it);
  }

  const matched = new Map(); // item → entry
  const ambiguous = [];
  let hits = 0;

  for (const e of entries) {
    let cands;
    if (e.tmdbId && e.kind) {
      const it = byId.get(`${e.kind}:${e.tmdbId}`);
      cands = it ? [it] : [];
    } else {
      const ok = (it) =>
        (!e.kind || it.type === e.kind) &&
        (e.maxYear ? it.year != null && it.year <= e.maxYear : true) &&
        (e.year ? it.year == null || Math.abs(it.year - e.year) <= 1 : true);
      const keys = [norm(e.title), norm(e.orig)].filter(Boolean);
      cands = [...new Set(keys.flatMap((k) => exact.get(k) || []))].filter(ok);
      if (!cands.length) {
        // 부제를 뗀 제목으로 한 번 더 찾는다 ("판의 미로" → "판의 미로: 오필리아와 세 개의 열쇠")
        const alt = [norm(e.title), norm(mainPart(e.title))].filter(Boolean);
        cands = [...new Set(alt.flatMap((k) => [...(loose.get(k) || []), ...(exact.get(k) || [])]))].filter(ok);
        // 이렇게 찾은 짝은 틀리기 쉬워서 ("링컨" → "링컨: 뱀파이어 헌터"), 확인해 둔 것만 붙인다
        if (cands.length === 1) {
          const key = `${cands[0].type}:${cands[0].tmdb}`;
          const approved = okPairs.has(`${e.title}|${key}`);
          looseHits.push({ title: e.title, stars: e.stars, id: key, matched: `${cands[0].title} (${cands[0].year})`, approved });
          if (!approved) continue;
        }
      }
    }
    if (cands.length === 1 && e.source !== SRC_2013 && !e.manual) {
      articleHits.push(`${e.title} (${e.year ?? '연도 없음'}) ★${e.stars ?? '-'} → ${cands[0].title} (${cands[0].year})`);
    }
    if (!cands.length) continue;
    if (cands.length > 1) {
      ambiguous.push({ title: e.title, hint: e.hint, stars: e.stars, candidates: cands.map((c) => `${c.type}:${c.tmdb} ${c.title} (${c.year})`) });
      continue;
    }
    hits++;
    const it = cands[0];
    const prev = matched.get(it) || {};
    const next = { ...prev };
    // 별점은 가장 최근 출처를 따른다. 한줄평과 순위는 있는 것을 남긴다.
    if (e.stars != null && (prev.stars == null || (e.date || '') >= (prev.date || ''))) {
      next.stars = e.stars;
      next.source = e.source;
      next.date = e.date || '';
    }
    if (e.note) next.note = e.note;
    if (e.ranking) next.ranking = e.ranking;
    matched.set(it, next);
  }
  return { matched, ambiguous, looseHits, articleHits, total: entries.length, hits };
}
