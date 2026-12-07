// 데이터 모델 (화면과 무관한 순수 로직)
//
// 모든 것은 "객체" 하나 = .md 파일 하나:
//   { id, kind: 'page'|'database'|'template', parent, title, icon, cover, content(마크다운),
//     props: { 속성이름: 값 },            ← 데이터베이스 행(부모가 DB인 페이지)의 속성 값
//     schema: { properties, sources }     ← kind === 'database' 일 때만 (스키마)
//     repeat: {...} }                      ← 반복 템플릿
// 세 층을 분리해 저장: 데이터베이스(스키마) / 행(값, 파일 하나씩) / 보기(kind: 'view', parent = 원본 DB).
// 보기는 필터·정렬·그룹·표시 설정만 가지며 스키마나 행을 고치지 않음. 링크된 DB 블록의 보기는 그 블록(위치)에 저장.
// 속성 값은 "이름"으로 저장해서 파일만 봐도 읽히게 함. 속성/뷰/옵션 정의는 짧은 id로 참조.

import { rng, shuffle, periodKey } from './random.js';

export const uid = () => crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
export const sid = () => Math.random().toString(36).slice(2, 8);

// ── 동기화: 기기가 고친 칸만 서버 최신 위에 얹기 (store.js가 보내고 worker Vault.put이 받음) ──
// 글 지문(cyrb53). 본문은 지문만 기억·비교 → 대기열에 본문을 두 번 안 담고, 서버는 그사이 본문이 바뀌었는지 앎
export const textHash = (s = '') => {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
};
// 고치기 시작할 때의 서버 사본 (본문은 지문만)
export const syncBase = ({ content, ...o }) => ({ ...o, hash: textHash(content ?? '') });
// 정규식 특수문자 이스케이프 (Node 24의 RegExp.escape가 생기면 그걸로)
export const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// 그 사본 이후 바뀐 칸: 칸 이름('title'·'content'…), 속성 값은 이름별로 'props.<이름>' (지운 속성도 포함)
export function changedKeys(from, o) {
  const { hash, ...was } = from;
  const out = [];
  for (const k of new Set([...Object.keys(was), ...Object.keys(o)])) {
    if (k === 'content' || k === 'updated' || k === 'created' || sameJson(was[k], o[k])) continue;
    if (k === 'props' && isPlain(was.props) && isPlain(o.props)) {
      for (const p of new Set([...Object.keys(was.props), ...Object.keys(o.props)])) if (!sameJson(was.props[p], o.props[p])) out.push(`props.${p}`);
    } else out.push(k);
  }
  if (textHash(o.content ?? '') !== hash) out.push('content');
  return out;
}
// 본문(과 수정 시각)만 다른 두 사본 → 본문을 안 그리는 화면은 다시 그릴 필요 없음 (App.jsx save·Page.jsx memo)
export const onlyContent = (a, b) => a === b || (!!a && !!b && changedKeys(syncBase(a), b).every((k) => k === 'content'));

const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => ymd(new Date());
export const parseDay = (s) => { const [y, m, d] = s.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
export const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return ymd(d); };
export const DATE_RE = /^\d{4}-\d{2}-\d{2}/;
export const dateStart = (v) => (typeof v === 'string' && DATE_RE.test(v) ? v : v && typeof v === 'object' && !Array.isArray(v) ? v.start : undefined) || undefined;
export const dateEnd = (v) => (v && typeof v === 'object' && v.end) || dateStart(v);
export const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && 'start' in v && !v.start);

export const COLORS = ['default', 'gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'];
export const COLOR_LABEL = { default: '기본', gray: '회색', brown: '갈색', orange: '주황', yellow: '노랑', green: '초록', blue: '파랑', purple: '보라', pink: '분홍', red: '빨강' };

export const TYPES = {
  title: { label: '제목', icon: 'Aa' },
  text: { label: '텍스트', icon: '≡' },
  number: { label: '숫자', icon: '#' },
  select: { label: '선택', icon: '◉' },
  multi_select: { label: '다중 선택', icon: '☰' },
  status: { label: '상태', icon: '◔' },
  date: { label: '날짜', icon: '▦' },
  checkbox: { label: '체크박스', icon: '☑' },
  url: { label: 'URL', icon: '↗' },
  email: { label: '이메일', icon: '@' },
  phone: { label: '전화번호', icon: '☏' },
  files: { label: '파일과 미디어', icon: '⎙' },
  relation: { label: '관계형', icon: '⇄' },
  rollup: { label: '롤업', icon: '∑' },
  formula: { label: '수식', icon: 'ƒ' },
  created_time: { label: '생성 일시', icon: '◷' },
  updated_time: { label: '최종 편집 일시', icon: '◷' },
  source: { label: '출처', icon: '⌂' },
};
export const ADDABLE = Object.keys(TYPES).filter((t) => t !== 'title' && t !== 'source');
export const COMPUTED = new Set(['rollup', 'formula', 'created_time', 'updated_time', 'source']);
export const VIEW_TYPES = { table: '표', board: '보드', gallery: '갤러리', calendar: '캘린더', list: '리스트', mindmap: '마인드맵', free: '자유 배치' };
export const TITLE_PROP = { id: 'title', name: '이름', type: 'title' };

export const newSchema = () => ({ properties: [{ ...TITLE_PROP }] });
export const newView = (dbId, type = 'table', extra = {}) => ({ id: uid(), kind: 'view', parent: dbId, name: VIEW_TYPES[type], type, ...extra });
// 새 데이터베이스 = [DB(스키마), 기본 보기]
export function newDatabase(fields = {}, view = {}) {
  const db = { id: uid(), kind: 'database', title: '', ...fields, schema: { ...newSchema(), ...fields.schema } };
  return [db, newView(db.id, 'table', view)];
}
// 보기를 링크된 블록에 복사할 때: 위치 정보 빼고 설정만
export const viewSettings = ({ kind, parent, created, updated, order, ...v }) => v;

export const newStatus = () => ({
  groups: [{ id: 'todo', name: '할 일' }, { id: 'doing', name: '진행 중' }, { id: 'done', name: '완료' }],
  options: [
    { name: '시작 전', color: 'gray', group: 'todo' },
    { name: '진행 중', color: 'blue', group: 'doing' },
    { name: '완료', color: 'green', group: 'done' },
  ],
});

// ── 컨텍스트: 전체 객체 + 빠른 조회용 인덱스 ─────────────────────
// objs·kids에는 보기가 빠져 있음 (페이지 트리·검색에 안 나오게). 보기는 viewsOf(DB id)로.
// 휴지통: trashed(넣은 시각)가 있거나 조상 중 하나가 trashed인 객체는 objs·kids에서 빠짐.
// byId에는 남겨 둠 — 관계형·링크가 가리키던 대상을 잃지 않고, 열면 "휴지통에 있음"으로 보여 줄 수 있게.
export const TRASH_DAYS = 7;
// 하위 목록 정렬(order → created, 같으면 들어온 순서). 저장 1번엔 보통 정렬 기준이 그대로라,
// 같은 부모의 목록이 직전과 같은 자리에 같은 id·order·created면 직전 순서(순열)를 재사용 — 결과는 정렬과 같음.
const cmpKids = (a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.created ?? '').localeCompare(b.created ?? '');
const lastSort = { kids: new Map(), views: new Map() }; // 부모 id → { list(들어온 순서), perm }
const sortKids = (prev, next) => (list, key) => {
  const p = prev.get(key);
  const same = p && p.list.length === list.length && list.every((o, i) => { const q = p.list[i]; return o === q || (o.id === q.id && o.order === q.order && o.created === q.created); });
  const perm = same ? p.perm : list.map((_, i) => i).sort((a, b) => cmpKids(list[a], list[b]) || a - b);
  next.set(key, { list: [...list], perm });
  perm.forEach((j, i) => { list[i] = next.get(key).list[j]; });
};
// 저장 1번엔 보통 내용만 바뀌고 구조(id·부모·종류·순서·만든 시각·휴지통)는 그대로 → 직전 결과를 복사해
// 바뀐 객체만 갈아 끼움(정렬·휴지통 계산 생략). 구조가 바뀌었거나 개수가 다르면 처음부터.
const sameShape = (a, b) => a.id === b.id && a.parent === b.parent && a.kind === b.kind && a.order === b.order && a.created === b.created && a.trashed === b.trashed;
// 직전 결과 두 개를 기억: 행 추가·관계형 고르기·템플릿처럼 객체를 더해 임시로 부르는 곳이 앱의 직전 결과를 밀어내지 않게
let builds = []; // 최근 것부터 { all, byId, hid, kidsMap, viewMap, objs, trash }
function patchBuild(p, all) {
  if (!p || p.all.length !== all.length) return null;
  const changed = new Map();
  for (let i = 0; i < all.length; i++) {
    if (all[i] === p.all[i]) continue;
    if (!sameShape(all[i], p.all[i])) return null;
    changed.set(all[i].id, all[i]);
  }
  const swap = (o) => changed.get(o.id) ?? o;
  const byId = new Map(p.byId), kidsMap = new Map(p.kidsMap), viewMap = new Map(p.viewMap);
  for (const o of changed.values()) {
    byId.set(o.id, o);
    const m = o.kind === 'view' ? viewMap : kidsMap, k = o.parent ?? null;
    m.set(k, m.get(k).map(swap));
  }
  return { all: [...all], byId, hid: p.hid, kidsMap, viewMap, objs: p.objs.map(swap), trash: p.trash.map(swap) };
}
function fullBuild(all) {
  const byId = new Map(all.map((o) => [o.id, o]));
  const hid = new Map();
  const hidden = hider(byId, hid);
  const kidsMap = new Map(), viewMap = new Map();
  const objs = [];
  for (const o of all) {
    const m = o.kind === 'view' ? viewMap : kidsMap;
    if (o.kind !== 'view' && !hidden(o)) objs.push(o);
    const k = o.parent ?? null;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(o);
  }
  kidsMap.forEach(sortKids(lastSort.kids, (lastSort.kids = new Map())));
  viewMap.forEach(sortKids(lastSort.views, (lastSort.views = new Map())));
  return { all: [...all], byId, hid, kidsMap, viewMap, objs, trash: all.filter((o) => o.trashed && o.kind !== 'view') };
}
const hider = (byId, hid) => {
  const hidden = (o, depth = 0) => {
    if (!o || depth > 200) return false;
    if (hid.has(o.id)) return hid.get(o.id);
    const h = !!o.trashed || hidden(byId.get(o.parent), depth + 1);
    hid.set(o.id, h);
    return h;
  };
  return hidden;
};
export function buildCtx(all) {
  let b = null, at = -1;
  for (let i = 0; i < builds.length && !b; i++) if ((b = patchBuild(builds[i], all))) at = i;
  b ??= fullBuild(all);
  builds = [b, ...builds.filter((_, i) => i !== at)].slice(0, 2);
  const { objs, byId, kidsMap, viewMap, trash } = b;
  const hidden = hider(byId, b.hid); // hid는 구조에만 달려 있어서 직전 결과와 같이 써도 됨
  return {
    objs, byId,
    kids: (id) => (kidsMap.get(id ?? null) ?? []).filter((o) => !hidden(o)),
    allKids: (id) => kidsMap.get(id ?? null) ?? [], // 휴지통 속 하위 항목까지 (완전 삭제·복제용)
    isTrashed: (id) => hidden(byId.get(id)),
    trash, // 휴지통에 직접 넣은 것(하위 항목 제외)
    viewsOf: (id) => viewMap.get(id) ?? [], memo: new Map(), visiting: new Set(),
  };
}
// 하위 페이지를 노션처럼 부모 페이지 본문에 "페이지 블록"으로 보이게: 새 부모 본문 끝에 추가, 예전 부모 본문에선 뺌.
// 부모가 일반 페이지일 때만(데이터베이스 항목은 표로 보이므로 제외). 반환: 저장할 부모 페이지들.
const PAGE_BLOCK_RE = /^<!-- block (\{.*\}) -->$/;
const isPageBlockOf = (line, id) => { const m = line.trim().match(PAGE_BLOCK_RE); if (!m) return false; try { const b = JSON.parse(m[1]); return b.type === 'pageLink' && b.pageId === id; } catch { return false; } };
export function linkSubpage(ctx, id, oldParent, newParent) {
  if (oldParent === newParent) return [];
  const out = [];
  const op = ctx.byId.get(oldParent), np = ctx.byId.get(newParent);
  if (op?.kind === 'page' && (op.content ?? '').split('\n').some((l) => isPageBlockOf(l, id))) {
    out.push({ ...op, content: op.content.split('\n').filter((l) => !isPageBlockOf(l, id)).join('\n').replace(/\n{3,}/g, '\n\n') });
  }
  if (np?.kind === 'page' && !(np.content ?? '').split('\n').some((l) => isPageBlockOf(l, id))) {
    out.push({ ...np, content: `${(np.content ?? '').trimEnd()}\n\n<!-- block ${JSON.stringify({ type: 'pageLink', pageId: id })} -->\n`.replace(/^\n+/, '') });
  }
  return out;
}

// 끌어 옮기기: id를 target의 앞(before)/뒤(after)/안(inside)으로. 같은 부모의 형제 순서를 0,1,2…로 다시 매김.
// 반환: 저장할 객체(순서·부모가 바뀐 것만). 자기 자신·자손 안으로는 못 옮김.
export function reorderObjs(ctx, id, targetId, pos) {
  const o = ctx.byId.get(id), t = ctx.byId.get(targetId);
  if (!o || !t || descendants(ctx, id).includes(targetId)) return [];
  const parent = pos === 'inside' ? t.id : t.parent ?? null;
  const sibs = ctx.kids(parent).filter((k) => k.id !== id && k.kind !== 'template' && !k.system);
  const at = pos === 'inside' ? sibs.length : sibs.findIndex((k) => k.id === t.id) + (pos === 'after' ? 1 : 0);
  sibs.splice(at, 0, { ...o, parent });
  return sibs.map((k, i) => ({ ...k, order: i })).filter((k) => k.id === id || k.order !== (ctx.byId.get(k.id).order ?? 0));
}
// 목록에서 from번째를 to번째 앞(after면 뒤)으로 옮긴 새 목록 (속성·옵션·정렬·보기 탭 등을 끌어 옮길 때)
export function moveItem(list, from, to, after) {
  const next = [...list];
  const [x] = next.splice(from, 1);
  next.splice(to + (after ? 1 : 0) - (from < to ? 1 : 0), 0, x);
  return next;
}
// 옮긴 목록(새 순서)의 순서 값(field)을 base, base+1…로 다시 매김. 반환: 값이 바뀐 객체만 (저장할 것)
export const renumber = (list, field, base = 0) => list.map((o, i) => ({ ...o, [field]: base + i })).filter((o, i) => o[field] !== list[i][field]);
// 여러 행에 같은 값 → 저장할 객체 목록 (표의 속성 일괄 변경·MCP update_rows). val이 함수면 행마다 (지금 값) => 새 값.
// 관계형은 반대쪽 행까지 바뀌므로 바꿀 때마다 ctx를 새로 (다른 유형은 행끼리 서로 안 건드림)
export function setValueAll(ctx, rows, col, val) {
  const out = new Map();
  let c = ctx;
  for (const r of rows) {
    const cur = c.byId.get(r.id) ?? r;
    const objs = setValue(c, cur, col, typeof val === 'function' ? val(value(c, cur, col)) : val);
    for (const o of objs) out.set(o.id, o);
    if (rowProp(c, cur, col).type === 'relation') { const ids = new Set(objs.map((o) => o.id)); c = buildCtx([...c.objs.filter((o) => !ids.has(o.id)), ...objs]); }
  }
  return [...out.values()];
}
// 여러 행 복제: 사본은 각 원본 바로 아래. 반환 [새 객체들, 순서만 바뀐 기존 객체들]
export function copiesAfter(ctx, ids) {
  let c = ctx;
  const made = [], moved = new Map();
  for (const id of ids) {
    const r = c.byId.get(id);
    const copies = cloneTree(c, id, { title: `${r.title || '제목 없음'} (사본)` });
    made.push(...copies);
    const ord = reorderObjs(buildCtx([...c.objs, ...copies]), copies[0].id, id, 'after');
    for (const o of ord) moved.set(o.id, o);
    const changed = new Set(ord.map((o) => o.id));
    c = buildCtx([...c.objs.filter((o) => !changed.has(o.id)), ...copies.filter((o) => !changed.has(o.id)), ...ord]);
  }
  const mine = new Set(made.map((o) => o.id));
  return [made.map((o) => moved.get(o.id) ?? o), [...moved.values()].filter((o) => !mine.has(o.id))];
}
// 복구: 원래 자리로. 원래 부모가 없어졌거나 휴지통에 있으면 최상위로. (저장할 객체를 돌려줌)
export function restored(ctx, o) {
  const p = o.parent && ctx.byId.get(o.parent);
  return { ...o, trashed: null, ...(o.parent && (!p || ctx.isTrashed(p.id)) ? { parent: null } : {}) };
}
export const trashDaysLeft = (o) => Math.max(0, Math.ceil((Date.parse(o.trashed) + TRASH_DAYS * 864e5 - Date.now()) / 864e5));
// 휴지통 속 객체를 열었을 때 실제로 휴지통에 들어간 조상(복구 대상)
export const trashRoot = (ctx, o) => { for (let x = o, d = 0; x && d < 200; x = ctx.byId.get(x.parent), d++) if (x.trashed) return x; return null; };

export const dbOf = (ctx, row) => { const p = ctx.byId.get(row?.parent); return p?.kind === 'database' ? p : null; };
export const propsOf = (db) => db?.schema?.properties ?? [];
export const isRow = (ctx, o) => o.kind === 'page' && !!dbOf(ctx, o);

export function sourceDbs(ctx, db) {
  const src = db.schema?.sources;
  if (!src) return [db];
  return src === 'all'
    ? ctx.objs.filter((o) => o.kind === 'database' && !o.schema?.sources && o.system !== 'wiki')
    : src.map((id) => ctx.byId.get(id)).filter(Boolean);
}

// 행 목록. 통합 DB(sources)는 다른 DB의 행을 자동으로 모음 ('all'이면 모든 페이지. LLM 위키 노트는 따로라 제외).
export function rowsOf(ctx, db) {
  const src = db.schema?.sources;
  if (src === 'all') return ctx.objs.filter((o) => o.kind === 'page' && ctx.byId.get(o.parent)?.system !== 'wiki');
  return sourceDbs(ctx, db).flatMap((d) => ctx.kids(d.id).filter((o) => o.kind === 'page'));
}
// 랜덤 문구 블록의 문구 = 제목이 있는 항목. 「최신 항목」 = 첫 날짜 속성(없으면 만든 시각)이 가장 늦은 것 — 홈 화면 위젯(/api/widget)도 같은 것을 보여 줌
export const quoteRows = (ctx, db) => (db ? ctx.kids(db.id).filter((o) => o.kind === 'page' && o.title?.trim()) : []);
export function latestRow(ctx, db) {
  const dateCol = propsOf(db).find((c) => c.type === 'date');
  const when = (r) => (dateCol && dateStart(value(ctx, r, dateCol))) || r.created || '';
  return quoteRows(ctx, db).sort((a, b) => when(b).localeCompare(when(a)))[0];
}

// 개인 앱(사용자는 한국) — 서버(Cloudflare)는 UTC라 서버 시각의 「오늘」이 새벽엔 하루 전 (MCP daily_note·위젯 일정)
export const todayKST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
// 홈 화면 위젯 「다가오는 일정」(/api/widget): 첫 날짜 속성이 아직 안 끝난(끝 ≥ 오늘) 항목을 시작 순으로 n개
// (위젯 목록을 밀어서 넘겨 봄 — 50개면 몇 달 치, 위젯에 넘기는 크기가 너무 커지지 않게).
// when = 오늘 · 내일 · 11/19 (목) (+시각), 이미 시작한 기간은 끝나는 날(~12/1, 오늘까지)
export function upcoming(ctx, db, today, n = 50) {
  const col = propsOf(db).find((c) => c.type === 'date'), tomorrow = addDays(today, 1);
  const md = (d) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
  return quoteRows(ctx, db).map((r) => [r, col && value(ctx, r, col)])
    .filter(([, v]) => dateStart(v) && dateEnd(v).slice(0, 10) >= today)
    .sort(([, a], [, b]) => dateStart(a).localeCompare(dateStart(b)))
    .slice(0, n)
    .map(([r, v]) => {
      const s = dateStart(v), d = s.slice(0, 10), e = dateEnd(v).slice(0, 10), time = s.slice(11, 16);
      const when = d < today ? (e === today ? '오늘까지' : `~${md(e)}`)
        : (d === today ? '오늘' : d === tomorrow ? '내일' : `${md(d)} (${'일월화수목금토'[new Date(d).getUTCDay()]})`) + (time && ` ${time}`);
      return { id: r.id, title: r.title, when };
    });
}

// 통합 DB의 열 = 원본 DB들의 속성을 이름으로 합친 것
export function columnsOf(ctx, db) {
  if (!db.schema?.sources) return propsOf(db);
  const byName = new Map(propsOf(db).map((p) => [p.name, p]));
  for (const d of sourceDbs(ctx, db)) {
    for (const p of propsOf(d)) if (p.type !== 'title' && !byName.has(p.name)) byName.set(p.name, { ...p, id: `n:${p.name}` });
  }
  if (![...byName.values()].some((p) => p.type === 'source')) byName.set('\0출처', { id: '__source', name: '출처', type: 'source' });
  return [...byName.values()];
}
// 보기의 열 순서: 보기에 정한 순서(colOrder — 표 머리글·「속성」 메뉴에서 끌어 바꿈)대로, 거기 없는 속성(새로 만든 것)은 원래 순서대로 뒤에
export function viewColumns(ctx, db, view) {
  const order = view?.colOrder ?? [];
  const rank = (c, i) => (order.includes(c.id) ? order.indexOf(c.id) : order.length + i);
  return columnsOf(ctx, db).map((c, i) => [c, rank(c, i)]).sort((a, b) => a[1] - b[1]).map(([c]) => c);
}

// 행이 실제로 속한 DB의 같은 이름 속성 (통합 DB에서 편집·계산할 때 필요)
export function rowProp(ctx, row, col) {
  if (col.type === 'title' || col.type === 'source') return col;
  return propsOf(dbOf(ctx, row)).find((p) => p.name === col.name) ?? col;
}
// 이 행의 스키마에 실제로 있는 열인지 (통합 DB에서 남의 열에 값을 쓰지 않도록)
export const owns = (ctx, row, col) => col.type === 'title' || col.type === 'source' || propsOf(dbOf(ctx, row)).some((p) => p.name === col.name);

export const rawVal = (row, prop) => (prop.type === 'title' ? row.title : row.props?.[prop.name]);
// 관계형 값의 id들. 휴지통에 든 항목은 화면·개수(롤업)에서 빼고, 값을 고칠 때(setValue)만 all로 그대로 둠(복구하면 다시 이어지게)
export const relIds = (ctx, v, all = false) => (Array.isArray(v) ? v : v ? [v] : []).filter((id) => ctx.byId.has(id) && (all || !ctx.isTrashed?.(id)));

// 롤업·수식은 하나의 계산 그래프: 계산 중인 (행, 속성)을 다시 만나면 순환으로 판정
export function value(ctx, row, col) {
  const prop = rowProp(ctx, row, col);
  switch (prop.type) {
    case 'created_time': return row.created;
    case 'updated_time': return row.updated;
    case 'source': return dbOf(ctx, row)?.title || (dbOf(ctx, row) ? '제목 없음' : '페이지');
    case 'rollup':
    case 'formula': {
      const key = `${row.id}|${prop.id}`;
      if (ctx.memo.has(key)) return ctx.memo.get(key);
      if (ctx.visiting.has(key)) return prop.type === 'formula' ? '#순환 참조' : undefined;
      ctx.visiting.add(key);
      try {
        const v = prop.type === 'rollup' ? rollup(ctx, row, prop) : formula(ctx, row, prop);
        ctx.memo.set(key, v);
        return v;
      } finally { ctx.visiting.delete(key); }
    }
    default: return rawVal(row, prop);
  }
}

// 표시·검색·그룹용 문자열
export function toText(ctx, v, prop) {
  if (isEmpty(v)) return '';
  const t = prop?.type;
  if (t === 'relation') return relIds(ctx, v).map((id) => ctx.byId.get(id).title || '제목 없음').join(', ');
  if (t === 'files') return (v ?? []).map((f) => f.name).join(', ');
  if (t === 'checkbox' || typeof v === 'boolean') return v ? '✓' : '';
  if (t === 'created_time' || t === 'updated_time') return new Date(v).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
  if (dateStart(v) && (t === 'date' || typeof v === 'object')) return dateEnd(v) !== dateStart(v) ? `${dateStart(v)} → ${dateEnd(v)}` : dateStart(v);
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'number') return formatNumber(v, prop);
  return String(v);
}

export const NUMBER_FORMATS = { number: '숫자', comma: '쉼표 구분', percent: '퍼센트', won: '원 (₩)', dollar: '달러 ($)' };
export function formatNumber(n, prop) {
  if (typeof n !== 'number' || Number.isNaN(n)) return '';
  switch (prop?.format) {
    case 'comma': return n.toLocaleString('ko-KR');
    case 'percent': return `${n}%`;
    case 'won': return `₩${n.toLocaleString('ko-KR')}`;
    case 'dollar': return `$${n.toLocaleString('en-US')}`;
    default: return String(n);
  }
}

// ── 롤업 ──────────────────────────────────────────────────
export const ROLLUP_FNS = {
  show: '원래 값 표시', count: '연결된 항목 수', count_values: '값 개수', count_unique: '고유값 개수', count_empty: '빈 값 개수',
  sum: '합계', avg: '평균', min: '최솟값', max: '최댓값', earliest: '가장 이른 날짜', latest: '가장 늦은 날짜',
  checked: '체크된 개수', percent_checked: '체크 비율 (%)', percent_done: '완료 비율 (%)',
};
export const round2 = (n) => Math.round(n * 100) / 100;

function rollup(ctx, row, prop) {
  const rel = propsOf(dbOf(ctx, row)).find((p) => p.id === prop.relation);
  if (!rel) return undefined;
  const targets = relIds(ctx, rawVal(row, rel)).map((id) => ctx.byId.get(id));
  if (prop.fn === 'count') return targets.length;
  const tprop = prop.target === 'title' ? TITLE_PROP : propsOf(ctx.byId.get(rel.target)).find((p) => p.id === prop.target);
  if (!tprop) return undefined;
  const vals = targets.map((t) => value(ctx, t, tprop));
  const flat = vals.flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v) => !isEmpty(v));
  const nums = flat.map(Number).filter((n) => !Number.isNaN(n));
  const days = flat.map(dateStart).filter(Boolean).sort();
  const sum = nums.reduce((a, b) => a + b, 0);
  switch (prop.fn) {
    case 'count_values': return flat.length;
    case 'count_unique': return new Set(flat.map(String)).size;
    case 'count_empty': return vals.filter(isEmpty).length;
    case 'sum': return round2(sum);
    case 'avg': return nums.length ? round2(sum / nums.length) : undefined;
    case 'min': return nums.length ? Math.min(...nums) : undefined;
    case 'max': return nums.length ? Math.max(...nums) : undefined;
    case 'earliest': return days[0];
    case 'latest': return days.at(-1);
    case 'checked': return vals.filter((v) => v === true).length;
    case 'percent_checked': return vals.length ? Math.round((100 * vals.filter((v) => v === true).length) / vals.length) : 0;
    case 'percent_done': {
      const done = vals.filter((v) => tprop.options?.find((o) => o.name === v)?.group === 'done').length;
      return vals.length ? Math.round((100 * done) / vals.length) : 0;
    }
    default: return tprop.type === 'relation' ? flat.filter((id) => ctx.byId.has(id)).map((id) => ctx.byId.get(id).title || '제목 없음') : flat.map((v) => toText(ctx, v, tprop));
  }
}
export const rollupKind = (fn) => (fn === 'show' ? 'text' : fn === 'earliest' || fn === 'latest' ? 'date' : 'number');

// ── 수식 ──────────────────────────────────────────────────
// 수식은 자바스크립트 식으로 실행됨. prop("속성 이름")으로 값을 읽음.
// ponytail: 내 기기에서 내가 쓴 식만 실행한다는 전제. 남이 만든 파일을 동기화해 쓸 거면 샌드박스 파서로 교체.
export const FORMULA_HELP = [
  ['prop("속성")', '다른 속성 값'],
  ['today()', '오늘 날짜'],
  ['dateAdd(날짜, 3, "days")', '날짜 더하기 (days·weeks·months·years)'],
  ['dateBetween(a, b, "days")', '두 날짜 차이'],
  ['ifs(조건, 값, 조건2, 값2, 기본값)', '조건 분기 (또는 조건 ? a : b)'],
  ['round(x, 자릿수)', '반올림 · floor · ceil · abs · min · max'],
  ['length(x) · contains(x, "a") · join(목록, ", ")', '텍스트·목록'],
  ['weekday(날짜) · year() · month() · day()', '날짜 정보'],
];
const H = {
  today, now: () => new Date().toISOString().slice(0, 16),
  dateAdd(d, n, unit = 'days') {
    const s = dateStart(d); if (!s) return undefined;
    const x = parseDay(s); n = Number(n) || 0;
    if (unit.startsWith('month')) x.setMonth(x.getMonth() + n);
    else if (unit.startsWith('year')) x.setFullYear(x.getFullYear() + n);
    else x.setDate(x.getDate() + n * (unit.startsWith('week') ? 7 : 1));
    return ymd(x);
  },
  dateBetween(a, b, unit = 'days') {
    a = dateStart(a); b = dateStart(b); if (!a || !b) return undefined;
    const days = Math.round((parseDay(a) - parseDay(b)) / 864e5);
    return unit.startsWith('week') ? Math.trunc(days / 7) : unit.startsWith('month') ? Math.trunc(days / 30.44) : unit.startsWith('year') ? Math.trunc(days / 365.25) : days;
  },
  ifs(...a) { for (let i = 0; i + 1 < a.length; i += 2) if (a[i]) return a[i + 1]; return a.length % 2 ? a.at(-1) : undefined; },
  round: (x, n = 0) => Math.round(x * 10 ** n) / 10 ** n,
  floor: Math.floor, ceil: Math.ceil, abs: Math.abs, min: Math.min, max: Math.max,
  length: (x) => (x ?? '').length,
  contains: (a, b) => (Array.isArray(a) ? a.includes(b) : String(a ?? '').includes(b)),
  join: (a, s = ', ') => (Array.isArray(a) ? a.join(s) : a ?? ''),
  empty: isEmpty, not: (x) => !x,
  format: (x) => (Array.isArray(x) ? x.join(', ') : x == null ? '' : String(x)),
  year: (d) => parseDay(dateStart(d)).getFullYear(),
  month: (d) => parseDay(dateStart(d)).getMonth() + 1,
  day: (d) => parseDay(dateStart(d)).getDate(),
  weekday: (d) => '일월화수목금토'[parseDay(dateStart(d)).getDay()],
};
const fnCache = new Map(); // 수식 글자 → 함수. 미리보기에서 글자마다 쌓이므로 상한을 둠
const FN_CACHE_MAX = 500;

function formula(ctx, row, prop) {
  const expr = prop.expr?.trim();
  if (!expr) return undefined;
  let fn = fnCache.get(expr);
  if (!fn) {
    try { fn = new Function('prop', 'h', `with (h) { return (${expr}\n); }`); } catch { fn = () => '#문법 오류'; }
    if (fnCache.size >= FN_CACHE_MAX) fnCache.delete(fnCache.keys().next().value); // 가장 오래된 것부터
    fnCache.set(expr, fn);
  }
  const all = propsOf(dbOf(ctx, row));
  const get = (name) => {
    const p = all.find((x) => x.name === name) ?? (name === '이름' || name === 'title' ? TITLE_PROP : null);
    if (!p) return undefined;
    const v = value(ctx, row, p);
    if (p.type === 'relation') return relIds(ctx, v).map((id) => ctx.byId.get(id).title);
    if (p.type === 'date') return dateStart(v);
    if (p.type === 'checkbox') return !!v;
    return v;
  };
  try {
    const r = fn(get, H);
    return r === undefined || r === null || Number.isNaN(r) ? undefined : r;
  } catch (e) { return `#오류: ${e.message}`; }
}

// ── 필터·정렬·그룹 ────────────────────────────────────────
export const OPS = {
  text: { contains: '포함', not_contains: '포함하지 않음', is: '일치', is_not: '일치하지 않음', empty: '비어 있음', not_empty: '비어 있지 않음' },
  number: { eq: '=', ne: '≠', gt: '>', lt: '<', gte: '≥', lte: '≤', empty: '비어 있음', not_empty: '비어 있지 않음' },
  date: { is: '같음', before: '이전', after: '이후', on_or_before: '같거나 이전', on_or_after: '같거나 이후', empty: '비어 있음', not_empty: '비어 있지 않음' },
  checkbox: { checked: '체크됨', unchecked: '체크 안 됨' },
  select: { is: '일치', is_not: '일치하지 않음', empty: '비어 있음', not_empty: '비어 있지 않음' },
  status: { is: '일치', is_not: '일치하지 않음', group: '그룹이', not_group: '그룹이 아님', empty: '비어 있음', not_empty: '비어 있지 않음' },
  multi: { contains: '포함', not_contains: '포함하지 않음', empty: '비어 있음', not_empty: '비어 있지 않음' },
  relation: { contains: '포함', not_contains: '포함하지 않음', empty: '비어 있음', not_empty: '비어 있지 않음' },
  files: { empty: '비어 있음', not_empty: '비어 있지 않음' },
};
export const DATE_REL = { today: '오늘', tomorrow: '내일', yesterday: '어제', this_week: '이번 주', last_week: '지난주', next_week: '다음 주', this_month: '이번 달', past_7: '지난 7일', next_7: '앞으로 7일' };

// 값의 성격 (필터 연산자·정렬·표시 방식 결정). 수식은 결과를 보고 판단.
export function kindOf(ctx, col, rows = []) {
  switch (col.type) {
    case 'title': case 'text': case 'url': case 'email': case 'phone': case 'source': return 'text';
    case 'number': return 'number';
    case 'date': case 'created_time': case 'updated_time': return 'date';
    case 'checkbox': return 'checkbox';
    case 'select': return 'select';
    case 'status': return 'status';
    case 'multi_select': return 'multi';
    case 'relation': return 'relation';
    case 'files': return 'files';
    case 'rollup': return rollupKind(col.fn);
    case 'formula': {
      if (col.result && col.result !== 'auto') return col.result;
      for (const r of rows) {
        const v = value(ctx, r, col);
        if (isEmpty(v)) continue;
        return typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'checkbox' : typeof v === 'string' && DATE_RE.test(v) ? 'date' : 'text';
      }
      return 'text';
    }
    default: return 'text';
  }
}

function dateRange(fv) {
  const t = today(), d = new Date(), dow = d.getDay();
  switch (fv) {
    case 'today': return [t, t];
    case 'tomorrow': return [addDays(t, 1), addDays(t, 1)];
    case 'yesterday': return [addDays(t, -1), addDays(t, -1)];
    case 'this_week': return [addDays(t, -dow), addDays(t, 6 - dow)];
    case 'last_week': return [addDays(t, -dow - 7), addDays(t, -dow - 1)];
    case 'next_week': return [addDays(t, 7 - dow), addDays(t, 13 - dow)];
    case 'this_month': return [`${t.slice(0, 8)}01`, ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0))];
    case 'past_7': return [addDays(t, -7), t];
    case 'next_7': return [t, addDays(t, 7)];
    default: return [fv, fv];
  }
}

// kind: runView가 필터마다 미리 구해 넘김 (없으면 여기서 계산)
export function matchFilter(ctx, row, f, cols, host, rows, kind) {
  const col = cols.find((c) => c.id === f.prop);
  if (!col) return true;
  const v = value(ctx, row, col);
  const k = kind ?? kindOf(ctx, col, rows);
  if (f.op === 'empty') return isEmpty(v);
  if (f.op === 'not_empty') return !isEmpty(v);
  if (f.op === 'checked') return !!v;
  if (f.op === 'unchecked') return !v;
  const fv = f.value === '@this' ? host : f.value;
  if (fv === undefined || fv === '' || fv === null) return true; // 값을 안 고른 필터는 무시
  switch (k) {
    case 'number': {
      const n = Number(v), m = Number(fv);
      if (isEmpty(v)) return f.op === 'ne';
      return { eq: n === m, ne: n !== m, gt: n > m, lt: n < m, gte: n >= m, lte: n <= m }[f.op] ?? true;
    }
    case 'date': {
      const s = dateStart(v)?.slice(0, 10), e = dateEnd(v)?.slice(0, 10);
      if (!s) return false;
      const [a, b] = dateRange(fv);
      return { is: s <= b && e >= a, before: s < a, after: s > b, on_or_before: s <= b, on_or_after: s >= a }[f.op] ?? true;
    }
    case 'select':
      return f.op === 'is' ? v === fv : f.op === 'is_not' ? v !== fv : true;
    case 'status': {
      const g = rowProp(ctx, row, col).options?.find((o) => o.name === v)?.group;
      return { is: v === fv, is_not: v !== fv, group: g === fv, not_group: g !== fv }[f.op] ?? true;
    }
    case 'multi': case 'relation': {
      const arr = Array.isArray(v) ? v : isEmpty(v) ? [] : [v];
      return f.op === 'contains' ? arr.includes(fv) : f.op === 'not_contains' ? !arr.includes(fv) : true;
    }
    default: {
      const s = toText(ctx, v, rowProp(ctx, row, col)).toLowerCase(), q = String(fv).toLowerCase();
      return { contains: s.includes(q), not_contains: !s.includes(q), is: s === q, is_not: s !== q }[f.op] ?? true;
    }
  }
}

function compare(ctx, a, b, col, kind) {
  const va = value(ctx, a, col), vb = value(ctx, b, col);
  if (isEmpty(va) || isEmpty(vb)) return isEmpty(va) - isEmpty(vb); // 빈 값은 항상 뒤로
  if (kind === 'select' || kind === 'status') {
    const idx = (r, v) => rowProp(ctx, r, col).options?.findIndex((o) => o.name === v) ?? 0;
    return idx(a, va) - idx(b, vb);
  }
  if (kind === 'number') return Number(va) - Number(vb);
  if (kind === 'checkbox') return (va ? 1 : 0) - (vb ? 1 : 0);
  if (kind === 'date') return String(dateStart(va)).localeCompare(String(dateStart(vb)));
  return toText(ctx, va, col).localeCompare(toText(ctx, vb, col), 'ko', { numeric: true });
}

export function runView(ctx, db, view, host, search = '') {
  const cols = columnsOf(ctx, db);
  const all = rowsOf(ctx, db);
  let rows = all;
  const fs = view.filters ?? [];
  if (fs.length) {
    // 값의 성격은 필터마다 한 번만 (수식은 행을 훑어 판단하므로 행마다 구하면 느림)
    const kinds = fs.map((f) => { const col = cols.find((c) => c.id === f.prop); return col && kindOf(ctx, col, all); });
    const ok = (r, f, i) => matchFilter(ctx, r, f, cols, host, all, kinds[i]);
    rows = rows.filter((r) => (view.filterMode === 'or' ? fs.some((f, i) => ok(r, f, i)) : fs.every((f, i) => ok(r, f, i))));
  }
  if (search.trim()) {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    rows = rows.filter((r) => { const h = searchLower(ctx, r); return words.every((w) => h.includes(w)); });
  }
  const sorts = (view.sorts ?? []).map((s) => ({ ...s, col: cols.find((c) => c.id === s.prop) })).filter((s) => s.col).map((s) => ({ ...s, kind: kindOf(ctx, s.col, all) }));
  rows = [...rows].sort((a, b) => {
    for (const s of sorts) {
      const c = compare(ctx, a, b, s.col, s.kind);
      if (c) return s.dir === 'desc' ? -c : c;
    }
    return (a.order ?? 0) - (b.order ?? 0) || (a.created ?? '').localeCompare(b.created ?? '');
  });
  // 보기별 "무작위 순서": 시드 + 간격(하루마다 등)이 같은 동안 같은 순서. 정렬 결과를 섞으므로 입력 순서와 무관
  if (view.shuffle) rows = shuffle(rows, rng(`${view.seed ?? view.id ?? ''}:${periodKey(view.shuffle)}`));
  if (view.topN > 0) rows = rows.slice(0, view.topN); // 보기별 "상위 N개만" (정렬 뒤에 자름)
  return { rows, cols };
}

export function groupsOf(ctx, rows, col) {
  const groups = new Map();
  const add = (key, label, color) => { if (!groups.has(key)) groups.set(key, { key, label, color, rows: [] }); return groups.get(key); };
  const t = col.type;
  if (t === 'select' || t === 'status' || t === 'multi_select') for (const o of col.options ?? []) add(o.name, o.name, o.color);
  if (t === 'checkbox') { add(true, '체크됨'); add(false, '체크 안 됨'); }
  for (const r of rows) {
    const v = value(ctx, r, col);
    if (t === 'checkbox') { groups.get(!!v).rows.push(r); continue; }
    const keys = Array.isArray(v) ? v : isEmpty(v) ? [] : [t === 'date' ? dateStart(v)?.slice(0, 10) : v];
    if (!keys.length) { add('', `${col.name} 없음`).rows.push(r); continue; }
    for (const k of keys) {
      const label = t === 'relation' ? (ctx.byId.get(k)?.title || '제목 없음') : toText(ctx, k, t === 'date' ? col : { type: 'text' });
      add(k, label).rows.push(r);
    }
  }
  const list = [...groups.values()];
  const none = list.filter((g) => g.key === '');
  const rest = list.filter((g) => g.key !== '');
  if (!['select', 'status', 'multi_select', 'checkbox'].includes(t)) rest.sort((a, b) => String(a.label).localeCompare(String(b.label), 'ko', { numeric: true }));
  return [...none, ...rest];
}

// 검색용 글자 캐시: 객체 → { db, rel, text, low }. 객체·속한 DB·관계형 상대 제목이 그대로면 재사용.
const searchCache = new WeakMap();
function searchEntry(ctx, o) {
  const db = dbOf(ctx, o);
  const ps = db ? propsOf(db).filter((p) => !COMPUTED.has(p.type) && p.type !== 'title') : [];
  const rel = ps.filter((p) => p.type === 'relation').map((p) => toText(ctx, rawVal(o, p), p)).join('\n'); // 상대 페이지 제목이 바뀌면 다시
  let e = searchCache.get(o);
  if (!e || e.db !== db || e.rel !== rel) {
    e = { db, rel, text: `${o.title ?? ''}\n${ps.map((p) => toText(ctx, rawVal(o, p), p)).join(' ')}\n${o.content ?? ''}` };
    searchCache.set(o, e);
  }
  return e;
}
export function searchText(ctx, o) { return searchEntry(ctx, o).text; }
// searchText(...).toLowerCase()와 같음 (캐시)
// 같은 ctx 안에서는 객체마다 한 번만 확인 (팔레트에서 글자마다 수천 개를 다시 확인하지 않게)
const lowByCtx = new WeakMap();
export function searchLower(ctx, o) {
  let m = lowByCtx.get(ctx);
  if (!m) lowByCtx.set(ctx, (m = new WeakMap()));
  let low = m.get(o);
  if (low === undefined) { const e = searchEntry(ctx, o); m.set(o, (low = (e.low ??= e.text.toLowerCase()))); }
  return low;
}

// 백링크: 객체마다 본문이 가리키는 페이지 id 캐시(바뀐 객체만 다시 훑음) + ctx마다 역색인(가리킨 id → 객체들, ctx.objs 순서)
const REF_RE = /#\/p\/([^)\s"'<>\]]+)|"pageId":"([^"]+)"/g;
const refCache = new WeakMap();
const refsOf = (o) => {
  let r = refCache.get(o);
  if (!r) refCache.set(o, (r = new Set([...(o.content ?? '').matchAll(REF_RE)].map((m) => m[1] ?? m[2]))));
  return r;
};
const refIndex = new WeakMap();
// 이 페이지를 본문 링크(#/p/id)·페이지 블록("pageId")으로 가리키는 객체들 (자기 자신·부모 제외)
export function pageBacklinks(ctx, page) {
  let idx = refIndex.get(ctx);
  if (!idx) {
    idx = new Map();
    for (const o of ctx.objs) for (const t of refsOf(o)) { if (!idx.has(t)) idx.set(t, []); idx.get(t).push(o); }
    refIndex.set(ctx, idx);
  }
  return (idx.get(page.id) ?? []).filter((o) => o.id !== page.id && o.id !== page.parent);
}

// ── 값 쓰기 (관계형은 반대쪽도 자동으로 맞춤) ─────────────────
export function withVal(row, prop, v) {
  if (prop.type === 'title') return { ...row, title: v ?? '' };
  const props = { ...(row.props ?? {}) };
  if (isEmpty(v) || v === false) delete props[prop.name];
  else props[prop.name] = v;
  return { ...row, props };
}

// 반환: 저장해야 할 객체 목록
export function setValue(ctx, row, col, v) {
  const prop = rowProp(ctx, row, col);
  if (COMPUTED.has(prop.type) || !owns(ctx, row, col)) return [];
  if (prop.type !== 'relation') return [withVal(row, prop, v)];
  const next = [...new Set(v ?? [])];
  const old = relIds(ctx, rawVal(row, prop), true);
  const out = new Map([[row.id, withVal(row, prop, next)]]);
  const tdb = ctx.byId.get(prop.target);
  const pair = propsOf(tdb).find((p) => p.id === prop.pair);
  if (pair) {
    for (const id of new Set([...old, ...next])) {
      const had = old.includes(id), has = next.includes(id);
      if (had === has) continue;
      const t = out.get(id) ?? ctx.byId.get(id);
      if (!t) continue;
      const cur = relIds(ctx, rawVal(t, pair), true);
      out.set(id, withVal(t, pair, has ? [...new Set([...cur, row.id])] : cur.filter((x) => x !== row.id)));
    }
  }
  return [...out.values()];
}

// 보드에서 카드를 다른 그룹으로 옮길 때
export function moveGroupValue(ctx, row, col, from, to) {
  const v = value(ctx, row, col);
  if (col.type === 'multi_select' || col.type === 'relation') {
    const arr = (Array.isArray(v) ? v : []).filter((x) => x !== from);
    return setValue(ctx, row, col, to === '' ? arr : [...arr, to]);
  }
  if (col.type === 'checkbox') return setValue(ctx, row, col, to === true);
  if (col.type === 'date') return setValue(ctx, row, col, to ? { ...(typeof v === 'object' ? v : {}), start: to } : undefined);
  return setValue(ctx, row, col, to === '' ? undefined : to);
}

// ── 스키마 편집 ───────────────────────────────────────────
const uniqueName = (props, base) => {
  let n = base, i = 1;
  while (props.some((p) => p.name === n)) n = `${base} ${++i}`;
  return n;
};
const setProps = (db, properties) => ({ ...db, schema: { ...db.schema, properties } });

export function defaultConfig(type) {
  if (type === 'select' || type === 'multi_select') return { options: [] };
  if (type === 'status') return newStatus();
  if (type === 'rollup') return { fn: 'count' };
  if (type === 'number') return { format: 'number' };
  if (type === 'formula') return { expr: '', result: 'auto' };
  return {};
}

export function addProperty(ctx, db, type = 'text', name) {
  const p = { id: sid(), name: uniqueName(propsOf(db), name ?? TYPES[type].label), type, ...defaultConfig(type) };
  return { prop: p, objs: [setProps(db, [...propsOf(db), p])] };
}

// 관계형 대상 지정 → 대상 DB에 짝 속성을 만들어 항상 양방향 유지
export function linkRelation(ctx, db, propId, targetId) {
  let a = db;
  const target = targetId === db.id ? null : ctx.byId.get(targetId);
  let b = target ?? a;
  const pairId = sid();
  const pairName = uniqueName(propsOf(b), targetId === db.id ? `${propsOf(a).find((p) => p.id === propId).name} (역방향)` : (db.title || '제목 없음'));
  a = setProps(a, propsOf(a).map((p) => (p.id === propId ? { ...p, type: 'relation', target: targetId, pair: pairId } : p)));
  if (!target) b = a;
  b = setProps(b, [...propsOf(b), { id: pairId, name: pairName, type: 'relation', target: db.id, pair: propId }]);
  return target ? [a, b] : [b];
}

// 기본 이름(유형 이름 그대로, 또는 "텍스트 2"처럼 번호만 붙은 것)인지 — 직접 지은 이름은 유형을 바꿔도 그대로 둠
export const isDefaultName = (p) => p.type !== 'title' && new RegExp(`^${escapeRe(String(TYPES[p.type]?.label))}( \\d+)?$`).test(p.name);

export function updateProperty(ctx, db, propId, patch) {
  const prop = propsOf(db).find((p) => p.id === propId);
  // 노션처럼: 유형을 바꾸면 기본 이름도 새 유형 이름으로 (예: 텍스트 → 날짜)
  if (patch.type && patch.type !== prop.type && !patch.name && isDefaultName(prop)) patch = { ...patch, name: TYPES[patch.type].label };
  const out = new Map();
  let next = { ...prop, ...patch };
  const rows = ctx.kids(db.id).filter((o) => o.kind !== 'database').map((r) => [r.id, r]); // 행 + 템플릿 기본값
  const rowMap = new Map(rows);
  const editRows = (fn) => { for (const [id, r] of rowMap) { const n = fn(r); if (n !== r) { rowMap.set(id, n); out.set(id, n); } } };

  if (patch.name && patch.name !== prop.name && prop.type !== 'title') {
    next.name = uniqueName(propsOf(db).filter((p) => p.id !== propId), patch.name.trim() || prop.name);
    editRows((r) => {
      if (!(prop.name in (r.props ?? {}))) return r;
      const { [prop.name]: v, ...rest } = r.props;
      return { ...r, props: { ...rest, [next.name]: v } };
    });
  }
  if (patch.type && patch.type !== prop.type) {
    next = { ...next, ...defaultConfig(patch.type), ...(['select', 'multi_select', 'status'].includes(patch.type) && prop.options ? { options: prop.options.map((o) => ({ ...o, group: o.group ?? 'todo' })) } : {}) };
    delete next.target; delete next.pair;
    const conv = (v) => {
      if (isEmpty(v)) return undefined;
      const txt = Array.isArray(v) ? v : [typeof v === 'object' ? dateStart(v) : v];
      switch (patch.type) {
        case 'text': case 'url': case 'email': case 'phone': return toText(ctx, v, prop);
        case 'number': { const n = Number(txt[0]); return Number.isNaN(n) ? undefined : n; }
        case 'checkbox': return !!v;
        case 'date': return dateStart(v) ?? (DATE_RE.test(String(txt[0])) ? String(txt[0]) : undefined);
        case 'select': case 'status': return String(txt[0]);
        case 'multi_select': return txt.map(String);
        default: return undefined;
      }
    };
    const seen = new Set();
    editRows((r) => {
      const v = conv(rawVal(r, { ...prop, name: next.name })); // 같은 번에 이름도 바뀌었으면 새 이름 칸에서 읽음
      if (['select', 'status', 'multi_select'].includes(patch.type)) (Array.isArray(v) ? v : v ? [v] : []).forEach((x) => seen.add(x));
      return withVal(r, { ...prop, name: next.name }, v);
    });
    if (seen.size) {
      const have = new Set((next.options ?? []).map((o) => o.name));
      next.options = [...(next.options ?? []), ...[...seen].filter((x) => !have.has(x)).map((x, i) => ({ name: x, color: COLORS[(i % 9) + 1], group: 'todo' }))];
    }
  }
  let dbNext = setProps(db, propsOf(db).map((p) => (p.id === propId ? next : p)));
  if (patch.name && next.name !== prop.name) {
    // 같은 DB 수식 안의 prop("옛 이름")도 바꿈
    const re = new RegExp(`prop\\((["'])${escapeRe(prop.name)}\\1\\)`, 'g');
    dbNext = setProps(dbNext, propsOf(dbNext).map((p) => (p.type === 'formula' && p.expr ? { ...p, expr: p.expr.replace(re, `prop("${next.name}")`) } : p)));
  }
  // 관계형 → 다른 타입으로 바뀌면 반대쪽 짝 속성 제거
  const extra = [];
  if (prop.type === 'relation' && patch.type && patch.type !== 'relation' && prop.pair) {
    const t = prop.target === db.id ? null : ctx.byId.get(prop.target);
    if (t) extra.push(setProps(t, propsOf(t).filter((p) => p.id !== prop.pair)));
    else dbNext = setProps(dbNext, propsOf(dbNext).filter((p) => p.id !== prop.pair));
  }
  return [dbNext, ...extra, ...out.values()];
}

// 옵션 이름 변경/삭제 시 행 값도 같이 바꿈
export function renameOption(ctx, db, propId, from, to) {
  const prop = propsOf(db).find((p) => p.id === propId);
  const out = [setProps(db, propsOf(db).map((p) => (p.id === propId ? { ...p, options: p.options.map((o) => (o.name === from ? { ...o, name: to } : o)).filter((o) => to !== null || o.name !== from) } : p)))];
  for (const r of ctx.kids(db.id)) {
    const v = rawVal(r, prop);
    if (v === from) out.push(withVal(r, prop, to ?? undefined));
    else if (Array.isArray(v) && v.includes(from)) out.push(withVal(r, prop, to === null ? v.filter((x) => x !== from) : v.map((x) => (x === from ? to : x))));
  }
  return out;
}

export function deleteProperty(ctx, db, propId) {
  const prop = propsOf(db).find((p) => p.id === propId);
  const strip = (d, id) => ({
    ...d,
    schema: {
      ...d.schema,
      properties: propsOf(d).filter((p) => p.id !== id), // 보기는 건드리지 않음: 없는 속성을 가리키는 필터·정렬은 무시됨
    },
  });
  let a = strip(db, propId);
  const out = [];
  const cleanRows = (d, p) => { for (const r of ctx.kids(d.id)) if (r.props && p.name in r.props) out.push(withVal(r, p, undefined)); };
  cleanRows(db, prop);
  if (prop.type === 'relation' && prop.pair) {
    const t = prop.target === db.id ? null : ctx.byId.get(prop.target);
    const tp = propsOf(t ?? a).find((p) => p.id === prop.pair);
    if (tp) {
      if (t) { out.unshift(strip(t, prop.pair)); cleanRows(t, tp); } else { a = strip(a, prop.pair); cleanRows(db, tp); }
    }
  }
  return [a, ...out];
}

// ── 복제·템플릿 ───────────────────────────────────────────
// 객체와 모든 하위 객체(하위 페이지, 인라인 DB와 그 행)를 새 id로 복사
// 복제: 옛 id → 새 id는 id가 들어가는 자리만 — parent, 본문의 링크(#/p/id)·블록 주석의 "pageId"·"dbId"·"templateId",
// schema의 기본 템플릿·통합 DB 원본·관계형 대상, 행·템플릿의 관계형 값, 보기 필터 값, fromTemplate.
// (전에는 JSON 전체에서 id 글자를 찾아 바꿔서, 짧은 id면 본문 글자나 다른 값까지 바뀜)
const LINK_ID = /#\/p\/([\w-]+)/g;
const MARK_ID = /("(?:pageId|dbId|templateId)"\s*:\s*")([\w-]+)"/g;
export function cloneTree(ctx, rootId, overrides = {}, skip = new Set()) {
  const map = new Map();
  const walk = (id) => { map.set(id, uid()); for (const k of [...ctx.kids(id), ...ctx.viewsOf(id)]) if (!skip.has(k.id)) walk(k.id); };
  walk(rootId);
  const re = (id) => map.get(id) ?? id;
  const reVal = (v) => (Array.isArray(v) ? v.map(re) : typeof v === 'string' ? re(v) : v);
  const out = [];
  for (const [oldId, newId] of map) {
    const o = ctx.byId.get(oldId);
    const { created, updated, favorite, home, folder, repeat, ...rest } = o;
    const c = { ...structuredClone(rest), id: newId, parent: map.get(o.parent) ?? o.parent };
    if (c.content) c.content = c.content.replace(LINK_ID, (m, id) => `#/p/${re(id)}`).replace(MARK_ID, (m, pre, id) => `${pre}${re(id)}"`);
    if (c.fromTemplate) c.fromTemplate = re(c.fromTemplate);
    if (c.schema) {
      if (c.schema.defaultTemplate) c.schema.defaultTemplate = re(c.schema.defaultTemplate);
      if (Array.isArray(c.schema.sources)) c.schema.sources = c.schema.sources.map(re);
      for (const p of c.schema.properties ?? []) if (p.type === 'relation' && p.target) p.target = re(p.target);
    }
    if (c.props) for (const p of propsOf(dbOf(ctx, o))) if (p.type === 'relation' && c.props[p.name] != null) c.props[p.name] = reVal(c.props[p.name]);
    for (const f of c.filters ?? []) if (f.value != null) f.value = reVal(f.value);
    out.push(c);
  }
  out[0] = { ...out[0], ...overrides };
  return out;
}

// 본문 마크다운 → 읽는 글자만 (블록 주석·&nbsp;·사진, 링크·[[링크]]는 보이는 글자로, 제목·목록·강조 기호 뺌). 링크 미리보기용
export const plainText = (md = '') => md
  .replace(/<!--[\s\S]*?-->/g, '\n').replace(/&nbsp;/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
  .replace(/\[\[([^\]|\n]*)(?:\|([^\]\n]*))?\]\]/g, (_m, a, b) => b ?? a).replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
  .replace(/^\s*(?:#{1,6}|>|[-*+](?: \[[ xX]\])?|\d+\.)\s+/gm, '').replace(/```\w*|[*_~`]/g, '')
  .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();

const BLOCK_RE = /<!-- block (\{.*\}) -->/g;
export const blockMarkers = (content) => [...(content ?? '').matchAll(BLOCK_RE)].map((m) => { try { return JSON.parse(m[1]); } catch { return null; } }).filter(Boolean);

const fillDate = (v, d) => (v === '@today' ? d : v && typeof v === 'object' && v.start === '@today' ? { ...v, start: d } : v);

// 템플릿 → 새 페이지. 템플릿 속 인라인 DB는 새로 복사, "공유"로 설정한 DB는 그대로 가리킴.
export function instantiate(ctx, tpl, parent, date = today()) {
  const shared = new Set(blockMarkers(tpl.content).filter((b) => b.type === 'database' && b.mode === 'shared').map((b) => b.dbId));
  const props = Object.fromEntries(Object.entries(tpl.props ?? {}).map(([k, v]) => [k, fillDate(v, date)]));
  const title = (tpl.title ?? '').replace(/\{\{\s*(date|날짜)\s*\}\}/g, date);
  return cloneTree(ctx, tpl.id, { kind: 'page', parent, title, props, fromTemplate: tpl.id, fullWidth: tpl.fullWidth === null ? null : true }, shared);
}

// 템플릿으로 새 항목 + 템플릿에 든 관계형 값의 반대쪽(예: 노트의 「일기」)까지 같이 연결
export function instantiateLinked(ctx, tpl, parent, date) {
  const made = new Map(instantiate(ctx, tpl, parent, date).map((o) => [o.id, o]));
  const rowId = [...made.keys()][0];
  const db = ctx.byId.get(parent);
  for (const prop of db?.kind === 'database' ? propsOf(db).filter((p) => p.type === 'relation') : []) {
    const v = relIds(ctx, made.get(rowId).props?.[prop.name]);
    if (!v.length) continue;
    made.set(rowId, withVal(made.get(rowId), prop, []));
    const c2 = buildCtx([...ctx.objs.filter((o) => !made.has(o.id)), ...made.values()]);
    for (const o of setValue(c2, made.get(rowId), prop, v)) made.set(o.id, o);
  }
  return [...made.values()];
}

// 오늘의 노트(앱 Alt+D·MCP daily_note): 이름에 일기·데일리 등이 들어간 날짜 속성 DB에서 그 날짜 항목 → 없으면 기본 템플릿(없으면 빈 항목)으로 새로.
// 그런 DB가 없으면 제목이 그 날짜(YYYY-MM-DD)인 최상위 페이지·위키 노트 → 없으면 최상위 페이지로 새로.
// 기본 템플릿만 보고 고르면 「할 일」처럼 마감 날짜·템플릿이 있는 DB가 잡힐 수 있어서 이름으로만 고름. 반환: { id, create: 저장할 객체들 }
const DAILY_RE = /일기|데일리|다이어리|하루|daily|journal|diary/i;
const dateProp = (db) => { const ds = propsOf(db).filter((p) => p.type === 'date'); return ds.find((p) => /날짜|date|일자/i.test(p.name)) ?? ds[0]; };
export function dailyNote(ctx, date = today()) {
  const db = ctx.objs.find((o) => o.kind === 'database' && !o.system && !o.schema?.sources && DAILY_RE.test(o.title ?? '') && dateProp(o));
  if (db) {
    const p = dateProp(db);
    const row = rowsOf(ctx, db).find((r) => dateStart(r.props?.[p.name]) === date);
    if (row) return { id: row.id, create: [] };
    const tpl = ctx.byId.get(db.schema?.defaultTemplate);
    const made = tpl?.kind === 'template' ? instantiateLinked(ctx, tpl, db.id, date) : [{ id: uid(), kind: 'page', parent: db.id, title: '', content: '', fullWidth: true, props: {} }];
    const r0 = made[0];
    made[0] = { ...r0, title: r0.title?.trim() ? r0.title : date, props: { ...r0.props, ...(dateStart(r0.props?.[p.name]) ? {} : { [p.name]: date }) } };
    return { id: made[0].id, create: made };
  }
  const page = ctx.objs.find((o) => o.kind === 'page' && (o.title ?? '').trim() === date && (!o.parent || ctx.byId.get(o.parent)?.system === 'wiki'));
  if (page) return { id: page.id, create: [] };
  const o = { id: uid(), kind: 'page', parent: null, title: date, content: '', fullWidth: true };
  return { id: o.id, create: [o] };
}

// 반복 템플릿: 마지막 생성일 이후 ~ 오늘까지 빠진 날짜 (최대 31개)
export const REPEAT_UNITS = { day: '일', week: '주', month: '개월' };
export function dueDates(rep, now = today()) {
  if (!rep?.every || !rep.start) return [];
  const step = (d) => {
    const n = Number(rep.interval) || 1;
    if (rep.every === 'month') { const x = parseDay(d); x.setMonth(x.getMonth() + n); return ymd(x); }
    return addDays(d, n * (rep.every === 'week' ? 7 : 1));
  };
  const out = [];
  for (let d = rep.last ? step(rep.last) : rep.start; d <= now && out.length < 400; d = step(d)) out.push(d);
  return out.slice(-31);
}

// 필터 조건에 맞춰 새 행의 기본값 채우기 (예: 상태=완료 뷰에서 만들면 완료로)
export function presetsFromFilters(view, cols, host) {
  if (view.filterMode === 'or') return [];
  return (view.filters ?? []).flatMap((f) => {
    const col = cols.find((c) => c.id === f.prop);
    if (!col || COMPUTED.has(col.type)) return [];
    const v = f.value === '@this' ? host : f.value;
    if (f.op === 'checked') return [[col, true]];
    if (isEmpty(v)) return [];
    if (f.op === 'is' && ['select', 'status', 'text', 'url', 'email', 'phone'].includes(col.type)) return [[col, v]];
    if (f.op === 'is' && col.type === 'date' && DATE_RE.test(v)) return [[col, v]];
    if (['is', 'on_or_after', 'on_or_before'].includes(f.op) && col.type === 'date' && DATE_REL[v]) { const [s, e] = dateRange(v), t = today(); return [[col, t >= s && t <= e ? t : s]]; }
    if (f.op === 'eq' && col.type === 'number') return [[col, Number(v)]];
    if (f.op === 'contains' && (col.type === 'multi_select' || col.type === 'relation')) return [[col, [v]]];
    return [];
  });
}

// 페이지와 모든 하위 객체 id (휴지통 속 하위 항목 포함)
export function descendants(ctx, id) {
  const out = [id];
  for (const k of [...ctx.allKids(id), ...ctx.viewsOf(id)]) out.push(...descendants(ctx, k.id));
  return out;
}
