// 구글 드라이브에 .md 사본 만들기 (한 방향: 앱 → 드라이브. 드라이브에서 고친 건 앱에 안 들어옴)
// 폴더 구조가 휴대폰 노트 폴더(server.js)와 같아서, 통째로 내려받아 노트 폴더에 넣으면 server.js로 다시 쓸 수 있음.
//   Margo 노트/pages, databases/<DB>, views/<DB>, templates, files, .trash(앱에서 완전히 지운 것)
// 무료 요금제는 한 번 실행에 바깥 요청 50개까지라 40개 언저리에서 끊고, 남으면 true를 돌려줘 이어서 실행.
// 권한은 drive.file: 이 앱이 만든 파일만 보임 (드라이브의 다른 파일은 못 봄).
import matter from 'gray-matter';
import { typeOf } from './index.js';

const LIMIT = 40;
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER = 'application/vnd.google-apps.folder';
const ROOT = 'Margo 노트';

const safe = (s) => String(s ?? '').replace(/[\/\\:*?"<>|\x00-\x1f]/g, ' ').replace(/^\.+/, '').trim().slice(0, 80) || '제목 없음';

// id → 드라이브 안 경로. 만든 순서로 이름을 정해서, 같은 제목이 새로 생겨도 먼저 있던 파일 이름은 안 바뀜.
export function paths(objs) {
  const sorted = [...objs].sort((a, b) => String(a.created).localeCompare(String(b.created)) || a.id.localeCompare(b.id));
  const folder = new Map();
  const usedDb = new Set();
  for (const o of sorted.filter((x) => x.kind === 'database')) {
    let f = safe(o.title);
    if (usedDb.has(f)) f = `${f} (${o.id.slice(0, 4)})`;
    usedDb.add(f);
    folder.set(o.id, f);
  }
  const out = new Map();
  const used = new Set();
  for (const o of sorted) {
    const dir = o.kind === 'template' ? 'templates'
      : o.kind === 'view' ? `views/${folder.get(o.parent) ?? o.parent}`
        : folder.has(o.parent) ? `databases/${folder.get(o.parent)}` : 'pages';
    const name = safe(o.title ?? o.name);
    let p = `${dir}/${name}.md`;
    if (used.has(p)) p = `${dir}/${name} (${o.id.slice(0, 8)}).md`;
    used.add(p);
    out.set(o.id, p);
  }
  return { paths: out, folder };
}

const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const parentOf = (p) => `${ROOT}/${p.slice(0, p.lastIndexOf('/'))}`;
const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);

export async function backup(vault, env) {
  if (!env.GOOGLE_REFRESH_TOKEN) return false;
  const sql = vault.sql;
  let calls = 0;
  let access = '';
  const TOKEN = 'https://oauth2.googleapis.com/token';
  const call = async (url, init = {}) => {
    // 로그인 토큰은 처음 드라이브에 보낼 일이 생길 때 받음 (바뀐 게 없으면 구글에 아무것도 안 보냄)
    if (!access && url !== TOKEN) {
      ({ access_token: access } = await call(TOKEN, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: env.GOOGLE_REFRESH_TOKEN, grant_type: 'refresh_token' }),
      }));
    }
    calls++;
    const r = await fetch(url, { ...init, headers: { ...(access ? { Authorization: `Bearer ${access}` } : {}), ...init.headers } });
    if (!r.ok) { const e = new Error(`드라이브 ${r.status}: ${(await r.text()).slice(0, 300)}`); e.status = r.status; throw e; }
    return r.json();
  };

  const state = new Map(sql.exec('SELECT key, drive, path, ver FROM backup').toArray().map((r) => [r.key, r]));
  const save = (key, drive, path, ver) => { sql.exec('INSERT OR REPLACE INTO backup VALUES (?, ?, ?, ?)', key, drive, path, ver); state.set(key, { key, drive, path, ver }); };
  const forget = (key) => { sql.exec('DELETE FROM backup WHERE key = ?', key); state.delete(key); };

  // 폴더 경로 → 드라이브 폴더 id (없으면 만듦)
  async function dir(path) {
    const key = `dir:${path}`;
    if (state.get(key)?.drive) return state.get(key).drive;
    const cut = path.lastIndexOf('/');
    const parent = cut < 0 ? null : await dir(path.slice(0, cut));
    const { id } = await call(API, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: path.slice(cut + 1), mimeType: FOLDER, ...(parent ? { parents: [parent] } : {}) }) });
    save(key, id, path, null);
    return id;
  }
  // data: 글자 또는 조각 배열(첨부 파일)
  const create = async (path, data, type) => {
    const b = `margo-${crypto.randomUUID()}`;
    const meta = JSON.stringify({ name: baseName(path), parents: [await dir(parentOf(path))] });
    const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${b}\r\nContent-Type: ${type}\r\n\r\n`, ...[].concat(data), `\r\n--${b}--`]);
    return (await call(`${UPLOAD}?uploadType=multipart`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body })).id;
  };
  // 같은 폴더 안(제목만 바뀜)이면 이름만: 같은 폴더를 addParents·removeParents에 같이 주지 않음
  const move = async (id, from, to, name) => call(from === to ? `${API}/${id}` : `${API}/${id}?addParents=${await dir(to)}&removeParents=${await dir(from)}`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(name ? { name } : {}) });

  const rows = sql.exec('SELECT json, seq FROM objects').toArray();
  const objs = rows.map((r) => JSON.parse(r.json));
  const seqOf = new Map(objs.map((o, i) => [o.id, rows[i].seq]));
  const { paths: where, folder } = paths(objs);
  const ids = new Set(objs.map((o) => o.id));
  const md = ({ content = '', ...data }) => matter.stringify(content, data);

  for (const o of objs) {
    const path = where.get(o.id);
    const s = state.get(o.id);
    // ver = "s<순번>[:<DB 폴더>]|<.md 해시>" (예전 기록은 해시만). 순번이 그대로면 내용도 그대로라 .md 만들기·해시 계산을 건너뜀
    const key = `s${seqOf.get(o.id)}${o.kind === 'database' ? `:${folder.get(o.id)}` : ''}`;
    if (s?.path === path && s.ver?.startsWith(`${key}|`)) continue;
    const text = md(o.kind === 'database' ? { ...o, folder: folder.get(o.id) } : o);
    const hash = await sha(text);
    if (s?.path === path && s.ver?.split('|').pop() === hash) { save(o.id, s.drive, path, `${key}|${hash}`); continue; } // 내용 같음 → 올리지 않고 기록만 새로
    if (calls >= LIMIT) return true;
    const ver = `${key}|${hash}`;
    let id = s?.drive;
    try {
      if (id && s.path !== path) await move(id, parentOf(s.path), parentOf(path), baseName(path));
      if (id) await call(`${UPLOAD}/${id}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': 'text/markdown; charset=UTF-8' }, body: text });
    } catch (e) {
      if (e.status !== 404) throw e;
      id = null; // 드라이브에서 직접 지운 파일 → 새로 만듦
    }
    if (!id) id = await create(path, text, 'text/markdown; charset=UTF-8');
    save(o.id, id, path, ver);
  }

  // 앱에서 완전히 지운 항목 → 드라이브의 .trash 폴더로 옮김 (드라이브에서 지우지는 않음)
  for (const s of [...state.values()]) {
    if (s.key.startsWith('dir:') || s.key.startsWith('file:') || s.key === 'last' || s.key === 'error' || ids.has(s.key)) continue;
    if (calls >= LIMIT) return true;
    try { await move(s.drive, parentOf(s.path), `${ROOT}/.trash`); } catch (e) { if (e.status !== 404) throw e; }
    forget(s.key);
  }

  // 첨부 파일은 이름이 바뀌지 않으니 한 번만 올림
  for (const { name } of sql.exec('SELECT DISTINCT name FROM files').toArray()) {
    if (state.has(`file:${name}`)) continue;
    if (calls >= LIMIT) return true;
    const id = await create(`files/${name}`, vault.fileChunks(name), typeOf(name));
    save(`file:${name}`, id, `files/${name}`, null);
  }
  return false;
}
