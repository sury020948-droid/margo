// 핵심 로직 자체 점검: node test/model.test.mjs
import assert from 'node:assert/strict';
import * as M from '../src/model.js';

let objs = [];
const save = (list) => { for (const o of list) objs = [...objs.filter((x) => x.id !== o.id), o]; };
const ctx = () => M.buildCtx(objs);
const get = (id) => ctx().byId.get(id);

// DB 두 개: 할 일 ↔ 프로젝트
save([{ id: 'T', kind: 'database', title: '할 일', schema: M.newSchema() }]);
save([{ id: 'P', kind: 'database', title: '프로젝트', schema: M.newSchema() }]);
let r = M.addProperty(ctx(), get('T'), 'status', '상태'); save(r.objs); const status = r.prop;
r = M.addProperty(ctx(), get('T'), 'number', '시간'); save(r.objs); const hours = r.prop;
r = M.addProperty(ctx(), get('T'), 'relation', '프로젝트'); save(r.objs);
save(M.linkRelation(ctx(), get('T'), r.prop.id, 'P'));
const rel = M.propsOf(get('T')).find((p) => p.name === '프로젝트');
const pair = M.propsOf(get('P')).find((p) => p.id === rel.pair);
assert.equal(pair.name, '할 일', '반대쪽 DB에 짝 속성 자동 생성');

save([{ id: 'p1', kind: 'page', parent: 'P', title: '앱 만들기' }]);
for (const [id, h, s] of [['t1', 3, '완료'], ['t2', 5, '진행 중']]) {
  save([{ id, kind: 'page', parent: 'T', title: id, props: { 시간: h, 상태: s } }]);
  save(M.setValue(ctx(), get(id), rel, ['p1']));
}
assert.deepEqual(get('p1').props['할 일'], ['t1', 't2'], '양방향: 반대쪽에도 연결됨');

// 롤업
r = M.addProperty(ctx(), get('P'), 'rollup', '총 시간'); save(r.objs);
save([{ ...get('P'), schema: { ...get('P').schema, properties: M.propsOf(get('P')).map((p) => (p.id === r.prop.id ? { ...p, relation: pair.id, target: hours.id, fn: 'sum' } : p)) } }]);
assert.equal(M.value(ctx(), get('p1'), r.prop), 8, '롤업 합계');
const done = { ...r.prop, id: 'x', name: '완료율', relation: pair.id, fn: 'percent_done', target: status.id };
assert.equal(M.value(ctx(), get('p1'), done), 50, '롤업 완료 비율');

// 연결 해제도 반대쪽에 반영
save(M.setValue(ctx(), get('t2'), rel, []));
assert.deepEqual(get('p1').props['할 일'], ['t1']);

// 수식
const f = { id: 'f', name: '다음', type: 'formula', expr: 'dateAdd(prop("날짜"), prop("시간"), "days")' };
save([{ ...get('T'), schema: { ...get('T').schema, properties: [...M.propsOf(get('T')), { id: 'd', name: '날짜', type: 'date' }, f] } }]);
save([{ ...get('t1'), props: { ...get('t1').props, 날짜: '2026-01-30' } }]);
assert.equal(M.value(ctx(), get('t1'), f), '2026-02-02', '수식 날짜 계산');
assert.equal(M.kindOf(ctx(), f, [get('t1')]), 'date');

// 필터: 날짜 수식 ≤ 특정일, 상태 그룹
const view = { filters: [{ prop: 'f', op: 'on_or_before', value: '2026-02-05' }, { prop: status.id, op: 'group', value: 'done' }] };
assert.deepEqual(M.runView(ctx(), get('T'), view).rows.map((x) => x.id), ['t1']);

// 속성 이름 변경 → 행 값 키와 수식도 같이 바뀜
save(M.updateProperty(ctx(), get('T'), hours.id, { name: '소요 시간' }));
assert.equal(get('t1').props['소요 시간'], 3);
assert.equal(M.value(ctx(), get('t1'), M.propsOf(get('T')).find((p) => p.id === 'f')), '2026-02-02');

// 통합 DB: 두 DB의 행을 자동으로 모음
save([{ id: 'ALL', kind: 'database', title: '모든 항목', schema: { ...M.newSchema(), sources: ['T', 'P'] } }]);
assert.equal(M.runView(ctx(), get('ALL'), {}).rows.length, 3);
assert.ok(M.columnsOf(ctx(), get('ALL')).some((c) => c.name === '상태'));

// 템플릿: 인라인 DB는 복사, 공유 DB는 그대로
save([{ id: 'TPL', kind: 'template', parent: 'T', title: '{{date}} 회고', props: { 날짜: '@today' }, content: '<!-- block {"type":"database","dbId":"IN"} -->\n<!-- block {"type":"database","dbId":"P","mode":"shared"} -->' }]);
save([{ id: 'IN', kind: 'database', parent: 'TPL', title: '질문', schema: M.newSchema() }, { id: 'q1', kind: 'page', parent: 'IN', title: '잘한 점' }]);
const made = M.instantiate(ctx(), get('TPL'), 'T', '2026-03-01');
assert.equal(made[0].title, '2026-03-01 회고');
assert.equal(made[0].props.날짜, '2026-03-01');
assert.equal(made.length, 3, '새 페이지 + 복사된 DB + 복사된 행');
assert.ok(!made[0].content.includes('"IN"') && made[0].content.includes('"P"'));
assert.equal(made[0].fullWidth, true, '템플릿으로 만든 페이지도 전체 너비가 기본');
assert.equal(M.instantiate(ctx(), { ...get('TPL'), fullWidth: null }, 'T')[0].fullWidth, null, '템플릿에서 끄면 따름');

// 3층 분리: 보기는 독립 객체. 행·페이지 트리에 섞이지 않고, 복제·삭제 때는 따라감
const [vdb, vv] = M.newDatabase({ id: 'V', title: '보기 시험' }, { filters: [{ prop: 'gone', op: 'is', value: 'x' }] });
save([vdb, vv, { id: 'v1', kind: 'page', parent: 'V', title: '행' }]);
assert.ok(!vdb.schema.views, '스키마 안에 보기 없음');
assert.deepEqual(ctx().viewsOf('V').map((v) => v.id), [vv.id]);
assert.deepEqual(ctx().kids('V').map((o) => o.id), ['v1'], '보기는 행 목록에 안 나옴');
assert.ok(!ctx().objs.some((o) => o.kind === 'view'), '검색·트리용 목록에도 안 나옴');
assert.equal(M.cloneTree(ctx(), 'V').filter((o) => o.kind === 'view').length, 1, '복제 시 보기도 복사');
assert.ok(M.descendants(ctx(), 'V').includes(vv.id), '삭제 시 보기도 삭제');
// 속성 삭제는 스키마·행만 바꾸고 보기 파일은 건드리지 않음
assert.ok(!M.deleteProperty(ctx(), get('T'), status.id).some((o) => o.kind === 'view'));
// 통합 DB에서 원본 스키마에 없는 열에는 값을 쓰지 않음 (프로젝트 행에 '상태' 없음)
const stCol = M.columnsOf(ctx(), get('ALL')).find((c) => c.name === '상태');
assert.deepEqual(M.setValue(ctx(), get('p1'), stCol, '완료'), []);
assert.equal(M.setValue(ctx(), get('t1'), stCol, '완료')[0].props.상태, '완료');

// 계산 그래프 순환 감지: 서로를 참조하는 수식
const fa = { id: 'fa', name: 'A', type: 'formula', expr: 'prop("B")' }, fb = { id: 'fb', name: 'B', type: 'formula', expr: 'prop("A")' };
save([{ ...get('T'), schema: { ...get('T').schema, properties: [...M.propsOf(get('T')), fa, fb] } }]);
assert.equal(M.value(ctx(), get('t1'), fa), '#순환 참조');

// 반복 날짜
assert.deepEqual(M.dueDates({ every: 'week', interval: 1, start: '2026-01-01', last: '2026-01-08' }, '2026-01-23'), ['2026-01-15', '2026-01-22']);

// 캐시: 검색 글자·백링크는 캐시 없이 계산한 것과 같고, 객체가 바뀌면 새로 계산
const plainSearch = (c, o) => { const db = M.dbOf(c, o); return `${o.title ?? ''}\n${db ? M.propsOf(db).filter((p) => !M.COMPUTED.has(p.type) && p.type !== 'title').map((p) => M.toText(c, M.rawVal(o, p), p)).join(' ') : ''}\n${o.content ?? ''}`; };
for (const o of ctx().objs) {
  assert.equal(M.searchText(ctx(), o), plainSearch(ctx(), o));
  assert.equal(M.searchLower(ctx(), o), plainSearch(ctx(), o).toLowerCase());
}
save([{ ...get('t1'), content: 'Hello 새 본문' }]);
assert.match(M.searchLower(ctx(), get('t1')), /hello 새 본문/, '객체가 바뀌면 다시 계산');
save([{ ...get('p1'), title: '바뀐 프로젝트' }]);
assert.match(M.searchText(ctx(), get('t1')), /바뀐 프로젝트/, '관계형 상대 제목이 바뀌면 다시 계산');
save([{ id: 'B1', kind: 'page', title: '대상' }, { id: 'B2', kind: 'page', title: '링크', content: '[대상](#/p/B1)' },
  { id: 'B3', kind: 'page', parent: 'B1', title: '하위', content: '<!-- block {"type":"pageLink","pageId":"B1"} -->' },
  { id: 'B4', kind: 'page', title: '블록', content: '<!-- block {"type":"pageLink","pageId":"B1"} -->' }]);
const plainBack = (c, page) => c.objs.filter((o) => o.id !== page.id && o.id !== page.parent && [`#/p/${page.id}`, `"pageId":"${page.id}"`].some((s) => (o.content ?? '').includes(s)));
for (const o of ctx().objs) assert.deepEqual(M.pageBacklinks(ctx(), o).map((x) => x.id), plainBack(ctx(), o).map((x) => x.id));
assert.deepEqual(M.pageBacklinks(ctx(), get('B1')).map((x) => x.id), ['B2', 'B3', 'B4']);
save([{ ...get('B2'), content: '링크 지움' }]);
assert.deepEqual(M.pageBacklinks(ctx(), get('B1')).map((x) => x.id), ['B3', 'B4'], '본문이 바뀌면 백링크도');

// buildCtx가 직전 결과를 재사용해도(내용만 바뀐 저장) 처음부터 만든 것과 같아야 함 (무작위 편집 500번)
{
  const ref = (all) => { // 원래 알고리즘 그대로
    const byId = new Map(all.map((o) => [o.id, o])), hid = new Map();
    const hidden = (o, d = 0) => { if (!o || d > 200) return false; if (hid.has(o.id)) return hid.get(o.id); const h = !!o.trashed || hidden(byId.get(o.parent), d + 1); hid.set(o.id, h); return h; };
    const km = new Map(), vm = new Map();
    for (const o of all) { const m = o.kind === 'view' ? vm : km, k = o.parent ?? null; if (!m.has(k)) m.set(k, []); m.get(k).push(o); }
    for (const l of [...km.values(), ...vm.values()]) l.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.created ?? '').localeCompare(b.created ?? ''));
    return { objs: all.filter((o) => o.kind !== 'view' && !hidden(o)), byId, trash: all.filter((o) => o.trashed && o.kind !== 'view'),
      kids: (id) => (km.get(id) ?? []).filter((o) => !hidden(o)), allKids: (id) => km.get(id) ?? [], viewsOf: (id) => vm.get(id) ?? [], isTrashed: (id) => hidden(byId.get(id)) };
  };
  const snap = (c, ids) => ({ objs: c.objs, trash: c.trash, byId: ids.map((id) => c.byId.get(id)),
    per: ids.map((id) => [c.kids(id), c.allKids(id), c.viewsOf(id), c.isTrashed(id)]) });
  let seed = 3;
  const rnd = (n) => ((seed = (seed * 16807) % 2147483647) % n);
  let all = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, kind: i % 7 ? 'page' : 'view', parent: i < 4 ? null : `n${rnd(i)}`, order: rnd(3), created: `2026-01-0${rnd(9)}` }));
  for (let i = 0; i < 500; i++) {
    const j = rnd(all.length), o = all[j], r = rnd(10);
    const put = (x) => { all = all.map((y, k) => (k === j ? x : y)); };
    if (r < 5) put({ ...o, content: `${o.content ?? ''}x` }); // 내용만 (재사용 길)
    else if (r === 5) put({ ...o, trashed: o.trashed ? undefined : 't' });
    else if (r === 6) put({ ...o, order: rnd(3) });
    else if (r === 7) put({ ...o, parent: rnd(3) ? `n${rnd(30)}` : null });
    else if (r === 8) all = [...all, { id: `x${i}`, kind: 'page', parent: `n${rnd(30)}`, created: '2026-01-05' }];
    else all = all.filter((_, k) => k !== j);
    const ids = [null, ...all.map((x) => x.id)];
    assert.deepEqual(snap(M.buildCtx(all), ids), snap(ref(all), ids), `buildCtx 재사용 ${i}번째 편집`);
  }
}

console.log('model OK');

// 보기 "무작위 순서": 같은 시드·간격이면 같은 순서, 상위 N개는 섞은 뒤 자름, 시드가 바뀌면 다른 순서
{
  save([{ id: 'RND', kind: 'database', title: '무작위', schema: M.newSchema() }]);
  save(Array.from({ length: 30 }, (_, i) => ({ id: `rn${i}`, kind: 'page', parent: 'RND', title: `글${i}`, order: i })));
  const ids = (v) => M.runView(ctx(), get('RND'), v).rows.map((x) => x.id);
  const a = ids({ id: 'v1', shuffle: 'manual', topN: 7 });
  assert.equal(a.length, 7);
  assert.deepEqual(a, ids({ id: 'v1', shuffle: 'manual', topN: 7 }));
  assert.notDeepEqual(ids({ id: 'v1', shuffle: 'manual' }), ids({ id: 'v1' })); // 실제로 섞임
  assert.notDeepEqual(a, ids({ id: 'v1', seed: 'other', shuffle: 'manual', topN: 7 }));
  assert.deepEqual(ids({ id: 'v1', topN: 7 }), ['rn0', 'rn1', 'rn2', 'rn3', 'rn4', 'rn5', 'rn6']); // 끄면 원래대로
}

// 관계형: 휴지통 항목은 개수에서 빠짐 · 템플릿의 관계형 값은 반대쪽까지 연결 · 상대 날짜 필터는 새 항목에 날짜를 채움
{
  let os = [];
  const sv = (l) => { for (const o of l) os = [...os.filter((x) => x.id !== o.id), o]; };
  const cx = () => M.buildCtx(os);
  const [N, NV] = M.newDatabase({ id: 'N', title: '노트' }); sv([N, NV]);
  const [Dd, DV] = M.newDatabase({ id: 'Dd', title: '일기' }); sv([Dd, DV]);
  const r = M.addProperty(cx(), cx().byId.get('Dd'), 'relation', '노트'); sv(r.objs); sv(M.linkRelation(cx(), cx().byId.get('Dd'), r.prop.id, 'N'));
  sv([{ id: 'all', kind: 'page', parent: 'N', title: '모든 노트', props: {} }]);
  const col = M.columnsOf(cx(), cx().byId.get('Dd')).find((c) => c.name === '노트');
  sv([{ id: 'd1', kind: 'page', parent: 'Dd', title: 'a', props: {} }]);
  sv(M.setValue(cx(), cx().byId.get('d1'), col, ['all']));
  const back = M.columnsOf(cx(), cx().byId.get('N')).find((c) => c.type === 'relation');
  assert.equal(M.relIds(cx(), M.value(cx(), cx().byId.get('all'), back)).length, 1);
  sv([{ ...cx().byId.get('d1'), trashed: '2026-10-10' }]);
  assert.equal(M.relIds(cx(), M.value(cx(), cx().byId.get('all'), back)).length, 0, '휴지통 일기는 안 셈');
  sv([{ id: 'T', kind: 'template', parent: 'Dd', title: '새 일기', props: { 노트: ['all'] }, content: '' }]);
  const made = M.instantiateLinked(cx(), cx().byId.get('T'), 'Dd');
  sv(made);
  assert.deepEqual(M.relIds(cx(), M.value(cx(), cx().byId.get('all'), back)), [made[0].id], '템플릿으로 만든 일기가 반대쪽에 연결됨');
  const dc = M.addProperty(cx(), cx().byId.get('Dd'), 'date', '날짜'); sv(dc.objs);
  const cols = M.columnsOf(cx(), cx().byId.get('Dd'));
  const pre = M.presetsFromFilters({ filters: [{ prop: cols.find((c) => c.name === '날짜').id, op: 'is', value: 'today' }] }, cols, null);
  assert.equal(pre[0][1], M.today(), '「오늘」 필터 보기에서 만들면 날짜가 오늘');
}
console.log('관계형·템플릿·상대 날짜 OK');

// 동기화: 고치기 시작한 서버 사본(syncBase) 이후 바뀐 칸 → store.js가 changed로 보냄 (서버는 그 칸만 얹음)
{
  const from = M.syncBase({ id: 'x', kind: 'page', title: '제목', content: '본문', props: { 상태: '할 일', 태그: ['a'] }, updated: 't1' });
  assert.equal(from.content, undefined, '사본엔 본문 대신 지문만');
  assert.deepEqual(M.changedKeys(from, { id: 'x', kind: 'page', title: '제목', content: '본문', props: { 상태: '할 일', 태그: ['a'] }, updated: 't2' }), [], '수정 시각만 다르면 안 바뀐 것');
  assert.deepEqual(M.changedKeys(from, { id: 'x', kind: 'page', title: '새 제목', content: '본문', props: { 상태: '진행', 태그: ['a'], 마감: '2026-10-30' } }),
    ['title', 'props.상태', 'props.마감'], '속성은 이름별로');
  assert.deepEqual(M.changedKeys(from, { id: 'x', kind: 'page', title: '제목', content: '본문!', props: { 태그: ['a'] }, icon: '📌' }), ['props.상태', 'icon', 'content'], '지운 속성·새 칸·본문');
  assert.equal(M.textHash('같은 글'), M.textHash('같은 글'));
  assert.notEqual(M.textHash('같은 글'), M.textHash('같은 글.'));
}
console.log('동기화 고친 칸 OK');

// 복제: id가 들어가는 자리만 새 id로. 짧은 id(p0·k1·r1…)가 본문 글자·텍스트 속성 값과 같아도 그대로
{
  const os = [
    { id: 'p0', kind: 'page', parent: null, title: 'p0 노트', content: 'p0와 k1 글자는 그대로. [하위](#/p/s1)\n\n<!-- block {"type":"pageLink","pageId":"s1"} -->\n\n<!-- block {"type":"database","dbId":"k1"} -->\n\n<!-- block {"type":"button","label":"새 일","dbId":"k1","templateId":"t1"} -->\n' },
    { id: 's1', kind: 'page', parent: 'p0', title: 's1', content: '' },
    { id: 'k1', kind: 'database', parent: 'p0', title: '할 일', schema: { properties: [M.TITLE_PROP, { id: 'rel', name: '관련', type: 'relation', target: 'k1', pair: 'rel' }, { id: 'memo', name: '메모', type: 'text' }], defaultTemplate: 't1' } },
    { id: 't1', kind: 'template', parent: 'k1', title: 't1', props: { 관련: ['r1'] } },
    { id: 'r1', kind: 'page', parent: 'k1', title: 'r1', props: { 관련: ['r1'], 메모: 'r1' } },
    { id: 'v1', kind: 'view', parent: 'k1', name: '표', type: 'table', filters: [{ prop: 'rel', op: 'contains', value: 'r1' }] },
  ];
  const out = M.cloneTree(M.buildCtx(os), 'p0', { title: '사본' });
  const T = { p0: '사본', s1: 's1', k1: '할 일', t1: 't1', r1: 'r1', v1: '표' }; // 복제본은 제목(보기는 이름)으로 찾음
  const by = (old) => out.find((o) => (o.title ?? o.name) === T[old]);
  const nid = (old) => by(old).id;
  assert.equal(out.length, 6, '하위 페이지·DB·템플릿·행·보기까지');
  assert.ok(out.every((o) => !os.some((x) => x.id === o.id)), '모두 새 id');
  const root = by('p0');
  assert.equal(root.title, '사본');
  assert.ok(root.content.startsWith('p0와 k1 글자는 그대로.'), '본문 글자는 안 바뀜');
  assert.ok(root.content.includes(`(#/p/${nid('s1')})`) && root.content.includes(`"pageId":"${nid('s1')}"`), '링크·페이지 블록');
  assert.ok(root.content.includes(`"dbId":"${nid('k1')}"`) && root.content.includes(`"templateId":"${nid('t1')}"`), 'DB·버튼 블록');
  assert.equal(by('s1').parent, root.id);
  assert.equal(by('k1').schema.defaultTemplate, nid('t1'));
  assert.equal(by('k1').schema.properties[1].target, nid('k1'), '관계형 대상');
  assert.deepEqual(by('t1').props.관련, [nid('r1')], '템플릿의 관계형 값');
  assert.deepEqual(by('r1').props.관련, [nid('r1')], '행의 관계형 값');
  assert.equal(by('r1').props.메모, 'r1', '텍스트 값은 id와 같아도 그대로');
  assert.equal(by('r1').title, 'r1', '제목도 그대로');
  assert.equal(by('v1').parent, nid('k1'));
  assert.equal(by('v1').filters[0].value, nid('r1'), '보기 필터 값');
  assert.equal(os[4].props.관련[0], 'r1', '원본은 안 건드림');
}
console.log('복제 OK');

// buildCtx 직전 결과 2칸: 임시로 객체를 더해 부른 결과가 끼어도 다음 결과가 정확 (고친 값·하위 목록·휴지통)
{
  let os = [{ id: 'q1', kind: 'page', parent: null, title: '가' }, { id: 'q2', kind: 'page', parent: 'q1', title: '나' }];
  M.buildCtx(os);
  M.buildCtx([...os, { id: 'tmp', kind: 'page', parent: 'q1', title: '임시' }]);
  os = [os[0], { ...os[1], title: '나2' }];
  const c = M.buildCtx(os);
  assert.equal(c.byId.get('q2').title, '나2');
  assert.deepEqual(c.kids('q1').map((o) => o.id), ['q2'], '임시 행이 안 섞임');
  os = [os[0], { ...os[1], trashed: 't' }];
  assert.ok(M.buildCtx(os).isTrashed('q2'), '구조가 바뀌면 새로 계산');
}
console.log('buildCtx 캐시 OK');

// 오늘의 노트: 일기류 DB(날짜 속성)의 그 날짜 항목 → 없으면 기본 템플릿으로. 그런 DB가 없으면 날짜 제목 최상위 페이지
{
  let os = [
    { id: 'todo', kind: 'database', title: '할 일', schema: { properties: [M.TITLE_PROP, { id: 'd', name: '마감', type: 'date' }], defaultTemplate: 'tt' } },
    { id: 'tt', kind: 'template', parent: 'todo', title: '할 일 틀', content: '' },
  ];
  let r = M.dailyNote(M.buildCtx(os), '2026-10-24');
  assert.deepEqual([r.create.length, r.create[0].parent, r.create[0].title], [1, null, '2026-10-24'], '일기류 DB가 없으면 날짜 제목 최상위 페이지 (할 일 DB는 안 고름)');
  os = [...os, ...r.create];
  assert.deepEqual(M.dailyNote(M.buildCtx(os), '2026-10-24'), { id: r.id, create: [] }, '있으면 그 페이지');
  os.push({ id: 'dj', kind: 'database', title: '일기', schema: { properties: [M.TITLE_PROP, { id: 'dd', name: '날짜', type: 'date' }, { id: 'mood', name: '기분', type: 'text' }], defaultTemplate: 'dt' } },
    { id: 'dt', kind: 'template', parent: 'dj', title: '', content: '## 오늘 한 일\n', props: { 날짜: '@today', 기분: '보통' } });
  r = M.dailyNote(M.buildCtx(os), '2026-10-24');
  const row = r.create[0];
  assert.deepEqual([row.parent, row.title, row.props.날짜, row.props.기분, row.content], ['dj', '2026-10-24', '2026-10-24', '보통', '## 오늘 한 일\n'], '일기 DB에 기본 템플릿으로');
  os = [...os, ...r.create];
  assert.deepEqual(M.dailyNote(M.buildCtx(os), '2026-10-24'), { id: row.id, create: [] }, '오늘 항목이 있으면 그것');
  assert.equal(M.dailyNote(M.buildCtx(os), '2026-10-25').create[0].props.날짜, '2026-10-25', '다른 날은 새로');
}
console.log('오늘의 노트 OK');

// 여러 행 한꺼번에 (표 일괄 변경·MCP update_rows): 같은 값, (지금 값) => 새 값, 관계형은 반대쪽까지
{
  let o2 = [];
  const sv = (list) => { for (const o of list) o2 = [...o2.filter((x) => x.id !== o.id), o]; };
  const cx = () => M.buildCtx(o2);
  sv([{ id: 'D', kind: 'database', title: '목록', schema: M.newSchema() }, { id: 'Q', kind: 'database', title: '묶음', schema: M.newSchema() }]);
  let a = M.addProperty(cx(), cx().byId.get('D'), 'select', '분류'); sv(a.objs); const cat = a.prop;
  a = M.addProperty(cx(), cx().byId.get('D'), 'multi_select', '태그'); sv(a.objs); const tags = a.prop;
  a = M.addProperty(cx(), cx().byId.get('D'), 'relation', '묶음'); sv(a.objs); sv(M.linkRelation(cx(), cx().byId.get('D'), a.prop.id, 'Q'));
  const relc = M.propsOf(cx().byId.get('D')).find((p) => p.name === '묶음');
  sv([{ id: 'q1', kind: 'page', parent: 'Q', title: '첫 묶음', props: {} }]);
  for (let i = 0; i < 4; i++) sv([{ id: `r${i}`, kind: 'page', parent: 'D', title: `행${i}`, order: i, props: i === 0 ? { 태그: ['가'] } : {} }]);
  const pickRows = ['r0', 'r1', 'r2'].map((id) => cx().byId.get(id));
  sv(M.setValueAll(cx(), pickRows, cat, '일'));
  assert.deepEqual(['r0', 'r1', 'r2', 'r3'].map((id) => cx().byId.get(id).props.분류), ['일', '일', '일', undefined], '고른 행만');
  sv(M.setValueAll(cx(), pickRows, tags, (v) => [...new Set([...(v ?? []), '나'])]));
  assert.deepEqual(['r0', 'r1'].map((id) => cx().byId.get(id).props.태그), [['가', '나'], ['나']], '행마다 지금 값에 더하기');
  sv(M.setValueAll(cx(), pickRows, relc, ['q1']));
  assert.deepEqual(cx().byId.get('q1').props['목록'], ['r0', 'r1', 'r2'], '관계형: 반대쪽에 셋 다 (서로 덮어쓰지 않음)');
  // 복제: 사본은 각 원본 바로 아래, 한 번에
  const [made, moved] = M.copiesAfter(cx(), ['r0', 'r2']);
  sv(made); sv(moved);
  assert.deepEqual(cx().kids('D').filter((o) => o.kind === 'page').map((o) => o.title), ['행0', '행0 (사본)', '행1', '행2', '행2 (사본)', '행3']);
  assert.equal(made.length, 2);
}
console.log('여러 행 한꺼번에 OK');

// 끌어 순서 바꾸기: from번째를 to번째 앞/뒤로, 순서 번호는 바뀐 것만 (즐겨찾기 true → 번호)
{
  const a = ['A', 'B', 'C', 'D'];
  assert.deepEqual([M.moveItem(a, 0, 2, false), M.moveItem(a, 0, 2, true), M.moveItem(a, 3, 1, false), M.moveItem(a, 3, 1, true)].map((x) => x.join('')), ['BACD', 'BCAD', 'ADBC', 'ABDC']);
  assert.deepEqual(a, ['A', 'B', 'C', 'D'], '원래 목록은 그대로');
  assert.deepEqual(M.renumber([{ id: 'x', f: 1 }, { id: 'y', f: true }, { id: 'z', f: 2 }], 'f', 1), [{ id: 'y', f: 2 }, { id: 'z', f: 3 }], '바뀐 것만');
}
console.log('끌어 순서 바꾸기 OK');

{ // 홈 화면 위젯 「다가오는 일정」: 안 끝난 것만 시작 순, 표시 글자 (2026-11-09 월요일 기준)
  const cal = { id: 'CAL', kind: 'database', title: '일정', schema: { properties: [{ id: 'title', name: '이름', type: 'title' }, { id: 'd', name: '날짜', type: 'date' }] } };
  const ev = (id, 날짜) => ({ id, kind: 'page', parent: 'CAL', title: id, props: { 날짜 } });
  const c = M.buildCtx([cal, ev('later', '2026-11-19'), ev('past', '2026-11-08'), ev('tmr', '2026-11-10'), ev('today', '2026-11-09T18:00'),
    ev('ends', { start: '2026-11-08', end: '2026-11-09' }), ev('ongoing', { start: '2026-11-07', end: '2026-11-12' }), { ...ev('none'), props: {} }, ev(' ', '2026-11-09')]);
  assert.deepEqual(M.upcoming(c, cal, '2026-11-09').map((e) => `${e.id} ${e.when}`),
    ['ongoing ~11/12', 'ends 오늘까지', 'today 오늘 18:00', 'tmr 내일', 'later 11/19 (목)'], '지난 것·날짜 없는 것·제목 없는 것 빠짐');
  assert.equal(M.upcoming(c, cal, '2026-11-09', 2).length, 2, 'n개까지');
  assert.deepEqual(M.upcoming(c, undefined, '2026-11-09'), [], '일정 DB가 없으면 빈 목록');
}
console.log('위젯 일정 OK');
