// LLM 위키 화면: 노트 페이지(백링크·링크 안 된 언급·로컬 그래프), 전체 그래프, 인박스, 사이드바 구역.
// 일반 페이지·DB 화면은 건드리지 않고, App이 위키 노트/화면일 때만 여기로 보냄. 로직은 wiki.js.
import { memo, useEffect, useRef, useState } from 'react';
import * as M from './model.js';
import * as W from './wiki.js';
import { useApp, HostCtx, I, objIcon, Glyph, Popover, MenuItem, Pill, usePop, openOrPeek, toast } from './ui.jsx';
import { Header, PropsPanel } from './Page.jsx';
import { DatabaseView, useOwnViews } from './Database.jsx';
import { ValueEditor } from './Values.jsx';
import Editor from './Editor.jsx';
import { getGraphSettings } from './graphSettings.js';
import { autoKeyboardOk } from './readonly.js';

export const SCREENS = { graph: '그래프 뷰', inbox: '인박스' };
const KIND_COLOR = Object.fromEntries(W.KINDS.map((k) => [k.name, k.color]));
export const kindVar = (kind) => `--g-${KIND_COLOR[kind] ?? 'none'}`;

// 제목으로 노트 열기. 없으면 그 이름으로 새로 만들어 열기 (옵시디언 방식)
function openByTitle(app, title) {
  const n = W.graph(app.ctx).resolve(title) ?? app.create(W.newNote(app.ctx, { title: title.trim() }));
  app.open(n.id);
}

// ── 새 노트 (종류 고르기 — 선택 사항) ─────────────────────
function NewNoteMenu({ anchor, onClose }) {
  const app = useApp();
  const make = (kind) => { onClose(); const n = app.create(W.newNote(app.ctx, { kind })); app.open(n.id); };
  return (
    <Popover anchor={anchor} onClose={onClose} width={300}>
      <div className="pop-label">새 노트 · 종류 고르기 (선택)</div>
      {W.KINDS.map((k) => (
        <MenuItem key={k.name} icon={<span className="g-dot" style={{ background: `var(${kindVar(k.name)})` }} />} label={k.name} onClick={() => make(k.name)}>
          <span className="mi-sub">{k.hint}</span>
        </MenuItem>
      ))}
      <div className="pop-sep" />
      <MenuItem icon={I.page} label="종류 없이 만들기" onClick={() => make(undefined)} />
    </Popover>
  );
}

// ── 사이드바 구역 ───────────────────────────────────────
function SbLink({ icon, label, count, active, onClick, indent }) {
  return (
    <div className={`sb-item${active ? ' active' : ''}`} style={indent ? { paddingLeft: 30 } : undefined} onClick={onClick} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onClick()}>
      <span className="sb-icon">{icon}</span>
      <span className="label">{label}</span>
      {count > 0 && <span className="sb-count">{count}</span>}
    </div>
  );
}

// 허브 노트 줄: 노트·선택이 그대로면 저장 때 다시 그리지 않음
const HubLink = memo(function HubLink({ h, active, open }) {
  return <SbLink indent icon={objIcon(h)} label={h.title} active={active} onClick={() => open(h.id)} />;
});

export function WikiSection({ current, screen }) {
  const app = useApp();
  const { ctx } = app;
  const [anchor, openPop, closePop] = usePop();
  const db = W.wikiDb(ctx);
  if (!db) return null;
  // W.graph(ctx).notes와 같은 목록. 링크 그래프는 안 만듦 (일반 페이지를 저장할 때마다 다시 계산하지 않게)
  const notes = ctx.kids(db.id).filter((o) => o.kind === 'page');
  const inbox = notes.filter((n) => W.kindOf(ctx, n) === W.FLEETING).length;
  const hubs = notes.filter((n) => W.kindOf(ctx, n) === W.MOC && n.title);
  return (
    <>
      <div className="sb-section">
        <span>LLM 위키</span>
        <button className="icon-btn sm" onClick={openPop} title="새 위키 노트" aria-label="새 위키 노트">{I.plus}</button>
      </div>
      <SbLink icon={<span className="emoji"><Glyph icon={db.icon ?? '🧠'} /></span>} label="모든 노트" count={notes.length} active={current?.id === db.id} onClick={() => app.open(db.id)} />
      <SbLink icon={I.inbox} label="인박스" count={inbox} active={screen === 'inbox'} onClick={() => app.screen('inbox')} />
      <SbLink icon={I.graph} label="그래프 뷰" active={screen === 'graph'} onClick={() => app.screen('graph')} />
      {hubs.map((h) => <HubLink key={h.id} h={h} active={current?.id === h.id} open={app.open} />)}
      {anchor && <NewNoteMenu anchor={anchor} onClose={closePop} />}
    </>
  );
}

// ── 위키 홈 (= 위키 데이터베이스 페이지) ────────────────────
export function WikiHome({ db }) {
  const app = useApp();
  const [views, setViews] = useOwnViews(db);
  const [anchor, openPop, closePop] = usePop();
  const g = W.graph(app.ctx);
  const inbox = g.notes.filter((n) => W.kindOf(app.ctx, n) === W.FLEETING).length;
  return (
    <div className="page full">
      <Header obj={db} />
      <div className="wiki-bar">
        <button className="btn-primary" onClick={openPop}>{I.plus}새 노트</button>
        <button className="btn-soft" onClick={() => app.screen('inbox')}>{I.inbox}인박스{inbox ? ` · ${inbox}` : ''}</button>
        <button className="btn-soft" onClick={() => app.screen('graph')}>{I.graph}그래프 뷰</button>
        <span className="muted">노트 안에서 <code>[[</code>를 치면 다른 노트와 연결돼요.</span>
      </div>
      <DatabaseView key={db.id} db={db} views={views} setViews={setViews} host={null} />
      {anchor && <NewNoteMenu anchor={anchor} onClose={closePop} />}
    </div>
  );
}

// ── 노트 페이지 ─────────────────────────────────────────
export function WikiNotePage({ page }) {
  const app = useApp();
  const db = M.dbOf(app.ctx, page);
  // 이름이 바뀌면(제목 칸을 벗어날 때·다른 곳으로 갈 때) 다른 노트의 [[옛 이름]]도 새 이름으로
  const title0 = useRef(page.title ?? '');
  const commitTitle = () => {
    const cur = app.get(page.id);
    if (!cur) return;
    const fix = W.renameLinks(app.ctx, title0.current, cur.title, page.id);
    if (fix.length) app.save(fix);
    title0.current = cur.title ?? '';
  };
  const commitRef = useRef(commitTitle);
  commitRef.current = commitTitle;
  useEffect(() => () => commitRef.current(), []);

  const wiki = {
    items: (q) => {
      const g = W.graph(app.ctx), k = W.norm(q);
      const hits = g.notes.filter((n) => n.id !== page.id && n.title && W.norm(n.title).includes(k))
        .sort((a, b) => W.norm(b.title).startsWith(k) - W.norm(a.title).startsWith(k) || (b.updated ?? '').localeCompare(a.updated ?? ''))
        .slice(0, 8).map((n) => ({ title: n.title, sub: W.kindOf(app.ctx, n) ?? '', icon: objIcon(n) }));
      if (q.trim() && !g.resolve(q)) hits.push({ title: q.trim(), sub: '이 이름의 새 노트 만들기', icon: I.plus, create: true });
      return hits;
    },
    create: (title) => app.create(W.newNote(app.ctx, { title })),
    resolve: (t) => W.graph(app.ctx).resolve(t),
    open: (t) => openByTitle(app, t),
  };
  const setContent = (md) => { const cur = app.get(page.id); if (cur) app.save([{ ...cur, content: md }]); };
  return (
    <div className={`page${page.fullWidth ? ' wide' : ''}`}>
      <Header obj={page} onTitleBlur={() => commitRef.current()} />
      {db && <PropsPanel row={page} db={db} />}
      <HostCtx.Provider value={page.id}>
        <Editor key={page.id} md={page.content} host={page.id} dark={app.dark} onChange={setContent} wiki={wiki} />
      </HostCtx.Provider>
      <WikiPanel note={page} />
    </div>
  );
}

function WikiPanel({ note }) {
  const app = useApp();
  const { ctx } = app;
  const [depth, setDepth] = useState(1);
  const back = W.backlinks(ctx, note);
  const un = W.unlinkedMentions(ctx, note);
  const linkIn = (o) => { const cur = app.get(o.id); app.save([{ ...cur, content: W.linkMentions(cur.content, note.title) }]); };
  return (
    <div className="wiki-panel">
      <section>
        <div className="pop-label">이 노트를 언급한 곳 · {back.length}</div>
        {!back.length && <div className="muted wp-empty">아직 이 노트를 [[{note.title || '이름'}]]으로 연결한 노트가 없어요.</div>}
        {back.map(({ note: o, lines }) => (
          <div key={o.id} className="wp-item">
            <button className="rel-link" onClick={(e) => openOrPeek(app, o.id, e)} title="Alt·Ctrl+클릭: 옆에 열기"><span className="sb-icon">{objIcon(o)}</span>{o.title || '제목 없음'}</button>
            {lines.map((l, i) => <div key={i} className="wp-ctx">{l}</div>)}
          </div>
        ))}
      </section>
      {un.length > 0 && (
        <section>
          <div className="pop-label">언급됐지만 아직 링크 안 됨 · {un.length}</div>
          {un.map(({ note: o, lines, count }) => (
            <div key={o.id} className="wp-item">
              <div className="wp-head">
                <button className="rel-link" onClick={(e) => openOrPeek(app, o.id, e)} title="Alt·Ctrl+클릭: 옆에 열기"><span className="sb-icon">{objIcon(o)}</span>{o.title || '제목 없음'}</button>
                <button className="btn-soft sm" onClick={() => linkIn(o)} title={`'${note.title}'을(를) [[${note.title}]] 링크로 바꾸기`}>{I.link}링크로 바꾸기{count > 1 ? ` (${count}곳)` : ''}</button>
              </div>
              {lines.map((l, i) => <div key={i} className="wp-ctx">{l}</div>)}
            </div>
          ))}
        </section>
      )}
      <section>
        <div className="pop-label wp-graph-head">
          <span>로컬 그래프</span>
          <label>연결 단계
            <select className="mini" value={depth} onChange={(e) => setDepth(Number(e.target.value))}>
              {[1, 2, 3].map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
        </div>
        <Graph data={W.graphData(ctx, { center: note.id, depth })} center={note.id} />
      </section>
    </div>
  );
}

// ── 그래프 (점과 선) ──────────────────────────────────────
// ponytail: 힘 계산이 모든 점 쌍을 비교(O(n²)). 노트가 수천 개가 되면 격자/쿼드트리로 교체.
const radius = (n, center, scale = 1) => (4 + Math.sqrt(n.refs) * 3 + (n.id === center ? 2 : 0)) * scale;

export function Graph({ data, center }) { // 상자 높이는 styles.css의 .graph-wrap (디자인별로 다름)
  const app = useApp();
  const cv = useRef();
  const S = useRef(null);
  if (!S.current) S.current = { pos: new Map(), view: { x: 0, y: 0, k: 1 }, alpha: 1, dirty: true, hover: null, fitted: false, ptrs: new Map() };
  const st = S.current;
  st.data = data;
  st.center = center;
  st.onOpen = (n) => (n.missing ? openByTitle(app, n.title) : app.open(n.id));
  const sig = `${data.nodes.map((n) => `${n.id}:${n.refs}:${n.kind ?? ''}:${n.title}`).join()}|${data.links.map((l) => `${l.s}>${l.t}`).join()}`;
  useEffect(() => { st.alpha = Math.max(st.alpha, 0.6); st.dirty = true; st.wake?.(); }, [sig, app.dark]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const c = cv.current, g = c.getContext('2d');
    let raf = 0, W0 = 0, H0 = 0;
    // 움직임이 끝나면 프레임 루프를 멈춤. 데이터·설정·크기·테마·조작이 바뀌면 wake()로 다시 돌림
    const wake = () => { if (!raf) raf = requestAnimationFrame(loop); };
    st.wake = wake;
    const dpr = () => devicePixelRatio || 1;
    // 크기가 실제로 바뀔 때만 버퍼를 새로 만들고 그 자리에서 다시 그림 (다음 프레임에 그리면 폰 주소창이 들어갔다 나올 때 한 번 비어 깜빡임)
    const ro = new ResizeObserver(() => {
      if (c.clientWidth === W0 && c.clientHeight === H0) return;
      W0 = c.clientWidth; H0 = c.clientHeight; c.width = W0 * dpr(); c.height = H0 * dpr();
      if (W0) { st.dirty = false; draw(); }
      wake();
    });
    ro.observe(c);
    st.settings = getGraphSettings();
    const onSettings = () => { st.settings = getGraphSettings(); st.alpha = Math.max(st.alpha, 0.6); st.dirty = true; wake(); };
    addEventListener('graph-settings-changed', onSettings);
    const P = () => {
      // 새 점은 연결된 점 옆(없으면 가운데 근처)에 놓기
      const { nodes, links } = st.data;
      for (const n of nodes) {
        if (st.pos.has(n.id)) continue;
        const nb = links.find((l) => (l.s === n.id && st.pos.has(l.t)) || (l.t === n.id && st.pos.has(l.s)));
        const o = nb ? st.pos.get(nb.s === n.id ? nb.t : nb.s) : { x: 0, y: 0 };
        const a = Math.random() * Math.PI * 2, r = nb ? 30 : n.id === st.center ? 0 : 40 + Math.random() * 60;
        st.pos.set(n.id, { x: o.x + Math.cos(a) * r, y: o.y + Math.sin(a) * r, vx: 0, vy: 0 });
      }
      return nodes.map((n) => [n, st.pos.get(n.id)]);
    };
    const tick = () => {
      const items = P(), al = st.alpha, sp = st.settings.spacing, cut = 500 * sp;
      for (let i = 0; i < items.length; i++) {
        const a = items[i][1];
        for (let j = i + 1; j < items.length; j++) {
          const b = items[j][1];
          let dx = b.x - a.x, dy = b.y - a.y;
          if (!dx && !dy) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; }
          if (dx > cut || dx < -cut || dy > cut || dy < -cut) continue; // 멀리 떨어진 쌍은 밀어내는 힘이 미미해 건너뜀
          const d2 = Math.max(dx * dx + dy * dy, 30), f = (1400 * sp * al) / d2, d = Math.sqrt(d2);
          a.vx -= (f * dx) / d; a.vy -= (f * dy) / d; b.vx += (f * dx) / d; b.vy += (f * dy) / d;
        }
      }
      for (const l of st.data.links) {
        const a = st.pos.get(l.s), b = st.pos.get(l.t);
        if (!a || !b) continue;
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 1, f = (d - 70 * sp) * 0.05 * al;
        a.vx += (f * dx) / d; a.vy += (f * dy) / d; b.vx -= (f * dx) / d; b.vy -= (f * dy) / d;
      }
      for (const [n, p] of items) {
        if (p.fixed) { p.vx = p.vy = 0; continue; }
        const pull = (n.id === st.center ? 0.1 : 0.015) / sp; // 로컬 그래프의 중심 노트는 가운데에, 간격을 넓히면 중심으로 끌어당기는 힘도 함께 느슨해짐
        p.vx = (p.vx - p.x * pull * al) * 0.6; p.vy = (p.vy - p.y * pull * al) * 0.6;
        p.x += p.vx; p.y += p.vy;
      }
      st.alpha *= 0.98;
      if (!st.fitted && st.alpha < 0.15) { st.fitted = true; fit(); }
    };
    const fit = () => {
      const ps = [...st.pos.values()];
      if (!ps.length || !W0) return;
      const xs = ps.map((p) => p.x), ys = ps.map((p) => p.y);
      const w = Math.max(...xs) - Math.min(...xs) + 120, h = Math.max(...ys) - Math.min(...ys) + 80;
      const k = Math.min(1.6, W0 / w, H0 / h);
      st.view = { k, x: -((Math.max(...xs) + Math.min(...xs)) / 2) * k, y: -((Math.max(...ys) + Math.min(...ys)) / 2) * k };
      st.dirty = true;
    };
    st.fit = () => { fit(); wake(); };
    const draw = () => {
      // 색은 그릴 때마다 한 번만 읽어 둠 (점·선마다 읽으면 느림)
      const css = getComputedStyle(c), memo = new Map();
      const col = (v) => { let x = memo.get(v); if (x === undefined) memo.set(v, (x = css.getPropertyValue(v).trim())); return x; };
      const { k, x, y } = st.view;
      g.setTransform(dpr(), 0, 0, dpr(), 0, 0);
      g.clearRect(0, 0, W0, H0);
      g.translate(W0 / 2 + x, H0 / 2 + y);
      g.scale(k, k);
      const items = P();
      const hv = st.hover;
      const set = st.settings;
      const near = new Set(hv ? [hv, ...st.data.links.filter((l) => l.s === hv || l.t === hv).flatMap((l) => [l.s, l.t])] : []);
      g.lineWidth = set.linkWidth / k;
      for (const l of st.data.links) {
        const a = st.pos.get(l.s), b = st.pos.get(l.t);
        if (!a || !b) continue;
        const on = hv && (l.s === hv || l.t === hv);
        g.strokeStyle = on ? col('--accent') : col('--border-2');
        g.globalAlpha = hv && !on ? 0.35 : 1;
        g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
      }
      const many = items.length > 60;
      // 화면 밖(여유 160px) 노드는 이름을 안 그림 — 확대해서 일부만 볼 때 글자 그리기가 제일 무거움
      const pad = 160 / k, x0 = (-W0 / 2 - x) / k - pad, x1 = (W0 / 2 - x) / k + pad, y0 = (-H0 / 2 - y) / k - pad, y1 = (H0 / 2 - y) / k + pad;
      g.textAlign = 'center';
      g.textBaseline = 'top';
      g.font = `${set.fontSize / Math.max(k, 0.6)}px ${col('--font')}`;
      for (const [n, p] of items) {
        const r = radius(n, st.center, set.nodeSize);
        const isFocus = n.id === hv || near.has(n.id);
        g.globalAlpha = hv && !isFocus ? 0.3 : 1;
        g.beginPath(); g.arc(p.x, p.y, r, 0, Math.PI * 2);
        g.fillStyle = n.missing ? col('--bg') : col(kindVar(n.kind));
        g.fill();
        if (n.missing) { g.setLineDash([2 / k, 2 / k]); g.strokeStyle = col('--text-3'); g.stroke(); g.setLineDash([]); }
        if (n.id === st.center || n.id === hv) { g.lineWidth = 2 / k; g.strokeStyle = col('--accent'); g.stroke(); g.lineWidth = set.linkWidth / k; }
        // 글자: 마우스 올린 노드·그 이웃은 항상 진하게(올린 노드는 이름 전체), 나머지는 확대 정도(labelZoom)에 맞춰 서서히 나타남 — 갑자기 나타나거나 사라지지 않게
        const labelAlpha = isFocus ? 1 : Math.max(0, Math.min(1, (k - set.labelZoom) / (set.labelZoom * 0.5 + 0.05)));
        if (labelAlpha > 0.03 && p.x > x0 && p.x < x1 && p.y > y0 && p.y < y1) {
          g.globalAlpha = labelAlpha;
          g.fillStyle = n.missing ? col('--g-label-dim') : col('--g-label');
          const cap = n.id === hv ? 60 : many ? 14 : 20;
          g.fillText(n.title.length > cap ? `${n.title.slice(0, cap - 1)}…` : n.title, p.x, p.y + r + 3 / k);
        }
      }
      g.globalAlpha = 1;
    };
    function loop() {
      raf = 0;
      if (st.alpha > 0.01) { tick(); st.dirty = true; }
      if (st.dirty && W0) { st.dirty = false; draw(); }
      if (st.alpha > 0.01) wake();
    }
    loop();

    // ── 조작: 점 누르기 = 열기, 점 끌기 = 옮기기, 빈 곳 끌기 = 화면 이동, 휠·두 손가락 = 확대 ──
    const local = (e) => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const toWorld = ({ x, y }) => ({ x: (x - W0 / 2 - st.view.x) / st.view.k, y: (y - H0 / 2 - st.view.y) / st.view.k });
    const hit = (pt) => {
      const w = toWorld(pt);
      let best = null, bd = Infinity;
      for (const n of st.data.nodes) {
        const p = st.pos.get(n.id); if (!p) continue;
        const d = Math.hypot(p.x - w.x, p.y - w.y);
        if (d < radius(n, st.center, st.settings.nodeSize) + 8 / st.view.k && d < bd) { best = n; bd = d; }
      }
      return best;
    };
    let act = null;
    const pinchInfo = () => { const [a, b] = [...st.ptrs.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y), m: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }; };
    const zoomAt = (pt, k) => {
      k = Math.min(4, Math.max(0.15, k));
      const w = toWorld(pt);
      st.view = { k, x: pt.x - W0 / 2 - w.x * k, y: pt.y - H0 / 2 - w.y * k };
      st.dirty = true;
    };
    const down = (e) => {
      c.setPointerCapture(e.pointerId);
      const pt = local(e);
      st.ptrs.set(e.pointerId, pt);
      st.fitted = true; // 사용자가 만지면 자동 맞춤 안 함
      if (st.ptrs.size === 2) { if (act?.node) act.node.fixed = false; act = { pinch: pinchInfo(), k0: st.view.k }; return; }
      const n = hit(pt);
      if (n) { const p = st.pos.get(n.id); p.fixed = true; act = { n, node: p, start: pt, moved: false }; }
      else act = { pan: true, start: pt, v0: { ...st.view } };
    };
    const move = (e) => {
      const pt = local(e);
      if (st.ptrs.has(e.pointerId)) st.ptrs.set(e.pointerId, pt);
      if (!act) {
        const n = hit(pt);
        if ((n?.id ?? null) !== st.hover) { st.hover = n?.id ?? null; c.style.cursor = n ? 'pointer' : 'grab'; st.dirty = true; }
        return;
      }
      if (act.pinch && st.ptrs.size === 2) { const now = pinchInfo(); zoomAt(now.m, act.k0 * (now.d / act.pinch.d)); return; }
      if (act.node) {
        if (Math.hypot(pt.x - act.start.x, pt.y - act.start.y) > 5) act.moved = true;
        if (act.moved) { const w = toWorld(pt); act.node.x = w.x; act.node.y = w.y; st.alpha = Math.max(st.alpha, 0.3); st.dirty = true; }
      } else if (act.pan) {
        st.view = { ...act.v0, x: act.v0.x + pt.x - act.start.x, y: act.v0.y + pt.y - act.start.y };
        st.dirty = true;
      }
    };
    const up = (e) => {
      st.ptrs.delete(e.pointerId);
      if (act?.node) { act.node.fixed = false; if (!act.moved) st.onOpen(act.n); }
      act = null;
    };
    const wheel = (e) => { e.preventDefault(); zoomAt(local(e), st.view.k * Math.exp(-e.deltaY * 0.0015)); };
    const leave = () => { if (st.hover) { st.hover = null; st.dirty = true; } };
    const woke = (fn) => (e) => { fn(e); wake(); }; // 조작 뒤 한 프레임 그리기 (바뀐 게 없으면 바로 멈춤)
    c.addEventListener('pointerdown', woke(down));
    c.addEventListener('pointermove', woke(move));
    c.addEventListener('pointerup', woke(up));
    c.addEventListener('pointercancel', woke(up));
    c.addEventListener('pointerleave', woke(leave));
    c.addEventListener('wheel', woke(wheel), { passive: false });
    return () => { cancelAnimationFrame(raf); ro.disconnect(); removeEventListener('graph-settings-changed', onSettings); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="graph-wrap">
      <canvas ref={cv} aria-label="노트 연결 그래프" />
      {!data.nodes.length && <div className="graph-empty muted">아직 노트가 없어요</div>}
      <button className="icon-btn sm graph-fit" onClick={() => st.fit?.()} title="화면에 맞추기" aria-label="화면에 맞추기">{I.open}</button>
    </div>
  );
}

// ── 전체 그래프 화면 ────────────────────────────────────
function GraphScreen() {
  const app = useApp();
  const [opt, setOpt] = useState({ fleeting: true, missing: true });
  const data = W.graphData(app.ctx, opt);
  const count = (kind) => data.nodes.filter((n) => !n.missing && (n.kind ?? null) === kind).length;
  return (
    <div className="page full">
      <div className="page-head"><h1 className="page-title">그래프 뷰</h1></div>
      <div className="wiki-bar">
        {[...W.KINDS.map((k) => k.name), null].map((k) => (
          <span key={k ?? '-'} className="g-legend"><span className="g-dot" style={{ background: `var(${kindVar(k)})` }} />{k ?? '종류 없음'} {count(k)}</span>
        ))}
        <span className="g-legend"><span className="g-dot missing" />아직 없는 노트</span>
        <label className="chk"><input type="checkbox" checked={opt.fleeting} onChange={(e) => setOpt({ ...opt, fleeting: e.target.checked })} />임시 메모 보기</label>
        <label className="chk"><input type="checkbox" checked={opt.missing} onChange={(e) => setOpt({ ...opt, missing: e.target.checked })} />없는 노트 보기</label>
      </div>
      <Graph data={data} />
    </div>
  );
}

// ── 인박스 (빠른 캡처) ─────────────────────────────────────
// 메모마다 그 자리에서 정리: 영구 메모로(▾ 다른 종류) · 기존 노트에 합치기 · 태그 · 지우기. 승격·합치기하면 목록에서 바로 빠짐
function InboxScreen() {
  const app = useApp();
  const { ctx } = app;
  const [text, setText] = useState('');
  const [pop, setPop] = useState(null); // { kind: 'promote' | 'tags', o, anchor }
  const items = W.graph(ctx).notes.filter((n) => W.kindOf(ctx, n) === W.FLEETING).sort((a, b) => (b.created ?? '').localeCompare(a.created ?? ''));
  const add = () => { if (!text.trim()) return; app.save([W.capture(app.ctx, text)]); setText(''); };
  const day = (o) => (o.created ? M.ymd(new Date(o.created)) : '');
  const label = (d) => (d === M.today() ? '오늘' : d === M.addDays(M.today(), -1) ? '어제' : d);
  const days = [...new Set(items.map(day))];
  const kp = W.propName(ctx, 'kind'), tp = W.propName(ctx, 'tags');
  const tagCol = M.propsOf(W.wikiDb(ctx)).find((p) => p.name === tp);
  const name = (o) => o.title || '제목 없음';
  const setKind = (o, kind) => { // 영구 메모면 ID는 App이 자동으로
    setPop(null);
    const cur = app.get(o.id);
    app.save([{ ...cur, props: { ...cur.props, [kp]: kind } }]);
    toast(`'${name(o)}' → ${kind}`, [{ label: '열기', run: () => app.open(o.id) }]);
  };
  const del = (o) => app.save([{ ...app.get(o.id), trashed: new Date().toISOString() }], { meta: true }); // 휴지통으로 (설정 → 휴지통에서 복구)
  const merge = async (o) => {
    const notes = W.graph(app.ctx).notes.filter((n) => n.id !== o.id).sort((a, b) => (b.updated ?? '').localeCompare(a.updated ?? ''));
    const it = await app.pick({ title: `'${name(o)}'을(를) 덧붙일 노트`, items: notes.map((n) => ({ id: n.id, label: name(n), icon: objIcon(n), sub: W.kindOf(app.ctx, n) ?? '' })) });
    if (!it) return;
    const c = app.ctx, from = c.byId.get(o.id), into = c.byId.get(it.id);
    const out = W.mergeNote(c, from, into), before = out.map((x) => c.byId.get(x.id));
    app.save(out);
    app.save([{ ...from, trashed: new Date().toISOString() }], { meta: true });
    toast(`'${name(from)}'을(를) '${name(into)}'에 합쳤어요`, [{ label: '열기', run: () => app.open(into.id) },
      { label: '되돌리기', run: () => { app.save(before); app.save([M.restored(app.ctx, app.get(from.id))], { meta: true }); } }]);
  };
  return (
    <div className="page">
      <div className="page-head"><h1 className="page-title">인박스</h1></div>
      <p className="muted">떠오른 생각을 일단 여기에 던져 두세요. 나중에 천천히 읽고, 쓸 만한 것은 정식 노트로 승격하거나 기존 노트에 합치면 돼요.</p>
      <div className="capture">
        <textarea className="inp" rows={3} autoFocus value={text} placeholder={`지금 떠오른 생각…${autoKeyboardOk() ? ' (Enter로 넣기 · Shift+Enter 줄바꿈)' : ''}`}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); add(); } }} />
        <button className="btn-primary" onClick={add} disabled={!text.trim()}>넣기</button>
      </div>
      {!items.length && <p className="muted">비어 있어요. 정리할 메모가 없어요.</p>}
      {days.map((d) => (
        <section key={d} className="inbox-day">
          <div className="pop-label">{label(d)}</div>
          {items.filter((o) => day(o) === d).map((o) => (
            <div key={o.id} className="inbox-item">
              <button className="inbox-text" onClick={() => app.open(o.id)}>
                <b>{name(o)}</b>
                {(o.props?.[tp] ?? []).map((t) => <Pill key={t} name={t} color={tagCol?.options?.find((x) => x.name === t)?.color} />)}
                {o.content?.trim() && <span className="muted"> {o.content.trim().replace(/\s+/g, ' ').slice(0, 120)}</span>}
              </button>
              <span className="muted inbox-time">{o.created ? new Date(o.created).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) : ''}</span>
              <span className="inbox-acts">
                <button className="btn-soft sm" onClick={() => setKind(o, W.PERMANENT)} title="종류를 영구 메모로 (고유 ID 자동)">영구 메모로</button>
                <button className="icon-btn sm" onClick={(e) => setPop({ kind: 'promote', o, anchor: e.currentTarget })} title="다른 종류로 승격" aria-label="다른 종류로 승격">{I.chevD}</button>
                <button className="btn-soft sm" onClick={() => merge(o)} title="기존 노트 본문 끝에 덧붙이고 이 메모는 휴지통으로">합치기</button>
                <button className="btn-soft sm" onClick={(e) => setPop({ kind: 'tags', o, anchor: e.currentTarget })}>태그</button>
                <button className="icon-btn sm" onClick={() => del(o)} title="지우기" aria-label="지우기">{I.trash}</button>
              </span>
            </div>
          ))}
        </section>
      ))}
      {pop?.kind === 'promote' && (
        <Popover anchor={pop.anchor} onClose={() => setPop(null)} width={280}>
          <div className="pop-label">어떤 노트로 승격할까요?</div>
          {W.KINDS.filter((k) => k.name !== W.FLEETING).map((k) => (
            <MenuItem key={k.name} icon={<span className="g-dot" style={{ background: `var(${kindVar(k.name)})` }} />} label={k.name} onClick={() => setKind(pop.o, k.name)}>
              <span className="mi-sub">{k.hint}</span>
            </MenuItem>
          ))}
        </Popover>
      )}
      {pop?.kind === 'tags' && tagCol && (
        <Popover anchor={pop.anchor} onClose={() => setPop(null)} width={320}>
          <ValueEditor row={pop.o} col={tagCol} onClose={() => setPop(null)} />
        </Popover>
      )}
    </div>
  );
}

export function WikiScreen({ name }) {
  if (name === 'graph') return <GraphScreen />;
  if (name === 'inbox') return <InboxScreen />;
  return <div className="page"><h1 className="page-title">화면을 찾을 수 없어요</h1></div>;
}
