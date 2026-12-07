// 페이지 화면: 커버·아이콘·제목 → (DB 항목이면) 속성 → (템플릿이면) 템플릿 설정 → 본문(여러 열 가능) → 백링크
import { memo, useLayoutEffect, useRef, useState } from 'react';
import { autoKeyboardOk } from './readonly.js';
import * as M from './model.js';
import { useApp, I, objIcon, EmojiPicker, Glyph, usePop, HostCtx, toast, useListDrag } from './ui.jsx';
import { Cell, PropertyMenu } from './Values.jsx';
import { DatabaseView, useOwnViews, useMore } from './Database.jsx';
import Editor from './Editor.jsx';


export function PageView({ obj }) {
  return obj.kind === 'database' ? <DbPage db={obj} /> : <DocPage page={obj} />;
}

// 본문만 바뀐 저장이면 다시 안 그림 (onTitleBlur는 ref를 부르는 함수라 옛것이어도 같음)
export const Header = memo(function Header({ obj, onTitleBlur }) {
  const app = useApp();
  const [emoji, openEmoji, closeEmoji] = usePop();
  const set = (p) => app.save([{ ...app.get(obj.id), ...p }]);
  // 제목은 화면에만 바로 쓰고 저장은 멈춘 뒤 300ms에 (글자마다 저장하면 앱 전체를 다시 그려서 노트 1,300개에 한 글자 80ms 안팎 → 입력이 끊김)
  const [draft, setDraft] = useState(null); // 아직 저장 안 한 제목 (null = 저장된 제목 그대로)
  const pending = useRef(null), timer = useRef();
  const commit = () => {
    clearTimeout(timer.current);
    const title = pending.current;
    pending.current = null;
    if (title === null || !app.get(obj.id)) return; // 지워진 페이지면 무시
    set({ title });
    setDraft(null);
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;
  // 다른 페이지로 갈 때·앱을 내릴 때(notes:save-now) 바로 저장. layout 정리라 위키 노트의 이름 바꾸기(일반 effect)보다 먼저 돎
  useLayoutEffect(() => {
    const now = () => commitRef.current();
    addEventListener('notes:save-now', now);
    return () => { removeEventListener('notes:save-now', now); now(); };
  }, []);
  const pickCover = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { set({ cover: (await app.upload(f)).url }); } catch (x) { toast(x.message); }
  };
  return (
    <>
      {obj.cover && (
        <div className="cover">
          <img src={obj.cover} alt="" />
          <div className="cover-actions">
            <label className="btn-soft">커버 변경<input type="file" accept="image/*" hidden onChange={pickCover} /></label>
            <button className="btn-soft" onClick={() => set({ cover: null })}>제거</button>
          </div>
        </div>
      )}
      <div className={`page-head${obj.cover ? ' has-cover' : ''}`}>
        {obj.icon && <button className="page-emoji" onClick={openEmoji} aria-label="아이콘 바꾸기"><Glyph icon={obj.icon} /></button>}
        <div className="page-controls">
          {!obj.icon && <button className="btn-text" onClick={openEmoji}>☺ 아이콘 추가</button>}
          {!obj.cover && <label className="btn-text">{I.image} 커버 추가<input type="file" accept="image/*" hidden onChange={pickCover} /></label>}
        </div>
        <textarea className="page-title" rows={1} spellCheck={false} enterKeyHint="done" placeholder={obj.kind === 'template' ? '템플릿 제목 (예: {{date}} 회고)' : '제목 없음'} value={draft ?? obj.title ?? ''}
          autoFocus={!obj.title && !obj.content && autoKeyboardOk()}
          onChange={(e) => { const v = e.target.value.replace(/\n/g, ''); pending.current = v; setDraft(v); clearTimeout(timer.current); timer.current = setTimeout(() => commitRef.current(), 300); }}
          onBlur={() => { commit(); onTitleBlur?.(); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); document.querySelector('.bn-editor')?.focus(); } }} />
      </div>
      {emoji && <EmojiPicker anchor={emoji} onClose={closeEmoji} onPick={(icon) => set({ icon })} />}
    </>
  );
}, (a, b) => M.onlyContent(a.obj, b.obj));

function DocPage({ page }) {
  const app = useApp();
  const db = M.dbOf(app.ctx, page);
  const setContent = (md) => {
    const cur = app.get(page.id);
    if (cur) app.save([{ ...cur, content: md }]); // 삭제된 페이지면 무시
  };
  return (
    <div className={`page${page.fullWidth ? ' wide' : ''}`}>
      <Header obj={page} />
      {page.kind === 'template' && <TemplateBar tpl={page} db={db} />}
      {db && <PropsPanel row={page} db={db} />}
      <HostCtx.Provider value={page.id}>
        <Editor key={page.id} md={page.content} host={page.id} dark={app.dark} onChange={setContent} />
      </HostCtx.Provider>
      <Backlinks page={page} />
    </div>
  );
}

// 속성마다 페이지에서 보일지: 항상 표시(기본) · 비어 있을 때 숨기기(pageShow 'empty') · 항상 숨기기('hide'). 숨긴 속성은 「숨겨진 속성 N개」로 펼쳐 볼 수 있음
// 본문만 바뀐 저장이면 다시 안 그림 (「최종 편집 일시」 속성이 있으면 수정 시각이 바뀔 때마다). 다른 항목이 바뀌면 칸들은 컨텍스트로 다시 그려짐
export const PropsPanel = memo(function PropsPanel({ row, db }) {
  const app = useApp();
  const [menu, setMenu] = useState(null);
  const [showHidden, setShowHidden] = useState(false);
  const all = M.propsOf(db).filter((p) => p.type !== 'title');
  const hiddenOf = (c) => c.pageShow === 'hide' || (c.pageShow === 'empty' && M.isEmpty(M.value(app.ctx, row, c)));
  const hidden = all.filter(hiddenOf);
  const cols = showHidden ? all : all.filter((c) => !hiddenOf(c));
  // 속성 이름을 끌어(태블릿은 길게 눌러) 순서 바꾸기 → 이 DB의 속성 순서 (모든 항목 페이지에 같이)
  const dnd = useListDrag((a, b, after) => {
    const d = app.get(db.id), ps = M.propsOf(d), at = (c) => ps.findIndex((p) => p.id === c.id);
    app.save([{ ...d, schema: { ...d.schema, properties: M.moveItem(ps, at(cols[a]), at(cols[b]), after) } }]);
  });
  return (
    <div className="props" ref={dnd.ref}>
      {cols.map((c, i) => (
        <div className={`prop${dnd.cls(i)}`} key={c.id} data-i={i}>
          <button className="prop-name" onClick={(e) => setMenu({ col: c, anchor: e.currentTarget })}
            onPointerDown={(e) => dnd.start(e, i)} onContextMenu={(e) => dnd.dragging() && e.preventDefault()}>
            <span className="type-ico">{M.TYPES[c.type]?.icon}</span><span>{c.name}</span>
          </button>
          <Cell row={row} col={c} className="prop-value" placeholder="비어 있음" />
        </div>
      ))}
      {hidden.length > 0 && (
        <button className="prop-add" onClick={() => setShowHidden((v) => !v)}>
          {showHidden ? I.eyeOff : I.eye} {showHidden ? '숨겨진 속성 접기' : `숨겨진 속성 ${hidden.length}개`}
        </button>
      )}
      <button className="prop-add" onClick={(e) => {
        const { prop, objs } = M.addProperty(app.ctx, app.get(db.id), 'text');
        app.save(objs);
        setMenu({ col: prop, anchor: e.currentTarget });
      }}>{I.plus} 속성 추가</button>
      {menu && <PropertyMenu dbId={db.id} col={menu.col} anchor={menu.anchor} onClose={() => setMenu(null)} onPage />}
    </div>
  );
}, (a, b) => a.db === b.db && M.onlyContent(a.row, b.row) && (a.row.updated === b.row.updated || !M.propsOf(b.db).some((c) => c.type === 'updated_time')));

function TemplateBar({ tpl, db }) {
  const app = useApp();
  const rep = tpl.repeat ?? {};
  const setRep = (patch) => app.save([{ ...app.get(tpl.id), repeat: { ...rep, ...patch } }]);
  return (
    <div className="tpl-bar">
      <div>
        <b>템플릿</b> · {db ? <>‘{db.title || '제목 없음'}’에서 새 항목을 만들 때 쓰여요.</> : '새 페이지를 만들 때 쓰여요.'}{' '}
        제목에 <code>{'{{date}}'}</code>를 넣으면 날짜로 바뀌어요. 본문의 인라인 DB는 쓸 때마다 복사되고, “링크된 DB 보기”는 원본을 그대로 보여줘요.
      </div>
      <div className="tpl-repeat">
        <span>반복 생성</span>
        <select value={rep.every ?? ''} onChange={(e) => (e.target.value
          ? setRep({ every: e.target.value, interval: rep.interval ?? 1, start: rep.start ?? M.today() })
          : app.save([{ ...app.get(tpl.id), repeat: null }]))}>
          <option value="">끄기</option><option value="day">매일</option><option value="week">매주</option><option value="month">매월</option>
        </select>
        {rep.every && (
          <>
            <input type="number" min="1" className="num" value={rep.interval ?? 1} onChange={(e) => setRep({ interval: Math.max(1, Number(e.target.value) || 1) })} aria-label="간격" />
            <span>{M.REPEAT_UNITS[rep.every]}마다 · 시작</span>
            <input type="date" value={rep.start ?? ''} onChange={(e) => setRep({ start: e.target.value, last: undefined })} />
            {rep.last && <span className="muted">마지막 생성 {rep.last}</span>}
          </>
        )}
      </div>
    </div>
  );
}

function Backlinks({ page }) {
  const app = useApp();
  return <BacklinkList links={M.pageBacklinks(app.ctx, page)} open={app.open} />;
}
// 언급한 곳이 수백 개여도 목록이 그대로면 저장할 때 다시 그리지 않음
// 처음 50개 + 「더 보기」 (언급한 곳이 수백 개면 화면을 그리는 데만 오래 걸림)
const BacklinkList = memo(function BacklinkList({ links, open }) {
  const [lim, more] = useMore(50);
  if (!links.length) return null;
  return (
    <div className="backlinks">
      <div className="pop-label">이 페이지를 언급한 곳 · {links.length}</div>
      {links.slice(0, lim('')).map((o) => (
        <button key={o.id} className="rel-link" onClick={() => open(o.id)}><span className="sb-icon">{objIcon(o)}</span>{o.title || '제목 없음'}</button>
      ))}
      {links.length > lim('') && <button className="btn-text" onClick={() => more('')}>{I.chevD}더 보기 ({links.length - lim('')}개 남음)</button>}
    </div>
  );
}, (a, b) => a.open === b.open && a.links.length === b.links.length && a.links.every((o, i) => o === b.links[i]));

function DbPage({ db }) {
  const [views, setViews] = useOwnViews(db);
  return (
    <div className="page full">
      <Header obj={db} />
      <DatabaseView key={db.id} db={db} views={views} setViews={setViews} host={null} />
    </div>
  );
}
