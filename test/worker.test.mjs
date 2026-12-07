// Cloudflare Worker 점검: node test/worker.test.mjs
// 폰(proot)에서는 wrangler dev(workerd)가 메모리 제약으로 안 돌아서, Durable Object 저장소를 node:sqlite로 흉내 내 돌림.
// 로그인 · 저장 규칙 · 충돌 사본 · 실시간 알림 · 첨부 · 드라이브 사본(구글은 가짜 응답)을 확인.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import nodeCrypto from 'node:crypto';
import matter from 'gray-matter';

register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === 'cloudflare:workers') return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }') };
  return next(spec, ctx);
}`));
globalThis.WebSocketRequestResponsePair = class {};
crypto.subtle.timingSafeEqual = (a, b) => nodeCrypto.timingSafeEqual(a, b);
const { default: worker, Vault } = await import('../worker/index.js');

function fakeCtx() {
  const db = new DatabaseSync(':memory:');
  const sockets = [];
  let alarm = null;
  return {
    storage: {
      sql: {
        exec(q, ...args) {
          if (!args.length && q.split(';').filter((s) => s.trim()).length > 1) { db.exec(q); return { toArray: () => [] }; }
          const st = db.prepare(q);
          return /^\s*SELECT/i.test(q) ? { toArray: () => st.all(...args) } : (st.run(...args), { toArray: () => [] });
        },
      },
      transactionSync: (fn) => fn(),
      getAlarm: async () => alarm,
      setAlarm: async (t) => { alarm = t; },
    },
    acceptWebSocket: (ws, tags) => sockets.push({ ws, tags }),
    getWebSockets: () => sockets.map((s) => s.ws),
    getTags: (ws) => sockets.find((s) => s.ws === ws).tags,
    setWebSocketAutoResponse() {},
    clearAlarm() { alarm = null; },
  };
}

const ctx = fakeCtx();
const env = { PASSWORD: 'correct horse' };
const vault = new Vault(ctx, env);
env.VAULT = { idFromName: () => 'main', get: () => vault };
const call = (path, init = {}, auth = true) => worker.fetch(new Request(`https://margo.test${path}`,
  { ...init, headers: { ...(auth ? { Authorization: 'Bearer correct horse' } : {}), ...init.headers } }), env);
const put = (o, headers = {}) => call(`/api/objects/${o.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(o) }).then((r) => r.json());
const del = (id, headers = {}) => call('/api/objects/batch', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ delete: [id] }) });
const tick = () => new Promise((r) => setTimeout(r, 5));

// ── 로그인 ──
assert.equal((await call('/api/objects', {}, false)).status, 401, '로그인 없이는 막힘');
assert.equal((await call('/api/objects', { headers: { Authorization: 'Bearer nope' } }, false)).status, 401);
assert.equal((await call('/api/login', { method: 'POST', body: JSON.stringify({ password: 'nope' }) }, false)).status, 401);
const good = await call('/api/login', { method: 'POST', body: JSON.stringify({ password: 'correct horse' }) }, false);
const cookie = good.headers.get('Set-Cookie');
assert.match(cookie, /^margo=[0-9a-f]{64}; .*HttpOnly; Secure/);
assert.equal((await call('/api/objects', { headers: { Cookie: cookie.split(';')[0] } }, false)).status, 200, '쿠키로 들어감');
assert.equal((await call('/api/objects', { headers: { Cookie: 'margo=00' } }, false)).status, 401, '가짜 쿠키는 막힘');

// 로그아웃: 쿠키를 지우라고 알려 줌 (로그인 안 된 상태에서도 됨)
const out = await call('/api/logout', { method: 'POST' }, false);
assert.equal(out.status, 200);
assert.match(out.headers.get('Set-Cookie'), /^margo=; .*Max-Age=0; HttpOnly/);

// ── 저장 규칙 (server.js와 같음) ──
const a = await put({ id: 'a', kind: 'page', parent: null, title: '일기', content: '첫 줄', icon: '📓' });
assert.ok(a.created && a.updated);
await tick();
const m = await put({ ...a, order: 3, meta: true });
assert.equal(m.updated, a.updated, 'meta는 수정 시각을 안 바꿈');
assert.equal(m.meta, undefined);
const n = await put({ ...m, icon: null });
assert.equal(n.icon, undefined, 'null = 속성 삭제');
assert.equal(n.parent, null, 'parent는 null 유지');
const imported = await put({ id: 'old', kind: 'page', title: '옛 글', content: 'x', created: '2025-01-01T00:00:00.000Z', updated: '2025-02-01T00:00:00.000Z', meta: true });
assert.equal(imported.updated, '2025-02-01T00:00:00.000Z', '옮겨 오기(meta)는 원래 수정 시각 유지');
assert.equal(imported.created, '2025-01-01T00:00:00.000Z');

// ── 실시간: 보낸 기기 빼고 알림 ──
const got = { A: [], B: [] };
ctx.acceptWebSocket({ send: (t) => got.A.push(JSON.parse(t)) }, ['A']);
ctx.acceptWebSocket({ send: (t) => got.B.push(JSON.parse(t)) }, ['B']);
await tick();
const b1 = await put({ ...n, content: 'A가 고침', base: n.updated }, { 'X-Client': 'A' });
assert.equal(b1.conflict, undefined, '기준이 맞으면 그냥 저장');
assert.equal(got.A.length, 0, '보낸 기기에는 안 보냄');
assert.equal(got.B[0].objs[0].content, 'A가 고침');

// ── 충돌: B가 예전 기준(n.updated)으로 다른 내용을 보냄 → 덮어쓰지 않고 사본 ──
await tick();
const b2 = await put({ ...n, content: 'B가 고침', base: n.updated }, { 'X-Client': 'B' });
assert.ok(b2.conflict, '충돌 표시');
assert.equal(b2.content, 'A가 고침', '서버 글은 그대로');
const all = await (await call('/api/objects')).json();
const copy = all.find((o) => o.id === b2.conflict);
assert.equal(copy.title, '일기 (충돌 사본)');
assert.equal(copy.content, 'B가 고침', 'B의 글도 안 잃음');
assert.notEqual(copy.created, n.created);
assert.equal(got.A.at(-1).objs.length, 2, 'A에게 원래 글 + 사본 알림');
// 같은 내용이면 충돌 아님, meta도 충돌 아님
assert.equal((await put({ ...n, content: 'A가 고침', base: n.updated })).conflict, undefined);
assert.equal((await put({ ...n, content: 'A가 고침', order: 9, base: 'old', meta: true })).conflict, undefined);
// 데이터베이스·보기는 사본 대신 나중 것이 이김
await put({ id: 'db', kind: 'database', title: '할 일', content: '' });
assert.equal((await put({ id: 'db', kind: 'database', title: '할 일', content: 'x', base: 'old' })).conflict, undefined);

// ── 고친 칸만 얹기: 앱(store.js)은 고치기 시작한 사본(from)과 비교한 changed·baseHash를 같이 보냄 ──
// A는 온라인으로 먼저 고치고, B는 같은 사본(w0)에서 오프라인으로 고친 뒤 늦게 보냄
const { syncBase, changedKeys } = await import('../src/model.js');
const fromB = (from, o, extra = {}) => {
  const changed = changedKeys(syncBase(from), o);
  return put({ ...o, changed, ...(changed.includes('content') ? { baseHash: syncBase(from).hash } : {}), base: from.updated, ...extra });
};
const twoDevices = async (id, a) => {
  const first = await put({ id, kind: 'page', parent: null, title: '일정', content: '처음', props: { 상태: '할 일', 장소: '집' } });
  await tick();
  await put({ ...first, ...a, base: first.updated });
  await tick();
  return first;
};
// ① B는 속성·제목만: 충돌 사본 없이 A의 본문·속성 위에 B가 고친 칸만
let w0 = await twoDevices('s1', { content: 'A가 고친 본문', props: { 상태: '진행', 장소: '집' } });
let w = await fromB(w0, { ...w0, title: 'B 제목', props: { 상태: '할 일', 장소: '회사' } });
assert.equal(w.conflict, undefined, '본문을 안 고쳤으면 충돌 아님');
assert.equal(w.content, 'A가 고친 본문', 'A의 본문 그대로');
assert.equal(w.title, 'B 제목');
assert.deepEqual(w.props, { 상태: '진행', 장소: '회사' }, 'A가 고친 상태 + B가 고친 장소');
// ② 속성 키: A가 더한 키는 남고, B가 지운 키는 지워짐
w0 = await twoDevices('s2', { props: { 상태: '할 일', 장소: '집', 마감: '2026-10-30' } });
w = await fromB(w0, { ...w0, props: { 상태: '할 일' } });
assert.deepEqual(w.props, { 상태: '할 일', 마감: '2026-10-30' });
// ③ B만 본문을 고침(A는 속성만): 서버 본문이 B의 기준 그대로(baseHash 같음) → 사본 없이 반영
w0 = await twoDevices('s3', { props: { 상태: '진행', 장소: '집' } });
w = await fromB(w0, { ...w0, content: 'B가 고친 본문' });
assert.equal(w.conflict, undefined, 'A가 본문을 안 고쳤으면 충돌 아님');
assert.equal(w.content, 'B가 고친 본문');
assert.equal(w.props.상태, '진행', 'A의 속성 그대로');
// ④ 둘 다 본문을 고침: 원본은 A의 본문 + B의 제목·속성, B의 본문은 사본으로
w0 = await twoDevices('s4', { content: 'A가 고친 본문' });
w = await fromB(w0, { ...w0, title: 'B 제목', content: 'B가 고친 본문', props: { 상태: '완료', 장소: '집' } });
assert.ok(w.conflict, '본문 충돌');
assert.equal(w.content, 'A가 고친 본문');
assert.equal(w.title, 'B 제목', '본문 말고 고친 칸은 원본에도');
assert.equal(w.props.상태, '완료');
const objs2 = await (await call('/api/objects')).json();
const copy4 = objs2.find((o) => o.id === w.conflict);
assert.equal(copy4.content, 'B가 고친 본문', 'B의 본문은 사본에');
assert.equal(copy4.title, 'B 제목 (충돌 사본)');
assert.deepEqual(copy4.props, { 상태: '완료', 장소: '집' });
// ⑤ 낡은 사본으로 순서만 바꿈(meta): 옛 본문이 A의 본문을 덮지 않음
w0 = await twoDevices('s5', { content: 'A가 고친 본문' });
const before5 = (await (await call('/api/objects')).json()).find((o) => o.id === 's5');
w = await fromB(w0, { ...w0, order: 7 }, { meta: true });
assert.equal(w.content, 'A가 고친 본문', 'meta 저장도 고친 칸만');
assert.equal(w.order, 7);
assert.equal(w.updated, before5.updated, 'meta는 수정 시각 그대로');

// ── 삭제 ──
await put({ id: 'gone', kind: 'page', title: '지울 것', content: '' });
assert.equal((await del('gone', { 'X-Client': 'A' })).status, 200);
assert.ok(!(await (await call('/api/objects')).json()).some((o) => o.id === 'gone'));
assert.deepEqual(got.B.at(-1), { objs: [], deleted: ['gone'] });
assert.equal(ctx.storage.sql.exec('SELECT id FROM trash').toArray()[0].id, 'gone', '서버 휴지통에 남음');

// ── 여러 개 한꺼번에 (POST /api/objects/batch): 트랜잭션 한 번 + 실시간 알림 한 번, 객체마다 규칙은 하나씩과 같음 ──
await put({ id: 'bx', kind: 'page', parent: null, title: '지울 것', content: '' });
const k0 = await put({ id: 'bc', kind: 'page', parent: null, title: '충돌 시험', content: '처음' });
await tick();
await put({ ...k0, content: 'A가 먼저', base: k0.updated });
await tick();
got.A.length = 0; got.B.length = 0;
const bres = await (await call('/api/objects/batch', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Client': 'A' }, body: JSON.stringify({
  put: [{ id: 'b1', kind: 'page', parent: null, title: '하나', content: '1' }, { id: 'b2', kind: 'page', parent: null, title: '둘', content: '2' },
    { ...k0, content: 'B가 늦게', base: k0.updated }],
  delete: ['bx'],
}) })).json();
assert.deepEqual(bres.put.map((o) => o.id), ['b1', 'b2', 'bc'], '보낸 순서대로 결과');
assert.ok(bres.put[2].conflict, '묶음 안에서도 충돌 사본');
assert.equal(bres.put[2].content, 'A가 먼저', '서버 글은 그대로');
const afterBatch = await (await call('/api/objects')).json();
assert.ok(['b1', 'b2'].every((id) => afterBatch.some((o) => o.id === id)) && !afterBatch.some((o) => o.id === 'bx'), '저장·삭제 한꺼번에');
assert.equal(afterBatch.find((o) => o.id === bres.put[2].conflict).content, 'B가 늦게', 'B의 글은 사본에');
await tick();
assert.equal(got.A.length, 0, '보낸 기기에는 안 보냄');
assert.equal(got.B.length, 1, '다른 기기엔 알림 한 번');
assert.deepEqual(got.B[0].objs.map((o) => o.id).sort(), ['b1', 'b2', 'bc', bres.put[2].conflict].sort());
assert.deepEqual(got.B[0].deleted, ['bx']);

// ── 변경분만 받기: 저장·삭제마다 순번(seq)이 오르고, ?since=로 그 뒤 것만 ──
const whole = await call('/api/objects');
const s0 = Number(whole.headers.get('X-Seq'));
assert.ok(Array.isArray(await whole.json()) && s0 > 0, '전체는 배열 + X-Seq');
await put({ id: 'd1', kind: 'page', title: '새 글', content: '' });
await put({ id: 'd2', kind: 'page', title: '지울 글', content: '' });
await del('d2');
const d = await (await call(`/api/objects?since=${s0}`)).json();
assert.deepEqual(d.objs.map((o) => o.id), ['d1'], '그 뒤 바뀐 것만');
assert.deepEqual(d.deleted, ['d2'], '완전히 지운 id');
assert.equal(d.seq, s0 + 3);
assert.deepEqual(await (await call(`/api/objects?since=${d.seq}`)).json(), { seq: d.seq, objs: [], deleted: [] }, '바뀐 게 없으면 빈 목록');
await put({ id: 'd2', kind: 'page', title: '되살림', content: '' });
const d2 = await (await call(`/api/objects?since=${d.seq}`)).json();
assert.deepEqual([d2.objs.map((o) => o.id), d2.deleted], [['d2'], []], '다시 생기면 삭제 기록에서 빠짐');
for (const bad of [d2.seq + 1, 'x', '-1', '']) assert.ok(Array.isArray(await (await call(`/api/objects?since=${bad}`)).json()), `since=${bad} → 전체`);
await put({ id: 'd1', kind: 'page', title: '새 글', content: '', trashed: '2026-01-01T00:00:00.000Z', meta: true });
assert.equal((await (await call(`/api/objects?since=${d2.seq}`)).json()).objs[0].trashed, '2026-01-01T00:00:00.000Z', 'meta(휴지통·순서)도 순번이 오름');

// ── 첨부: 1MB씩 나눠 저장, 그대로 돌려줌 ──
const big = nodeCrypto.randomBytes(2.5 * 1024 * 1024);
const up = await (await call('/api/files?name=사진.png', { method: 'POST', body: big })).json();
assert.match(decodeURIComponent(up.url), /^\/files\/[a-z0-9]+-사진\.png$/);
assert.equal(ctx.storage.sql.exec('SELECT COUNT(*) AS n FROM files').toArray()[0].n, 3);
const back = await call(up.url);
assert.equal(back.headers.get('Content-Type'), 'image/png');
assert.equal(back.headers.get('Content-Security-Policy'), 'sandbox');
assert.equal(back.headers.get('Content-Length'), String(big.length), '조각으로 흘려보내도 크기는 알려 줌');
assert.ok(Buffer.from(await back.arrayBuffer()).equals(big), '내용 같음');
assert.equal((await call('/api/files?name=큰.bin', { method: 'POST', body: new Uint8Array((25 << 20) + 1) })).status, 413, '25MB 넘으면 거절');
const kept = await (await call('/api/files?as=lx3-font.woff2&name=font.woff2', { method: 'POST', body: 'abc' })).json();
assert.equal(kept.url, '/files/lx3-font.woff2', 'as: 원래 이름 유지');
assert.equal((await call('/files/없음.png')).status, 404);
assert.equal((await call('/files/x.png', {}, false)).status, 401, '첨부도 로그인 필요');

// ── 드라이브 사본 (가짜 구글) ──
const drive = [];
let nextId = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  const body = init.body instanceof Blob ? await init.body.text() : String(init.body ?? '');
  drive.push({ url, method: init.method ?? 'GET', body, raw: init.body });
  if (url.includes('oauth2')) return Response.json({ access_token: 'tok' });
  if (init.method === 'PATCH') return Response.json({});
  return Response.json({ id: `d${++nextId}` });
};
const names = () => drive.filter((c) => c.method === 'POST' && !c.url.includes('oauth2')).map((c) => /"name":"([^"]+)"/.exec(c.body)?.[1]);
Object.assign(env, { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'r' });
await put({ id: 'row', kind: 'page', parent: 'db', title: '장보기', content: '우유' });
await put({ id: 'v', kind: 'view', parent: 'db', name: '전체' });
await vault.alarm();
const made = names();
for (const x of ['Margo 노트', 'pages', '일기.md', '일기 (충돌 사본).md', 'databases', '할 일', '장보기.md', 'views', '전체.md', 'files', 'lx3-font.woff2']) assert.ok(made.includes(x), `드라이브에 ${x}`);
assert.match(drive.find((c) => c.body.includes('"name":"장보기.md"')).body, /title: 장보기[\s\S]*우유/, '.md 형식');
const photo = drive.find((c) => c.body.includes(`"name":"${decodeURIComponent(up.url).slice('/files/'.length)}"`));
assert.ok(Buffer.from(await photo.raw.arrayBuffer()).includes(big), '여러 조각 첨부도 드라이브에 바이트 그대로');
assert.match(drive.find((c) => c.body.includes('"name":"할 일.md"')).body, /folder: 할 일/, 'DB 파일에 폴더 이름');

drive.length = 0;
await vault.alarm();
assert.equal(drive.length, 0, '바뀐 게 없으면 구글에 아무것도 안 보냄(로그인 요청도)');

// 예전 형식 기록(.md 해시만) → 내용이 같으면 다시 올리지 않고 기록만 새 형식으로 (배포 직후 전체 재업로드 방지)
const { content: rowBody = '', ...rowFront } = JSON.parse(ctx.storage.sql.exec("SELECT json FROM objects WHERE id = 'row'").toArray()[0].json);
ctx.storage.sql.exec("UPDATE backup SET ver = ? WHERE key = 'row'", nodeCrypto.createHash('sha1').update(matter.stringify(rowBody, rowFront)).digest('hex'));
await vault.alarm();
assert.equal(drive.length, 0, '예전 기록도 내용이 같으면 안 올림');
assert.match(ctx.storage.sql.exec("SELECT ver FROM backup WHERE key = 'row'").toArray()[0].ver, /^s\d+\|[0-9a-f]{40}$/, '기록은 새 형식으로');

drive.length = 0;
await put({ id: 'row', kind: 'page', parent: 'db', title: '장보기 목록', content: '우유' });
await del('old');
await vault.alarm();
const moved = drive.filter((c) => c.method === 'PATCH' && !c.url.includes('/upload/'));
assert.ok(moved.some((c) => c.body.includes('장보기 목록.md')), '제목 바뀌면 이름 바꿈');
assert.ok(!moved.find((c) => c.body.includes('장보기 목록.md')).url.includes('Parents'), '같은 폴더 안이면 이름만 (같은 폴더를 넣고 빼지 않음)');
assert.ok(names().includes('.trash'), '앱에서 지운 건 .trash 폴더로');
assert.ok(moved.some((c) => c.url.includes('addParents') && c.url.includes('removeParents')), '다른 폴더로는 옮김');
assert.ok(drive.some((c) => c.method === 'PATCH' && c.url.includes('/upload/')), '내용 갱신');

// 한 번에 바깥 요청 40개 언저리에서 끊고 이어서
for (let i = 0; i < 60; i++) await put({ id: `bulk${i}`, kind: 'page', title: `글 ${i}`, content: String(i) });
drive.length = 0;
ctx.clearAlarm();
await vault.alarm();
assert.ok(drive.length <= 46, `한 번에 ${drive.length}개`);
assert.ok(await ctx.storage.getAlarm(), '남은 건 이어서 예약');
for (let i = 0; i < 5; i++) await vault.alarm();
assert.equal(names().filter((x) => /^글 \d+\.md$/.test(x)).length, 60, '결국 다 올라감');

globalThis.fetch = async () => new Response('nope', { status: 500 });
ctx.clearAlarm();
await put({ id: 'bulk0', kind: 'page', title: '글 0', content: '바뀜' });
await vault.alarm();
const st = await (await call('/api/backup')).json();
assert.match(st.error, /드라이브 500/, '실패는 기록하고');
assert.ok(st.next > Date.now() + 5 * 60_000, '10분 뒤 다시 시도');
globalThis.fetch = realFetch;

// ── 예전 표(seq 열 없음)에서 시작: 열을 붙이고 기존 행에 번호를 매김, 다시 켜도 그대로 ──
const oldCtx = fakeCtx();
oldCtx.storage.sql.exec(`CREATE TABLE objects (id TEXT PRIMARY KEY, json TEXT NOT NULL);
  INSERT INTO objects VALUES ('p1', '{"id":"p1","kind":"page","title":"하나"}');
  INSERT INTO objects VALUES ('p2', '{"id":"p2","kind":"page","title":"둘"}');`);
const seqsOf = () => oldCtx.storage.sql.exec('SELECT seq FROM objects ORDER BY id').toArray().map((r) => r.seq);
const v1 = new Vault(oldCtx, { PASSWORD: 'x' });
const seqs = seqsOf();
assert.ok(seqs.every((x) => x > 0) && new Set(seqs).size === 2, '기존 행에 순번');
assert.equal(v1.seq, Math.max(...seqs));
assert.equal(new Vault(oldCtx, { PASSWORD: 'x' }).seq, v1.seq, '다시 켜도 순번 유지');
assert.deepEqual(seqsOf(), seqs);

// ── 완전히 지운 항목 보관분(trash)은 30일 뒤 비움 (DO가 깰 때) ──
ctx.storage.sql.exec("INSERT INTO trash VALUES ('t-old', '{}', ?), ('t-new', '{}', ?)", new Date(Date.now() - 31 * 864e5).toISOString(), new Date().toISOString());
assert.ok(ctx.storage.sql.exec('SELECT COUNT(*) AS n FROM trash').toArray()[0].n > 2, '앞에서 지운 것도 보관돼 있음');
new Vault(ctx, env);
assert.deepEqual(ctx.storage.sql.exec("SELECT id FROM trash WHERE id LIKE 't-%'").toArray().map((r) => r.id), ['t-new'], '30일 지난 것만 비움');
assert.ok(ctx.storage.sql.exec("SELECT COUNT(*) AS n FROM trash WHERE id NOT LIKE 't-%'").toArray()[0].n > 0, '최근에 지운 건 남김');

// ── 비밀번호 대입 막기: Vault 한 곳에서 차례로 확인. 3번 틀리면 잠깐 잠금(그동안은 맞는 비밀번호도 429) ──
const tryLogin = (pw, headers = {}) => call('/api/login', { method: 'POST', headers, body: JSON.stringify({ password: pw }) }, false);
assert.equal((await tryLogin('correct horse', { Origin: 'https://evil.example' })).status, 403, '다른 사이트에서 온 로그인 거절');
assert.equal((await call('/api/logout', { method: 'POST', headers: { Origin: 'https://evil.example' } }, false)).status, 403, '로그아웃도');
assert.equal((await call('/api/logout', { method: 'POST', headers: { Origin: 'https://margo.test' } }, false)).status, 200, '같은 사이트는 됨');
const burst = (await Promise.all(Array.from({ length: 8 }, (_, i) => tryLogin(`guess${i}`)))).map((r) => r.status);
assert.deepEqual([burst.filter((s) => s === 401).length, burst.filter((s) => s === 429).length], [3, 5], '동시에 넣어도 3번만 확인되고 나머지는 거절');
assert.equal((await tryLogin('correct horse')).status, 429, '잠긴 동안은 맞는 비밀번호도');
assert.equal((await call('/api/objects', { headers: { Authorization: 'Bearer correct horse' } }, false)).status, 429, 'Bearer도 같은 잠금');
assert.equal((await call('/api/objects', { headers: { Cookie: cookie.split(';')[0] } }, false)).status, 200, '이미 로그인한 기기(쿠키)는 그대로');
const from = (ip) => ({ 'CF-Connecting-IP': ip });
assert.equal((await tryLogin('correct horse', from('203.0.113.9'))).status, 200, '잠금은 보낸 곳(IP)마다: 남이 틀려도 내 로그인은 됨');
assert.equal((await call('/api/objects', { headers: { Authorization: 'Bearer correct horse', ...from('203.0.113.9') } }, false)).status, 200, '다른 곳의 MCP(Bearer)도');
for (let i = 0; i < 3; i++) await tryLogin('wrong', from('2001:db8:1:2::5'));
assert.equal((await tryLogin('correct horse', from('2001:db8:1:2:abcd::9'))).status, 429, 'IPv6는 /64를 한 곳으로 (주소만 바꿔 피하지 못하게)');
assert.equal((await tryLogin('correct horse', from('2001:db8:1:3::5'))).status, 200, '옆 /64는 따로');
await new Promise((r) => setTimeout(r, 1100));
assert.equal((await tryLogin('correct horse')).status, 200, '잠금이 풀리면 로그인');
assert.equal((await tryLogin('wrong')).status, 401, '성공하면 횟수가 처음부터(바로 안 잠김)');

// ── 앱 저장소(store.js): 늦게 도착한 옛 목록이 방금 저장된 글을 되돌리지 않음 ──
// 목록 요청이 저장보다 먼저 서버에 닿고 답은 나중에 오면, 그대로 받을 경우 화면·기준이 옛 글로 돌아가
// 편집기는 옛 글을 다시 불러오고(쓰던 글은 「(충돌 사본)」으로) 다음 저장은 서버에서 또 「(충돌 사본)」이 됨
const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
const bus = new EventTarget();
globalThis.addEventListener = bus.addEventListener.bind(bus);
globalThis.dispatchEvent = bus.dispatchEvent.bind(bus);
let hold = null; // 이 주소로 시작하는 요청은 서버가 처리한 뒤 답만 붙잡아 둠
globalThis.fetch = async (url, init = {}) => {
  const r = await call(String(url), { ...init, headers: { ...init.headers, ...from('198.51.100.7') } });
  if (hold && String(url).startsWith(hold.path)) { const h = hold; hold = null; h.served(); await h.until; }
  return r;
};
const S = await import('../src/store.js');
await S.init();
const race = await put({ id: 'race', kind: 'page', parent: null, title: '경주 일기', content: '하나' });
await S.fetchAll();
S.queuePut({ ...race, content: '하나 둘' });
await S.flush(() => {});
let release, served;
const reached = new Promise((r) => { served = r; });
hold = { path: '/api/objects?since=', served, until: new Promise((r) => { release = r; }) };
const late = S.fetchAll(); // 서버는 지금 글 '하나 둘'을 돌려주지만 답은 붙잡힘
await reached;
S.queuePut({ ...race, content: '하나 둘 셋' });
await S.flush(() => {});
release();
const shown = (await late) ?? S.cached();
assert.equal(shown.find((o) => o.id === 'race').content, '하나 둘 셋', '늦게 온 옛 글이 화면을 되돌리지 않음');
S.queuePut({ ...race, content: '하나 둘 셋 넷' });
await S.flush(() => {});
const after = await (await call('/api/objects')).json();
assert.equal(after.find((o) => o.id === 'race').content, '하나 둘 셋 넷', '다음 저장도 그대로 반영');
assert.ok(!after.some((o) => o.title === '경주 일기 (충돌 사본)'), '내 글끼리 충돌 사본이 안 생김');

// ── 앱 저장소(store.js): 지운 칸은 서버에서도 지워짐 ──
// 보기 설정을 기본값으로 되돌리면 앱은 그 칸을 뺀 객체를 저장함({ ...view, vlines: undefined }). 서버는 받은 칸을 옛 것 위에 얹으므로
// 빠진 칸을 null로 보내지 않으면 서버에 옛 값이 남아, 화면에선 바뀐 듯하다가 새로 고치면 되돌아옴
const lined = await put({ id: 'lined', kind: 'view', parent: 'a', name: '표', type: 'table', vlines: false, groupBy: 'kd', wrap: false });
await S.fetchAll();
const { vlines: _v, ...noLines } = lined;
S.queuePut({ ...noLines, groupBy: undefined });
await S.flush(() => {});
const pruned = (await (await call('/api/objects')).json()).find((o) => o.id === 'lined');
assert.deepEqual(['vlines', 'groupBy', 'wrap', 'type'].map((k) => pruned[k]), [undefined, undefined, false, 'table'], '뺀 칸만 서버에서 지워짐');
assert.ok(!('vlines' in S.cached().find((o) => o.id === 'lined')), '이 기기 사본에서도');
// 그사이 다른 기기가 다른 칸을 고쳤어도(옛 기준으로 보냄): 내가 뺀 칸만 지워지고 그 기기가 고친 칸은 그대로
await put({ ...pruned, name: '다른 기기가 고친 이름' });
const { wrap: _w, ...noWrap } = S.cached().find((o) => o.id === 'lined');
S.queuePut(noWrap);
await S.flush(() => {});
const merged = (await (await call('/api/objects')).json()).find((o) => o.id === 'lined');
assert.deepEqual([merged.wrap, merged.name], [undefined, '다른 기기가 고친 이름'], '옛 기준으로 보내도 뺀 칸만 지워짐');

// ── 홈 화면 위젯: 위젯 열쇠(android/build.sh와 같은 방법으로 만듦)로 그 DB의 최신 항목 하나만 ──
await put({ id: 'brief', kind: 'database', title: '브리핑', schema: { properties: [{ id: 'title', name: '인사말', type: 'title' },
  { id: 'd', name: '날짜', type: 'date' }, { id: 't', name: '오늘 일정', type: 'text' }] } });
await put({ id: 'b1', kind: 'page', parent: 'brief', title: '어제 인사', props: { 날짜: '2026-11-08', '오늘 일정': '없음' } });
await put({ id: 'b2', kind: 'page', parent: 'brief', title: '오늘 인사', props: { 날짜: '2026-11-09', '오늘 일정': '18:00 마감' } });
await put({ id: 'b3', kind: 'page', parent: 'brief', title: ' ', props: { 날짜: '2026-11-10' } }); // 제목 없는 건 문구가 아님
await put({ id: 'b0', kind: 'page', parent: 'brief', title: '옛 인사', props: { 날짜: '2026-11-01' } }); // 늦게 만들어도 날짜가 이르면 아님
const widgetKey = (db) => nodeCrypto.createHmac('sha256', env.PASSWORD).update(`widget:${db}`).digest('hex');
const widget = (db, key) => worker.fetch(new Request(`https://margo.test/api/widget?db=${db}`, { headers: key ? { 'X-Widget-Key': key } : {} }), env);
assert.deepEqual(await (await widget('brief', widgetKey('brief'))).json(), { id: 'b2', title: '오늘 인사', info: '2026-11-09 · 18:00 마감' });
assert.equal((await widget('brief')).status, 401, '열쇠 없으면 막힘');
assert.equal((await widget('a', widgetKey('brief'))).status, 401, '그 열쇠로 다른 페이지·DB는 못 읽음');
assert.equal((await widget('brief', widgetKey('brief').replace(/^./, (c) => (c === '0' ? '1' : '0')))).status, 401);
assert.equal((await widget('nope', widgetKey('nope'))).status, 404, '없는 DB');
// 일정 DB도 같이(위젯 「다가오는 일정」): 열쇠가 두 DB를 함께 묶음 → 브리핑만 읽는 열쇠로는 일정을 못 읽음
await put({ id: 'cal', kind: 'database', title: '일정', schema: { properties: [{ id: 'title', name: '이름', type: 'title' }, { id: 'd', name: '날짜', type: 'date' }] } });
await put({ id: 'c1', kind: 'page', parent: 'cal', title: '지난 일', props: { 날짜: '2000-01-01' } });
await put({ id: 'c2', kind: 'page', parent: 'cal', title: '먼 일', props: { 날짜: '2999-01-01' } });
const both = (key) => worker.fetch(new Request('https://margo.test/api/widget?db=brief&cal=cal', { headers: { 'X-Widget-Key': key } }), env);
const withCal = await (await both(widgetKey('brief:cal'))).json();
assert.equal(withCal.title, '오늘 인사');
assert.deepEqual(withCal.events.map((e) => e.id), ['c2'], '지난 일정은 빠짐');
assert.equal((await both(widgetKey('brief'))).status, 401, '브리핑만 읽는 열쇠로는 일정을 못 읽음');

console.log('worker 점검 통과');
