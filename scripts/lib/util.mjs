import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const UA = 'curation-site-build/0.1 (non-commercial personal project)';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

export async function readJson(rel, fallback) {
  try {
    return JSON.parse(await fs.readFile(path.join(ROOT, rel), 'utf8'));
  } catch (e) {
    if (fallback !== undefined && e.code === 'ENOENT') return fallback;
    throw new Error(`${rel}: ${e.message}`);
  }
}

export async function writeJson(rel, value, pretty = false) {
  const file = path.join(ROOT, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value, null, pretty ? 2 : 0));
}

/** .env.local 을 읽는다. 이미 설정된 환경 변수가 우선한다. */
export async function loadEnv() {
  const env = {};
  try {
    const text = await fs.readFile(path.join(ROOT, '.env.local'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch {}
  for (const k of Object.keys(env)) if (process.env[k]) env[k] = process.env[k];
  for (const k of ['TMDB_API_KEY', 'TMDB_READ_TOKEN']) if (process.env[k]) env[k] = process.env[k];
  return env;
}

const redact = (u) => String(u).replace(/api_key=[^&]+/, 'api_key=***');

/** JSON 을 가져온다. 429 와 5xx, 네트워크 오류는 간격을 늘려 가며 다시 시도한다. */
export async function fetchJson(url, opts = {}, tries = 5) {
  for (let i = 0; ; i++) {
    let res;
    try {
      res = await fetch(url, { ...opts, signal: AbortSignal.timeout(60000) });
    } catch (e) {
      if (i >= tries - 1) throw new Error(`${e.message}: ${redact(url)}`);
      await sleep(1000 * 2 ** i);
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      if (i >= tries - 1) throw new Error(`HTTP ${res.status}: ${redact(url)}`);
      const retryAfter = Number(res.headers.get('retry-after')) || 0;
      await sleep(Math.max(retryAfter * 1000, 1000 * 2 ** i));
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${redact(url)}`);
    return res.json();
  }
}

/** 동시에 n개까지 실행한다. 결과 순서는 입력 순서와 같다. */
export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k], k);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

/** 제목 비교용: 공백, 문장 부호, 기호를 지우고 소문자로 만든다. */
export const norm = (s) => (s || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

/** "제목: 부제" 에서 부제를 뗀 앞부분. 없으면 null. */
export function mainPart(s) {
  const m = (s || '').split(/\s*[:：]\s*|\s+[-–—]\s+/)[0];
  return m && m !== s ? m : null;
}

/** data/cache/<name>.json 에 두는 키-값 저장소. 값마다 저장 시각을 둔다. */
export class JsonCache {
  constructor(name) {
    this.file = path.join(ROOT, 'data', 'cache', name + '.json');
    this.map = {};
    this.dirty = 0;
    this.saving = null;
  }
  /** 보관 파일이 없으면(자동 갱신을 처음 돌릴 때) 레포에 넣어 둔 data/seed 의 사본에서 시작한다. */
  async load() {
    const seed = path.join(ROOT, 'data', 'seed', path.basename(this.file));
    for (const f of [this.file, seed]) {
      try {
        this.map = JSON.parse(await fs.readFile(f, 'utf8'));
        break;
      } catch {}
    }
    return this;
  }
  /** 없거나 ttlDays 보다 오래되면 undefined. 저장된 null 은 "찾아봤지만 없음"이다. */
  get(key, ttlDays) {
    const e = this.map[key];
    if (!e) return undefined;
    if (ttlDays && Date.now() - e.t > ttlDays * 864e5) return undefined;
    return e.v;
  }
  set(key, v) {
    this.map[key] = { t: Date.now(), v };
    this.dirty++;
  }
  async save() {
    if (!this.dirty) return;
    if (this.saving) await this.saving;
    this.dirty = 0;
    this.saving = (async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(this.file, JSON.stringify(this.map));
    })();
    await this.saving;
    this.saving = null;
  }
}
