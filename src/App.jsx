import { flushSync } from 'react-dom';
import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as S from './store.js';
import * as M from './model.js';
import * as R from './random.js';
import { AppCtx, useApp, I, MOD, objIcon, Popover, MenuItem, Picker, useExit, EXIT_MS, EmojiPicker, Glyph, CommitInput, usePressDrag, firstHalf, ask, toast, Notices, useStatus } from './ui.jsx';
import { PageView } from './Page.jsx';
import { useMore, cut } from './Database.jsx';
import * as W from './wiki.js';
import { WikiSection, WikiHome, WikiNotePage, WikiScreen, SCREENS } from './Wiki.jsx';
import { SettingsScreen } from './Settings.jsx';
import { bootFonts } from './fonts.js';
import { useReadOnly, toggleReadOnly } from './readonly.js';
import { startLineSnap } from './lineSnap.js';
import { undoRedo, jumpTo } from './Editor.jsx';

const parseHash = () => location.hash.match(/^#\/p\/(.+)$/)?.[1] ?? null;
const parseScreen = () => location.hash.match(/^#\/w\/(\w+)$/)?.[1] ?? null; // LLM 위키 화면 (그래프·인박스)
const STATUS = { saved: '저장됨', saving: '저장 중…', offline: '오프라인 · 기기에 보관 중', login: '로그인 필요 · 기기에 보관 중' };

function useMedia(q) {
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const mq = matchMedia(q), f = (e) => setM(e.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, [q]);
  return m;
}

// 테마: 기본은 기기(OS) 설정을 따르고, 설정 탭에서 라이트/다크로 고정할 수도 있음
// night(슈퍼 다크)가 켜져 있으면 저장된 설정은 그대로 두고 화면에만 다크를 씀
function useTheme(night) {
  const os = useMedia('(prefers-color-scheme: dark)');
  const [pref, setPref] = useState(() => { try { return localStorage.getItem('theme') ?? 'system'; } catch { return 'system'; } });
  const eff = night ? 'dark' : pref;
  useLayoutEffect(() => {
    if (eff === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.dataset.theme = eff;
    // 메타 태그도 같이 바꿔야 삼성인터넷 등 일부 브라우저의 강제 다크모드가 제대로 빠짐(CSS만으론 부족)
    document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', eff === 'system' ? 'light dark' : `only ${eff}`);
  }, [eff]);
  useEffect(() => { try { localStorage.setItem('theme', pref); } catch { /* 무시 */ } }, [pref]);
  return [pref, setPref, eff === 'system' ? os : eff === 'dark'];
}

// 슈퍼 다크: 노트 디자인·테마와 따로 켜고 끄는 야간 모드(클래식 줄노트 + 아주 어두운 색). 이 기기에만 저장
function useNight() {
  const [night, setNight] = useState(() => { try { return localStorage.getItem('night') === '1'; } catch { return false; } });
  useLayoutEffect(() => {
    if (night) document.documentElement.dataset.night = '';
    else document.documentElement.removeAttribute('data-night');
    try { localStorage.setItem('night', night ? '1' : '0'); } catch { /* 무시 */ }
  }, [night]);
  return [night, setNight];
}

// 노트 디자인: 기본 / 클래식(줄노트). 이 기기에만 저장. 그리기 전에 적용해서 새로 열 때 기본 디자인이 번쩍이지 않게
function useNoteDesign(dark, night) {
  const [note, setNote] = useState(() => { try { return (v => v === 'classic' ? v : 'basic')(localStorage.getItem('note-design')); } catch { return 'basic'; } });
  const eff = night ? 'classic' : note; // 슈퍼 다크는 늘 클래식 모양
  useLayoutEffect(() => {
    if (eff !== 'basic') document.documentElement.dataset.note = eff;
    else document.documentElement.removeAttribute('data-note');
  }, [eff]);
  useEffect(() => { try { localStorage.setItem('note-design', note); } catch { /* 무시 */ } }, [note]);
  // 클래식: 무엇을 넣든 블록이 괘선에서 시작하도록 높이를 32px 배수로 맞춤
  useEffect(() => (eff === 'classic' ? startLineSnap() : undefined), [eff]);
  // 휴대폰 상단 상태 표시줄 색도 종이 색에 맞춤 (useTheme의 data-theme 적용이 끝난 뒤에 읽어야 해서 useEffect)
  useEffect(() => {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', bg));
  }, [eff, dark, night]);
  return [note, setNote];
}

function ReadOnlyBtn() {
  const ro = useReadOnly();
  const t = ro ? '읽기 전용 끄기 (화면 키보드가 올라와요)' : '읽기 전용 켜기 (화면 키보드가 안 올라와요)';
  return <button className={`icon-btn${ro ? ' on' : ''}`} onClick={toggleReadOnly} title={t} aria-label={t} aria-pressed={ro}>{I.eye}</button>;
}
const NightBtn = ({ night, setNight, sm }) => (
  <button className={`icon-btn${sm ? ' sm' : ''}${night ? ' on' : ''}`} onClick={() => setNight(!night)} title={night ? '슈퍼 다크 끄기' : '슈퍼 다크 켜기'} aria-label={night ? '슈퍼 다크 끄기' : '슈퍼 다크 켜기'} aria-pressed={night}>{I.moon}</button>
);

// 앱 설치: 크롬이 설치 신호를 줬으면 설치 창을 띄우고, 아니면 어디가 막혔는지 보여줌
export async function installApp() {
  if (window.installPrompt) { window.installPrompt.prompt(); return; }
  const standalone = matchMedia('(display-mode: standalone)').matches;
  const reg = await navigator.serviceWorker?.getRegistration().catch(() => null);
  const manifest = await fetch('/manifest.webmanifest').then((r) => r.ok, () => false);
  const checks = [ // [통과?, 항목, 안 되면 할 일]
    [isSecureContext, `안전한 주소 (${location.origin})`, 'http://localhost:3456 으로 열어 주세요'],
    ['serviceWorker' in navigator, '브라우저가 오프라인 기능 지원'],
    [reg?.active, '오프라인 기능(서비스 워커) 작동', '새로고침 후 다시 시도'],
    [navigator.serviceWorker?.controller, '이 화면을 오프라인 기능이 담당', '새로고침 한 번'],
    [manifest, '앱 정보 파일(manifest)'],
  ];
  ask({
    title: standalone ? '이미 설치된 앱으로 실행 중이에요' : '아직 설치할 수 없어요',
    body: <>
      {!standalone && '크롬이 아직 설치 가능 신호를 보내지 않았어요. ✕ 표시된 항목을 확인해 주세요.'}
      <ul className="dlg-checks">
        {checks.map(([ok, label, fix]) => <li key={label} className={ok ? 'ok' : 'no'}>{ok ? I.check : I.x}<span>{label}{!ok && fix ? ` → ${fix}` : ''}</span></li>)}
      </ul>
      모두 통과인데도 버튼이 안 생기면 크롬 ⋮ 메뉴 → 「홈 화면에 추가」 → 「설치」를 골라 주세요. 이미 설치했다면 크롬 메뉴에 설치 항목이 나오지 않으니 앱 목록을 확인해 주세요.
    </>,
    cancel: false,
  });
}

// 「방금 · 5분 전 · 3시간 전 · 어제 · 3일 전」, 일주일 넘으면 날짜
const rel = new Intl.RelativeTimeFormat('ko', { numeric: 'auto' });
function ago(s) {
  if (!s) return '';
  const min = (Date.now() - new Date(s)) / 6e4;
  if (min < 1) return '방금';
  if (min < 60) return rel.format(-Math.floor(min), 'minute');
  if (min < 1440) return rel.format(-Math.floor(min / 60), 'hour');
  const days = Math.round((Date.parse(M.today()) - Date.parse(M.ymd(new Date(s)))) / 864e5); // 달력 날짜 차이 (어제 23시도 「어제」)
  return days < 7 ? rel.format(-days, 'day') : new Date(s).toLocaleDateString('ko-KR', { dateStyle: 'medium' });
}


export default function App() {
  const [objs, setObjs] = useState(S.cached);
  const ref = useRef(objs);
  const setStatus = S.setStatus; // 저장 상태는 store.js가 들고 있음 → 바뀌어도 App 전체를 다시 안 그림 (SaveStatus·LoginGate만)
  const [synced, setSynced] = useState(false); // 서버와 처음 한 번 맞춰 봤는지 (그 전엔 못 찾은 페이지도 「찾을 수 없어요」 대신 로딩 모양)
  const [routeId, setRouteId] = useState(parseHash);
  const [screen, setScreen] = useState(parseScreen);
  const [palette, setPalette] = useState(false);
  const nav = useNav();
  const [picker, setPicker] = useState(null);
  const [peek, setPeek] = useState(null); // DB 항목 미리 보기 { id, mode: 'side'|'center' }
  const narrow = useMedia('(max-width: 899px)');
  const [night, setNight] = useNight();
  const [theme, setTheme, dark] = useTheme(night);
  const [note, setNote] = useNoteDesign(dark, night);
  // 넓은 화면에서 접고 편 상태는 이 기기에 기억 (좁은 화면은 늘 닫힌 채 시작)
  const sbPref = () => { try { return localStorage.getItem('sidebar') !== '0'; } catch { return true; } };
  const [sidebar, setSidebar] = useState(() => !narrow && sbPref());
  useEffect(() => {
    if (!narrow) try { localStorage.setItem('sidebar', sidebar ? '1' : '0'); } catch { /* 저장 못 해도 동작엔 지장 없음 */ }
  }, [sidebar]); // eslint-disable-line react-hooks/exhaustive-deps
  const [sbClosing, setSbClosing] = useState(false);
  const [installable, setInstallable] = useState(() => !!window.installPrompt);
  useEffect(() => {
    const f = () => setInstallable(!!window.installPrompt);
    addEventListener('notes:installable', f);
    return () => removeEventListener('notes:installable', f);
  }, []);
  const closeSidebar = () => {
    if (!narrow) { setSidebar(false); return; }
    setSbClosing(true); // 좁은 화면: 밀려 나가는 애니메이션 뒤에 닫기
    setTimeout(() => { setSidebar(false); setSbClosing(false); }, EXIT_MS);
  };
  const [openSet, setOpenSet] = useState(() => new Set()); // 처음엔 모두 접힘 (지금 보는 페이지의 조상만 아래에서 펼침)
  const flushTimer = useRef();
  const booted = useRef(false);

  const ctxCache = useRef({});
  const getCtx = () => {
    if (ctxCache.current.objs !== ref.current) ctxCache.current = { objs: ref.current, ctx: M.buildCtx(ref.current) };
    return ctxCache.current.ctx;
  };

  // 지금 연 페이지의 본문만 바꾼 저장이면 ver가 그대로 → app(컨텍스트)이 안 바뀌어서
  // 컨텍스트로만 다시 그리는 곳(본문 속 표·사이드바·속성 칸 등 memo)은 건너뜀. 본문을 그리는 곳(편집기·백링크)은 App과 같이 다시 그려짐
  const [ver, setVer] = useState(0);
  const curId = useRef(null);
  const setAll = (next, contentOnly) => { ref.current = next; setObjs(next); if (!contentOnly) setVer((v) => v + 1); };
  const scheduleFlush = () => {
    setStatus('saving');
    clearTimeout(flushTimer.current);
    flushTimer.current = setTimeout(() => S.flush(setStatus), 700); // 기기 사본은 서버가 받은 것만 store.js가 씀
  };

  // 저장: 화면 상태 즉시 반영 → 기기에 기록 → 잠시 뒤 서버(파일)로
  // meta: 순서·즐겨찾기처럼 내용이 아닌 변경 → '최종 편집 일시'를 그대로 둠
  const save = useCallback((list, { meta } = {}) => {
    if (!list?.length) return;
    const now = new Date().toISOString();
    const map = new Map(ref.current.map((o) => [o.id, o]));
    const out = list.map(({ meta: _stale, ...o }) => ({ ...o, updated: meta ? (map.get(o.id)?.updated ?? now) : now, created: o.created ?? map.get(o.id)?.created ?? now }));
    // 옆 보기 등 다른 페이지 본문은 제외: 뒤 화면의 갤러리 카드가 그 본문을 미리 보여 줄 수 있음
    const contentOnly = out.every((o) => o.id === curId.current && M.onlyContent(map.get(o.id), o));
    for (const o of out) map.set(o.id, o);
    setAll([...map.values()], contentOnly);
    S.queuePut(out, meta);
    scheduleFlush();
  }, []);

  const create = useCallback((partial) => {
    const o = { id: M.uid(), content: '', ...(partial.kind !== 'database' ? { fullWidth: true } : {}), ...partial }; // 새 페이지는 전체 너비가 기본
    save([o]);
    return o;
  }, [save]);

  const remove = (id) => {
    const ids = new Set(M.descendants(getCtx(), id));
    setAll(ref.current.filter((o) => !ids.has(o.id)));
    S.queueDelete([...ids]);
    scheduleFlush();
  };

  const open = useCallback((id) => {
    location.hash = id ? `#/p/${id}` : '#/';
    if (matchMedia('(max-width: 899px)').matches) setSidebar(false);
  }, []);
  const openScreen = useCallback((name) => {
    location.hash = `#/w/${name}`;
    if (matchMedia('(max-width: 899px)').matches) setSidebar(false);
  }, []);
  const pick = useCallback((opts) => new Promise((resolve) => setPicker({ ...opts, resolve })), []);
  const pageItems = () => {
    const ctx = getCtx();
    return ctx.objs.filter((o) => o.kind !== 'template')
      .map((o) => ({ id: o.id, label: o.title || '제목 없음', icon: objIcon(o), sub: ctx.byId.get(o.parent)?.title || (o.parent ? '제목 없음' : '') }));
  };

  // ── 처음 실행: 모든 항목 만들기, 반복 템플릿 채우기, 7일 지난 휴지통 비우기 ──
  // 홈은 만들지 않음: 원하는 페이지를 ⋯ 메뉴 "홈으로 설정"으로 지정해 씀
  const boot = () => {
    if (booted.current) return;
    booted.current = true;
    const ctx = getCtx();
    const cutoff = Date.now() - M.TRASH_DAYS * 864e5;
    for (const o of ctx.trash) if (new Date(o.trashed).getTime() < cutoff) remove(o.id);
    const add = [...W.ensureWiki(ctx)];
    if (!ctx.objs.some((o) => o.system === 'all')) {
      add.push(...M.newDatabase({ parent: null, title: '모든 항목', icon: '🗂️', system: 'all', order: -1, schema: { sources: 'all' } },
        { name: '전체', sorts: [{ prop: 'title', dir: 'asc' }] }));
    }
    for (const tpl of ctx.objs.filter((o) => o.kind === 'template' && o.repeat?.every)) {
      const dates = M.dueDates(tpl.repeat);
      if (!dates.length) continue;
      const parent = M.dbOf(ctx, tpl) ? tpl.parent : null;
      for (const d of dates) { // 앞서 만든 것까지 포함한 ctx로 → 관계형 반대쪽 목록이 서로 덮어쓰지 않게
        const c = M.buildCtx([...ctx.objs.filter((o) => !add.some((x) => x.id === o.id)), ...add]);
        const made = M.instantiateLinked(c, tpl, parent, d);
        for (const o of made) { const i = add.findIndex((x) => x.id === o.id); if (i >= 0) add[i] = o; else add.push(o); }
      }
      add.push({ ...tpl, repeat: { ...tpl.repeat, last: dates.at(-1) } });
    }
    save(add);
  };
  const refresh = useCallback(async () => {
    try {
      const next = await S.fetchAll(); // 바뀐 게 없으면 null
      if (next) setAll(next);
      boot();
      S.flush(setStatus);
    } catch (e) { setStatus(e.login ? 'login' : 'offline'); }
    setSynced(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 설치한 앱 아이콘을 길게 눌러 나오는 바로가기(#/new·#/search, vite.config.js shortcuts)와
  // 다른 앱의 「공유」(share_target → /?title&text&url, GET이라 action의 ?는 지워짐)로 열렸을 때. 처리하면 true
  const launch = () => {
    const q = new URLSearchParams(location.search);
    if (['title', 'text', 'url'].some((k) => q.has(k))) {
      const text = [q.get('title'), q.get('text'), q.get('url')].filter(Boolean).join('\n').trim();
      history.replaceState(null, '', '/#/w/inbox'); // 새로고침해도 또 저장되지 않게 주소에서 지움
      setRouteId(null); setScreen('inbox');
      shared.current = text || null; // 위키를 불러온 뒤(아래 effect) 넣음 — 기기 사본이 비어 있으면 아직 위키가 없음
      return true;
    }
    if (location.hash === '#/new') { history.replaceState(null, '', '#/'); newPage(); return true; }
    if (location.hash === '#/search') { history.replaceState(null, '', '#/'); setRouteId(null); setScreen(null); setPalette(true); return true; }
    return false;
  };
  const shared = useRef(null);
  useEffect(() => {
    const text = shared.current;
    if (!text || !(synced || W.wikiDb(getCtx()))) return;
    shared.current = null;
    if (W.wikiDb(getCtx())) { save([W.capture(getCtx(), text)]); toast('LLM 위키 인박스에 넣었어요'); }
    else toast('위키를 불러오지 못해 저장하지 못했어요. 인터넷에 연결한 뒤 다시 공유해 주세요.');
  }, [synced, objs]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    refresh();
    S.live(setAll); // 다른 기기의 변경을 바로 받음
    launch();
    const onHash = () => {
      if (launch()) return;
      // 좁은 화면: 페이지가 바뀌면(뒤로 가기 포함) 겹쳐 뜬 사이드바는 닫음
      const go = () => { setRouteId(parseHash()); setScreen(parseScreen()); setPeek(null); if (matchMedia('(max-width: 899px)').matches) setSidebar(false); };
      // 페이지 이동을 앱처럼 부드럽게(View Transitions, 모양은 styles.css). 지원 안 하거나 움직임 줄이기면 바로 바뀜.
      // 빨리 연달아 옮기면 앞 전환은 브라우저가 건너뜀(화면은 바뀜) → 그때 ready가 'Transition was skipped'로 거절되는 건 정상이라 받아만 둠
      if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(() => flushSync(go)).ready.catch(() => {});
      else go();
    };
    // 내릴 때: 편집기·제목이 기다리던(0.6·0.3초) 글을 바로 기기 대기열로 → 내린 채 앱이 꺼져도 안 잃음
    const onVis = () => { if (document.visibilityState === 'visible') { booted.current = false; refresh(); } else saveNow(); };
    addEventListener('hashchange', onHash);
    addEventListener('online', refresh);
    document.addEventListener('visibilitychange', onVis);
    // 다시 보내기는 보이는 창만: 같은 기기의 다른 창(설치한 앱 + 브라우저 탭)과 대기열(localStorage)을 같이 써서,
    // 뒤에 숨은 창이 같은 글을 동시에 보내면 늦게 간 쪽이 옛 기준이 돼 내 글끼리 「(충돌 사본)」이 생김
    const t = setInterval(() => document.visibilityState === 'visible' && S.pendingCount() && S.flush(setStatus), 5000);
    return () => {
      removeEventListener('hashchange', onHash);
      removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', onVis);
      clearInterval(t);
    };
  }, [refresh]);
  useEffect(() => { setSidebar(!narrow && sbPref()); }, [narrow]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { bootFonts(); }, []);

  const ctx = useMemo(() => getCtx(), [objs]); // eslint-disable-line react-hooks/exhaustive-deps
  const home = ctx.objs.find((o) => o.home);
  const current = screen ? null : routeId ? ctx.byId.get(routeId) : home ?? ctx.objs.find((o) => o.system === 'all');
  curId.current = current?.id ?? null;
  // 위키: 영구 메모가 되면 고유 ID 자동 부여 (어디서 종류를 바꿨든)
  useEffect(() => { const fix = W.missingIds(ctx); if (fix.length) save(fix); }, [ctx]); // eslint-disable-line react-hooks/exhaustive-deps
  // 검색 글자 캐시를 앱을 연 뒤 쉬는 시간에 한 번 미리 채움 (처음 명령 팔레트·검색에서 수천 개를 한꺼번에 만들지 않게)
  const warmed = useRef(false);
  useEffect(() => {
    if (warmed.current || !ctx.objs.length || !window.requestIdleCallback) return;
    let i = 0, id;
    const step = (dl) => {
      const c = getCtx();
      while (i < c.objs.length && dl.timeRemaining() > 2) M.searchLower(c, c.objs[i++]);
      if (i < c.objs.length) id = requestIdleCallback(step); else warmed.current = true;
    };
    id = requestIdleCallback(step);
    return () => cancelIdleCallback(id);
  }, [ctx]); // eslint-disable-line react-hooks/exhaustive-deps

  // 현재 페이지의 조상은 사이드바에서 펼침
  const ancestors = [];
  for (let p = current && ctx.byId.get(current.parent); p; p = ctx.byId.get(p.parent)) ancestors.unshift(p);
  if (screen && screen !== 'settings' && W.wikiDb(ctx)) ancestors.push(W.wikiDb(ctx)); // 그래프·인박스만 LLM 위키 아래
  useEffect(() => {
    if (!ancestors.length) return;
    setOpenSet((s) => { const n = new Set(s); ancestors.forEach((a) => n.add(a.id)); return n; });
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggleOpen = (id) => setOpenSet((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const app = useMemo(() => ({
    get ctx() { return getCtx(); },
    get: (id) => getCtx().byId.get(id),
    save, create, open, pick, pageItems, dark, remove, screen: openScreen, peek: (id, mode) => setPeek({ id, mode }),
    upload: S.upload, theme, setTheme, note, setNote, night, setNight,
    trash: (o) => acts.del(o), untrash: (o) => acts.restore(o),
  }), [ver, dark, theme, note, night]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveNow = () => { dispatchEvent(new Event('notes:save-now')); setTimeout(() => S.flush(setStatus)); };
  const newPage = (parent = null) => {
    saveNow(); // 부모 본문을 고치기 전에 열린 편집기의 안 저장된 글부터 (안 그러면 편집기가 남이 고친 걸로 보고 충돌 사본을 만듦)
    const p = getCtx().byId.get(parent);
    const o = p?.kind === 'database'
      ? create({ kind: 'page', parent, title: '', props: {} })
      : create({ kind: 'page', parent, title: '' });
    save(M.linkSubpage(getCtx(), o.id, null, parent)); // 부모 페이지 본문에 페이지 블록으로 보이게
    open(o.id);
  };
  // 오늘의 노트: 일기류 DB의 오늘 항목(없으면 기본 템플릿으로 새로) 또는 제목이 오늘 날짜인 페이지 (규칙은 M.dailyNote)
  const todayNote = () => {
    saveNow();
    const r = M.dailyNote(getCtx(), M.today());
    if (r.create.length) save(r.create);
    open(r.id);
  };
  const newDb = (parent = null) => { const [d, v] = M.newDatabase({ parent }); save([d, v]); open(d.id); };
  // 최근에 안 뽑힌 노트일수록 우대하는 가중치 랜덤 (언제 뽑혔는지는 이 기기에만 저장, 노트 파일은 안 건드림)
  const randomPage = () => {
    const candidates = getCtx().objs.filter((o) => o.kind === 'page' && !o.home);
    const m = R.picks();
    const target = R.pickWeighted(candidates, (o) => R.recencyWeight(m[o.id]));
    if (target) { R.markPicked(target.id); open(target.id); }
  };

  // 삭제 = 휴지통으로 (하위 페이지는 함께 숨겨짐). 7일 뒤 boot()에서 완전히 삭제.
  const del = (o) => {
    if (routeId && M.descendants(getCtx(), o.id).includes(routeId)) open(o.parent && o.kind !== 'template' ? o.parent : null);
    save([{ ...app.get(o.id), trashed: new Date().toISOString() }], { meta: true });
  };
  const restore = (o) => save([M.restored(getCtx(), getCtx().byId.get(o.id))], { meta: true });
  const purge = (o) => { if (routeId && M.descendants(getCtx(), o.id).includes(routeId)) open(null); remove(o.id); };
  // 사이드바 끌어 옮기기 (순서·위치만 바뀜 → 최종 편집 일시는 그대로)
  const reorder = (id, targetId, pos) => {
    saveNow();
    const ctx = getCtx();
    const objs = M.reorderObjs(ctx, id, targetId, pos);
    save(objs, { meta: true });
    const moved = objs.find((o) => o.id === id);
    if (moved) save(M.linkSubpage(getCtx(), id, ctx.byId.get(id).parent ?? null, moved.parent)); // 부모가 바뀌면 페이지 블록도 옮김
    if (pos === 'inside') setOpenSet((s) => new Set(s).add(targetId));
  };
  const duplicate = (o) => {
    saveNow();
    const copies = M.cloneTree(getCtx(), o.id, { title: `${o.title || '제목 없음'} (사본)` });
    save(copies);
    open(copies[0].id);
  };
  const move = async (o) => {
    const ctx = getCtx();
    const bad = new Set(M.descendants(ctx, o.id));
    const items = [{ id: '__root', label: '최상위 (사이드바 맨 위)', icon: I.home },
      ...ctx.objs.filter((x) => !bad.has(x.id) && x.kind !== 'template' && !(x.kind === 'database' && x.schema?.sources))
        .map((x) => ({ id: x.id, label: x.title || '제목 없음', icon: objIcon(x), sub: x.kind === 'database' ? '데이터베이스 (항목이 됨)' : '' }))];
    const it = await pick({ title: '어디로 옮길까요?', items });
    if (!it) return;
    saveNow();
    const cur = app.get(o.id), parent = it.id === '__root' ? null : it.id;
    save([{ ...cur, parent }, ...M.linkSubpage(getCtx(), o.id, cur.parent ?? null, parent)]);
  };
  const saveAsTemplate = (o) => {
    saveNow();
    const ctx = getCtx();
    const copies = M.cloneTree(ctx, o.id, { kind: 'template', parent: M.dbOf(ctx, o) ? o.parent : null, title: o.title, home: null });
    save(copies);
    open(copies[0].id);
  };
  const actions = { installable, del, restore, purge, reorder, duplicate, move, saveAsTemplate, newPage, newDb, randomPage, todayNote, toggleOpen,
    closeSidebar, search: () => setPalette(true),
    toggleWide: (o) => { const cur = app.get(o.id); save([{ ...cur, fullWidth: cur.fullWidth ? null : true }]); },
    toggleFav: (o) => { const cur = app.get(o.id); save([{ ...cur, favorite: cur.favorite ? null : true }], { meta: true }); },
    // 사이드바 즐겨찾기 끌어 순서 바꾸기: favorite에 순서 번호(1, 2…)
    reorderFav: (id, targetId, pos) => {
      saveNow();
      const favs = favsOf(getCtx()), at = (x) => favs.findIndex((o) => o.id === x);
      if (at(id) >= 0 && at(targetId) >= 0) save(M.renumber(M.moveItem(favs, at(id), at(targetId), pos === 'after'), 'favorite', 1), { meta: true });
    },
    setIcon: (o, icon) => save([{ ...app.get(o.id), icon }]),
    rename: (o, title) => {
      const cur = app.get(o.id);
      if (!cur || cur.title === title) return;
      save([{ ...cur, title }, ...(W.isNote(getCtx(), cur) ? W.renameLinks(getCtx(), cur.title, title, cur.id) : [])]);
    },
    setHome: (o) => save([...ctx.objs.filter((x) => x.home).map((x) => ({ ...x, home: null })), ...(o.home ? [] : [{ ...app.get(o.id), home: true }])], { meta: true }) };
  // 사이드바·app.trash에 넘기는 건 늘 같은 Proxy(부를 때 이번 그리기의 함수) → 사이드바 memo가 저장마다 안 깨지고, 오래된 함수(옛 ctx·routeId)도 안 부름
  const actRef = useRef(actions);
  actRef.current = actions;
  const acts = useMemo(() => new Proxy({}, { get: (_, k) => actRef.current[k] }), []);

  useEffect(() => {
    const onKey = (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.code === 'KeyK' || e.code === 'KeyP')) { e.preventDefault(); setPalette((o) => !o); }
      else if (mod && e.code === 'KeyS') { e.preventDefault(); saveNow(); }
      else if (e.altKey && e.code === 'KeyN') { e.preventDefault(); newPage(); }
      else if (e.altKey && e.code === 'KeyI') { e.preventDefault(); openScreen('inbox'); }
      else if (e.altKey && e.code === 'KeyR') { e.preventDefault(); randomPage(); }
      else if (e.altKey && e.code === 'KeyD') { e.preventDefault(); todayNote(); }
      else if (mod && e.key === '\\') { e.preventDefault(); setSidebar((s) => !s); }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  return (
    <AppCtx.Provider value={app}>
      <div className={`app${sidebar ? ' has-sidebar' : ''}${narrow ? ' narrow' : ''}`}>
        {sidebar && <Sidebar current={current} screen={screen} openSet={openSet} actions={acts} installable={installable} closing={sbClosing} />}
        {sidebar && narrow && <div className={`backdrop${sbClosing ? ' closing' : ''}`} onClick={closeSidebar} />}
        <main className="main">
          <header className="topbar">
            {!sidebar && <button className="icon-btn" onClick={() => setSidebar(true)} title={`사이드바 열기 (${MOD}+\\)`} aria-label="사이드바 열기">{I.menu}</button>}
            <NavButtons nav={nav} />
            <nav className="crumbs">
              {[...ancestors, current].filter(Boolean).map((o) => (
                <button key={o.id} className="crumb" onClick={() => open(o.id)}><span className="sb-icon">{objIcon(o)}</span>{o.title || '제목 없음'}</button>
              ))}
              {screen && <span className="crumb">{screen === 'settings' ? '설정' : (SCREENS[screen] ?? screen)}</span>}
            </nav>
            {current && !current.system && current.kind !== 'database' && <>
              <button className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => undoRedo(false)} title={`실행 취소 (${MOD}+Z)`} aria-label="실행 취소">{I.undo}</button>
              <button className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => undoRedo(true)} title={`다시 실행 (${MOD}+Shift+Z)`} aria-label="다시 실행">{I.redo}</button>
            </>}
            <ReadOnlyBtn />
            <SaveStatus />
            <NightBtn night={night} setNight={setNight} />
            {narrow && <button className="icon-btn" onClick={() => setPalette(true)} aria-label="검색">{I.search}</button>}
            {current && !current.system && (
              <button className={`icon-btn${current.favorite ? ' fav' : ''}`} onClick={() => actions.toggleFav(current)} title="즐겨찾기" aria-label="즐겨찾기">{I.star}</button>
            )}
            {current && !current.system && <ObjMenu o={current} actions={actions} page />}
          </header>
          <div className="scroller">
            {current && ctx.isTrashed(current.id) && <TrashBanner o={M.trashRoot(ctx, current)} actions={actions} />}
            {screen ? (screen === 'settings' ? <SettingsScreen actions={actions} /> : <WikiScreen key={screen} name={screen} />)
              : current
              ? current.system === 'wiki' ? <WikiHome key={current.id} db={current} />
                : current.system === 'all' ? <LibraryView key={current.id} db={current} actions={actions} />
                : W.isNote(ctx, current) ? <WikiNotePage key={current.id} page={current} />
                : <PageView key={current.id} obj={current} />
              : routeId && synced ? <div className="page"><h1 className="page-title">페이지를 찾을 수 없어요</h1><p className="muted">삭제되었거나 아직 동기화되지 않았어요.</p></div>
              : <div className="page" aria-busy="true" aria-label="불러오는 중"><div className="page-head"><div className="skel skel-title" /></div><div className="skel" /><div className="skel" /><div className="skel short" /></div>}
          </div>
        </main>
        {peek && ctx.byId.get(peek.id) && <Peek id={peek.id} mode={peek.mode} onClose={() => setPeek(null)} />}
        {palette && <Palette onClose={() => setPalette(false)} actions={actions} current={current?.id} />}
        {picker && <Picker title={picker.title} items={picker.items} onDone={(it) => { picker.resolve(it); setPicker(null); }} />}
        <LoginGate onDone={refresh} />
        <Notices />
      </div>
    </AppCtx.Provider>
  );
}

// ── 뒤로·앞으로 (앱 안에서 거쳐 온 주소) ─────────────────────────
// 브라우저 기록과 같이 움직임: 새로 간 주소엔 history.state에 몇 번째인지(navI)를 적어 두고, 이동은 history.go.
// 그래서 브라우저·폰의 뒤로 가기(스와이프)로 가도 목록이 맞음. 목록은 이 탭(sessionStorage)에만 → 새로고침해도 이어짐
const NAV_KEY = 'nav';
function navInit() {
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem(NAV_KEY)); } catch { /* 없음 */ }
  const i = history.state?.navI;
  if (Array.isArray(saved?.list) && Number.isInteger(i) && saved.list[i] === location.hash) return { list: saved.list, i };
  history.replaceState({ ...history.state, navI: 0 }, '');
  return { list: [location.hash], i: 0 };
}
function useNav() {
  const ref = useRef(null);
  ref.current ??= navInit();
  const [nav, setNav] = useState(ref.current);
  useEffect(() => {
    const on = () => {
      const n = ref.current, i = history.state?.navI;
      let next;
      if (Number.isInteger(i) && n.list[i] === location.hash) next = { ...n, i }; // 뒤로·앞으로·건너뛰기
      else { // 새로 간 곳: 앞쪽 기록은 버림 (브라우저와 같음)
        const list = [...n.list.slice(0, n.i + 1), location.hash];
        history.replaceState({ ...history.state, navI: list.length - 1 }, '');
        next = { list, i: list.length - 1 };
      }
      ref.current = next;
      setNav(next);
      try { sessionStorage.setItem(NAV_KEY, JSON.stringify({ list: next.list })); } catch { /* 못 남겨도 이 화면에선 됨 */ }
    };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return nav;
}
const navLabel = (ctx, hash) => {
  const id = hash.match(/^#\/p\/(.+)$/)?.[1];
  if (id) { const o = ctx.byId.get(id); return { icon: objIcon(o), label: o ? o.title || '제목 없음' : '삭제된 페이지' }; }
  const sc = hash.match(/^#\/w\/(\w+)$/)?.[1];
  if (sc) return { icon: sc === 'settings' ? I.gear : sc === 'graph' ? I.graph : I.inbox, label: sc === 'settings' ? '설정' : SCREENS[sc] ?? sc };
  return { icon: I.home, label: '홈' };
};

// 상단바 < > : 누르면 한 칸, 길게 누르거나 우클릭하면 거쳐 온 페이지(최대 10개)에서 골라 건너뛰기. Alt+← / Alt+→ (글 쓰는 칸 밖에서)
function NavButtons({ nav }) {
  const { ctx } = useApp();
  const [menu, setMenu] = useState(null); // { dir, anchor }
  const press = useRef({});
  const can = (dir) => (dir < 0 ? nav.i > 0 : nav.i < nav.list.length - 1);
  const go = (to) => to !== nav.i && history.go(to - nav.i);
  useEffect(() => {
    const onKey = (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      if (e.target.closest?.('input, textarea, select') || e.target.isContentEditable) return; // 글 쓰는 중엔 브라우저 기본(맥은 낱말 이동)
      const dir = e.key === 'ArrowLeft' ? -1 : 1;
      e.preventDefault(); // 앱 기록이 없을 때 브라우저가 앱 밖(이전 사이트)으로 나가지 않게
      if (can(dir)) go(nav.i + dir);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });
  const btn = (dir) => (
    <button className="icon-btn" disabled={!can(dir)} aria-label={dir < 0 ? '뒤로' : '앞으로'}
      title={`${dir < 0 ? '뒤로' : '앞으로'} (Alt+${dir < 0 ? '←' : '→'}) · 길게 누르거나 우클릭: 거쳐 온 페이지`}
      onClick={() => { if (!press.current.long) go(nav.i + dir); }}
      onContextMenu={(e) => { e.preventDefault(); setMenu({ dir, anchor: e.currentTarget }); }}
      onPointerDown={(e) => { const el = e.currentTarget; clearTimeout(press.current.t); press.current = { long: false, t: setTimeout(() => { press.current.long = true; setMenu({ dir, anchor: el }); }, 500) }; }}
      onPointerUp={() => clearTimeout(press.current.t)} onPointerLeave={() => clearTimeout(press.current.t)}>
      {dir < 0 ? I.chevL : I.chevR}
    </button>
  );
  const steps = menu ? Array.from({ length: 10 }, (_, k) => nav.i + menu.dir * (k + 1)).filter((k) => k >= 0 && k < nav.list.length) : [];
  return (
    <>
      {btn(-1)}{btn(1)}
      {menu && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={260}>
          <div className="pop-label">{menu.dir < 0 ? '뒤로 가기' : '앞으로 가기'}</div>
          {steps.map((k) => { const l = navLabel(ctx, nav.list[k]); return <MenuItem key={k} icon={l.icon} label={l.label} onClick={() => { setMenu(null); go(k); }} />; })}
        </Popover>
      )}
    </>
  );
}

// ── 로그인: Cloudflare에 올린 앱은 기기마다 처음 한 번 비밀번호를 넣음 (1년 유지) ──
// 그동안 쓴 글은 기기에 보관돼 있다가 로그인하면 보내짐
// 저장 상태만 구독해서 그 자리만 다시 그림
function SaveStatus({ dot }) {
  const s = useStatus();
  return dot ? <><span className={`dot dot-${s}`} />{STATUS[s]}</> : <span className={`status status-${s}`}>{STATUS[s]}</span>;
}
const LoginGate = ({ onDone }) => (useStatus() === 'login' ? <Login onDone={onDone} /> : null);

function Login({ onDone }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    const res = await S.login(pw.trim()).catch(() => null);
    if (res === true) onDone();
    else setErr(res ?? '비밀번호가 다르거나 인터넷에 연결되지 않았어요.');
  };
  return (
    <div className="overlay">
      <form className="palette" onSubmit={submit} role="dialog" aria-label="로그인">
        <div className="pal-section">이 기기에서 처음 여는 거라 비밀번호가 필요해요. 한 번 넣으면 1년 동안 유지돼요.</div>
        <div className="pal-input">
          <input autoFocus type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="비밀번호" aria-label="비밀번호" />
          <button className="btn-primary" disabled={!pw.trim()}>들어가기</button>
        </div>
        {err && <div className="pal-section" role="alert">{err}</div>}
      </form>
    </div>
  );
}

// ── 페이지·항목 메뉴 (⋯) ────────────────────────────────
function ObjMenu({ o, actions, page, onRename, btnClass }) {
  const [anchor, setAnchor] = useState(null);
  const [emoji, setEmoji] = useState(null);
  const btn = useRef();
  const close = () => setAnchor(null);
  const run = (fn) => () => { close(); fn(); };
  const doc = o.kind !== 'database';
  return (
    <>
      <button ref={btn} className={btnClass ?? (page ? 'icon-btn' : 'icon-btn sm reveal')} onClick={(e) => { e.stopPropagation(); setAnchor(e.currentTarget); }} aria-label="메뉴">{I.more}</button>
      {anchor && (
        <Popover anchor={anchor} onClose={close} width={240}>
          {!page && o.kind !== 'template' && !o.schema?.sources && <MenuItem icon={I.plus} label={o.kind === 'database' ? '새 항목' : '하위 페이지 추가'} onClick={run(() => actions.newPage(o.id))} />}
          {onRename && <MenuItem icon={<span className="type-ico">Aa</span>} label="이름 바꾸기" onClick={run(onRename)} />}
          {!page && <MenuItem icon={<span className="emoji">☺</span>} label="아이콘 바꾸기" onClick={() => { close(); setEmoji(btn.current); }} />}
          {page && doc && (
            <>
              <MenuItem icon={I.cols} label="전체 너비" active={!!o.fullWidth} hint={o.fullWidth ? '켜짐' : '꺼짐'}
                onClick={run(() => actions.toggleWide(o))} />
              <MenuItem icon={I.search} label="페이지에서 찾기·바꾸기" hint={`${MOD}+F`} onClick={run(() => dispatchEvent(new Event('notes:find')))} />
              <div className="pop-sep" />
            </>
          )}
          {!page && o.kind !== 'template' && <MenuItem icon={I.star} label={o.favorite ? '즐겨찾기 해제' : '즐겨찾기 추가'} onClick={run(() => actions.toggleFav(o))} />}
          {o.kind === 'page' && <MenuItem icon={I.home} label={o.home ? '홈 해제' : '홈으로 설정'} onClick={run(() => actions.setHome(o))} />}
          {o.kind !== 'template' && <MenuItem icon={I.tpl} label="템플릿으로 저장" onClick={run(() => actions.saveAsTemplate(o))} />}
          <MenuItem icon={I.page} label="복제" onClick={run(() => actions.duplicate(o))} />
          {o.kind !== 'template' && <MenuItem icon={I.open} label="다른 곳으로 이동" onClick={run(() => actions.move(o))} />}
          <MenuItem icon={I.trash} danger label="삭제 (휴지통으로)" onClick={run(() => actions.del(o))} />
        </Popover>
      )}
      {emoji && <EmojiPicker anchor={emoji} onClose={() => setEmoji(null)} onPick={(icon) => actions.setIcon(o, icon)} />}
    </>
  );
}

// 휴지통 속 페이지를 열었을 때 위에 뜨는 줄
function TrashBanner({ o, actions }) {
  if (!o) return null;
  return (
    <div className="trash-banner">
      <span>{I.trash} ‘{o.title || '제목 없음'}’은(는) 휴지통에 있어요 · {M.trashDaysLeft(o)}일 뒤 완전히 삭제돼요</span>
      <button className="btn-soft sm" onClick={() => actions.restore(o)}>복구</button>
      <button className="btn-soft sm danger" onClick={async () => { if (await ask({ title: `'${o.title || '제목 없음'}'을(를) 완전히 삭제할까요?`, body: '되돌릴 수 없어요.', ok: '영구 삭제', danger: true })) actions.purge(o); }}>영구 삭제</button>
    </div>
  );
}

// ── 모든 항목 (라이브러리) ────────────────────────────────
// 최근: 모든 페이지·항목, 즐겨찾기, 개인: 데이터베이스 항목이 아닌 내 페이지(사이드바 트리에 있는 것)
const LIB_TABS = { recent: '최근', favorites: '즐겨찾기', private: '개인' };
function LibraryView({ db, actions }) {
  const app = useApp();
  const { ctx } = app;
  const [tab, setTab] = useState('recent');
  const [q, setQ] = useState(null);
  const [dir, setDir] = useState('desc');
  const flip = () => setDir(dir === 'desc' ? 'asc' : 'desc');
  const [lim, more] = useMore(100); // 처음 100개 + 「더 보기」 (검색·탭으로 거른 뒤에 자름)
  const dq = useDeferredValue(q ?? ''); // 입력은 바로, 목록은 한 박자 늦게
  const words = dq.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = useMemo(() => ctx.objs
    .filter((o) => (o.kind === 'page' || o.kind === 'database') && !o.system)
    .filter((o) => tab === 'recent' || (tab === 'favorites' ? o.favorite : !M.dbOf(ctx, o)))
    .filter((o) => words.every((w) => (o.title ?? '').toLowerCase().includes(w)))
    .sort((a, b) => (dir === 'desc' ? -1 : 1) * (a.updated ?? '').localeCompare(b.updated ?? '')), [ctx, tab, dq, dir]); // eslint-disable-line react-hooks/exhaustive-deps
  const when = (s) => (s ? new Date(s).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' }) : '');
  return (
    <div className="page full">
      <div className="page-head"><h1 className="page-title">{db.icon && <><Glyph icon={db.icon} /> </>}{db.title || '모든 항목'}</h1></div>
      <div className="db-bar">
        <div className="db-tabs" role="tablist">
          {Object.entries(LIB_TABS).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}><span>{l}</span></button>
          ))}
        </div>
        <div className="db-tools">
          {q === null
            ? <button className="tool" onClick={() => setQ('')} title="검색" aria-label="검색">{I.search}</button>
            : <input autoFocus className="db-search" enterKeyHint="search" spellCheck={false} value={q} onChange={(e) => setQ(e.target.value)} onBlur={() => !q && setQ(null)} placeholder="제목 검색…" />}
          <button className="tool" onClick={flip} title="마지막 수정 시각으로 정렬">{I.sort}<span>{dir === 'desc' ? '최신순' : '오래된순'}</span></button>
          <button className="btn-primary" onClick={() => actions.newPage()}>새 페이지</button>
        </div>
      </div>
      <div className="tbl-wrap">
        <table className="tbl lib-tbl">
          <thead>
            <tr><th className="th-title">이름</th><th className="lib-time" onClick={flip}>마지막 수정 {dir === 'desc' ? '↓' : '↑'}</th><th /></tr>
          </thead>
          <tbody>
            {shown.slice(0, lim('')).map((o) => (
              <tr key={o.id} onContextMenu={(e) => { e.preventDefault(); e.currentTarget.querySelector('[aria-label="메뉴"]')?.click(); }}>
                <td className="td-title">
                  <div className="title-cell">
                    <span className="sb-icon">{objIcon(o)}</span>
                    <span className="t" onClick={() => app.open(o.id)}>{o.title || <span className="muted">제목 없음</span>}</span>
                    {o.parent && <span className="muted lib-where">{ctx.byId.get(o.parent)?.title || '제목 없음'}</span>}
                  </div>
                </td>
                <td className="lib-time muted" title={when(o.updated)}>{ago(o.updated)}</td>
                <td className="lib-act">
                  <button className="btn-soft sm" onClick={() => app.open(o.id)}>{I.open}열기</button>
                  <ObjMenu o={o} actions={actions} btnClass="icon-btn sm" />
                </td>
              </tr>
            ))}
            {shown.length > lim('') && <tr className="tr-new tr-more"><td colSpan={3}><button onClick={() => more('')}>{I.chevD}<span>더 보기 ({shown.length - lim('')}개 남음)</span></button></td></tr>}
          </tbody>
        </table>
      </div>
      {!shown.length && <div className="db-empty">{tab === 'favorites' ? '즐겨찾기한 페이지가 없어요. 페이지 위쪽 ☆나 ⋯ 메뉴로 추가할 수 있어요.' : words.length ? '맞는 페이지가 없어요.' : '페이지가 없어요.'}</div>}
    </div>
  );
}

// ── 사이드바 ────────────────────────────────────────────
// actions는 App이 주는 늘 같은 Proxy. 본문만 저장할 땐 app도 그대로라 통째로 건너뜀 (이름·아이콘·위치 등이 바뀌면 컨텍스트로 다시 그림)
const Sidebar = memo(function Sidebar({ current, screen, openSet, actions, installable, closing }) {
  const app = useApp();
  const { ctx } = app;
  const roots = ctx.kids(null).filter((o) => o.kind !== 'template');
  const favs = favsOf(ctx);
  const tpls = ctx.objs.filter((o) => o.kind === 'template' && !M.dbOf(ctx, o));
  const home = ctx.objs.find((o) => o.home);
  const all = ctx.objs.find((o) => o.system === 'all');
  const drag = usePressDrag(locateTree, (id, over) => actions.reorder(id, over.id, over.pos));
  const fns = useMemo(() => ({ start: drag.start, dragging: drag.dragging }), [drag.start, drag.dragging]);
  const dnd = { drag: drag.drag, fns };
  // 즐겨찾기는 따로: 그 안에서 순서만 바꿈 (맨 위 줄만 — 펼친 하위 페이지는 끌지 않음)
  const favRef = useRef();
  const favDrag = usePressDrag((x, y, id) => {
    const el = document.elementFromPoint(x, y)?.closest('[data-tree-id]');
    return el && favRef.current?.contains(el) && el.dataset.treeId !== id ? { id: el.dataset.treeId, pos: firstHalf(el, x, y) ? 'before' : 'after' } : null;
  }, (id, over) => actions.reorderFav(id, over.id, over.pos));
  const favFns = useMemo(() => ({ start: favDrag.start, dragging: favDrag.dragging }), [favDrag.start, favDrag.dragging]);
  const favDnd = { drag: favDrag.drag, fns: favFns, top: true };
  // 최상위 페이지도 50개까지 + 「더 보기」 (지금 연 페이지가 든 줄기는 한도 밖이어도 보임)
  const [lim, more] = useMore(ROW_LIMIT);
  let top = current;
  while (top?.parent && ctx.byId.get(top.parent)) top = ctx.byId.get(top.parent);
  const pages = roots.filter((o) => !o.system);
  const rows = (list, prefix, d) => <TreeRows rows={treeRows(ctx, list, openSet, prefix)} current={current} actions={actions} onOpen={app.open} dnd={d} />;
  return (
    <aside className={`sidebar${closing ? ' closing' : ''}`}>
      <div className="ws">
        <button className="icon-btn" onClick={() => actions.newPage()} title="새 페이지 (Alt N)" aria-label="새 페이지">{I.plus}</button>
        <button className="icon-btn" onClick={actions.closeSidebar} title={`사이드바 닫기 (${MOD}+\\)`} aria-label="사이드바 닫기">{I.chevsL}</button>
      </div>
      <nav className="sb-group">
        <Item icon={I.search} label="검색" hint={`${MOD}K`} onClick={actions.search} />
        <Item icon={I.calendar} label="오늘의 노트" hint="Alt D" onClick={actions.todayNote} />
        {home && <Item icon={I.home} label="홈" active={current?.id === home.id} onClick={() => app.open(home.id)} />}
      </nav>
      <div className="sb-tree">
        {favs.length > 0 && (
          <>
            <div className="sb-section"><span>즐겨찾기</span></div>
            <div className="sb-favs" ref={favRef}>{rows(favs, 'f', favDnd)}</div>
          </>
        )}
        <div className="sb-section">
          <span>페이지</span>
          <span>
            <button className="icon-btn sm" onClick={() => actions.newDb()} title="새 데이터베이스" aria-label="새 데이터베이스">{I.db}</button>
            <button className="icon-btn sm" onClick={() => actions.newPage()} title="새 페이지" aria-label="새 페이지">{I.plus}</button>
          </span>
        </div>
        {rows(cut(pages, lim(''), top ? [top.id] : []), '', dnd)}
        {pages.length > lim('') && <div className="sb-item sb-more" onClick={() => more('')} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && more('')}><span className="twisty-space" />더 보기 ({pages.length - lim('')}개 남음)</div>}
        <WikiSection current={current} screen={screen} />
        <div className="sb-section">
          <span>템플릿</span>
          <button className="icon-btn sm" onClick={() => { const t = app.create({ kind: 'template', parent: null, title: '' }); app.open(t.id); }} title="새 템플릿" aria-label="새 템플릿">{I.plus}</button>
        </div>
        {rows(tpls, 't')}
        {!tpls.length && <div className="sb-empty">데이터베이스 템플릿은 각 DB의 ‘+ ▾’에 있어요</div>}
      </div>
      {all && (
        <nav className="sb-group sb-bottom">
          <Item icon={I.stack} label="모든 항목" active={current?.id === all.id} onClick={() => app.open(all.id)} />
        </nav>
      )}
      <div className="sb-footer">
        <SaveStatus dot />
        <button className="icon-btn sm" onClick={() => app.screen('settings')} title="설정" aria-label="설정">{I.gear}</button>
        {installable && <button className="btn-primary sb-install" onClick={installApp}>{I.down}앱 설치</button>}
      </div>
    </aside>
  );
}, (a, b) => a.current?.id === b.current?.id && a.screen === b.screen && a.openSet === b.openSet && a.installable === b.installable && a.closing === b.closing);

function Item({ icon, label, hint, active, onClick }) {
  return (
    <div className={`sb-item${active ? ' active' : ''}`} onClick={onClick} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onClick()}>
      <span className="sb-icon">{icon}</span>
      <span className="label">{label}</span>
      {hint && <kbd>{hint}</kbd>}
    </div>
  );
}

// ── 사이드바 끌어 옮기기 (usePressDrag: 마우스 끌기 / 터치 길게 눌러 끌기) ─────────
// 놓는 위치: 대상 줄의 위 25% = 앞, 아래 25% = 뒤, 가운데 = 안으로(하위 페이지로).
// 즐겨찾기 목록: favorite이 순서 번호(1, 2…)면 그 순서, 막 추가한 것(true)은 맨 뒤
const favRank = (o) => (typeof o.favorite === 'number' ? o.favorite : 1e9);
const favsOf = (ctx) => ctx.objs.filter((o) => o.favorite).sort((a, b) => favRank(a) - favRank(b));

const locateTree = (x, y, id) => {
  const el = document.elementFromPoint(x, y)?.closest('[data-tree-id]');
  if (!el || el.dataset.treeId === id || el.closest('.sb-favs')) return null; // 즐겨찾기 줄은 따로 끎 (거기 놓으면 페이지가 엉뚱한 곳으로 옮겨짐)
  const r = el.getBoundingClientRect(), f = (y - r.top) / r.height;
  return { id: el.dataset.treeId, pos: f < 0.25 ? 'before' : f > 0.75 ? 'after' : el.dataset.inside ? 'inside' : f < 0.5 ? 'before' : 'after' };
};

const ROW_LIMIT = 50;
// 트리를 보이는 줄 목록으로 펼침 (접힌 항목의 자식은 넣지 않음, 펼친 자식은 50개까지 + 「더」 줄)
function treeRows(ctx, list, openSet, prefix = '', depth = 0, out = []) {
  for (const o of list) {
    const kids = ctx.kids(o.id).filter((k) => k.kind !== 'template');
    const open = openSet.has(o.id) && kids.length > 0;
    out.push({ key: prefix + o.id, o, depth, hasKids: kids.length > 0, open });
    if (!open) continue;
    treeRows(ctx, kids.slice(0, ROW_LIMIT), openSet, prefix, depth + 1, out);
    if (kids.length > ROW_LIMIT) out.push({ key: `${prefix}${o.id}+more`, o, depth, more: kids.length - ROW_LIMIT });
  }
  return out;
}

// 사이드바 줄 묶음: 줄마다 memo라 저장할 때 제목·아이콘·펼침·선택 등이 바뀐 줄만 다시 그림
function TreeRows({ rows, current, actions, onOpen, dnd: all }) {
  return rows.map((r) => {
    const dnd = all?.top && r.depth ? null : all; // top: 맨 위 줄만 끎 (즐겨찾기)
    return r.more
      ? <div key={r.key} className="sb-item sb-more" style={{ paddingLeft: 38 + r.depth * 14 }} onClick={() => onOpen(r.o.id)}>… {r.more}개 더 (열어서 보기)</div>
      : <TreeItem key={r.key} o={r.o} depth={r.depth} hasKids={r.hasKids} open={r.open} active={current?.id === r.o.id}
        drop={dnd?.drag?.over?.id === r.o.id ? dnd.drag.over.pos : null} dragging={dnd?.drag?.id === r.o.id}
        actions={actions} onOpen={onOpen} dnd={dnd?.fns} />;
  });
}

// actions·dnd는 늘 같은 객체로 받음(Sidebar가 고정) → props가 같으면 다시 그리지 않음
const TreeItem = memo(function TreeItem({ o, depth, hasKids, open, active, drop, dragging, actions, onOpen, dnd }) {
  const [renaming, setRenaming] = useState(false);
  const canInside = (o.kind === 'page' || o.kind === 'database') && !o.schema?.sources;
  return (
    <div className={`sb-item${active ? ' active' : ''}${drop ? ` drop-${drop}` : ''}${dragging ? ' dragging' : ''}`}
      style={{ paddingLeft: 16 + depth * 14 }} onClick={() => !renaming && onOpen(o.id)}
      data-tree-id={dnd ? o.id : undefined} data-inside={dnd && canInside ? '1' : undefined}
      onPointerDown={dnd && !renaming ? (e) => !e.target.closest('button, input') && dnd.start(e, o.id) : undefined}
      onContextMenu={(e) => { e.preventDefault(); if (!dnd?.dragging() && !renaming) e.currentTarget.querySelector('[aria-label="메뉴"]')?.click(); }}
      role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && onOpen(o.id)}>
      {hasKids
        ? <button className="twisty" aria-label={open ? '접기' : '펼치기'} aria-expanded={open} onClick={(e) => { e.stopPropagation(); actions.toggleOpen(o.id); }}><span>{I.chevR}</span></button>
        : <span className="twisty-space" />}
      <span className="sb-icon">{objIcon(o)}</span>
      {renaming
        ? <CommitInput autoFocus className="sb-rename" value={o.title ?? ''} placeholder="제목 없음" onCommit={(t) => actions.rename(o, t)}
          onBlur={() => setRenaming(false)} onClick={(e) => e.stopPropagation()} />
        : <span className="label">{o.title || '제목 없음'}</span>}
      <ObjMenu o={o} actions={actions} onRename={() => setRenaming(true)} />
      {o.kind !== 'template' && !o.schema?.sources && (
        <button className="icon-btn sm reveal" onClick={(e) => { e.stopPropagation(); actions.newPage(o.id); }} aria-label="안에 추가" title={o.kind === 'database' ? '새 항목' : '하위 페이지 추가'}>{I.plus}</button>
      )}
    </div>
  );
});

// ── 커맨드 팔레트 (Ctrl/Cmd+K) ──────────────────────────
function snippet(text = '', q = '') {
  const t = text.replace(/<!--.*?-->/g, ' ').replace(/[#>*_`[\]()!-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const w = q.toLowerCase().split(/\s+/).find(Boolean);
  const i = w ? t.toLowerCase().indexOf(w) : -1;
  if (i < 0) return '';
  const s = Math.max(0, i - 30);
  return (s ? '…' : '') + t.slice(s, s + 90);
}

const RECENT = 5; // 검색 창을 막 열었을 때 맨 위에 보일 최근 페이지 수 (그 아래 작업, 그 아래 나머지 최근 페이지)
function Palette({ onClose, actions, current }) {
  const app = useApp();
  const [closing, exit] = useExit(onClose);
  const { ctx } = app;
  const [q0, setQ] = useState('');
  const q = useDeferredValue(q0); // 입력칸은 바로 반영, 검색 결과는 한가할 때
  const [i, setI] = useState(0);
  const activeRef = useRef();
  const home = ctx.objs.find((o) => o.home);
  const all = ctx.objs.find((o) => o.system === 'all');
  const acts = [
    { icon: I.plus, label: '새 페이지', hint: 'Alt N', run: () => actions.newPage() },
    { icon: I.calendar, label: '오늘의 노트', hint: 'Alt D', run: actions.todayNote },
    { icon: I.db, label: '새 데이터베이스', run: () => actions.newDb() },
    home && { icon: I.home, label: '홈', run: () => app.open(home.id) },
    { icon: I.moon, label: app.night ? '슈퍼 다크 끄기' : '슈퍼 다크 켜기 (밤에 불 끄고 볼 때)', run: () => app.setNight(!app.night) },
    { icon: I.down, label: '앱 설치 · 설치 상태 확인', run: installApp },
    all && { icon: I.stack, label: '모든 항목', run: () => app.open(all.id) },
    { icon: I.dice, label: '랜덤 노트로 이동', hint: 'Alt R', run: actions.randomPage },
    W.wikiDb(ctx) && { icon: I.inbox, label: '빠른 캡처 · LLM 위키 인박스', hint: 'Alt I', run: () => app.screen('inbox') },
    W.wikiDb(ctx) && { icon: I.graph, label: 'LLM 위키 그래프 뷰', run: () => app.screen('graph') },
    W.wikiDb(ctx) && { icon: I.plus, label: 'LLM 위키 · 새 노트', run: () => { const n = app.create(W.newNote(app.ctx, {})); app.open(n.id); } },
    ...ctx.objs.filter((o) => o.kind === 'template').map((t) => {
      const db = M.dbOf(ctx, t);
      return { icon: I.tpl, label: `템플릿으로 만들기: ${t.title || '제목 없음'}${db ? ` → ${db.title || '제목 없음'}` : ''}`, run: () => { const objs = M.instantiateLinked(app.ctx, t, db ? db.id : null); app.save(objs); app.open(objs[0].id); } };
    }),
  ].filter(Boolean).filter((a) => !q.trim() || a.label.toLowerCase().includes(q.trim().toLowerCase()));
  const found = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    // 빈 입력: 최근 수정순(지금 보고 있는 페이지는 빼고 — 맨 위가 그 페이지면 Enter를 눌러도 아무 일이 없음). updated는 ISO 시각이라 단순 비교 = 시간순 (localeCompare보다 훨씬 빠름)
    return (words.length
      ? ctx.objs.filter((o) => { const h = M.searchLower(ctx, o); return words.every((w) => h.includes(w)); })
      : ctx.objs.filter((o) => o.id !== current).sort((a, b) => ((b.updated ?? '') > (a.updated ?? '') ? 1 : (b.updated ?? '') < (a.updated ?? '') ? -1 : 0))).slice(0, 40);
  }, [ctx, q, current]);
  // 찾은 항목의 부모·본문 발췌는 결과가 바뀔 때만 계산 (입력칸만 바뀐 렌더에선 재사용)
  const subs = useMemo(() => found.map((o) => [ctx.byId.get(o.parent)?.title, q.trim() && snippet(M.searchText(ctx, o), q)].filter(Boolean).join(' · ')), [ctx, found, q]);
  const pages = found.map((o, k) => ({ obj: o, sub: subs[k], run: () => { app.open(o.id); if (q.trim()) jumpTo(o.id, q.trim()); } })); // 검색어가 처음 나오는 자리로
  // 막 열었을 때(빈 입력)는 최근 페이지 몇 개가 먼저: Enter만 눌러도 방금 고치던 다른 페이지로 감. 검색어를 치면 작업 → 검색 결과
  const sections = q.trim() ? [['작업', acts], ['검색 결과', pages]] : [['최근 수정', pages.slice(0, RECENT)], ['작업', acts], ['그 전에 수정', pages.slice(RECENT)]];
  const items = sections.flatMap(([head, list]) => list.map((it, k) => (k ? it : { ...it, head }))); // 구역의 첫 줄에 머리글
  const run = (it) => { onClose(); it.run(); };
  useEffect(() => setI(0), [q]);
  useEffect(() => { activeRef.current?.scrollIntoView({ block: 'nearest' }); }, [i]);
  const n = Math.max(items.length, 1);
  const onKey = (e) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setI((i + 1) % n); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setI((i - 1 + n) % n); }
    else if (e.key === 'Enter' && items[i]) { e.preventDefault(); run(items[i]); }
    else if (e.key === 'Escape') exit();
  };
  return (
    <div className={`overlay${closing ? ' closing' : ''}`} onPointerDown={exit}>
      <div className="palette" onPointerDown={(e) => e.stopPropagation()} role="dialog" aria-label="검색">
        <div className="pal-input">{I.search}<input autoFocus enterKeyHint="search" spellCheck={false} value={q0} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} placeholder="페이지·항목 검색 또는 명령 실행…" /><kbd onClick={exit}>Esc</kbd></div>
        <div className="pal-list">
          {items.map((it, k) => (
            <div key={it.obj?.id ?? it.label}>
              {it.head && <div className="pal-section">{it.head}</div>}
              <div ref={k === i ? activeRef : null} className={`pal-item${k === i ? ' on' : ''}`} onMouseMove={() => k !== i && setI(k)} onClick={() => run(it)}>
                <span className="sb-icon">{it.icon ?? objIcon(it.obj)}</span>
                <span className="pal-text">
                  <span className="t">{it.label ?? (it.obj.title || '제목 없음')}</span>
                  {it.obj && <span className="sub">{it.sub}</span>}
                </span>
                {it.hint && <kbd>{it.hint}</kbd>}
              </div>
            </div>
          ))}
          {!items.length && <div className="pal-empty">결과 없음</div>}
        </div>
        <div className="pal-foot">
          <span><kbd aria-label="위">{I.up}</kbd><kbd aria-label="아래">{I.down}</kbd> 이동</span>{/* 화살표는 글자 대신 아이콘: 글꼴의 화살표 범위 파일을 처음 받을 때 화면 전체를 다시 배치해서 */}<span><kbd>Enter</kbd> 열기</span>
          <span><kbd>{MOD}</kbd><kbd>S</kbd> 저장</span><span><kbd>{MOD}</kbd><kbd>\</kbd> 사이드바</span>
        </div>
      </div>
    </div>
  );
}

// DB 항목을 사이드(오른쪽 패널) 또는 중앙(가운데 창)에서 열기 — 보기 설정 「페이지 보기 선택」
function Peek({ id, mode, onClose }) {
  const app = useApp();
  const o = app.ctx.byId.get(id);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.dlg-wrap, .find-bar')) onClose(); }; // 확인 창·찾기 바가 떠 있으면 그것만 닫힘
    addEventListener('keydown', onKey, true); // 편집기보다 먼저 받음
    return () => removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <>
      <div className={`peek-backdrop ${mode}`} onClick={onClose} />
      <div className={`peek ${mode}`} role="dialog" aria-label={o.title || '제목 없음'}>
        <div className="peek-bar">
          <button className="icon-btn" onClick={onClose} title="닫기 (Esc)" aria-label="닫기">{I.x}</button>
          <button className="btn-text" onClick={() => app.open(id)}>{I.open} 전체 페이지로 열기</button>
        </div>
        <div className="peek-body">{W.isNote(app.ctx, o) ? <WikiNotePage key={id} page={o} /> : <PageView key={id} obj={o} />}</div>
      </div>
    </>
  );
}
