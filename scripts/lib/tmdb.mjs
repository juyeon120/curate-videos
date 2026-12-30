import { fetchJson, pool } from './util.mjs';

const BASE = 'https://api.themoviedb.org/3';
const GENRE_KO = {
  10759: '액션·모험',
  10762: '키즈',
  10763: '뉴스',
  10764: '리얼리티',
  10765: 'SF·판타지',
  10766: '연속극',
  10767: '토크쇼',
  10768: '전쟁·정치',
};

/** key 는 v3 API 키 또는 v4 읽기 토큰(eyJ...) 어느 쪽이든 된다. */
export function makeTmdb(key) {
  const bearer = key.startsWith('eyJ');
  const headers = bearer ? { Authorization: `Bearer ${key}`, Accept: 'application/json' } : { Accept: 'application/json' };

  async function get(p, params = {}) {
    const u = new URL(BASE + p);
    for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
    if (!bearer) u.searchParams.set('api_key', key);
    return fetchJson(u, { headers });
  }

  /** 한국에서 제공되는 서비스 목록에서 이름으로 서비스 ID를 찾는다. */
  async function resolveProviders(region, wanted) {
    const [m, t] = await Promise.all(
      ['movie', 'tv'].map((type) => get(`/watch/providers/${type}`, { watch_region: region, language: 'ko-KR' })),
    );
    const all = new Map();
    for (const p of [...m.results, ...t.results]) all.set(p.provider_id, p);
    const out = {};
    for (const [k, w] of Object.entries(wanted)) {
      const re = new RegExp(w.match, 'i');
      const hits = [...all.values()].filter((p) => re.test(p.provider_name));
      hits.sort((a, b) => a.provider_name.length - b.provider_name.length);
      out[k] = {
        label: w.label,
        ids: hits.map((p) => p.provider_id),
        names: hits.map((p) => p.provider_name),
        logo: hits[0]?.logo_path || null,
      };
    }
    return out;
  }

  /**
   * 한 서비스의 카탈로그를 끝까지 가져온다.
   * TMDB 는 한 조건에 500페이지까지만 주므로, 넘으면 날짜 구간을 반으로 나눠 다시 묻는다.
   */
  async function discoverAll(type, providerIds, region) {
    const dateKey = type === 'movie' ? 'primary_release_date' : 'first_air_date';
    const base = {
      watch_region: region,
      with_watch_providers: providerIds.join('|'),
      with_watch_monetization_types: 'flatrate|free|ads',
      language: 'ko-KR',
      include_adult: 'false',
      sort_by: `${dateKey}.desc`,
    };
    const seen = new Map();
    const day = 864e5;
    const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

    async function range(from, to) {
      const params = { ...base };
      if (from) params[`${dateKey}.gte`] = from;
      if (to) params[`${dateKey}.lte`] = to;
      const first = await get(`/discover/${type}`, { ...params, page: 1 });
      if (first.total_pages > 500) {
        const a = Date.parse(from || '1880-01-01');
        const b = Date.parse(to || iso(Date.now() + 3 * 365 * day));
        if (b - a >= 2 * day) {
          const mid = a + Math.floor((b - a) / 2 / day) * day;
          await range(iso(a), iso(mid));
          await range(iso(mid + day), iso(b));
          return;
        }
      }
      for (const r of first.results) seen.set(r.id, r);
      const pages = [];
      for (let p = 2; p <= Math.min(first.total_pages, 500); p++) pages.push(p);
      const rest = await pool(pages, 8, (p) => get(`/discover/${type}`, { ...params, page: p }));
      for (const r of rest) for (const x of r.results) seen.set(x.id, x);
    }

    await range(null, null);
    return [...seen.values()];
  }

  async function genres() {
    const [m, t] = await Promise.all(['movie', 'tv'].map((type) => get(`/genre/${type}/list`, { language: 'ko' })));
    const out = {};
    for (const g of [...m.genres, ...t.genres]) out[g.id] = g.name;
    // TMDB 가 시리즈 장르 일부를 한국어로 주지 않아 직접 옮긴다
    return { ...out, ...GENRE_KO };
  }

  /** 상세 창에 쓸 정보: 길이, 감독, 출연, 예고편. */
  async function details(type, id) {
    const d = await get(`/${type}/${id}`, {
      language: 'ko-KR',
      append_to_response: 'credits,videos',
      include_video_language: 'ko,en,null',
    });
    const vids = (d.videos?.results || []).filter((v) => v.site === 'YouTube');
    const rank = (v) => (v.type === 'Trailer' ? 0 : v.type === 'Teaser' ? 1 : 2) * 10 + (v.iso_639_1 === 'ko' ? 0 : 1) * 2 + (v.official ? 0 : 1);
    vids.sort((a, b) => rank(a) - rank(b));
    const directors =
      type === 'movie'
        ? (d.credits?.crew || []).filter((c) => c.job === 'Director').map((c) => c.name)
        : (d.created_by || []).map((c) => c.name);
    return {
      min: type === 'movie' ? d.runtime || null : null,
      se: type === 'tv' ? d.number_of_seasons || null : null,
      ep: type === 'tv' ? d.number_of_episodes || null : null,
      dir: directors.slice(0, 3),
      cast: (d.credits?.cast || []).slice(0, 6).map((c) => c.name),
      yt: vids[0] && vids[0].type !== 'Featurette' ? vids[0].key : null,
    };
  }

  return { get, resolveProviders, discoverAll, genres, details };
}
