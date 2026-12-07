// MCP 서버 자체 점검: node mcp-server/test.mjs
// 임시 폴더로 노트 앱 서버를 따로 켜고, 클로드 코드처럼 MCP로 접속해 모든 도구를 불러 봄. 실제 노트는 안 건드림.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import * as M from '../src/model.js';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const NOTES = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-mcp-'));
const PORT = 4790 + Math.floor(Math.random() * 100);
const URL_ = `http://127.0.0.1:${PORT}`;
const app = spawn('node', [path.join(HERE, '../server.js')], { env: { ...process.env, PORT, NOTES_DIR: NOTES }, stdio: 'ignore' });
for (let i = 0; i < 50; i++) { if (await fetch(`${URL_}/api/objects`).then(() => true, () => false)) break; await new Promise((r) => setTimeout(r, 200)); }

// 준비: 할 일 DB (상태·숫자·선택·날짜) + 프로젝트 DB (관계형 양방향)
let objs = [];
const save = (list) => { for (const o of list) objs = [...objs.filter((x) => x.id !== o.id), o]; };
const ctx = () => M.buildCtx(objs);
const [T, TV] = M.newDatabase({ title: '할 일' }); save([T, TV]);
const [P, PV] = M.newDatabase({ title: '프로젝트' }); save([P, PV]);
for (const [type, name] of [['status', '상태'], ['number', '시간'], ['select', '분류'], ['date', '마감'], ['relation', '프로젝트']]) {
  const r = M.addProperty(ctx(), ctx().byId.get(T.id), type, name); save(r.objs);
  if (type === 'relation') save(M.linkRelation(ctx(), ctx().byId.get(T.id), r.prop.id, P.id));
}
save([{ id: 'p1', kind: 'page', parent: P.id, title: '노트 앱', content: '' }]);
for (const o of objs) await fetch(`${URL_}/api/objects/${o.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

const client = new Client({ name: 'test', version: '1' });
await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(HERE, 'index.js')], env: { ...process.env, NOTES_URL: URL_ } }));
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { text: r.content[0].text, err: !!r.isError };
};
const files = (dir) => fs.readdirSync(path.join(NOTES, dir));

try {
  const tools = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(tools, ['add_property', 'create_database', 'create_page', 'create_view', 'daily_note', 'delete_page', 'get_database_schema', 'list_pages', 'list_trash', 'query_database', 'read_page', 'restore_page', 'search', 'set_default_template', 'set_order', 'set_property_display', 'update_page', 'update_rows',
    'wiki_capture', 'wiki_create_note', 'wiki_graph', 'wiki_link_mentions', 'wiki_links', 'wiki_list_notes', 'wiki_merge_note']);

  // 일반 페이지 만들기 → 파일 생김
  let r = await call('create_page', { title: '장보기', content: '- [ ] 우유\n- [ ] 빵', icon: '🛒' });
  assert(!r.err, r.text);
  assert(files('pages').includes('장보기.md'), '페이지 파일 생성');
  assert.match(fs.readFileSync(path.join(NOTES, 'pages/장보기.md'), 'utf8'), /우유/);
  assert(!(await call('update_page', { page: '장보기', icon: '' })).err);
  // 없는 인자(body 등)를 조용히 버리면 「고쳤어요」만 나오고 본문은 그대로 → 이름을 알려 주며 거절
  const bad = await call('update_page', { page: '장보기', body: '바뀌면 안 됨' });
  assert(bad.err && /body/.test(bad.text), `모르는 인자 거절: ${bad.text}`);
  assert.doesNotMatch(fs.readFileSync(path.join(NOTES, 'pages/장보기.md'), 'utf8'), /바뀌면 안 됨/);
  assert.doesNotMatch(fs.readFileSync(path.join(NOTES, 'pages/장보기.md'), 'utf8'), /^icon:/m, '빈 문자열이면 아이콘 제거');
  // 사진 크기·정렬: 도구 설명에 표기가 있고, 쓴 그대로 저장·읽기
  assert.match((await client.listTools()).tools.find((t) => t.name === 'create_page').description, /"previewWidth":300/);
  const img = '<!-- block {"type":"image","url":"/files/a.png","previewWidth":250,"textAlignment":"right"} -->';
  assert(!(await call('create_page', { title: '사진', content: img })).err);
  assert((await call('read_page', { page: '사진' })).text.includes(img), '사진 크기 표기 유지');
  // 랜덤 문구 블록: 설명에 표기가 있고, 쓴 그대로 저장·읽기
  assert.match((await client.listTools()).tools.find((t) => t.name === 'update_page').description, /"type":"randomQuote"/);
  const rq = '<!-- block {"type":"randomQuote","dbId":"x","interval":"day"} -->';
  assert(!(await call('update_page', { page: '사진', append_content: rq })).err);
  assert((await call('read_page', { page: '사진' })).text.includes(rq), '랜덤 문구 표기 유지');

  // DB 항목 만들기: 새 선택 옵션 자동 추가, 관계형은 제목으로 → 반대쪽도 연결
  r = await call('create_page', { title: '설계', parent: '할 일', properties: { 상태: '진행 중', 시간: 3, 분류: '개발', 마감: '2026-10-01', 프로젝트: ['노트 앱'] } });
  assert(!r.err, r.text);
  await call('create_page', { title: '테스트', parent: '할 일', properties: { 상태: '완료', 시간: 5, 분류: '개발' } });
  await call('create_page', { title: '청소', parent: '할 일', properties: { 상태: '시작 전', 시간: 1 } });
  assert(files('databases/할 일').includes('설계.md'), 'DB 항목은 databases/<DB>/ 에 저장');
  const proj = (await (await fetch(`${URL_}/api/objects`)).json()).find((o) => o.id === 'p1');
  assert.equal(proj.props['할 일'].length, 1, '관계형 반대쪽 자동 연결');
  assert.match((await call('get_database_schema', { database: '할 일' })).text, /분류: 선택.*개발/, '새 옵션이 스키마에 추가됨');

  // 잘못된 값은 이유와 함께 거절
  assert.match((await call('create_page', { title: 'x', parent: '할 일', properties: { 상태: '없는상태' } })).text, /다음 중 하나/);
  assert.match((await call('create_page', { title: 'x', parent: '할 일', properties: { 없는속성: 1 } })).text, /속성이 없어요/);

  // 필터·정렬
  r = await call('query_database', { database: '할 일', filters: [{ property: '분류', op: 'is', value: '개발' }], sorts: [{ property: '시간', direction: 'desc' }] });
  assert.match(r.text, /항목 2개/);
  assert(r.text.indexOf('테스트') < r.text.indexOf('설계'), '시간 내림차순');
  r = await call('query_database', { database: '할 일', filters: [{ property: '상태', op: 'group', value: 'done' }] });
  assert.match(r.text, /항목 1개[\s\S]*테스트/);
  assert.match((await call('query_database', { database: '할 일', filters: [{ property: '시간', op: 'contains', value: 1 }] })).text, /쓸 수 있는 연산자/);

  // 저장된 보기의 "무작위 순서 + N개만"을 따름 (같은 시드면 같은 결과)
  const RV = M.newView(T.id, 'table', { name: '무작위 2', shuffle: 'manual', seed: 's1', topN: 2 });
  await fetch(`${URL_}/api/objects/${RV.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(RV) });
  assert.match((await call('get_database_schema', { database: '할 일' })).text, /무작위 2 .*무작위 순서\(직접 다시 뽑을 때만\) · 무작위 2개만/);
  r = await call('query_database', { database: '할 일', view: '무작위 2' });
  assert.match(r.text, /항목 2개/);
  assert.equal((await call('query_database', { database: '할 일', view: '무작위 2' })).text, r.text, '같은 시드면 같은 순서');

  // 읽기 · 수정 · 덧붙이기
  r = await call('read_page', { page: '설계' });
  assert.match(r.text, /상태: 진행 중[\s\S]*프로젝트: 노트 앱/);
  r = await call('update_page', { page: '설계', title: '설계 문서', properties: { 상태: '완료', 시간: null }, append_content: '## 메모\n초안 끝' });
  assert(!r.err, r.text);
  r = await call('read_page', { page: '설계 문서' });
  assert.match(r.text, /상태: 완료/);
  assert.doesNotMatch(r.text, /시간:/);
  assert.match(r.text, /초안 끝/);
  assert(files('databases/할 일').includes('설계 문서.md') && !files('databases/할 일').includes('설계.md'), '제목 바꾸면 파일 이름도 바뀜');

  // 여러 항목 한꺼번에: 고르기 없으면 거절, 미리보기는 안 바꿈, 같은 값·다중 선택 더하기·관계형 더하기
  assert.match((await call('update_rows', { database: '할 일', properties: { 시간: 1 } })).text, /filters나 ids/);
  r = await call('update_rows', { database: '할 일', filters: [{ property: '분류', op: 'is', value: '개발' }], properties: { 시간: 9 }, preview: true });
  assert.match(r.text, /바뀔 항목 2개/);
  assert.doesNotMatch((await call('read_page', { page: '설계 문서' })).text, /시간: 9/, '미리보기는 안 바꿈');
  r = await call('update_rows', { database: '할 일', filters: [{ property: '분류', op: 'is', value: '개발' }], properties: { 시간: 9 } });
  assert(!r.err, r.text);
  assert.match(r.text, /2개 항목을 바꿨어요/);
  assert.match((await call('read_page', { page: '테스트' })).text, /시간: 9/);
  assert.match((await call('read_page', { page: '청소' })).text, /시간: 1/, '안 고른 항목은 그대로');
  r = await call('update_rows', { database: '할 일', ids: ['테스트', '청소'], add: { 프로젝트: ['노트 앱'] } });
  assert(!r.err, r.text);
  const proj2 = (await (await fetch(`${URL_}/api/objects`)).json()).find((o) => o.id === 'p1');
  assert.equal(proj2.props['할 일'].length, 3, '관계형 더하기: 반대쪽에 셋 다 (서로 덮어쓰지 않음)');
  assert.match((await call('update_rows', { database: '할 일', all: true, add: { 시간: ['1'] } })).text, /다중 선택·관계형/);

  // 목록 · 검색
  assert.match((await call('list_pages')).text, /할 일 \[데이터베이스, 항목 3개\]/);
  assert.match((await call('list_pages', { parent: '할 일' })).text, /청소/);
  assert.match((await call('search', { query: '우유' })).text, /장보기/);
  assert.match((await call('read_page', { page: '없는 페이지' })).text, /찾을 수 없어요/);

  // 삭제 → 앱 휴지통(파일은 그대로, trashed 표시) → 목록·검색에서 빠짐 → 되살리기
  r = await call('delete_page', { page: '장보기' });
  assert(!r.err, r.text);
  assert(fs.readFileSync(path.join(NOTES, 'pages/장보기.md'), 'utf8').includes('trashed:'), '휴지통 표시');
  assert.doesNotMatch((await call('search', { query: '우유' })).text, /장보기/, '휴지통 속 페이지는 검색에 안 나옴');
  assert.match((await call('list_trash')).text, /장보기/);
  r = await call('restore_page', { page: '장보기' });
  assert(!r.err, r.text);
  assert.match((await call('search', { query: '우유' })).text, /장보기/, '되살리면 다시 나옴');
  await call('delete_page', { page: '장보기' });

  // ── LLM 위키 ──
  r = await call('wiki_create_note', { title: '트랜스포머', type: '영구 메모', content: '[[어텐션]]을 쌓은 구조. [[임베딩]]도 씀.', tags: ['아키텍처'] });
  assert(!r.err, r.text);
  assert.match(r.text, /ID=\d{12}/, '영구 메모엔 ID 자동');
  assert.match(r.text, /아직 없는 노트로 가는 링크: 어텐션, 임베딩/);
  assert(files('databases/LLM 위키').includes('트랜스포머.md'), '위키 노트는 databases/LLM 위키/ 에 저장');
  assert.match((await call('wiki_create_note', { title: '트랜스포머' })).text, /이미 있어요/);
  // 예전 위키(대상 노트 선택지 없음)도 위키 도구를 부르면 선택지가 생기고 그 종류로 만들 수 있음
  {
    const wdb = async () => (await (await fetch(`${URL_}/api/objects`)).json()).find((o) => o.system === 'wiki');
    const db = await wdb();
    const strip = (p) => (p.id === 'kind' ? { ...p, options: p.options.filter((o) => o.name !== '대상 노트') } : p);
    await fetch(`${URL_}/api/objects/${db.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...db, schema: { ...db.schema, properties: db.schema.properties.map(strip) } }) });
    r = await call('wiki_create_note', { title: '김철수', type: '대상 노트', content: '같은 반 친구.' });
    assert(!r.err, r.text);
    assert((await wdb()).schema.properties.find((p) => p.id === 'kind').options.some((o) => o.name === '대상 노트'), '없던 종류 선택지를 보탬');
    assert.match((await call('wiki_list_notes', { type: '대상 노트' })).text, /김철수 \[대상 노트\]/);
    await call('delete_page', { page: '김철수' });
  }
  await call('wiki_create_note', { title: '어텐션', type: '출처 메모', content: '트랜스포머의 핵심 부품.' });
  r = await call('wiki_links', { note: '트랜스포머' });
  assert.match(r.text, /백링크 \(이 노트를 언급한 곳\) 0/);
  assert.match(r.text, /링크 안 된 언급 1[\s\S]*어텐션/);
  r = await call('wiki_link_mentions', { note: '트랜스포머' });
  assert.match(r.text, /어텐션\(1곳\)/);
  r = await call('wiki_links', { note: '트랜스포머' });
  assert.match(r.text, /백링크 \(이 노트를 언급한 곳\) 1[\s\S]*\[\[트랜스포머\]\]의 핵심/);
  // 이름 바꾸면 다른 노트의 링크도 따라감
  assert(!(await call('update_page', { page: '트랜스포머', title: 'Transformer' })).err);
  assert.match((await call('read_page', { page: '어텐션' })).text, /\[\[Transformer\]\]의 핵심/);
  // 인박스 → 영구 메모로 승격하면 ID 자동
  r = await call('wiki_capture', { text: 'RLHF 정리하기\n논문 찾아보기' });
  assert.match(r.text, /인박스에 넣었어요: RLHF 정리하기/);
  assert.match((await call('wiki_list_notes', { type: '임시 메모' })).text, /노트 1개[\s\S]*RLHF/);
  await call('update_page', { page: 'RLHF 정리하기', properties: { 종류: '영구 메모' } });
  assert.match((await call('wiki_list_notes', { type: '영구 메모' })).text, /RLHF 정리하기 \[영구 메모\] ID=\d{12}/);
  r = await call('wiki_graph');
  assert.match(r.text, /노트 3개 · 연결 3개/);
  assert.match(r.text, /Transformer → 어텐션/);
  assert.match(r.text, /연결 없는 노트 1[\s\S]*RLHF/);
  assert.match((await call('wiki_graph', { center: '어텐션' })).text, /노트 2개/);
  // 소문자로 바꾸면 길이가 변하는 글자(İ)·자모가 나뉜(NFD) 본문도 엉뚱한 곳을 자르지 않고 링크
  await call('wiki_create_note', { title: '위치 시험', content: `İİ 표시 뒤 ${'어텐션'.normalize('NFD')} 설명` });
  assert.match((await call('wiki_link_mentions', { note: '어텐션' })).text, /위치 시험\(1곳\)/);
  assert.match((await call('read_page', { page: '위치 시험' })).text, /İİ 표시 뒤 \[\[어텐션\]\] 설명/);
  // 합치기: 메모 본문이 대상 끝에, [[메모]] 링크는 대상으로, 메모는 휴지통
  await call('wiki_capture', { text: '스케일링 메모\n√d로 나눔' });
  await call('wiki_create_note', { title: '가리키는 노트', content: '[[스케일링 메모]] 볼 것' });
  r = await call('wiki_merge_note', { from: '스케일링 메모', into: '어텐션' });
  assert(!r.err, r.text);
  assert.match(r.text, /휴지통으로, 다른 노트 1개의 링크/);
  assert.match((await call('read_page', { page: '어텐션' })).text, /\[\[Transformer\]\]의 핵심 부품\.\n\n스케일링 메모\n\n√d로 나눔$/);
  assert.match((await call('read_page', { page: '가리키는 노트' })).text, /\[\[어텐션\]\] 볼 것/);
  assert.match((await call('list_trash')).text, /스케일링 메모/);
  assert.match((await call('wiki_merge_note', { from: '어텐션', into: '어텐션' })).text, /같은 노트/);
  // 데이터베이스 만들기(노션 옮기기): 페이지 안 인라인 DB + 속성(선택·상태·관계형·롤업) → 항목·보기·템플릿
  assert(!(await call('create_page', { title: '글', cover: 'https://example.com/c.jpg' })).err);
  assert.equal((await (await fetch(`${URL_}/api/objects`)).json()).find((o) => o.title === '글').cover, 'https://example.com/c.jpg');
  r = await call('create_database', { title: '노트분류', parent: '글' });
  assert(!r.err, r.text);
  r = await call('create_database', { title: '일기', parent: '글', icon: '📔', title_property: '제목', properties: [
    { name: '날짜', type: 'date' }, { name: '기분', type: 'multi_select', options: ['평온', { name: '행복', color: 'orange' }] },
    { name: '진행', type: 'status', options: [{ name: '쓰는 중', group: 'doing' }, { name: '다 씀', group: 'done' }] },
    { name: '노트', type: 'relation', target: '노트분류' }, { name: '노트 수', type: 'rollup', relation: '노트', fn: 'count' },
  ] });
  assert(!r.err, r.text);
  assert.match(r.text, /페이지 안 인라인[\s\S]*제목\(제목\), 날짜\(날짜\), 기분\(다중 선택\), 진행\(상태\), 노트\(관계형\), 노트 수\(롤업\)/);
  assert.match((await call('read_page', { page: '글' })).text, /"type":"database"/, '부모 본문에 인라인 DB 블록');
  assert.match((await call('get_database_schema', { database: '노트분류' })).text, /일기: 관계형/, '관계형 반대쪽 자동');
  assert.match((await call('create_database', { title: 'x', properties: [{ name: '날짜', type: 'date' }, { name: '날짜', type: 'text' }] })).text, /이미 있어요/);
  await call('create_page', { title: '시', parent: '노트분류' });
  for (let i = 1; i <= 9; i++) assert(!(await call('create_page', { title: `일기 ${i}`, parent: '일기', properties: { 날짜: `2026-09-0${i}`, 기분: ['행복'], 진행: '다 씀', 노트: ['시'] } })).err);
  assert.match((await call('query_database', { database: '일기', filters: [{ property: '노트 수', op: 'eq', value: 1 }] })).text, /항목 9개/);
  r = await call('create_view', { database: '일기', name: 'Serendipity', shuffle: 'day', top_n: 7 });
  assert.match(r.text, /만들었어요[\s\S]*무작위\(하루마다\) · 7개만/);
  assert.match((await call('query_database', { database: '일기', view: 'Serendipity' })).text, /항목 7개/);
  assert.match((await call('create_view', { database: '일기', name: 'Serendipity', type: 'calendar', date_property: '날짜' })).text, /바꿨어요/);
  assert.match((await call('get_database_schema', { database: '일기' })).text, /Serendipity \(캘린더\)/);
  assert.match((await call('add_property', { database: '일기', property: { name: '하이라이트', type: 'text' } })).text, /하이라이트\(텍스트\)/);
  r = await call('create_page', { title: '회고', parent: '일기', template: true, content: '## 잘한 점' });
  assert.match(r.text, /회고 \[템플릿\]/);
  assert.match((await call('create_page', { title: 'y', parent: '글', template: true })).text, /데이터베이스 안에만/);
  // 템플릿 안 표: 본문에 mode가 붙고, 템플릿으로 만든 페이지엔 새 표가 복사됨
  r = await call('create_database', { title: '할 일 목록', parent: '회고', properties: [{ name: '완료', type: 'checkbox' }] });
  assert.match(r.text, /인라인/);
  r = await call('create_database', { title: '공유 표', parent: '회고', template_mode: 'shared' });
  const tpl = (await call('read_page', { page: '회고' })).text;
  assert.match(tpl, /"mode":"copy"/);
  assert.match(tpl, /"mode":"shared"/);
  // 속성 표시 여부 · 보기 레이아웃
  assert.match((await call('set_property_display', { database: '일기', property: '하이라이트', page_show: 'empty' })).text, /비어 있을 때 숨기기/);
  assert.match((await call('get_database_schema', { database: '일기' })).text, /하이라이트: .*비어 있으면 숨김/);
  assert.match((await call('create_view', { database: '일기', name: '갤러리', type: 'gallery', open_mode: 'side', cover: 'none', card_size: 'l', page_size: 10, icons: false })).text, /만들었어요/);
  const gv = (await (await fetch(`${URL_}/api/objects`)).json()).find((o) => o.kind === 'view' && o.name === '갤러리');
  assert.deepEqual([gv.openMode, gv.cover, gv.cardSize, gv.pageSize, gv.icons], ['side', 'none', 'l', 10, false]);
  // 줄바꿈: 표는 기본이 줄바꿈(false만 저장 → 칸마다 한 줄), 다른 보기는 기본이 한 줄(true만 저장)
  const lay = async (args) => { await call('create_view', { database: '일기', name: '줄바꿈', ...args }); const v = (await (await fetch(`${URL_}/api/objects`)).json()).find((o) => o.kind === 'view' && o.name === '줄바꿈'); return [v.wrap, v.icons]; };
  assert.deepEqual(await lay({ wrap: false, icons: false }), [false, false]);
  assert.deepEqual(await lay({}), [false, false], '안 주면 그대로');
  assert.deepEqual(await lay({ wrap: true, icons: true }), [undefined, undefined], '기본값을 주면 저장된 값을 지움');
  assert.deepEqual([(await lay({ type: 'list', wrap: true }))[0], (await lay({ type: 'list', wrap: false }))[0]], [true, undefined]);
  // 자유 배치: 앱에서 옮긴 카드 자리(pos)는 같은 이름으로 다시 만들어도 유지
  assert.match((await call('create_view', { database: '일기', name: '게시판', type: 'free' })).text, /자유 배치/);
  let fv = (await (await fetch(`${URL_}/api/objects`)).json()).find((o) => o.kind === 'view' && o.name === '게시판');
  await fetch(`${URL_}/api/objects/${fv.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...fv, pos: { x1: [40, 60] } }) });
  await call('create_view', { database: '일기', name: '게시판', type: 'free', visible: ['날짜'] });
  fv = (await (await fetch(`${URL_}/api/objects`)).json()).find((o) => o.kind === 'view' && o.name === '게시판');
  assert.deepEqual([fv.type, fv.pos], ['free', { x1: [40, 60] }]);
  await call('create_view', { database: '일기', name: '게시판', type: 'free', first: true });
  assert.equal(M.buildCtx(await (await fetch(`${URL_}/api/objects`)).json()).viewsOf(fv.parent)[0].name, '게시판', 'first면 맨 앞 탭');
  // 순서 바꾸기 (앱에서 끌어 옮기는 것과 같음): 속성·옵션·보기 탭, 보기마다의 속성 순서
  assert.match((await call('set_order', { database: '일기', what: 'properties', order: ['하이라이트', '날짜'] })).text, /속성 순서: 하이라이트, 날짜, 제목, 기분, 진행, 노트, 노트 수$/);
  assert.match((await call('get_database_schema', { database: '일기' })).text, /## 속성\n- 하이라이트: .*\n- 날짜: .*\n- 제목: /, '스키마도 그 순서');
  assert.match((await call('set_order', { database: '일기', what: 'options', property: '기분', order: ['행복'] })).text, /'기분' 옵션 순서: 행복, 평온$/);
  assert.match((await call('set_order', { database: '일기', what: 'views', order: ['갤러리', '표'] })).text, /^보기 순서: 갤러리, 표, /);
  assert.equal(M.buildCtx(await (await fetch(`${URL_}/api/objects`)).json()).viewsOf(fv.parent)[0].name, '갤러리', '보기 순서도 맨 앞 탭');
  assert.match((await call('set_order', { database: '일기', what: 'properties', view: '표', order: ['기분', '제목'] })).text, /'표' 보기의 속성 순서: 기분, 제목, 하이라이트, 날짜/);
  assert.match((await call('get_database_schema', { database: '일기' })).text, /- 표 \(표\).* · 속성 순서: 기분, 제목, 하이라이트/);
  r = await call('set_order', { database: '일기', what: 'properties', order: ['없는 속성'] });
  assert(r.err && /없는 이름: 없는 속성/.test(r.text), r.text);
  assert(!(await call('create_page', { title: '아침', parent: '일기', template: true })).err);
  assert.match((await call('set_order', { database: '일기', what: 'templates', order: ['아침'] })).text, /^템플릿 순서: 아침, 회고$/);
  assert.match((await call('set_default_template', { database: '일기', template: '회고' })).text, /기본: 회고/);
  assert.match((await call('set_default_template', { database: '일기', template: '없는거' })).text, /템플릿이 없어요/);
  // 오늘의 노트: 일기 DB(날짜 속성)에서 그 날짜 항목 → 없으면 기본 템플릿(회고)으로 새로, 다시 부르면 같은 항목
  assert.match((await call('daily_note', { date: '2026-09-03' })).text, /^있어요: 일기 3/);
  r = await call('daily_note', { date: '2026-10-24' });
  assert.match(r.text, /^만들었어요: 회고 \[항목\(일기\)\][\s\S]*## 잘한 점/, '템플릿 제목·본문 그대로'); // 템플릿 제목이 비었을 때만 날짜가 제목
  const dn = r.text.match(/id=([\w-]+)/)[1];
  assert.equal((await call('daily_note', { date: '2026-10-24' })).text.match(/id=([\w-]+)/)[1], dn, '다시 부르면 같은 항목');
  assert.match((await call('query_database', { database: '일기', filters: [{ property: '날짜', op: 'is', value: '2026-10-24' }] })).text, /항목 1개/);
  console.log('MCP 서버 점검 통과');
} finally {
  await client.close();
  app.kill();
  fs.rmSync(NOTES, { recursive: true, force: true });
}
