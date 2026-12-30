// 작업 폴더를 GitHub 레포의 main 에 그대로 올린다. 이 PC 에 git 이 없어서 gh 로그인을 빌려 API 로 커밋한다.
// 실행: npm run push -- "커밋 메시지"
// .gitignore 에 적힌 경로(data/cache 등)는 올리지 않는다. 레포가 공개라서 .env 로 시작하는 파일은 .gitignore 와 상관없이 막는다.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT, readJson, pool } from './lib/util.mjs';

const repo = (await readJson('package.json')).repository;
const message = process.argv[2] || `update ${new Date().toISOString().slice(0, 10)}`;
const token = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();

async function api(method, p, body) {
  const res = await fetch(`https://api.github.com/repos/${repo}${p}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${p}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

// git 처럼 읽는다: * 는 / 를 뺀 아무 글자, / 가 없는 규칙은 어느 깊이의 폴더에서나 적용된다
const ignore = ['.env*', ...(await fs.readFile(path.join(ROOT, '.gitignore'), 'utf8')).split(/\r?\n/)]
  .map((s) => s.trim().replace(/\/$/, ''))
  .filter((s) => s && !s.startsWith('#'))
  .map((s) => ({
    anywhere: !s.includes('/'),
    re: new RegExp('^' + s.replace(/^\//, '').replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*+/g, '[^/]*') + '$'),
  }));
const ignored = (rel) => ignore.some((r) => r.re.test(r.anywhere ? path.posix.basename(rel) : rel));

async function walk(dir, out = []) {
  for (const e of await fs.readdir(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (ignored(rel)) continue;
    if (e.isDirectory()) await walk(rel, out);
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

const files = await walk('');
const head = (await api('GET', '/git/ref/heads/main')).object.sha;
const headTree = (await api('GET', `/git/commits/${head}`)).tree.sha;
const remote = new Map((await api('GET', `/git/trees/${headTree}?recursive=1`)).tree.filter((t) => t.type === 'blob').map((t) => [t.path, t.sha]));

const blobSha = (buf) => crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');

// 매일 자동 갱신이 올린 catalog.json 이 이 PC 것보다 새것이면, 덮어쓰지 않도록 먼저 받아 둔다
const CATALOG = 'public/data/catalog.json';
if (remote.has(CATALOG)) {
  const mine = await fs.readFile(path.join(ROOT, CATALOG)).catch(() => null);
  if (!mine || blobSha(mine) !== remote.get(CATALOG)) {
    const theirs = Buffer.from((await api('GET', `/git/blobs/${remote.get(CATALOG)}`)).content, 'base64');
    const at = (buf) => (buf ? JSON.parse(buf.toString('utf8')).generatedAt : '');
    if (at(theirs) > at(mine)) {
      await fs.writeFile(path.join(ROOT, CATALOG), theirs);
      console.log('레포의 catalog.json 이 더 새것이라 받아 왔습니다.');
    }
  }
}

// TODAY 기록은 날짜별로 합친다. 레포에 이미 있는 날은 레포 것을 따른다 (한번 정한 추천이 바뀌지 않게)
const PICKS = 'public/data/today.json';
if (remote.has(PICKS)) {
  const mine = await fs.readFile(path.join(ROOT, PICKS)).catch(() => null);
  if (!mine || blobSha(mine) !== remote.get(PICKS)) {
    const theirs = JSON.parse(Buffer.from((await api('GET', `/git/blobs/${remote.get(PICKS)}`)).content, 'base64').toString('utf8'));
    const own = mine ? JSON.parse(mine.toString('utf8')) : { days: {} };
    const merged = { ...own.days, ...theirs.days };
    const days = Object.fromEntries(Object.keys(merged).sort().slice(-8).map((d) => [d, merged[d]]));
    await fs.writeFile(path.join(ROOT, PICKS), JSON.stringify({ days }, null, 2) + '\n');
  }
}

// git 과 같은 방식으로 파일 해시를 구해, 바뀐 파일만 올린다
const local = await pool(files, 8, async (rel) => {
  const buf = await fs.readFile(path.join(ROOT, rel));
  return { rel, buf, sha: blobSha(buf) };
});
const changed = local.filter((f) => remote.get(f.rel) !== f.sha);
const removed = [...remote.keys()].filter((p) => !local.some((f) => f.rel === p));
if (!changed.length && !removed.length) {
  console.log('바뀐 파일이 없습니다.');
  process.exit(0);
}
await pool(changed, 4, async (f) => {
  const b = await api('POST', '/git/blobs', { content: f.buf.toString('base64'), encoding: 'base64' });
  if (b.sha !== f.sha) throw new Error(`해시가 다릅니다: ${f.rel}`);
});
const tree = await api('POST', '/git/trees', { tree: local.map((f) => ({ path: f.rel, mode: '100644', type: 'blob', sha: f.sha })) });
// 레포가 공개라서 계정 이메일 대신 GitHub 의 비공개용 주소로 커밋한다
const { login, id } = JSON.parse(execFileSync('gh', ['api', 'user'], { encoding: 'utf8' }));
const author = { name: login, email: `${id}+${login}@users.noreply.github.com` };
const commit = await api('POST', '/git/commits', { message, tree: tree.sha, parents: [head], author, committer: author });
await api('PATCH', '/git/refs/heads/main', { sha: commit.sha });
console.log(`올림: 바뀐 파일 ${changed.length}개, 지운 파일 ${removed.length}개, 전체 ${local.length}개 → ${repo}@${commit.sha.slice(0, 7)}`);
