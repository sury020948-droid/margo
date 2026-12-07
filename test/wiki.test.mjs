// LLM 위키 로직 자체 점검: node test/wiki.test.mjs
import assert from 'node:assert/strict';
import * as M from '../src/model.js';
import * as W from '../src/wiki.js';

let objs = [];
const save = (list) => { for (const o of list) objs = [...objs.filter((x) => x.id !== o.id), o]; };
const ctx = () => M.buildCtx(objs);

save(W.ensureWiki(ctx()));
assert.equal(W.ensureWiki(ctx()).length, 0, '위키는 한 번만 생성');
// 예전 위키(나중에 생긴 종류 선택지가 없음) → 없는 것만 보탬, 한 번만
{
  const db = W.wikiDb(ctx());
  save([{ ...db, schema: { ...db.schema, properties: M.propsOf(db).map((p) => (p.id === 'kind' ? { ...p, options: p.options.filter((o) => o.name !== W.ENTITY) } : p)) } }]);
  const [fixed] = W.ensureWiki(ctx());
  assert.deepEqual(M.propsOf(fixed).find((p) => p.id === 'kind').options.map((o) => o.name), W.KINDS.map((k) => k.name));
  save([fixed]);
  assert.equal(W.ensureWiki(ctx()).length, 0, '보탠 뒤엔 그대로');
}

const a = W.newNote(ctx(), { title: '트랜스포머', kind: W.PERMANENT, content: '[[어텐션]] 기반 구조. [[없는 노트]]도 가리킴.' });
save([a]);
const b = W.newNote(ctx(), { title: '어텐션', kind: W.PERMANENT, content: '트랜스포머의 핵심. Transformer 아님. [[트랜스포머|변환기]]' });
const c = W.newNote(ctx(), { title: 'GPT', kind: W.MOC, content: 'GPT는 트랜스포머로 만든다. GPTs 와 myGPT 는 다른 말. `트랜스포머`' });
save([b, c]);
assert.match(W.zidOf(ctx(), a), /^\d{12}$/, '영구 메모엔 시각 기반 ID');
assert.notEqual(W.zidOf(ctx(), a), W.zidOf(ctx(), b), 'ID는 겹치지 않음');
assert.equal(W.zidOf(ctx(), c), undefined, '허브 노트엔 ID 없음');

// 링크·백링크 (별칭 링크도 인식)
const g = W.graph(ctx());
assert.deepEqual([...g.out.get(a.id)], [b.id]);
assert.deepEqual([...g.inc.get(a.id)], [b.id], '[[이름|별칭]]도 백링크');
assert.ok(g.missing.has('없는 노트'), '없는 노트로 가는 링크 따로 기록');
assert.equal(W.backlinks(ctx(), b)[0].note.id, a.id);
assert.match(W.backlinks(ctx(), b)[0].lines[0], /어텐션/);

// 링크 안 된 언급: 한글은 조사 붙어도, 코드 안은 제외, 영어는 단어 경계
const um = W.unlinkedMentions(ctx(), a);
assert.deepEqual(um.map((x) => x.note.id).sort(), [b.id, c.id].sort());
assert.equal(um.find((x) => x.note.id === c.id).count, 1, '`코드` 안은 언급 아님');
assert.equal(W.mentionRanges('GPTs 와 myGPT 는 GPT!', 'GPT').length, 1, '영어는 단어 경계');
assert.equal(W.linkMentions('트랜스포머는 좋다', '트랜스포머'), '[[트랜스포머]]는 좋다');
assert.equal(W.linkMentions('transformer rocks', 'Transformer'), '[[Transformer|transformer]] rocks');
// 위치가 밀리지 않음: 소문자로 바꾸면 길이가 변하는 글자(İ → i̇)가 앞에 있어도, 자모가 나뉜(NFD) 한글도
assert.equal(W.linkMentions('İİ 메모: 파이썬 공부', '파이썬'), 'İİ 메모: [[파이썬]] 공부');
assert.equal(W.linkMentions(`오늘 ${'파이썬'.normalize('NFD')} 공부`, '파이썬'), '오늘 [[파이썬]] 공부', 'NFD도 찾고 NFC로 맞춤');
assert.equal(W.linkMentions('İ PYTHON, pythonic', 'Python'), 'İ [[Python|PYTHON]], pythonic', '대소문자 무시·단어 경계는 그대로');
assert.deepEqual(W.mentionRanges('İ 파이썬', '파이썬'), [[2, 5]], '위치는 원래 본문 기준');

// 캐시: 링크 안 된 언급은 캐시 없이 계산한 것(mentionRanges)과 같고, 노트를 바꾸면 새로 계산
const plainUm = (c, note) => W.graph(c).notes.filter((o) => o.id !== note.id).map((o) => [o.id, W.mentionRanges(o.content, note.title).length]).filter(([, n]) => n);
for (const n of W.graph(ctx()).notes) assert.deepEqual(W.unlinkedMentions(ctx(), n).map((x) => [x.note.id, x.count]), plainUm(ctx(), n));
save([{ ...c, content: `${c.content} 트랜스포머 또 트랜스포머` }]);
assert.equal(W.unlinkedMentions(ctx(), a).find((x) => x.note.id === c.id).count, 3, '본문이 바뀌면 다시 셈');
save([{ ...ctx().byId.get(c.id), content: '[[트랜스포머]]' }]);
assert.deepEqual([...W.graph(ctx()).inc.get(a.id)].sort(), [b.id, c.id].sort(), '링크 캐시도 바뀐 노트만 새로');
save([{ ...ctx().byId.get(c.id), content: `${'트랜스포머'.normalize('NFD')} 이야기` }]);
assert.equal(W.unlinkedMentions(ctx(), a).find((x) => x.note.id === c.id)?.count, 1, 'NFD 본문의 언급도 셈');
save([c]);

// 이름 바꾸기 → 다른 노트의 링크도 따라감 (별칭 유지)
save([{ ...a, title: 'Transformer 구조' }, ...W.renameLinks(ctx(), '트랜스포머', 'Transformer 구조', a.id)]);
assert.match(ctx().byId.get(b.id).content, /\[\[Transformer 구조\|변환기\]\]/);
assert.deepEqual([...W.graph(ctx()).inc.get(a.id)], [b.id], '이름 바꿔도 백링크 유지');

// 삭제하면 링크는 "없는 노트"가 됨 (저장된 백링크가 없으니 어긋날 게 없음)
objs = objs.filter((o) => o.id !== b.id);
assert.ok(W.graph(ctx()).missing.has('어텐션'));

// 빠른 캡처 · 그래프: 전체 / 로컬(깊이) / 임시 메모 숨기기
save([W.capture(ctx(), '빠른 생각 하나\n자세한 건 나중에 [[GPT]]')]);
const cap = W.graph(ctx()).notes.find((n) => n.title === '빠른 생각 하나');
assert.equal(W.kindOf(ctx(), cap), W.FLEETING);
assert.match(cap.content, /자세한 건/);
assert.equal(W.capture(ctx(), 'x'.repeat(60)).title.length, 41, '긴 첫 줄은 40자 + …');
assert.ok(W.graphData(ctx()).nodes.some((n) => n.missing && n.title === '어텐션'));
assert.ok(!W.graphData(ctx(), { fleeting: false }).nodes.some((n) => n.id === cap.id));
const local = W.graphData(ctx(), { center: c.id, depth: 1, missing: false });
assert.deepEqual(local.nodes.map((n) => n.id).sort(), [c.id, cap.id].sort(), '로컬 그래프는 이웃만');
assert.equal(local.nodes.find((n) => n.id === c.id).refs, 1, '점 크기 = 들어오는 링크 수');

// 영구 메모로 승격하면 ID 자동
save([{ ...cap, props: { ...cap.props, [W.propName(ctx(), 'kind')]: W.PERMANENT } }]);
assert.match(W.missingIds(ctx())[0].props.ID, /^\d{12}$/);

// '모든 항목'(통합 DB)에는 위키 노트·위키 속성이 섞이지 않음
const [allDb] = M.newDatabase({ system: 'all', schema: { sources: 'all' } });
save([allDb, { id: 'p', kind: 'page', parent: null, title: '일반 페이지' }]);
assert.deepEqual(M.rowsOf(ctx(), ctx().byId.get(allDb.id)).map((o) => o.id), ['p']);
assert.ok(!M.columnsOf(ctx(), ctx().byId.get(allDb.id)).some((col) => col.name === '종류'));

// 저장할 때마다 링크 구조를 재사용해도 처음부터 다시 만든 것과 같아야 함 (무작위 편집 300번)
const fresh = (c) => {
  const notes = W.graph(c).notes, byTitle = new Map(), out = {}, inc = {}, missing = {};
  for (const n of notes) { const k = W.norm(n.title); if (k && !byTitle.has(k)) byTitle.set(k, n.id); out[n.id] = []; inc[n.id] = []; }
  for (const n of notes) for (const t of W.linksIn(n.content)) {
    const hit = byTitle.get(W.norm(t));
    if (hit) { if (hit !== n.id && !out[n.id].includes(hit)) { out[n.id].push(hit); inc[hit].push(n.id); } } else (missing[W.norm(t)] ??= { title: t, from: [] }).from.includes(n.id) || missing[W.norm(t)].from.push(n.id);
  }
  return { out, inc, missing, resolve: [...byTitle.keys(), '없음'].map((k) => [k, byTitle.get(k)]) };
};
const seen = (c) => {
  const g = W.graph(c), obj = (m, f) => Object.fromEntries([...m].map(([k, v]) => [k, f(v)]));
  return { out: obj(g.out, (s) => [...s]), inc: obj(g.inc, (s) => [...s]), missing: obj(g.missing, (m) => ({ title: m.title, from: [...m.from] })),
    resolve: fresh(c).resolve.map(([k]) => [k, g.resolve(k)?.id]) };
};
let seed = 1;
const rnd = (n) => ((seed = (seed * 16807) % 2147483647) % n);
const names = ['가', '나', 'Da', 'da', '라', '마'];
for (let i = 0; i < 300; i++) {
  const notes = W.graph(ctx()).notes, n = notes[rnd(notes.length)];
  const r = rnd(5);
  if (!n || r === 3) save([W.newNote(ctx(), { title: names[rnd(6)], content: `[[${names[rnd(6)]}]]` })]);
  else if (r === 0) save([{ ...n, content: `${n.content}글자` }]); // 본문만 (구조 재사용)
  else if (r === 1) save([{ ...n, content: `${n.content} [[${names[rnd(6)]}]]` }]);
  else if (r === 2) save([{ ...n, title: names[rnd(6)] }]);
  else save([{ ...n, trashed: true }]);
  assert.deepEqual(seen(ctx()), fresh(ctx()), `그래프 재사용 ${i}번째 편집`);
}
// 추출한 노트 이름: [[링크]]가 겹치지 않게 (대소문자·앞뒤 공백 무시하고 같으면 번호, 있는 번호는 건너뜀)
{
  const base = W.ensureWiki(M.buildCtx([]));
  const cx = (extra) => M.buildCtx([...base, ...extra]);
  const n1 = W.newNote(cx([]), { title: '어텐션' }), n2 = W.newNote(cx([]), { title: '어텐션 (2)' }), n3 = W.newNote(cx([]), { title: 'GPT' });
  assert.equal(W.freeTitle(cx([n1, n3]), '새 생각'), '새 생각');
  assert.equal(W.freeTitle(cx([n1, n3]), '어텐션'), '어텐션 (2)');
  assert.equal(W.freeTitle(cx([n1, n2, n3]), '어텐션'), '어텐션 (3)');
  assert.equal(W.freeTitle(cx([n1, n3]), 'gpt'), 'gpt (2)');
}
// 노트 합치기: 제목·본문 덧붙이기(캡처로 잘린 제목은 빼고), 태그 합치기, [[from]] 링크는 [[into]]로
{
  let o3 = W.ensureWiki(M.buildCtx([]));
  const cx = () => M.buildCtx(o3);
  const put3 = (l) => { for (const o of l) o3 = [...o3.filter((x) => x.id !== o.id), o]; };
  const tp = W.propName(cx(), 'tags');
  const into = W.newNote(cx(), { title: '어텐션', content: '원래 본문' });
  put3([into]);
  const memo = { ...W.capture(cx(), '스케일링 이유\n√d로 나누는 건 기울기 때문'), props: { [tp]: ['수학'] } };
  const longMemo = W.capture(cx(), '가'.repeat(50) + '\n둘째 줄');
  const ref = W.newNote(cx(), { title: '참고', content: '[[스케일링 이유]] 참고' });
  put3([memo, longMemo, ref]);
  let out = W.mergeNote(cx(), memo, cx().byId.get(into.id));
  assert.equal(out[0].id, into.id);
  assert.equal(out[0].content, '원래 본문\n\n스케일링 이유\n\n√d로 나누는 건 기울기 때문\n');
  assert.deepEqual(out[0].props[tp], ['수학'], '태그 합침');
  assert.equal(out.find((o) => o.id === ref.id).content, '[[어텐션]] 참고\n', '링크는 합친 노트로');
  put3(out);
  out = W.mergeNote(cx(), longMemo, cx().byId.get(into.id));
  assert.ok(out[0].content.endsWith(`\n\n${'가'.repeat(50)}\n둘째 줄\n`) && !out[0].content.includes('…'), '잘린 제목은 안 붙임');
  assert.equal(W.mergeNote(cx(), { ...memo, content: '' }, { ...into, content: '' })[0].content, '스케일링 이유\n', '빈 본문에 합치기');
}
console.log('위키 점검 통과');
