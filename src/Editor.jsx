// BlockNote 에디터 + 커스텀 블록 + 마크다운 저장
// 마크다운 저장 형식은 blockMd.js
import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BlockNoteSchema, defaultBlockSpecs, filterSuggestionItems, insertOrUpdateBlockForSlashMenu, createExtension } from '@blocknote/core';
import { Plugin, PluginKey, Selection, TextSelection } from 'prosemirror-state';
import { BlockRange, blockRange, containerDepth } from './blockRange.js';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { SideMenuExtension } from '@blocknote/core/extensions';
import { ko } from '@blocknote/core/locales';
import {
  useCreateBlockNote, createReactBlockSpec, SuggestionMenuController, getDefaultReactSlashMenuItems,
  SideMenuController, SideMenu, DragHandleMenu, RemoveBlockItem, BlockColorsItem,
  useComponentsContext, useBlockNoteEditor, useExtensionState, usePortalElement, useEditorChange,
} from '@blocknote/react';
import { withMultiColumn, multiColumnDropCursor, insertColumnList, locales as columnLocales } from '@blocknote/xl-multi-column';
import { BlockNoteView } from '@blocknote/mantine';
import '@blocknote/mantine/style.css';
import * as M from './model.js';
import { useApp, HostCtx, I, objIcon, Popover, usePop, CommitInput, EmojiPicker, Glyph, toast, openOrPeek } from './ui.jsx';
import { DatabaseView, useOwnViews } from './Database.jsx';
import { ValueView } from './Values.jsx';
import { toMarkdown, fromMarkdown, isEmptyPara, MATH_RE, plainOf, ownedIds, extractPlan } from './blockMd.js';
import * as W from './wiki.js';
import { CONFLICT } from './store.js';
import { INTERVALS, periodKey, rng, shuffle } from './random.js';

// ── 커스텀 블록 ─────────────────────────────────────────
function DbBlock({ block, editor }) {
  const app = useApp();
  const host = useContext(HostCtx);
  const db = app.ctx.byId.get(block.props.dbId);
  const own = !block.props.linked;
  const ownViews = useOwnViews(db ?? { id: '' });
  if (!db) return <div className="blk-missing" contentEditable={false}>찾을 수 없는 데이터베이스예요 (삭제되었을 수 있어요).</div>;
  let views, setViews;
  if (own) {
    [views, setViews] = ownViews;
  } else {
    // 링크된 블록의 보기는 이 블록(위치)에만 저장: 여기서 필터를 바꿔도 원본 DB의 보기는 그대로
    try { views = JSON.parse(block.props.views || 'null'); } catch { views = null; }
    views ??= app.ctx.viewsOf(db.id).map(M.viewSettings);
    setViews = (vs) => editor.updateBlock(block, { props: { views: JSON.stringify(vs) } });
  }
  const inTemplate = app.ctx.byId.get(host)?.kind === 'template';
  return (
    <div className="blk-db" contentEditable={false}>
      <div className="blk-db-head">
        {own
          ? <CommitInput className="blk-db-title" value={db.title ?? ''} placeholder="제목 없는 데이터베이스" onCommit={(t) => app.save([{ ...app.get(db.id), title: t }])} />
          : <span className="blk-db-title linked" title="다른 곳에 있는 데이터베이스를 보여주는 블록">{I.link}{db.title || '제목 없음'}</span>}
        {inTemplate && own && (
          <select className="mini" value={block.props.mode} onChange={(e) => editor.updateBlock(block, { props: { mode: e.target.value } })} title="이 템플릿으로 새 페이지를 만들 때">
            <option value="copy">템플릿 쓸 때마다 새로 복사</option>
            <option value="shared">모든 페이지가 이 DB 공유</option>
          </select>
        )}
        <button className="icon-btn sm" onClick={() => app.open(db.id)} title="전체 페이지로 열기" aria-label="전체 페이지로 열기">{I.open}</button>
      </div>
      <DatabaseView db={db} views={views} setViews={setViews} host={host} />
    </div>
  );
}

function PageLinkBlock({ block }) {
  const app = useApp();
  const o = app.ctx.byId.get(block.props.pageId);
  return (
    <div className="blk-page" contentEditable={false} onClick={() => o && app.open(o.id)} role="link">
      {o ? <><span className="sb-icon">{objIcon(o)}</span><span className="blk-page-title">{o.title || '제목 없음'}</span>{app.ctx.isTrashed(o.id) && <span className="muted"> (휴지통)</span>}</> : <span className="muted">삭제된 페이지</span>}
    </div>
  );
}

function CalloutBlock({ block, editor, contentRef }) {
  const [anchor, openPop, closePop] = usePop();
  return (
    <div className={`callout col-${block.props.color}`}>
      <button className="callout-ico" contentEditable={false} onClick={openPop} aria-label="아이콘 바꾸기"><Glyph icon={block.props.icon} /></button>
      <div className="callout-body" ref={contentRef} />
      {anchor && <EmojiPicker anchor={anchor} onClose={closePop} onPick={(e) => editor.updateBlock(block, { props: { icon: e ?? 'icon:bulb:yellow' } })} />}
    </div>
  );
}

const toEmbed = (url) => {
  if (!/^https?:\/\//i.test(url)) return 'about:blank'; // javascript: 같은 주소가 앱 안에서 돌지 않게
  const yt = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/)([\w-]{6,})/);
  if (yt) return `https://www.youtube.com/embed/${yt[1]}`;
  const vm = url.match(/vimeo\.com\/(\d+)/);
  if (vm) return `https://player.vimeo.com/video/${vm[1]}`;
  return url;
};
function EmbedBlock({ block, editor }) {
  const url = block.props.url;
  if (!url) {
    return (
      <div className="blk-embed empty" contentEditable={false}>
        <span className="sb-icon">{I.link}</span>
        <CommitInput className="inp grow" placeholder="넣을 주소 붙여넣기 (유튜브, 지도, 웹페이지…) 후 Enter" value="" clear onCommit={(u) => { const v = u.trim(); if (v) editor.updateBlock(block, { props: { url: /^[a-z][\w+.-]*:/i.test(v) ? v : `https://${v}` } }); }} />
      </div>
    );
  }
  return (
    <div className="blk-embed" contentEditable={false}>
      {/* sandbox: 넣은 페이지가 앱 화면을 다른 주소로 바꾸거나(top navigation) 앱 창을 건드리지 못하게. 재생·전체 화면·새 탭 열기는 허용 */}
      <iframe src={toEmbed(url)} title="임베드" style={{ height: block.props.height }} allowFullScreen loading="lazy"
        sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation allow-forms" />
      <div className="blk-embed-bar">
        <a href={url} target="_blank" rel="noreferrer" className="v-link">{url}</a>
        <button className="btn-text" onClick={() => editor.updateBlock(block, { props: { url: '' } })}>주소 바꾸기</button>
      </div>
    </div>
  );
}

// 목차: 본문의 제목(컬럼·콜아웃·토글 안 포함)을 모아 보여 주고, 누르면 그 제목으로 스크롤
function headingsOf(blocks, out = []) {
  for (const b of blocks) {
    if (b.type === 'heading' && plainOf(b.content).trim()) out.push({ id: b.id, level: b.props.level, text: plainOf(b.content) });
    if (b.children?.length) headingsOf(b.children, out);
  }
  return out;
}
function TocBlock({ editor }) {
  const [hs, setHs] = useState(() => headingsOf(editor.document));
  useEditorChange(() => setHs(headingsOf(editor.document)), editor);
  const go = (id) => editor.domElement?.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const top = Math.min(...hs.map((h) => h.level));
  return (
    <div className="blk-toc" contentEditable={false}>
      {hs.length ? hs.map((h) => (
        <button key={h.id} className="toc-item" style={{ paddingLeft: `${(h.level - top) * 16 + 4}px` }} onClick={() => go(h.id)}>{h.text}</button>
      )) : <span className="muted">제목(#)을 넣으면 여기에 목차가 생겨요.</span>}
    </div>
  );
}

// 커서가 화면 아래 끝 이만큼 안으로 들어오면 미리 올려 아래에 여유를 둔다(ProseMirror 기본 5px라 글자가 바닥에 붙음).
// ProseMirror가 스크롤할 때마다 이 객체를 다시 읽으므로 빠른 입력 바가 키보드 높이만큼 bottom을 늘려 둠
const SCROLL_ROOM = 120;
const scrollPad = { top: 5, left: 5, right: 5, bottom: SCROLL_ROOM };

// 터치 기기 빠른 입력 바: 편집 중이면 키보드 바로 위에 한 줄 — 들여쓰기·내어쓰기, / 메뉴, [[·@ 링크, 할 일·제목 전환, 되돌리기.
// 누를 때 편집기 포커스(키보드)를 안 잃게 pointerdown 기본 동작을 막음. 키보드 높이는 visualViewport로(안드로이드 크롬은 resizes-content라 0)
function AccessoryBar({ editor, wiki }) {
  const [kb, setKb] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return undefined;
    const on = () => {
      const h = Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
      setKb(h);
      // 화면 키보드·이 바가 가리는 만큼 커서 아래 여유를 늘리고, 키보드가 뜨면 커서를 다시 보이는 곳으로
      scrollPad.bottom = SCROLL_ROOM + h + 48;
      const v = editor.prosemirrorView;
      if (v?.hasFocus()) v.dispatch(v.state.tr.scrollIntoView());
    };
    on();
    vv.addEventListener('resize', on);
    vv.addEventListener('scroll', on);
    return () => { vv.removeEventListener('resize', on); vv.removeEventListener('scroll', on); scrollPad.bottom = SCROLL_ROOM; };
  }, [editor]);
  const turn = (type, props = {}) => {
    const b = editor.getTextCursorPosition().block;
    const on = b.type === type && Object.entries(props).every(([k, v]) => b.props[k] === v);
    editor.updateBlock(b, on ? { type: 'paragraph', props: {} } : { type, props }); // 이미 그 모양이면 본문으로
  };
  const menu = (c) => editor.getExtension('suggestionMenu')?.openSuggestionMenu(c, { deleteTriggerCharacter: true }); // 그 글자를 친 것처럼
  const btns = [
    ['들여쓰기', I.indent, () => editor.canNestBlock() && editor.nestBlock()],
    ['내어쓰기', I.outdent, () => editor.canUnnestBlock() && editor.unnestBlock()],
    ['블록 메뉴', '/', () => menu('/')],
    wiki ? ['노트 링크', '[[', () => menu('[[')] : ['페이지 언급', '@', () => menu('@')],
    ['할 일 전환', I.check, () => turn('checkListItem')],
    ['제목 전환', 'H2', () => turn('heading', { level: 2 })],
    ['실행 취소', I.undo, () => editor.undo()],
    ['다시 실행', I.redo, () => editor.redo()],
  ];
  const keep = (e) => e.preventDefault();
  return createPortal(
    <div className="acc-bar" style={{ bottom: kb }} onPointerDown={keep} onMouseDown={keep} role="toolbar" aria-label="빠른 입력">
      {btns.map(([label, icon, run]) => <button key={label} className="acc-btn" aria-label={label} title={label} onClick={run}>{icon}</button>)}
    </div>, document.body);
}

// 오른쪽 가장자리 목차: 제목이 2개 이상이면 층마다 짧은 줄 → 마우스를 올리거나(터치는 탭) 펼치면 제목 목록, 누르면 그 제목으로
const sameHeads = (a, b) => a.length === b.length && a.every((h, i) => h.id === b[i].id && h.text === b[i].text && h.level === b[i].level);
function Outline({ editor }) {
  const [hs, setHs] = useState(() => headingsOf(editor.document));
  useEditorChange(() => { const next = headingsOf(editor.document); setHs((old) => (sameHeads(old, next) ? old : next)); }, editor);
  const [open, setOpen] = useState(false);
  const nav = useRef();
  useEffect(() => {
    if (!open) return;
    const away = (e) => { if (!nav.current?.contains(e.target)) setOpen(false); };
    addEventListener('pointerdown', away);
    return () => removeEventListener('pointerdown', away);
  }, [open]);
  if (hs.length < 2) return null;
  const hover = matchMedia('(hover: hover)').matches; // 터치 기기는 탭할 때만 (가짜 mouseenter로 열렸다 바로 닫히지 않게)
  const top = Math.min(...hs.map((h) => h.level));
  const go = (id) => { editor.domElement?.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); setOpen(false); };
  return (
    <nav ref={nav} className={`outline${open ? ' open' : ''}`} aria-label="목차" contentEditable={false}
      onMouseEnter={hover ? () => setOpen(true) : undefined} onMouseLeave={hover ? () => setOpen(false) : undefined}>
      <button className="ol-rail" aria-label="목차" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {hs.map((h) => <span key={h.id} className={`ol-dash l${Math.min(h.level - top, 2)}`} />)}
      </button>
      {open && (
        <div className="pop ol-card">
          {hs.map((h) => <button key={h.id} className="toc-item" style={{ paddingLeft: `${(h.level - top) * 14 + 6}px` }} onClick={() => go(h.id)}>{h.text}</button>)}
        </div>
      )}
    </nav>
  );
}

function ButtonBlock({ block, editor }) {
  const app = useApp();
  const { ctx } = app;
  const [anchor, openPop, closePop] = usePop();
  const { label, dbId, templateId, open } = block.props;
  const db = ctx.byId.get(dbId);
  const tpls = db ? ctx.kids(db.id).filter((o) => o.kind === 'template') : [];
  const run = () => {
    if (!db) { toast('⚙ 버튼 설정에서 새 항목을 만들 데이터베이스를 골라 주세요.'); return; }
    const tpl = templateId && ctx.byId.get(templateId);
    const objs = tpl ? M.instantiateLinked(ctx, tpl, db.id) : [{ id: M.uid(), kind: 'page', parent: db.id, title: '', props: {}, fullWidth: true }];
    app.save(objs);
    if (open) app.open(objs[0].id);
  };
  const set = (p) => editor.updateBlock(block, { props: p });
  return (
    <div className="blk-button" contentEditable={false}>
      <button className="btn-soft" onClick={run}>{label || '버튼'}</button>
      <button className="icon-btn sm" onClick={openPop} aria-label="버튼 설정">{I.gear}</button>
      {anchor && (
        <Popover anchor={anchor} onClose={closePop} width={300}>
          <div className="pop-label">버튼을 누르면 새 항목 만들기</div>
          <label className="pop-field"><span>이름</span><CommitInput className="inp" value={label} onCommit={(v) => set({ label: v })} /></label>
          <label className="pop-field"><span>데이터베이스</span>
            <select value={dbId} onChange={(e) => set({ dbId: e.target.value, templateId: '' })}>
              <option value="">선택…</option>
              {dbOptions(ctx)}
            </select>
          </label>
          {db && (
            <label className="pop-field"><span>템플릿</span>
              <select value={templateId} onChange={(e) => set({ templateId: e.target.value })}>
                <option value="">빈 페이지</option>
                {tpls.map((t) => <option key={t.id} value={t.id}>{t.title || '제목 없음'}</option>)}
              </select>
            </label>
          )}
          <label className="chk"><input type="checkbox" checked={open} onChange={(e) => set({ open: e.target.checked })} />만든 뒤 바로 열기</label>
        </Popover>
      )}
    </div>
  );
}

// 랜덤 문구: 고른 DB의 항목 하나를 인용처럼 보여 줌 (항목 제목 = 문구, 「출처」 속성이 있으면 아래에).
// 간격(periodKey)마다 섞은 순서에서 차례로 꺼내서, 「다시 뽑기」를 눌러도 같은 문구가 연달아 나오지 않음.
// 「직접 다시 뽑을 때만」은 몇 번째인지(n)를 블록에 저장, 나머지 간격은 이 화면에서만 넘김.
function RandomQuoteBlock({ block, editor }) {
  const app = useApp();
  const { ctx } = app;
  const [anchor, openPop, closePop] = usePop();
  const [bump, setBump] = useState(0);
  const { dbId, sourceProp, interval } = block.props;
  const db = ctx.byId.get(dbId);
  const rows = M.quoteRows(ctx, db);
  const cols = M.propsOf(db).filter((c) => c.id !== 'title');
  const src = sourceProp === 'none' ? null : cols.find((c) => c.id === sourceProp || c.name === sourceProp) ?? cols.find((c) => c.name === '출처'); // 이름도 받음 (MCP에선 속성 id를 알 수 없어서)
  const latest = interval === 'latest'; // 「최신 항목」(M.latestRow) 하나, 누르면 그 항목 열기
  const i = interval === 'manual' ? Number(block.props.n) || 0 : bump;
  const row = latest ? M.latestRow(ctx, db) : shuffle(rows, rng(`${dbId}:${periodKey(interval)}`))[i % rows.length]; // block.id는 열 때마다 새로 생겨서 시드로 못 씀
  const set = (p) => editor.updateBlock(block, { props: p });
  return (
    <div className="blk-rquote" contentEditable={false}>
      <blockquote className={latest && row ? 'rq-link' : undefined} onClick={latest && row ? (e) => openOrPeek(app, row.id, e) : undefined}>
        {row
          ? <><div>{row.title}</div>{src && !M.isEmpty(M.value(ctx, row, src)) && <div className="rq-src">— <ValueView row={row} col={src} compact /></div>}</>
          : <span className="muted">{db ? '데이터베이스에 문구를 넣어 주세요 (항목 제목이 문구)' : '⚙에서 문구를 담은 데이터베이스를 골라 주세요'}</span>}
      </blockquote>
      <span className={`rq-tools${row ? '' : ' on'}`}>
        {rows.length > 1 && !latest && <button className="icon-btn sm" onClick={() => (interval === 'manual' ? set({ n: i + 1 }) : setBump(i + 1))} title="다시 뽑기" aria-label="다시 뽑기">{I.shuffle}</button>}
        <button className="icon-btn sm" onClick={openPop} title="랜덤 문구 설정" aria-label="랜덤 문구 설정">{I.gear}</button>
      </span>
      {anchor && (
        <Popover anchor={anchor} onClose={closePop} width={300}>
          <div className="pop-label">데이터베이스 항목 하나를 무작위로 보여 주기</div>
          <label className="pop-field"><span>데이터베이스</span>
            <select value={dbId} onChange={(e) => set({ dbId: e.target.value, sourceProp: '' })}>
              <option value="">선택…</option>
              {dbOptions(ctx)}
            </select>
          </label>
          {db && (
            <label className="pop-field"><span>출처</span>
              <select value={src?.id ?? 'none'} onChange={(e) => set({ sourceProp: e.target.value })}>
                <option value="none">표시 안 함</option>
                {cols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          )}
          <label className="pop-field"><span>새로 뽑기</span>
            <select value={interval} onChange={(e) => set({ interval: e.target.value })}>
              {Object.entries(INTERVALS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              <option value="latest">최신 항목만 (날짜가 가장 늦은 것)</option>
            </select>
          </label>
          {db && <div className="pop-row"><button className="btn-text" onClick={() => { closePop(); app.open(db.id); }}>{I.open} 데이터베이스 열기</button></div>}
        </Popover>
      )}
    </div>
  );
}
// ── 수식 (KaTeX) ─────────────────────────────────────────
// KaTeX는 수식이 처음 보일 때 불러옴 (첫 화면 번들을 키우지 않게). 불러오기 전엔 식 글자를 그대로 보여 줌
let katex = null, katexLoading = null;
const loadKatex = () => (katexLoading ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([m]) => { katex = m.default; }));
const renderMath = (expr, displayMode) => katex?.renderToString(expr, { throwOnError: false, displayMode });

// 수식 블록: 가운데 정렬 디스플레이 수식. 누르면 입력칸 + 실시간 미리보기 (Esc·Ctrl+Enter·바깥 누르기로 끝)
function MathBlock({ block, editor }) {
  const [draft, setDraft] = useState(() => (block.props.expr ? null : '')); // 편집 중인 식 (null = 보기). 새로 넣은 빈 블록은 바로 편집
  const [, setReady] = useState(!!katex);
  useEffect(() => { if (!katex) loadKatex().then(() => setReady(true)); }, []);
  const expr = draft ?? block.props.expr;
  const html = expr.trim() && renderMath(expr, true);
  const done = () => { if (draft !== null && draft !== block.props.expr) editor.updateBlock(block, { props: { expr: draft } }); setDraft(null); };
  const view = html ? <div className="math-display" dangerouslySetInnerHTML={{ __html: html }} /> : <code className="math-display">{expr}</code>;
  return (
    <div className={`blk-math${draft !== null ? ' editing' : ''}`} contentEditable={false}>
      {draft === null
        ? <div role="button" tabIndex={0} title="눌러서 수식 고치기" onClick={() => setDraft(block.props.expr)} onKeyDown={(e) => e.key === 'Enter' && setDraft(block.props.expr)}>
          {expr.trim() ? view : <span className="muted">∑ 눌러서 수식 입력 (LaTeX)</span>}
        </div>
        : <>
          <textarea autoFocus className="inp mono" rows={Math.min(8, draft.split('\n').length + 1)} value={draft} spellCheck={false} placeholder="LaTeX 수식 (예: \int_0^1 x^2\,dx = \frac{1}{3})"
            onChange={(e) => setDraft(e.target.value)} onBlur={done}
            onKeyDown={(e) => { if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); e.stopPropagation(); done(); } }} />
          {expr.trim() ? view : <div className="math-display muted">미리보기</div>}
        </>}
    </div>
  );
}

const dbOptions = (ctx) => ctx.objs.filter((o) => o.kind === 'database' && !o.schema?.sources).map((d) => <option key={d.id} value={d.id}>{d.title || '제목 없음'}</option>);

const schema = withMultiColumn(BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    database: createReactBlockSpec(
      { type: 'database', propSchema: { dbId: { default: '' }, linked: { default: false }, mode: { default: 'copy' }, views: { default: '' } }, content: 'none' },
      { render: (p) => <DbBlock {...p} /> },
    )(),
    pageLink: createReactBlockSpec(
      { type: 'pageLink', propSchema: { pageId: { default: '' } }, content: 'none' },
      { render: (p) => <PageLinkBlock {...p} /> },
    )(),
    callout: createReactBlockSpec(
      { type: 'callout', propSchema: { icon: { default: 'icon:bulb:yellow' }, color: { default: 'gray' } }, content: 'inline' },
      { render: (p) => <CalloutBlock {...p} /> },
    )(),
    embed: createReactBlockSpec(
      { type: 'embed', propSchema: { url: { default: '' }, height: { default: 360 } }, content: 'none' },
      { render: (p) => <EmbedBlock {...p} /> },
    )(),
    button: createReactBlockSpec(
      { type: 'button', propSchema: { label: { default: '새 항목' }, dbId: { default: '' }, templateId: { default: '' }, open: { default: true } }, content: 'none' },
      { render: (p) => <ButtonBlock {...p} /> },
    )(),
    toc: createReactBlockSpec(
      { type: 'toc', propSchema: {}, content: 'none' },
      { render: (p) => <TocBlock {...p} /> },
    )(),
    randomQuote: createReactBlockSpec(
      { type: 'randomQuote', propSchema: { dbId: { default: '' }, sourceProp: { default: '' }, interval: { default: 'load' }, n: { default: 0 } }, content: 'none' },
      { render: (p) => <RandomQuoteBlock {...p} /> },
    )(),
    math: createReactBlockSpec(
      { type: 'math', propSchema: { expr: { default: '' } }, content: 'none' },
      { render: (p) => <MathBlock {...p} /> },
    )(),
  },
}));
const KO = { ...ko, multi_column: columnLocales.ko, placeholders: { ...ko.placeholders, default: "'/' 블록 선택 · '@' 페이지 언급" } };

// ── 블록 왼쪽 ⠿ 메뉴: 삭제 · 복제 · 색상 · 전환 ────────────────
const useMenuBlock = () => useExtensionState(SideMenuExtension, { selector: (st) => st?.block });
const TURN_INTO = [
  ['문단', 'paragraph'], ['제목 1', 'heading', { level: 1 }], ['제목 2', 'heading', { level: 2 }], ['제목 3', 'heading', { level: 3 }],
  ['글머리 기호 목록', 'bulletListItem'], ['번호 목록', 'numberedListItem'], ['할 일 목록', 'checkListItem'], ['토글 목록', 'toggleListItem'],
  ['인용', 'quote'], ['코드', 'codeBlock'], ['콜아웃', 'callout'],
];

// 복제: 모든 블록에 새 id (id를 비우면 에디터가 새로 발급). 인라인 DB는 데이터베이스째 복사.
function copyBlock(app, { id, children, ...b }) {
  const out = { ...b, children: (children ?? []).map((c) => copyBlock(app, c)) };
  if (b.type === 'database' && !b.props.linked && app.ctx.byId.get(b.props.dbId)) {
    const objs = M.cloneTree(app.ctx, b.props.dbId);
    app.save(objs);
    out.props = { ...b.props, dbId: objs[0].id };
  }
  return out;
}

function DuplicateItem() {
  const C = useComponentsContext();
  const editor = useBlockNoteEditor();
  const app = useApp();
  const block = useMenuBlock();
  if (!block) return null;
  return <C.Generic.Menu.Item className="bn-menu-item" onClick={() => editor.insertBlocks([copyBlock(app, block)], block, 'after')}>복제</C.Generic.Menu.Item>;
}

// 전환: 종류만 바꾸고 안의 글은 그대로 (글이 들어가는 블록끼리만)
function TurnIntoItem() {
  const C = useComponentsContext();
  const editor = useBlockNoteEditor();
  const portal = usePortalElement();
  const block = useMenuBlock();
  if (!block || !Array.isArray(block.content)) return null;
  const isCur = (type, props) => block.type === type && (!props || block.props.level === props.level);
  return (
    <C.Generic.Menu.Root position="right" sub portalElement={portal}>
      <C.Generic.Menu.Trigger sub>
        <C.Generic.Menu.Item className="bn-menu-item" subTrigger>전환</C.Generic.Menu.Item>
      </C.Generic.Menu.Trigger>
      <C.Generic.Menu.Dropdown sub className="bn-menu-dropdown">
        {TURN_INTO.map(([label, type, props]) => (
          <C.Generic.Menu.Item key={label} className="bn-menu-item" checked={isCur(type, props)}
            onClick={() => editor.updateBlock(block, { type, props: props ?? {} })}>{label}</C.Generic.Menu.Item>
        ))}
      </C.Generic.Menu.Dropdown>
    </C.Generic.Menu.Root>
  );
}

// 이 페이지의 하위 DB: 전체 페이지(페이지 블록) ↔ 인라인(본문 안 표). 같은 DB라 항목·보기 그대로
function DbLayoutItem() {
  const C = useComponentsContext();
  const editor = useBlockNoteEditor();
  const app = useApp();
  const host = useContext(HostCtx);
  const block = useMenuBlock();
  const toInline = block?.type === 'pageLink';
  const id = toInline ? block.props.pageId : block?.type === 'database' && !block.props.linked ? block.props.dbId : null;
  const db = id && app.ctx.byId.get(id);
  if (db?.kind !== 'database' || db.parent !== host) return null;
  const run = () => {
    app.save([{ ...db, inline: toInline }]);
    editor.updateBlock(block, toInline ? { type: 'database', props: { dbId: db.id } } : { type: 'pageLink', props: { pageId: db.id } });
  };
  return <C.Generic.Menu.Item className="bn-menu-item" onClick={run}>{toInline ? '인라인으로 전환' : '전체 페이지로 전환'}</C.Generic.Menu.Item>;
}

// 새 노트로 추출: ⠿의 블록(여러 블록을 선택했으면 선택 전체)을 새 노트로 옮기고 그 자리엔 링크.
// 위키 노트 안이면 새 위키 노트 + [[이름]] 문단, 아니면 하위 페이지 + 페이지 블록. 제목·본문 나누기는 blockMd.js extractPlan
function ExtractItem() {
  const C = useComponentsContext();
  const editor = useBlockNoteEditor();
  const app = useApp();
  const host = useContext(HostCtx);
  const block = useMenuBlock();
  if (!block || !host) return null;
  const wiki = W.isNote(app.ctx, app.get(host));
  const run = () => {
    const sel = editor.prosemirrorView.state.selection;
    const ids = sel instanceof BlockRange ? sel.nodes.map((n) => n.attrs.id) : [];
    const blocks = ids.includes(block.id) ? ids.map((id) => editor.getBlock(id)).filter(Boolean) : [editor.getBlock(block.id) ?? block];
    const plan = extractPlan(blocks), ctx = app.ctx, id = M.uid();
    const md = plan.body.length ? toMarkdown({ document: plan.body, blocksToMarkdownLossy: (bs) => editor.blocksToMarkdownLossy(bs) }) : '';
    const title = wiki ? W.freeTitle(ctx, plan.title || '새 노트') : plan.title;
    const note = wiki ? { ...W.newNote(ctx, { title, content: unescapeWiki(md) }), id } : { id, kind: 'page', parent: host, title, content: md.trim() ? md : '', fullWidth: true };
    // 옮긴 블록이 품던 하위 페이지·인라인 DB도 새 노트 아래로 (안 그러면 이 페이지를 저장할 때 휴지통으로 감)
    const moved = ownedIds(plan.body).map((x) => ctx.byId.get(x)).filter((o) => o?.parent === host).map((o) => ({ ...o, parent: id }));
    app.save([note, ...moved]);
    editor.replaceBlocks(blocks, [wiki ? { type: 'paragraph', content: `[[${title}]]` } : { type: 'pageLink', props: { pageId: id } }]);
    dispatchEvent(new Event('notes:save-now')); // 이 페이지 본문도 바로 → 새 노트와 같이 보냄
    toast(`'${title || '제목 없음'}' ${wiki ? '노트' : '페이지'}로 분리했어요`, [{ label: '열기', run: () => app.open(id) }, { label: '옆에 보기', run: () => app.peek(id, 'side') }]);
  };
  return <C.Generic.Menu.Item className="bn-menu-item" onClick={run}>{wiki ? '새 위키 노트로 추출' : '하위 페이지로 추출'}</C.Generic.Menu.Item>;
}

function BlockMenu(props) {
  return (
    <DragHandleMenu {...props}>
      <RemoveBlockItem {...props}>삭제</RemoveBlockItem>
      <DuplicateItem />
      <ExtractItem />
      <TurnIntoItem />
      <DbLayoutItem />
      <BlockColorsItem {...props}>색상</BlockColorsItem>
    </DragHandleMenu>
  );
}

// 모듈에 고정: 편집기를 다시 그릴 때마다 새 함수면 ⠿ 메뉴가 통째로 새로 만들어져 열리자마자 닫힘
// (편집 중이 아닐 때 ⠿를 누르면 포커스가 들어오며 편집기를 다시 그려서 첫 클릭에 메뉴가 안 열리던 문제)
const BlockSideMenu = (p) => <SideMenu {...p} dragHandleMenu={BlockMenu} />;

// 슬래시 메뉴: N개의 열 (노션처럼 /2c, /3열 같은 단축어도)
const columnItems = (editor) => [2, 3, 4, 5].map((n) => ({
  title: `${n}개의 열`, subtext: `이 자리에 ${n}칸을 나란히 만들기`, group: '레이아웃',
  aliases: ['columns', 'column', 'col', `${n}c`, `c${n}`, `${n}열`, '열', '컬럼', '단', '다단', '나란히'],
  icon: <span className="slash-cols">{'▯'.repeat(Math.min(n, 3))}</span>,
  onItemClick: () => insertColumnList(editor, n),
}));

// ── [[위키 링크]] (LLM 위키 노트에서만 켜짐) ──────────────────
// 본문엔 [[이름]] 글자 그대로 두고 화면에서만 링크처럼 칠함. 괄호는 흐리게(눌러서 편집), 이름을 누르면 이동.
const WIKI_RE = /\[\[([^[\]\n]+?)\]\]/g;
const wikiKey = new PluginKey('wikiLinks');
// 글 블록 하나(textblock)의 꾸밈. res: 이름 → 노트 있음(캐시, 새로고침 meta 때 다시 확인)
const wikiDecos = (tb, start, w, res, out) => tb.forEach((node, off) => {
  if (!node.isText) return;
  const pos = start + 1 + off;
  for (const m of node.text.matchAll(WIKI_RE)) {
    const a = pos + m.index, b = a + m[0].length, target = m[1].split('|')[0].split('#')[0].trim();
    if (!res.has(target)) res.set(target, !!w?.resolve(target));
    out.push(Decoration.inline(a, a + 2, { class: 'wl-br' }), Decoration.inline(b - 2, b, { class: 'wl-br' }),
      Decoration.inline(a + 2, b - 2, { class: `wikilink${res.get(target) ? '' : ' missing'}`, 'data-wikilink': target }));
  }
});
const wikiAll = (doc, w) => {
  const res = new Map(), out = [];
  doc.descendants((n, pos) => (n.isTextblock ? (wikiDecos(n, pos, w, res, out), false) : true));
  return { set: DecorationSet.create(doc, out), res };
};
// 글이 바뀐 글 블록(textblock)만 꾸밈을 다시 만듦. make(글 블록, 위치, out) — [[링크]]·수식 공용
function rescan(tr, set, make) {
  const doc = tr.doc, size = doc.content.size, maps = tr.mapping.maps, tbs = new Map();
  maps.forEach((map, i) => map.forEach((_s, _e, from, to) => {
    for (let j = i + 1; j < maps.length; j++) { from = maps[j].map(from, -1); to = maps[j].map(to, 1); }
    // 한 칸씩 넓혀서 블록 합치기(빈 범위)도 걸리게
    doc.nodesBetween(Math.max(0, from - 1), Math.min(size, to + 1), (n, pos) => (n.isTextblock ? (tbs.set(pos, n), false) : true));
  }));
  set = set.map(tr.mapping, doc);
  const out = [];
  for (const [pos, n] of tbs) {
    set = set.remove(set.find(pos + 1, pos + n.nodeSize - 1));
    make(n, pos, out);
  }
  return set.add(doc, out);
}
// 커서만 움직이면 그대로, 글이 바뀌면 바뀐 글 블록만 다시 훑음. 노트가 생기거나 이름이 바뀌면 meta로 다시 확인.
const wikiLinks = (getWiki) => createExtension({
  key: 'wikiLinks',
  prosemirrorPlugins: [new Plugin({
    key: wikiKey,
    state: {
      init: (_, state) => wikiAll(state.doc, getWiki()),
      apply(tr, old) {
        const w = getWiki();
        if (tr.getMeta(wikiKey)) for (const [t, v] of old.res) if (!!w?.resolve(t) !== v) return wikiAll(tr.doc, w);
        if (!tr.docChanged) return old;
        return { set: rescan(tr, old.set, (n, pos, out) => wikiDecos(n, pos, w, old.res, out)), res: old.res };
      },
    },
    props: { decorations: (state) => wikiKey.getState(state).set },
  })],
})();
// ── 인라인 수식 $…$ (옵시디언 라이브 프리뷰 방식) ─────────────────
// 본문엔 $식$ 글자 그대로 두고, 커서가 그 범위 밖이면 글자를 숨기고 KaTeX로 그린 수식을 보여 줌.
// 커서가 닿거나(양 끝 포함) 수식을 누르면 원래 글자가 드러나 바로 고칠 수 있음. 코드 블록·인라인 코드 안은 제외
const mathKey = new PluginKey('inlineMath');
const mathFound = (tb, start, out) => {
  if (tb.type.spec.code) return;
  tb.forEach((node, off) => {
    if (!node.isText || node.marks.some((m) => m.type.name === 'code')) return;
    for (const m of node.text.matchAll(MATH_RE)) {
      const a = start + 1 + off + m.index;
      out.push(Decoration.inline(a, a + m[0].length, {}, { expr: m[1] }));
    }
  });
};
const mathAll = (doc) => { const out = []; doc.descendants((n, pos) => (n.isTextblock ? (mathFound(n, pos, out), false) : true)); return DecorationSet.create(doc, out); };
const mathWidget = (expr) => (view, getPos) => {
  const el = document.createElement('span');
  el.className = 'math-inline';
  const html = renderMath(expr, false);
  if (html) el.innerHTML = html;
  else { el.textContent = expr; loadKatex().then(() => !view.isDestroyed && view.dispatch(view.state.tr.setMeta(mathKey, 'katex'))); }
  el.addEventListener('mousedown', (e) => { // 누르면 식 안으로 커서 → 원래 글자가 드러남
    e.preventDefault();
    const p = getPos();
    if (p == null) return;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, p + 1)));
    view.focus();
  });
  return el;
};
const mathShown = (st) => {
  const sel = st.focus ? st.sel : null, out = [];
  for (const d of st.found.find()) {
    if (sel && d.from <= sel.to && d.to >= sel.from) { out.push(Decoration.inline(d.from, d.to, { class: 'math-src on' })); continue; }
    out.push(Decoration.inline(d.from, d.to, { class: 'math-src' }),
      Decoration.widget(d.from, mathWidget(d.spec.expr), { key: `m${katex ? 1 : 0}:${d.spec.expr}`, stopEvent: () => true, ignoreSelection: true }));
  }
  return out;
};
// 보이는 꾸밈은 수식 목록·커서가 닿은 수식·포커스·KaTeX 준비가 바뀔 때만 다시 만듦
const inlineMath = () => createExtension({
  key: 'inlineMath',
  prosemirrorPlugins: [new Plugin({
    key: mathKey,
    state: {
      init: (_, state) => { const st = { found: mathAll(state.doc), focus: false, sel: state.selection }; return { ...st, shown: DecorationSet.create(state.doc, mathShown(st)) }; },
      apply(tr, old, _, state) {
        const meta = tr.getMeta(mathKey);
        const st = { found: tr.docChanged ? rescan(tr, old.found, mathFound) : old.found, focus: typeof meta === 'boolean' ? meta : old.focus, sel: state.selection };
        const touched = (s) => (s.focus ? s.found.find(s.sel.from, s.sel.to).map((d) => d.from).join() : '');
        if (st.found === old.found && st.focus === old.focus && meta !== 'katex' && touched(st) === touched({ ...old, found: st.found })) return { ...st, shown: old.shown };
        return { ...st, shown: DecorationSet.create(state.doc, mathShown(st)) };
      },
    },
    props: {
      decorations: (state) => mathKey.getState(state).shown,
      handleDOMEvents: {
        focus: (view) => { view.dispatch(view.state.tr.setMeta(mathKey, true)); return false; },
        blur: (view) => { view.dispatch(view.state.tr.setMeta(mathKey, false)); return false; },
      },
    },
  })],
})();

// ── 찾기 (찾기·바꾸기 바, 검색 팔레트로 열었을 때 찾은 자리 반짝이기) ──────────
// 꾸밈 층 하나 = 플러그인 하나: meta로 꾸밈 목록을 통째로 바꾸고, 글이 바뀌면 자리만 따라감
const findKey = new PluginKey('find'), flashKey = new PluginKey('flash');
const layer = (key) => new Plugin({
  key,
  state: { init: () => DecorationSet.empty, apply: (tr, set) => { const m = tr.getMeta(key); return m ? DecorationSet.create(tr.doc, m) : set.map(tr.mapping, tr.doc); } },
  props: { decorations: (state) => key.getState(state) },
});
const findLayers = () => createExtension({ key: 'findLayers', prosemirrorPlugins: [layer(findKey), layer(flashKey)] })();
const { escapeRe } = M;
// 본문에서 q가 나오는 자리들 [from, to] — 글 블록 안에서만, 대소문자 무시(정규식 i: toLowerCase는 길이가 바뀌는 글자가 있어 자리가 밀림)
function findIn(doc, q) {
  const out = [];
  if (!q) return out;
  const re = new RegExp(escapeRe(q), 'giu');
  doc.descendants((n, pos) => {
    if (!n.isTextblock) return true;
    for (const m of n.textBetween(0, n.content.size, undefined, '\ufffc').matchAll(re)) out.push([pos + 1 + m.index, pos + 1 + m.index + m[0].length]);
    return false;
  });
  return out;
}
// 검색 팔레트에서 검색어를 친 채 연 페이지: 그 페이지 편집기가 처음 나오는 자리로 스크롤하고 2초 반짝임
let jump = null; // { id, q }
export const jumpTo = (id, q) => { jump = { id, q }; setTimeout(() => dispatchEvent(new Event('notes:jump')), 400); }; // 이미 열린 페이지면 이 신호로

// 찾기·바꾸기 바 (Ctrl/Cmd+F 또는 ⋯ 메뉴): Enter 다음 · Shift+Enter 이전 · Esc 닫기. 바꾸기는 편집기 트랜잭션이라 Ctrl+Z로 되돌림
function FindBar({ editor, init, onClose }) {
  const view = editor.prosemirrorView;
  const [q, setQ] = useState(init);
  const [rep, setRep] = useState('');
  const [i, setI] = useState(0);
  const [ver, setVer] = useState(0);
  useEditorChange(() => setVer((v) => v + 1), editor); // 본문이 바뀌면 다시 찾음
  const inp = useRef();
  const hits = findIn(view.state.doc, q);
  const cur = hits.length ? Math.min(i, hits.length - 1) : -1;
  useEffect(() => {
    view.dispatch(view.state.tr.setMeta(findKey, hits.map(([a, b], k) => Decoration.inline(a, b, { class: k === cur ? 'find-hit cur' : 'find-hit' }))));
  }, [q, cur, ver]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { view.dom.querySelector('.find-hit.cur')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, [q, cur]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(findKey, [])); }, [view]);
  useEffect(() => { // 열려 있을 때 Ctrl+F를 다시 누르면 입력칸으로
    const again = () => { inp.current?.focus(); inp.current?.select(); };
    addEventListener('notes:find-focus', again);
    return () => removeEventListener('notes:find-focus', again);
  }, []);
  const go = (d) => hits.length && setI((cur + d + hits.length) % hits.length);
  const after = (pos) => { const n = findIn(view.state.doc, q).findIndex(([a]) => a >= pos); setI(Math.max(0, n)); };
  const replace = () => {
    if (cur < 0) return;
    const [a, b] = hits[cur];
    view.dispatch(view.state.tr.insertText(rep, a, b));
    after(a + rep.length); // 바꾼 글 뒤의 다음 자리로 (바꿀 말에 찾는 말이 들어 있어도 같은 자리를 또 바꾸지 않게)
  };
  const replaceAll = () => {
    if (!hits.length) return;
    const tr = view.state.tr;
    for (const [a, b] of [...hits].reverse()) tr.insertText(rep, a, b); // 뒤에서부터 → 앞 자리가 안 밀림. 한 번에 = 실행 취소 한 번
    view.dispatch(tr);
    toast(`${hits.length}곳을 바꿨어요`);
  };
  const close = () => { onClose(); view.focus(); };
  const key = (fn) => (e) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); } else if (e.key === 'Enter') { e.preventDefault(); fn(e); }
  };
  return (
    <div className="find-bar pop" role="search" aria-label="페이지에서 찾기">
      <div className="find-row">
        <input ref={inp} autoFocus className="inp" value={q} placeholder="찾을 단어" aria-label="찾을 단어" spellCheck={false} enterKeyHint="search"
          onFocus={(e) => e.target.select()} onChange={(e) => { setQ(e.target.value); setI(0); }} onKeyDown={key((e) => go(e.shiftKey ? -1 : 1))} />
        <span className="find-count muted" aria-live="polite">{q ? (hits.length ? `${cur + 1}/${hits.length}` : '0/0') : ''}</span>
        <button className="icon-btn sm" onClick={() => go(-1)} disabled={!hits.length} title="이전 (Shift+Enter)" aria-label="이전">{I.up}</button>
        <button className="icon-btn sm" onClick={() => go(1)} disabled={!hits.length} title="다음 (Enter)" aria-label="다음">{I.down}</button>
        <button className="icon-btn sm" onClick={close} title="닫기 (Esc)" aria-label="닫기">{I.x}</button>
      </div>
      <div className="find-row">
        <input className="inp" value={rep} placeholder="바꿀 단어" aria-label="바꿀 단어" spellCheck={false} onChange={(e) => setRep(e.target.value)} onKeyDown={key(replace)} />
        <button className="btn-soft sm" onClick={replace} disabled={cur < 0}>바꾸기</button>
        <button className="btn-soft sm" onClick={replaceAll} disabled={!hits.length}>모두 바꾸기</button>
      </div>
    </div>
  );
}

// 마크다운으로 바꿀 때 붙는 \[ \] 이스케이프를 [[이름]]에서만 걷어냄
const unescapeWiki = (md) => md.replace(/\\?\[\\?\[([^\n]*?)\\?\]\\?\]/g, (m, inner) => `[[${inner.replace(/\\([[\]|#_*])/g, '$1')}]]`);

// ── 글자 없는 블록(페이지·DB·그림·임베드 등)은 Backspace/Delete로 안 지워지게 ──
// 지우려면 끌어서 블록 선택(BlockRange) 뒤 Backspace, 또는 ⋮⋮ 메뉴의 삭제.
const isContent = (n) => (n?.type.spec.group ?? '').split(' ').includes('blockContent');
const noText = (n) => isContent(n) && n.type.spec.content === '';
const hasNoText = (doc, from, to) => {
  let hit = false;
  doc.nodesBetween(from, to, (n) => { if (noText(n)) hit = true; return !hit; });
  return hit;
};
// 문서 순서에서 바로 앞 블록 내용(= 처음부터 커서 블록 앞까지 훑었을 때 마지막 것)을 뒤에서부터 찾음
const lastContent = (n) => {
  if (n.inlineContent) return isContent(n) ? n : null;
  for (let i = n.childCount - 1; i >= 0; i--) { const r = lastContent(n.child(i)); if (r) return r; }
  return isContent(n) ? n : null;
};
const prevContent = ($p) => {
  for (let d = $p.depth - 1; d >= 0; d--) {
    const par = $p.node(d);
    for (let i = $p.index(d) - 1; i >= 0; i--) { const r = lastContent(par.child(i)); if (r) return r; }
    if (isContent(par)) return par;
  }
  return null;
};
// 콜아웃에서 Enter: 노션처럼 상자 안 맨 위에 새 줄(안쪽 블록). 안쪽 빈 줄에서 Enter는 에디터 기본(들여쓰기 풀기)이라 상자 밖으로 나감
// ponytail: 글 중간에서 Enter도 글을 나누지 않고 새 줄만 만듦 — 나누기가 필요하면 splitBlock 후 옮기기로
function calloutEnter(editor) {
  const b = editor.getTextCursorPosition().block;
  if (b.type !== 'callout') return false;
  editor.updateBlock(b, { children: [{ type: 'paragraph' }, ...b.children] });
  editor.setTextCursorPosition(editor.getBlock(b.id).children[0], 'start');
  return true;
}
const guardDelete = (state, key) => {
  const sel = state.selection;
  if (!sel.empty) return hasNoText(state.doc, sel.from, sel.to);
  const { $from } = sel, tb = $from.parent;
  if (!isContent(tb)) return false;
  if (key === 'Backspace') {
    if ($from.parentOffset !== 0) return false;
    if (tb.childCount === 0 && tb.type.spec.content === 'inline*') return false; // 빈 줄은 지워지고 앞 블록은 선택만 됨
    return noText(prevContent($from));
  }
  if ($from.parentOffset !== tb.content.size) return false;
  let next = null;
  state.doc.nodesBetween($from.after(), state.doc.content.size, (n) => { if (!next && isContent(n)) next = n; return !next; });
  return noText(next);
};

// ── 블록 단위 선택 표시·키 처리 (선택 자체는 blockRange.js) ─────────
const blockSel = () => createExtension({
  key: 'blockSel',
  prosemirrorPlugins: [new Plugin({
    props: {
      decorations(state) {
        const sel = state.selection;
        if (!(sel instanceof BlockRange)) return null;
        const out = [];
        state.doc.nodesBetween(sel.from, sel.to, (node, pos, par) => {
          if (par !== sel.$from.parent) return undefined;
          out.push(Decoration.node(pos, pos + node.nodeSize, { class: 'bn-block-sel' }));
          return false;
        });
        return DecorationSet.create(state.doc, out);
      },
      handleTextInput: (view) => { // 블록 선택 중, 또는 글자 없는 블록이 선택에 들어 있을 때 글자 입력은 무시
        const sel = view.state.selection;
        return sel instanceof BlockRange || (!sel.empty && hasNoText(view.state.doc, sel.from, sel.to));
      },
      handleKeyDown(view, e) {
        const sel = view.state.selection;
        if (!(sel instanceof BlockRange)) {
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && active) return calloutEnter(active);
          return (e.key === 'Backspace' || e.key === 'Delete') && guardDelete(view.state, e.key);
        }
        if (e.key === 'Backspace' || e.key === 'Delete') { view.dispatch(view.state.tr.deleteSelection().scrollIntoView()); return true; }
        if (e.key === 'Escape') { view.dispatch(view.state.tr.setSelection(Selection.near(sel.$from))); return true; }
        return false;
      },
    },
  })],
})();

// ── 여러 블록 선택: 끌기 (노션 방식) ───────────────────────────
// ① 글자 칸 밖 여백(본문 왼쪽·오른쪽)에서 마우스로 끌면 사각형 → 위아래로 겹친 블록이 블록째 선택.
// ② 글자 칸 안에서 끌다가 다른 블록까지 넘어가면, 놓는 순간 글자 선택이 블록 선택으로 바뀜(노션과 같음).
//    한 블록 안에서만 끌면 평소처럼 글자 선택.
const SKIP_START = '.bn-block-content, .bn-side-menu, button, input, textarea, select, a, label, .pop, .page-head, .props, .tpl-bar, .backlinks, .wiki-panel, [contenteditable="false"], .bn-toolbar, .bn-suggestion-menu';
// ── 열에서 블록을 끌어 빼면: 빈 열은 없애고, 한 열만 남으면 다단을 풂 (노션처럼) ──
// 2열에서 한 열을 비우면 에디터가 그 열을 빈 문단 하나로 새로 만들어 둬서 블록이 복사된 것처럼 보였음(3열 이상은 에디터가 알아서 지움).
// 끌기 시작할 때 끄는 블록(⠿가 고른 선택)을 보고 "블록 전부가 끌려 나갈 열"을 다단 id·몇 번째 열로 기억했다가(열 id는 새로 바뀜),
// 놓은 뒤 그 자리에 빈 문단만 남았으면 정리. 그래서 새로 만든 빈 2열이나, 일부만 끌어낸 열은 그대로 둠.
// ponytail: 열의 블록 전부를 끌었다가 같은 열에 다시 놓아도 빈 문단만 남았으면 정리됨 — 드물어서 그대로 둠
const columnLists = (blocks) => blocks.flatMap((b) => (b.type === 'columnList' ? [b] : []).concat(columnLists(b.children ?? [])));
function useCollapseColumns(editor) {
  useEffect(() => {
    let sources = null; // 다단 id → { n: 끌기 전 열 개수, cols: 비게 될 열 번호들 }
    const start = () => setTimeout(() => { // ⠿가 끄는 블록을 선택한 뒤에 읽음
      const dragged = new Set();
      editor.prosemirrorView.state.selection.content().content.forEach((n) => n.attrs?.id && dragged.add(n.attrs.id));
      sources = new Map();
      for (const l of columnLists(editor.document)) {
        const cols = l.children.flatMap((c, i) => (c.children.every((b) => dragged.has(b.id)) ? [i] : []));
        if (cols.length) sources.set(l.id, { n: l.children.length, cols });
      }
    });
    const end = () => setTimeout(() => {
      const src = sources;
      sources = null;
      if (!src?.size) return;
      for (const list of columnLists(editor.document)) {
        const s = src.get(list.id);
        if (!s || s.n !== list.children.length) continue; // 에디터가 이미 열을 지웠으면 그대로
        const emptied = s.cols.map((i) => list.children[i]).filter((c) => c.children.every(isEmptyPara));
        if (!emptied.length) continue;
        const keep = list.children.filter((c) => !emptied.includes(c));
        if (keep.length > 1) editor.removeBlocks(emptied);
        else editor.replaceBlocks([list], keep.flatMap((c) => c.children));
      }
    });
    // drop: 끌던 ⠿ 손잡이는 놓는 순간 다시 그려져서 dragend가 문서까지 안 올 수 있음. dragend는 놓기 취소용
    const evs = [['dragstart', start], ['drop', end], ['dragend', end]];
    evs.forEach(([e, f]) => document.addEventListener(e, f, true));
    return () => evs.forEach(([e, f]) => document.removeEventListener(e, f, true));
  }, [editor]);
}

function useBoxSelect(editor, wrap) {
  const [box, setBox] = useState(null);
  useEffect(() => {
    let s = null, textDrag = false;
    const ownContent = (outer) => outer.querySelector(':scope > .bn-block > .bn-block-content');
    const blocksIn = (top, bottom) => [...wrap.current.querySelectorAll('.bn-block-outer[data-id]')].filter((outer) => {
      const r = ownContent(outer)?.getBoundingClientRect();
      return r && r.bottom > top && r.top < bottom;
    });
    const apply = (sel) => {
      if (!sel) return;
      const view = editor.prosemirrorView;
      view.dispatch(view.state.tr.setSelection(sel));
      view.focus();
    };
    const select = (els) => {
      try {
        const view = editor.prosemirrorView;
        apply(blockRange(view.state.doc, view.posAtDOM(ownContent(els[0]), 0), view.posAtDOM(ownContent(els.at(-1)), 0)));
      } catch (err) { console.warn('블록 선택 실패', err); }
    };
    const down = (e) => {
      if (e.pointerType === 'mouse' && e.button === 0 && wrap.current?.contains(e.target) && e.target.closest?.('.bn-block-content')) textDrag = true;
      if (e.pointerType !== 'mouse' || e.button !== 0 || !wrap.current || !e.target.closest?.('.scroller') || e.target.closest(SKIP_START)) return;
      const g = (wrap.current.querySelector('.bn-editor > .bn-block-group') ?? wrap.current).getBoundingClientRect();
      const ed = wrap.current.getBoundingClientRect();
      if (e.clientX >= g.left && e.clientX <= g.right) return; // 글자 칸 안 = 평소처럼
      if (e.clientY < ed.top - 24 || e.clientY > ed.bottom + 200) return;
      e.preventDefault(); // 여백에서 시작하는 브라우저 글자 선택 막기
      s = { x: e.clientX, y: e.clientY, on: false, els: [] };
    };
    const move = (e) => {
      if (!s || (!s.on && Math.hypot(e.clientX - s.x, e.clientY - s.y) < 5)) return;
      s.on = true;
      const r = { left: Math.min(s.x, e.clientX), top: Math.min(s.y, e.clientY), right: Math.max(s.x, e.clientX), bottom: Math.max(s.y, e.clientY) };
      s.els = blocksIn(r.top, r.bottom);
      setBox(r);
    };
    const up = () => {
      if (textDrag) {
        textDrag = false;
        setTimeout(() => { // 에디터가 선택을 마무리한 뒤 확인
          const view = editor.prosemirrorView, sel = view.state.selection;
          if (!(sel instanceof TextSelection) || sel.empty) return;
          const da = containerDepth(sel.$from), db = containerDepth(sel.$to);
          if (da && db && sel.$from.before(da) !== sel.$to.before(db)) apply(blockRange(view.state.doc, sel.from, sel.to));
        });
      }
      if (!s) return;
      const { on, els } = s;
      s = null;
      setBox(null);
      if (on && els.length) select(els);
    };
    addEventListener('pointerdown', down, true);
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    return () => { removeEventListener('pointerdown', down, true); removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
  }, [editor, wrap]);
  return box && createPortal(<div className="box-sel" style={{ left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top }} />, document.body);
}

// 상단바의 되돌리기·다시 실행 버튼: 마지막으로 쓰던 에디터에 적용
// 링크 미리보기 카드: 아이콘·제목, DB 항목이면 속성 몇 개, 본문 앞 200자 + 열기·사이드 보기
function LinkCard({ id, rect, onEnter, onLeave, onClose }) {
  const app = useApp();
  const ctx = app.ctx, o = ctx.byId.get(id);
  if (!o) return null;
  const db = M.dbOf(ctx, o);
  const props = db ? M.columnsOf(ctx, db).filter((c) => c.type !== 'title').map((c) => [c.name, M.toText(ctx, M.value(ctx, o, c), c)]).filter(([, v]) => v).slice(0, 3) : [];
  const text = M.plainText(o.content ?? '');
  const left = Math.max(8, Math.min(rect.left, innerWidth - 336));
  const pos = rect.bottom + 240 < innerHeight ? { top: rect.bottom + 6, left } : { bottom: innerHeight - rect.top + 6, left }; // 아래 자리가 모자라면 위로
  const go = (side) => { onClose(); side ? app.peek(id, 'side') : app.open(id); };
  return createPortal(
    <div className="pop link-card" style={pos} onMouseEnter={onEnter} onMouseLeave={onLeave} role="dialog" aria-label={`${o.title || '제목 없음'} 미리보기`}>
      <div className="lc-title"><span className="sb-icon">{objIcon(o)}</span>{o.title || '제목 없음'}</div>
      {props.map(([k, v]) => <div key={k} className="lc-prop"><span className="muted">{k}</span>{v}</div>)}
      {text && <div className="lc-text">{text.length > 200 ? `${text.slice(0, 200)}…` : text}</div>}
      <div className="lc-actions">
        <button className="btn-soft sm" onClick={() => go(false)}>{I.open}열기</button>
        <button className="btn-soft sm" onClick={() => go(true)}>사이드 보기</button>
      </div>
    </div>, document.body);
}

let active = null;
export const undoRedo = (redo) => { if (active) { active.focus(); redo ? active.redo() : active.undo(); } };

// ── 에디터 ───────────────────────────────────────────────
// wiki: LLM 위키 노트일 때만 { items(q), create(title), resolve(title), open(title) }
export default function Editor({ md, onChange, host, dark, wiki }) {
  const app = useApp();
  const wikiRef = useRef(wiki);
  wikiRef.current = wiki;
  const editor = useCreateBlockNote({ schema, dictionary: KO, dropCursor: multiColumnDropCursor, uploadFile: async (f) => (await app.upload(f)).url,
    // 기본 동작은 모든 링크를 window.open(새 창) → 앱 안 링크(#/…)는 onClickCapture·해시 이동에 맡기고 바깥 주소만 새 창으로
    links: { onClick: (e) => { const h = e.target.closest?.('a')?.getAttribute('href'); if (h && !h.startsWith('#')) window.open(h, '_blank', 'noreferrer'); return true; } },
    extensions: [blockSel(), inlineMath(), findLayers(), ...(wiki ? [wikiLinks(() => wikiRef.current)] : [])],
    _tiptapOptions: { editorProps: { scrollThreshold: scrollPad, scrollMargin: scrollPad } } });
  const toMd = () => (wiki ? unescapeWiki(toMarkdown(editor)) : toMarkdown(editor));
  const wrap = useRef();
  const boxSel = useBoxSelect(editor, wrap);
  useCollapseColumns(editor);
  const lastMd = useRef(null);
  const timer = useRef();

  // 이 페이지 본문이 품고 있는 하위 페이지·인라인 DB. 블록이 빠지면 휴지통으로, 되돌리기로 다시 생기면 복구.
  const owned = useRef(new Set());
  const ownedNow = () => new Set(ownedIds(editor.document).filter((id) => app.ctx.byId.get(id)));
  const syncTrash = () => {
    const now = ownedNow(), ctx = app.ctx;
    for (const id of owned.current) {
      const o = ctx.byId.get(id);
      if (!now.has(id) && o?.parent === host && !ctx.isTrashed(id)) app.trash(o);
    }
    for (const id of now) if (!owned.current.has(id) && ctx.isTrashed(id)) app.untrash(ctx.byId.get(id));
    owned.current = now;
  };
  // 불러오기는 되돌리기 기록에 안 남김 (남으면 Ctrl+Z 한 번에 본문이 통째로 비고 그게 저장됨)
  const load = (blocks) => editor.transact((tr) => { tr.setMeta('addToHistory', false); editor.replaceBlocks(editor.document, blocks); });

  useEffect(() => {
    const blocks = fromMarkdown(editor, md);
    if (blocks.length) load(blocks);
    lastMd.current = toMd();
    owned.current = ownedNow();
  }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { active = editor; return () => { if (active === editor) active = null; }; }, [editor]);
  // 찾기 바: Ctrl/Cmd+F 또는 ⋯ 메뉴(notes:find). 편집기가 여럿(옆 보기)이면 마지막으로 쓰던 편집기에서
  const [find, setFind] = useState(null); // 처음 찾을 말 (null = 닫힘)
  useEffect(() => {
    const open = () => {
      if (active !== editor) return;
      const { from, to } = editor.prosemirrorView.state.selection;
      const picked = editor.prosemirrorView.state.doc.textBetween(from, to, ' ');
      setFind((f) => { if (f !== null) dispatchEvent(new Event('notes:find-focus')); return f ?? (picked.includes('\n') ? '' : picked); });
    };
    const onKey = (e) => { if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.code === 'KeyF' && active === editor) { e.preventDefault(); open(); } };
    addEventListener('notes:find', open);
    addEventListener('keydown', onKey);
    return () => { removeEventListener('notes:find', open); removeEventListener('keydown', onKey); };
  }, [editor]);
  // 검색 팔레트로 열었으면 검색어가 처음 나오는 자리로 (통째로 없으면 첫 낱말부터 차례로)
  useEffect(() => {
    const go = () => {
      if (!jump || jump.id !== host) return;
      const { q } = jump;
      jump = null;
      const view = editor.prosemirrorView, doc = view.state.doc;
      const hit = [q, ...q.split(/\s+/)].map((w) => findIn(doc, w)[0]).find(Boolean);
      if (!hit) return;
      view.dispatch(view.state.tr.setMeta(flashKey, [Decoration.inline(hit[0], hit[1], { class: 'find-flash' })]));
      view.dom.querySelector('.find-flash')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => { if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(flashKey, [])); }, 2000);
    };
    const t = setTimeout(go, 300); // 새로 연 페이지: 불러오기·화면 전환이 끝난 뒤
    addEventListener('notes:jump', go);
    return () => { clearTimeout(t); removeEventListener('notes:jump', go); };
  }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps
  // 폰 키보드의 클립보드 등은 여러 줄 글을 붙여넣기가 아닌 '입력'으로 넣는데, 그대로 두면 편집기가 첫 줄만 남김 → 붙여넣기처럼 처리
  useEffect(() => {
    const el = wrap.current;
    const onBeforeInput = (e) => {
      if (e.inputType !== 'insertText' && e.inputType !== 'insertReplacementText') return;
      const t = e.data ?? e.dataTransfer?.getData('text/plain');
      if (!e.cancelable || !t || !/[\r\n]/.test(t)) return;
      e.preventDefault();
      if (editor.getTextCursorPosition().block.type === 'codeBlock') editor.pasteText(t);
      else editor.pasteMarkdown(t.replace(/\r\n?/g, '\n'));
    };
    el.addEventListener('beforeinput', onBeforeInput, true);
    return () => el.removeEventListener('beforeinput', onBeforeInput, true);
  }, [editor]);
  // 앱 데이터가 바뀌면(노트 생김·이름 바뀜) [[링크]]의 있음/없음만 다시 확인 (본문은 안 바뀜 → 저장 안 됨)
  const ctx = app.ctx;
  // 한글 조합 중에는 건너뜀(조합이 끊기지 않게) — 다음 데이터 변경 때 다시 확인됨
  useEffect(() => { if (wiki && !editor.prosemirrorView?.composing) editor.transact((tr) => tr.setMeta(wikiKey, true)); }, [ctx]); // eslint-disable-line react-hooks/exhaustive-deps

  // 열려 있는 동안 본문이 밖에서 바뀌면(하위 페이지를 이 페이지로 옮김, 클로드 코드가 고침 등) 다시 불러옴.
  // 내가 방금 저장한 내용이면(md === lastMd) 그대로 둠. 한글 조합 중이면 끝난 뒤에 (조합 중에 바꾸면 글자가 깨짐).
  // 아직 저장 안 한 내 글이 있으면 서버 충돌 규칙처럼 밖의 글을 본문으로, 내 글은 「(충돌 사본)」 페이지로
  // (그냥 불러오면 내 글이 사라지고, 안 불러오면 600ms 뒤 내 저장이 밖의 글을 조용히 덮음)
  const mdNow = useRef(md);
  mdNow.current = md;
  const seenMd = useRef(md);
  const pull = () => {
    const next = mdNow.current;
    if (next === seenMd.current) return;
    // 내가 방금 저장한 글이 돌아온 것이면 조합 중이어도 바로 받아 둠
    // (미루면 조합이 이어지는 동안 다음 저장이 이걸 바깥 변경으로 보고 내 글을 충돌 사본으로 빼고 본문을 되돌림)
    if (lastMd.current === null || next === lastMd.current) { seenMd.current = next; return; }
    const view = editor.prosemirrorView;
    if (view?.composing) { view.dom.addEventListener('compositionend', () => setTimeout(pull), { once: true }); return; }
    seenMd.current = next;
    clearTimeout(timer.current);
    const mine = toMd();
    if (mine === next) { lastMd.current = next; return; } // 같은 글 (다시 불러오면 커서만 튐)
    if (mine !== lastMd.current) keepCopy(mine);
    waitCopy.current = null; // 밖의 글을 불러왔으니 다음 충돌은 새 사본으로
    const blocks = fromMarkdown(editor, next);
    load(blocks.length ? blocks : [{ type: 'paragraph' }]);
    lastMd.current = toMd();
    owned.current = ownedNow();
  };
  useEffect(pull, [md]); // eslint-disable-line react-hooks/exhaustive-deps
  // 서버가 만드는 충돌 사본과 같은 모양: 같은 자리·속성, 새 id.
  // 밖의 글을 아직 못 불러온 동안(한글 조합 중)엔 저장할 때마다 사본이 새로 생기지 않게 처음 만든 사본만 고침
  const waitCopy = useRef(null);
  const keepCopy = (content) => {
    const cur = app.get(host);
    if (!cur) return;
    const made = waitCopy.current && app.get(waitCopy.current);
    if (made) { app.save([{ ...made, content }]); return; }
    const { id: _i, home: _h, system: _s, created: _c, updated: _u, ...rest } = cur;
    waitCopy.current = M.uid();
    app.save([{ ...rest, id: waitCopy.current, title: `${cur.title || '제목 없음'} (충돌 사본)`, content }]);
    toast(CONFLICT);
  };

  const save = () => {
    clearTimeout(timer.current);
    if (lastMd.current === null) return;
    const next = toMd();
    if (next === lastMd.current) return; // 열기만 했을 땐 저장 안 함
    lastMd.current = next;
    // 밖에서 바뀐 본문을 아직 못 불러왔으면(한글 조합 중) 그 위에 덮지 않고 사본으로 → 조합이 끝나면 pull이 불러옴
    if (mdNow.current !== seenMd.current) { keepCopy(next); return; }
    onChange(next);
    syncTrash();
  };
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const now = () => saveRef.current();
    addEventListener('notes:save-now', now);
    return () => { removeEventListener('notes:save-now', now); now(); }; // 다른 페이지로 이동 시 즉시 저장
  }, []);

  const insert = (block) => insertOrUpdateBlockForSlashMenu(editor, block);
  const pickDb = async (title) => app.pick({
    title,
    items: app.ctx.objs.filter((o) => o.kind === 'database').map((d) => ({ id: d.id, label: d.title || '제목 없음', icon: objIcon(d), sub: d.schema?.sources ? '통합 데이터베이스' : `${app.ctx.kids(d.id).filter((k) => k.kind === 'page').length}개 항목` })),
  });
  const G = '페이지 · 데이터베이스';
  const custom = [
    { title: '페이지', subtext: '이 안에 하위 페이지 만들기', aliases: ['page', 'subpage', '하위', '페이지'], group: G, icon: I.page,
      onItemClick: () => { const p = app.create({ kind: 'page', parent: host, title: '' }); insert({ type: 'pageLink', props: { pageId: p.id } }); setTimeout(() => app.open(p.id)); } },
    { title: '페이지 링크', subtext: '다른 페이지로 가는 링크 블록', aliases: ['link', 'mention', '링크', '연결'], group: G, icon: I.link,
      onItemClick: async () => { const it = await app.pick({ title: '연결할 페이지 검색', items: app.pageItems() }); if (it) insert({ type: 'pageLink', props: { pageId: it.id } }); } },
    { title: '데이터베이스 - 인라인', subtext: '이 페이지 안에 표·보드 등을 가진 DB 만들기', aliases: ['database', 'db', 'table', '데이터베이스', '표', '인라인'], group: G, icon: I.db,
      onItemClick: () => { const [d, v] = M.newDatabase({ parent: host, inline: true }); app.save([d, v]); insert({ type: 'database', props: { dbId: d.id } }); } },
    { title: '데이터베이스 - 전체 페이지', subtext: '하위 페이지로 새 DB 만들기', aliases: ['database', 'db', '데이터베이스', '전체'], group: G, icon: I.db,
      onItemClick: () => { const [d, v] = M.newDatabase({ parent: host }); app.save([d, v]); insert({ type: 'pageLink', props: { pageId: d.id } }); setTimeout(() => app.open(d.id)); } },
    { title: '링크된 데이터베이스 보기', subtext: '다른 곳의 DB를 여기서 필터·정렬해 보기', aliases: ['linked', 'view', '링크', '보기', '연결'], group: G, icon: I.link,
      onItemClick: async () => { const it = await pickDb('보여줄 데이터베이스 검색'); if (it) insert({ type: 'database', props: { dbId: it.id, linked: true, mode: 'shared', views: JSON.stringify(app.ctx.viewsOf(it.id).map(M.viewSettings)) } }); } },
    { title: '통합 데이터베이스', subtext: '여러 DB의 항목을 자동으로 모아 보기', aliases: ['query', 'set', 'all', '통합', '모음', '전체'], group: G, icon: I.stack,
      onItemClick: () => { const [d, v] = M.newDatabase({ parent: host, inline: true, schema: { sources: [] } }); app.save([d, v]); insert({ type: 'database', props: { dbId: d.id } }); } },
    { title: '콜아웃', subtext: '아이콘이 있는 강조 상자', aliases: ['callout', '콜아웃', '강조', '박스'], group: '고급', icon: <span className="emoji"><Glyph icon="icon:bulb:yellow" /></span>,
      onItemClick: () => insert({ type: 'callout' }) },
    { title: '목차', subtext: '이 페이지의 제목들을 모아 보여 주기', aliases: ['toc', 'contents', '목차', '개요'], group: '고급', icon: I.list,
      onItemClick: () => insert({ type: 'toc' }) },
    { title: '임베드', subtext: '유튜브·웹페이지 넣기', aliases: ['embed', 'youtube', 'iframe', '임베드', '유튜브', '동영상'], group: '고급', icon: I.open,
      onItemClick: () => insert({ type: 'embed' }) },
    { title: '버튼', subtext: '누르면 DB에 새 항목(템플릿) 만들기', aliases: ['button', '버튼'], group: '고급', icon: I.plus,
      onItemClick: () => insert({ type: 'button' }) },
    { title: '수식', subtext: 'LaTeX 수식 블록 (가운데 정렬). 글 속 수식은 $식$', aliases: ['math', 'latex', 'equation', 'katex', 'tex', '수식', '공식', '방정식'], group: '고급', icon: <span className="slash-cols">∑</span>,
      onItemClick: () => insert({ type: 'math' }) },
    { title: '랜덤 문구', subtext: 'DB에 모아 둔 문구 하나를 무작위로 보여 주기', aliases: ['quote', 'random', '랜덤', '문구', '명언', '무작위'], group: '고급', icon: I.shuffle,
      onItemClick: () => insert({ type: 'randomQuote' }) },
  ];

  const mention = async (q) => {
    const list = app.pageItems().filter((it) => it.label.toLowerCase().includes(q.toLowerCase())).slice(0, 10);
    const items = list.map((it) => ({
      title: it.label, subtext: it.sub, icon: it.icon,
      onItemClick: () => editor.insertInlineContent([{ type: 'link', href: `#/p/${it.id}`, content: it.label }, ' ']),
    }));
    if (q.trim()) {
      items.push({
        title: `새 페이지 '${q.trim()}'`, subtext: '하위 페이지로 만들고 언급', icon: I.plus,
        onItemClick: () => { const p = app.create({ kind: 'page', parent: host, title: q.trim() }); editor.insertInlineContent([{ type: 'link', href: `#/p/${p.id}`, content: q.trim() }, ' ']); },
      });
    }
    return items;
  };

  // [[ 입력 → 노트 이름 고르기 (없는 이름이면 "새 노트 만들기")
  const wikiItems = async (q) => wikiRef.current.items(q).map((it) => ({
    title: it.title, subtext: it.sub, icon: it.icon,
    onItemClick: () => {
      if (it.create) wikiRef.current.create(it.title);
      editor.insertInlineContent([{ type: 'text', text: `[[${it.title}]]`, styles: {} }, ' ']);
    },
  }));

  // 본문 안 페이지 링크(#/p/…)·[[위키 링크]]: 누르면 이동, Alt·Ctrl·Cmd+클릭이면 오른쪽 사이드로
  const linkOf = (t) => {
    const w = wikiRef.current && t.closest?.('[data-wikilink]');
    if (w) return { el: w, wiki: w.dataset.wikilink, id: wikiRef.current.resolve(w.dataset.wikilink)?.id };
    const a = t.closest?.('a[href^="#/p/"]');
    return a && !t.closest('.bn-link-toolbar') ? { el: a, id: a.getAttribute('href').slice(4) } : null;
  };
  const onClickCapture = (e) => {
    const l = linkOf(e.target);
    if (!l) return;
    e.preventDefault();
    if (l.id) { setCard(null); openOrPeek(app, l.id, e); } else wikiRef.current.open(l.wiki); // 없는 노트면 만들기
  };
  // 링크에 마우스를 0.4초 올리면 미리보기 카드 (마우스가 있는 기기만). 카드 안으로 옮겨도 안 사라짐
  const [card, setCard] = useState(null); // { id, rect }
  // 터치 기기에서 편집 중이면 빠른 입력 바 (버튼은 포커스를 안 뺏어서 눌러도 그대로)
  const [editing, setEditing] = useState(false);
  const coarse = matchMedia('(pointer: coarse)').matches;
  const cardT = useRef();
  const hideCard = () => { clearTimeout(cardT.current); cardT.current = setTimeout(() => setCard(null), 250); };
  const onMouseOver = (e) => {
    if (!matchMedia('(hover: hover)').matches) return;
    const l = linkOf(e.target);
    if (!l?.id) { if (card) hideCard(); else clearTimeout(cardT.current); return; }
    if (l.id === card?.id) { clearTimeout(cardT.current); return; }
    clearTimeout(cardT.current);
    cardT.current = setTimeout(() => setCard({ id: l.id, rect: l.el.getBoundingClientRect() }), 400);
  };
  useEffect(() => () => clearTimeout(cardT.current), []);

  return (
    <div className="editor" ref={wrap} onClickCapture={onClickCapture} onMouseOver={onMouseOver} onMouseLeave={() => (card ? hideCard() : clearTimeout(cardT.current))}
      onFocusCapture={(e) => { active = editor; setEditing(!e.target.closest?.('.find-bar')); }} onBlurCapture={() => setTimeout(() => setEditing(!!wrap.current?.contains(document.activeElement) && !document.activeElement.closest('.find-bar')))}>
      {editing && coarse && <AccessoryBar editor={editor} wiki={!!wiki} />}
      {find !== null && <FindBar editor={editor} init={find} onClose={() => setFind(null)} />}
      {card && <LinkCard id={card.id} rect={card.rect} onEnter={() => clearTimeout(cardT.current)} onLeave={hideCard} onClose={() => setCard(null)} />}
      <Outline editor={editor} />
      {boxSel}
      <BlockNoteView editor={editor} theme={dark ? 'dark' : 'light'} slashMenu={false} sideMenu={false}
        onChange={() => { clearTimeout(timer.current); timer.current = setTimeout(save, 600); }}>
        <SideMenuController sideMenu={BlockSideMenu} />
        <SuggestionMenuController triggerCharacter="/" getItems={async (q) => filterSuggestionItems([...getDefaultReactSlashMenuItems(editor), ...columnItems(editor), ...custom], q)} />
        <SuggestionMenuController triggerCharacter="@" getItems={mention} />
        {wiki && <SuggestionMenuController triggerCharacter="[[" getItems={wikiItems} />}
      </BlockNoteView>
    </div>
  );
}
