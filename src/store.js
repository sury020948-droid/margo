// 오프라인 우선 저장소: 변경은 먼저 기기에 기록하고, 서버(Cloudflare 또는 server.js)가 닿으면 보냄.
//   기기 사본(base) = 서버에서 마지막으로 확인된 상태. IndexedDB에 객체마다 한 줄 + 메모리 Map(바로 읽기용).
//     편집할 때마다 전체를 다시 쓰지 않고, 서버가 받은 객체·서버에서 온 객체만 씀
//   대기열(PENDING)·SEEN = localStorage. 동기 저장이라 편집 직후 앱이 꺼져도 안 잃음
//   화면에 보이는 것 = 사본 위에 대기열을 덮은 것 (cached)
import { syncBase, changedKeys } from './model.js';

const LEGACY = 'objects-cache-v2'; // 예전 localStorage 사본 (지금은 IndexedDB): 남아 있으면 지움
const PENDING = 'objects-pending-v2';
// 항목마다 서버에서 마지막으로 받아 본 updated. 보낼 때 같이 보내서, 그사이 다른 기기가 고쳤으면 서버가 「(충돌 사본)」으로 남김
const SEEN = 'objects-seen-v1';
// 이 화면의 이름: 내가 보낸 변경은 실시간 알림으로 되돌려 받지 않음
const CLIENT = Math.random().toString(36).slice(2);
export const CONFLICT = '다른 곳에서 먼저 고친 페이지라, 내가 쓴 내용은 「(충돌 사본)」 페이지로 따로 남겼어요';

const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
let warned = false;
const write = (k, v) => {
  try { localStorage.setItem(k, JSON.stringify(v)); } catch {
    // 보낼 변경분이 안 들어감 → 앱 모양 알림 창(ui.jsx Notices). 놓치면 안 되는 경고라 저절로 사라지는 알림 대신 확인 창으로
    if (k === PENDING && !warned) { warned = true; dispatchEvent(new CustomEvent('notes:notice', { detail: { title: '기기 저장 공간이 가득 찼어요', body: '방금 바꾼 내용이 기기에 저장되지 않았을 수 있어요. 인터넷 연결을 확인해 주세요.', cancel: false } })); }
  }
};

// ── 기기 사본 (IndexedDB) ──
let base = new Map(); // id → 서버에서 마지막으로 확인된 객체
let seq = null;       // 서버 변경 순번: 이 뒤에 바뀐 것만 받음 (모르면 null → 전체)
let db = null;        // 못 열면 null → 메모리만 (온라인이면 그대로 동작, 대기열은 localStorage라 안전)
let seen = read(SEEN, {}); // SEEN 메모리 거울: 고칠 때마다 다시 풀지 않고 바로 저장만
// SEEN 쓰기는 몰아서(항목이 수천 개면 쓸 때마다 수십 KB를 다시 씀), 화면을 내릴 땐 바로.
// 쓰기 전에 꺼져도 init()이 기기 사본·대기열의 기준 사본(from)으로 다시 맞춤
let seenTimer = 0;
const saveSeen = () => { clearTimeout(seenTimer); seenTimer = setTimeout(() => write(SEEN, seen), 300); };
addEventListener('pagehide', () => { clearTimeout(seenTimer); write(SEEN, seen); });

function openDb() {
  return new Promise((ok) => {
    let done = false;
    const end = (d) => { if (done) { d?.close(); return; } done = true; ok(d); };
    setTimeout(() => end(null), 3000); // 다른 탭이 막고 있는 등 안 열리면 메모리만으로
    try {
      const r = indexedDB.open('margo', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('objects', { keyPath: 'id' }); r.result.createObjectStore('meta'); };
      r.onsuccess = () => { const d = r.result; d.onversionchange = () => { d.close(); if (db === d) db = null; }; end(d); };
      r.onerror = () => end(null);
    } catch { end(null); }
  });
}

// 사본 고치기: 한 트랜잭션이라 순번과 내용이 어긋나지 않음. 써지면 true, 실패·IndexedDB 없음(db null)이면 false
function store(put = [], del = [], { full, seq: s } = {}) {
  return new Promise((ok) => {
    let tx;
    try {
      tx = db.transaction(['objects', 'meta'], 'readwrite');
      tx.oncomplete = () => ok(true);
      tx.onabort = () => ok(false);
      const os = tx.objectStore('objects');
      if (full) os.clear();
      for (const o of put) os.put(o);
      for (const id of del) os.delete(id);
      if (s !== undefined) tx.objectStore('meta').put(s, 'seq');
    } catch {
      try { tx?.abort(); } catch { /* 이미 끝남 */ } // 반쯤 쓴 채로 남지 않게 통째로 취소
      ok(false);
    }
  });
}

// 화면 그리기 전에 한 번 (main.jsx): 사본을 메모리로 올려서 cached()가 바로 답하게
export async function init() {
  db = await openDb();
  if (db) {
    await new Promise((ok) => {
      try {
        const tx = db.transaction(['objects', 'meta']);
        const all = tx.objectStore('objects').getAll(), s = tx.objectStore('meta').get('seq');
        tx.oncomplete = () => { base = new Map(all.result.map((o) => [o.id, o])); seq = s.result ?? null; ok(); };
        tx.onabort = () => ok();
      } catch { ok(); }
    });
  }
  localStorage.removeItem(LEGACY); // 아주 예전 기기 사본: 서버에서 다시 받으므로 그냥 지움 (보낼 변경은 PENDING에 따로 있음)
  // SEEN을 사본에 맞춤: 사본이 낡았으면(쓰기 실패·IndexedDB를 못 연 날·옛 사본) 기준도 낡은 쪽으로
  // → 그 위에 고친 글이 서버의 더 새 글을 조용히 덮지 않고 「(충돌 사본)」으로 남음. 안 보낸 항목은 원래 기준 그대로
  const pending = read(PENDING, {}), old = seen;
  seen = {};
  for (const [id, o] of base) if (!pending[id]) seen[id] = o.updated;
  // 대기 중인 항목의 기준: 대기열에 같이 적힌 사본(from) → 없으면(예전 형식) SEEN → 그것도 날아갔으면 기기 사본.
  // 기준이 비면 서버가 충돌 확인 없이 덮어씀
  for (const id in pending) seen[id] = pending[id].from?.updated ?? (id in old ? old[id] : base.get(id)?.updated);
  write(SEEN, seen);
  navigator.storage?.persist?.().catch(() => {}); // 저장 공간이 모자랄 때 브라우저가 사본을 지우지 않게
}

// 화면에 보이는 목록 = 사본 + 아직 안 보낸 변경
export function cached() {
  const map = new Map(base);
  for (const [id, op] of Object.entries(read(PENDING, {}))) {
    if (op.deleted) map.delete(id);
    else { const { rev, meta, from, ...o } = op; map.set(id, o); }
  }
  return [...map.values()];
}
export const pendingCount = () => Object.keys(read(PENDING, {})).length;

// 저장 상태(saved·saving·offline·login). React 상태로 두면 바뀔 때마다 앱 전체(본문·표·사이드바)를 다시 그림
// → 여기 두고 표시하는 곳만 구독 (ui.jsx useStatus)
let status = pendingCount() ? 'offline' : 'saved';
const statusSubs = new Set();
export const getStatus = () => status;
export const setStatus = (s) => { if (s !== status) { status = s; statusSubs.forEach((f) => f()); } };
export const onStatus = (f) => { statusSubs.add(f); return () => statusSubs.delete(f); };

// 서버에서 받은 것을 사본에 반영: 메모리·SEEN은 바로, IndexedDB는 뒤따라 씀
// (디스크에 쓰기 전에 꺼져도 다음에 켤 때 SEEN을 사본에 맞추므로 덮어쓰기 위험 없음)
// 이미 가진 것보다 옛 사본은 버림: 저장하는 사이 늦게 도착한 목록이 방금 저장된 글을 되돌리면
// 편집기가 옛 글을 다시 불러오고(쓰던 글은 사본으로) 다음 저장은 내 글끼리 「(충돌 사본)」이 됨
function absorb(objs, deleted, opts = {}) {
  const old = base, fresh = [];
  if (opts.full) base = new Map();
  for (const o of objs) {
    const cur = old.get(o.id);
    if (cur?.updated > o.updated) { if (opts.full) base.set(o.id, cur); continue; }
    base.set(o.id, o);
    fresh.push(o);
  }
  for (const id of deleted) base.delete(id);
  if ('seq' in opts) seq = opts.seq;
  const pending = read(PENDING, {});
  for (const o of fresh) if (!pending[o.id]) seen[o.id] = o.updated; // 안 보낸 변경이 있는 항목은 예전 기준을 유지해야 충돌을 알아챔
  for (const id of deleted) delete seen[id];
  saveSeen();
  store(opts.full ? [...base.values()] : fresh, deleted, opts);
}

// 401 = 로그인 필요 (Cloudflare). 화면이 로그인 창을 띄움
const check = (r) => {
  if (r.status === 401) throw Object.assign(new Error('로그인이 필요해요'), { login: true });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r;
};

// 순번을 알면 그 뒤에 바뀐 것만 받음(Cloudflare). 배열이 오면(처음·server.js·예전 Worker) 전체 교체.
// 반환: 화면에 보일 목록, 바뀐 게 없으면 null (다시 그리지 않아도 됨)
export async function fetchAll() {
  const r = check(await fetch(seq === null ? '/api/objects' : `/api/objects?since=${seq}`));
  const data = await r.json();
  if (Array.isArray(data)) absorb(data, [], { full: true, seq: Number(r.headers.get('X-Seq')) || null });
  else if (data.objs.length || data.deleted.length || data.seq !== seq) absorb(data.objs, data.deleted, { seq: data.seq });
  else return null;
  return cached();
}

// 성공이면 true. 아니면 보여 줄 말(여러 번 틀려 잠깐 잠김 등 서버가 준 말) 또는 null
export async function login(password) {
  const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
  if (r.ok) return true;
  return r.status === 429 ? (await r.json().catch(() => ({}))).error ?? null : null;
}

// 로그아웃: 서버에 쿠키를 지우라고 한 뒤, 이 기기에 저장된 노트 사본(IndexedDB)·대기열·첨부 그림 보관분을 지움.
// 인터넷이 안 되면 쿠키를 못 지우니 아무것도 안 지우고 실패로 알림. 끝나면 화면을 다시 불러와야 함.
export async function logout() {
  const r = await fetch('/api/logout', { method: 'POST' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  clearTimeout(seenTimer); // 지운 SEEN을 몰아 쓰기가 다시 쓰지 않게
  for (const k of [LEGACY, PENDING, SEEN]) localStorage.removeItem(k);
  base = new Map();
  seq = null;
  seen = {};
  db?.close();
  db = null;
  // 통째로 지움: 이번에 못 열었던 사본도 지워짐. 다른 탭이 열고 있으면 그 탭이 닫는 대로 지워짐
  await new Promise((ok) => { try { const d = indexedDB.deleteDatabase('margo'); d.onsuccess = d.onerror = d.onblocked = () => ok(); } catch { ok(); } });
  await caches?.delete('files').catch(() => {});
}

// meta(내용이 아닌 변경)는 아직 안 보낸 내용 변경을 덮을 때 풀림 — 그래야 서버가 수정 시각을 제대로 올림
function queue(entries, meta) {
  const pending = read(PENDING, {});
  for (const [id, op] of entries) {
    const keepMeta = meta && (!pending[id] || pending[id].meta);
    // from: 고치기 시작할 때의 서버 사본(본문은 지문) → 보낼 때 고친 칸을 가려냄. 이미 대기 중이면 그 기준 그대로
    const from = op.deleted ? null : pending[id] ? pending[id].from : base.has(id) ? syncBase(base.get(id)) : null;
    pending[id] = { ...op, ...(keepMeta ? { meta: true } : {}), ...(from ? { from } : {}), rev: Math.random().toString(36).slice(2) };
  }
  write(PENDING, pending);
}
const drop = (id, rev) => { const cur = read(PENDING, {}); if (cur[id]?.rev === rev) { delete cur[id]; write(PENDING, cur); } };
export const queuePut = (objs, meta) => queue([].concat(objs).map((o) => [o.id, o]), meta);
export const queueDelete = (ids) => queue([].concat(ids).map((id) => [id, { deleted: true }]));

const BATCH = 50; // 한 번에 보낼 항목 수 (본문이 큰 페이지가 몰려도 요청 하나가 너무 커지지 않게)
let busy = false, again = false;
export async function flush(onStatus) {
  if (busy) { again = true; return; }
  busy = true;
  let conflict = false;
  try {
    const all = Object.entries(read(PENDING, {}));
    for (let i = 0; i < all.length; i += BATCH) {
      onStatus('saving');
      // 고친 항목을 묶어서 한 번에 (POST /api/objects/batch: 서버는 트랜잭션 한 번 + 실시간 알림 한 번)
      const sent = [], puts = [], dels = [];
      for (const [id, op] of all.slice(i, i + BATCH)) {
        const { rev, deleted, from, ...body } = op;
        if (deleted) { sent.push({ id, rev, deleted }); dels.push(id); continue; }
        // 기준(from)이 있으면 고친 칸 목록도 → 그사이 다른 기기·MCP가 고쳤어도 서버가 내가 안 고친 칸을 옛 값으로 덮지 않음.
        // 본문을 고쳤으면 기준 본문 지문도 → 서버 본문이 그대로면 충돌 사본 없이 반영 (worker Vault.put)
        let sync = {};
        if (from) {
          const { meta: _m, ...o } = body;
          const changed = changedKeys(from, o);
          if (!changed.length) { drop(id, rev); continue; } // 고쳤다가 되돌림 → 보낼 것 없음
          // 지운 칸(보기 설정을 기본값으로 되돌림 등)은 null로 보냄: 서버는 받은 칸을 옛 것 위에 얹으므로 빠진 칸은 옛 값이 그대로 남음.
          // 본문은 빼고(빠졌다고 지우지 않음), 속성은 props가 통째로 가므로 따로 안 보냄
          const gone = Object.fromEntries(changed.filter((k) => k !== 'content' && !k.startsWith('props.') && !(k in o)).map((k) => [k, null]));
          sync = { ...gone, changed, ...(changed.includes('content') ? { baseHash: from.hash } : {}) };
        }
        sent.push({ id, rev });
        puts.push({ ...body, ...sync, base: from?.updated ?? seen[id] }); // from은 대기열과 같이 저장돼서 SEEN이 날아가도 남음
      }
      if (!sent.length) continue;
      const r = check(await fetch('/api/objects/batch', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Client': CLIENT }, body: JSON.stringify({ put: puts, delete: dels }) }));
      const got = new Map((await r.json()).put.map(({ conflict: copy, ...res }) => [res.id, { res, copy }]));
      // 기준은 서버가 받은 즉시 적고, 사본에 들어간 뒤에 대기열에서 뺌 (그 사이 꺼져도 대기열이 남아 다시 보냄).
      // 충돌이면 기준을 아직 안 바꿈: 보내는 사이 또 고친 글도 내 옛 기준 위의 글이라 다음에 또 사본이 돼야 함(서버 글을 안 덮게)
      for (const { id, deleted } of sent) {
        if (deleted) { delete seen[id]; base.delete(id); continue; }
        const g = got.get(id);
        if (!g) continue; // 답에 없음 → 대기열에 남겨 다음에 다시
        if (g.copy) conflict = true; else seen[id] = g.res.updated;
        base.set(id, g.res);
      }
      saveSeen();
      await store([...got.values()].map((g) => g.res), dels);
      const cur = read(PENDING, {});
      for (const { id, rev, deleted } of sent) {
        const g = got.get(id);
        if (!deleted && !g) continue;
        if (cur[id]?.rev === rev) { delete cur[id]; if (g?.copy) seen[id] = g.res.updated; }
        else if (cur[id] && !cur[id].deleted && !deleted && !g.copy) cur[id] = { ...cur[id], from: syncBase(g.res) }; // 보내는 사이 또 고침 → 이제 기준은 서버가 방금 받은 것 (새로 만든 항목도)
      }
      write(PENDING, cur);
      saveSeen();
    }
    onStatus(pendingCount() ? 'saving' : 'saved');
    if (conflict) { // 서버에 생긴 「(충돌 사본)」을 받아오고 알림 (ui.jsx Notices)
      resync();
      dispatchEvent(new CustomEvent('notes:notice', { detail: { toast: CONFLICT } }));
    }
  } catch (e) {
    onStatus(e.login ? 'login' : 'offline');
  } finally {
    busy = false;
    if (again) { again = false; flush(onStatus); }
  }
}

export async function upload(file) {
  const r = await fetch(`/api/files?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
  if (r.status === 401) throw new Error('업로드 실패: 다시 로그인해 주세요');
  if (!r.ok) throw new Error(`업로드 실패 (${r.status === 413 ? '25MB보다 큰 파일' : '인터넷 연결을 확인해 주세요'})`);
  return r.json();
}

// ── 실시간: 다른 기기가 바꾸면 서버가 WebSocket으로 바뀐 항목을 보내 줌 ──
// server.js(로컬)에는 이 주소가 없어 연결이 실패하지만, 간격을 늘려 가며 조용히 다시 시도할 뿐임
let listener = () => {};
let started = false;
const resync = () => fetchAll().then((objs) => objs && listener(objs), () => {});
export function live(onChange) {
  listener = onChange;
  if (started) return; // 개발 모드에서 화면이 두 번 붙어도 연결은 하나만
  started = true;
  let wait = 1000, dropped = false;
  const open = () => {
    const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/live?c=${CLIENT}`);
    let ping;
    ws.onopen = () => {
      wait = 1000;
      ping = setInterval(() => ws.send('ping'), 30000); // 오래 조용하면 중간에서 끊기는 것 방지
      if (dropped) resync(); // 끊긴 사이 놓친 변경 (변경분만)
    };
    ws.onmessage = (e) => { if (e.data !== 'pong') remote(JSON.parse(e.data)); };
    ws.onclose = () => {
      clearInterval(ping);
      dropped = true;
      setTimeout(open, wait);
      wait = Math.min(wait * 2, 60000);
    };
  };
  open();
}

function remote({ objs = [], deleted = [], refresh }) {
  if (refresh) { resync(); return; }
  dispatchEvent(new Event('notes:save-now')); // 쓰던 글을 먼저 대기열에 넣어야 덮이지 않음
  absorb(objs, deleted); // WebSocket 메시지는 순번을 안 올림 (다음 변경분에 다시 와도 같은 내용)
  listener(cached()); // 안 보낸 내 변경은 그 위에 그대로 얹힘
}
