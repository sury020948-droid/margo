// 노트 앱 MCP 서버: 클로드 코드가 노트를 읽고 쓰게 해 줌 (stdio). 도구는 tools.js.
// 노트 앱 서버 API를 거침 (Cloudflare 또는 로컬 server.js)
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import fs from 'node:fs';
import { createServer } from './tools.js';

const config = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
// 노트 앱 폴더의 .env: NOTES_URL(Cloudflare 주소), PASSWORD(앱 비밀번호). 이미 정해진 환경 변수가 우선
try { process.loadEnvFile(new URL('../.env', import.meta.url)); } catch { /* .env 없음 → 로컬 서버 */ }
const BASE = (process.env.NOTES_URL || `http://127.0.0.1:${config.port || 3456}`).replace(/\/$/, '');
const AUTH = process.env.PASSWORD ? { Authorization: `Bearer ${process.env.PASSWORD}` } : {};

// ── 앱 서버 API ───────────────────────────────────────────
async function api(path, init = {}) {
  let r;
  try { r = await fetch(`${BASE}${path}`, { ...init, headers: { ...AUTH, ...init.headers } }); } catch {
    throw new Error(`노트 앱 서버(${BASE})에 연결할 수 없어요. 인터넷 연결을 확인하세요. (로컬 서버를 쓰는 경우 \`sh start.sh\`로 켜기)`);
  }
  if (r.status === 401) throw new Error('노트 앱 비밀번호가 맞지 않아요. 노트 앱 폴더의 .env에 있는 PASSWORD를 확인하세요.');
  if (r.status === 429) throw new Error('비밀번호를 여러 번 틀려서 노트 앱이 잠시 막았어요. 조금 뒤에 다시 해 주세요.');
  if (!r.ok) throw new Error(`노트 앱 서버 오류 HTTP ${r.status}: ${await r.text()}`);
  return r.json();
}

await createServer(api).connect(new StdioServerTransport());
