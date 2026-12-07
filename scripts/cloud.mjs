// Cloudflare로 옮길 때 한 번씩 쓰는 도구. 설정은 노트 앱 폴더의 .env (git에 안 올라감)
//   node scripts/cloud.mjs password <비밀번호>   앱 비밀번호 정하기
//   node scripts/cloud.mjs url <주소>            Cloudflare 주소 기록 (MCP·migrate가 씀)
//   node scripts/cloud.mjs google <ID> <비밀>    구글 OAuth 클라이언트 기록 (drive-login 전에)
//   node scripts/cloud.mjs secrets      .env의 PASSWORD·GOOGLE_* 를 Cloudflare 비밀값으로 올림
//   node scripts/cloud.mjs drive-login  구글 드라이브 사본 연결: 브라우저로 허용하면 GOOGLE_REFRESH_TOKEN을 .env에 적음
//   node scripts/cloud.mjs migrate      휴대폰 노트 폴더(config.json의 notesDir) → Cloudflare로 복사. 노트 폴더는 그대로 둠
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const ENV = path.join(ROOT, '.env');
try { process.loadEnvFile(ENV); } catch { /* 아직 없음 */ }
const env = process.env;
const need = (...keys) => {
  const miss = keys.filter((k) => !env[k]);
  if (miss.length) { console.error(`.env에 ${miss.join(', ')}이(가) 없어요.`); process.exit(1); }
};
const setEnv = (key, value) => {
  const lines = fs.existsSync(ENV) ? fs.readFileSync(ENV, 'utf8').split('\n').filter((l) => l && !l.startsWith(`${key}=`)) : [];
  fs.writeFileSync(ENV, [...lines, `${key}=${value}`].join('\n') + '\n', { mode: 0o600 });
};

const cmd = process.argv[2];

// 앱 비밀번호 정하기 (기기마다 처음 한 번 넣는 것). 클로드 코드 MCP도 이 값으로 접속
if (cmd === 'password') {
  const pw = process.argv[3] ?? '';
  if (pw.length < 8) { console.error('비밀번호는 8자 이상으로 정해 주세요.'); process.exit(1); }
  setEnv('PASSWORD', pw);
  console.log('저장했어요 (.env).');
  process.exit(0);
}
// 구글 클라우드 콘솔에서 만든 데스크톱 앱 클라이언트
if (cmd === 'google') {
  setEnv('GOOGLE_CLIENT_ID', process.argv[3]);
  setEnv('GOOGLE_CLIENT_SECRET', process.argv[4]);
  console.log('저장했어요.');
  process.exit(0);
}
if (cmd === 'url') { setEnv('NOTES_URL', process.argv[3]); console.log('저장했어요.'); process.exit(0); }

if (cmd === 'secrets') {
  need('PASSWORD');
  const keys = ['PASSWORD', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'].filter((k) => env[k]);
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'margo-')), 'secrets.json');
  fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(keys.map((k) => [k, env[k]]))), { mode: 0o600 });
  const r = spawnSync('npx', ['wrangler', 'secret', 'bulk', tmp], { cwd: ROOT, stdio: 'inherit' });
  fs.rmSync(path.dirname(tmp), { recursive: true });
  console.log(r.status === 0 ? `올림: ${keys.join(', ')}` : '실패');
  process.exit(r.status ?? 1);
}

if (cmd === 'drive-login') {
  need('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET');
  const PORT = 8977;
  const redirect = `http://127.0.0.1:${PORT}`;
  const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirect, response_type: 'code', access_type: 'offline', prompt: 'consent',
    scope: 'https://www.googleapis.com/auth/drive.file', // 이 앱이 만든 파일만
  })}`;
  http.createServer(async (req, res) => {
    const code = new URL(req.url, redirect).searchParams.get('code');
    if (!code) { res.end(); return; }
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({
      code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: redirect, grant_type: 'authorization_code' }) });
    const j = await r.json();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (!j.refresh_token) { res.end('연결 실패. 클로드 코드 화면을 확인해 주세요.'); console.error('실패:', j); process.exit(1); }
    setEnv('GOOGLE_REFRESH_TOKEN', j.refresh_token);
    res.end('<h2>구글 드라이브 연결 완료</h2><p>이 창은 닫아도 돼요.</p>');
    console.log('연결 완료: .env에 GOOGLE_REFRESH_TOKEN을 저장했어요.');
    process.exit(0);
  }).listen(PORT, '127.0.0.1', () => console.log(`이 주소를 이 휴대폰의 브라우저에서 여세요:\n${url}`));
}

if (cmd === 'migrate') {
  need('NOTES_URL', 'PASSWORD');
  const cloud = env.NOTES_URL.replace(/\/$/, '');
  const auth = { Authorization: `Bearer ${env.PASSWORD}` };
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  const notes = path.resolve(ROOT, config.notesDir);
  // 노트 폴더 읽기는 server.js에 맡김 (폴더 규칙·예전 형식 변환이 앱과 똑같음). 이미 켜져 있어도 되게 다른 포트로.
  const PORT = 4700 + Math.floor(Math.random() * 100);
  const local = spawn('node', [path.join(ROOT, 'server.js')], { env: { ...env, PORT }, stdio: 'ignore' });
  let objs;
  for (let i = 0; i < 50 && !objs; i++) {
    objs = await fetch(`http://127.0.0.1:${PORT}/api/objects`).then((r) => r.json(), () => null);
    if (!objs) await new Promise((r) => setTimeout(r, 200));
  }
  local.kill();
  if (!objs) { console.error('노트 폴더를 읽지 못했어요.'); process.exit(1); }

  // 여러 개씩 동시에 보내기
  const pool = async (items, fn, n = 6) => {
    let i = 0, done = 0;
    await Promise.all(Array.from({ length: n }, async () => {
      while (i < items.length) {
        const it = items[i++];
        await fn(it);
        if (++done % 50 === 0) console.log(`  ${done}/${items.length}`);
      }
    }));
  };
  const ok = async (r) => { if (!r.ok) throw new Error(`HTTP ${r.status}: ${await r.text()}`); return r; };

  console.log(`노트 ${objs.length}개 보내는 중…`);
  // meta: 원래 '최종 편집 일시'를 그대로 유지
  await pool(objs, (o) => fetch(`${cloud}/api/objects/${encodeURIComponent(o.id)}`, {
    method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...o, meta: true }) }).then(ok));
  const dir = path.join(notes, 'files');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile()) : [];
  console.log(`첨부 파일 ${files.length}개 보내는 중…`);
  await pool(files, (f) => fetch(`${cloud}/api/files?as=${encodeURIComponent(f)}&name=${encodeURIComponent(f)}`, {
    method: 'POST', headers: auth, body: fs.readFileSync(path.join(dir, f)) }).then(ok), 3);

  // 확인: 모든 노트가 내용까지 같은지, 첨부가 다 있는지
  const there = new Map((await (await ok(await fetch(`${cloud}/api/objects`, { headers: auth }))).json()).map((o) => [o.id, o]));
  const bad = objs.filter((o) => there.get(o.id)?.content !== o.content || there.get(o.id)?.title !== o.title);
  let missing = 0;
  for (const f of files) if (!(await fetch(`${cloud}/files/${encodeURIComponent(f)}`, { method: 'GET', headers: auth })).ok) missing++;
  console.log(bad.length || missing ? `⚠ 다른 노트 ${bad.length}개, 없는 첨부 ${missing}개` : `완료: 노트 ${objs.length}개, 첨부 ${files.length}개 모두 확인`);
  process.exit(bad.length || missing ? 1 : 0);
}

if (!['secrets', 'drive-login', 'migrate'].includes(cmd)) console.log('사용법: node scripts/cloud.mjs password <비밀번호> | url <주소> | google <ID> <비밀> | secrets | drive-login | migrate');
