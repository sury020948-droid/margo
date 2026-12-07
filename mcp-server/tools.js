// 노트 앱 MCP 도구 모음. 클로드 코드용(index.js, stdio)과 일반 클로드용(worker/index.js의 /mcp, HTTP)이 같이 씀.
//
// 노트는 api(경로, 요청)로만 읽고 씀 → 부르는 쪽이 createServer(api)로 넘겨 줌:
//   - 쓰기가 앱과 같은 잠금(lock) 안에서 순서대로 처리돼 앱과 동시에 써도 파일이 안 깨짐
//   - 파일 이름·DB 폴더 이동·휴지통(.trash) 규칙을 앱과 똑같이 따름
// 필터·정렬·수식·롤업은 앱의 src/model.js를 그대로 씀 (앱 화면과 결과가 같음).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
// Worker는 루트 node_modules만 보므로 여기(mcp-server/node_modules)서 대신 내보냄
export { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import * as M from '../src/model.js';
import * as W from '../src/wiki.js';
import * as R from '../src/random.js';

// ponytail: 모듈 전역. Worker는 요청마다 createServer(api)로 덮어쓰지만 모든 요청의 api가 같은 Vault('main')로 가서 결과가 같음.
// 사용자(Vault)가 여럿이 되면 요청마다 넘기기(AsyncLocalStorage 등)
let api; // createServer가 채움
const loadCtx = async () => M.buildCtx(await api('/api/objects'));
// 서버가 저장한 객체를 돌려줌
const put = (o) => api(`/api/objects/${encodeURIComponent(o.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });
// 여러 개는 한 번에 (POST /api/objects/batch, 보낸 순서대로 저장된 객체를 돌려줌)
const putAll = async (objs) => {
  const list = [...objs];
  if (!list.length) return [];
  return (await api('/api/objects/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ put: list }) })).put;
};
// 저장한 결과를 ctx에 얹음 → 쓸 때마다 노트 전체를 다시 받지 않음 (Cloudflare에선 전체 JSON)
const withObjs = (ctx, objs) => { const ids = new Set(objs.map((o) => o.id)); return M.buildCtx([...ctx.objs.filter((o) => !ids.has(o.id)), ...objs]); };
// 위키: 영구 메모인데 ID 없는 노트에 ID 부여 (앱과 같은 규칙)
const fillIds = async (ctx) => withObjs(ctx, await putAll(W.missingIds(ctx)));

// ── 공통 도우미 ───────────────────────────────────────────
const titleOf = (o) => o?.title || '제목 없음';
const pathOf = (ctx, o) => { const out = []; for (let p = ctx.byId.get(o.parent); p; p = ctx.byId.get(p.parent)) out.unshift(titleOf(p)); return out.join(' / '); };
const kindLabel = (ctx, o) => (o.kind === 'database' ? '데이터베이스' : o.kind === 'template' ? '템플릿' : M.isRow(ctx, o) ? `항목(${titleOf(M.dbOf(ctx, o))})` : '페이지');
const brief = (ctx, o) => `${titleOf(o)} [${kindLabel(ctx, o)}] id=${o.id}${o.parent ? ` · 위치: ${pathOf(ctx, o)}` : ''}`;

// id 또는 제목으로 찾기. 제목이 여러 개면 후보를 알려 주고 id로 다시 부르게 함.
function find(ctx, ref, { kind } = {}) {
  const all = [...ctx.objs].filter((o) => !kind || o.kind === kind);
  const byId = ctx.byId.get(ref);
  if (byId && byId.kind !== 'view' && (!kind || byId.kind === kind)) return byId;
  const q = String(ref).trim();
  let hits = all.filter((o) => (o.title ?? '') === q);
  if (!hits.length) hits = all.filter((o) => (o.title ?? '').toLowerCase() === q.toLowerCase());
  if (hits.length === 1) return hits[0];
  const what = kind === 'database' ? '데이터베이스' : '페이지';
  if (hits.length > 1) throw new Error(`제목이 '${q}'인 ${what}가 ${hits.length}개예요. id로 다시 지정하세요:\n${hits.map((o) => `- ${brief(ctx, o)}`).join('\n')}`);
  const near = all.filter((o) => (o.title ?? '').toLowerCase().includes(q.toLowerCase())).slice(0, 10);
  throw new Error(`'${q}' ${what}를 찾을 수 없어요.${near.length ? `\n비슷한 제목:\n${near.map((o) => `- ${brief(ctx, o)}`).join('\n')}` : ' list_pages나 search로 먼저 찾아보세요.'}`);
}

// 이름으로 준 필터·정렬 → 보기 형식(속성 id). query_database·create_view 공통
function viewRules(ctx, db, filters = [], sorts = []) {
  const cols = M.columnsOf(ctx, db);
  const all = M.rowsOf(ctx, db);
  const colOf = (name) => cols.find((c) => c.name === name) ?? (name === 'title' || name === '제목' ? cols.find((c) => c.type === 'title') : null)
    ?? (() => { throw new Error(`'${titleOf(db)}'에 '${name}' 속성이 없어요. 있는 속성: ${cols.map((c) => c.name).join(', ')}`); })();
  return {
    colOf,
    filters: filters.map((f) => {
      const col = colOf(f.property);
      const k = M.kindOf(ctx, col, all);
      if (!M.OPS[k]?.[f.op]) throw new Error(`'${f.property}'(${k})에 쓸 수 있는 연산자: ${Object.keys(M.OPS[k] ?? {}).join(', ')}`);
      return { prop: col.id, op: f.op, value: f.value };
    }),
    sorts: sorts.map((x) => ({ prop: colOf(x.property).id, dir: x.direction ?? 'asc' })),
  };
}

// 행의 속성 값을 사람이 읽는 글자로 (수식·롤업 계산 포함)
const rowValues = (ctx, db, row) => Object.fromEntries(M.columnsOf(ctx, db).filter((c) => c.type !== 'title')
  .map((c) => [c.name, M.toText(ctx, M.value(ctx, row, c), M.rowProp(ctx, row, c))]).filter(([, v]) => v !== ''));

const text = (s) => ({ content: [{ type: 'text', text: s }] });
const tool = (fn) => async (args) => {
  try { return text(await fn(args)); } catch (e) { return { ...text(`오류: ${e.message}`), isError: true }; }
};

// ── 속성 값 쓰기: 이름 → 타입에 맞게 변환 ─────────────────────
// 반환: 저장할 객체 목록 (행 + 새 옵션이 생긴 DB + 관계형 반대쪽 행)
function applyProps(ctx, row, props) {
  const out = new Map([[row.id, row]]);
  const cur = () => M.buildCtx([...ctx.objs.filter((o) => !out.has(o.id)), ...ctx.viewsOf(M.dbOf(ctx, row)?.id), ...out.values()]);
  let c = cur();
  const db = M.dbOf(c, out.get(row.id));
  if (!db) throw new Error('속성(properties)은 데이터베이스 안의 항목에만 있어요. 일반 페이지는 title·content만 바꿀 수 있어요.');
  for (const [name, raw] of Object.entries(props)) {
    const dbNow = c.byId.get(db.id);
    const cols = M.columnsOf(c, dbNow);
    const col = cols.find((x) => x.name === name) ?? (name === 'title' ? M.TITLE_PROP : null);
    const writable = cols.filter((x) => !M.COMPUTED.has(x.type) && x.type !== 'files').map((x) => `${x.name}(${M.TYPES[x.type].label})`);
    if (!col) throw new Error(`'${titleOf(db)}'에 '${name}' 속성이 없어요. 쓸 수 있는 속성: ${writable.join(', ')}`);
    if (M.COMPUTED.has(col.type)) throw new Error(`'${name}'은(는) 자동 계산되는 속성(${M.TYPES[col.type].label})이라 값을 쓸 수 없어요.`);
    if (col.type === 'files') throw new Error(`'${name}'(파일과 미디어)은 앱에서 직접 첨부하세요.`);
    let v = raw, dbNext = null;
    const addOptions = (names) => {
      const have = new Set((col.options ?? []).map((o) => o.name));
      const extra = names.filter((n) => !have.has(n));
      if (!extra.length) return;
      const opts = [...(col.options ?? []), ...extra.map((n, i) => ({ name: n, color: M.COLORS[((col.options?.length ?? 0) + i) % 9 + 1] }))];
      dbNext = { ...dbNow, schema: { ...dbNow.schema, properties: M.propsOf(dbNow).map((p) => (p.id === col.id ? { ...p, options: opts } : p)) } };
    };
    if (v !== null && v !== '') {
      switch (col.type) {
        case 'title': case 'text': case 'url': case 'email': case 'phone': v = String(v); break;
        case 'number': v = Number(v); if (Number.isNaN(v)) throw new Error(`'${name}'은(는) 숫자여야 해요: ${JSON.stringify(raw)}`); break;
        case 'checkbox': v = v === true || v === 'true' || v === '체크' || v === 1; break;
        case 'date':
          if (typeof v === 'object' ? !M.DATE_RE.test(v.start ?? '') : !M.DATE_RE.test(String(v))) throw new Error(`'${name}' 날짜는 "YYYY-MM-DD" 또는 {"start":"YYYY-MM-DD","end":"YYYY-MM-DD"} 형식이어야 해요.`);
          break;
        case 'select': v = String(v); addOptions([v]); break;
        case 'multi_select': v = (Array.isArray(v) ? v : String(v).split(',')).map((x) => String(x).trim()).filter(Boolean); addOptions(v); break;
        case 'status':
          if (!col.options?.some((o) => o.name === v)) throw new Error(`'${name}' 상태는 다음 중 하나여야 해요: ${col.options?.map((o) => o.name).join(', ')}`);
          break;
        case 'relation': {
          const target = c.byId.get(col.target);
          const pool = target ? M.rowsOf(c, target) : [];
          v = (Array.isArray(v) ? v : [v]).map((ref) => {
            if (c.byId.has(ref)) return ref;
            const hit = pool.filter((o) => o.title === ref);
            if (hit.length !== 1) throw new Error(`관계형 '${name}': '${titleOf(target)}'에서 '${ref}' 항목을 ${hit.length ? '하나로 특정할 수 없어요(여러 개). id로 지정하세요' : '찾을 수 없어요'}.`);
            return hit[0].id;
          });
          break;
        }
      }
    }
    if (dbNext) { out.set(dbNext.id, dbNext); c = cur(); }
    for (const o of M.setValue(c, c.byId.get(row.id), col, v === null || v === '' ? undefined : v)) out.set(o.id, o);
    c = cur();
  }
  return [...out.values()];
}

// ── MCP 서버 ─────────────────────────────────────────────
// 도구 정의를 모아 뒀다가 createServer()마다 새 서버에 등록 (Worker는 요청마다 새 서버가 필요)
const tools = [];
const server = { registerTool: (...a) => tools.push(a) };

server.registerTool('list_pages', {
  title: '페이지 목록',
  description: `사용자의 노트 앱(개인 노션 비슷한 앱)에 있는 페이지·데이터베이스를 트리 형태로 보여 줍니다.
언제 쓰나: "내 노트에 뭐 있어?", "○○ 폴더(페이지) 안에 뭐 있어?"처럼 구조를 둘러볼 때, 또는 다른 도구에 넘길 id를 모를 때 가장 먼저 사용.
- parent 없이 부르면 전체 트리(데이터베이스 안 항목은 개수만 표시, 너무 많아지지 않게).
- parent에 페이지/데이터베이스 제목이나 id를 주면 그 바로 아래 하위 페이지(또는 DB 항목)를 모두 보여 줌.
데이터베이스 항목을 조건으로 거르거나 정렬하려면 query_database, 특정 단어가 들어간 노트를 찾으려면 search를 쓰세요.`,
  inputSchema: {
    parent: z.string().optional().describe('이 페이지/데이터베이스 바로 아래만 보기 (제목 또는 id). 비우면 전체 트리'),
    limit: z.number().int().min(1).max(1000).optional().describe('최대 줄 수 (기본 300)'),
  },
}, tool(async ({ parent, limit = 300 }) => {
  const ctx = await loadCtx();
  const lines = [];
  const kidsOf = (id) => ctx.kids(id).filter((o) => o.kind !== 'template');
  if (parent) {
    const p = find(ctx, parent);
    const kids = p.kind === 'database' ? M.rowsOf(ctx, p) : kidsOf(p.id);
    lines.push(`${brief(ctx, p)} — ${kids.length}개`);
    for (const k of kids.slice(0, limit)) lines.push(`- ${titleOf(k)} [${kindLabel(ctx, k)}] id=${k.id}${kidsOf(k.id).length ? ` (하위 ${kidsOf(k.id).length}개)` : ''}`);
  } else {
    const walk = (id, depth) => {
      for (const o of kidsOf(id)) {
        if (lines.length >= limit) return;
        const n = o.kind === 'database' ? M.rowsOf(ctx, o).length : 0;
        lines.push(`${'  '.repeat(depth)}- ${o.icon ? `${o.icon} ` : ''}${titleOf(o)} [${o.kind === 'database' ? `데이터베이스, 항목 ${n}개` : '페이지'}] id=${o.id}`);
        if (o.kind !== 'database') walk(o.id, depth + 1);
        else for (const k of ctx.kids(o.id)) if (k.kind === 'database') { lines.push(`${'  '.repeat(depth + 1)}- ${titleOf(k)} [데이터베이스] id=${k.id}`); }
      }
    };
    walk(null, 0);
    const tpls = ctx.objs.filter((o) => o.kind === 'template');
    if (tpls.length) lines.push(`(템플릿 ${tpls.length}개: ${tpls.map(titleOf).join(', ')})`);
  }
  if (lines.length >= limit) lines.push(`… (${limit}줄에서 자름. parent로 범위를 좁히세요)`);
  return lines.join('\n') || '노트가 비어 있어요.';
}));

server.registerTool('read_page', {
  title: '페이지 읽기',
  description: `페이지 하나의 전체 내용을 읽습니다: 제목, 위치, 속성 값(데이터베이스 항목이면 수식·롤업 계산값 포함), 본문(마크다운), 하위 페이지 목록.
언제 쓰나: 사용자가 특정 노트의 내용을 물어보거나 요약·수정해 달라고 할 때. 수정(update_page) 전에 반드시 먼저 읽어서 현재 내용을 확인하세요.
page에는 제목이나 id를 줍니다. 제목이 겹치면 후보 id 목록이 오류로 돌아오니 그중 하나로 다시 부르세요.
본문 안의 <!-- ... --> 주석은 앱의 특수 블록(인라인 데이터베이스, 다단 컬럼 등)이니 수정할 때 그대로 두세요.`,
  inputSchema: { page: z.string().describe('페이지 제목 또는 id') },
}, tool(async ({ page }) => {
  const ctx = await loadCtx();
  const o = find(ctx, page);
  const db = M.dbOf(ctx, o);
  const out = [`# ${o.icon ? `${o.icon} ` : ''}${titleOf(o)}`, `id: ${o.id}`, `종류: ${kindLabel(ctx, o)}`, `위치: ${pathOf(ctx, o) || '(최상위)'}`, `만든 때: ${o.created ?? '-'} · 고친 때: ${o.updated ?? '-'}`];
  if (ctx.isTrashed(o.id)) out.push(`⚠ 휴지통에 있는 페이지예요 (restore_page로 되살릴 수 있어요)`);
  if (db) out.push('', '## 속성', ...Object.entries(rowValues(ctx, db, o)).map(([k, v]) => `- ${k}: ${v}`));
  if (o.kind === 'database') out.push('', `(데이터베이스예요. 항목 ${M.rowsOf(ctx, o).length}개 — 속성 구조는 get_database_schema, 항목 조회는 query_database를 쓰세요.)`);
  const kids = ctx.kids(o.id).filter((k) => k.kind !== 'template' && !(o.kind === 'database' && k.kind === 'page'));
  if (kids.length) out.push('', '## 하위 페이지', ...kids.map((k) => `- ${titleOf(k)} [${kindLabel(ctx, k)}] id=${k.id}`));
  out.push('', '## 본문', o.content?.trim() ? o.content.trim() : '(비어 있음)');
  return out.join('\n');
}));

const PROPS_HELP = `properties: 데이터베이스 항목일 때만. {"속성 이름": 값} 형태. 값 형식 — 텍스트/URL/이메일/전화: 문자열, 숫자: 숫자, 체크박스: true/false, 날짜: "2026-09-28" 또는 {"start":"…","end":"…"}, 선택: 문자열(없는 옵션이면 새로 추가됨), 다중 선택: 문자열 배열, 상태: 기존 옵션 이름 중 하나, 관계형: 대상 DB 항목의 제목 또는 id 배열(반대쪽도 자동 연결). null을 주면 값 지움. 수식·롤업·생성 일시 등은 자동 계산이라 못 씀. 속성 이름은 get_database_schema로 확인.`;
const ICON_HELP = '이모지 하나(예: 📝) 또는 노션식 한 색 선 아이콘 "icon:이름:색"(예: icon:star:blue). 이름: page, note, book, bookmark, folder, calendar, clock, check, star, heart, flag, target, bulb, fire, rocket, chat, mail, bell, cross, music, camera, home, leaf, sun, moon, coffee, chart, wallet, cap, user, users, globe, pin, gift, smile, gear, search, link, code, lock. 색: gray, brown, orange, yellow, green, blue, purple, pink, red';
const CONTENT_HELP = '본문은 마크다운: # 제목, - 목록, 1. 번호 목록, - [ ] 할 일, > 인용, ``` 코드 ```, | 표 | 등. 앱 편집기에서 그대로 블록으로 보입니다. 빈 줄(빈 블록)을 남기려면 그 자리에 &nbsp; 한 줄을 넣으세요.\n콜아웃(색 상자): 한 줄이면 <!-- block {"type":"callout","icon":"icon:bulb:yellow","color":"gray","md":"글"} -->. 안에 여러 줄·목록·콜아웃을 넣으려면 <!-- callout {"icon":"icon:pin:red","color":"gray","md":"첫 줄(굵게 등 마크다운 가능)"} --> 다음 줄부터 안쪽 마크다운, 끝에 <!-- /callout -->. color: gray·brown·orange·yellow·green·blue·purple·pink·red. icon은 페이지 아이콘과 같은 형식(선 아이콘 icon:이름:색 또는 이모지), 생략하면 icon:bulb:yellow.\n토글(접기): <!-- toggle {"md":"토글 제목"} --> 다음 줄부터 접히는 안쪽 마크다운, 끝에 <!-- /toggle -->. 접을 수 있는 제목은 <!-- toggle {"type":"heading","level":2,"isToggleable":true,"md":"제목"} -->. 마크다운 목록(-)은 토글이 아니라 글머리 목록이 돼요.\n들여 넣기(자식 블록): 평범한 하위 목록은 마크다운 들여쓰기 그대로. 콜아웃·토글·아래의 <!-- block … --> 같은 특수 블록을 목록 항목 등 어떤 블록 아래로 들여 넣으려면, 그 블록 바로 다음 줄에 <!-- children -->, 이어서 자식 블록들, 끝에 <!-- /children -->.\n페이지 언급: [제목](#/p/페이지id). 페이지 블록(누르면 이동): <!-- block {"type":"pageLink","pageId":"id"} --> (하위 페이지는 만들 때 부모 본문에 자동으로 붙음). 다른 곳 DB를 보여 주는 링크된 보기: <!-- block {"type":"database","dbId":"id","linked":true,"mode":"shared"} --> (인라인 DB는 create_database가 알아서 넣음). 웹 임베드: <!-- block {"type":"embed","url":"https://…","height":360} -->. 사진: ![](주소). 크기·정렬을 정하려면 <!-- block {"type":"image","url":"주소","previewWidth":300,"textAlignment":"center"} --> (previewWidth는 px, textAlignment는 left·center·right, 둘 다 생략 가능). 목차(본문의 # 제목들을 자동으로 모아 보여 줌): <!-- block {"type":"toc"} -->. 랜덤 문구(DB 항목 하나를 무작위로 인용처럼 보여 줌, 항목 제목이 문구, 「출처」 속성이 있으면 아래에 표시): <!-- block {"type":"randomQuote","dbId":"DB id","interval":"load"} --> (interval: load 열 때마다·hour·day·week·manual, latest = 무작위가 아니라 날짜 속성이 가장 늦은 항목 하나만 보여 주고 누르면 그 항목이 열림 — 매일 쓰는 브리핑·인사말용. sourceProp에 속성 이름(예: "오늘 일정")을 주면 그 속성을 제목 아래 한 줄로 표시). 열 나누기: <!-- columns --> 다음 각 열 앞에 <!-- column {"width":0.5} --> (width 생략 가능, 비율), 끝에 <!-- /columns -->.\n수식(LaTeX, 앱에서 KaTeX로 그려짐): 글 속 인라인 수식은 $E=mc^2$ (여는 $ 뒤·닫는 $ 앞에 띄어쓰기 없이, 그냥 돈 표기 「$5」는 수식 아님). 가운데 정렬 수식 블록은 $$ 한 줄, 수식(여러 줄 가능), $$ 한 줄. 수식 안의 \\·_·* 등은 이스케이프하지 말고 LaTeX 그대로 쓰세요.';

server.registerTool('create_page', {
  title: '새 페이지 만들기',
  description: `새 페이지를 만들고 노트 폴더에 .md 파일로 저장합니다.
언제 쓰나: "새 페이지 만들어줘", "○○에 메모 남겨줘", "일기 DB에 오늘 항목 추가해줘", "할 일 추가해줘"처럼 새 노트나 데이터베이스 항목을 추가하라는 요청일 때.
- parent 없음: 사이드바 최상위에 일반 페이지.
- parent가 일반 페이지: 그 아래 하위 페이지.
- parent가 데이터베이스: 그 DB의 새 항목(행). 이때 properties로 속성 값 지정 가능.
${PROPS_HELP}
${CONTENT_HELP}
만든 뒤 돌려주는 id로 read_page/update_page를 이어서 쓸 수 있어요.`,
  inputSchema: {
    title: z.string().describe('페이지 제목'),
    parent: z.string().optional().describe('넣을 위치: 부모 페이지나 데이터베이스의 제목 또는 id. 비우면 최상위'),
    properties: z.record(z.string(), z.any()).optional().describe('데이터베이스 항목의 속성 값 {"이름": 값}'),
    content: z.string().optional().describe('본문 (마크다운)'),
    icon: z.string().optional().describe(`아이콘: ${ICON_HELP}`),
    cover: z.string().optional().describe('커버 이미지 주소(https://…)'),
    template: z.boolean().optional().describe('true면 항목 대신 이 데이터베이스의 템플릿(새로 만들기 ▾에 나오는 틀)으로 만듦. parent는 데이터베이스여야 함'),
  },
}, tool(async ({ title, parent, properties, content, icon, cover, template }) => {
  const ctx = await loadCtx();
  const p = parent ? find(ctx, parent) : null;
  if (p?.kind === 'template') throw new Error('템플릿 안에는 페이지를 만들 수 없어요.');
  if (p?.kind === 'database' && p.schema?.sources) throw new Error(`'${titleOf(p)}'은(는) 여러 DB를 모아 보여 주는 통합 데이터베이스라 직접 항목을 넣을 수 없어요. 원본 데이터베이스에 만드세요.`);
  if (template && p?.kind !== 'database') throw new Error('템플릿은 데이터베이스 안에만 만들 수 있어요. parent에 데이터베이스를 주세요.');
  const o = { id: M.uid(), kind: template ? 'template' : 'page', parent: p?.id ?? null, title, fullWidth: true, content: content ? `${content.trim()}\n` : '', ...(icon ? { icon } : {}), ...(cover ? { cover } : {}), ...(p?.kind === 'database' ? { props: {} } : {}) };
  const objs = properties && Object.keys(properties).length ? applyProps({ ...ctx, objs: [...ctx.objs, o], byId: new Map([...ctx.byId, [o.id, o]]) }, o, properties) : [o];
  // 새 행을 먼저 저장해야 관계형 반대쪽이 가리킬 대상이 생김
  let ctx2 = await fillIds(withObjs(ctx, await putAll(objs.sort((a, b) => (b.id === o.id) - (a.id === o.id)))));
  // 앱과 같게: 일반 페이지 아래에 만들면 부모 본문에 페이지 블록으로 보이게
  ctx2 = withObjs(ctx2, await putAll(M.linkSubpage(ctx2, o.id, null, o.parent)));
  return `만들었어요: ${brief(ctx2, ctx2.byId.get(o.id))}`;
}));

server.registerTool('update_page', {
  title: '페이지 수정',
  description: `기존 페이지의 제목·속성 값·본문을 바꿉니다. 준 항목만 바뀌고 나머지는 그대로예요.
언제 쓰나: "○○ 페이지에 이 내용 추가해줘", "제목 바꿔줘", "이 할 일 완료로 바꿔줘", "날짜를 내일로 옮겨줘" 같은 요청.
- content: 본문 전체를 교체 (먼저 read_page로 읽고, 바꿀 부분만 고친 전체 본문을 넘기세요).
- append_content: 기존 본문 끝에 덧붙이기 (내용 추가만 할 때는 이쪽이 안전).
${PROPS_HELP}
${CONTENT_HELP}`,
  inputSchema: {
    page: z.string().describe('고칠 페이지의 제목 또는 id'),
    title: z.string().optional().describe('새 제목'),
    properties: z.record(z.string(), z.any()).optional().describe('바꿀 속성 값 {"이름": 값}, null이면 지움'),
    content: z.string().optional().describe('새 본문 전체 (마크다운). 기존 본문을 대체함'),
    append_content: z.string().optional().describe('기존 본문 끝에 덧붙일 마크다운'),
    icon: z.string().optional().describe(`새 아이콘(${ICON_HELP}), 빈 문자열("")이면 아이콘 제거`),
    cover: z.string().optional().describe('새 커버 이미지 주소, 빈 문자열("")이면 커버 제거'),
  },
}, tool(async ({ page, title, properties, content, append_content, icon, cover }) => {
  if (content != null && append_content != null) throw new Error('content(교체)와 append_content(덧붙이기)는 하나만 주세요.');
  const ctx = await loadCtx();
  const cur = find(ctx, page);
  if (cur.kind === 'database' && properties) throw new Error('데이터베이스 자체에는 속성 값이 없어요. 항목(행)을 고치세요.');
  const o = { ...cur };
  if (title != null) o.title = title;
  if (icon != null) o.icon = icon || null; // 서버에서 null = 지움
  if (cover != null) o.cover = cover || null;
  if (content != null) o.content = `${content.trim()}\n`;
  if (append_content != null) o.content = `${(o.content ?? '').trimEnd()}\n\n${append_content.trim()}\n`.replace(/^\n+/, '');
  const byId = new Map(ctx.byId); byId.set(o.id, o);
  const objs = properties && Object.keys(properties).length ? applyProps({ ...ctx, objs: ctx.objs.map((x) => (x.id === o.id ? o : x)), byId }, o, properties) : [o];
  // LLM 위키 노트 이름이 바뀌면 다른 노트의 [[옛 이름]]도 새 이름으로
  if (W.isNote(ctx, cur) && title != null) objs.push(...W.renameLinks(ctx, cur.title, title, cur.id));
  const ctx2 = await fillIds(withObjs(ctx, await putAll(objs)));
  const n = ctx2.byId.get(o.id);
  const db = M.dbOf(ctx2, n);
  return `고쳤어요: ${brief(ctx2, n)}${db ? `\n현재 속성: ${JSON.stringify(rowValues(ctx2, db, n))}` : ''}`;
}));

server.registerTool('delete_page', {
  title: '페이지 삭제 (휴지통으로)',
  description: `페이지를 앱의 휴지통으로 옮깁니다(앱과 같은 방식). 하위 페이지·안에 든 데이터베이스와 그 항목도 함께 숨겨져요. 휴지통에서 ${M.TRASH_DAYS}일 동안 보관되고 그동안 restore_page로 되살릴 수 있으며, 그 뒤엔 앱이 자동으로 완전히 삭제해요.
언제 쓰나: 사용자가 분명히 "지워줘/삭제해줘"라고 했을 때만. 하위 항목이 여러 개 딸려 가는 경우엔 먼저 read_page로 확인하고 사용자에게 알려 주세요.`,
  inputSchema: { page: z.string().describe('지울 페이지의 제목 또는 id') },
}, tool(async ({ page }) => {
  const ctx = await loadCtx();
  const o = find(ctx, page);
  if (o.system) throw new Error(`'${titleOf(o)}'은(는) 앱 기본 페이지라 지울 수 없어요.`);
  const n = M.descendants(ctx, o.id).filter((id) => ctx.byId.get(id)?.kind !== 'view').length - 1;
  await put({ ...o, trashed: new Date().toISOString(), meta: true });
  return `휴지통으로 옮겼어요: ${titleOf(o)}${n ? ` (안에 있던 ${n}개 포함)` : ''}. ${M.TRASH_DAYS}일 안에 restore_page로 되살릴 수 있어요.`;
}));

server.registerTool('list_trash', {
  title: '휴지통 보기',
  description: `앱 휴지통에 있는 페이지 목록: 지운 시각, 원래 위치, 완전 삭제까지 남은 날. 휴지통 속 페이지는 list_pages·search에 안 나와요.
언제 쓰나: "휴지통에 뭐 있어?", "어제 지운 페이지 되살려줘"(여기서 id 확인 → restore_page).`,
  inputSchema: {},
}, tool(async () => {
  const ctx = await loadCtx();
  const items = [...ctx.trash].sort((a, b) => b.trashed.localeCompare(a.trashed));
  if (!items.length) return '휴지통이 비어 있어요.';
  return [`휴지통 ${items.length}개 (${M.TRASH_DAYS}일 보관)`, ...items.map((o) => `- ${titleOf(o)} id=${o.id} · 지운 때 ${o.trashed} · 원래 위치: ${pathOf(ctx, o) || '(최상위)'} · ${M.trashDaysLeft(o)}일 뒤 완전 삭제`)].join('\n');
}));

server.registerTool('restore_page', {
  title: '휴지통에서 되살리기',
  description: `휴지통에 있는 페이지를 원래 자리로 되살립니다(하위 페이지도 함께). 원래 위치가 없어졌거나 그것도 휴지통에 있으면 최상위로 옮겨요.
언제 쓰나: "지운 거 되살려줘", "복구해줘". id를 모르면 먼저 list_trash.`,
  inputSchema: { page: z.string().describe('휴지통 속 페이지의 id 또는 제목') },
}, tool(async ({ page }) => {
  const ctx = await loadCtx();
  const q = page.trim();
  let o = ctx.byId.get(q);
  if (!o) {
    const hits = ctx.trash.filter((x) => (x.title ?? '') === q);
    if (hits.length !== 1) throw new Error(hits.length ? `휴지통에 '${q}'가 ${hits.length}개예요. list_trash로 id를 확인하세요.` : `휴지통에 '${q}'가 없어요. list_trash로 확인하세요.`);
    o = hits[0];
  }
  const root = M.trashRoot(ctx, o);
  if (!root) throw new Error(`'${titleOf(o)}'은(는) 휴지통에 있지 않아요.`);
  const back = M.restored(ctx, root);
  await put({ ...back, meta: true });
  return `되살렸어요: ${titleOf(root)}${back.parent === null && root.parent ? ' (원래 위치가 없어져서 최상위로)' : ''}`;
}));

server.registerTool('get_database_schema', {
  title: '데이터베이스 구조 보기',
  description: `데이터베이스에 어떤 속성(열)이 있는지 — 이름, 타입, 선택/상태 옵션, 관계형 대상, 수식 — 과 저장된 보기(필터·정렬) 목록을 보여 줍니다.
언제 쓰나: 데이터베이스 항목을 만들거나(create_page) 속성을 고치거나(update_page) 조건 검색(query_database)하기 전에, 정확한 속성 이름과 쓸 수 있는 값을 확인할 때.`,
  inputSchema: { database: z.string().describe('데이터베이스 제목 또는 id') },
}, tool(async ({ database }) => {
  const ctx = await loadCtx();
  const db = find(ctx, database, { kind: 'database' });
  const cols = M.columnsOf(ctx, db);
  const rows = M.rowsOf(ctx, db);
  const out = [`# ${titleOf(db)} (id=${db.id})`, `위치: ${pathOf(ctx, db) || '(최상위)'} · 항목 ${rows.length}개`];
  if (db.schema?.defaultTemplate) out.push(`「새로 만들기」 기본 템플릿: ${titleOf(ctx.byId.get(db.schema.defaultTemplate))}`);
  if (db.schema?.sources) out.push(`통합 데이터베이스: ${db.schema.sources === 'all' ? '모든 페이지' : M.sourceDbs(ctx, db).map(titleOf).join(', ')}의 항목을 모아서 보여 줌 (직접 항목 추가 불가)`);
  out.push('', '## 속성');
  for (const c of cols) {
    const extra = [];
    if (c.options) extra.push(`옵션: ${c.options.map((o) => (c.type === 'status' ? `${o.name}(${c.groups?.find((g) => g.id === o.group)?.name ?? o.group})` : o.name)).join(', ') || '(없음)'}`);
    if (c.type === 'relation') extra.push(`대상 DB: ${titleOf(ctx.byId.get(c.target))}`);
    if (c.type === 'formula') extra.push(`식: ${c.expr}`);
    if (c.type === 'rollup') extra.push(`계산: ${M.ROLLUP_FNS[c.fn] ?? c.fn}`);
    if (M.COMPUTED.has(c.type)) extra.push('자동 계산(쓰기 불가)');
    if (c.pageShow) extra.push(`페이지에서 ${c.pageShow === 'hide' ? '항상 숨김' : '비어 있으면 숨김'}`);
    out.push(`- ${c.name}: ${M.TYPES[c.type]?.label ?? c.type} [${c.type}]${extra.length ? ` — ${extra.join(' · ')}` : ''}`);
  }
  const views = ctx.viewsOf(db.id);
  if (views.length) {
    const nm = (id) => cols.find((c) => c.id === id)?.name ?? '?';
    out.push('', '## 저장된 보기 (query_database의 view로 이름 지정 가능)');
    for (const v of views) {
      const f = (v.filters ?? []).map((x) => `${nm(x.prop)} ${x.op} ${x.value ?? ''}`.trim()).join(v.filterMode === 'or' ? ' 또는 ' : ' 그리고 ');
      const s = (v.sorts ?? []).map((x) => `${nm(x.prop)} ${x.dir === 'desc' ? '내림차순' : '오름차순'}`).join(', ');
      out.push(`- ${v.name} (${M.VIEW_TYPES[v.type] ?? v.type})${f ? ` · 필터: ${f}` : ''}${s ? ` · 정렬: ${s}` : ''}${v.shuffle ? ` · 무작위 순서(${R.INTERVALS[v.shuffle] ?? v.shuffle})` : ''}${v.topN > 0 ? ` · ${v.shuffle ? '무작위' : '상위'} ${v.topN}개만` : ''}${v.colOrder ? ` · 속성 순서: ${M.viewColumns(ctx, db, v).map((c) => c.name).join(', ')}` : ''}`);
    }
  }
  return out.join('\n');
}));

const OPS_HELP = Object.entries(M.OPS).map(([k, ops]) => `${k}: ${Object.keys(ops).join('/')}`).join('; ');
server.registerTool('query_database', {
  title: '데이터베이스 항목 조회',
  description: `데이터베이스 안 항목(행)을 필터·정렬해서 속성 값과 함께 가져옵니다. 앱 화면의 필터·정렬과 같은 규칙으로 동작해요.
언제 쓰나: "이번 주 할 일 보여줘", "완료 안 된 것만", "점수 높은 순으로", "9월 일기 목록" 같은 조건부 조회. 조건 없이 부르면 전체 항목.
- filters: [{"property":"속성 이름","op":"연산자","value":값}]. 속성 타입별 연산자 — ${OPS_HELP}.
  날짜 value는 "YYYY-MM-DD" 또는 today/tomorrow/yesterday/this_week/last_week/next_week/this_month/past_7/next_7. 상태의 group/not_group은 todo/doing/done. 관계형 contains의 value는 항목 id.
- match: "and"(모두 만족, 기본) 또는 "or"(하나라도).
- sorts: [{"property":"속성 이름","direction":"asc"|"desc"}]. 제목으로 정렬하려면 property에 "이름".
- view: 저장된 보기 이름(get_database_schema에서 확인)을 주면 그 보기의 필터·정렬·"무작위 순서"·"상위 N개만" 설정을 먼저 적용.
- search: 제목·속성·본문에 들어간 단어로 추가 거르기.
속성 이름을 모르면 먼저 get_database_schema를 부르세요.`,
  inputSchema: {
    database: z.string().describe('데이터베이스 제목 또는 id'),
    filters: z.array(z.object({ property: z.string(), op: z.string(), value: z.any().optional() })).optional(),
    match: z.enum(['and', 'or']).optional(),
    sorts: z.array(z.object({ property: z.string(), direction: z.enum(['asc', 'desc']).optional() })).optional(),
    view: z.string().optional().describe('저장된 보기 이름'),
    search: z.string().optional().describe('추가 텍스트 검색어'),
    limit: z.number().int().min(1).max(500).optional().describe('최대 개수 (기본 50)'),
    include_content: z.boolean().optional().describe('true면 각 항목의 본문도 포함 (길어질 수 있음)'),
  },
}, tool(async ({ database, filters = [], match, sorts = [], view, search = '', limit = 50, include_content = false }) => {
  const ctx = await loadCtx();
  const db = find(ctx, database, { kind: 'database' });
  const base = view ? ctx.viewsOf(db.id).find((v) => v.name === view) : {};
  if (!base) throw new Error(`'${view}' 보기가 없어요. 있는 보기: ${ctx.viewsOf(db.id).map((v) => v.name).join(', ') || '(없음)'}`);
  const { filters: fs2, sorts: ss2 } = viewRules(ctx, db, filters, sorts);
  const v = {
    filters: [...(base.filters ?? []), ...fs2],
    filterMode: match ?? base.filterMode ?? 'and',
    sorts: [...ss2, ...(base.sorts ?? [])],
    topN: base.topN, // 저장된 보기의 "상위 N개만" 설정
    shuffle: base.shuffle, seed: base.seed ?? base.id, // 저장된 보기의 "무작위 순서" (앱과 같은 순서)
  };
  const { rows } = M.runView(ctx, db, v, undefined, search);
  const out = [`'${titleOf(db)}' — 조건에 맞는 항목 ${rows.length}개${rows.length > limit ? ` (앞 ${limit}개만 표시)` : ''}`];
  for (const r of rows.slice(0, limit)) {
    out.push('', `## ${titleOf(r)} (id=${r.id})`, ...Object.entries(rowValues(ctx, db, r)).map(([k, x]) => `- ${k}: ${x}`));
    if (include_content && r.content?.trim()) out.push('본문:', r.content.trim());
  }
  return out.join('\n');
}));

server.registerTool('update_rows', {
  title: '데이터베이스 항목 여러 개 한꺼번에 고치기',
  description: `데이터베이스에서 고른 항목들의 속성 값을 한 번에 바꿉니다(앱 표에서 여러 행을 골라 「속성 일괄 변경」 하는 것과 같음). 한 번에 저장돼요.
언제 쓰나: "완료 안 된 할 일 전부 상태를 완료로", "이 항목들에 ○○ 태그 추가", "9월 일기 전부 분류를 ○○로". 항목 하나만이면 update_page.
- 고르기: filters/match(query_database와 같은 형식) 또는 ids(항목 id나 제목 배열). 둘 다 주면 둘 다 맞는 것만. 실수로 전체를 바꾸지 않게 둘 다 없으면 거절 — 전체면 all: true.
- preview: true면 바꾸지 않고 대상 목록만 보여 줌 (많이 바꿀 땐 먼저 확인하세요).
- properties: 모든 대상에 같은 값 {"속성 이름": 값} (형식은 update_page와 같음, null이면 지움).
- add / remove: 다중 선택·관계형에 값을 더하거나 빼기 {"태그": ["새 태그"]} (다른 값은 그대로).
${PROPS_HELP}`,
  inputSchema: {
    database: z.string().describe('데이터베이스 제목 또는 id'),
    filters: z.array(z.object({ property: z.string(), op: z.string(), value: z.any().optional() })).optional(),
    match: z.enum(['and', 'or']).optional(),
    ids: z.array(z.string()).optional().describe('바꿀 항목의 id 또는 제목'),
    all: z.boolean().optional().describe('true면 모든 항목'),
    properties: z.record(z.string(), z.any()).optional().describe('모두에 넣을 값 {"이름": 값}'),
    add: z.record(z.string(), z.array(z.string())).optional().describe('다중 선택·관계형에 더할 값'),
    remove: z.record(z.string(), z.array(z.string())).optional().describe('다중 선택·관계형에서 뺄 값'),
    preview: z.boolean().optional().describe('true면 대상 목록만 (안 바꿈)'),
  },
}, tool(async ({ database, filters = [], match, ids, all, properties = {}, add = {}, remove = {}, preview }) => {
  const ctx = await loadCtx();
  const db = find(ctx, database, { kind: 'database' });
  if (!filters.length && !ids?.length && !all) throw new Error('바꿀 항목을 filters나 ids로 정해 주세요. 모든 항목이면 all: true.');
  const { filters: fs } = viewRules(ctx, db, filters);
  let rows = M.runView(ctx, db, { filters: fs, filterMode: match ?? 'and', sorts: [] }).rows;
  if (ids?.length) {
    const pool = M.rowsOf(ctx, db), want = new Set();
    for (const ref of ids) {
      const hit = pool.filter((o) => o.id === ref || o.title === ref);
      if (hit.length !== 1) throw new Error(`'${titleOf(db)}'에서 '${ref}' 항목을 ${hit.length ? '하나로 특정할 수 없어요(제목이 여러 개). id로 주세요' : '찾을 수 없어요'}.`);
      want.add(hit[0].id);
    }
    rows = rows.filter((r) => want.has(r.id));
  }
  if (!rows.length) return '조건에 맞는 항목이 없어요.';
  const list = (rs) => rs.slice(0, 50).map((r) => `- ${titleOf(r)} (id=${r.id})`).concat(rs.length > 50 ? [`… 외 ${rs.length - 50}개`] : []);
  if (preview) return [`바뀔 항목 ${rows.length}개 (미리보기라 아직 안 바꿨어요)`, ...list(rows)].join('\n');
  if (![properties, add, remove].some((x) => Object.keys(x).length)) throw new Error('바꿀 값(properties·add·remove)을 주세요.');
  const colOf = (name) => {
    const col = M.columnsOf(ctx, db).find((c) => c.name === name);
    if (!col || !['multi_select', 'relation'].includes(col.type)) throw new Error(`add·remove는 다중 선택·관계형 속성에만 쓸 수 있어요: '${name}'`);
    return col;
  };
  const deltas = [...Object.entries(add).map(([n, v]) => [colOf(n), v, true]), ...Object.entries(remove).map(([n, v]) => [colOf(n), v, false])];
  // 행마다 앞 행의 결과(새 옵션·관계형 반대쪽)를 얹은 ctx로 → 서로 덮어쓰지 않음. 저장은 한 번에
  let c = ctx;
  const out = new Map();
  for (const r0 of rows) {
    const r = c.byId.get(r0.id), p = { ...properties };
    for (const [col, vals, plus] of deltas) {
      const v = M.value(c, r, col);
      let cur = p[col.name] ?? (col.type === 'relation' ? M.relIds(c, v) : Array.isArray(v) ? v : v ? [v] : []);
      if (col.type === 'relation') {
        const pool = M.rowsOf(c, c.byId.get(col.target) ?? { id: '' });
        const idOf = (ref) => pool.find((o) => o.id === ref || o.title === ref)?.id ?? ref;
        cur = plus ? [...new Set([...cur, ...vals.map(idOf)])] : cur.filter((x) => !vals.map(idOf).includes(x));
      } else cur = plus ? [...new Set([...cur, ...vals])] : cur.filter((x) => !vals.includes(x));
      p[col.name] = cur.length ? cur : null;
    }
    const objs = applyProps(c, r, p);
    for (const o of objs) out.set(o.id, o);
    c = withObjs(c, objs);
  }
  const ctx2 = await fillIds(withObjs(ctx, await putAll(out.values())));
  return [`${rows.length}개 항목을 바꿨어요`, ...rows.slice(0, 20).map((r) => `- ${titleOf(r)}: ${JSON.stringify(rowValues(ctx2, db, ctx2.byId.get(r.id)))}`), ...(rows.length > 20 ? [`… 외 ${rows.length - 20}개`] : [])].join('\n');
}));

// ── 데이터베이스 만들기 · 속성 추가 · 보기 만들기 (노션 옮기기 등) ─────────────
const PROP_SPEC = z.object({
  name: z.string().describe('속성 이름'),
  type: z.enum(M.ADDABLE).describe('속성 유형'),
  options: z.array(z.union([z.string(), z.object({ name: z.string(), color: z.string().optional(), group: z.enum(['todo', 'doing', 'done']).optional() })])).optional()
    .describe('선택·다중 선택·상태의 옵션. 문자열 또는 {name, color, group}. 상태는 group(todo/doing/done) 필수, 안 주면 기본(시작 전·진행 중·완료)'),
  target: z.string().optional().describe('관계형: 연결할 데이터베이스 제목 또는 id (자기 자신도 가능). 반대쪽 속성은 자동으로 생김'),
  relation: z.string().optional().describe('롤업: 이 DB의 관계형 속성 이름'),
  rollup_property: z.string().optional().describe('롤업: 연결된 DB에서 모을 속성 이름 (count면 생략)'),
  fn: z.enum(Object.keys(M.ROLLUP_FNS)).optional().describe(`롤업 계산: ${Object.entries(M.ROLLUP_FNS).map(([k, l]) => `${k}(${l})`).join(', ')}`),
  expr: z.string().optional().describe('수식: 앱 수식 문법의 식 (노션 수식과 다를 수 있음)'),
  format: z.enum(Object.keys(M.NUMBER_FORMATS)).optional().describe('숫자 표시 형식'),
  page_show: z.enum(['always', 'empty', 'hide']).optional().describe('항목 페이지에서 이 속성을: always(항상 표시, 기본) / empty(비어 있을 때 숨기기) / hide(항상 숨기기)'),
});
const OPT_COLORS = M.COLORS.slice(1);
// 속성 하나 추가 → 저장할 객체들 (DB + 관계형 반대쪽 DB)
function addProp(ctx, db, spec) {
  let { prop, objs } = M.addProperty(ctx, db, spec.type, spec.name);
  if (prop.name !== spec.name) throw new Error(`'${titleOf(db)}'에 '${spec.name}' 속성이 이미 있어요.`);
  let cfg = {};
  if (spec.options && ['select', 'multi_select', 'status'].includes(spec.type)) {
    const opts = spec.options.map((o, i) => (typeof o === 'string' ? { name: o } : o)).map((o, i) => ({ name: o.name, color: OPT_COLORS.includes(o.color) ? o.color : OPT_COLORS[i % OPT_COLORS.length], ...(spec.type === 'status' ? { group: o.group ?? 'todo' } : {}) }));
    cfg.options = opts;
  }
  if (spec.type === 'number' && spec.format) cfg.format = spec.format;
  if (spec.page_show && spec.page_show !== 'always') cfg.pageShow = spec.page_show;
  if (spec.type === 'formula') cfg.expr = spec.expr ?? '';
  if (spec.type === 'rollup') {
    const rel = M.propsOf(objs[0]).find((p) => p.name === spec.relation && p.type === 'relation');
    if (!rel) throw new Error(`롤업 '${spec.name}': 관계형 속성 '${spec.relation}'이(가) 없어요. 관계형을 먼저 만드세요.`);
    let tp = 'title';
    if ((spec.fn ?? 'count') !== 'count' && spec.rollup_property) {
      const tdb = ctx.byId.get(rel.target);
      const hit = spec.rollup_property === '이름' || spec.rollup_property === 'title' ? { id: 'title' } : M.propsOf(tdb).find((p) => p.name === spec.rollup_property);
      if (!hit) throw new Error(`롤업 '${spec.name}': '${titleOf(tdb)}'에 '${spec.rollup_property}' 속성이 없어요.`);
      tp = hit.id;
    }
    cfg = { relation: rel.id, target: tp, fn: spec.fn ?? 'count' };
  }
  if (Object.keys(cfg).length) objs = [{ ...objs[0], schema: { ...objs[0].schema, properties: M.propsOf(objs[0]).map((p) => (p.id === prop.id ? { ...p, ...cfg } : p)) } }];
  if (spec.type === 'relation') {
    if (!spec.target) throw new Error(`관계형 '${spec.name}': target(연결할 데이터베이스)을 주세요.`);
    const t = spec.target === db.id || spec.target === db.title ? objs[0] : find(ctx, spec.target, { kind: 'database' });
    const c2 = M.buildCtx([...ctx.objs.filter((o) => o.id !== db.id), objs[0]]);
    objs = M.linkRelation(c2, objs[0], prop.id, t.id === db.id ? db.id : t.id);
  }
  return objs;
}
const schemaLine = (ctx, db) => M.columnsOf(ctx, db).map((c) => `${c.name}(${M.TYPES[c.type]?.label ?? c.type})`).join(', ');

server.registerTool('create_database', {
  title: '데이터베이스 만들기',
  description: `새 데이터베이스(표)를 만들고 속성까지 한 번에 정합니다. 항목은 만든 뒤 create_page(parent=이 DB)로 넣어요.
언제 쓰나: "○○ 데이터베이스 만들어줘", 노션 DB를 옮길 때.
- parent가 일반 페이지면 기본은 그 페이지 본문 끝에 인라인 DB로 들어감(inline:false면 누르면 열리는 페이지 블록). parent 없으면 사이드바 최상위.
- parent가 템플릿이면 템플릿 본문에 인라인 DB로 들어감. template_mode: copy(템플릿으로 새 페이지를 만들 때마다 빈 표를 새로 복사, 기본) 또는 shared(모든 페이지가 이 표 하나를 같이 봄).
- title_property: 제목 열 이름(기본 "이름"). 예: 일기면 "제목".
- 관계형은 target에 이미 있는 DB를 주세요(반대쪽 속성 자동 생성). 롤업은 같은 요청 안에서 그 관계형 다음에 두면 됨.
- 보기는 기본 "표" 하나. 더 필요하면 create_view.`,
  inputSchema: {
    title: z.string().describe('데이터베이스 이름'),
    parent: z.string().optional().describe('넣을 페이지 제목 또는 id. 비우면 최상위'),
    inline: z.boolean().optional().describe('부모 페이지 본문 안에 표로 보이게(기본 true)'),
    icon: z.string().optional().describe(`아이콘: ${ICON_HELP}`),
    title_property: z.string().optional().describe('제목 열 이름 (기본 "이름")'),
    properties: z.array(PROP_SPEC).optional().describe('추가할 속성들(순서대로)'),
    template_mode: z.enum(['copy', 'shared']).optional().describe('parent가 템플릿일 때: copy(쓸 때마다 새로 복사, 기본) / shared(모든 페이지가 공유)'),
  },
}, tool(async ({ title, parent, inline = true, icon, title_property, properties = [], template_mode = 'copy' }) => {
  let ctx = await loadCtx();
  const p = parent ? find(ctx, parent) : null;
  if (p && p.kind !== 'page' && p.kind !== 'template') throw new Error('데이터베이스는 페이지·템플릿 안이나 최상위에만 만들 수 있어요.');
  const inTpl = p?.kind === 'template';
  const isInline = !!p && (inline || inTpl);
  const [db0, view] = M.newDatabase({ title, parent: p?.id ?? null, ...(isInline ? { inline: true } : {}), ...(icon ? { icon } : {}),
    ...(title_property ? { schema: { properties: [{ ...M.TITLE_PROP, name: title_property }] } } : {}) });
  let objs = new Map([[db0.id, db0], [view.id, view]]);
  for (const spec of properties) {
    const c = M.buildCtx([...ctx.objs.filter((o) => !objs.has(o.id)), ...objs.values()]);
    for (const o of addProp(c, c.byId.get(db0.id), spec)) objs.set(o.id, o);
  }
  ctx = withObjs(ctx, await putAll(objs.values()));
  if (p) {
    const host = ctx.byId.get(p.id);
    ctx = withObjs(ctx, isInline
      ? [await put({ ...host, content: `${(host.content ?? '').trimEnd()}\n\n<!-- block ${JSON.stringify({ type: 'database', dbId: db0.id, ...(inTpl ? { mode: template_mode } : {}) })} -->\n`.replace(/^\n+/, '') })]
      : await putAll(M.linkSubpage(ctx, db0.id, null, p.id)));
  }
  return `만들었어요: ${brief(ctx, ctx.byId.get(db0.id))}${isInline ? ' (페이지 안 인라인)' : ''}\n속성: ${schemaLine(ctx, ctx.byId.get(db0.id))}`;
}));

server.registerTool('add_property', {
  title: '데이터베이스 속성 추가',
  description: '이미 있는 데이터베이스에 속성(열)을 하나 추가합니다. 형식은 create_database의 properties 한 칸과 같아요.',
  inputSchema: { database: z.string().describe('데이터베이스 제목 또는 id'), property: PROP_SPEC },
}, tool(async ({ database, property }) => {
  const ctx = await loadCtx();
  const db = find(ctx, database, { kind: 'database' });
  const ctx2 = withObjs(ctx, await putAll(addProp(ctx, db, property)));
  return `추가했어요: '${property.name}'\n속성: ${schemaLine(ctx2, ctx2.byId.get(db.id))}`;
}));

server.registerTool('set_default_template', {
  title: '기본 템플릿 지정',
  description: '데이터베이스에서 「새로 만들기」를 누르면 기본으로 쓸 템플릿을 정합니다. template을 비우면(또는 null) 빈 페이지로 돌아가요. 템플릿에 든 속성 값(관계형 포함)이 새 항목에 그대로 들어가요.',
  inputSchema: { database: z.string().describe('데이터베이스 제목 또는 id'), template: z.string().nullable().optional().describe('템플릿 제목 또는 id (비우면 빈 페이지)') },
}, tool(async ({ database, template }) => {
  const ctx = await loadCtx();
  const db = find(ctx, database, { kind: 'database' });
  const tpls = ctx.kids(db.id).filter((o) => o.kind === 'template');
  const t = template ? tpls.find((o) => o.id === template || o.title === template) : null;
  if (template && !t) throw new Error(`'${titleOf(db)}'에 '${template}' 템플릿이 없어요. 있는 템플릿: ${tpls.map(titleOf).join(', ') || '(없음)'}`);
  await put({ ...db, schema: { ...db.schema, defaultTemplate: t?.id } });
  return `「새로 만들기」 기본: ${t ? titleOf(t) : '빈 페이지'}`;
}));

server.registerTool('set_property_display', {
  title: '속성 표시 여부 바꾸기',
  description: '데이터베이스 항목 페이지에서 이 속성을 항상 표시(always) / 비어 있을 때 숨기기(empty) / 항상 숨기기(hide) 중 어떻게 보일지 정합니다. 숨긴 속성은 페이지의 「숨겨진 속성 N개」를 눌러 볼 수 있어요.',
  inputSchema: { database: z.string().describe('데이터베이스 제목 또는 id'), property: z.string().describe('속성 이름'), page_show: z.enum(['always', 'empty', 'hide']) },
}, tool(async ({ database, property, page_show }) => {
  const ctx = await loadCtx();
  const db = find(ctx, database, { kind: 'database' });
  const prop = M.propsOf(db).find((p) => p.name === property);
  if (!prop || prop.type === 'title') throw new Error(`'${titleOf(db)}'에 바꿀 수 있는 '${property}' 속성이 없어요.`);
  await putAll(M.updateProperty(ctx, db, prop.id, { pageShow: page_show === 'always' ? undefined : page_show }));
  return `바꿨어요: '${property}' → ${{ always: '항상 표시', empty: '비어 있을 때 숨기기', hide: '항상 숨기기' }[page_show]}`;
}));

server.registerTool('set_order', {
  title: '순서 바꾸기 (속성·옵션·보기)',
  description: `데이터베이스 안 목록의 순서를 바꿉니다 (앱에서 끌어 옮기는 것과 같아요). order에 이름을 원하는 순서대로 주면 그 순서로 앞에 오고, 안 준 것은 원래 순서대로 뒤에 붙어요.
- what=properties: 속성 순서 — 항목 페이지에 보이는 순서이자, 보기에 따로 정한 순서가 없을 때의 열 순서. view(보기 이름)를 주면 그 보기에서만의 순서(표 열·카드에 보이는 속성).
- what=options: property(선택·다중 선택·상태)의 옵션 순서. 보드 열도 이 순서를 따라요.
- what=views: 보기(탭) 순서. 맨 앞 보기가 데이터베이스를 열면 처음 보이는 보기.
- what=templates: 「새로 만들기 ▾」 메뉴의 템플릿 순서 (템플릿 제목).
정렬 규칙끼리의 순서는 create_view의 sorts 순서로 정해요.`,
  inputSchema: {
    database: z.string().describe('데이터베이스 제목 또는 id'),
    what: z.enum(['properties', 'options', 'views', 'templates']),
    order: z.array(z.string()).min(1).describe('이름들 (원하는 순서대로)'),
    property: z.string().optional().describe('what=options: 옵션을 가진 속성 이름'),
    view: z.string().optional().describe('what=properties: 이 보기에서만 순서를 바꾸려면 보기 이름'),
  },
}, tool(async ({ database, what, order, property, view }) => {
  const ctx = await loadCtx();
  const db = find(ctx, database, { kind: 'database' });
  const names = [...new Set(order)];
  const arrange = (list, nameOf) => { // 준 이름 순서대로 앞에, 나머지는 원래 순서대로 뒤에
    const miss = names.filter((n) => !list.some((x) => nameOf(x) === n));
    if (miss.length) throw new Error(`없는 이름: ${miss.join(', ')} (있는 것: ${list.map(nameOf).join(', ')})`);
    return [...names.map((n) => list.find((x) => nameOf(x) === n)), ...list.filter((x) => !names.includes(nameOf(x)))];
  };
  const views = ctx.viewsOf(db.id);
  if (what === 'views') {
    const vs = arrange(views, (v) => v.name);
    await putAll(M.renumber(vs, 'order'));
    return `보기 순서: ${vs.map((v) => v.name).join(', ')}`;
  }
  if (what === 'templates') {
    const ts = arrange(ctx.kids(db.id).filter((o) => o.kind === 'template'), titleOf);
    await putAll(M.renumber(ts, 'order').map((o) => ({ ...o, meta: true }))); // 순서만 바뀜 → 최종 편집 일시 그대로 (앱과 같음)
    return `템플릿 순서: ${ts.map(titleOf).join(', ')}`;
  }
  if (what === 'options') {
    const prop = M.propsOf(db).find((p) => p.name === property && p.options);
    if (!prop) throw new Error(`'${titleOf(db)}'에 옵션이 있는 '${property ?? ''}' 속성(선택·다중 선택·상태)이 없어요.`);
    const options = arrange(prop.options, (o) => o.name);
    await putAll(M.updateProperty(ctx, db, prop.id, { options }));
    return `'${property}' 옵션 순서: ${options.map((o) => o.name).join(', ')}`;
  }
  if (view) {
    const v = views.find((x) => x.name === view);
    if (!v) throw new Error(`'${titleOf(db)}'에 '${view}' 보기가 없어요. 있는 보기: ${views.map((x) => x.name).join(', ')}`);
    const cols = arrange(M.viewColumns(ctx, db, v), (c) => c.name);
    await put({ ...v, colOrder: cols.map((c) => c.id) });
    return `'${view}' 보기의 속성 순서: ${cols.map((c) => c.name).join(', ')}`;
  }
  if (db.schema?.sources) throw new Error('통합 데이터베이스는 원본 데이터베이스들의 속성을 모아 보여 줘요. 순서는 보기마다 정하니 view(보기 이름)를 주세요.');
  const props = arrange(M.propsOf(db), (p) => p.name);
  await put({ ...db, schema: { ...db.schema, properties: props } });
  return `속성 순서: ${props.map((p) => p.name).join(', ')}`;
}));

server.registerTool('create_view', {
  title: '데이터베이스 보기 만들기',
  description: `데이터베이스에 보기(탭)를 만듭니다. 같은 이름의 보기가 있으면 그 보기를 이 설정으로 바꿔요.
- type: ${Object.entries(M.VIEW_TYPES).map(([k, l]) => `${k}(${l})`).join(', ')}
- filters/match/sorts: query_database와 같은 형식.
- shuffle: 무작위 순서(새로 섞는 때) — ${Object.entries(R.INTERVALS).map(([k, l]) => `${k}(${l})`).join(', ')}. top_n과 같이 쓰면 "무작위 N개".
- top_n: 정렬(또는 무작위) 순서대로 앞의 N개만.
- free(자유 배치): 카드를 앱에서 끌어 아무 데나 놓는 게시판. 카드 자리는 앱에서 정하고, 같은 이름으로 다시 만들어도 자리는 유지돼요. 카드에 보일 속성은 visible.
- group_by: 보드의 묶는 속성, date_property: 캘린더의 날짜 속성, visible: 표 외 보기에 보일 속성 이름들.
- first: true면 맨 앞 탭(DB를 열면 처음 보이는 보기)으로.
- 레이아웃: open_mode(항목을 full 전체 페이지 / side 사이드 / center 중앙에서 열기), page_size(처음 불러올 개수), icons(페이지 아이콘 표시, 기본 true), wrap(모든 콘텐츠 줄바꿈 — 표는 기본 true이고 false면 칸마다 한 줄, 목록은 기본 false이고 true면 제목 줄바꿈), vlines(표 세로선, 기본 true), show_title(페이지 안 표의 제목 표시, 기본 true), cover(갤러리 카드 미리보기: none 카드 사용 안함 / auto / page 페이지 커버 / content 페이지 콘텐츠), card_size(갤러리 s/m/l).`,
  inputSchema: {
    database: z.string().describe('데이터베이스 제목 또는 id'),
    name: z.string().describe('보기 이름'),
    type: z.enum(Object.keys(M.VIEW_TYPES)).optional().describe('보기 종류 (기본 table)'),
    filters: z.array(z.object({ property: z.string(), op: z.string(), value: z.any().optional() })).optional(),
    match: z.enum(['and', 'or']).optional(),
    sorts: z.array(z.object({ property: z.string(), direction: z.enum(['asc', 'desc']).optional() })).optional(),
    shuffle: z.enum(Object.keys(R.INTERVALS)).optional(),
    top_n: z.number().int().min(1).optional(),
    group_by: z.string().optional(),
    date_property: z.string().optional(),
    visible: z.array(z.string()).optional(),
    open_mode: z.enum(['full', 'side', 'center']).optional(),
    page_size: z.number().int().min(1).max(1000).optional(),
    icons: z.boolean().optional(), wrap: z.boolean().optional(), vlines: z.boolean().optional(), show_title: z.boolean().optional(),
    cover: z.enum(['none', 'auto', 'page', 'content']).optional(),
    card_size: z.enum(['s', 'm', 'l']).optional(),
    first: z.boolean().optional().describe('true면 이 보기를 맨 앞 탭으로 (DB를 열면 처음 보이는 보기)'),
  },
}, tool(async ({ database, name, type = 'table', filters, match, sorts, shuffle, top_n, group_by, date_property, visible, open_mode, page_size, icons, wrap, vlines, show_title, cover, card_size, first }) => {
  // 레이아웃 옵션: 안 주면 그대로, 기본값을 주면 저장된 값을 지움(서버는 합쳐서 저장하고 null만 지움), 아니면 그 값
  const opt = (v, dflt) => (v === undefined ? undefined : v === dflt ? null : v);
  const ctx = await loadCtx();
  const db = find(ctx, database, { kind: 'database' });
  const { colOf, filters: fs, sorts: ss } = viewRules(ctx, db, filters, sorts);
  const old = ctx.viewsOf(db.id).find((v) => v.name === name);
  const v = { ...(old ?? M.newView(db.id, type)), name, type,
    filters: fs, filterMode: match ?? 'and', sorts: ss,
    shuffle, topN: top_n,
    groupBy: group_by ? colOf(group_by).id : undefined,
    dateProp: date_property ? colOf(date_property).id : undefined,
    ...(visible ? { visible: Object.fromEntries(visible.map((n) => [colOf(n).id, true])) } : {}),
    openMode: opt(open_mode, 'full'), pageSize: page_size,
    icons: opt(icons, true), wrap: opt(wrap, type === 'table'), vlines: opt(vlines, true), showTitle: opt(show_title, true), // 줄바꿈은 표만 기본이 켜짐
    cover, cardSize: opt(card_size, 'm') };
  if (first) v.order = Math.min(0, ...ctx.viewsOf(db.id).filter((x) => x.id !== v.id).map((x) => x.order ?? 0)) - 1;
  await put(v);
  return `${old ? '바꿨어요' : '만들었어요'}: '${titleOf(db)}'의 보기 '${name}' (${M.VIEW_TYPES[type]})${shuffle ? ` · 무작위(${R.INTERVALS[shuffle]})` : ''}${top_n ? ` · ${top_n}개만` : ''}`;
}));

server.registerTool('search', {
  title: '전체 검색',
  description: `모든 페이지와 데이터베이스 항목의 제목·속성 값·본문에서 단어를 찾습니다(띄어쓰기로 나눈 단어가 모두 들어간 것만, 대소문자 무시). 제목에 들어간 것이 먼저 나와요.
언제 쓰나: 사용자가 "○○ 관련 노트 찾아줘", "전에 ○○ 적어둔 거 어디 있지?"처럼 위치를 모르는 내용을 찾을 때, 또는 제목을 정확히 몰라서 read_page가 실패했을 때.
결과의 id로 read_page를 불러 전체 내용을 보세요.`,
  inputSchema: {
    query: z.string().min(1).describe('찾을 단어 (여러 개면 띄어쓰기)'),
    limit: z.number().int().min(1).max(100).optional().describe('최대 개수 (기본 20)'),
  },
}, tool(async ({ query, limit = 20 }) => {
  const ctx = await loadCtx();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = ctx.objs.filter((o) => words.every((w) => M.searchText(ctx, o).toLowerCase().includes(w)))
    .map((o) => ({ o, t: words.some((w) => (o.title ?? '').toLowerCase().includes(w)) }))
    .sort((a, b) => b.t - a.t || (b.o.updated ?? '').localeCompare(a.o.updated ?? ''));
  if (!hits.length) return `'${query}'이(가) 들어간 노트가 없어요.`;
  const snip = (s) => {
    const low = s.toLowerCase(), i = Math.max(...words.map((w) => low.indexOf(w)));
    return i < 0 ? '' : `…${s.slice(Math.max(0, i - 40), i + 60).replace(/\s+/g, ' ')}…`;
  };
  return [`${hits.length}개 찾음${hits.length > limit ? ` (앞 ${limit}개)` : ''}`,
    ...hits.slice(0, limit).map(({ o }) => `- ${brief(ctx, o)}${snip(o.content ?? '') ? `\n  ${snip(o.content)}` : ''}`)].join('\n');
}));

server.registerTool('daily_note', {
  title: '오늘의 노트 (날짜별 노트)',
  description: `그 날짜의 노트를 찾아 읽고, 없으면 만듭니다. 앱의 「오늘의 노트」(Alt+D)와 같은 규칙:
이름에 일기·데일리·다이어리·하루·daily·journal·diary가 들어간 데이터베이스(날짜 속성 있음)에서 그 날짜 항목 → 없으면 그 DB의 기본 템플릿으로 새 항목. 그런 DB가 없으면 제목이 그 날짜(YYYY-MM-DD)인 최상위 페이지(없으면 새로).
언제 쓰나: "오늘 일기에 ○○ 적어줘", "오늘 노트에 브리핑 붙여줘", "어제 일기 보여줘"처럼 날짜별 노트에 쓰거나 읽을 때. 덧붙이려면 돌려준 id로 update_page(append_content).`,
  inputSchema: { date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('날짜 YYYY-MM-DD (비우면 한국 시각 기준 오늘)') },
}, tool(async ({ date }) => {
  let ctx = await loadCtx();
  const r = M.dailyNote(ctx, date ?? M.todayKST());
  if (r.create.length) ctx = withObjs(ctx, await putAll(r.create));
  const o = ctx.byId.get(r.id);
  return `${r.create.length ? '만들었어요' : '있어요'}: ${brief(ctx, o)}\n\n## 본문\n${o.content?.trim() ? o.content.trim() : '(비어 있음)'}`;
}));

// ── LLM 위키 (제텔카스텐) ────────────────────────────────────
// 위키 노트 = 'LLM 위키' 데이터베이스의 항목. 노트끼리는 본문의 [[노트 이름]]으로 연결.
// 읽기·수정·삭제는 일반 도구(read_page·update_page·delete_page)를 그대로 쓰면 됨.
const WIKI_HELP = `LLM 위키는 사용자가 LLM(인공지능 모델) 지식을 제텔카스텐("제2의 뇌") 방식으로 모으는 전용 공간이에요.
- 노트끼리 본문에 [[노트 이름]]을 쓰면 연결돼요 ([[이름|보이는 글]]도 가능). 백링크는 자동 계산.
- 종류: ${W.KINDS.map((k) => `${k.name}(${k.hint})`).join(', ')}. 종류는 선택 사항. 영구 메모에는 시각 기반 ID(YYYYMMDDHHmm)가 자동으로 붙어요.
- 태그는 분류(여러 노트를 묶는 이름표), [[링크]]는 관계(이 생각이 저 생각과 어떻게 이어지는지)에 쓰세요.`;
const KIND_ENUM = z.enum(W.KINDS.map((k) => k.name));

async function wikiCtx() {
  const ctx = await loadCtx();
  const add = W.ensureWiki(ctx); // 처음이면 위키 공간, 새 종류가 생겼으면 선택지 보태기
  return add.length ? withObjs(ctx, await putAll(add)) : ctx;
}
const noteOf = (ctx, ref) => {
  const g = W.graph(ctx);
  const o = ctx.byId.get(ref) ?? g.resolve(ref);
  if (o && W.isNote(ctx, o)) return o;
  const near = g.notes.filter((n) => W.norm(n.title).includes(W.norm(ref))).slice(0, 10);
  throw new Error(`LLM 위키에 '${ref}' 노트가 없어요.${near.length ? `\n비슷한 이름: ${near.map((n) => titleOf(n)).join(', ')}` : ' wiki_list_notes로 목록을 확인하세요.'}`);
};
const noteLine = (ctx, n) => {
  const g = W.graph(ctx);
  const tags = n.props?.[W.propName(ctx, 'tags')];
  return `- ${titleOf(n)} [${W.kindOf(ctx, n) ?? '종류 없음'}]${W.zidOf(ctx, n) ? ` ID=${W.zidOf(ctx, n)}` : ''}${tags?.length ? ` · 태그: ${tags.join(', ')}` : ''} · 백링크 ${g.inc.get(n.id)?.size ?? 0} · 나가는 링크 ${g.out.get(n.id)?.size ?? 0} · id=${n.id}`;
};
const missingNote = (ctx, content) => {
  const g = W.graph(ctx);
  const miss = [...new Set(W.linksIn(content).filter((t) => !g.resolve(t)))];
  return miss.length ? `\n아직 없는 노트로 가는 링크: ${miss.join(', ')} (wiki_create_note로 만들 수 있어요)` : '';
};

server.registerTool('wiki_list_notes', {
  title: 'LLM 위키 노트 목록',
  description: `${WIKI_HELP}
LLM 위키의 노트 목록을 종류·ID·태그·백링크 수와 함께 보여 줍니다.
언제 쓰나: "LLM 위키에 뭐 있어?", "영구 메모만 보여줘", "인박스(임시 메모) 뭐 쌓였어?", "○○ 태그 노트" 같은 요청. 인박스 = 종류가 '임시 메모'인 노트.`,
  inputSchema: {
    type: KIND_ENUM.optional().describe('이 종류만 (예: 임시 메모 = 인박스)'),
    tag: z.string().optional().describe('이 태그가 붙은 것만'),
    query: z.string().optional().describe('제목·본문에 이 단어가 들어간 것만'),
  },
}, tool(async ({ type, tag, query }) => {
  const ctx = await wikiCtx();
  const tp = W.propName(ctx, 'tags');
  const list = W.graph(ctx).notes
    .filter((n) => !type || W.kindOf(ctx, n) === type)
    .filter((n) => !tag || (n.props?.[tp] ?? []).includes(tag))
    .filter((n) => !query || M.searchText(ctx, n).toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => titleOf(a).localeCompare(titleOf(b), 'ko'));
  return [`LLM 위키 노트 ${list.length}개${type ? ` (${type})` : ''}`, ...list.map((n) => noteLine(ctx, n))].join('\n');
}));

server.registerTool('wiki_create_note', {
  title: 'LLM 위키 노트 만들기',
  description: `${WIKI_HELP}
LLM 위키에 새 노트를 만듭니다. 본문에서 [[다른 노트 이름]]으로 연결하세요. 한 노트에는 한 생각만(원자적 노트).
언제 쓰나: "LLM 위키에 ○○ 정리해줘", "이 논문 요약을 출처 메모로 남겨줘", "○○ 주제 허브 노트 만들어줘".
같은 이름의 노트가 이미 있으면 거절해요([[링크]]가 이름으로 연결되기 때문). 그땐 update_page로 고치세요.`,
  inputSchema: {
    title: z.string().min(1).describe('노트 이름 ([[이 이름]]으로 연결됨)'),
    type: KIND_ENUM.optional().describe('노트 종류 (선택)'),
    content: z.string().optional().describe('본문 (마크다운). [[노트 이름]]으로 다른 노트 연결'),
    tags: z.array(z.string()).optional().describe('태그 (분류용)'),
    source: z.string().optional().describe('출처 URL (출처 메모일 때)'),
  },
}, tool(async ({ title, type, content, tags, source }) => {
  const ctx = await wikiCtx();
  const dup = W.graph(ctx).resolve(title);
  if (dup) throw new Error(`'${titleOf(dup)}' 노트가 이미 있어요 (id=${dup.id}). 내용을 더하려면 update_page를 쓰세요.`);
  const o = W.newNote(ctx, { title: title.trim(), kind: type, content, source });
  const objs = tags?.length ? applyProps({ ...ctx, objs: [...ctx.objs, o], byId: new Map([...ctx.byId, [o.id, o]]) }, o, { [W.propName(ctx, 'tags')]: tags }) : [o];
  const ctx2 = withObjs(ctx, await putAll(objs.sort((a, b) => (b.id === o.id) - (a.id === o.id))));
  return `만들었어요:\n${noteLine(ctx2, ctx2.byId.get(o.id))}${missingNote(ctx2, o.content)}`;
}));

server.registerTool('wiki_capture', {
  title: 'LLM 위키 인박스에 빠른 메모',
  description: `${WIKI_HELP}
짧은 생각을 LLM 위키 인박스에 바로 던져 넣습니다(종류 = 임시 메모). 첫 줄이 제목이 돼요.
언제 쓰나: "이거 위키 인박스에 적어 둬", "나중에 정리할 메모로 남겨줘"처럼 일단 빠르게 적어 두는 요청.
나중에 정리할 땐 update_page로 제목·본문을 다듬고 properties {"종류": "영구 메모"} 등으로 승격하세요(영구 메모면 ID 자동).`,
  inputSchema: { text: z.string().min(1).describe('메모 내용 (첫 줄 = 제목)') },
}, tool(async ({ text: t }) => {
  const ctx = await wikiCtx();
  const o = W.capture(ctx, t);
  await put(o);
  return `인박스에 넣었어요: ${titleOf(o)} (id=${o.id})`;
}));

server.registerTool('wiki_merge_note', {
  title: 'LLM 위키 노트 합치기',
  description: `${WIKI_HELP}
노트 하나(보통 인박스의 임시 메모)를 다른 노트에 합칩니다(앱 인박스의 「합치기」와 같음): from의 제목·본문을 into 본문 끝에 덧붙이고, 태그도 합치고, 다른 노트에 있던 [[from]] 링크는 [[into]]로 바꾼 뒤, from은 휴지통으로 옮겨요(restore_page로 되살릴 수 있음).
언제 쓰나: "이 메모는 ○○ 노트에 합쳐 줘", "인박스 정리해서 비슷한 노트에 붙여 줘". 붙이기 전에 into를 read_page로 읽어 어울리는지 확인하는 게 좋아요.`,
  inputSchema: {
    from: z.string().describe('합칠(사라질) 노트 이름 또는 id'),
    into: z.string().describe('덧붙일 대상 노트 이름 또는 id'),
  },
}, tool(async ({ from, into }) => {
  const ctx = await wikiCtx();
  const a = noteOf(ctx, from), b = noteOf(ctx, into);
  if (a.id === b.id) throw new Error('같은 노트끼리는 합칠 수 없어요.');
  const out = W.mergeNote(ctx, a, b);
  await putAll([...out, { ...a, trashed: new Date().toISOString(), meta: true }]);
  const moved = out.length - 1;
  return `'${titleOf(a)}'을(를) '${titleOf(b)}'에 합쳤어요 (원래 노트는 휴지통으로${moved ? `, 다른 노트 ${moved}개의 링크를 [[${titleOf(b)}]]로 바꿈` : ''}).`;
}));

server.registerTool('wiki_links', {
  title: 'LLM 위키 노트의 연결 보기',
  description: `${WIKI_HELP}
노트 하나의 연결을 모두 보여 줍니다: 이 노트가 가리키는 노트(나가는 링크, 아직 없는 노트 포함), 이 노트를 가리키는 노트(백링크)와 그 문맥, 이름이 본문에 나오지만 아직 [[ ]]로 링크 안 된 곳(링크 안 된 언급).
언제 쓰나: "○○랑 연결된 노트 뭐 있어?", "○○를 언급한 곳", "연결할 만한 곳 찾아줘".`,
  inputSchema: { note: z.string().describe('노트 이름 또는 id') },
}, tool(async ({ note }) => {
  const ctx = await wikiCtx();
  const n = noteOf(ctx, note);
  const g = W.graph(ctx);
  const outs = [...new Set(W.linksIn(n.content))];
  const back = W.backlinks(ctx, n), un = W.unlinkedMentions(ctx, n);
  return [
    noteLine(ctx, n).slice(2),
    '', `## 나가는 링크 ${outs.length}`, ...outs.map((t) => `- ${g.resolve(t) ? titleOf(g.resolve(t)) : `${t} (아직 없는 노트)`}`),
    '', `## 백링크 (이 노트를 언급한 곳) ${back.length}`, ...back.flatMap(({ note: o, lines }) => [`- ${titleOf(o)} (id=${o.id})`, ...lines.map((l) => `  > ${l}`)]),
    '', `## 링크 안 된 언급 ${un.length}${un.length ? ' (wiki_link_mentions로 링크로 바꿀 수 있어요)' : ''}`, ...un.flatMap(({ note: o, lines, count }) => [`- ${titleOf(o)} — ${count}곳`, ...lines.map((l) => `  > ${l}`)]),
  ].join('\n');
}));

server.registerTool('wiki_link_mentions', {
  title: '링크 안 된 언급을 링크로 바꾸기',
  description: `${WIKI_HELP}
다른 노트 본문에 이 노트 이름이 [[ ]] 없이 그냥 적힌 곳을 [[노트 이름]] 링크로 바꿉니다(옵시디언의 '링크하기'). 코드·기존 링크·URL 안은 건드리지 않아요.
언제 쓰나: 사용자가 "○○ 언급된 곳 전부 링크 걸어줘"라고 할 때. 먼저 wiki_links로 어디가 바뀔지 확인해 알려 주는 게 좋아요.`,
  inputSchema: {
    note: z.string().describe('링크 대상 노트 이름 또는 id'),
    in: z.array(z.string()).optional().describe('이 노트들 안에서만 바꾸기 (이름 또는 id). 비우면 언급된 모든 노트'),
  },
}, tool(async ({ note, in: only }) => {
  const ctx = await wikiCtx();
  const n = noteOf(ctx, note);
  const limit = only?.length ? new Set(only.map((r) => noteOf(ctx, r).id)) : null;
  const targets = W.unlinkedMentions(ctx, n).filter(({ note: o }) => !limit || limit.has(o.id));
  await putAll(targets.map(({ note: o }) => ({ ...o, content: W.linkMentions(o.content, n.title) }))); // 한 번에 (노트마다 요청 X)
  return targets.length ? `[[${titleOf(n)}]] 링크로 바꿨어요: ${targets.map(({ note: o, count }) => `${titleOf(o)}(${count}곳)`).join(', ')}` : '바꿀 언급이 없어요.';
}));

server.registerTool('wiki_graph', {
  title: 'LLM 위키 연결 구조 (그래프)',
  description: `${WIKI_HELP}
노트들의 연결 구조를 글로 보여 줍니다. center 없이 부르면 전체: 많이 언급된 노트(허브), 아무 연결도 없는 고립 노트, 아직 없는 노트로 가는 링크, 전체 연결 목록.
center를 주면 로컬 그래프: 그 노트에서 depth 단계 안에 있는 노트들만.
언제 쓰나: "위키 구조 어때?", "고립된 노트 찾아줘", "○○ 주변에 뭐가 연결돼 있어?", "허브 노트 만들 만한 주제 추천해줘".`,
  inputSchema: {
    center: z.string().optional().describe('기준 노트 이름 또는 id (로컬 그래프)'),
    depth: z.number().int().min(1).max(5).optional().describe('로컬 그래프 단계 (기본 1)'),
  },
}, tool(async ({ center, depth = 1 }) => {
  const ctx = await wikiCtx();
  const c = center ? noteOf(ctx, center) : null;
  const { nodes, links } = W.graphData(ctx, { center: c?.id, depth });
  const name = (id) => nodes.find((x) => x.id === id)?.title ?? id;
  const real = nodes.filter((x) => !x.missing);
  const out = [c ? `'${titleOf(c)}' 로컬 그래프 (${depth}단계): 노트 ${real.length}개 · 연결 ${links.length}개` : `전체 그래프: 노트 ${real.length}개 · 연결 ${links.length}개`];
  if (!c) {
    const g = W.graph(ctx);
    const hubs = [...real].sort((a, b) => b.refs - a.refs).filter((x) => x.refs > 0).slice(0, 10);
    const lonely = real.filter((x) => !g.inc.get(x.id)?.size && !g.out.get(x.id)?.size);
    out.push('', '## 많이 언급된 노트', ...hubs.map((x) => `- ${x.title} (백링크 ${x.refs}, ${x.kind ?? '종류 없음'})`));
    out.push('', `## 연결 없는 노트 ${lonely.length}`, ...lonely.map((x) => `- ${x.title}`));
    out.push('', `## 아직 없는 노트로 가는 링크 ${g.missing.size}`, ...[...g.missing.values()].map((m) => `- ${m.title} ← ${[...m.from].map((id) => titleOf(ctx.byId.get(id))).join(', ')}`));
  } else {
    out.push('', '## 노트', ...nodes.map((x) => `- ${x.title}${x.missing ? ' (아직 없는 노트)' : ` [${x.kind ?? '종류 없음'}]`}`));
  }
  out.push('', '## 연결 (A → B = A가 [[B]]를 가리킴)', ...links.slice(0, 300).map((l) => `- ${name(l.s)} → ${name(l.t)}`));
  if (links.length > 300) out.push(`… (${links.length - 300}개 더)`);
  return out.join('\n');
}));


export function createServer(fn) {
  api = fn;
  const s = new McpServer({ name: 'my-notes', version: '1.0.0' });
  // 없는 인자는 조용히 버리지 말고 거절: update_page에 body(진짜 이름은 content)를 주면 「고쳤어요」만 나오고 본문이 그대로였음
  for (const [name, def, fn] of tools) s.registerTool(name, { ...def, inputSchema: z.object(def.inputSchema ?? {}).strict() }, fn);
  return s;
}
