'use strict';
// 데이터는 public/data/catalog.json 한 파일에 전부 들어 있고, 화면은 스크롤하는 만큼 이어서 그린다.
const IMG = 'https://image.tmdb.org/t/p/';
const BACKDROP = IMG + (Math.min(screen.width, screen.height) <= 600 ? 'w780' : 'w1280'); // 휴대폰은 작은 배경 그림으로
const WATCH = {
  nfx: (t) => `https://www.netflix.com/search?q=${encodeURIComponent(t)}`,
  dsp: (t) => `https://www.disneyplus.com/ko-kr/search?q=${encodeURIComponent(t)}`,
  tvg: (t) => `https://www.tving.com/search?keyword=${encodeURIComponent(t)}`,
};
const DOC = 99;
const ANI = 16;
const CATS = {
  '/movie': { name: '영화', test: (x) => x.t === 'movie' && !x.g.includes(DOC) },
  // 애니메이션 영화는 영화에, 애니메이션 시리즈만 애니메이션에 넣는다. 드라마는 애니메이션과 다큐멘터리를 뺀 시리즈.
  '/tv': { name: '드라마', test: (x) => x.t === 'tv' && !x.g.includes(DOC) && !x.g.includes(ANI) },
  '/doc': { name: '다큐멘터리', test: (x) => x.g.includes(DOC) },
  '/anime': { name: '애니메이션', test: (x) => x.t === 'tv' && x.g.includes(ANI) && !x.g.includes(DOC) },
};

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

let DATA = null;
let TODAY = { days: {} };
let BY_ID = new Map();
let provSel = new Set(store.get('curation.prov', []));
let myList = new Set(store.get('curation.my', []));
let pageKey = null;
let io = null;
let openRow = null; // 무조건 봐야 할 작품을 펼쳐 둔 화면. 서비스를 바꿔 다시 그려도 펼친 채로 둔다
let modalPushed = false; // 상세 창을 이 화면에서 눌러 열었는지. 그러면 닫을 때 뒤로 가기로 닫는다

// ── 주소 ─────────────────────────────────
function route() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, q = ''] = raw.split('?');
  return { path: path || '/', q: new URLSearchParams(q) };
}
function href(path, params) {
  const q = new URLSearchParams(params);
  for (const [k, v] of [...q]) if (!v) q.delete(k);
  const s = q.toString();
  return '#' + path + (s ? '?' + s : '');
}
function titleHref(id) {
  const r = route();
  r.q.set('t', id);
  return href(r.path, r.q);
}

// ── 표시 도우미 ───────────────────────────
function visible() {
  if (!provSel.size) return DATA.items;
  return DATA.items.filter((x) => x.p.some((p) => provSel.has(p)));
}
function metaLine(x) {
  const parts = [x.year, x.t === 'tv' ? (x.se ? `시즌 ${x.se}개` : '시리즈') : x.min ? `${x.min}분` : '영화'];
  parts.push(x.p.map((p) => DATA.providers[p]?.label).filter(Boolean).join(' · '));
  return parts.filter(Boolean).join(' · ');
}
// 설명글을 문장이 끝나는 자리에서 두세 문장짜리 문단으로 나눈다. 원문에 줄바꿈이 있으면 그것도 지킨다.
function paragraphs(text) {
  const out = [];
  for (const block of text.split(/\n+/)) {
    // "J. 로버트" 같은 약자에서 끊지 않도록, 한글이나 닫는 부호 뒤의 마침표만 문장 끝으로 본다
    const sentences = block.trim().replace(/([가-힣)\]"'”’」』][.!?…]+["'”’」』)\]]*)\s+/g, '$1\n').split('\n').filter(Boolean);
    const paras = [];
    let cur = '';
    for (const s of sentences) {
      cur = cur ? `${cur} ${s}` : s;
      if (cur.length >= 80) {
        paras.push(cur);
        cur = '';
      }
    }
    if (cur && cur.length < 40 && paras.length) paras[paras.length - 1] += ' ' + cur;
    else if (cur) paras.push(cur);
    out.push(...paras);
  }
  return out.map((p) => `<p>${esc(p)}</p>`).join('');
}
function scoreBits(x) {
  const c = x.c;
  const bits = [`<span class="score-num">${Math.round(x.s)}<small>평론가</small></span>`];
  if (c.mc != null) bits.push(`<span>메타크리틱 ${Math.round(c.mc)}</span>`);
  if (c.rt != null) bits.push(`<span>로튼토마토 ${Math.round(c.rt)}%</span>`);
  else if (c.rtAvg != null) bits.push(`<span>로튼토마토 ${c.rtAvg}/10</span>`);
  return bits.join('');
}

// 무조건 봐야 할 작품은 전부 같은 급이라 순서를 날마다 섞는다 (같은 날에는 같은 순서).
function mustWatch(list) {
  let seed = Math.floor(Date.now() / 864e5);
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = list.filter((x) => x.must);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function card(x) {
  const a = document.createElement('a');
  a.className = 'card';
  a.href = titleHref(x.id);
  const img = x.poster
    ? `<img loading="lazy" decoding="async" src="${IMG}w342${x.poster}" alt="">`
    : `<span class="noimg">${esc(x.title)}</span>`;
  a.innerHTML = `<div class="poster">${img}<span class="badge${x.s >= 85 ? ' top' : ''}">${Math.round(x.s)}</span></div>
    <div class="cap"><span class="t">${esc(x.title)}</span><span class="m">${esc(metaLine(x))}</span></div>`;
  a.setAttribute('aria-label', `${x.title}, 평론가 점수 ${Math.round(x.s)}`);
  return a;
}

// TODAY: 날마다 영화·드라마·애니·다큐 한 편씩. 오늘부터 지난 6일까지, 최근 날짜가 위.
const PICK_KINDS = [['movie', '영화'], ['tv', '드라마'], ['anime', '애니'], ['doc', '다큐']];
function todaySections() {
  const kst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date()); // YYYY-MM-DD
  const label = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short' });
  const days = Object.keys(TODAY.days || {}).filter((d) => d <= kst).sort().reverse().slice(0, 7);
  const out = [];
  let pastTitled = false;
  for (const d of days) {
    const isToday = d === kst;
    const sec = document.createElement('section');
    sec.className = 'day' + (isToday ? ' now' : '');
    const when = label.format(new Date(d + 'T12:00:00+09:00'));
    sec.innerHTML = (isToday ? '<h2>오늘의 큐레이션!</h2>' : '') + `<p class="when">${esc(when)}</p><div class="picks"></div>`;
    const box = $('.picks', sec);
    for (const [k, name] of PICK_KINDS) {
      const x = BY_ID.get(TODAY.days[d][k]);
      if (!x) continue;
      const a = document.createElement('a');
      a.className = 'pick';
      a.href = titleHref(x.id);
      const art = x.backdrop ? `style="background-image:url('${IMG}w780${x.backdrop}')"` : '';
      a.innerHTML = `<div class="art" ${art}><span class="kind">${name}</span><span class="badge${x.s >= 85 ? ' top' : ''}">${Math.round(x.s)}</span></div>
        <div class="body"><span class="t">${esc(x.title)}</span><span class="m">${esc(metaLine(x))}</span></div>`;
      box.append(a);
    }
    if (!box.children.length) continue;
    if (!isToday && !pastTitled) {
      const h = document.createElement('h2');
      h.className = 'past-title';
      h.textContent = '지난 큐레이션!';
      out.push(h);
      pastTitled = true;
    }
    out.push(sec);
  }
  return out;
}

// 가로 줄: 끝에 가까워지면 다음 묶음을 이어 붙인다. 개수 제한 없음.
// expandable 이면 제목이 버튼이 되어, 누르면 전체가 격자로 펼쳐진다.
function makeRow(title, list, expandable = false) {
  if (list.length < 4) return null;
  const sec = document.createElement('section');
  sec.className = 'row';
  const head = `${esc(title)}<small>${list.length}편</small>`;
  sec.innerHTML = `<h2>${expandable ? `<button class="expand" aria-expanded="false">${head}<i aria-hidden="true"></i></button>` : head}</h2>
    <button class="arrow l" aria-label="이전">‹</button><div class="track"></div><button class="arrow r" aria-label="다음">›</button>`;
  const track = $('.track', sec);
  let n = 0;
  const more = (count = 16) => {
    const frag = document.createDocumentFragment();
    for (const x of list.slice(n, n + count)) frag.append(card(x));
    n = Math.min(n + count, list.length);
    track.append(frag);
  };
  const fill = () => {
    if (n < list.length && track.scrollLeft + track.clientWidth > track.scrollWidth - 900) {
      more();
      requestAnimationFrame(fill);
    }
  };
  more();
  track.addEventListener('scroll', fill, { passive: true });
  requestAnimationFrame(fill);
  $('.l', sec).onclick = () => track.scrollBy({ left: -track.clientWidth * 0.9, behavior: 'smooth' });
  $('.r', sec).onclick = () => track.scrollBy({ left: track.clientWidth * 0.9, behavior: 'smooth' });
  if (expandable) {
    const btn = $('.expand', sec);
    const setOpen = (open) => {
      openRow = open ? route().path : null;
      if (open) more(list.length);
      sec.classList.toggle('open', open);
      btn.setAttribute('aria-expanded', open);
      track.scrollLeft = 0;
    };
    btn.onclick = () => {
      const open = !sec.classList.contains('open');
      setOpen(open);
      // 한참 내려간 자리에서 접으면 엉뚱한 곳에 남으므로 이 줄의 처음으로 돌아온다
      if (!open && sec.getBoundingClientRect().top < 0) sec.scrollIntoView({ behavior: 'instant' });
    };
    if (openRow === route().path) setOpen(true);
  }
  return sec;
}

const SORTS = {
  score: { name: '평론가 점수순', fn: (a, b) => b.s - a.s },
  new: { name: '최신순', fn: (a, b) => (b.year || 0) - (a.year || 0) || b.s - a.s },
};

// 격자: 바닥에 닿으면 다음 묶음. 끝까지 내려가면 전부 나온다.
function makeGrid(title, list) {
  const wrap = document.createElement('section');
  const sortKey = store.get('curation.sort', 'score');
  wrap.innerHTML = `<div class="grid-head"><h2>${esc(title)}<small>${list.length}편</small></h2>
    <select aria-label="정렬">${Object.entries(SORTS).map(([k, s]) => `<option value="${k}"${k === sortKey ? ' selected' : ''}>${s.name}</option>`).join('')}</select></div>
    <div class="grid"></div><div class="sentinel"></div>`;
  const grid = $('.grid', wrap);
  const sentinel = $('.sentinel', wrap);
  let sorted = [];
  let n = 0;
  const more = () => {
    const frag = document.createDocumentFragment();
    for (const x of sorted.slice(n, n + 60)) frag.append(card(x));
    n = Math.min(n + 60, sorted.length);
    grid.append(frag);
  };
  const reset = (key) => {
    sorted = [...list].sort((SORTS[key] || SORTS.score).fn);
    n = 0;
    grid.textContent = '';
    more();
  };
  $('select', wrap).onchange = (e) => {
    store.set('curation.sort', e.target.value);
    reset(e.target.value);
  };
  reset(sortKey);
  io?.disconnect();
  io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && n < sorted.length && more(), { rootMargin: '900px' });
  io.observe(sentinel);
  if (!list.length) grid.outerHTML = '<p class="status">해당하는 작품이 없습니다.</p>';
  return wrap;
}

function hero(pool) {
  const cands = pool.filter((x) => x.backdrop && x.ov).slice(0, 30);
  if (!cands.length) return null;
  const day = Math.floor(Date.now() / 864e5);
  const x = cands[day % cands.length];
  const sec = document.createElement('section');
  sec.className = 'hero';
  sec.innerHTML = `<div class="hero-bg" style="background-image:url('${BACKDROP}${x.backdrop}')"></div>
    <div class="hero-info">
      <div class="hero-kicker">${esc(metaLine(x))}</div>
      <h1>${esc(x.title)}</h1>
      <div class="scores">${scoreBits(x)}</div>
      <div class="ov">${paragraphs(x.ov)}</div>
      <div class="btns"><a class="btn primary" href="${titleHref(x.id)}">상세 정보</a></div>
    </div>`;
  return sec;
}

// ── 화면 ─────────────────────────────────
function renderPage() {
  const { path, q } = route();
  const app = $('#app');
  app.textContent = '';
  if (openRow !== path) openRow = null;
  io?.disconnect();
  for (const a of document.querySelectorAll('#nav a')) {
    const on = a.dataset.path === path;
    a.classList.toggle('on', on);
    if (on) a.parentNode.scrollLeft = a.offsetLeft - a.parentNode.clientWidth / 2;
  }
  const items = visible();
  const rows = document.createElement('div');
  rows.className = 'rows';
  const add = (el) => el && rows.append(el);
  const provName = (p) => DATA.providers[p]?.label || p;

  if (path === '/today') {
    rows.classList.add('plain');
    for (const sec of todaySections()) rows.append(sec);
    if (!rows.children.length) rows.innerHTML = '<p class="status">아직 오늘의 큐레이션이 없습니다.</p>';
  } else if (path === '/search') {
    const term = (q.get('q') || '').trim().toLowerCase();
    const hit = items.filter((x) => [x.title, x.orig, ...(x.dir || []), ...(x.cast || [])].some((s) => s && s.toLowerCase().includes(term)));
    rows.classList.add('plain');
    add(makeGrid(`"${q.get('q') || ''}" 검색 결과`, hit));
  } else if (path === '/my') {
    rows.classList.add('plain');
    add(makeGrid('MY', DATA.items.filter((x) => myList.has(x.id))));
  } else if (CATS[path]) {
    const cat = CATS[path];
    const list = items.filter(cat.test);
    const h = hero(list);
    if (h) app.append(h);
    else rows.classList.add('plain');
    add(makeRow('무조건 봐야 할 작품', mustWatch(list), true));
    add(makeRow(`${cat.name} 평론가 점수 최상위`, list.slice(0, 60)));
    const counts = new Map();
    for (const x of list) for (const g of x.g) if (g !== DOC && g !== ANI) counts.set(g, (counts.get(g) || 0) + 1);
    for (const [g] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 8)) add(makeRow(DATA.genres[g] || '기타', list.filter((x) => x.g.includes(g))));
    add(makeGrid(`${cat.name} 전체`, list));
  } else {
    const h = hero(items);
    if (h) app.append(h);
    else rows.classList.add('plain');
    add(makeRow('무조건 봐야 할 작품', mustWatch(items), true));
    add(makeRow('평론가 점수 최상위', items.slice(0, 80)));
    for (const p of Object.keys(DATA.providers)) add(makeRow(provName(p), items.filter((x) => x.p.includes(p))));
    add(makeRow('드라마', items.filter(CATS['/tv'].test)));
    add(makeRow('다큐멘터리', items.filter(CATS['/doc'].test)));
    add(makeRow('애니메이션', items.filter(CATS['/anime'].test)));
    add(makeRow('한국 작품', items.filter((x) => x.lang === 'ko')));
    add(makeGrid('전체', items));
  }
  app.append(rows);
  if (!rows.children.length) app.innerHTML = '<p class="status">선택한 서비스에 해당하는 작품이 없습니다.</p>';
}

function renderModal() {
  const id = route().q.get('t');
  const modal = $('#modal');
  const x = id && BY_ID.get(id);
  if (!x) {
    modal.hidden = true;
    document.body.style.overflow = '';
    return;
  }
  const c = x.c;
  const lines = [];
  if (c.mc != null) lines.push(`<div class="line"><dt>메타크리틱</dt><dd>${Math.round(c.mc)} / 100</dd></div>`);
  if (c.rt != null || c.rtAvg != null) {
    const parts = [c.rt != null ? `평론가 긍정 ${Math.round(c.rt)}%` : '', c.rtAvg != null ? `평균 ${c.rtAvg} / 10` : ''].filter(Boolean);
    lines.push(`<div class="line"><dt>로튼토마토</dt><dd>${parts.map((s) => `<span>${s}</span>`).join(' · ')}</dd></div>`);
  }
  const genres = x.g.map((g) => DATA.genres[g]).filter(Boolean).join(', ');
  const watch = x.p
    .map((p) => {
      const pr = DATA.providers[p];
      const logo = pr?.logo ? `<img src="${IMG}w92${pr.logo}" alt="">` : '';
      return `<a class="btn small" href="${WATCH[p]?.(x.title) || '#'}" target="_blank" rel="noopener">${logo}${esc(pr?.label || p)}에서 찾기</a>`;
    })
    .join('');
  const tmdbUrl = `https://www.themoviedb.org/${x.t}/${x.tmdb}`;
  const inMy = myList.has(x.id);
  $('#modal-body').innerHTML = `
    <div class="m-art" ${x.backdrop ? `style="background-image:url('${BACKDROP}${x.backdrop}')"` : ''}><h2 id="modal-title">${esc(x.title)}</h2></div>
    <div class="m-main">
      <p class="m-meta">${esc([x.orig && x.orig !== x.title ? x.orig : '', metaLine(x), genres].filter(Boolean).join(' · '))}</p>
      <div class="btns">
        <button class="btn small" id="my-btn" aria-pressed="${inMy}">${inMy ? '✓ MY' : '＋ MY'}</button>
        ${x.yt ? `<a class="btn small" href="https://www.youtube.com/watch?v=${esc(x.yt)}" target="_blank" rel="noopener">▶ 예고편</a>` : ''}
      </div>
      <div class="critic">
        <div class="critic-head"><span class="score-num">${x.s.toFixed(1)}<small>평론가 종합</small></span></div>
        ${lines.length ? `<dl>${lines.join('')}</dl>` : ''}
      </div>
      ${x.ov ? `<div class="m-ov">${paragraphs(x.ov)}</div>` : ''}
      ${x.dir?.length ? `<p class="m-people"><b>${x.t === 'tv' ? '크리에이터' : '감독'}</b> ${esc(x.dir.join(', '))}</p>` : ''}
      ${x.cast?.length ? `<p class="m-people"><b>출연</b> ${esc(x.cast.join(', '))}</p>` : ''}
      <div class="watch">${watch}</div>
      <p class="fineprint">시청 가능 정보는 JustWatch 제공이며 실제와 다를 수 있습니다. <a href="${tmdbUrl}/watch?locale=KR" target="_blank" rel="noopener">TMDB에서 바로가기 링크 보기</a></p>
    </div>`;
  $('#my-btn').onclick = () => {
    myList.has(x.id) ? myList.delete(x.id) : myList.add(x.id);
    store.set('curation.my', [...myList]);
    renderModal();
    if (route().path === '/my') renderPage();
  };
  if (modal.hidden) {
    modal.hidden = false;
    modal.scrollTop = 0;
    document.body.style.overflow = 'hidden';
    $('.modal-box').focus();
  }
}

function closeModal() {
  if (modalPushed) return history.back(); // 새 기록을 쌓으면 휴대폰의 뒤로 가기가 닫은 창을 다시 연다
  const r = route();
  r.q.delete('t');
  location.hash = href(r.path, r.q);
}

function onRoute() {
  const r = route();
  const q = new URLSearchParams(r.q);
  q.delete('t');
  const key = r.path + '?' + q + '|' + [...provSel].sort();
  if (!r.q.get('t')) modalPushed = false;
  else if ($('#modal').hidden) modalPushed = key === pageKey;
  if (key !== pageKey) {
    pageKey = key;
    renderPage();
    if (!r.q.get('t')) window.scrollTo(0, 0);
  }
  renderModal();
}

function renderChips() {
  const box = $('#providers');
  box.innerHTML = Object.entries(DATA.providers)
    .map(([k, p]) => `<button class="chip${provSel.has(k) ? ' on' : ''}" data-p="${k}" aria-pressed="${provSel.has(k)}">${esc(p.label)}</button>`)
    .join('');
  box.onclick = (e) => {
    const k = e.target.closest('[data-p]')?.dataset.p;
    if (!k) return;
    provSel.has(k) ? provSel.delete(k) : provSel.add(k);
    store.set('curation.prov', [...provSel]);
    renderChips();
    onRoute();
  };
}

async function start() {
  try {
    const res = await fetch('data/catalog.json');
    if (!res.ok) throw new Error(res.status);
    DATA = await res.json();
  } catch {
    $('#app').innerHTML = '<p class="status">아직 데이터가 없습니다. <code>npm run data</code> 를 먼저 실행하세요.</p>';
    return;
  }
  BY_ID = new Map(DATA.items.map((x) => [x.id, x]));
  TODAY = await fetch('data/today.json').then((r) => (r.ok ? r.json() : { days: {} })).catch(() => ({ days: {} }));
  provSel = new Set([...provSel].filter((p) => DATA.providers[p]));
  $('#updated').textContent = `데이터 갱신 ${DATA.generatedAt.slice(0, 10)} · ${DATA.items.length}편`;
  renderChips();

  const search = $('#search');
  if (route().path === '/search') search.value = route().q.get('q') || '';
  let timer;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const v = search.value.trim();
      const to = v ? href('/search', { q: v }) : '#/';
      // 글자를 칠 때마다 방문 기록이 쌓이지 않게, 검색 중에는 주소만 바꾼다
      if (route().path === '/search') location.replace(to);
      else location.hash = to;
    }, 220);
  });
  $('#modal').addEventListener('click', (e) => e.target.closest('[data-close]') && closeModal());
  addEventListener('keydown', (e) => e.key === 'Escape' && !$('#modal').hidden && closeModal());
  search.addEventListener('keydown', (e) => e.key === 'Enter' && search.blur()); // 휴대폰 자판을 내린다
  const top = $('#top');
  let lastY = scrollY;
  addEventListener('scroll', () => {
    const y = scrollY;
    top.classList.toggle('solid', y > 40);
    // 좁은 화면에서 내리면 접고 올리면 편다 (모양은 style.css 의 .tuck)
    if (y < 120 || document.activeElement === search) top.classList.remove('tuck');
    else if (Math.abs(y - lastY) > 6) top.classList.toggle('tuck', y > lastY);
    else return;
    lastY = y;
  }, { passive: true });
  top.addEventListener('focusin', () => top.classList.remove('tuck'));
  addEventListener('hashchange', onRoute);
  onRoute();
}
start();
