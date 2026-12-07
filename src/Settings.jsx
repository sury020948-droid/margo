// 설정 화면. 다른 앱을 베끼지 않고, 이 앱에 실제로 있는 기능만 보여줌: 외형(테마·글꼴)·데이터(저장 위치·백업)·동기화·정보.
import { useState } from 'react';
import * as M from './model.js';
import { version } from '../package.json';
import { CHANGELOG } from './changelog.js';
import { useApp, I, objIcon, ask, toast, useStatus } from './ui.jsx';
import * as S from './store.js';
import * as W from './wiki.js';
import { kindVar } from './Wiki.jsx';
import { installApp } from './App.jsx';
import { BUILT_IN, customFonts, fontPref, applyFont, addFont, removeFont } from './fonts.js';
import { getGraphSettings, setGraphSettings, resetGraphSettings, PRESETS } from './graphSettings.js';

const THEME_LABEL = { system: '시스템 설정 따르기', light: '라이트', dark: '다크' };
const NOTE_LABEL = { basic: '기본', classic: '클래식 (줄노트)' };
const STATUS_LABEL = { saved: '저장됨', saving: '저장 중…', offline: '오프라인 · 기기에 보관 중', login: '로그인 필요 · 기기에 보관 중' };

// 이 기기에서 로그아웃: 안 보낸 수정이 있으면 먼저 경고
async function logoutHere() {
  const n = S.pendingCount();
  const warn = n ? `아직 서버로 보내지 못한 수정이 ${n}개 있어요. 지금 로그아웃하면 이 수정은 사라져요.\n\n` : '';
  if (!await ask({ title: '이 기기에서 로그아웃할까요?', body: `${warn}이 기기에 저장된 노트 사본이 지워지고, 다시 쓰려면 비밀번호가 필요해요. 서버와 다른 기기의 노트는 그대로예요.`, ok: '로그아웃', danger: true })) return;
  try { await S.logout(); location.reload(); } catch { ask({ title: '로그아웃하지 못했어요', body: '인터넷에 연결된 상태에서 다시 눌러 주세요. 연결이 안 되면 로그인 정보를 못 지워서 아무것도 지우지 않았어요.', cancel: false }); }
}

function Section({ title, children }) {
  return (
    <section className="settings-section">
      <div className="pop-label">{title}</div>
      {children}
    </section>
  );
}

function Row({ label, hint, children }) {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span>{label}</span>
        {hint && <span className="muted settings-hint">{hint}</span>}
      </div>
      <div className="settings-row-ctl">{children}</div>
    </div>
  );
}

function FontRow() {
  const app = useApp();
  const [sel, setSel] = useState(fontPref);
  const [custom, setCustom] = useState(customFonts);
  const [busy, setBusy] = useState(false);
  const options = [...BUILT_IN, ...custom.map((f) => ({ id: f.id, label: f.label }))];
  const pick = (id) => { applyFont(id); setSel(id); };
  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const f = await addFont(file, app.upload);
      setCustom(customFonts());
      pick(f.id);
    } catch (err) {
      toast(err.message);
    } finally {
      setBusy(false);
    }
  };
  const del = (id) => {
    removeFont(id);
    setCustom(customFonts());
    setSel(fontPref());
  };
  return (
    <>
      <Row label="글꼴" hint="본문·UI에 쓰이는 글꼴이에요. ‘기본’은 노트 디자인에 맞춰져요(클래식은 고운바탕)">
        <select className="mini" value={sel} onChange={(e) => pick(e.target.value)}>
          {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      </Row>
      <Row label="글꼴 추가" hint="이 기기에서 폰트 파일(.woff2·.woff·.ttf·.otf)을 올려 골라 쓸 수 있어요">
        <label className="btn-soft sm">
          {I.plus}{busy ? '올리는 중…' : '파일 선택'}
          <input type="file" accept=".woff2,.woff,.ttf,.otf" onChange={onFile} disabled={busy} hidden />
        </label>
      </Row>
      {custom.length > 0 && (
        <Row label="추가한 글꼴">
          <div className="settings-legend">
            {custom.map((f) => (
              <span key={f.id} className="g-legend">
                {f.label}
                <button className="icon-btn sm" onClick={() => del(f.id)} title="삭제" aria-label="삭제">{I.trash}</button>
              </span>
            ))}
          </div>
        </Row>
      )}
    </>
  );
}

const GRAPH_FIELDS = [
  { key: 'spacing', label: '노드 간격', hint: '늘리면 점들이 서로 더 멀리 떨어져요', min: 0.4, max: 2.5, step: 0.05 },
  { key: 'nodeSize', label: '노드 크기', min: 0.5, max: 2, step: 0.05 },
  { key: 'linkWidth', label: '연결선 굵기', min: 0.5, max: 2, step: 0.05 },
  { key: 'fontSize', label: '글자 크기', min: 9, max: 18, step: 1 },
  { key: 'labelZoom', label: '글자 표시 시점', hint: '낮추면 멀리서도 글자가 보이고, 높이면 더 확대해야 보여요', min: 0.3, max: 1.3, step: 0.05 },
];

function GraphSettingsRows() {
  const [set, setSet] = useState(getGraphSettings);
  const change = (key, v) => setSet(setGraphSettings({ [key]: v }));
  return (
    <>
      <Row label="자주 쓰는 조합">
        <div className="settings-presets">
          {Object.keys(PRESETS).map((name) => (
            <button key={name} className="btn-soft sm" onClick={() => setSet(setGraphSettings(PRESETS[name]))}>{name}</button>
          ))}
          <button className="btn-text sm" onClick={() => setSet(resetGraphSettings())}>기본값으로 되돌리기</button>
        </div>
      </Row>
      {GRAPH_FIELDS.map(({ key, label, hint, min, max, step }) => (
        <Row key={key} label={label} hint={hint}>
          <input type="range" className="settings-slider" min={min} max={max} step={step} value={set[key]}
            onChange={(e) => change(key, Number(e.target.value))} />
          <span className="settings-value">{set[key]}</span>
        </Row>
      ))}
    </>
  );
}

// 휴지통: 지운 페이지(하위 페이지 포함)를 7일 동안 보관. 복구 · 영구 삭제 · 비우기.
function TrashList({ actions }) {
  const app = useApp();
  const { ctx } = app;
  const items = [...ctx.trash].sort((a, b) => b.trashed.localeCompare(a.trashed));
  const where = (o) => { const p = ctx.byId.get(o.parent); return p ? `‘${p.title || '제목 없음'}’` : '최상위'; };
  const inside = (o) => M.descendants(ctx, o.id).filter((id) => ctx.byId.get(id)?.kind !== 'view').length - 1;
  const purge = async (o) => { if (await ask({ title: `'${o.title || '제목 없음'}'을(를) 완전히 삭제할까요?`, body: '되돌릴 수 없어요.', ok: '영구 삭제', danger: true })) actions.purge(o); };
  return (
    <Section title={`휴지통 · ${items.length}개`}>
      <p className="muted settings-hint">지운 페이지는 여기 {M.TRASH_DAYS}일 동안 보관되고, 그 뒤엔 자동으로 완전히 삭제돼요. 휴지통에 있는 동안은 사이드바·검색·모든 항목에 나오지 않아요.</p>
      {items.map((o) => (
        <div key={o.id} className="settings-row">
          <div className="settings-row-text">
            <button className="rel-link" onClick={() => app.open(o.id)}><span className="sb-icon">{objIcon(o)}</span>{o.title || '제목 없음'}</button>
            <span className="muted settings-hint">{where(o)}에서 삭제{inside(o) > 0 ? ` · 하위 ${inside(o)}개 포함` : ''} · {M.trashDaysLeft(o)}일 뒤 완전 삭제</span>
          </div>
          <div className="settings-row-ctl">
            <button className="btn-soft sm" onClick={() => actions.restore(o)}>복구</button>
            <button className="btn-soft sm danger" onClick={() => purge(o)}>영구 삭제</button>
          </div>
        </div>
      ))}
      {items.length > 0
        ? <button className="btn-text" onClick={async () => { if (await ask({ title: `휴지통의 ${items.length}개를 모두 완전히 삭제할까요?`, body: '되돌릴 수 없어요.', ok: '모두 삭제', danger: true })) items.forEach(actions.purge); }}>휴지통 비우기</button>
        : <p className="muted">휴지통이 비어 있어요.</p>}
    </Section>
  );
}

function Changelog() {
  return CHANGELOG.map((v) => (
    <Section key={v.version} title={`${v.version} · ${v.date}${v.version === version ? ' · 지금 버전' : ''}`}>
      <ul className="changelog">{v.items.map((t) => <li key={t}>{t}</li>)}</ul>
    </Section>
  ));
}

function SaveState() {
  const s = useStatus();
  return <span className={`status status-${s}`}>{STATUS_LABEL[s]}</span>;
}

export function SettingsScreen({ actions }) {
  const app = useApp();
  const { ctx } = app;
  const [tab, setTab] = useState('general');
  const g = W.graph(ctx);
  const pageCount = ctx.objs.filter((o) => o.kind !== 'template' && o.kind !== 'view').length;
  const standalone = matchMedia('(display-mode: standalone)').matches;
  return (
    <div className="page">
      <div className="page-head"><h1 className="page-title">⚙️ 설정</h1></div>
      <div className="db-tabs settings-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'general'} className={tab === 'general' ? 'on' : ''} onClick={() => setTab('general')}><span>일반</span></button>
        <button role="tab" aria-selected={tab === 'trash'} className={tab === 'trash' ? 'on' : ''} onClick={() => setTab('trash')}>{I.trash}<span>휴지통{ctx.trash.length ? ` · ${ctx.trash.length}` : ''}</span></button>
        <button role="tab" aria-selected={tab === 'updates'} className={tab === 'updates' ? 'on' : ''} onClick={() => setTab('updates')}><span>업데이트 내역</span></button>
      </div>
      {tab === 'trash' ? <TrashList actions={actions} /> : tab === 'updates' ? <Changelog /> : <>

      <Section title="외형">
        <Row label="노트 디자인" hint="기본은 깔끔한 오프화이트, 클래식은 괘선·여백선이 있는 줄노트예요">
          <select className="mini" value={app.note} onChange={(e) => app.setNote(e.target.value)}>
            {Object.entries(NOTE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Row>
        <Row label="테마" hint="기기(OS)의 다크 모드 설정과 상관없이 이 앱만 고정할 수 있어요">
          <select className="mini" value={app.theme} onChange={(e) => app.setTheme(e.target.value)}>
            {Object.entries(THEME_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Row>
        <Row label="슈퍼 다크" hint="밤에 불을 끄고 볼 때 — 클래식 줄노트를 아주 어둡게, 글자도 흐리게 보여 줘요. 노트 디자인·테마 설정은 그대로 두고 켜고 끌 수 있어요(🌙 버튼)">
          <select className="mini" value={app.night ? 'on' : 'off'} onChange={(e) => app.setNight(e.target.value === 'on')}>
            <option value="off">끔</option>
            <option value="on">켬</option>
          </select>
        </Row>
        <FontRow />
        <Row label="LLM 위키 그래프 점 색" hint="노트 종류별로 자동으로 정해져요">
          <span className="settings-legend">
            {W.KINDS.map((k) => (
              <span key={k.name} className="g-legend"><span className="g-dot" style={{ background: `var(${kindVar(k.name)})` }} />{k.name}</span>
            ))}
          </span>
        </Row>
      </Section>

      <Section title="그래프 뷰">
        <GraphSettingsRows />
        <Row label="적용 범위" hint="이 기기에만 저장돼요 — 앱을 껐다 켜도 유지되지만, 다른 기기와는 아직 같이 저장되지 않아요">
          <span className="muted">이 기기만</span>
        </Row>
      </Section>

      <Section title="데이터">
        <Row label="저장 위치">
          <span className="muted">인터넷 서버(Cloudflare)에 저장되고, 각 기기에도 사본이 있어서 인터넷이 끊겨도 쓸 수 있어요. 구글 드라이브의 ‘Margo 노트’ 폴더에는 마크다운(.md) 파일로 자동 사본이 쌓여요.</span>
        </Row>
        <Row label="백업 · 삭제">
          <span className="muted">지운 페이지는 위쪽 ‘휴지통’ 탭에 {M.TRASH_DAYS}일 동안 보관돼요(그동안 복구 가능). 완전히 삭제된 노트는 서버에 한 번 더 남고, 드라이브 사본은 ‘Margo 노트/.trash’ 폴더로 옮겨져요. 전체 백업은 드라이브의 ‘Margo 노트’ 폴더를 받으면 돼요.</span>
        </Row>
        <Row label="전체 페이지">
          <span>{pageCount}개</span>
        </Row>
        <Row label="LLM 위키 노트">
          <span>{g.notes.length}개</span>
        </Row>
      </Section>

      <Section title="동기화">
        <Row label="기기 간 동기화">
          <span className="muted">다른 기기에서 고친 내용이 바로 같이 바뀌어요. 같은 페이지를 두 기기에서 동시에 고치면 덮어쓰지 않고 한쪽이 「(충돌 사본)」 페이지로 남아요.</span>
        </Row>
        <Row label="이 기기에서 로그아웃" hint="빌려 쓰는 기기에서 쓴 뒤에 눌러요. 이 기기에 저장된 노트 사본과 로그인이 지워지고, 서버와 다른 기기의 노트는 그대로예요">
          <button className="btn-soft sm" onClick={logoutHere}>로그아웃</button>
        </Row>
      </Section>

      <Section title="정보">
        <Row label="앱 버전" hint="바뀐 기능은 위쪽 ‘업데이트 내역’ 탭에서 볼 수 있어요">
          <button className="btn-text" onClick={() => setTab('updates')}>{version}</button>
        </Row>
        <Row label="저장 상태">
          <SaveState />
        </Row>
        <Row label="앱 설치">
          {standalone
            ? <span className="muted">이미 설치된 앱으로 실행 중이에요</span>
            : <button className="btn-soft sm" onClick={installApp}>{I.down}설치 상태 확인</button>}
        </Row>
        <Row label="클로드 코드 연결 (MCP)">
          <span className="muted">터미널의 클로드 코드가 이 앱의 노트를 직접 읽고 쓸 수 있게 연결돼 있어요. 웹의 일반 클로드 앱에는 아직 연결 안 함(인증 방식 보류).</span>
        </Row>
      </Section>
      </>}
    </div>
  );
}
