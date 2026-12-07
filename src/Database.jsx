// 데이터베이스 화면: 뷰 탭 + 도구 모음 + 5가지 보기(표·보드·갤러리·캘린더·리스트)
import { createContext, Fragment, useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import * as M from './model.js';
import { INTERVALS } from './random.js';
import { useApp, I, MOD, VIEW_ICON, Popover, MenuItem, Pill, CommitInput, objIcon, Glyph, iconText, usePressDrag, useListDrag, Grip, firstHalf, ask, toast } from './ui.jsx';
import { Cell, ValueView, PropertyMenu, fmtDay } from './Values.jsx';

// 「더 보기」: 처음 PAGE개만 그리고 누를 때마다 PAGE개씩 (그룹·보드 열마다 따로 셈)
export const PAGE = 50;
export function useMore(size = PAGE) {
  const [n, setN] = useState({});
  const lim = (key) => n[key] ?? size;
  return [lim, (key) => setN((m) => ({ ...m, [key]: (m[key] ?? size) + size }))];
}
// 한도까지 + 이 화면에서 방금 만든 행(keep: id 목록)은 한도 밖이어도 보이게 (이름 입력 중·입력 직후 사라지지 않게)
export const cut = (rows, n, keep = []) => (rows.length <= n ? rows : [...rows.slice(0, n), ...rows.slice(n).filter((r) => keep.includes(r.id))]);
const ALL = '\0'; // 그룹이 없을 때의 키
// 항목 열기: 보기의 「페이지 보기 선택」(openMode)이 사이드·중앙이면 미리 보기 창으로, 아니면 전체 페이지로
// 페이지를 떠났다 와도 남는 화면 조작(고른 보기 탭, 달력에서 넘긴 달). 이 기기에서 앱을 켜 둔 동안만 — 서버엔 안 감
// ponytail: 메모리 Map이라 새로고침하면 처음으로. 새로고침 뒤에도 남겨야 하면 sessionStorage로
const kept = new Map();
function useKept(key, init) {
  const [v, setV] = useState(() => (kept.has(key) ? kept.get(key) : init()));
  return [v, (x) => { kept.set(key, x); setV(x); }];
}

const OpenRowCtx = createContext(null);
const useOpenRow = () => { const app = useApp(); return useContext(OpenRowCtx) ?? app.open; };
export const OPEN_MODES = { full: '전체 페이지', side: '사이드 보기', center: '중앙에서 보기' };
const PAGE_SIZES = [10, 25, 50, 100, 500];

const visible = (view, col) => col.id === 'title' || (view.visible?.[col.id] ?? view.type === 'table');
const CALCS = {
  none: '없음', count: '전체 개수', count_values: '값 개수', count_empty: '빈 값 개수', percent_empty: '빈 값 비율',
  percent_not_empty: '값 있는 비율', sum: '합계', avg: '평균', min: '최솟값', max: '최댓값', checked: '체크됨', percent_checked: '체크 비율',
};
function calc(ctx, rows, col, fn) {
  const vals = rows.map((r) => M.value(ctx, r, col));
  const filled = vals.filter((v) => !M.isEmpty(v) && v !== false);
  const nums = filled.map(Number).filter((n) => !Number.isNaN(n));
  const pct = (n) => `${rows.length ? Math.round((100 * n) / rows.length) : 0}%`;
  switch (fn) {
    case 'count': return rows.length;
    case 'count_values': return filled.length;
    case 'count_empty': return rows.length - filled.length;
    case 'percent_empty': return pct(rows.length - filled.length);
    case 'percent_not_empty': return pct(filled.length);
    case 'sum': return M.round2(nums.reduce((a, b) => a + b, 0));
    case 'avg': return nums.length ? M.round2(nums.reduce((a, b) => a + b, 0) / nums.length) : '-';
    case 'min': return nums.length ? Math.min(...nums) : '-';
    case 'max': return nums.length ? Math.max(...nums) : '-';
    case 'checked': return vals.filter((v) => v === true).length;
    case 'percent_checked': return pct(vals.filter((v) => v === true).length);
    default: return '';
  }
}

// DB 자신의 보기(독립 객체). 바뀐 보기만 저장하므로 필터 하나 바꿔도 스키마·다른 보기 파일은 그대로.
export function useOwnViews(db) {
  const app = useApp();
  const setViews = (vs) => {
    const cur = new Map(app.ctx.viewsOf(db.id).map((v) => [v.id, v]));
    app.save(vs.map((v, i) => ({ ...v, kind: 'view', parent: db.id, order: i })).filter((v) => JSON.stringify(v) !== JSON.stringify(cur.get(v.id))));
    for (const id of cur.keys()) if (!vs.some((v) => v.id === id)) app.remove(id);
  };
  return [app.ctx.viewsOf(db.id), setViews];
}

// views/setViews: 원본 DB의 보기(useOwnViews) 또는 링크된 블록 자체의 보기
export function DatabaseView({ db, views, setViews, host }) {
  const app = useApp();
  const { ctx } = app;
  const [activeId, setActiveId] = useKept(`tab:${host ?? ''}:${db.id}`, () => views[0]?.id); // 지운 보기면 아래에서 첫 보기로
  const saved = views.find((v) => v.id === activeId) ?? views[0];
  const cols = M.viewColumns(ctx, db, saved); // 이 보기의 열 순서대로 (모든 보기 종류·「속성」 메뉴가 같이 씀)
  // 지워진 속성을 가리키는 필터·정렬은 화면에서만 뺌 (보기 파일은 그대로)
  const has = (id) => cols.some((c) => c.id === id);
  const view = saved && { ...saved, filters: saved.filters?.filter((f) => has(f.prop)), sorts: saved.sorts?.filter((s) => has(s.prop)) };
  const [search, setSearch] = useState(null);
  const dsearch = useDeferredValue(search ?? ''); // 검색칸은 바로, 행 거르기는 한가할 때
  // 행 계산은 데이터·보기·검색어가 바뀔 때만 (메뉴 열기 등으로 다시 그릴 땐 그대로)
  const rows = useMemo(() => (view ? M.runView(ctx, db, view, host, dsearch).rows : []), [ctx, db, saved, host, dsearch]); // eslint-disable-line react-hooks/exhaustive-deps
  const [panel, setPanel] = useState(null);
  const [editing, setEditing] = useState(null);
  const [fresh, setFresh] = useState([]); // 여기서 만든 행 id (「더 보기」 한도 밖이어도 보이게)
  const open = (kind) => (e) => { e.stopPropagation(); setPanel({ kind, anchor: e.currentTarget }); };
  const close = () => setPanel(null);
  const openRow = (id) => (view?.openMode === 'side' || view?.openMode === 'center' ? app.peek(id, view.openMode) : app.open(id));
  const setView = (patch) => setViews(views.map((v) => (v.id === view.id ? { ...v, ...patch } : v)));
  const src = db.schema?.sources;
  const owner = !src ? db : Array.isArray(src) && src.length ? ctx.byId.get(src[0]) : null;
  const templates = owner ? ctx.kids(owner.id).filter((o) => o.kind === 'template') : [];
  // 끌어(태블릿은 길게 눌러) 순서 바꾸기: 보기 탭 · 「속성」 메뉴(이 보기의 열 순서) · 「새로 만들기 ▾」의 템플릿
  const tabDnd = useListDrag((a, b, after) => setViews(M.moveItem(views, a, b, after)), true);
  const propDnd = useListDrag((a, b, after) => setView({ colOrder: M.moveItem(cols, a, b, after).map((c) => c.id) }));
  const tplDnd = useListDrag((a, b, after) => app.save(M.renumber(M.moveItem(templates.map((t) => app.get(t.id)), a, b, after), 'order'), { meta: true }));

  if (!view) return <div className="db-empty"><button className="btn-soft" onClick={() => setViews([{ id: M.uid(), name: '표', type: 'table' }])}>보기 만들기</button></div>;

  // 새 항목: 기본 템플릿 → 필터 조건 값 → 추가 값(보드 열, 캘린더 날짜) 순으로 채움
  const addRow = (preset = [], opt = {}) => {
    if (!owner) { toast(src === 'all' ? '모든 페이지를 모으는 통합 데이터베이스에서는 새 항목을 만들 수 없어요. 원본 데이터베이스에서 만들어 주세요.' : '먼저 [원본] 버튼으로 모을 데이터베이스를 골라 주세요. 새 항목은 첫 번째 원본에 만들어져요.'); return; }
    const tplId = opt.template === undefined ? owner.schema?.defaultTemplate : opt.template;
    const tpl = tplId && ctx.byId.get(tplId);
    const created = tpl ? M.instantiateLinked(ctx, tpl, owner.id) : [{ id: M.uid(), kind: 'page', parent: owner.id, title: '', props: {}, fullWidth: true }];
    const map = new Map(created.map((o) => [o.id, o]));
    const rowId = created[0].id;
    for (const [col, v] of [...M.presetsFromFilters(view, cols, host), ...preset]) {
      const c2 = M.buildCtx([...ctx.objs.filter((o) => !map.has(o.id)), ...map.values()]);
      for (const o of M.setValue(c2, map.get(rowId), col, v)) map.set(o.id, o);
    }
    app.save([...map.values()]);
    if (opt.after) app.save(M.reorderObjs(app.ctx, rowId, opt.after, 'after'), { meta: true }); // 행 왼쪽 + : 바로 아래에
    if (opt.open || !['table', 'list'].includes(view.type) || tpl) openRow(rowId);
    else { setEditing(rowId); setFresh((f) => [...f, rowId]); }
  };

  const addProp = (e) => {
    // 통합 DB는 스키마가 없음: 속성은 원본 DB에만 만들 수 있음
    if (src) { toast('통합 데이터베이스는 원본 데이터베이스들의 속성을 모아서 보여줘요. 새 속성은 원본 데이터베이스에서 추가해 주세요.'); return; }
    const { prop, objs } = M.addProperty(ctx, owner, 'text');
    app.save(objs);
    if (view.type !== 'table') setView({ visible: { ...view.visible, [prop.id]: true } });
    setPanel({ kind: 'prop', col: prop, anchor: e.currentTarget });
  };

  const groupCol = view.groupBy && cols.find((c) => c.id === view.groupBy);
  const body = {
    table: <TableView db={db} view={view} setView={setView} rows={rows} cols={cols} addRow={addRow} addProp={addProp} editing={editing} setEditing={setEditing} fresh={fresh} groupCol={groupCol} inline={!!host} />,
    board: <BoardView view={view} setView={setView} rows={rows} cols={cols} addRow={addRow} owner={owner} />,
    gallery: <GalleryView view={view} rows={rows} cols={cols} addRow={addRow} />,
    calendar: <CalendarView view={view} setView={setView} rows={rows} cols={cols} addRow={addRow} owner={owner} />,
    list: <ListView view={view} rows={rows} cols={cols} addRow={addRow} groupCol={groupCol} editing={editing} setEditing={setEditing} fresh={fresh} />,
    mindmap: <MindmapView view={view} setView={setView} rows={rows} cols={cols} owner={owner} db={db} />,
    free: <FreeBoardView view={view} setView={setView} rows={rows} cols={cols} />,
  }[view.type];

  const count = (n) => (n ? <span className="badge">{n}</span> : null);
  const layout = [view.icons === false && 'no-icons', view.wrap && 'wrap', view.wrap === false && 'nowrap', view.vlines === false && 'no-vlines', view.showTitle === false && 'no-title'].filter(Boolean).join(' ');
  return (
    <OpenRowCtx.Provider value={openRow}>
    <div className={`db ${layout}`}>
      <div className="db-bar">
        <div className="db-tabs" role="tablist" ref={tabDnd.ref}>
          {views.map((v, i) => (
            <button key={v.id} role="tab" data-i={i} aria-selected={v.id === view.id} className={`${v.id === view.id ? 'on' : ''}${tabDnd.cls(i)}`}
              onPointerDown={(e) => tabDnd.start(e, i)} onContextMenu={(e) => tabDnd.dragging() && e.preventDefault()}
              onClick={(e) => (v.id === view.id ? open('view')(e) : setActiveId(v.id))}>
              {VIEW_ICON[v.type]}<span>{v.name}</span>{(v.topN > 0 || v.shuffle) && <span className="tab-top">{v.shuffle ? '무작위' : '상위'}{v.topN > 0 ? ` ${v.topN}` : ''}</span>}
            </button>
          ))}
          <button className="icon-btn sm" onClick={open('addView')} title="보기 추가" aria-label="보기 추가">{I.plus}</button>
        </div>
        <div className="db-tools">
          {src && <button className="tool" onClick={open('sources')} title="모을 대상">{I.stack}<span>원본</span>{count(src === 'all' ? 0 : src.length)}</button>}
          <button className="tool" onClick={open('filter')} title="필터">{I.filter}<span>필터</span>{count(view.filters?.length)}</button>
          <button className="tool" onClick={open('sort')} title="정렬">{I.sort}<span>정렬</span>{count(view.sorts?.length)}</button>
          {['table', 'list', 'board'].includes(view.type) && <button className="tool" onClick={open('group')} title="그룹">{I.group}<span>그룹</span>{count(view.groupBy ? 1 : 0)}</button>}
          <button className="tool" onClick={open('props')} title="속성">{I.eye}<span>속성</span></button>
          {search === null
            ? <button className="tool" onClick={() => setSearch('')} title="검색" aria-label="검색">{I.search}</button>
            : <input autoFocus className="db-search" enterKeyHint="search" spellCheck={false} value={search} onChange={(e) => setSearch(e.target.value)} onBlur={() => !search && setSearch(null)} placeholder="검색…" />}
          <span className="btn-split">
            <button className="btn-primary" onClick={() => addRow([], { open: view.type !== 'table' && view.type !== 'list' })} title="새로 만들기" aria-label="새로 만들기">{I.plus}</button>
            <button className="btn-primary caret" onClick={open('new')} aria-label="템플릿 선택">{I.chevD}</button>
          </span>
        </div>
      </div>

      {body}

      {panel?.kind === 'view' && <ViewMenu anchor={panel.anchor} onClose={close} view={view} setView={setView} cols={cols} rows={rows} views={views} setViews={setViews} setActiveId={setActiveId} db={db} />}
      {panel?.kind === 'addView' && (
        <Popover anchor={panel.anchor} onClose={close} width={220}>
          <div className="pop-label">보기 추가</div>
          {Object.entries(M.VIEW_TYPES).map(([t, l]) => (
            <MenuItem key={t} icon={VIEW_ICON[t]} label={l} onClick={() => {
              const nv = { id: M.uid(), name: l, type: t };
              setViews([...views, nv]); setActiveId(nv.id); close();
            }} />
          ))}
        </Popover>
      )}
      {panel?.kind === 'sources' && <SourcesPanel anchor={panel.anchor} onClose={close} db={db} />}
      {panel?.kind === 'filter' && <FilterPanel anchor={panel.anchor} onClose={close} view={view} setView={setView} cols={cols} rows={rows} host={host} />}
      {panel?.kind === 'sort' && <SortPanel anchor={panel.anchor} onClose={close} view={view} setView={setView} cols={cols} />}
      {panel?.kind === 'group' && (
        <Popover anchor={panel.anchor} onClose={close} width={260}>
          <div className="pop-label">그룹 기준</div>
          {view.type !== 'board' && <MenuItem label="없음" active={!view.groupBy} onClick={() => { setView({ groupBy: undefined }); close(); }} />}
          {cols.filter((c) => c.type !== 'title' && c.type !== 'files').map((c) => (
            <MenuItem key={c.id} icon={<span className="type-ico">{M.TYPES[c.type]?.icon}</span>} label={c.name} active={view.groupBy === c.id} onClick={() => { setView({ groupBy: c.id }); close(); }} />
          ))}
        </Popover>
      )}
      {panel?.kind === 'props' && (
        <Popover anchor={panel.anchor} onClose={close} width={280}>
          <div className="pop-label">이 보기에 표시할 속성</div>
          <div ref={propDnd.ref}>
            {cols.map((c, i) => (
              <div key={c.id} data-i={i} className={`prop-row${propDnd.cls(i)}`}>
                <Grip dnd={propDnd} i={i} n={cols.length} />
                <button className="mi grow" onClick={(e) => setPanel({ kind: 'prop', col: c, anchor: e.currentTarget })}>
                  <span className="mi-icon type-ico">{M.TYPES[c.type]?.icon}</span><span className="mi-label">{c.name}</span>
                </button>
                {c.id !== 'title' && (
                  <button className="icon-btn sm" onClick={() => setView({ visible: { ...view.visible, [c.id]: !visible(view, c) } })} aria-label="보이기/숨기기">
                    {visible(view, c) ? I.eye : I.eyeOff}
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="pop-sep" />
          <MenuItem icon={I.plus} label="새 속성" onClick={addProp} />
        </Popover>
      )}
      {panel?.kind === 'prop' && <PropertyMenu dbId={M.propsOf(db).some((p) => p.id === panel.col.id) ? db.id : owner?.id} col={panel.col} anchor={panel.anchor} onClose={close} view={view} setView={setView} />}
      {panel?.kind === 'new' && (
        <Popover anchor={panel.anchor} onClose={close} width={300}>
          {owner && (
            <label className="pop-field"><span>「새로 만들기」 기본</span>
              <select value={owner.schema?.defaultTemplate ?? ''} onChange={(e) => app.save([{ ...app.get(owner.id), schema: { ...app.get(owner.id).schema, defaultTemplate: e.target.value || undefined } }])}>
                <option value="">빈 페이지</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.title || '제목 없음'}</option>)}
              </select>
            </label>
          )}
          <div className="pop-sep" />
          <div className="pop-label">템플릿</div>
          <div ref={tplDnd.ref}>
            {templates.map((t, i) => (
              <div key={t.id} data-i={i} className={`prop-row${tplDnd.cls(i)}`}>
                {templates.length > 1 && <Grip dnd={tplDnd} i={i} n={templates.length} />}
                <button className="mi grow" onClick={() => { addRow([], { template: t.id }); close(); }}>
                  <span className="mi-icon">{objIcon(t)}</span><span className="mi-label">{t.title || '제목 없음'}</span>
                  {owner.schema?.defaultTemplate === t.id && <span className="mi-hint">기본</span>}
                  {t.repeat?.every && <span className="mi-hint">반복</span>}
                </button>
                <button className="icon-btn sm" title="기본 템플릿으로" aria-label="기본 템플릿으로" onClick={() => app.save([{ ...owner, schema: { ...owner.schema, defaultTemplate: owner.schema?.defaultTemplate === t.id ? undefined : t.id } }])}>{I.star}</button>
                <button className="icon-btn sm" title="템플릿 편집" aria-label="템플릿 편집" onClick={() => { app.open(t.id); close(); }}>{I.gear}</button>
              </div>
            ))}
          </div>
          <MenuItem icon={I.page} label="빈 페이지" onClick={() => { addRow([], { template: null, open: true }); close(); }} />
          {owner && <MenuItem icon={I.plus} label="새 템플릿" onClick={() => { const t = app.create({ kind: 'template', parent: owner.id, title: '', props: {} }); app.open(t.id); close(); }} />}
        </Popover>
      )}
    </div>
    </OpenRowCtx.Provider>
  );
}

function GroupLabel({ g, col }) {
  if (col && ['select', 'status', 'multi_select'].includes(col.type) && g.key !== '') return <Pill name={g.label} color={g.color} />;
  return <span className="grp-label">{col?.type === 'date' && g.key ? fmtDay(g.key) : g.label}</span>;
}

function TitleCell({ row, editing, setEditing }) {
  const openRow = useOpenRow();
  const app = useApp();
  if (editing === row.id) {
    return (
      <CommitInput autoFocus className="title-edit" value={row.title ?? ''} placeholder="제목 없음"
        onCommit={(t) => app.save([{ ...app.get(row.id), title: t }])} onBlur={() => setEditing(null)}
        onKeyDown={(e) => e.key === 'Escape' && setEditing(null)} />
    );
  }
  return (
    <div className="title-cell" tabIndex={0} data-nav>
      <span className="sb-icon">{objIcon(row)}</span>
      <span className="t" onClick={() => setEditing(row.id)}>{row.title || <span className="muted">제목 없음</span>}</span>
      <button className="open-btn" onClick={() => openRow(row.id)}>{I.open}<span>열기</span></button>
    </div>
  );
}

// 끌기를 마치며 생기는 클릭이 메뉴를 열지 않게 (열 너비 조절 등)
const eatNextClick = () => {
  const eat = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
  addEventListener('click', eat, { capture: true, once: true });
  setTimeout(() => removeEventListener('click', eat, { capture: true }), 50);
};

// 행·카드 끌어 순서 바꾸기 (표·목록·갤러리·보드): 같은 DB 안에서만 — 통합 DB에서 다른 DB 행 옆에 놓아도 그 DB로 옮겨지지 않게
const moveRow = (app, id, target, pos) => {
  const c = app.ctx;
  if (c.byId.get(id)?.parent === c.byId.get(target)?.parent) app.save(M.reorderObjs(c, id, target, pos), { meta: true });
};

// 행 왼쪽 ⋮⋮ 를 눌렀을 때 메뉴
function RowMenu({ row, anchor, onClose, onDup, onPick, onAdd }) {
  const openRow = useOpenRow();
  const app = useApp();
  const run = (fn) => () => { onClose(); fn(); };
  return (
    <Popover anchor={anchor} onClose={onClose} width={200}>
      <MenuItem icon={I.open} label="열기" onClick={run(() => openRow(row.id))} />
      {onAdd && <MenuItem icon={I.plus} label="아래에 새 항목" onClick={run(onAdd)} />}
      <MenuItem icon={I.page} label="복제" onClick={run(onDup)} />
      {onPick && <MenuItem icon={I.check} label="여러 행 고르기" onClick={run(onPick)} />}
      <MenuItem icon={I.trash} danger label="삭제 (휴지통으로)" onClick={run(() => app.save([{ ...app.get(row.id), trashed: new Date().toISOString() }], { meta: true }))} />
    </Popover>
  );
}

// 행 하나·여러 개 복제 (사본은 원본 바로 아래)
function dupRows(app, ids) {
  const [made, moved] = M.copiesAfter(app.ctx, ids);
  app.save(made);
  if (moved.length) app.save(moved, { meta: true });
}

// 표: 열 너비(오른쪽 끝 끌기)·열 순서(머리글 끌기)는 보기마다 저장(widths·colOrder). 행 왼쪽 + (아래에 추가)·⋮⋮ (끌어 순서 바꾸기·메뉴).
// inline: 페이지 본문 안(에디터 안) 데이터베이스 — 표 바깥 왼쪽이 에디터 여백(⠿ 메뉴 자리)과 겹쳐서, + · ⋮⋮ 를 표 안 맨 앞 좁은 칸에 둠
function TableView({ db, view, setView, rows, cols, addRow, addProp, editing, setEditing, fresh, groupCol, inline }) {
  const app = useApp();
  const tblRef = useRef();
  const [menu, setMenu] = useState(null);
  const [rowMenu, setRowMenu] = useState(null);
  const [live, setLive] = useState(null); // 너비 조절 중 { id, w }
  // 열·행 끌어 옮기기: 마우스는 끌기, 태블릿·폰은 길게 눌러 끌기 (usePressDrag). 이 표 안에서만 자리를 찾음.
  const inTable = (x, y, attr) => { const el = document.elementFromPoint(x, y)?.closest(`[${attr}]`); return el && tblRef.current?.contains(el) ? el : null; };
  const colDnd = usePressDrag((x, y, id) => {
    const el = inTable(x, y, 'data-col-id');
    return el && el.dataset.colId !== id ? { id: el.dataset.colId, side: firstHalf(el, x, y, true) ? 'left' : 'right' } : null;
  }, (id, over) => {
    const at = (x) => cols.findIndex((c) => c.id === x);
    setView({ colOrder: M.moveItem(cols, at(id), at(over.id), over.side === 'right').map((c) => c.id) });
  });
  const rowDnd = usePressDrag((x, y, id) => {
    const el = inTable(x, y, 'data-row-id');
    return el && el.dataset.rowId !== id ? { id: el.dataset.rowId, pos: firstHalf(el, x, y) ? 'before' : 'after' } : null;
  }, (id, over) => moveRow(app, id, over.id, over.pos));
  const dragCol = colDnd.drag, dragRow = rowDnd.drag;
  // 여러 행 고르기: 행 왼쪽 ☐ (Shift+누르기는 지난번 누른 행부터 여기까지), ⋮⋮ Shift+누르기도 같음
  const [sel, setSel] = useState(() => new Set());
  const lastPick = useRef(null);
  const picked = rows.filter((r) => sel.has(r.id)); // 거르기·삭제로 안 보이게 된 행은 빠짐
  const pick = (id, range) => setSel((old) => {
    const next = new Set(old), on = !old.has(id);
    const order = [...tblRef.current.querySelectorAll('tr[data-row-id]')].map((tr) => tr.dataset.rowId); // 화면 순서(그룹 포함)
    const a = order.indexOf(lastPick.current), b = order.indexOf(id);
    for (const x of range && a >= 0 ? order.slice(Math.min(a, b), Math.max(a, b) + 1) : [id]) on ? next.add(x) : next.delete(x);
    lastPick.current = id;
    return next;
  });
  const clearSel = () => setSel(new Set());
  useEffect(() => {
    if (!picked.length) return undefined;
    const esc = (e) => { if (e.key === 'Escape' && !document.querySelector('.pop, .dlg-wrap')) clearSel(); };
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [picked.length]);
  // 칸 사이 키보드 이동: 화살표·Tab/Shift+Tab, Enter는 그 칸 편집. 본문 속 표에선 편집기보다 먼저 받아야 해서(편집기가 화살표·Tab·Enter를 씀) 표에 직접 붙임
  useEffect(() => {
    const tbl = tblRef.current;
    const onKey = (e) => {
      const at = e.target.closest?.('[data-nav]'), td = at?.closest('td[data-c]');
      if (!td || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); (at.querySelector(':scope > .t') ?? at).click(); return; }
      const trs = [...tbl.querySelectorAll('tbody tr[data-row-id]')], last = Number(tbl.dataset.cols) - 1;
      let y = trs.indexOf(td.parentElement), x = Number(td.dataset.c);
      if (e.key === 'ArrowUp') y--; else if (e.key === 'ArrowDown') y++; else if (e.key === 'ArrowLeft') x--; else if (e.key === 'ArrowRight') x++;
      else if (e.key === 'Tab') { x += e.shiftKey ? -1 : 1; if (x > last) { x = 0; y++; } else if (x < 0) { x = last; y--; } } else return;
      const next = trs[y]?.querySelector(`td[data-c="${x}"] [data-nav]`);
      if (!next && e.key === 'Tab') return; // 표 끝에서 Tab은 표 밖으로
      e.preventDefault();
      e.stopPropagation();
      next?.focus();
      next?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    tbl.addEventListener('keydown', onKey);
    return () => tbl.removeEventListener('keydown', onKey);
  }, []);
  const shown = cols.filter((c) => visible(view, c)); // cols는 이미 이 보기의 열 순서대로
  const widthOf = (c) => (live?.id === c.id ? live.w : view.widths?.[c.id]);
  const sized = (c) => (widthOf(c) ? { width: widthOf(c), minWidth: widthOf(c), maxWidth: widthOf(c) } : undefined);
  const sorted = (view.sorts ?? []).length > 0;

  const startResize = (c) => (e) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX, w0 = e.currentTarget.parentElement.getBoundingClientRect().width;
    let w = Math.round(w0);
    const mv = (ev) => { w = Math.max(60, Math.round(w0 + ev.clientX - x0)); setLive({ id: c.id, w }); };
    const up = () => {
      removeEventListener('pointermove', mv);
      removeEventListener('pointerup', up);
      setLive(null);
      setView({ widths: { ...view.widths, [c.id]: w } });
      eatNextClick();
    };
    addEventListener('pointermove', mv);
    addEventListener('pointerup', up);
  };
  // 고르는 중(한 행 이상)이면 ⋮⋮가 고르기 칸으로 바뀜: 누르면 고르기/빼기 (메뉴는 막대에서)
  const gutter = (r) => (
    <span className="row-handle">
      <button className="icon-btn sm row-add" onClick={() => addRow([], { after: r.id })} title="아래에 새 항목" aria-label="아래에 새 항목">{I.plus}</button>
      {picked.length
        ? <button className={`icon-btn sm pick-box${sel.has(r.id) ? ' on' : ''}`} role="checkbox" aria-checked={sel.has(r.id)} aria-label="행 고르기"
          title="고르기·빼기 (Shift: 지난번 누른 행부터 여기까지)" onClick={(e) => pick(r.id, e.shiftKey)}>{sel.has(r.id) && I.check}</button>
        : <button className="icon-btn sm drag-dots" aria-label="항목 메뉴·끌어서 옮기기"
          title={`${sorted ? '정렬이 켜져 있으면 끌어서 순서를 바꿀 수 없어요 (누르면 메뉴)' : '끌어서(태블릿은 길게 눌러) 순서 바꾸기 · 누르면 메뉴'} · Shift·${MOD}+누르기는 여러 행 고르기`}
          onPointerDown={sorted ? undefined : (e) => rowDnd.start(e, r.id)} onContextMenu={(e) => e.preventDefault()}
          onClick={(e) => (e.shiftKey || e.ctrlKey || e.metaKey ? pick(r.id, e.shiftKey) : setRowMenu({ row: r, anchor: e.currentTarget }))}>{I.dots}</button>}
    </span>
  );
  const line = (r) => (
    <tr key={r.id} data-row-id={r.id} className={`${dragRow?.over?.id === r.id ? `drop-${dragRow.over.pos}` : dragRow?.id === r.id ? 'dragging' : ''}${sel.has(r.id) ? ' picked' : ''}`}>
      {inline && <td className="td-gutter">{gutter(r)}</td>}
      {shown.map((c, i) => (
        <td key={c.id} data-c={i} className={`${c.id === 'title' ? 'td-title' : ''}${widthOf(c) ? ' sized' : ''}${i === 0 && !inline ? ' td-first' : ''}`} style={sized(c)}>
          {i === 0 && !inline && gutter(r)}
          {c.id === 'title' ? <TitleCell row={r} editing={editing} setEditing={setEditing} /> : <Cell row={r} col={c} />}
        </td>
      ))}
      <td />
    </tr>
  );
  const groups = groupCol ? M.groupsOf(app.ctx, rows, groupCol) : null;
  const [lim, more] = useMore(view.pageSize || PAGE);
  const span = shown.length + 1 + (inline ? 1 : 0);
  const lines = (list, key) => (
    <>
      {cut(list, lim(key), fresh).map(line)}
      {list.length > lim(key) && <tr className="tr-new tr-more"><td colSpan={span}><button onClick={() => more(key)}>{I.chevD}<span>더 보기 ({list.length - lim(key)}개 남음)</span></button></td></tr>}
    </>
  );
  return (
    <div className={`tbl-wrap${inline ? ' inline' : ''}`}>
      <table className={`tbl${picked.length ? ' has-pick' : ''}`} ref={tblRef} data-cols={shown.length}>
        <thead>
          <tr>
            {inline && <th className="th-gutter" aria-hidden="true" />}
            {shown.map((c) => (
              <th key={c.id} data-col-id={c.id} className={`${c.id === 'title' ? 'th-title' : ''}${dragCol?.over?.id === c.id ? ` drop-${dragCol.over.side}` : ''}${dragCol?.id === c.id ? ' dragging' : ''}`}
                style={sized(c)} onClick={(e) => setMenu({ col: c, anchor: e.currentTarget })}
                onPointerDown={(e) => colDnd.start(e, c.id)} onContextMenu={(e) => colDnd.dragging() && e.preventDefault()}>
                <span className="type-ico">{M.TYPES[c.type]?.icon}</span><span>{c.name}</span>
                <span className="col-resize" onPointerDown={startResize(c)} onClick={(e) => e.stopPropagation()} aria-hidden="true" />
              </th>
            ))}
            <th className="th-add"><button className="icon-btn sm" onClick={addProp} aria-label="속성 추가" title="속성 추가">{I.plus}</button></th>
          </tr>
        </thead>
        <tbody>
          {groups
            ? groups.map((g) => (
              <Fragment key={String(g.key)}>
                <tr className="grp-row"><td colSpan={span}><GroupLabel g={g} col={groupCol} /><span className="count">{g.rows.length}</span></td></tr>
                {lines(g.rows, String(g.key))}
              </Fragment>
            ))
            : lines(rows, ALL)}
          <tr className="tr-new"><td colSpan={span}><button onClick={() => addRow()} title="새로 만들기" aria-label="새로 만들기">{I.plus}</button></td></tr>
        </tbody>
        <tfoot>
          <tr>
            {inline && <td />}
            {shown.map((c) => <td key={c.id}><CalcCell view={view} setView={setView} col={c} rows={rows} /></td>)}
            <td />
          </tr>
        </tfoot>
      </table>
      {menu && <PropertyMenu dbId={M.propsOf(db).some((p) => p.id === menu.col.id) ? db.id : M.dbOf(app.ctx, rows[0])?.id ?? db.id} col={menu.col} anchor={menu.anchor} onClose={() => setMenu(null)} view={view} setView={setView} />}
      {rowMenu && <RowMenu row={rowMenu.row} anchor={rowMenu.anchor} onClose={() => setRowMenu(null)} onDup={() => dupRows(app, [rowMenu.row.id])} onPick={() => pick(rowMenu.row.id)} onAdd={() => addRow([], { after: rowMenu.row.id })} />}
      {picked.length > 0 && <BulkBar rows={picked} cols={cols} onClear={clearSel} />}
    </div>
  );
}

// ── 여러 행 한꺼번에: 속성 일괄 변경 · 복제 · 삭제 ─────────────────
// 바꿀 수 있는 속성: 계산·관계형·파일이 아닌 것 (관계형은 반대쪽 행까지 바뀌어서 한 칸씩)
const BULK = new Set(['select', 'status', 'multi_select', 'checkbox', 'date', 'text', 'number', 'url', 'email', 'phone']);
function BulkBar({ rows, cols, onClear }) {
  const app = useApp();
  const { ctx } = app;
  const [pop, setPop] = useState(null); // { anchor, col? }
  const close = () => setPop(null);
  const editable = cols.filter((c) => c.id !== 'title' && rows.every((r) => M.owns(ctx, r, c)) && BULK.has(M.rowProp(ctx, rows[0], c).type));
  const set = (col, val) => app.save(M.setValueAll(app.ctx, rows, col, val));
  const dup = () => {
    dupRows(app, rows.map((r) => r.id));
    onClear();
    toast(`${rows.length}개를 복제했어요`);
  };
  const del = () => {
    const now = new Date().toISOString(), list = rows.map((r) => ({ ...app.get(r.id), trashed: now }));
    app.save(list, { meta: true });
    onClear();
    toast(`${list.length}개를 휴지통으로 옮겼어요`, [{ label: '되돌리기', run: () => app.save(list.map((o) => M.restored(app.ctx, app.get(o.id))), { meta: true }) }]);
  };
  const col = pop?.col, prop = col && M.rowProp(ctx, rows[0], col);
  const vals = col ? rows.map((r) => M.value(ctx, app.get(r.id) ?? r, col)) : [];
  const hasAll = (name) => vals.every((v) => (Array.isArray(v) ? v : v ? [v] : []).includes(name));
  return (
    <div className="bulk-bar" role="toolbar" aria-label="고른 행 작업">
      <span className="bulk-n">{rows.length}개 선택됨</span>
      <button className="btn-soft sm" onClick={(e) => setPop({ anchor: e.currentTarget })} disabled={!editable.length}>속성 일괄 변경</button>
      <button className="btn-soft sm" onClick={dup}>{I.page}복제</button>
      <button className="btn-soft sm danger" onClick={del}>{I.trash}삭제</button>
      <button className="icon-btn sm" onClick={onClear} title="선택 해제 (Esc)" aria-label="선택 해제">{I.x}</button>
      {pop && !col && (
        <Popover anchor={pop.anchor} onClose={close} width={240}>
          <div className="pop-label">{rows.length}개 항목의 어떤 속성을 바꿀까요?</div>
          {editable.map((c) => <MenuItem key={c.id} icon={<span className="type-ico">{M.TYPES[c.type]?.icon}</span>} label={c.name} onClick={() => setPop({ anchor: pop.anchor, col: c })} />)}
        </Popover>
      )}
      {col && (
        <Popover anchor={pop.anchor} onClose={close} width={280}>
          <div className="pop-label">{col.name} → {rows.length}개 모두</div>
          {(prop.type === 'select' || prop.type === 'status') && <>
            {(prop.options ?? []).map((o) => <button key={o.name} className={`mi opt${hasAll(o.name) ? ' active' : ''}`} onClick={() => { set(col, o.name); close(); }}><Pill name={o.name} color={o.color} /></button>)}
            <MenuItem icon={I.x} label="비우기" onClick={() => { set(col, undefined); close(); }} />
          </>}
          {prop.type === 'multi_select' && <>
            <div className="pop-note">누르면 모두에 넣기 · 모두에 있으면 모두에서 빼기</div>
            {(prop.options ?? []).map((o) => (
              <button key={o.name} className={`mi opt${hasAll(o.name) ? ' active' : ''}`}
                onClick={() => { const all = hasAll(o.name); set(col, (v) => { const cur = Array.isArray(v) ? v : v ? [v] : []; return all ? cur.filter((x) => x !== o.name) : [...new Set([...cur, o.name])]; }); }}>
                <Pill name={o.name} color={o.color} />{hasAll(o.name) && <span className="mi-hint">{I.check}</span>}
              </button>
            ))}
            <MenuItem icon={I.x} label="모두 비우기" onClick={() => { set(col, undefined); close(); }} />
          </>}
          {prop.type === 'checkbox' && <div className="pop-row">
            <button className="btn-soft" onClick={() => { set(col, true); close(); }}>{I.check}체크</button>
            <button className="btn-soft" onClick={() => { set(col, false); close(); }}>체크 해제</button>
          </div>}
          {prop.type === 'date' && <div className="pop-row">
            <input type="date" className="inp grow" aria-label="날짜" onChange={(e) => e.target.value && set(col, e.target.value)} />
            <button className="btn-text" onClick={() => { set(col, M.today()); close(); }}>오늘</button>
            <button className="btn-text" onClick={() => { set(col, undefined); close(); }}>지우기</button>
          </div>}
          {['text', 'number', 'url', 'email', 'phone'].includes(prop.type) && (
            <CommitInput autoFocus clear className="inp" type={prop.type === 'number' ? 'number' : 'text'} value="" placeholder="모두에 넣을 값 (비우고 Enter면 지움)"
              onCommit={(x) => { set(col, x === '' ? undefined : prop.type === 'number' ? Number(x) : x.trim()); close(); }} />
          )}
        </Popover>
      )}
    </div>
  );
}

function CalcCell({ view, setView, col, rows }) {
  const { ctx } = useApp();
  const [anchor, setAnchor] = useState(null);
  const fn = view.calcs?.[col.id];
  return (
    <>
      <button className={`calc${fn ? ' on' : ''}`} onClick={(e) => setAnchor(e.currentTarget)}>
        {fn ? <><span className="muted">{CALCS[fn]}</span> {calc(ctx, rows, col, fn)}</> : <span className="calc-hint">계산</span>}
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} width={200}>
          {Object.entries(CALCS).map(([k, l]) => (
            <MenuItem key={k} label={l} active={(fn ?? 'none') === k} onClick={() => { setView({ calcs: { ...view.calcs, [col.id]: k === 'none' ? undefined : k } }); setAnchor(null); }} />
          ))}
        </Popover>
      )}
    </>
  );
}

function CardProps({ row, cols, view }) {
  return cols.filter((c) => c.id !== 'title' && visible(view, c)).map((c) => (
    <div key={c.id} className="card-prop"><ValueView row={row} col={c} compact /></div>
  ));
}

function BoardView({ view, setView, rows, cols, addRow, owner }) {
  const openRow = useOpenRow();
  const app = useApp();
  const { ctx } = app;
  const [lim, more] = useMore(view.pageSize || PAGE);
  const gcol = cols.find((c) => c.id === view.groupBy) ?? cols.find((c) => c.type === 'status') ?? cols.find((c) => c.type === 'select');
  const groups = gcol ? M.groupsOf(ctx, rows, gcol) : [];
  const sorted = (view.sorts ?? []).length > 0;
  // 카드 끌기(태블릿은 길게 눌러): 다른 열에 놓으면 그 열 값으로, 카드 위·아래에 놓으면 그 자리로(정렬이 켜져 있으면 열만)
  const ref = useRef();
  const from = useRef(); // 끌기 시작한 열 — 다중 선택은 한 카드가 여러 열에 있어서 어느 열에서 뺄지 알아야 함
  const dnd = usePressDrag((x, y, id) => {
    // ponytail: 가장자리로 끌면 움직일 때마다 옆으로 조금씩 넘김 (가만히 대고 있으면 멈춤) — 열이 아주 많아 불편하면 타이머로
    const b = ref.current?.getBoundingClientRect();
    if (b && y > b.top && y < b.bottom) ref.current.scrollLeft += x > b.right - 48 ? 24 : x < b.left + 48 ? -24 : 0;
    const el = document.elementFromPoint(x, y), col = el?.closest('[data-group]');
    if (!col || !ref.current?.contains(col)) return null;
    const card = !sorted && el.closest('[data-row-id]');
    return { g: col.dataset.group, ...(card && card.dataset.rowId !== id ? { id: card.dataset.rowId, pos: firstHalf(card, x, y) ? 'before' : 'after' } : {}) };
  }, (id, over) => {
    const g = groups.find((x) => String(x.key) === over.g);
    if (g && g.key !== from.current) { const c = app.ctx; app.save(M.moveGroupValue(c, c.byId.get(id), gcol, from.current, g.key)); } // 지금 ctx: 끄는 카드가 지금 쓰고 있는 페이지면 그릴 때 것은 본문이 옛것
    if (over.id) moveRow(app, id, over.id, over.pos);
  });
  const over = dnd.drag?.over;
  if (!gcol) {
    return (
      <div className="db-empty">
        보드는 선택·상태 같은 속성으로 카드를 묶어요.
        {owner && <button className="btn-soft" onClick={() => { const r = M.addProperty(ctx, owner, 'status', '상태'); app.save(r.objs); setView({ groupBy: r.prop.id }); }}>상태 속성 추가</button>}
      </div>
    );
  }
  const presetFor = (g) => (g.key === '' ? [] : [[gcol, gcol.type === 'multi_select' || gcol.type === 'relation' ? [g.key] : g.key]]);
  return (
    <div className="board" ref={ref}>
      {groups.map((g) => (
        <div key={String(g.key)} data-group={String(g.key)} className={`board-col${over?.g === String(g.key) && from.current !== g.key ? ' over' : ''}`}>
          <div className="board-head"><GroupLabel g={g} col={gcol} /><span className="count">{g.rows.length}</span></div>
          {g.rows.slice(0, lim(String(g.key))).map((r) => (
            <div key={r.id} data-row-id={r.id} className={`card${over?.id === r.id && over.g === String(g.key) ? ` drop-${over.pos}` : dnd.drag?.id === r.id && from.current === g.key ? ' dragging' : ''}`}
              onPointerDown={(e) => { from.current = g.key; dnd.start(e, r.id); }} onContextMenu={(e) => dnd.dragging() && e.preventDefault()} onClick={() => openRow(r.id)}>
              <div className="card-title"><span className="sb-icon">{objIcon(r)}</span>{r.title || <span className="muted">제목 없음</span>}</div>
              <CardProps row={r} cols={cols} view={view} />
            </div>
          ))}
          {g.rows.length > lim(String(g.key)) && <button className="board-add" onClick={() => more(String(g.key))}>{I.chevD}<span>더 보기 ({g.rows.length - lim(String(g.key))}개 남음)</span></button>}
          <button className="board-add" onClick={() => addRow(presetFor(g), { open: true })} title="새로 만들기" aria-label="새로 만들기">{I.plus}</button>
        </div>
      ))}
    </div>
  );
}

const firstImage = (md = '') => { const m = md.match(/!\[[^\]]*\]\(([^)\s]+)|<!-- block \{"type":"image".*?"url":"([^"]+)"/); return m?.[1] ?? m?.[2]; }; // 크기 바꾼 사진은 <!-- block --> 표기

function GalleryView({ view, rows, cols, addRow }) {
  const openRow = useOpenRow();
  const app = useApp();
  const { ctx } = app;
  const cover = (r) => {
    const mode = view.cover ?? 'auto';
    if (mode === 'none') return null;
    if (mode !== 'auto' && mode !== 'page' && mode !== 'content') {
      const c = cols.find((x) => x.id === mode);
      return c && (M.value(ctx, r, c) ?? [])[0]?.url;
    }
    if ((mode === 'page' || mode === 'auto') && r.cover) return r.cover;
    if (mode === 'auto') { const fc = cols.find((c) => c.type === 'files'); const u = fc && (M.value(ctx, r, fc) ?? [])[0]?.url; if (u) return u; }
    return mode === 'page' ? null : firstImage(r.content);
  };
  const [lim, more] = useMore(view.pageSize || PAGE);
  const shown = rows.slice(0, lim(ALL));
  const sorted = (view.sorts ?? []).length > 0;
  // 카드를 끌어(태블릿은 길게 눌러) 순서 바꾸기 — 정렬이 켜져 있으면 안 됨 (표·목록과 같음)
  const dnd = useListDrag((a, b, after) => moveRow(app, shown[a].id, shown[b].id, after ? 'after' : 'before'), true);
  return (
    <div className={`gallery size-${view.cardSize ?? "m"}`} ref={dnd.ref}>
      {shown.map((r, i) => {
        const img = cover(r);
        return (
          <div key={r.id} data-i={i} className={`gcard${dnd.cls(i)}`} onClick={() => openRow(r.id)}
            onPointerDown={sorted ? undefined : (e) => dnd.start(e, i)} onContextMenu={(e) => dnd.dragging() && e.preventDefault()}>
            {view.cover !== 'none' && <div className="gcover">{img ? <img src={img} alt="" loading="lazy" draggable={false} /> : <span className="gcover-text">{(r.content ?? '').replace(/<!--.*?-->|&nbsp;|[#>*_`[\]()!-]/g, '').slice(0, 120)}</span>}</div>}
            <div className="card-title"><span className="sb-icon">{objIcon(r)}</span>{r.title || <span className="muted">제목 없음</span>}</div>
            <div className="gprops"><CardProps row={r} cols={cols} view={view} /></div>
          </div>
        );
      })}
      {rows.length > lim(ALL) && <button className="gcard gnew" onClick={() => more(ALL)}>{I.chevD} 더 보기 ({rows.length - lim(ALL)}개 남음)</button>}
      <button className="gcard gnew" onClick={() => addRow([], { open: true })} title="새로 만들기" aria-label="새로 만들기">{I.plus}</button>
    </div>
  );
}

// 자유 배치: 카드를 끌어 아무 데나 놓는 게시판. 자리는 보기에 저장(view.pos = { 항목 id: [x, y] })
// → 링크된 블록이면 그 블록에, 아니면 DB 보기에. 아직 안 옮긴 카드는 왼쪽 위부터 차례로 깔림
// ponytail: 안 옮긴 카드의 자동 자리는 옮긴 카드와 겹칠 수 있음 — 끌어서 치우면 됨
const FB_W = 200, FB_GAP = 16, FB_COLS = 4;
function FreeBoardView({ view, setView, rows, cols }) {
  const openRow = useOpenRow();
  const ref = useRef();
  const grab = useRef({ x: 0, y: 0 });
  const dnd = usePressDrag((x, y) => {
    const r = ref.current.getBoundingClientRect();
    return { x: Math.max(0, Math.round(x - r.left + ref.current.scrollLeft - grab.current.x)), y: Math.max(0, Math.round(y - r.top - grab.current.y)) };
  }, (id, p) => setView({ pos: { ...view.pos, [id]: [p.x, p.y] } }));
  const at = (r, i) => (dnd.drag?.id === r.id && dnd.drag.over ? [dnd.drag.over.x, dnd.drag.over.y]
    : view.pos?.[r.id] ?? [FB_GAP + (i % FB_COLS) * (FB_W + FB_GAP), FB_GAP + Math.floor(i / FB_COLS) * 130]);
  const placed = rows.map((r, i) => [r, at(r, i)]);
  const h = Math.max(320, ...placed.map(([, p]) => p[1] + 180));
  return (
    <div className="freeboard" ref={ref} style={{ height: h }}>
      {placed.map(([r, [x, y]]) => (
        <div key={r.id} className={`gcard fcard${dnd.drag?.id === r.id ? ' dragging' : ''}`} style={{ left: x, top: y, width: FB_W }}
          onPointerDown={(e) => { const b = e.currentTarget.getBoundingClientRect(); grab.current = { x: e.clientX - b.left, y: e.clientY - b.top }; dnd.start(e, r.id); }}
          onContextMenu={(e) => dnd.dragging() && e.preventDefault()} onClick={() => openRow(r.id)}>
          <div className="card-title"><span className="sb-icon">{objIcon(r)}</span>{r.title || <span className="muted">제목 없음</span>}</div>
          <div className="gprops"><CardProps row={r} cols={cols} view={view} /></div>
        </div>
      ))}
      {!rows.length && <div className="graph-empty muted">아직 항목이 없어요</div>}
    </div>
  );
}

function CalendarView({ view, setView, rows, cols, addRow, owner }) {
  const openRow = useOpenRow();
  const app = useApp();
  const { ctx } = app;
  const [month, setMonth] = useKept(`month:${view.id}`, () => M.today().slice(0, 7));
  const [drag, setDrag] = useState(null);
  const [sel, setSel] = useState(null); // 빈 칸을 여러 날 끌어 기간 일정 만들기: { a, b } = 시작점~지금 커서
  const selRef = useRef(null);
  const dcol = cols.find((c) => c.id === view.dateProp)
    ?? cols.find((c) => c.type === 'date')
    ?? cols.find((c) => ['formula', 'rollup'].includes(c.type) && M.kindOf(ctx, c, rows) === 'date')
    ?? cols.find((c) => c.type === 'created_time');
  if (!dcol) {
    return (
      <div className="db-empty">
        캘린더는 날짜 속성을 기준으로 보여줘요.
        {owner && <button className="btn-soft" onClick={() => { const r = M.addProperty(ctx, owner, 'date', '날짜'); app.save(r.objs); setView({ dateProp: r.prop.id }); }}>날짜 속성 추가</button>}
      </div>
    );
  }
  const [y, m] = month.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const start = M.addDays(M.ymd(first), -first.getDay());
  const days = Array.from({ length: 42 }, (_, i) => M.addDays(start, i));
  const end = days.at(-1);
  // 색: 첫 선택·다중 선택·상태 속성의 첫 값 옵션 색 (태그로 학교·종류를 구분)
  const ccol = cols.find((c) => ['select', 'multi_select', 'status'].includes(c.type));
  const colorOf = (r) => {
    const v = ccol && M.value(ctx, r, ccol);
    const name = Array.isArray(v) ? v[0] : v;
    return ccol?.options?.find((o) => o.name === name)?.color ?? 'default';
  };
  const spans = [];
  for (const r of rows) {
    const v = M.value(ctx, r, dcol);
    const s = M.dateStart(v)?.slice(0, 10);
    if (!s) continue;
    const e = (M.dateEnd(v) ?? s).slice(0, 10);
    if (e < start || s > end) continue;
    spans.push({ r, s, e: e < s ? s : e, color: colorOf(r) });
  }
  spans.sort((a, b) => a.s.localeCompare(b.s) || b.e.localeCompare(a.e)); // 먼저 시작·긴 것이 위 줄
  // 주마다 막대 조각을 나눠 빈 줄(lane)에 쌓음 — 여러 날 일정은 그 주 안에서 한 막대로 이어짐
  const weeks = Array.from({ length: 6 }, (_, w) => {
    const wd = days.slice(w * 7, w * 7 + 7);
    const lanes = []; // lanes[i] = 그 줄에서 이미 찬 마지막 열
    const bars = [];
    for (const sp of spans) {
      if (sp.e < wd[0] || sp.s > wd[6]) continue;
      const c0 = sp.s < wd[0] ? 0 : wd.indexOf(sp.s);
      const c1 = sp.e > wd[6] ? 6 : wd.indexOf(sp.e);
      let lane = lanes.findIndex((last) => last < c0);
      if (lane < 0) lane = lanes.length;
      lanes[lane] = c1;
      bars.push({ ...sp, c0, c1, lane, cutL: sp.s < wd[0], cutR: sp.e > wd[6] });
    }
    return { wd, bars, lanes: lanes.length };
  });
  const shift = (n) => setMonth(M.ymd(new Date(y, m - 1 + n, 1)).slice(0, 7));
  const movable = dcol.type === 'date';
  const drop = (day) => {
    if (!drag || !movable) return;
    const c = app.ctx; // 보드 drop과 같은 이유로 지금 것
    const r = c.byId.get(drag.id);
    const v = M.value(c, r, dcol);
    const s = M.dateStart(v);
    const diff = Math.round((M.parseDay(day) - M.parseDay(s)) / 864e5);
    const moved = typeof v === 'object' && v.end
      ? { start: M.addDays(s, diff) + s.slice(10), end: M.addDays(v.end, diff) + v.end.slice(10) }
      : M.addDays(s, diff) + s.slice(10);
    app.save(M.setValue(c, r, dcol, moved));
    setDrag(null);
  };
  // 빈 칸(그 칸 자체, 항목·+ 버튼이 아닌 곳)을 여러 날 끌면 그 기간으로 새 항목을 만듦
  const startSel = (d) => (e) => {
    if (!movable || e.target !== e.currentTarget) return;
    selRef.current = { a: d, b: d };
    setSel(selRef.current);
    const finish = () => {
      const cur = selRef.current;
      selRef.current = null;
      setSel(null);
      if (!cur || cur.a === cur.b) return; // 그냥 클릭(끌지 않음)은 아무 일도 안 함 — + 버튼이 하루짜리를 담당
      const [s, en] = cur.a < cur.b ? [cur.a, cur.b] : [cur.b, cur.a];
      addRow([[dcol, { start: s, end: en }]], { open: true });
    };
    addEventListener('mouseup', finish, { once: true });
  };
  const enterSel = (d) => () => { if (selRef.current) setSel(selRef.current = { ...selRef.current, b: d }); };
  const inSel = (d) => { if (!sel) return false; const [s, en] = sel.a < sel.b ? [sel.a, sel.b] : [sel.b, sel.a]; return d >= s && d <= en; };
  const t = M.today();
  return (
    <div className="cal">
      <div className="cal-head">
        <b>{y}년 {m}월</b>
        <span className="grow" />
        <span className="muted cal-prop">{dcol.name} 기준</span>
        <button className="icon-btn sm" onClick={() => shift(-1)} aria-label="이전 달">{I.chevL}</button>
        <button className="btn-text" onClick={() => setMonth(t.slice(0, 7))}>오늘</button>
        <button className="icon-btn sm" onClick={() => shift(1)} aria-label="다음 달">{I.chevR}</button>
      </div>
      <div className="cal-dows">
        {'일월화수목금토'.split('').map((d) => <div key={d} className="cal-dow">{d}</div>)}
      </div>
      {weeks.map(({ wd, bars, lanes }, w) => (
        <div key={w} className={`cal-week${drag ? ' dragging' : ''}`} style={{ '--lanes': Math.max(lanes, 1), '--lanes-even': Math.max(lanes + (lanes % 2), 2) }}>
          {wd.map((d, i) => (
            <div key={d} className={`cal-cell${d.slice(0, 7) !== month ? ' dim' : ''}${d === t ? ' today' : ''}${inSel(d) ? ' sel' : ''}`}
              style={{ gridColumn: i + 1 }}
              onDragOver={(e) => movable && e.preventDefault()} onDrop={() => drop(d)}
              onMouseDown={startSel(d)} onMouseEnter={enterSel(d)}>
              <div className="cal-day">
                {movable && <button className="cal-add" onClick={() => addRow([[dcol, d]], { open: true })} aria-label={`${d}에 추가`}>{I.plus}</button>}
                <span className="cal-num">{Number(d.slice(8))}</span>
              </div>
            </div>
          ))}
          {bars.map(({ r, c0, c1, lane, cutL, cutR, color }) => (
            <div key={r.id} className={`cal-item col-${color}${cutL ? ' cut-l' : ''}${cutR ? ' cut-r' : ''}`}
              style={{ gridColumn: `${c0 + 1} / ${c1 + 2}`, gridRow: lane + 2 }}
              title={r.title || '제목 없음'}
              draggable={movable} onDragStart={() => setDrag({ id: r.id })} onDragEnd={() => setDrag(null)} onClick={() => openRow(r.id)}>
              {r.icon && <span className="emoji"><Glyph icon={r.icon} /></span>}{r.title || '제목 없음'}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// ── 마인드맵 (트리 + 교차 연결) ─────────────────────────────
// 트리: 자기 자신을 가리키는 관계형 속성 값 = "하위 항목". 교차 연결: 다른(또는 같은) 자기참조 관계형 속성, 선택 사항.
// 레이아웃: 잎은 왼쪽부터 한 칸씩, 안 잎은 자식들 가운데. d3 등 라이브러리 없이 직접 계산(가볍게 유지).
function treeLayout(rows, childrenOf) {
  const pos = new Map();
  const visited = new Set();
  let cursor = 0;
  const place = (id, depth) => {
    if (visited.has(id)) return null;
    visited.add(id);
    const kids = childrenOf(id).filter((k) => !visited.has(k));
    let x;
    if (!kids.length) x = cursor++;
    else {
      const xs = kids.map((k) => place(k, depth + 1)).filter((v) => v != null);
      x = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : cursor++;
    }
    pos.set(id, { x, y: depth });
    return x;
  };
  const isChild = new Set(rows.flatMap((r) => childrenOf(r.id)));
  for (const r of rows) if (!isChild.has(r.id)) place(r.id, 0);
  for (const r of rows) if (!visited.has(r.id)) place(r.id, 0); // 고리 구조라 위에서 못 놓인 것도 마저 놓기
  return pos;
}

const MM_COL = 150, MM_ROW = 104;

function MindmapView({ view, setView, rows, cols, owner, db }) {
  const openRow = useOpenRow();
  const app = useApp();
  const { ctx } = app;
  const wrapRef = useRef();
  const [vp, setVp] = useState({ x: 0, y: 0, k: 1 });
  const drag = useRef(null);
  const relCols = cols.filter((c) => c.type === 'relation' && c.target === db.id);
  const treeCol = relCols.find((c) => c.id === view.treeProp) ?? relCols[0];
  const crossCol = relCols.find((c) => c.id === view.crossProp);

  const addTreeProp = () => {
    const { prop, objs } = M.addProperty(ctx, owner, 'relation', '하위 항목');
    const ctx2 = M.buildCtx(ctx.objs.map((o) => (o.id === objs[0].id ? objs[0] : o)));
    app.save(M.linkRelation(ctx2, objs[0], prop.id, objs[0].id));
    setView({ treeProp: prop.id });
  };

  if (!treeCol) {
    return (
      <div className="db-empty">
        마인드맵은 이 데이터베이스 항목끼리 상위·하위로 잇는 관계형 속성이 있어야 해요.
        {owner && <button className="btn-soft" onClick={addTreeProp}>하위 항목 속성 추가</button>}
      </div>
    );
  }

  const rowIds = new Set(rows.map((r) => r.id));
  const childrenOf = (id) => M.relIds(ctx, M.value(ctx, ctx.byId.get(id), treeCol)).filter((k) => rowIds.has(k));
  const crossOf = (id) => (crossCol ? M.relIds(ctx, M.value(ctx, ctx.byId.get(id), crossCol)).filter((k) => rowIds.has(k)) : []);
  const pos = treeLayout(rows, childrenOf);
  const nodes = rows.filter((r) => pos.has(r.id)).map((r) => ({ id: r.id, title: r.title || '제목 없음', icon: r.icon, x: pos.get(r.id).x * MM_COL, y: pos.get(r.id).y * MM_ROW }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = rows.flatMap((r) => childrenOf(r.id).filter((k) => byId.has(k)).map((k) => ({ s: r.id, t: k })));
  const crossEdges = rows.flatMap((r) => crossOf(r.id).filter((k) => byId.has(k)).map((k) => ({ s: r.id, t: k })));

  // 처음 그릴 때(또는 구조가 바뀔 때) 전체가 보이게 맞춤
  const sig = nodes.map((n) => `${n.id}:${n.x}:${n.y}`).join();
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || !nodes.length) return;
    const W0 = el.clientWidth, H0 = el.clientHeight;
    const xs = nodes.map((n) => n.x), ys = nodes.map((n) => n.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const k = Math.min(1.2, W0 / (maxX - minX + 180), H0 / (maxY - minY + 100)) || 1;
    setVp({ k, x: W0 / 2 - ((minX + maxX) / 2) * k, y: 50 * k - minY * k });
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps

  const onWheel = (e) => {
    e.preventDefault();
    const r = wrapRef.current.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    setVp((v) => {
      const k = Math.min(2.5, Math.max(0.2, v.k * Math.exp(-e.deltaY * 0.0015)));
      const wx = (px - v.x) / v.k, wy = (py - v.y) / v.k;
      return { k, x: px - wx * k, y: py - wy * k };
    });
  };
  const onDown = (e) => {
    if (e.target !== e.currentTarget) return; // 노드가 아니라 빈 곳을 끌 때만 화면 이동
    drag.current = { x: e.clientX, y: e.clientY, v0: vp };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e) => { if (drag.current) { const { x, y, v0 } = drag.current; setVp({ ...v0, x: v0.x + (e.clientX - x), y: v0.y + (e.clientY - y) }); } };
  const onUp = () => { drag.current = null; };

  return (
    <div className="mindmap-wrap" ref={wrapRef} onWheel={onWheel}>
      <svg onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onUp}>
        <g transform={`translate(${vp.x},${vp.y}) scale(${vp.k})`}>
          {crossEdges.map((e, i) => (
            <line key={`x${i}`} className="mm-edge cross" x1={byId.get(e.s).x} y1={byId.get(e.s).y} x2={byId.get(e.t).x} y2={byId.get(e.t).y} />
          ))}
          {edges.map((e, i) => (
            <line key={`t${i}`} className="mm-edge" x1={byId.get(e.s).x} y1={byId.get(e.s).y} x2={byId.get(e.t).x} y2={byId.get(e.t).y} />
          ))}
          {nodes.map((n) => (
            <g key={n.id} className="mm-node" transform={`translate(${n.x},${n.y})`} onClick={() => openRow(n.id)}>
              <rect x={-58} y={-16} width={116} height={32} rx={8} />
              <text x={0} y={1} textAnchor="middle" dominantBaseline="middle">{iconText(n.icon) ? `${n.icon} ` : ''}{n.title.length > 14 ? `${n.title.slice(0, 13)}…` : n.title}</text>
            </g>
          ))}
        </g>
      </svg>
      {!nodes.length && <div className="graph-empty muted">아직 항목이 없어요</div>}
    </div>
  );
}

function ListView({ view, rows, cols, addRow, groupCol, editing, setEditing, fresh }) {
  const openRow = useOpenRow();
  const app = useApp();
  const lstRef = useRef();
  const [rowMenu, setRowMenu] = useState(null);
  const sorted = (view.sorts ?? []).length > 0;
  // 표와 같은 ⋮⋮: 끌어서(태블릿은 길게 눌러) 순서 바꾸기 · 누르면 메뉴
  const rowDnd = usePressDrag((x, y, id) => {
    const el = document.elementFromPoint(x, y)?.closest('[data-row-id]');
    return el && lstRef.current?.contains(el) && el.dataset.rowId !== id ? { id: el.dataset.rowId, pos: firstHalf(el, x, y) ? 'before' : 'after' } : null;
  }, (id, over) => moveRow(app, id, over.id, over.pos));
  const dragRow = rowDnd.drag;
  const line = (r) => (
    <div key={r.id} data-row-id={r.id} className={`lst-row${dragRow?.over?.id === r.id ? ` drop-${dragRow.over.pos}` : dragRow?.id === r.id ? ' dragging' : ''}`} onClick={() => editing !== r.id && openRow(r.id)}>
      <span className="row-handle">
        <button className="icon-btn sm drag-dots" aria-label="항목 메뉴·끌어서 옮기기"
          title={sorted ? '정렬이 켜져 있으면 끌어서 순서를 바꿀 수 없어요 (누르면 메뉴)' : '끌어서(태블릿은 길게 눌러) 순서 바꾸기 · 누르면 메뉴'}
          onPointerDown={sorted ? undefined : (e) => rowDnd.start(e, r.id)} onContextMenu={(e) => e.preventDefault()}
          onClick={(e) => { e.stopPropagation(); setRowMenu({ row: r, anchor: e.currentTarget }); }}>{I.dots}</button>
      </span>
      {editing === r.id
        ? <span onClick={(e) => e.stopPropagation()} className="grow"><TitleCell row={r} editing={editing} setEditing={setEditing} /></span>
        : <><span className="sb-icon">{objIcon(r)}</span><span className="lst-title">{r.title || <span className="muted">제목 없음</span>}</span></>}
      <span className="lst-props"><CardProps row={r} cols={cols} view={view} /></span>
    </div>
  );
  const groups = groupCol ? M.groupsOf(app.ctx, rows, groupCol) : null;
  const [lim, more] = useMore(view.pageSize || PAGE);
  const lines = (list, key) => (
    <>
      {cut(list, lim(key), fresh).map(line)}
      {list.length > lim(key) && <button className="db-new-row" onClick={() => more(key)}>{I.chevD}<span>더 보기 ({list.length - lim(key)}개 남음)</span></button>}
    </>
  );
  return (
    <div className="lst" ref={lstRef}>
      {groups
        ? groups.map((g) => (
          <div key={String(g.key)} className="lst-group">
            <div className="grp-row"><GroupLabel g={g} col={groupCol} /><span className="count">{g.rows.length}</span></div>
            {lines(g.rows, String(g.key))}
          </div>
        ))
        : lines(rows, ALL)}
      <button className="db-new-row" onClick={() => addRow()} title="새로 만들기" aria-label="새로 만들기">{I.plus}</button>
      {rowMenu && <RowMenu row={rowMenu.row} anchor={rowMenu.anchor} onClose={() => setRowMenu(null)} onDup={() => dupRows(app, [rowMenu.row.id])} />}
    </div>
  );
}

// ── 보기 설정 ────────────────────────────────────────────
function ViewMenu({ anchor, onClose, view, setView, cols, rows, views, setViews, setActiveId, db }) {
  const { ctx } = useApp();
  const dateCols = cols.filter((c) => ['date', 'created_time', 'updated_time'].includes(c.type) || (['formula', 'rollup'].includes(c.type) && M.kindOf(ctx, c, rows) === 'date'));
  const relCols = cols.filter((c) => c.type === 'relation' && c.target === db.id);
  return (
    <Popover anchor={anchor} onClose={onClose} width={300}>
      <div className="pop-row"><span className="mi-icon">{VIEW_ICON[view.type]}</span><CommitInput className="inp grow" value={view.name} onCommit={(name) => name.trim() && setView({ name: name.trim() })} aria-label="보기 이름" /></div>
      <div className="pop-label">보기 종류</div>
      <div className="seg">
        {Object.entries(M.VIEW_TYPES).map(([t, l]) => (
          <button key={t} className={view.type === t ? 'on' : ''} onClick={() => setView({ type: t, ...(view.name === M.VIEW_TYPES[view.type] ? { name: l } : {}) })}>{VIEW_ICON[t]}<span>{l}</span></button>
        ))}
      </div>
      {view.type === 'board' && (
        <label className="pop-field"><span>묶는 기준</span>
          <select value={view.groupBy ?? ''} onChange={(e) => setView({ groupBy: e.target.value || undefined })}>
            <option value="">자동 (상태·선택)</option>
            {cols.filter((c) => c.type !== 'title' && c.type !== 'files').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      )}
      {view.type === 'calendar' && (
        <label className="pop-field"><span>날짜 기준</span>
          <select value={view.dateProp ?? ''} onChange={(e) => setView({ dateProp: e.target.value || undefined })}>
            <option value="">자동</option>
            {dateCols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      )}
      <label className="pop-field"><span>무작위 순서</span>
        <select value={view.shuffle ?? ''} onChange={(e) => setView({ shuffle: e.target.value || undefined })}>
          <option value="">끄기</option>
          {Object.entries(INTERVALS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </label>
      {view.shuffle && <div className="pop-field"><span /><button className="btn-soft" onClick={() => setView({ seed: M.sid() })}>지금 다시 섞기</button></div>}
      <label className="chk"><input type="checkbox" checked={view.topN > 0} onChange={(e) => setView({ topN: e.target.checked ? 10 : undefined })} />{view.shuffle ? '무작위로 N개만 보기' : '정렬 순서대로 상위 N개만 보기'}</label>
      {view.topN > 0 && (
        <label className="pop-field"><span>보여줄 개수</span>
          <CommitInput type="number" min="1" inputMode="numeric" className="inp" value={String(view.topN)} onCommit={(x) => setView({ topN: Math.max(1, Math.floor(Number(x)) || 1) })} />
        </label>
      )}
      {view.type === 'mindmap' && (
        <>
          <label className="pop-field"><span>트리(상위→하위) 속성</span>
            <select value={view.treeProp ?? ''} onChange={(e) => setView({ treeProp: e.target.value || undefined })}>
              <option value="">자동 (첫 번째)</option>
              {relCols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="pop-field"><span>교차 연결 속성</span>
            <select value={view.crossProp ?? ''} onChange={(e) => setView({ crossProp: e.target.value || undefined })}>
              <option value="">없음</option>
              {relCols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        </>
      )}
      <div className="pop-sep" />
      <div className="pop-label">레이아웃</div>
      <label className="chk"><input type="checkbox" checked={view.showTitle !== false} onChange={(e) => setView({ showTitle: e.target.checked ? undefined : false })} />데이터베이스 제목 표시 (페이지 안 표)</label>
      {view.type === 'table' && <label className="chk"><input type="checkbox" checked={view.vlines !== false} onChange={(e) => setView({ vlines: e.target.checked ? undefined : false })} />세로선 표시</label>}
      <label className="chk"><input type="checkbox" checked={view.icons !== false} onChange={(e) => setView({ icons: e.target.checked ? undefined : false })} />페이지 아이콘 표시</label>
      {/* 표는 기본이 줄바꿈(끄면 false → 칸마다 한 줄), 다른 보기는 기본이 한 줄(켜면 true). 기본값과 같으면 저장하지 않음 */}
      <label className="chk"><input type="checkbox" checked={view.wrap ?? view.type === 'table'} onChange={(e) => setView({ wrap: e.target.checked === (view.type === 'table') ? undefined : e.target.checked })} />모든 콘텐츠 줄바꿈</label>
      <label className="pop-field"><span>페이지 보기 선택</span>
        <select value={view.openMode ?? 'full'} onChange={(e) => setView({ openMode: e.target.value === 'full' ? undefined : e.target.value })}>
          {Object.entries(OPEN_MODES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </label>
      <label className="pop-field"><span>처음 불러오기</span>
        <select value={view.pageSize ?? PAGE} onChange={(e) => setView({ pageSize: Number(e.target.value) === PAGE ? undefined : Number(e.target.value) })}>
          {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}개</option>)}
        </select>
      </label>
      {view.type === 'gallery' && (
        <>
          <label className="pop-field"><span>카드 미리보기</span>
            <select value={view.cover ?? 'auto'} onChange={(e) => setView({ cover: e.target.value })}>
              <option value="none">카드 사용 안함</option><option value="auto">자동</option><option value="page">페이지 커버</option><option value="content">페이지 콘텐츠</option>
              {cols.filter((c) => c.type === 'files').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="pop-field"><span>카드 크기</span>
            <select value={view.cardSize ?? 'm'} onChange={(e) => setView({ cardSize: e.target.value === 'm' ? undefined : e.target.value })}>
              <option value="s">작게</option><option value="m">보통</option><option value="l">크게</option>
            </select>
          </label>
        </>
      )}
      <div className="pop-sep" />
      <MenuItem icon={I.plus} label="보기 복제" onClick={() => { const nv = { ...M.viewSettings(structuredClone(view)), id: M.uid(), name: `${view.name} 복사본` }; setViews([...views, nv]); setActiveId(nv.id); onClose(); }} />
      {views.length > 1 && <MenuItem icon={I.trash} danger label="보기 삭제" onClick={async () => { if (await ask({ title: `'${view.name}' 보기를 삭제할까요?`, body: '데이터는 그대로예요.', ok: '삭제', danger: true })) { setViews(views.filter((v) => v.id !== view.id)); onClose(); } }} />}
    </Popover>
  );
}

function FilterValue({ f, col, kind, set, host }) {
  const { ctx } = useApp();
  if (['empty', 'not_empty', 'checked', 'unchecked'].includes(f.op) || kind === 'checkbox' || kind === 'files') return null;
  if (kind === 'date') {
    const custom = f.value && !M.DATE_REL[f.value];
    return (
      <>
        <select value={custom ? 'custom' : f.value ?? ''} onChange={(e) => set(e.target.value === 'custom' ? M.today() : e.target.value)}>
          <option value="">선택…</option>
          {Object.entries(M.DATE_REL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          <option value="custom">특정 날짜</option>
        </select>
        {custom && <input type="date" value={f.value} onChange={(e) => set(e.target.value)} />}
      </>
    );
  }
  if (kind === 'status' && (f.op === 'group' || f.op === 'not_group')) {
    return <select value={f.value ?? ''} onChange={(e) => set(e.target.value)}><option value="">선택…</option>{(col.groups ?? []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>;
  }
  if (['select', 'status', 'multi'].includes(kind)) {
    return <select value={f.value ?? ''} onChange={(e) => set(e.target.value)}><option value="">선택…</option>{(col.options ?? []).map((o) => <option key={o.name} value={o.name}>{o.name}</option>)}</select>;
  }
  if (kind === 'relation') {
    const rows = ctx.kids(col.target).filter((o) => o.kind === 'page');
    return (
      <select value={f.value ?? ''} onChange={(e) => set(e.target.value)}>
        <option value="">선택…</option>
        <option value="@this">📍 현재 페이지{host ? '' : ' (페이지 안에서만)'}</option>
        {rows.map((r) => <option key={r.id} value={r.id}>{r.title || '제목 없음'}</option>)}
      </select>
    );
  }
  return <CommitInput className="inp" type={kind === 'number' ? 'number' : 'text'} value={f.value ?? ''} onCommit={set} placeholder="값" />;
}

function FilterPanel({ anchor, onClose, view, setView, cols, rows, host }) {
  const { ctx } = useApp();
  const fs = view.filters ?? [];
  const upd = (i, patch) => setView({ filters: fs.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  const firstOp = (col) => Object.keys(M.OPS[M.kindOf(ctx, col, rows)])[0];
  return (
    <Popover anchor={anchor} onClose={onClose} width={440}>
      {fs.length > 1 && (
        <label className="pop-field"><span>조건 결합</span>
          <select value={view.filterMode ?? 'and'} onChange={(e) => setView({ filterMode: e.target.value })}>
            <option value="and">모든 조건 만족 (그리고)</option><option value="or">하나라도 만족 (또는)</option>
          </select>
        </label>
      )}
      {fs.map((f, i) => {
        const col = cols.find((c) => c.id === f.prop);
        const kind = col ? M.kindOf(ctx, col, rows) : 'text';
        return (
          <div key={i} className="filter-row">
            <select value={f.prop} onChange={(e) => { const c = cols.find((x) => x.id === e.target.value); upd(i, { prop: c.id, op: firstOp(c), value: undefined }); }}>
              {cols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select value={f.op} onChange={(e) => upd(i, { op: e.target.value })}>
              {Object.entries(M.OPS[kind]).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
            {col && <FilterValue f={f} col={col} kind={kind} set={(v) => upd(i, { value: v })} host={host} />}
            <button className="icon-btn sm" onClick={() => setView({ filters: fs.filter((_, j) => j !== i) })} aria-label="필터 삭제">{I.x}</button>
          </div>
        );
      })}
      {!fs.length && <div className="pop-note">조건에 맞는 항목만 보여줘요. 예: 상태가 완료가 아님, 마감일이 이번 주</div>}
      <MenuItem icon={I.plus} label="필터 추가" onClick={() => setView({ filters: [...fs, { prop: cols[0].id, op: firstOp(cols[0]) }] })} />
    </Popover>
  );
}

function SortPanel({ anchor, onClose, view, setView, cols }) {
  const ss = view.sorts ?? [];
  const upd = (i, patch) => setView({ sorts: ss.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const dnd = useListDrag((a, b, after) => setView({ sorts: M.moveItem(ss, a, b, after) })); // 위에 있는 정렬이 먼저
  return (
    <Popover anchor={anchor} onClose={onClose} width={340}>
      <div ref={dnd.ref}>
        {ss.map((s, i) => (
          <div key={i} data-i={i} className={`filter-row${dnd.cls(i)}`}>
            {ss.length > 1 && <Grip dnd={dnd} i={i} n={ss.length} />}
            <select value={s.prop} onChange={(e) => upd(i, { prop: e.target.value })}>{cols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            <select value={s.dir} onChange={(e) => upd(i, { dir: e.target.value })}><option value="asc">오름차순</option><option value="desc">내림차순</option></select>
            <button className="icon-btn sm" onClick={() => setView({ sorts: ss.filter((_, j) => j !== i) })} aria-label="정렬 삭제">{I.x}</button>
          </div>
        ))}
      </div>
      {!ss.length && <div className="pop-note">정렬이 없으면 만든 순서대로 보여줘요.</div>}
      <MenuItem icon={I.plus} label="정렬 추가" onClick={() => setView({ sorts: [...ss, { prop: cols[0].id, dir: 'asc' }] })} />
    </Popover>
  );
}

// 통합 데이터베이스: 어떤 DB의 항목을 자동으로 모을지
function SourcesPanel({ anchor, onClose, db }) {
  const app = useApp();
  const src = db.schema.sources;
  const dbs = app.ctx.objs.filter((o) => o.kind === 'database' && !o.schema?.sources);
  const set = (sources) => { const d = app.get(db.id); app.save([{ ...d, schema: { ...d.schema, sources } }]); };
  return (
    <Popover anchor={anchor} onClose={onClose} width={300}>
      <div className="pop-label">자동으로 모을 대상</div>
      <label className="chk"><input type="checkbox" checked={src === 'all'} onChange={(e) => set(e.target.checked ? 'all' : [])} />모든 페이지 + 모든 데이터베이스 항목</label>
      {src !== 'all' && dbs.map((d) => (
        <label key={d.id} className="chk">
          <input type="checkbox" checked={src.includes(d.id)} onChange={(e) => set(e.target.checked ? [...src, d.id] : src.filter((x) => x !== d.id))} />
          {d.title || '제목 없음'}
        </label>
      ))}
      <div className="pop-note">여기 체크한 곳에 항목을 만들기만 하면 이 표에 자동으로 나타나요. 같은 이름의 속성은 한 열로 합쳐져요.</div>
    </Popover>
  );
}
