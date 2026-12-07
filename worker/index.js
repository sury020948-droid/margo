// Cloudflare Worker: 앱 화면 + 노트 API. 서버를 켜 두지 않아도 모든 기기가 여기로 동기화함.
//   노트·첨부 = Durable Object(Vault) 하나의 SQLite → 쓰기가 한 줄로 서서 순서대로 처리됨 (server.js의 lock 역할)
//   실시간   = WebSocket(/api/live): 누가 바꾸면 다른 기기에 바뀐 항목을 바로 보냄
//   로그인   = 비밀번호(PASSWORD 비밀값) → 1년짜리 쿠키. MCP는 Authorization: Bearer <PASSWORD>
//   드라이브 = 바뀐 것만 골라 .md 사본으로 (drive.js)
//   일반 클로드 = /mcp/<MCP_KEY> 원격 MCP (도구는 mcp-server/tools.js, 클로드 코드용과 같음)
// 앱이 부르는 주소(/api/objects, /api/files, /files)는 server.js와 같음.
import { DurableObject } from 'cloudflare:workers';
import { backup } from './drive.js';
import { createServer, WebStandardStreamableHTTPServerTransport } from '../mcp-server/tools.js';
import { textHash, buildCtx, latestRow, upcoming, todayKST, propsOf, toText, value } from '../src/model.js';

const enc = new TextEncoder();
const same = (a, b) => {
  const x = enc.encode(a), y = enc.encode(b);
  return x.length === y.length && crypto.subtle.timingSafeEqual(x, y);
};
// 비밀번호로 서명한 값: 쿠키(margo-session)와 홈 화면 위젯 열쇠(widget:<DB id>). 비밀번호를 바꾸면 모든 기기가 다시 로그인해야 하고 위젯도 다시 빌드해야 함.
async function sign(pw, msg = 'margo-session') {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(msg)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
// 쿠키는 서명값이라 여기서 바로 확인. 비밀번호(로그인·Bearer)는 Vault.guard가 한 곳에서 차례로 확인
async function cookieOk(req, env) {
  const c = /(?:^|;\s*)margo=([0-9a-f]+)/.exec(req.headers.get('Cookie') ?? '')?.[1] ?? '';
  return same(c, await sign(env.PASSWORD));
}
// 다른 사이트에서 보낸 로그인·로그아웃은 거절 (브라우저는 POST에 Origin을 붙임. 없으면 앱 밖 도구라 그대로)
const crossOrigin = (req, url) => { const o = req.headers.get('Origin'); return !!o && o !== url.origin; };
// 비밀번호 틀린 횟수를 셀 곳: IP(Cloudflare가 넣는 값이라 보낸 쪽이 못 바꿈). IPv6는 앞 64비트 — 한 기기·집이 통째로 받는 범위라 주소만 바꿔 피하지 못하게
const ipOf = (req) => {
  const ip = req.headers.get('CF-Connecting-IP') || 'local';
  if (!ip.includes(':')) return ip;
  const [a, b = ''] = ip.split('::'), h = a ? a.split(':') : [], t = b ? b.split(':') : [];
  return [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t].slice(0, 4).join(':');
};
const vaultOf = (env) => env.VAULT.get(env.VAULT.idFromName('main'));

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!env.PASSWORD) return new Response('PASSWORD 비밀값이 설정되지 않았어요.', { status: 500 });
    const isLogin = url.pathname === '/api/login' && req.method === 'POST', isLogout = url.pathname === '/api/logout' && req.method === 'POST';
    if ((isLogin || isLogout) && crossOrigin(req, url)) return Response.json({ error: '다른 사이트에서 온 요청이에요' }, { status: 403 });
    if (isLogin) {
      const r = await vaultOf(env).fetch(req); // 보낸 곳(CF-Connecting-IP)을 Vault.guard가 봐야 해서 그대로 넘김
      if (!r.ok) return r; // 401 틀림 · 429 잠시 잠김
      const cookie = `margo=${await sign(env.PASSWORD)}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`;
      return Response.json({ ok: true }, { headers: { 'Set-Cookie': cookie } });
    }
    // 쿠키는 HttpOnly라 화면(JS)에서 못 지움 → 서버가 지우라고 알려 줌. 이미 만료됐어도 되게 로그인 확인보다 먼저
    if (isLogout) {
      return Response.json({ ok: true }, { headers: { 'Set-Cookie': 'margo=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax' } });
    }
    // claude.ai 커넥터는 Authorization 헤더를 못 붙임 → 주소 속 비밀값으로 확인
    // ponytail: 주소가 새면 누구나 접근. 여럿이 쓰거나 불안하면 OAuth로
    const mcp = /^\/mcp\/([^/]+)$/.exec(url.pathname)?.[1];
    if (mcp && env.MCP_KEY && same(mcp, env.MCP_KEY)) {
      const vault = vaultOf(env);
      const api = async (path, init = {}) => {
        const r = await vault.fetch(new Request(new URL(path, url), init));
        if (!r.ok) throw new Error(`노트 앱 서버 오류 HTTP ${r.status}: ${await r.text()}`);
        return r.json();
      };
      const t = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await createServer(api).connect(t);
      return t.handleRequest(req);
    }
    // 홈 화면 위젯(android/)은 비밀번호 대신 위젯 열쇠(X-Widget-Key = 「widget:DB id[:일정 DB id]」 서명값, android/build.sh가 넣음)
    // → 그 DB의 최신 항목 하나(+ 일정 DB의 다가오는 일정)만 읽힘
    if (url.pathname === '/api/widget') {
      const db = url.searchParams.get('db') ?? '', cal = url.searchParams.get('cal');
      const key = await sign(env.PASSWORD, cal ? `widget:${db}:${cal}` : `widget:${db}`);
      if (!same(req.headers.get('X-Widget-Key') ?? '', key)) return Response.json({ error: '위젯 열쇠가 달라요' }, { status: 401 });
      return vaultOf(env).fetch(req);
    }
    // Bearer(클로드 코드 MCP 등)는 비밀번호 그 자체라 Vault가 확인
    if (!req.headers.has('Authorization') && !(await cookieOk(req, env))) return Response.json({ error: '로그인이 필요해요' }, { status: 401 });
    return vaultOf(env).fetch(req);
  },
};

const safeName = (s) => String(s ?? '').replace(/[\/\\:*?"<>|\x00-\x1f]/g, ' ').replace(/^\.+/, '').trim().slice(0, 80);
const CHUNK = 1 << 20; // SQLite 한 칸에 2MB까지라 1MB씩 나눠 저장
// ponytail: 올릴 때 파일을 통째로 메모리에 올리고, 드라이브 백업도 크기 두 배쯤 씀(DO 128MB) → 25MB까지. 더 큰 파일이 필요하면 R2로
const MAX_FILE = 25 << 20;
const MAX_MSG = 900_000; // WebSocket 메시지 한도(1MB) 아래. 넘으면 "다시 받아"만 보냄
// 보낸 기기가 고친 칸만 (Vault.put): 칸은 그 값(보낸 것에 없으면 null = 지움), 'props.<이름>'은 지금 속성 위에 그 이름만
const onlyChanged = (prev, all, changed) => {
  const out = {};
  for (const k of changed) {
    if (!k.startsWith('props.')) { out[k] = all[k] === undefined ? null : all[k]; continue; }
    const n = k.slice(6);
    out.props ??= { ...(prev.props ?? {}) };
    if (all.props?.[n] === undefined) delete out.props[n];
    else out.props[n] = all.props[n];
  }
  return out;
};
const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif',
  pdf: 'application/pdf', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8' };
export const typeOf = (name) => TYPES[name.split('.').pop().toLowerCase()] ?? 'application/octet-stream';

export class Vault extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS objects (id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS trash (id TEXT, json TEXT, deleted TEXT);
      CREATE TABLE IF NOT EXISTS files (name TEXT, idx INTEGER, data BLOB, PRIMARY KEY (name, idx));
      CREATE TABLE IF NOT EXISTS backup (key TEXT PRIMARY KEY, drive TEXT, path TEXT, ver TEXT);
      CREATE TABLE IF NOT EXISTS gone (id TEXT PRIMARY KEY, seq INTEGER NOT NULL);`);
    // 변경 순번(seq): 저장·삭제마다 1씩 올라감. 앱은 ?since=로 마지막으로 받은 순번 뒤에 바뀐 것만 받아 감 (gone = 완전히 지운 id)
    // 예전 표에는 열을 붙이고 기존 행에 한 번 번호를 매김 (이미 있으면 ALTER가 실패 → 건너뜀)
    try { this.sql.exec('ALTER TABLE objects ADD COLUMN seq INTEGER'); this.sql.exec('UPDATE objects SET seq = rowid'); } catch { /* 이미 있음 */ }
    this.sql.exec('CREATE INDEX IF NOT EXISTS objects_seq ON objects (seq)');
    // 완전히 지운 항목의 보관분(trash)은 30일 뒤 비움 — DO가 깰 때마다 (드라이브 백업 알람은 드라이브를 연결했을 때만 돎).
    // gone은 id·순번뿐이라 작고, 비우면 오래 꺼져 있던 기기가 지워진 걸 못 받아 그대로 남으므로 안 비움
    this.sql.exec('DELETE FROM trash WHERE deleted < ?', new Date(Date.now() - 30 * 864e5).toISOString());
    this.fails = new Map(); // 보낸 곳 → 비밀번호 연속 실패 { n, until, at } (guard)
    const top = (t) => this.sql.exec(`SELECT MAX(seq) AS n FROM ${t}`).toArray()[0]?.n ?? 0;
    this.seq = Math.max(top('objects'), top('gone'));
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); // 연결 유지용, DO를 깨우지 않음
  }

  all() { return this.sql.exec('SELECT json FROM objects').toArray().map((r) => JSON.parse(r.json)); }
  get(id) { const r = this.sql.exec('SELECT json FROM objects WHERE id = ?', id).toArray()[0]; return r && JSON.parse(r.json); }

  // 비밀번호 확인(로그인·Bearer). DO 하나가 요청을 차례로 받고 확인이 동기라 동시에 수천 번 보내도 하나씩만 확인됨.
  // 틀린 횟수는 보낸 곳(ipOf)마다: 남이 틀려도 내 기기 로그인·MCP는 안 막힘 (쿠키로 들어온 기기는 원래 여기를 안 거침).
  // 3번까지는 바로, 그 뒤로 틀릴 때마다 1·2·4…초(최대 5분) 동안 그곳은 맞는 비밀번호도 거절(잠긴 동안 맞혔는지 알려 주지 않게).
  // 맞으면 그곳은 처음부터 (DO가 잠들면 모두 초기화)
  guard(pw, ip) {
    const now = Date.now(), f = this.fails.get(ip);
    if (f && now < f.until) {
      const s = Math.ceil((f.until - now) / 1000);
      return Response.json({ error: `비밀번호를 여러 번 틀려서 잠시 막았어요. ${s}초 뒤에 다시 해 주세요.` }, { status: 429, headers: { 'Retry-After': String(s) } });
    }
    if (same(pw, this.env.PASSWORD)) { this.fails.delete(ip); return null; }
    const n = (f?.n ?? 0) + 1;
    this.fails.set(ip, { n, until: n >= 3 ? now + Math.min(1000 * 2 ** (n - 3), 300_000) : 0, at: now });
    // ponytail: 주소를 계속 바꾸는 봇이면 기록이 늘어남 → 천 곳이 넘으면 한 시간 조용한 곳부터 잊음
    if (this.fails.size > 1000) for (const [k, v] of this.fails) if (now - v.at > 3_600_000) this.fails.delete(k);
    return Response.json({ error: '비밀번호가 달라요' }, { status: 401 });
  }

  async fetch(req) {
    const url = new URL(req.url);
    const p = url.pathname;
    const from = req.headers.get('X-Client') ?? '';
    if (p === '/api/login' && req.method === 'POST') {
      const { password } = await req.json().catch(() => ({}));
      return this.guard(String(password ?? ''), ipOf(req)) ?? Response.json({ ok: true });
    }
    const auth = req.headers.get('Authorization');
    if (auth !== null) { const deny = this.guard(auth.replace(/^Bearer /, ''), ipOf(req)); if (deny) return deny; }
    if (p === '/api/live') {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket으로 접속하세요', { status: 426 });
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server, [url.searchParams.get('c') || 'anon']);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (p === '/api/objects' && req.method === 'GET') {
      // 저장된 JSON 글자를 그대로 이어 붙임 (풀었다 다시 묶지 않음)
      const list = (rows) => `[${rows.map((r) => r.json).join(',')}]`;
      const since = url.searchParams.get('since');
      if (/^\d+$/.test(since ?? '') && Number(since) <= this.seq) {
        const objs = this.sql.exec('SELECT json FROM objects WHERE seq > ?', Number(since)).toArray();
        const gone = this.sql.exec('SELECT id FROM gone WHERE seq > ?', Number(since)).toArray().map((r) => r.id);
        return new Response(`{"seq":${this.seq},"objs":${list(objs)},"deleted":${JSON.stringify(gone)}}`, { headers: { 'Content-Type': 'application/json' } });
      }
      // since 없음·이상한 값·서버보다 앞선 순번(초기화 등) → 전체. 배열 그대로라 MCP·옮기기 스크립트와 호환
      return new Response(list(this.sql.exec('SELECT json FROM objects').toArray()), { headers: { 'Content-Type': 'application/json', 'X-Seq': String(this.seq) } });
    }
    // 여러 개 한꺼번에 { put: [객체…], delete: [id…] } → 트랜잭션 한 번 + 실시간 알림 한 번 (앱 store.js flush).
    // 객체마다 규칙은 하나씩 PUT과 같음(충돌 사본 포함). 하나씩 PUT 경로는 MCP 때문에 그대로, 지우기는 이 경로로만
    if (p === '/api/objects/batch' && req.method === 'POST') {
      const { put = [], delete: del = [] } = await req.json();
      const objs = [], out = [];
      this.ctx.storage.transactionSync(() => {
        for (const o of put) {
          const { obj, copy } = this.put(o);
          out.push(copy ? { ...obj, conflict: copy.id } : obj);
          objs.push(obj, ...(copy ? [copy] : []));
        }
        for (const id of del) this.remove(id);
      });
      await this.changed(from, { objs, deleted: del });
      return Response.json({ put: out, deleted: del });
    }
    const m = /^\/api\/objects\/(.+)$/.exec(p);
    if (m && req.method === 'PUT') {
      const { obj, copy } = this.put({ ...(await req.json()), id: decodeURIComponent(m[1]) });
      await this.changed(from, { objs: copy ? [obj, copy] : [obj] });
      return Response.json(copy ? { ...obj, conflict: copy.id } : obj);
    }
    if (p === '/api/files' && req.method === 'POST') {
      const buf = new Uint8Array(await req.arrayBuffer());
      if (buf.length > MAX_FILE) return Response.json({ error: '25MB보다 큰 파일은 올릴 수 없어요' }, { status: 413 });
      // as: 옮겨 오기 스크립트가 원래 파일 이름을 그대로 쓸 때 (본문 속 /files/이름 링크가 안 깨지게)
      const as = safeName(url.searchParams.get('as'));
      const name = as || `${Date.now().toString(36)}-${safeName(url.searchParams.get('name')) || 'file'}`;
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('DELETE FROM files WHERE name = ?', name);
        for (let i = 0, n = 0; n === 0 || i < buf.length; i += CHUNK, n++) this.sql.exec('INSERT INTO files VALUES (?, ?, ?)', name, n, buf.subarray(i, i + CHUNK));
      });
      await this.schedule();
      return Response.json({ url: `/files/${encodeURIComponent(name)}`, name: url.searchParams.get('name') ?? name });
    }
    const f = /^\/files\/(.+)$/.exec(p);
    if (f && req.method === 'GET') {
      const name = decodeURIComponent(f[1]);
      const { n, size } = this.sql.exec('SELECT COUNT(*) AS n, SUM(LENGTH(data)) AS size FROM files WHERE name = ?', name).toArray()[0];
      if (!n) return new Response('파일이 없어요', { status: 404 });
      // 1MB 조각을 하나씩 꺼내 흘려보냄 (전부 합쳐 메모리에 올리지 않음)
      let i = 0;
      const body = new ReadableStream({
        pull: (c) => {
          const row = this.sql.exec('SELECT data FROM files WHERE name = ? AND idx = ?', name, i++).toArray()[0];
          if (row) c.enqueue(new Uint8Array(row.data));
          if (!row || i >= n) c.close();
        },
      });
      // sandbox: 올린 SVG·HTML 안의 스크립트가 앱 주소로 실행되지 않게
      return new Response(body, { headers: { 'Content-Type': typeOf(f[1]), 'Content-Length': String(size), 'Cache-Control': 'private, max-age=31536000, immutable',
        'Content-Security-Policy': 'sandbox', 'X-Content-Type-Options': 'nosniff' } });
    }
    if (p === '/api/widget') return this.widget(url.searchParams.get('db'), url.searchParams.get('cal'));
    if (p === '/api/backup' && req.method === 'GET') {
      const st = (k) => this.sql.exec('SELECT ver FROM backup WHERE key = ?', k).toArray()[0]?.ver ?? null;
      return Response.json({ drive: !!this.env.GOOGLE_REFRESH_TOKEN, last: st('last'), error: st('error'), next: await this.ctx.storage.getAlarm() });
    }
    return new Response('없는 주소', { status: 404 });
  }

  // 홈 화면 위젯: 그 DB의 최신 항목(앱 「최신 항목」 블록과 같은 것)의 제목과 나머지 속성 한 줄. 그 DB와 항목만 꺼내 계산
  // ponytail: 다른 페이지를 안 읽어서 관계형·롤업 값은 빠짐. 위젯에 필요해지면 this.all()로
  widget(dbId, calId) {
    const ids = [dbId, calId || dbId];
    const ctx = buildCtx(this.sql.exec("SELECT json FROM objects WHERE id IN (?, ?) OR json_extract(json, '$.parent') IN (?, ?)", ...ids, ...ids).toArray().map((r) => JSON.parse(r.json)));
    const db = ctx.byId.get(dbId), row = latestRow(ctx, db);
    if (!row) return Response.json({ error: '항목이 없어요' }, { status: 404 });
    const info = propsOf(db).filter((c) => c.type !== 'title').map((c) => toText(ctx, value(ctx, row, c), c)).filter(Boolean).join(' · ');
    return Response.json({ id: row.id, title: row.title, info, ...(calId && { events: upcoming(ctx, ctx.byId.get(calId), todayKST()) }) });
  }

  // 파일의 1MB 조각들 (드라이브 백업이 그대로 Blob 조각으로 씀 → 한 덩어리로 합친 복사본을 안 만듦)
  fileChunks(name) {
    return this.sql.exec('SELECT data FROM files WHERE name = ? ORDER BY idx', name).toArray().map((r) => r.data);
  }

  // server.js의 put과 같은 규칙 + 충돌 확인
  // base: 보낸 기기가 마지막으로 받아 본 이 항목의 updated. 다르면 그사이 다른 기기·MCP가 고친 것:
  //   - changed(보낸 기기가 고친 칸, store.js)가 있으면 그 칸만 최신 위에 얹음(속성은 이름별) → 안 고친 칸을 옛 값으로 안 덮음
  //   - 양쪽이 본문을 다르게 고쳤으면(baseHash ≠ 지금 본문 지문) 덮지 않고 보낸 쪽 본문을 「(충돌 사본)」 페이지로 → 어느 쪽 글도 안 잃음.
  //     본문 말고 고친 칸(제목·속성 등)은 원본에도 반영
  //   - changed 없는 예전 앱: 통째로 받고, 본문이 다르면 원본은 그대로 + 보낸 것 통째로 사본 (예전 규칙)
  put(input) {
    const prev = this.get(input.id);
    const { base, meta, changed, baseHash, file: _f, folder: _d, conflict: _c, ...all } = input;
    const stale = base && prev && prev.updated !== base;
    const partial = stale && Array.isArray(changed);
    let fields = partial ? onlyChanged(prev, all, changed) : all;
    let copy;
    if (stale && !meta && (prev.kind === 'page' || prev.kind === 'template') && fields.content !== undefined && fields.content !== prev.content
      && (baseHash === undefined || baseHash !== textHash(prev.content ?? ''))) {
      const { home: _h, system: _s, ...rest } = partial ? { ...prev, ...fields } : fields;
      copy = this.put({ ...rest, id: crypto.randomUUID(), title: `${rest.title || '제목 없음'} (충돌 사본)`, created: null }).obj;
      const { content: _x, ...others } = fields;
      if (!partial || !Object.keys(others).length) return { obj: prev, copy };
      fields = others;
    }
    const now = new Date().toISOString();
    const obj = { ...(prev ?? {}), ...fields };
    for (const k of Object.keys(obj)) if (obj[k] === null && k !== 'parent') delete obj[k]; // null = 속성 삭제
    obj.created = prev?.created ?? obj.created ?? now;
    // meta = 순서·즐겨찾기처럼 내용이 아닌 변경: '최종 편집 일시'를 건드리지 않음 (옮겨 오기도 meta로 원래 시각 유지)
    obj.updated = meta ? (prev?.updated ?? fields.updated ?? now) : now;
    this.sql.exec('INSERT OR REPLACE INTO objects (id, json, seq) VALUES (?, ?, ?)', obj.id, JSON.stringify(obj), ++this.seq);
    this.sql.exec('DELETE FROM gone WHERE id = ?', obj.id); // 지웠던 id가 다시 생김
    return { obj, copy };
  }

  // 지운 항목은 trash 표에 30일 보관 (constructor가 비움)
  remove(id) {
    const o = this.get(id);
    if (!o) return;
    this.sql.exec('INSERT INTO trash VALUES (?, ?, ?)', id, JSON.stringify(o), new Date().toISOString());
    this.sql.exec('DELETE FROM objects WHERE id = ?', id);
    this.sql.exec('INSERT OR REPLACE INTO gone (id, seq) VALUES (?, ?)', id, ++this.seq);
  }

  // 보낸 기기를 뺀 나머지에게 바뀐 항목을 보내고, 드라이브 사본 예약
  async changed(from, msg) {
    let text = JSON.stringify(msg);
    if (text.length > MAX_MSG) text = JSON.stringify({ refresh: true });
    for (const ws of this.ctx.getWebSockets()) {
      if (from && this.ctx.getTags(ws).includes(from)) continue;
      try { ws.send(text); } catch { /* 끊긴 연결 */ }
    }
    await this.schedule();
  }
  // 1분 동안 모인 변경을 한꺼번에 드라이브로
  async schedule() {
    if (this.env.GOOGLE_REFRESH_TOKEN && !(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + 60_000);
  }
  async alarm() {
    const note = (k, v) => this.sql.exec('INSERT OR REPLACE INTO backup (key, ver) VALUES (?, ?)', k, v);
    try {
      const more = await backup(this, this.env);
      note('last', new Date().toISOString());
      note('error', null);
      if (more) await this.ctx.storage.setAlarm(Date.now() + 2000); // 남은 건 이어서
    } catch (e) {
      console.error(e);
      note('error', String(e.message ?? e).slice(0, 500));
      await this.ctx.storage.setAlarm(Date.now() + 10 * 60_000);
    }
  }

  webSocketClose(ws, code) { try { ws.close(code); } catch { /* 이미 닫힘 */ } }
}
