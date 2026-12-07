// 속성 값 표시·편집, 속성 설정 메뉴
import { useEffect, useMemo, useRef, useState } from 'react';
import * as M from './model.js';
import { useApp, Popover, usePop, Pill, I, CommitInput, MenuItem, objIcon, ask, useListDrag, Grip } from './ui.jsx';

export const fmtDay = (s) => {
  if (!s) return '';
  if (s === '@today') return '생성한 날짜';
  const d = M.parseDay(s);
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.${s.length > 10 ? ` ${s.slice(11, 16)}` : ''}`;
};
const isImage = (url = '') => /\.(png|jpe?g|gif|webp|svg|avif)(\?|$)/i.test(url);

function NumberView({ n, prop }) {
  if (typeof n !== 'number' || Number.isNaN(n)) return null;
  if (prop.display === 'bar') {
    const pct = Math.max(0, Math.min(100, (n / (Number(prop.max) || 100)) * 100));
    return <span className="bar"><span className="bar-track"><span className="bar-fill" style={{ width: `${pct}%` }} /></span><span className="bar-num">{M.formatNumber(n, prop)}</span></span>;
  }
  return <span className="v-num">{M.formatNumber(n, prop)}</span>;
}

export function ValueView({ row, col, compact }) {
  const { ctx, open } = useApp();
  const prop = M.rowProp(ctx, row, col);
  const v = M.value(ctx, row, col);
  if (M.isEmpty(v) && prop.type !== 'checkbox') return null;
  const optColor = (name) => prop.options?.find((o) => o.name === name)?.color;
  switch (prop.type) {
    case 'title': return <span className="v-title">{v}</span>;
    case 'checkbox': return <span className={`cbx${v ? ' on' : ''}`}>{v && I.check}</span>;
    case 'select': case 'status': return <Pill name={v} color={optColor(v)} />;
    case 'multi_select': return <span className="pills">{(Array.isArray(v) ? v : [v]).map((x) => <Pill key={x} name={x} color={optColor(x)} />)}</span>;
    case 'date': return v === '@today' ? <span className="muted">생성한 날짜</span> : <span>{fmtDay(M.dateStart(v))}{M.dateEnd(v) !== M.dateStart(v) && <> → {fmtDay(M.dateEnd(v))}</>}</span>;
    case 'relation': return (
      <span className="pills">
        {M.relIds(ctx, v).map((id) => {
          const o = ctx.byId.get(id);
          return <button key={id} className="rel-link" onClick={(e) => { e.stopPropagation(); open(id); }}><span className="sb-icon">{objIcon(o)}</span>{o.title || '제목 없음'}</button>;
        })}
      </span>
    );
    case 'url': return <a className="v-link" href={v} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{v}</a>;
    case 'email': return <a className="v-link" href={`mailto:${v}`} onClick={(e) => e.stopPropagation()}>{v}</a>;
    case 'phone': return <a className="v-link" href={`tel:${v}`} onClick={(e) => e.stopPropagation()}>{v}</a>;
    case 'files': return (
      <span className="pills">
        {v.map((f) => (isImage(f.url) && !compact
          ? <img key={f.url} className="thumb" src={f.url} alt={f.name} />
          : <a key={f.url} className="file-link" href={f.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{f.name}</a>))}
      </span>
    );
    case 'number': return <NumberView n={Number(v)} prop={prop} />;
    case 'rollup':
      if (Array.isArray(v)) return <span className="pills">{v.map((x, i) => <Pill key={i} name={x} />)}</span>;
      return M.rollupKind(prop.fn) === 'date' ? <span>{fmtDay(v)}</span> : <NumberView n={v} prop={prop} />;
    case 'formula':
      if (typeof v === 'boolean') return <span className={`cbx${v ? ' on' : ''}`}>{v && I.check}</span>;
      if (typeof v === 'number') return <NumberView n={v} prop={prop} />;
      if (typeof v === 'string' && v.startsWith('#')) return <span className="v-err">{v}</span>;
      if (typeof v === 'string' && M.DATE_RE.test(v)) return <span>{fmtDay(v)}</span>;
      return <span className="v-text">{Array.isArray(v) ? v.join(', ') : String(v)}</span>;
    default: return <span className="v-text">{M.toText(ctx, v, prop)}</span>;
  }
}

// 클릭하면 편집 창이 뜨는 칸
export function Cell({ row, col, className = '', placeholder }) {
  const app = useApp();
  const [anchor, openPop, closePop] = usePop();
  const prop = M.rowProp(app.ctx, row, col);
  const ro = M.COMPUTED.has(prop.type) || !M.owns(app.ctx, row, col);
  const onClick = (e) => {
    if (ro) return;
    e.stopPropagation();
    // row는 그릴 때 받은 사본: 페이지 속성 칸(PropsPanel)은 본문만 바뀌면 다시 안 그려서 본문이 옛것 → 그대로 저장하면 쓰던 글이 되돌아감
    if (prop.type === 'checkbox') { const r = app.get(row.id) ?? row; app.save(M.setValue(app.ctx, r, col, !M.value(app.ctx, r, col))); }
    else openPop(e);
  };
  const empty = M.isEmpty(M.value(app.ctx, row, col)) && prop.type !== 'checkbox';
  return (
    <div className={`cell ${className}${ro ? ' ro' : ''}`} onClick={onClick} role={ro ? undefined : 'button'} tabIndex={ro ? -1 : 0} data-nav
      onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && onClick(e)}>
      <ValueView row={row} col={col} />
      {empty && placeholder && <span className="muted">{placeholder}</span>}
      {anchor && (
        <Popover anchor={anchor} onClose={closePop} width={['relation', 'files', 'status', 'select', 'multi_select'].includes(prop.type) ? 320 : 280}>
          <ValueEditor row={row} col={col} onClose={closePop} />
        </Popover>
      )}
    </div>
  );
}

export function ValueEditor({ row: row0, col, onClose }) {
  const app = useApp();
  const { ctx } = app;
  const row = ctx.byId.get(row0.id) ?? row0;
  const prop = M.rowProp(ctx, row, col);
  const v = M.value(ctx, row, col);
  const set = (val) => app.save(M.setValue(app.ctx, app.get(row.id) ?? row, col, val));
  switch (prop.type) {
    case 'title': case 'text':
      return <CommitInput autoFocus multiline={prop.type === 'text'} rows={3} className="ed-text" value={v ?? ''} onCommit={set} placeholder="값 입력" />;
    case 'url': case 'email': case 'phone':
      return <CommitInput autoFocus type={prop.type === 'phone' ? 'tel' : prop.type} className="ed-text" value={v ?? ''} onCommit={(x) => set(x.trim())} placeholder={prop.type === 'url' ? 'https://' : ''} />;
    case 'number':
      return <CommitInput autoFocus type="number" inputMode="decimal" className="ed-text" value={v ?? ''} onCommit={(x) => set(x === '' ? undefined : Number(x))} />;
    case 'select': case 'status': case 'multi_select':
      return <OptionPicker row={row} col={col} prop={prop} v={v} onClose={onClose} />;
    case 'date':
      return <DateEditor v={v} prop={prop} set={set} template={row.kind === 'template'} />;
    case 'relation':
      return <RelationPicker row={row} col={col} prop={prop} v={v} />;
    case 'files':
      return <FilesEditor v={v ?? []} set={set} />;
    default:
      return <div className="pop-note">자동으로 계산되는 값이에요.</div>;
  }
}

function OptionPicker({ row, col, prop, v, onClose }) {
  const app = useApp();
  const [q, setQ] = useState('');
  const multi = prop.type === 'multi_select';
  const cur = multi ? (Array.isArray(v) ? v : v ? [v] : []) : v;
  const opts = prop.options ?? [];
  const shown = opts.filter((o) => o.name.toLowerCase().includes(q.trim().toLowerCase()));
  const exact = opts.find((o) => o.name === q.trim());

  const choose = (name) => {
    const r = app.get(row.id) ?? row;
    if (multi) app.save(M.setValue(app.ctx, r, col, cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name]));
    else { app.save(M.setValue(app.ctx, r, col, cur === name ? undefined : name)); onClose(); }
  };
  const create = () => {
    const name = q.trim();
    if (!name) return;
    if (exact) { choose(name); setQ(''); return; }
    const db = M.dbOf(app.ctx, row);
    if (!db) return;
    const opt = { name, color: M.COLORS[(opts.length % 9) + 1], ...(prop.type === 'status' ? { group: 'todo' } : {}) };
    const dbNext = { ...db, schema: { ...db.schema, properties: M.propsOf(db).map((p) => (p.id === prop.id ? { ...p, options: [...opts, opt] } : p)) } };
    app.save([dbNext, M.withVal(app.get(row.id) ?? row, prop, multi ? [...cur, name] : name)]);
    setQ('');
    if (!multi) onClose();
  };
  const item = (o) => (
    <button key={o.name} className={`mi opt${(multi ? cur.includes(o.name) : cur === o.name) ? ' active' : ''}`} onClick={() => choose(o.name)}>
      <Pill name={o.name} color={o.color} />
      {(multi ? cur.includes(o.name) : cur === o.name) && <span className="mi-hint">{I.check}</span>}
    </button>
  );
  return (
    <div className="ed-opts">
      <div className="pop-row wrap">
        {multi && cur.map((x) => <Pill key={x} name={x} color={opts.find((o) => o.name === x)?.color} onRemove={() => choose(x)} />)}
        <input autoFocus className="inp" value={q} onChange={(e) => setQ(e.target.value)} placeholder="옵션 검색 또는 새로 만들기"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); if (q.trim()) create(); else if (shown[0]) choose(shown[0].name); } }} />
      </div>
      <div className="opt-list">
        {prop.type === 'status'
          ? (prop.groups ?? []).map((g) => {
            const list = shown.filter((o) => (o.group ?? 'todo') === g.id);
            return list.length ? <div key={g.id}><div className="pop-label">{g.name}</div>{list.map(item)}</div> : null;
          })
          : shown.map(item)}
        {q.trim() && !exact && <button className="mi" onClick={create}><span className="mi-icon">{I.plus}</span><span className="mi-label">'{q.trim()}' 옵션 만들기</span></button>}
        {!opts.length && !q && <div className="pop-note">입력해서 첫 옵션을 만드세요.</div>}
      </div>
    </div>
  );
}

function DateEditor({ v, prop, set, template }) {
  const start = M.dateStart(v) ?? '';
  const end = (v && typeof v === 'object' && v.end) || '';
  const [hasEnd, setHasEnd] = useState(!!end);
  const type = prop.includeTime ? 'datetime-local' : 'date';
  const cut = (s) => (s ? s.slice(0, prop.includeTime ? 16 : 10) : '');
  const mk = (s, e) => (!s ? undefined : e ? { start: s, end: e < s ? s : e } : s);
  return (
    <div className="ed-date">
      {template && (
        <label className="chk"><input type="checkbox" checked={v === '@today'} onChange={(e) => set(e.target.checked ? '@today' : undefined)} />새 항목을 만든 날짜로 자동 채우기</label>
      )}
      {v !== '@today' && (
        <>
          <label className="pop-field"><span>{hasEnd ? '시작' : '날짜'}</span><input type={type} value={cut(start)} onChange={(e) => set(mk(e.target.value, hasEnd ? end || e.target.value : ''))} /></label>
          {hasEnd && <label className="pop-field"><span>종료</span><input type={type} value={cut(end)} min={cut(start)} onChange={(e) => set(mk(start || e.target.value, e.target.value))} /></label>}
          <label className="chk"><input type="checkbox" checked={hasEnd} onChange={(e) => { setHasEnd(e.target.checked); set(mk(start, e.target.checked ? start : '')); }} />종료일 (기간)</label>
          <div className="pop-row">
            <button className="btn-text" onClick={() => set(mk(M.today(), hasEnd ? end : ''))}>오늘</button>
            <button className="btn-text" onClick={() => set(undefined)}>지우기</button>
          </div>
        </>
      )}
    </div>
  );
}

function RelationPicker({ row, col, prop, v }) {
  const app = useApp();
  const { ctx } = app;
  const [q, setQ] = useState('');
  const tdb = ctx.byId.get(prop.target);
  if (!tdb) return <div className="pop-note">연결할 데이터베이스가 정해지지 않았어요. 속성 이름을 눌러 설정에서 고르세요.</div>;
  const cur = M.relIds(ctx, v);
  const rows = ctx.kids(tdb.id).filter((o) => o.kind === 'page' && o.id !== row.id);
  const shown = rows.filter((r) => (r.title || '제목 없음').toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => cur.includes(b.id) - cur.includes(a.id)).slice(0, 60);
  const toggle = (id) => app.save(M.setValue(app.ctx, app.get(row.id) ?? row, col, cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const create = () => {
    const n = { id: M.uid(), kind: 'page', parent: tdb.id, title: q.trim(), props: {}, fullWidth: true };
    const c2 = M.buildCtx([...app.ctx.objs, n]);
    app.save([n, ...M.setValue(c2, app.get(row.id) ?? row, col, [...cur, n.id])]);
    setQ('');
  };
  return (
    <div className="ed-rel">
      <div className="pop-label">{tdb.title || '제목 없음'}에서 연결</div>
      <input autoFocus className="inp" value={q} onChange={(e) => setQ(e.target.value)} placeholder="검색 또는 새 항목 이름"
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && q.trim()) { e.preventDefault(); shown[0] && shown[0].title === q.trim() ? toggle(shown[0].id) : create(); } }} />
      <div className="opt-list">
        {shown.map((r) => (
          <button key={r.id} className={`mi${cur.includes(r.id) ? ' active' : ''}`} onClick={() => toggle(r.id)}>
            <span className="mi-icon">{objIcon(r)}</span><span className="mi-label">{r.title || '제목 없음'}</span>
            {cur.includes(r.id) && <span className="mi-hint">{I.check}</span>}
          </button>
        ))}
        {q.trim() && <button className="mi" onClick={create}><span className="mi-icon">{I.plus}</span><span className="mi-label">'{q.trim()}' 새로 만들어 연결</span></button>}
        {!rows.length && !q && <div className="pop-note">아직 항목이 없어요. 이름을 입력해 만들 수 있어요.</div>}
      </div>
    </div>
  );
}

function FilesEditor({ v, set }) {
  const app = useApp();
  const [err, setErr] = useState('');
  const onFiles = async (e) => {
    setErr('');
    try {
      const up = [];
      for (const f of e.target.files) up.push(await app.upload(f));
      set([...v, ...up.map((u) => ({ name: u.name, url: u.url }))]);
    } catch (x) { setErr(x.message); }
    e.target.value = '';
  };
  return (
    <div className="ed-files">
      {v.map((f) => (
        <div key={f.url} className="pop-row">
          {isImage(f.url) ? <img className="thumb" src={f.url} alt="" /> : <span className="sb-icon">{I.page}</span>}
          <a className="grow v-link" href={f.url} target="_blank" rel="noreferrer">{f.name}</a>
          <button className="icon-btn sm" onClick={() => set(v.filter((x) => x.url !== f.url))} aria-label="빼기">{I.x}</button>
        </div>
      ))}
      <label className="btn-soft">파일 올리기<input type="file" multiple hidden onChange={onFiles} /></label>
      <CommitInput clear className="inp" placeholder="또는 링크 붙여넣기 후 Enter" value="" onCommit={(url) => url.trim() && set([...v, { name: url.trim().split('/').pop() || url, url: url.trim() }])} />
      {err && <div className="v-err">{err}</div>}
    </div>
  );
}

// ── 속성 설정 메뉴 ───────────────────────────────────────
function Field({ label, children }) {
  return <label className="pop-field"><span>{label}</span>{children}</label>;
}

const PAGE_SHOW = [['', '항상 표시'], ['empty', '비어 있을 때 숨기기'], ['hide', '항상 숨기기']];
export function PropertyMenu({ dbId, col, anchor, onClose, view, setView, onPage }) {
  const app = useApp();
  const { ctx } = app;
  const db = ctx.byId.get(dbId);
  const prop = M.propsOf(db).find((p) => p.id === col.id);
  const upd = (patch) => app.save(M.updateProperty(app.ctx, app.get(dbId), prop.id, patch));
  return (
    <Popover anchor={anchor} onClose={onClose} width={320}>
      {prop ? (
        <>
          <div className="pop-row">
            <span className="type-ico">{M.TYPES[prop.type]?.icon}</span>
            <CommitInput className="inp grow" value={prop.name} onCommit={(name) => name.trim() && upd({ name: name.trim() })} aria-label="속성 이름" />
          </div>
          {prop.type !== 'title' && (
            <Field label="유형">
              <select value={prop.type} onChange={(e) => upd({ type: e.target.value })}>
                {M.ADDABLE.map((t) => <option key={t} value={t}>{M.TYPES[t].icon}  {M.TYPES[t].label}</option>)}
              </select>
            </Field>
          )}
          <PropConfig db={db} prop={prop} upd={upd} />
          {onPage && prop.type !== 'title' && (
            <>
              <div className="pop-sep" />
              <div className="pop-label">페이지에서 속성 표시</div>
              {PAGE_SHOW.map(([k, l]) => <MenuItem key={k} label={l} active={(prop.pageShow ?? '') === k} onClick={() => upd({ pageShow: k || undefined })} />)}
            </>
          )}
        </>
      ) : <div className="pop-note">여러 데이터베이스에서 모은 속성이에요. 설정은 원본 데이터베이스에서 바꿀 수 있어요.</div>}
      {setView && (
        <>
          <div className="pop-sep" />
          <MenuItem icon={I.up} label="오름차순 정렬" onClick={() => { setView({ sorts: [{ prop: col.id, dir: 'asc' }] }); onClose(); }} />
          <MenuItem icon={I.down} label="내림차순 정렬" onClick={() => { setView({ sorts: [{ prop: col.id, dir: 'desc' }] }); onClose(); }} />
          {col.id !== 'title' && <MenuItem icon={I.eyeOff} label="이 보기에서 숨기기" onClick={() => { setView({ visible: { ...view.visible, [col.id]: false } }); onClose(); }} />}
        </>
      )}
      {prop && prop.type !== 'title' && (
        <MenuItem icon={I.trash} danger label="속성 삭제" onClick={async () => {
          if (!await ask({ title: `'${prop.name}' 속성을 삭제할까요?`, body: `모든 항목에서 이 값도 지워져요.${prop.type === 'relation' ? '\n연결된 반대쪽 속성도 함께 삭제돼요.' : ''}`, ok: '삭제', danger: true })) return;
          app.save(M.deleteProperty(app.ctx, app.get(dbId), prop.id));
          onClose();
        }} />
      )}
    </Popover>
  );
}

function DisplayFields({ prop, upd }) {
  return (
    <>
      <Field label="표시">
        <select value={prop.display ?? 'number'} onChange={(e) => upd({ display: e.target.value })}>
          <option value="number">숫자</option><option value="bar">진행 막대</option>
        </select>
      </Field>
      {prop.display === 'bar' && <Field label="최댓값"><CommitInput type="number" value={String(prop.max ?? 100)} onCommit={(x) => upd({ max: Number(x) || 100 })} /></Field>}
    </>
  );
}

function PropConfig({ db, prop, upd }) {
  const app = useApp();
  const { ctx } = app;
  switch (prop.type) {
    case 'number':
      return (
        <>
          <Field label="숫자 형식">
            <select value={prop.format ?? 'number'} onChange={(e) => upd({ format: e.target.value })}>
              {Object.entries(M.NUMBER_FORMATS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Field>
          <DisplayFields prop={prop} upd={upd} />
        </>
      );
    case 'date':
      return <label className="chk"><input type="checkbox" checked={!!prop.includeTime} onChange={(e) => upd({ includeTime: e.target.checked })} />시간 포함</label>;
    case 'select': case 'multi_select':
      return <OptionsEditor db={db} prop={prop} />;
    case 'status':
      return (prop.groups ?? []).map((g) => (
        <div key={g.id} className="status-group">
          <CommitInput className="grp-name" value={g.name} onCommit={(name) => name.trim() && upd({ groups: prop.groups.map((x) => (x.id === g.id ? { ...x, name: name.trim() } : x)) })} aria-label="그룹 이름" />
          <OptionsEditor db={db} prop={prop} group={g.id} />
        </div>
      ));
    case 'relation': {
      if (!prop.target) {
        const dbs = ctx.objs.filter((o) => o.kind === 'database' && !o.schema?.sources);
        return (
          <Field label="연결할 DB">
            <select value="" onChange={(e) => e.target.value && app.save(M.linkRelation(app.ctx, app.get(db.id), prop.id, e.target.value))}>
              <option value="">선택…</option>
              {dbs.map((d) => <option key={d.id} value={d.id}>{d.id === db.id ? '(이 데이터베이스) ' : ''}{d.title || '제목 없음'}</option>)}
            </select>
          </Field>
        );
      }
      const t = ctx.byId.get(prop.target);
      const pair = M.propsOf(t).find((p) => p.id === prop.pair);
      return <div className="pop-note">⇄ <b>{t?.title || '제목 없음'}</b>의 ‘{pair?.name ?? '?'}’ 속성과 양방향으로 연결돼 있어요. 한쪽에서 연결하면 반대쪽에도 자동으로 보여요.</div>;
    }
    case 'rollup': {
      const rels = M.propsOf(db).filter((p) => p.type === 'relation');
      const rel = rels.find((p) => p.id === prop.relation);
      const tprops = rel ? [M.TITLE_PROP, ...M.propsOf(ctx.byId.get(rel.target)).filter((p) => p.type !== 'title')] : [];
      if (!rels.length) return <div className="pop-note">롤업은 관계형으로 연결된 항목의 값을 모아 계산해요. 먼저 관계형 속성을 추가하세요.</div>;
      return (
        <>
          <Field label="관계형 속성">
            <select value={prop.relation ?? ''} onChange={(e) => upd({ relation: e.target.value, target: undefined })}>
              <option value="">선택…</option>
              {rels.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          {rel && (
            <Field label="가져올 속성">
              <select value={prop.target ?? ''} onChange={(e) => upd({ target: e.target.value })}>
                <option value="">선택…</option>
                {tprops.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
          )}
          <Field label="계산">
            <select value={prop.fn ?? 'count'} onChange={(e) => upd({ fn: e.target.value })}>
              {Object.entries(M.ROLLUP_FNS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Field>
          {M.rollupKind(prop.fn) === 'number' && <DisplayFields prop={prop} upd={upd} />}
        </>
      );
    }
    case 'formula':
      return <FormulaEditor db={db} prop={prop} upd={upd} />;
    default:
      return null;
  }
}

function FormulaEditor({ db, prop, upd }) {
  const app = useApp();
  const { ctx } = app;
  const [expr, setExpr] = useState(prop.expr ?? '');
  const ta = useRef();
  useEffect(() => setExpr(prop.expr ?? ''), [prop.expr]);
  const sample = ctx.kids(db.id).find((o) => o.kind === 'page');
  // 미리보기: 전체 ctx를 새로 만들지 않고 이 DB만 바꿔 끼운 사본 (계산 캐시는 새로)
  const preview = useMemo(() => {
    if (!sample) return undefined;
    const db2 = { ...db, schema: { ...db.schema, properties: M.propsOf(db).map((p) => (p.id === prop.id ? { ...p, expr } : p)) } };
    return M.value({ ...ctx, byId: new Map(ctx.byId).set(db.id, db2), memo: new Map(), visiting: new Set() }, sample, { ...prop, expr });
  }, [ctx, db, prop, sample, expr]);
  const insert = (s) => { setExpr((e) => e + s); ta.current?.focus(); };
  return (
    <div className="formula">
      <textarea ref={ta} className="inp mono" rows={3} value={expr} onChange={(e) => setExpr(e.target.value)} onBlur={() => expr !== prop.expr && upd({ expr })}
        placeholder='예: dateAdd(prop("마지막 복습"), prop("간격"), "days")' spellCheck={false} />
      {sample && <div className="pop-note">미리보기 ({sample.title || '제목 없음'}): <b>{preview === undefined ? '(빈 값)' : String(preview)}</b></div>}
      <div className="pop-label">속성 넣기</div>
      <div className="pop-row wrap">
        {M.propsOf(db).filter((p) => p.id !== prop.id).map((p) => <button key={p.id} className="chip" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(`prop("${p.name}")`)}>{p.name}</button>)}
      </div>
      <Field label="결과 종류">
        <select value={prop.result ?? 'auto'} onChange={(e) => upd({ result: e.target.value })}>
          <option value="auto">자동</option><option value="number">숫자</option><option value="date">날짜</option><option value="text">텍스트</option><option value="checkbox">체크박스</option>
        </select>
      </Field>
      <details className="help">
        <summary>사용할 수 있는 함수</summary>
        {M.FORMULA_HELP.map(([f, d]) => <div key={f}><code>{f}</code> {d}</div>)}
        <div>계산: + - * / · 비교: &gt; &lt; == · 그리고/또는: &amp;&amp; ||</div>
      </details>
    </div>
  );
}

function OptionsEditor({ db, prop, group }) {
  const app = useApp();
  const [colorFor, setColorFor] = useState(null);
  const opts = prop.options ?? [];
  const mine = group ? opts.filter((o) => (o.group ?? 'todo') === group) : opts;
  const latestDb = () => app.get(db.id);
  const setOpts = (options) => {
    const d = latestDb();
    app.save([{ ...d, schema: { ...d.schema, properties: M.propsOf(d).map((p) => (p.id === prop.id ? { ...p, options } : p)) } }]);
  };
  const rename = (from, to) => {
    to = to.trim();
    if (!to || to === from || opts.some((o) => o.name === to)) return;
    app.save(M.renameOption(app.ctx, latestDb(), prop.id, from, to));
  };
  const remove = async (name) => { if (await ask({ title: `'${name}' 옵션을 삭제할까요?`, body: '이 옵션을 고른 항목에서는 값이 빠져요.', ok: '삭제', danger: true })) app.save(M.renameOption(app.ctx, latestDb(), prop.id, name, null)); };
  // 끌어(태블릿은 길게 눌러) 순서 바꾸기. 상태는 그룹마다 따로 그려서, 이 그룹 안 번째 → 전체 옵션 목록 자리로
  const dnd = useListDrag((a, b, after) => setOpts(M.moveItem(opts, opts.indexOf(mine[a]), opts.indexOf(mine[b]), after)));
  const add = (name) => {
    name = name.trim();
    if (!name || opts.some((o) => o.name === name)) return;
    setOpts([...opts, { name, color: M.COLORS[(opts.length % 9) + 1], ...(group ? { group } : {}) }]);
  };
  return (
    <div className="opt-edit" ref={dnd.ref}>
      {!group && <div className="pop-label">옵션 ({opts.length})</div>}
      {mine.map((o, i) => (
        <div key={o.name} data-i={i} className={`opt-row${dnd.cls(i)}`}>
          {mine.length > 1 && <Grip dnd={dnd} i={i} n={mine.length} />}
          <button className={`swatch col-${o.color}`} onClick={(e) => setColorFor({ name: o.name, anchor: e.currentTarget })} aria-label="색 바꾸기" />
          <CommitInput className="inp grow" value={o.name} onCommit={(to) => rename(o.name, to)} />
          {group && (
            <select className="mini" value={o.group ?? 'todo'} onChange={(e) => setOpts(opts.map((x) => (x.name === o.name ? { ...x, group: e.target.value } : x)))} aria-label="그룹">
              {prop.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          )}
          <button className="icon-btn sm" onClick={() => remove(o.name)} aria-label="삭제">{I.x}</button>
        </div>
      ))}
      <CommitInput clear className="inp" value="" placeholder="+ 옵션 추가 (Enter)" onCommit={add} />
      {colorFor && (
        <Popover anchor={colorFor.anchor} onClose={() => setColorFor(null)} width={200}>
          {M.COLORS.map((c) => (
            <MenuItem key={c} icon={<span className={`swatch col-${c}`} />} label={M.COLOR_LABEL[c]}
              active={opts.find((o) => o.name === colorFor.name)?.color === c}
              onClick={() => { setOpts(opts.map((x) => (x.name === colorFor.name ? { ...x, color: c } : x))); setColorFor(null); }} />
          ))}
        </Popover>
      )}
    </div>
  );
}
