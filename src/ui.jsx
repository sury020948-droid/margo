// 공통 UI 부품: 아이콘, 팝오버, 메뉴, 앱 컨텍스트
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { getStatus, onStatus } from './store.js';

// 저장 상태(store.js) — 바뀌어도 이걸 쓰는 곳만 다시 그림
export const useStatus = () => useSyncExternalStore(onStatus, getStatus);

export const AppCtx = createContext(null);
export const useApp = () => useContext(AppCtx);
export const HostCtx = createContext(null); // 지금 편집 중인 페이지 id (에디터 안 블록에서 사용)

export const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

const svg = (d, w = 16) => (
  <svg viewBox="0 0 20 20" width={w} height={w} fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
// 노션식 선 아이콘: 페이지 icon 값이 'icon:이름:색'(예: icon:star:blue)이면 이모지 대신 한 색의 선 그림으로 그림
export const ICON_D = {
  page: 'M5.5 3h6l3 3v11h-9zM11.5 3v3h3M8 10h4.5M8 13h4.5',
  note: 'M4 16l1-4 8.5-8.5 3 3L8 15zM12 5l3 3',
  book: 'M3.5 4.5c2-1 4.5-1 6.5.5v11.5c-2-1.5-4.5-1.5-6.5-.5zM16.5 4.5c-2-1-4.5-1-6.5.5v11.5c2-1.5 4.5-1.5 6.5-.5z',
  bookmark: 'M6 3h8v14l-4-3-4 3z',
  folder: 'M3 5h5l1.5 2H17v9H3z',
  calendar: 'M4 5h12v11H4zM4 8.5h12M7 3v3M13 3v3',
  clock: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM10 6v4l2.5 2',
  check: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM7 10.2l2 2 4-4.4',
  star: 'M10 3l2.2 4.5 4.8.7-3.5 3.4.8 4.9L10 14.2l-4.3 2.3.8-4.9L3 8.2l4.8-.7z',
  heart: 'M10 16.5S3 12.5 3 7.8A3.5 3.5 0 0 1 10 6a3.5 3.5 0 0 1 7 1.8c0 4.7-7 8.7-7 8.7z',
  flag: 'M5 17V3.5M5 4h9l-2 3.5 2 3.5H5',
  target: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM10 13.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM10 10h.01',
  bulb: 'M7.5 14h5M8 17h4M10 3a5 5 0 0 0-3 9c.5.4.5 1 .5 2h5c0-1 0-1.6.5-2a5 5 0 0 0-3-9z',
  fire: 'M10 17c3 0 5-2 5-5 0-3-2.5-5-3.5-8-1 2-2 3-3 3.5C7.5 6 7 5 7 5c-1.5 2-2 4-2 7 0 3 2 5 5 5z',
  rocket: 'M11.5 3.5h5v5L12 14 6 8zM6 8l-2.5.5-1 2.5 3 .5M12 14l-.5 2.5-2.5 1-.5-3M6.5 13.5L4 16',
  chat: 'M4 4h12v9H8l-4 3z',
  mail: 'M3 5h14v10H3zM3 5l7 6 7-6',
  bell: 'M5 13.5V9a5 5 0 0 1 10 0v4.5l1.5 1.5h-13zM8.5 17h3',
  cross: 'M10 2.5v15M5.5 7h9',
  music: 'M7.5 15V5l9-2v10M7.5 15a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM16.5 13a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  camera: 'M3 6.5h3l1.5-2h5l1.5 2h3V16H3zM10 13.5a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6z',
  home: 'M3.5 9L10 3.5 16.5 9v7.5h-4.5V12H8v4.5H3.5z',
  leaf: 'M4 16C4 9 8 4 16 4c0 8-5 12-12 12zM4 16l6-6',
  sun: 'M10 13.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM10 2v2M10 16v2M2 10h2M16 10h2M4.3 4.3l1.4 1.4M14.3 14.3l1.4 1.4M4.3 15.7l1.4-1.4M14.3 5.7l1.4-1.4',
  moon: 'M16 12.2A6.5 6.5 0 0 1 7.8 4a6.5 6.5 0 1 0 8.2 8.2z',
  coffee: 'M4 7h10v5a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4zM14 8.5h1a2 2 0 0 1 0 4h-1.2M7 3v2M10 3v2',
  chart: 'M3 17h14M5.5 14v-4M10 14V5M14.5 14V8',
  wallet: 'M3 6h13v10H3zM3 6l10-2.5V6M13 11h.01',
  cap: 'M2 8l8-4 8 4-8 4zM5 9.5V13c1.5 1.3 3.2 2 5 2s3.5-.7 5-2V9.5',
  user: 'M10 9.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 17c0-3 2.7-5 6-5s6 2 6 5',
  users: 'M7.5 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM2.5 16c0-2.5 2.2-4.2 5-4.2s5 1.7 5 4.2M13 4.2a2.5 2.5 0 0 1 0 4.6M14.5 12c1.8.4 3 1.8 3 4',
  globe: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM3 10h14M10 3c2 2 2.8 4.5 2.8 7s-.8 5-2.8 7c-2-2-2.8-4.5-2.8-7S8 5 10 3z',
  pin: 'M10 17.5s-5-4.6-5-9a5 5 0 0 1 10 0c0 4.4-5 9-5 9zM10 10.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  gift: 'M3.5 7.5h13V10h-13zM4.5 10h11v7h-11zM10 7.5V17M10 7.5S9 4 7 4.5 7 7.5 10 7.5zM10 7.5s1-3.5 3-3 0 3-3 3z',
  smile: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM7 11.5c.8 1.2 1.8 1.8 3 1.8s2.2-.6 3-1.8M7.5 8h.01M12.5 8h.01',
  gear: 'M10 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4',
  search: 'M9 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM17 17l-3.8-3.8',
  link: 'M8.5 11.5a3.5 3.5 0 0 0 5 0l2.5-2.5a3.5 3.5 0 0 0-5-5l-1 1M11.5 8.5a3.5 3.5 0 0 0-5 0L4 11a3.5 3.5 0 0 0 5 5l1-1',
  code: 'M7 6l-4 4 4 4M13 6l4 4-4 4',
  lock: 'M5 9h10v8H5zM7 9V6.5a3 3 0 0 1 6 0V9',
};
export const I = {
  search: svg(ICON_D.search),
  plus: svg('M10 4v12M4 10h12'),
  home: svg(ICON_D.home),
  stack: svg('M3 6.5l7-3.5 7 3.5-7 3.5zM3 10l7 3.5 7-3.5M3 13.5l7 3.5 7-3.5'),
  page: svg(ICON_D.page),
  db: svg('M3 4h14v12H3zM3 8h14M3 12h14M8 4v12'),
  tpl: svg('M4 3h12v14H4zM7 7h6M7 10h6M7 13h3'),
  moon: svg(ICON_D.moon),
  star: svg(ICON_D.star),
  chevR: svg('M8 5l5 5-5 5'),
  chevD: svg('M5 8l5 5 5-5'),
  chevL: svg('M12 5l-5 5 5 5'),
  chevsL: svg('M10 5l-5 5 5 5M15 5l-5 5 5 5'),
  menu: svg('M3.5 6h13M3.5 10h13M3.5 14h13'),
  more: svg('M5 10h.01M10 10h.01M15 10h.01', 18),
  trash: svg('M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11'),
  undo: svg('M7 5L3.5 8.5 7 12M4 8.5h7.5a4.5 4.5 0 010 9H9'),
  redo: svg('M13 5l3.5 3.5L13 12M16 8.5H8.5a4.5 4.5 0 000 9H11'),
  indent: svg('M4 5h12M10 9h6M10 12h6M4 16h12M4 8l3 2.5L4 13'),
  outdent: svg('M4 5h12M10 9h6M10 12h6M4 16h12M7 8l-3 2.5L7 13'),
  shuffle: svg('M3 6h3.5l7 8H17M3 14h3.5l7-8H17M15 4l2 2-2 2M15 12l2 2-2 2'),
  x: svg('M5 5l10 10M15 5L5 15'),
  filter: svg('M3 5h14M6 10h8M8.5 15h3'),
  sort: svg('M6 4v12M3 13l3 3 3-3M14 16V4M11 7l3-3 3 3'),
  group: svg('M3 4h6v5H3zM11 4h6v5h-6zM3 11h6v5H3zM11 11h6v5h-6z'),
  eye: svg('M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10zM10 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z'),
  eyeOff: svg('M3 3l14 14M8.5 5c.5-.1 1-.2 1.5-.2 5 0 8 5.2 8 5.2s-.8 1.4-2.3 2.8M5.3 6.4C3.3 7.8 2 10 2 10s3 5.5 8 5.5c1.3 0 2.5-.4 3.5-.9'),
  open: svg('M11 4h5v5M16 4l-7 7M14 11v5H4V6h5'),
  gear: svg(ICON_D.gear),
  up: svg('M10 15V5M5 10l5-5 5 5', 14),
  down: svg('M10 5v10M5 10l5 5 5-5', 14),
  check: svg('M4 10.5l4 4 8-9'),
  link: svg(ICON_D.link),
  cols: svg('M3 4h14v12H3zM8 4v12M12 4v12'),
  table: svg('M3 4h14v12H3zM3 8h14M3 12h14M8 8v8'),
  board: svg('M3 4h4v12H3zM8 4h4v8H8zM13 4h4v10h-4z'),
  gallery: svg('M3 4h6v5H3zM11 4h6v5h-6zM3 11h6v5H3zM11 11h6v5h-6z'),
  calendar: svg(ICON_D.calendar),
  list: svg('M7 5h10M7 10h10M7 15h10M3.5 5h.01M3.5 10h.01M3.5 15h.01'),
  image: svg('M3 4h14v12H3zM3 13l4-4 3 3 2-2 5 5M13 8h.01'),
  inbox: svg('M3 11l2.5-7h9L17 11v5H3zM3 11h4l1 2h4l1-2h4'),
  graph: svg('M3 5a2 2 0 1 0 4 0a2 2 0 1 0-4 0M13 6a2 2 0 1 0 4 0a2 2 0 1 0-4 0M8 15a2 2 0 1 0 4 0a2 2 0 1 0-4 0M6 7l3 6M14 8l-3 5M7 5.2l6 .6'),
  dice: svg('M4 4h12v12H4zM7.5 7.5h.01M12.5 7.5h.01M10 10h.01M7.5 12.5h.01M12.5 12.5h.01'),
  mindmap: svg('M10 3v4M10 7L4.5 12M10 7l5.5 5M4.5 12a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6zM15.5 12a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6zM10 1.4a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z'),
};
I.dots = (
  <svg viewBox="0 0 20 20" width={16} height={16} fill="currentColor" aria-hidden="true">
    {[5, 10, 15].flatMap((y) => [7.5, 12.5].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.4" />))}
  </svg>
);
export const VIEW_ICON = { table: I.table, board: I.board, gallery: I.gallery, calendar: I.calendar, list: I.list, mindmap: I.mindmap, free: svg('M3 4h14v12H3zM5.5 6.5h4v3h-4zM10.5 10.5h4v3h-4z') };

export const ICON_COLORS = { gray: '#91918e', brown: '#9f6b53', orange: '#d9730d', yellow: '#cb912f', green: '#448361', blue: '#337ea9', purple: '#9065b0', pink: '#c14c8a', red: '#d44c47' };
export const lineIcon = (s) => {
  const m = /^icon:([a-z]+)(?::([a-z]+))?$/.exec(s ?? '');
  return m && ICON_D[m[1]] ? { name: m[1], color: ICON_COLORS[m[2]] ? m[2] : 'gray' } : null;
};
// 이모지면 그대로, 선 아이콘이면 글자 크기(1em)만 한 SVG
export function Glyph({ icon }) {
  const li = lineIcon(icon);
  if (!li) return icon ?? null;
  return (
    <svg className="line-icon" viewBox="0 0 20 20" width="1em" height="1em" fill="none" stroke={ICON_COLORS[li.color]} strokeWidth="1.6"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICON_D[li.name]} /></svg>
  );
}
// SVG <text>·문자열 안처럼 그림을 못 넣는 곳: 선 아이콘은 빼고 이모지만
export const iconText = (icon) => (lineIcon(icon) ? '' : icon ?? '');

export const objIcon = (o) => (o?.icon ? <span className="emoji"><Glyph icon={o.icon} /></span> : o?.kind === 'database' ? I.db : o?.kind === 'template' ? I.tpl : I.page);

// 닫힘 애니메이션: 'closing' 클래스를 붙여 ease-in으로 사라지게 한 뒤(--dur-fast) 실제로 닫음
export const EXIT_MS = 150;
export function useExit(onClose) {
  const [closing, setClosing] = useState(false);
  const latest = useRef(onClose);
  latest.current = onClose;
  const started = useRef(false);
  const exit = useCallback((...args) => {
    if (started.current) return;
    started.current = true;
    setClosing(true);
    setTimeout(() => latest.current(...args), EXIT_MS);
  }, []);
  return [closing, exit];
}

// ── 확인 창·알림 ─────────────────────────────────────────
// 브라우저 기본 창(alert·confirm)은 회색 상자에 사이트 주소까지 같이 떠서 앱 모양으로 대신 띄움. 화면은 App의 <Notices/>가 맡고,
// React 밖(store.js)에서도 'notes:notice' 신호로 부를 수 있음
//   ask({ title, body, ok: '삭제', danger: true }) → 확인 true · 취소/바깥/Esc false로 풀리는 Promise
//   ask({ title, body, cancel: false }) → 확인 버튼 하나(알림 창)
//   toast('글') → 화면 아래에 잠깐 떴다 사라짐. toast('글', [{ label: '열기', run }]) → 누를 수 있는 버튼도
const notice = (detail) => dispatchEvent(new CustomEvent('notes:notice', { detail }));
export const ask = (opts) => new Promise((resolve) => notice({ ...opts, resolve }));
export const toast = (text, actions) => notice({ toast: text, actions });
// 링크 누르기: Alt·Ctrl·Cmd를 같이 누르면 오른쪽 사이드로(읽던 화면 그대로), 아니면 이동
export const openOrPeek = (app, id, e) => (e?.altKey || e?.ctrlKey || e?.metaKey ? app.peek(id, 'side') : app.open(id));

let noticeId = 0;
export function Notices() {
  const [dialogs, setDialogs] = useState([]); // 여러 개면 차례로 하나씩
  const [toasts, setToasts] = useState([]);
  useEffect(() => {
    const on = ({ detail }) => (detail.toast ? setToasts : setDialogs)((l) => [...l, { ...detail, id: ++noticeId }]);
    addEventListener('notes:notice', on);
    return () => removeEventListener('notes:notice', on);
  }, []);
  const drop = (set, id) => set((l) => l.filter((x) => x.id !== id));
  const d = dialogs[0];
  return (
    <>
      {d && <Dialog key={d.id} d={d} onDone={() => drop(setDialogs, d.id)} />}
      <div className="toasts" aria-live="polite">{toasts.map((t) => <Toast key={t.id} text={t.toast} actions={t.actions} onDone={() => drop(setToasts, t.id)} />)}</div>
    </>
  );
}

function Dialog({ d, onDone }) {
  const [closing, exit] = useExit(onDone);
  const done = (ok) => { d.resolve?.(ok); exit(); };
  useEffect(() => {
    const prev = document.activeElement;
    // window에서 먼저 받고 멈춤 → 아래에 열린 팝오버가 Esc를 같이 받아 닫히지 않게
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
    addEventListener('keydown', key, true);
    return () => { removeEventListener('keydown', key, true); if (prev?.isConnected) prev.focus?.({ preventScroll: true }); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={`overlay dlg-wrap${closing ? ' closing' : ''}`} onPointerDown={() => done(false)}>
      <div className="palette dlg" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title" onPointerDown={(e) => e.stopPropagation()}>
        <h2 id="dlg-title" className="dlg-title">{d.title}</h2>
        {d.body && <div className="dlg-body">{d.body}</div>}
        <div className="dlg-btns">
          {d.cancel !== false && <button className="btn-soft" onClick={() => done(false)}>{d.cancel ?? '취소'}</button>}
          <button autoFocus className={`btn-primary${d.danger ? ' danger' : ''}`} onClick={() => done(true)}>{d.ok ?? '확인'}</button>
        </div>
      </div>
    </div>
  );
}

// 글 길이에 맞춰 2.5~8초(버튼이 있으면 3초 더) 보여 줌. 누르면 바로 닫힘
function Toast({ text, actions, onDone }) {
  const [closing, exit] = useExit(onDone);
  useEffect(() => { const t = setTimeout(exit, Math.min(8000, 2500 + text.length * 60) + (actions ? 3000 : 0)); return () => clearTimeout(t); }, [exit, text, actions]);
  return (
    <div className={`toast${closing ? ' closing' : ''}`} onClick={() => exit()}>
      {text}
      {actions?.map((a) => <button key={a.label} className="toast-act" onClick={a.run}>{a.label}</button>)}
    </div>
  );
}

// ── 팝오버 (버튼 아래에 뜨는 작은 창) ─────────────────────
let depthCounter = 0;
export function Popover({ anchor, onClose, children, width = 260, className = '' }) {
  const ref = useRef();
  const [depth] = useState(() => ++depthCounter);
  const [pos, setPos] = useState(null);
  const [closing, exit] = useExit(onClose);
  useLayoutEffect(() => {
    const place = () => {
      if (!anchor?.isConnected) return;
      const r = anchor.getBoundingClientRect();
      const w = Math.min(width, innerWidth - 16);
      const h = ref.current?.offsetHeight ?? 200;
      let top = r.bottom + 4;
      if (top + h > innerHeight - 8 && r.top - h - 4 > 8) top = r.top - h - 4;
      setPos({ left: Math.max(8, Math.min(r.left, innerWidth - w - 8)), top: Math.max(8, Math.min(top, innerHeight - h - 8)), width: w });
    };
    place();
    const ro = new ResizeObserver(place);
    if (ref.current) ro.observe(ref.current);
    return () => ro.disconnect();
  }, [anchor, width]);
  useEffect(() => {
    const down = (e) => {
      if (e.target.closest?.('.dlg-wrap')) return; // 이 팝오버에서 띄운 확인 창을 누른 것 (취소하면 팝오버는 그대로)
      const pop = e.target.closest?.('.pop');
      if (pop && Number(pop.dataset.depth) >= depth) return; // 자기 자신 또는 위에 뜬 팝오버
      if (anchor?.contains(e.target)) return;
      exit();
    };
    // Esc로 닫으면 연 단추(표 칸 등)로 포커스를 돌려줌 → 키보드로 이어서 이동. 바깥을 눌러 닫을 땐 누른 곳 그대로
    const key = (e) => { if (e.key === 'Escape' && depth === depthCounter) { e.stopPropagation(); exit(); anchor?.focus?.({ preventScroll: true }); } };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('keydown', key, true);
    };
  }, [anchor, exit, depth]);
  useEffect(() => () => { depthCounter--; }, []);
  return createPortal(
    <div ref={ref} className={`pop ${className}${closing ? ' closing' : ''}`} data-depth={depth}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? 0, width: pos?.width ?? width }}>
      {children}
    </div>,
    document.body,
  );
}

// ── 끌어 옮기기 공통 (사이드바·표 열·표 행) ─────────────────────
// HTML5 드래그는 안드로이드 터치에서 안 되고 에디터 안(인라인 DB)에선 에디터가 가로채므로 포인터 이벤트로 직접:
// 마우스는 5px 움직이면, 터치(태블릿·폰)는 0.4초 길게 누르면 시작. 길게 누르기 전에 움직이면 그냥 스크롤.
// locate(x, y, 끄는 id) → 놓을 자리(아무 값) 또는 null. 놓으면 onDrop(끄는 id, 자리).
export function usePressDrag(locate, onDrop) {
  const [drag, setDrag] = useState(null); // { id, over }
  const st = useRef(null);
  const fns = useRef();
  fns.current = { locate, onDrop };
  useEffect(() => {
    const move = (e) => {
      const s = st.current;
      if (!s || e.pointerId !== s.pid) return;
      if (!s.active) {
        if (Math.hypot(e.clientX - s.x, e.clientY - s.y) < (s.touch ? 8 : 5)) return;
        if (s.touch) { clearTimeout(s.timer); st.current = null; return; }
        s.active = true;
      }
      const over = fns.current.locate(e.clientX, e.clientY, s.id);
      if (JSON.stringify(over) !== JSON.stringify(s.over) || !s.shown) { s.over = over; s.shown = true; setDrag({ id: s.id, over }); }
    };
    const up = (e) => {
      const s = st.current;
      if (!s || e.pointerId !== s.pid) return;
      clearTimeout(s.timer);
      st.current = null;
      if (!s.active) return;
      setDrag(null);
      if (s.over) fns.current.onDrop(s.id, s.over);
      // 끌기를 마치며 생기는 클릭이 페이지·메뉴를 열지 않게
      const eat = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
      addEventListener('click', eat, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', eat, { capture: true }), 50);
    };
    const touchmove = (e) => { if (st.current?.active) e.preventDefault(); }; // 끄는 동안 화면이 스크롤되지 않게
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
    addEventListener('touchmove', touchmove, { passive: false });
    return () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
      removeEventListener('touchmove', touchmove);
    };
  }, []);
  const start = useCallback((e, id) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const s = { id, pid: e.pointerId, x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse', active: false };
    if (s.touch) s.timer = setTimeout(() => { s.active = true; s.shown = true; navigator.vibrate?.(15); setDrag({ id, over: null }); }, 400);
    st.current = s;
  }, []);
  const dragging = useCallback(() => !!st.current?.active, []);
  return { drag, start, dragging };
}
// 대상 요소 안에서 포인터가 앞쪽 절반인지(위·왼쪽) — 놓을 자리 계산용
export const firstHalf = (el, x, y, horizontal) => { const r = el.getBoundingClientRect(); return horizontal ? x < r.left + r.width / 2 : y < r.top + r.height / 2; };
// 목록 끌어 순서 바꾸기 (속성·옵션·정렬·보기 탭·템플릿·카드): 목록을 감싼 요소에 ref, 항목에 data-i={번째}, 끄는 곳에 start(e, 번째).
// 놓으면 onMove(옮길 번째, 대상 번째, 대상의 뒤쪽이면 true). cls(번째) → 놓일 자리 선(drop-before·after)·끄는 항목(dragging)
export function useListDrag(onMove, horizontal) {
  const ref = useRef();
  const { drag, start, dragging } = usePressDrag((x, y, i) => {
    const el = document.elementFromPoint(x, y)?.closest('[data-i]');
    return el && ref.current?.contains(el) && Number(el.dataset.i) !== i ? { i: Number(el.dataset.i), after: !firstHalf(el, x, y, horizontal) } : null;
  }, (i, over) => onMove(i, over.i, over.after));
  const cls = (i) => (drag?.over?.i === i ? (drag.over.after ? ' drop-after' : ' drop-before') : drag?.id === i ? ' dragging' : '');
  return { ref, start, dragging, cls, move: onMove };
}
// ⋮⋮ 손잡이 (useListDrag): 끌어서(태블릿은 길게 눌러) 순서 바꾸기, 키보드는 ↑↓로 한 칸씩
export function Grip({ dnd, i, n }) {
  const key = (e) => {
    const d = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!d || i + d < 0 || i + d >= n) return;
    e.preventDefault();
    dnd.move(i, i + d, d > 0);
  };
  return (
    <button type="button" className="icon-btn sm drag-dots" aria-label="순서 바꾸기" title="끌어서(태블릿은 길게 눌러) 순서 바꾸기 · 키보드는 ↑↓"
      onPointerDown={(e) => dnd.start(e, i)} onContextMenu={(e) => e.preventDefault()} onKeyDown={key}>{I.dots}</button>
  );
}

// 팝오버 열고 닫기 도우미: const [anchor, open, close] = usePop();
export function usePop() {
  const [anchor, setAnchor] = useState(null);
  return [anchor, (e) => { e.stopPropagation(); setAnchor(e.currentTarget); }, () => setAnchor(null), setAnchor];
}

export function MenuItem({ icon, label, hint, onClick, danger, active, children }) {
  return (
    <button className={`mi${danger ? ' danger' : ''}${active ? ' active' : ''}`} onClick={onClick}>
      {icon && <span className="mi-icon">{icon}</span>}
      <span className="mi-label">{label}</span>
      {hint && <span className="mi-hint">{hint}</span>}
      {children}
    </button>
  );
}

export function Pill({ name, color = 'default', onRemove }) {
  return (
    <span className={`pill col-${color}`}>
      {name}
      {onRemove && <button onClick={(e) => { e.stopPropagation(); onRemove(); }} aria-label={`${name} 빼기`}>{I.x}</button>}
    </span>
  );
}

// 목록에서 하나 고르기 (페이지, 데이터베이스 등). app.pick()이 띄움.
export function Picker({ title, items, onDone }) {
  const [closing, exit] = useExit(onDone);
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const shown = items.filter((it) => !q || `${it.label} ${it.sub ?? ''}`.toLowerCase().includes(q.toLowerCase())).slice(0, 80);
  useEffect(() => setI(0), [q]);
  const n = Math.max(shown.length, 1);
  const onKey = (e) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setI((i + 1) % n); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setI((i - 1 + n) % n); }
    else if (e.key === 'Enter' && shown[i]) { e.preventDefault(); onDone(shown[i]); }
    else if (e.key === 'Escape') exit(null);
  };
  return (
    <div className={`overlay${closing ? ' closing' : ''}`} onPointerDown={() => exit(null)}>
      <div className="palette" onPointerDown={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="pal-input">{I.search}<input autoFocus enterKeyHint="search" spellCheck={false} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} placeholder={title} /></div>
        <div className="pal-list">
          {shown.map((it, k) => (
            <div key={it.id ?? k} className={`pal-item${k === i ? ' on' : ''}`} onMouseMove={() => k !== i && setI(k)} onClick={() => onDone(it)}>
              <span className="sb-icon">{it.icon ?? I.page}</span>
              <span className="pal-text"><span className="t">{it.label}</span>{it.sub && <span className="sub">{it.sub}</span>}</span>
            </div>
          ))}
          {!shown.length && <div className="pal-empty">결과 없음</div>}
        </div>
      </div>
    </div>
  );
}

// 커밋형 입력: 입력 중엔 로컬 상태, Enter/포커스 해제 시 저장
// clear: 추가용 입력칸 (저장 후 비움)
export function CommitInput({ value, onCommit, multiline, className, clear, ...rest }) {
  const [v, setV] = useState(value ?? '');
  const latest = useRef({});
  const committed = useRef(null);
  latest.current = { v, value, onCommit };
  useEffect(() => { setV(value ?? ''); committed.current = null; }, [value]);
  const commit = () => {
    if (v === (value ?? '') || v === committed.current) return;
    committed.current = v;
    onCommit(v);
    if (clear) { setV(''); committed.current = null; }
  };
  // 팝오버가 바깥 클릭으로 닫혀 입력칸이 사라져도 입력한 내용은 저장
  useEffect(() => () => {
    const l = latest.current;
    if (!clear && l.v !== (l.value ?? '') && l.v !== committed.current) l.onCommit(l.v);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const Tag = multiline ? 'textarea' : 'input';
  return (
    <Tag enterKeyHint={multiline ? undefined : 'done'} {...rest} className={className} value={v} onChange={(e) => setV(e.target.value)} onBlur={(e) => { commit(); rest.onBlur?.(e); }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter' && !(multiline && e.shiftKey)) { e.preventDefault(); commit(); e.currentTarget.blur(); }
        rest.onKeyDown?.(e);
      }} />
  );
}

export const EMOJIS = '📄 📝 📓 📔 📚 📖 ✏️ 🗂️ 📁 📌 📎 🗓️ 📅 ✅ ☑️ ⭐ 🌟 💡 🔥 🎯 🏁 🚀 🧠 💭 💬 ❤️ 🙏 ✝️ ⛪ 🎵 🎶 🎹 🎸 🏠 🌱 🌿 🌸 ☀️ 🌙 ☕ 🍎 🏃 💪 🧘 💰 📈 📊 🔍 🧩 🛠️ ⚙️ 🎓 🗣️ 👤 👥 🌍 ✈️ 🎁 🎉'.split(' ');

export function EmojiPicker({ anchor, onPick, onClose }) {
  // 마지막에 쓴 탭·색을 기억(이 기기만)
  const [tab, setTab] = useState(() => { try { return localStorage.getItem('icon-tab') ?? 'emoji'; } catch { return 'emoji'; } });
  const [color, setColor] = useState(() => { try { return localStorage.getItem('icon-color') ?? 'gray'; } catch { return 'gray'; } });
  const go = (t) => { setTab(t); try { localStorage.setItem('icon-tab', t); } catch { /* 무시 */ } };
  const tint = (c) => { setColor(c); try { localStorage.setItem('icon-color', c); } catch { /* 무시 */ } };
  const pick = (v) => { onPick(v); onClose(); };
  return (
    <Popover anchor={anchor} onClose={onClose} width={300}>
      <div className="pop-row">
        <div className="db-tabs grow" role="tablist">
          <button role="tab" aria-selected={tab === 'emoji'} className={tab === 'emoji' ? 'on' : ''} onClick={() => go('emoji')}>이모지</button>
          <button role="tab" aria-selected={tab === 'icon'} className={tab === 'icon' ? 'on' : ''} onClick={() => go('icon')}>아이콘</button>
        </div>
        <button className="btn-soft sm danger" onClick={() => pick(null)}>{I.trash}제거</button>
      </div>
      {tab === 'emoji' ? (
        <>
          <div className="emoji-grid">
            {EMOJIS.map((e) => <button key={e} onClick={() => pick(e)}>{e}</button>)}
          </div>
          <div className="pop-row">
            <CommitInput clear placeholder="직접 입력 (이모지 붙여넣기)" onCommit={(v) => { if (v.trim()) pick(v.trim()); }} />
          </div>
        </>
      ) : (
        <>
          <div className="icon-colors">
            {Object.entries(ICON_COLORS).map(([c, hex]) => (
              <button key={c} className={c === color ? 'on' : ''} style={{ background: hex }} onClick={() => tint(c)} aria-label={c} />
            ))}
          </div>
          <div className="emoji-grid">
            {Object.keys(ICON_D).map((n) => <button key={n} onClick={() => pick(`icon:${n}:${color}`)} aria-label={n}><Glyph icon={`icon:${n}:${color}`} /></button>)}
          </div>
        </>
      )}
    </Popover>
  );
}
