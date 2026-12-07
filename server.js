// 로컬 전용 서버: 브라우저 ↔ 마크다운 파일 중계. localhost에만 열림.
//
// 폴더 구조 (notesDir 아래)
//   pages/<제목>.md                 일반 페이지, 데이터베이스 정의(kind: database)
//   databases/<DB 이름>/<제목>.md   데이터베이스의 행(= 페이지)
//   views/<DB 이름>/<보기 이름>.md  데이터베이스의 보기(필터·정렬·그룹). 스키마·행과 따로 저장
//   templates/<제목>.md             템플릿
//   files/                           첨부 파일
//   .trash/                          삭제된 파일
import express from 'express';
import matter from 'gray-matter';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await fs.readFile(path.join(ROOT, 'config.json'), 'utf8'));
const NOTES = path.resolve(ROOT, process.env.NOTES_DIR || config.notesDir); // NOTES_DIR: 테스트용 임시 폴더
const PORT = process.env.PORT || config.port || 3456;
const RESERVED = new Set(['pages', 'databases', 'views', 'templates', 'files', '.trash', '.backup-v1']);
const SKIP = new Set(['files', '.trash', '.backup-v1']);

// 폴더/파일 이름으로 쓸 수 없는 문자 제거 (경로 탈출 방지 포함)
const safeName = (s) =>
  String(s ?? '').replace(/[\/\\:*?"<>|\x00-\x1f]/g, ' ').replace(/^\.+/, '').trim().slice(0, 80);

// YAML이 날짜를 Date 객체로 바꾸므로 문자열로 되돌림 (중첩된 값까지)
const plain = (v) =>
  v instanceof Date ? (v.toISOString().endsWith('T00:00:00.000Z') ? v.toISOString().slice(0, 10) : v.toISOString())
    : Array.isArray(v) ? v.map(plain)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]))
        : v;

const exists = (p) => fs.access(p).then(() => true, () => false);

async function writeAtomic(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, text);
  await fs.rename(tmp, file); // 중간에 꺼져도 파일이 반쯤 쓰인 채로 남지 않음
}
const serialize = ({ content = '', ...data }) => matter.stringify(content, data);

async function walk(dir, top = true) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (top && SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p, false));
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

// id → { file, obj }. 모든 쓰기는 lock 안에서 순서대로.
let index = new Map();
let chain = Promise.resolve();
const locked = (fn) => (chain = chain.then(fn, fn));

async function uniqueFile(dir, title, current) {
  const base = safeName(title) || '제목 없음';
  for (let i = 0; ; i++) {
    const file = path.join(dir, `${base}${i ? ` (${i})` : ''}.md`);
    if (file === current) return file;
    if (![...index.values()].some((e) => e.file === file) && !(await exists(file))) return file;
  }
}

// ponytail: 목록 요청마다 전체 폴더 다시 읽음(외부 편집·Syncthing 반영). 수천 개 넘으면 fs.watch로 교체.
async function load() {
  await fs.mkdir(NOTES, { recursive: true });
  const next = new Map();
  const legacy = [];
  for (const file of await walk(NOTES)) {
    const rel = path.relative(NOTES, file);
    const parsed = matter(await fs.readFile(file, 'utf8'));
    const obj = { ...plain(parsed.data), content: parsed.content };
    if (!RESERVED.has(rel.split(path.sep)[0])) { legacy.push({ file, rel, obj }); continue; }
    if (!obj.id || !obj.kind) {
      // 외부(Obsidian, Syncthing 등)에서 들어온 파일
      obj.id ??= randomUUID();
      obj.kind ??= rel.startsWith('templates') ? 'template' : 'page';
      obj.title ??= path.basename(file, '.md');
      await writeAtomic(file, serialize(obj));
    }
    next.set(obj.id, { file, obj });
  }
  index = next;
  if (legacy.length) await migrate(legacy);
}

// 1단계(카테고리 폴더) 형식 → 페이지 트리. 원본은 .backup-v1에 복사.
async function migrate(legacy) {
  const folders = new Map();
  for (const { file, rel, obj } of legacy) {
    const backup = path.join(NOTES, '.backup-v1', rel);
    await fs.mkdir(path.dirname(backup), { recursive: true });
    await fs.copyFile(file, backup);
    const cat = path.dirname(rel) === '.' ? '' : path.dirname(rel).split(path.sep)[0];
    let parent = null;
    if (cat) {
      if (!folders.has(cat)) {
        const found = [...index.values()].find((e) => e.obj.legacyCategory === cat);
        const folder = found?.obj ?? { id: randomUUID(), kind: 'page', title: cat, parent: null, legacyCategory: cat, created: new Date().toISOString(), content: '' };
        if (!found) await put(folder);
        folders.set(cat, folder.id);
      }
      parent = folders.get(cat);
    }
    const { category, ...rest } = obj;
    await put({ ...rest, id: rest.id ?? randomUUID(), kind: 'page', parent, title: rest.title ?? path.basename(file, '.md') });
    await fs.rm(file);
    const dir = path.dirname(file);
    if (dir !== NOTES) await fs.rmdir(dir).catch(() => {});
  }
  console.log(`이전 형식 노트 ${legacy.length}개를 새 구조로 옮겼습니다 (원본: .backup-v1)`);
}

const isDb = (id) => index.get(id)?.obj.kind === 'database';

// 데이터베이스 폴더 이름 정하기 + 이름이 바뀌면 행·보기 폴더도 옮기기
async function dbFolder(obj, prev) {
  const base = safeName(obj.title) || '제목 없음';
  const taken = (f) => [...index.values()].some((e) => e.obj.kind === 'database' && e.obj.id !== obj.id && e.obj.folder === f);
  let folder = prev?.folder;
  if (folder !== base && folder !== `${base} (${obj.id.slice(0, 4)})`) {
    folder = taken(base) ? `${base} (${obj.id.slice(0, 4)})` : base;
  }
  for (const top of ['databases', 'views']) {
    const old = path.join(NOTES, top, prev?.folder ?? obj.id);
    const now = path.join(NOTES, top, folder);
    if (old !== now && (await exists(old)) && !(await exists(now))) {
      await fs.rename(old, now);
      for (const e of index.values()) if (e.file.startsWith(old + path.sep)) e.file = now + e.file.slice(old.length);
    }
  }
  return folder;
}

function dirFor(obj) {
  if (obj.kind === 'template') return path.join(NOTES, 'templates');
  if (obj.kind === 'view') return path.join(NOTES, 'views', index.get(obj.parent)?.obj.folder ?? obj.parent);
  if (obj.parent && isDb(obj.parent)) return path.join(NOTES, 'databases', index.get(obj.parent).obj.folder ?? obj.parent);
  return path.join(NOTES, 'pages');
}

async function put(input) {
  const prev = index.get(input.id);
  const { file: _f, folder: _d, meta, base: _b, changed: _c, baseHash: _h, ...fields } = input; // base·changed·baseHash: Cloudflare 쪽 충돌 확인용, 여기선 안 씀
  const obj = { ...(prev?.obj ?? {}), ...fields };
  for (const k of Object.keys(obj)) if (obj[k] === null && k !== 'parent') delete obj[k]; // null = 속성 삭제
  obj.created = prev?.obj.created ?? fields.created ?? new Date().toISOString();
  // meta = 순서·즐겨찾기처럼 내용이 아닌 변경: '최종 편집 일시'를 건드리지 않음
  obj.updated = meta && prev?.obj.updated ? prev.obj.updated : new Date().toISOString();
  delete obj.meta; // 예전 서버가 파일에 남겼을 수 있는 표시도 정리
  if (obj.kind === 'database') obj.folder = await dbFolder(obj, prev?.obj);
  const file = await uniqueFile(dirFor(obj), obj.title ?? obj.name, prev?.file);
  await writeAtomic(file, serialize(obj));
  if (prev && prev.file !== file) await fs.rm(prev.file, { force: true });
  index.set(obj.id, { file, obj });
  return obj;
}

async function remove(id) {
  const e = index.get(id);
  if (!e) return;
  const trash = path.join(NOTES, '.trash');
  await fs.mkdir(trash, { recursive: true });
  await fs.rename(e.file, path.join(trash, `${Date.now()}-${path.basename(e.file)}`));
  index.delete(id);
  if (e.obj.kind === 'database') {
    for (const top of ['databases', 'views']) await fs.rmdir(path.join(NOTES, top, e.obj.folder ?? id)).catch(() => {});
  }
  // 마지막 행·보기가 지워져 빈 DB 폴더가 남으면 정리 (비어 있을 때만 지워짐)
  if (/^(databases|views)$/.test(path.basename(path.dirname(path.dirname(e.file))))) await fs.rmdir(path.dirname(e.file)).catch(() => {});
}

const app = express();
app.use('/api/objects', express.json({ limit: '20mb' }));

app.get('/api/objects', async (_req, res) => {
  await locked(load);
  res.json([...index.values()].map((e) => e.obj));
});

app.put('/api/objects/:id', async (req, res) => {
  try { res.json(await locked(() => put({ ...req.body, id: req.params.id }))); }
  catch (e) { console.error(e); res.status(500).json({ error: String(e) }); }
});

// 로컬 서버에는 로그인이 없음. 설정의 「로그아웃」이 이 기기의 사본만 지울 수 있게 OK만 답함
app.post('/api/logout', (_req, res) => res.json({ ok: true }));

// 여러 개 한꺼번에 { put: [객체…], delete: [id…] } — 잠금 한 번 안에서 차례로 (Cloudflare와 같은 주소·모양)
app.post('/api/objects/batch', async (req, res) => {
  const { put: puts = [], delete: dels = [] } = req.body ?? {};
  try {
    res.json(await locked(async () => {
      const out = [];
      for (const o of puts) out.push(await put(o));
      for (const id of dels) await remove(id);
      return { put: out, deleted: dels };
    }));
  } catch (e) { console.error(e); res.status(500).json({ error: String(e) }); }
});

// 첨부 파일 업로드: 본문 = 파일 그대로, ?name=원래이름
app.post('/api/files', express.raw({ type: () => true, limit: '100mb' }), async (req, res) => {
  const name = `${Date.now().toString(36)}-${safeName(req.query.name) || 'file'}`;
  await fs.mkdir(path.join(NOTES, 'files'), { recursive: true });
  await fs.writeFile(path.join(NOTES, 'files', name), req.body);
  res.json({ url: `/files/${encodeURIComponent(name)}`, name: req.query.name });
});
// sandbox: 올린 SVG·HTML 안의 스크립트가 앱 주소로 실행되지 않게 (Worker와 같음)
app.use('/files', express.static(path.join(NOTES, 'files'), { setHeaders: (res) => res.set({ 'Content-Security-Policy': 'sandbox', 'X-Content-Type-Options': 'nosniff' }) }));

app.use(express.static(path.join(ROOT, 'dist')));
app.get(/^(?!\/api|\/files).*/, (_req, res) => res.sendFile(path.join(ROOT, 'dist', 'index.html')));

await locked(load);
app.listen(PORT, '127.0.0.1', (err) => {
  if (err) {
    console.error(err.code === 'EADDRINUSE' ? `포트 ${PORT}이(가) 이미 사용 중입니다. 앱이 이미 켜져 있는지 확인하세요.` : err);
    process.exit(1);
  }
  console.log(`노트 앱 실행 중: http://localhost:${PORT}`);
  console.log(`저장 폴더: ${NOTES}`);
});
