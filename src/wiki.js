// LLM 위키 (제텔카스텐 방식) — 화면과 무관한 순수 로직. 앱과 MCP 서버가 같이 씀.
//
// 위키 = 데이터베이스 하나(system: 'wiki'), 노트 = 그 DB의 항목. 기존 DB 엔진을 그대로 씀:
//   종류(선택: 임시/출처/영구/허브) · ID(텍스트, 영구 메모에 자동) · 태그(다중 선택=분류) · 출처(URL)
// 링크는 본문에 [[노트 이름]] 그대로 저장(옵시디언과 같은 형식). [[이름|보이는 글]], [[이름#제목]]도 인식.
// 백링크·그래프는 저장하지 않고 매번 전체 노트를 훑어서 계산 → 지우거나 이름을 바꿔도 어긋나지 않음.
import * as M from './model.js';

export const FLEETING = '임시 메모', LITERATURE = '출처 메모', PERMANENT = '영구 메모', MOC = '허브 노트 (MOC)', ENTITY = '대상 노트';
export const KINDS = [
  { name: FLEETING, color: 'yellow', hint: '떠오른 생각을 일단 적어 둔 것. 나중에 정리해서 승격' },
  { name: LITERATURE, color: 'blue', hint: '책·논문·영상에서 읽은 내용을 내 말로 요약' },
  { name: PERMANENT, color: 'green', hint: '한 노트에 한 생각. 고유 ID가 붙음' },
  { name: MOC, color: 'purple', hint: '한 주제의 노트들을 모아 놓는 목차 노트' },
  { name: ENTITY, color: 'orange', hint: '사람·모임·프로젝트·취향처럼 한 대상에 대해 아는 것을 모아 두는 노트. 새로 알게 되면 덧붙이지 말고 고쳐 씀' },
];

// 속성은 id로 찾음 (사용자가 속성 이름을 바꿔도 동작)
const P = { kind: 'kind', zid: 'zid', tags: 'tags', src: 'src' };
export const wikiSchema = () => ({
  properties: [
    { ...M.TITLE_PROP },
    { id: P.kind, name: '종류', type: 'select', options: KINDS.map(({ name, color }) => ({ name, color })) },
    { id: P.zid, name: 'ID', type: 'text' },
    { id: P.tags, name: '태그', type: 'multi_select', options: [] },
    { id: P.src, name: '출처', type: 'url' },
  ],
});

const dbCache = new WeakMap(); // ctx마다 한 번만 찾음 (kindOf가 노트마다 불림)
export const wikiDb = (ctx) => { if (!dbCache.has(ctx)) dbCache.set(ctx, ctx.objs.find((o) => o.system === 'wiki')); return dbCache.get(ctx); };
export const isNote = (ctx, o) => o?.kind === 'page' && ctx.byId.get(o.parent)?.system === 'wiki';
const prop = (db, id) => M.propsOf(db).find((p) => p.id === id);
export const propName = (ctx, id) => prop(wikiDb(ctx), P[id])?.name;
export const kindOf = (ctx, o) => { const p = prop(wikiDb(ctx), P.kind); return p ? o.props?.[p.name] : undefined; };
export const zidOf = (ctx, o) => { const p = prop(wikiDb(ctx), P.zid); return p ? o.props?.[p.name] : undefined; };

// 처음 실행 때 위키 공간 만들기: [DB, 보기(모든 노트), 보기(종류별 보드)]
// 이미 있으면 나중에 생긴 종류(예: 대상 노트)만 선택지에 보탬: [DB] 또는 []
export function ensureWiki(ctx) {
  const old = wikiDb(ctx);
  if (old) {
    const kp = prop(old, P.kind);
    const miss = kp ? KINDS.filter((k) => !(kp.options ?? []).some((o) => o.name === k.name)) : [];
    if (!miss.length) return [];
    const options = [...(kp.options ?? []), ...miss.map(({ name, color }) => ({ name, color }))];
    return [{ ...old, schema: { ...old.schema, properties: M.propsOf(old).map((p) => (p === kp ? { ...p, options } : p)) } }];
  }
  const [db, v] = M.newDatabase({ parent: null, title: 'LLM 위키', icon: '🧠', system: 'wiki', schema: wikiSchema() },
    { name: '모든 노트', sorts: [{ prop: 'title', dir: 'asc' }] });
  return [db, v, M.newView(db.id, 'board', { name: '종류별', groupBy: P.kind, order: 1 })];
}

// ── 고유 ID: 생성 시각 기반 YYYYMMDDHHmm (같은 분에 여럿이면 1분씩 뒤로) ──
const pad = (n) => String(n).padStart(2, '0');
export function zettelId(date = new Date(), taken = new Set()) {
  const d = new Date(date);
  for (;;) {
    const id = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}`;
    if (!taken.has(id)) return id;
    d.setMinutes(d.getMinutes() + 1);
  }
}

// 영구 메모인데 ID가 없는 노트 → ID를 채운 사본 목록 (저장할 것)
export function missingIds(ctx, now = new Date()) {
  const db = wikiDb(ctx), kp = db && prop(db, P.kind), zp = db && prop(db, P.zid);
  if (!kp || !zp) return [];
  const notes = ctx.kids(db.id).filter((o) => o.kind === 'page');
  const taken = new Set(notes.map((o) => o.props?.[zp.name]).filter(Boolean));
  return notes.filter((o) => o.props?.[kp.name] === PERMANENT && !o.props?.[zp.name]).map((o) => {
    const id = zettelId(now, taken);
    taken.add(id);
    return { ...o, props: { ...o.props, [zp.name]: id } };
  });
}

// 새 노트 객체 (종류는 선택 사항). 영구 메모면 ID도 바로.
export function newNote(ctx, { title = '', kind, content = '', tags, source } = {}) {
  const db = wikiDb(ctx);
  const props = {};
  const set = (id, v) => { const p = prop(db, id); if (p && !M.isEmpty(v)) props[p.name] = v; };
  set(P.kind, kind); set(P.tags, tags); set(P.src, source);
  if (kind === PERMANENT) set(P.zid, zettelId(new Date(), new Set(ctx.kids(db.id).map((n) => zidOf(ctx, n)).filter(Boolean))));
  return { id: M.uid(), kind: 'page', parent: db.id, title, props, fullWidth: true, content: content ? `${content.trim()}\n` : '' };
}

// 빠른 캡처: 첫 줄(최대 40자)이 제목, 나머지가 본문
export function capture(ctx, text) {
  const t = text.trim();
  const [first, ...rest] = t.split('\n');
  const long = first.length > 40;
  return newNote(ctx, { title: long ? `${first.slice(0, 40).trim()}…` : first.trim(), kind: FLEETING, content: long ? t : rest.join('\n') });
}

// ── 링크 ─────────────────────────────────────────────────
const LINK_RE = /\[\[([^[\]\n]+?)\]\]/g;
export const norm = (s) => String(s ?? '').normalize('NFC').trim().toLowerCase();
export const linkTarget = (inner) => inner.split('|')[0].split('#')[0].trim();
export const linksIn = (content) => [...(content ?? '').matchAll(LINK_RE)].map((m) => linkTarget(m[1])).filter(Boolean);
// 노트마다 제목 키·링크 목록 캐시 (노트는 바뀌면 새 객체 → 바뀐 노트만 다시 훑고 norm도 다시 안 함)
const parsed = new WeakMap();
const parse = (n) => {
  let p = parsed.get(n);
  if (!p) parsed.set(n, (p = { key: norm(n.title), links: linksIn(n.content).map((t) => [t, norm(t)]) }));
  return p;
};

const sameParse = (a, b) => a === b || (a.key === b.key && a.links.length === b.links.length && a.links.every(([t], i) => t === b.links[i][0]));

// 전체 링크 관계. ctx가 바뀔 때만 다시 계산. 노트 목록·제목·링크가 직전과 같으면(본문 글자만 고친 저장)
// 링크 구조(byTitle·out·inc·missing)는 그대로 재사용 — 만든 뒤엔 아무도 고치지 않으므로 공유해도 안전.
const cache = new WeakMap();
let last = null; // { ids, ps, byTitle, out, inc, missing }
export function graph(ctx) {
  if (cache.has(ctx)) return cache.get(ctx);
  const db = wikiDb(ctx);
  const notes = db ? ctx.kids(db.id).filter((o) => o.kind === 'page') : [];
  const ps = notes.map(parse);
  let s = last;
  if (!s || s.ids.length !== notes.length || notes.some((n, i) => n.id !== s.ids[i] || !sameParse(ps[i], s.ps[i]))) {
    const byTitle = new Map(); // 제목 키 → 노트 id
    for (const n of notes) { const k = parse(n).key; if (k && !byTitle.has(k)) byTitle.set(k, n.id); }
    const out = new Map(notes.map((n) => [n.id, new Set()]));
    const inc = new Map(notes.map((n) => [n.id, new Set()]));
    const missing = new Map(); // 아직 없는 노트로 가는 링크: 이름 → { title, from }
    for (const n of notes) {
      for (const [t, k] of parse(n).links) {
        const hit = byTitle.get(k);
        if (hit) { if (hit !== n.id) { out.get(n.id).add(hit); inc.get(hit).add(n.id); } continue; }
        if (!missing.has(k)) missing.set(k, { title: t, from: new Set() });
        missing.get(k).from.add(n.id);
      }
    }
    s = { ids: notes.map((n) => n.id), byTitle, out, inc, missing };
  }
  last = { ...s, ps };
  const { byTitle, out, inc, missing } = s;
  const g = { db, notes, out, inc, missing, resolve: (t) => ctx.byId.get(byTitle.get(norm(t))) };
  cache.set(ctx, g);
  return g;
}

// [[이름]]으로 겹치지 않는 노트 이름: 이미 있으면 「이름 (2)」「이름 (3)」…
export function freeTitle(ctx, title) {
  const g = graph(ctx);
  for (let i = 2, t = title; ; t = `${title} (${i++})`) if (!g.resolve(t)) return t;
}

// 문단 단위 문맥 (백링크 패널에 보여 줄 줄)
const plainLine = (s) => s.replace(/<!--.*?-->/g, ' ').replace(/^\s*(- \[.\]|[#>*-]+|\d+\.)\s*/, '').replace(/\s+/g, ' ').trim();
function contexts(content, hit) {
  return (content ?? '').split('\n').filter((l) => hit(l)).map(plainLine).filter(Boolean).slice(0, 3)
    .map((l) => (l.length > 160 ? `${l.slice(0, 157)}…` : l));
}

// 이 노트를 [[ ]]로 가리키는 노트들 + 그 문맥
export function backlinks(ctx, note) {
  const key = norm(note.title);
  return [...(graph(ctx).inc.get(note.id) ?? [])].map((id) => ctx.byId.get(id)).map((src) => ({
    note: src,
    lines: contexts(src.content, (l) => [...l.matchAll(LINK_RE)].some((m) => norm(linkTarget(m[1])) === key)),
  }));
}

// 링크·코드·주석·URL 자리를 같은 길이의 공백으로 가림 (그 안의 글자는 "언급"으로 치지 않음)
const MASK_RE = /\[\[[^\]\n]*\]\]|<!--[\s\S]*?-->|```[\s\S]*?```|`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+/g;
const mask = (s) => s.replace(MASK_RE, (m) => m.replace(/[^\n]/g, ' '));
const W = /[A-Za-z0-9_]/;
const nfc = (s) => String(s ?? '').normalize('NFC');
// 노트마다 NFC로 맞추고 가린 본문 캐시 (링크 안 된 언급 찾기용)
const maskCache = new WeakMap();
const masked = (n) => { let l = maskCache.get(n); if (l === undefined) maskCache.set(n, (l = mask(nfc(n.content)))); return l; };

// 본문 안에서 제목이 링크 없이 나온 위치들 [시작, 끝] — 위치는 NFC로 맞춘 본문 기준(linkMentions가 그 본문을 고침).
// 영어·숫자는 단어 경계, 한글은 조사가 붙어도 인정. 자모가 나뉜(NFD) 한글도 찾음.
export function mentionRanges(content, title) {
  return rangesIn(mask(nfc(content)), nfc(title).trim());
}
const { escapeRe } = M;
// 대소문자는 정규식 i로 (toLowerCase는 İ처럼 길이가 바뀌는 글자가 있어서 그 뒤 위치가 밀림 → 엉뚱한 곳을 자름)
// re: 같은 제목으로 여러 본문을 훑을 때 미리 만든 검색식 (unlinkedMentions)
function rangesIn(text, t, re = new RegExp(escapeRe(t), 'giu')) {
  if (t.length < 2) return [];
  const out = [];
  for (const m of text.matchAll(re)) {
    const a = m.index, b = a + m[0].length;
    if (W.test(t[0]) && W.test(text[a - 1] ?? '')) continue;
    if (W.test(t.at(-1)) && W.test(text[b] ?? '')) continue;
    out.push([a, b]);
  }
  return out;
}

// 링크 안 된 언급: 다른 노트 본문에 이 노트 제목이 [[ ]] 없이 나온 곳
export function unlinkedMentions(ctx, note) {
  if (!note.title?.trim()) return [];
  const t = nfc(note.title).trim(), re = new RegExp(escapeRe(t), 'giu'); // matchAll은 복사본을 쓰므로 같이 써도 됨
  return graph(ctx).notes.filter((o) => o.id !== note.id).flatMap((o) => {
    const n = rangesIn(masked(o), t, re).length;
    return n ? [{ note: o, count: n, lines: contexts(o.content, (l) => mentionRanges(l, note.title).length > 0) }] : [];
  });
}

// 그 언급들을 [[제목]] 링크로 바꾼 본문. 글자가 제목과 다르면 [[제목|원래 글자]]. 본문은 NFC로 맞춰짐(보이는 글자는 같음).
export function linkMentions(content, title) {
  let s = nfc(content);
  for (const [a, b] of mentionRanges(s, title).reverse()) {
    const orig = s.slice(a, b);
    s = `${s.slice(0, a)}[[${orig === title ? title : `${title}|${orig}`}]]${s.slice(b)}`;
  }
  return s;
}

// 노트 이름이 바뀌면 다른 노트의 [[옛 이름]]도 새 이름으로 (옵시디언처럼). 반환: 저장할 노트들.
export function renameLinks(ctx, from, to, selfId) {
  if (!norm(from) || !to?.trim() || norm(from) === norm(to)) return [];
  const fix = (content) => content.replace(LINK_RE, (m, inner) => {
    const t = linkTarget(inner);
    return norm(t) === norm(from) ? `[[${to.trim()}${inner.slice(inner.indexOf(t) + t.length)}]]` : m;
  });
  return graph(ctx).notes.filter((o) => o.id !== selfId && o.content && fix(o.content) !== o.content).map((o) => ({ ...o, content: fix(o.content) }));
}

// 노트 합치기 (인박스 「기존 노트에 합치기」·MCP wiki_merge_note): from의 제목·본문을 into 본문 끝에 덧붙이고,
// 태그는 합치고, 다른 노트의 [[from]] 링크는 [[into]]로. 반환: 저장할 노트들(into 먼저). from을 휴지통에 넣는 건 부르는 쪽이.
// 빠른 캡처는 첫 줄이 길면 제목이 「앞 40자…」이고 본문에 첫 줄이 그대로 있어서, 본문이 제목으로 시작하면 제목은 안 붙임
export function mergeNote(ctx, from, into) {
  const fixed = renameLinks(ctx, from.title, into.title, from.id);
  const base = fixed.find((o) => o.id === into.id) ?? into;
  const body = (from.content ?? '').trim(), title = (from.title ?? '').trim();
  const add = [title && !body.startsWith(title.replace(/…$/, '')) ? title : '', body].filter(Boolean).join('\n\n');
  const tp = propName(ctx, 'tags');
  const tags = [...new Set([...(base.props?.[tp] ?? []), ...(from.props?.[tp] ?? [])])];
  const merged = { ...base, content: add ? `${(base.content ?? '').trimEnd()}\n\n${add}\n`.replace(/^\n+/, '') : base.content,
    ...(tp && tags.length ? { props: { ...base.props, [tp]: tags } } : {}) };
  return [merged, ...fixed.filter((o) => o.id !== into.id)];
}

// ── 그래프 데이터 ───────────────────────────────────────
// center가 있으면 로컬 그래프(그 노트에서 depth 단계 안의 노트만), 없으면 전체.
// 점 크기 = 이 노트를 가리키는 링크 수 (옵시디언과 같음). 색 = 종류. 없는 노트로 가는 링크는 흐린 점.
export function graphData(ctx, { center, depth = 1, fleeting = true, missing = true } = {}) {
  const g = graph(ctx);
  let ids = new Set(g.notes.filter((n) => fleeting || kindOf(ctx, n) !== FLEETING || n.id === center).map((n) => n.id));
  if (center) {
    const keep = new Set([center]);
    let edge = [center];
    for (let d = 0; d < depth; d++) {
      const next = [];
      for (const id of edge) for (const k of [...(g.out.get(id) ?? []), ...(g.inc.get(id) ?? [])]) if (ids.has(k) && !keep.has(k)) { keep.add(k); next.push(k); }
      edge = next;
    }
    ids = keep;
  }
  const nodes = [...ids].map((id) => { const n = ctx.byId.get(id); return { id, title: n.title || '제목 없음', kind: kindOf(ctx, n), refs: g.inc.get(id)?.size ?? 0 }; });
  const links = [];
  for (const id of ids) for (const t of g.out.get(id) ?? []) if (ids.has(t)) links.push({ s: id, t });
  if (missing) {
    for (const [k, m] of g.missing) {
      const from = [...m.from].filter((id) => ids.has(id) && (!center || id === center));
      if (!from.length) continue;
      nodes.push({ id: `?${k}`, title: m.title, missing: true, refs: from.length });
      for (const id of from) links.push({ s: id, t: `?${k}` });
    }
  }
  return { nodes, links };
}
