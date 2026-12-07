// 본문 저장(블록 ↔ 마크다운) 자체 점검: node test/blockMd.test.mjs
// 진짜 BlockNote 변환은 브라우저가 있어야 해서, 같은 일을 하는 가짜 editor로 확인.
// 가짜 변환은 특수 블록(콜아웃·토글·임베드…)을 받으면 멈춤 → 진짜 변환은 이걸 글자로 뭉개서 뒤 항목과 합쳐 버림
import assert from 'node:assert/strict';
import { toMarkdown, fromMarkdown, protectMath, extractPlan, ownedIds } from '../src/blockMd.js';

const SPECIAL = new Set(['database', 'pageLink', 'callout', 'embed', 'button', 'toc', 'randomQuote', 'math', 'toggleListItem', 'columnList']);
const text = (b) => (b.content ?? []).map((c) => c.text).join('');
const editor = {
  blocksToMarkdownLossy(bs, d = 0) {
    return bs.map((b) => {
      assert.ok(!SPECIAL.has(b.type), `특수 블록 ${b.type}이 마크다운 변환으로 넘어감`);
      return [`${'  '.repeat(d)}${b.type}: ${text(b)}`, ...(b.children?.length ? [this.blocksToMarkdownLossy(b.children, d + 1)] : [])].join('\n');
    }).join('\n');
  },
  tryParseMarkdownToBlocks(md) {
    const root = { children: [] }, stack = [{ d: -1, b: root }];
    for (const line of md.split('\n').filter((l) => l.trim())) {
      const d = line.match(/^ */)[0].length / 2, [type, t] = line.trim().split(/: ?(.*)/);
      const b = { type, props: {}, content: t ? [{ type: 'text', text: t, styles: {} }] : [], children: [] };
      while (stack.at(-1).d >= d) stack.pop();
      stack.at(-1).b.children.push(b);
      stack.push({ d, b });
    }
    return root.children;
  },
};
const B = (type, t, children = [], props = {}) => ({ type, props, content: t ? [{ type: 'text', text: t, styles: {} }] : [], children });
const show = (bs, d = 0) => bs.flatMap((b) => [`${'  '.repeat(d)}${b.type}: ${text(b)}${b.props?.url ? ` (${b.props.url})` : ''}`, ...show(b.children ?? [], d + 1)]);
const roundTrip = (doc) => { const md = toMarkdown({ ...editor, document: doc }); return { md, back: fromMarkdown(editor, md) }; };
const url = 'https://youtu.be/dQw4w9WgXcQ';

// 목록 아래 들여쓴 콜아웃·토글·임베드, 번호 목록 중간, 손자까지, 특수 블록 아래 자식
const doc = [
  B('bulletListItem', '부모', [B('callout', '콜아웃 글'), B('toggleListItem', '토글', [B('paragraph', '토글 속')]), B('embed', '', [], { url }), B('bulletListItem', '평범한 자식')]),
  B('numberedListItem', '하나'),
  B('numberedListItem', '둘', [B('callout', '번호 아래 콜아웃')]),
  B('numberedListItem', '셋'),
  B('bulletListItem', '할머니', [B('bulletListItem', '엄마', [B('callout', '손자 콜아웃', [B('toggleListItem', '콜아웃 속 토글')])])]),
  B('embed', '', [B('paragraph', '임베드 아래 글')], { url }),
  B('paragraph', '끝'),
];
let { md, back } = roundTrip(doc);
assert.deepEqual(show(back), show(doc), `다시 읽으면 그대로여야 함\n${md}`);

// 더 깊게·섞어서: 목록 → 하위 목록 → 토글 → 콜아웃 → 목록 → 콜아웃(특수 안 평범 안 특수), 같은 깊이 형제 순서, 상자 뒤 바깥 형제
const deep = [
  B('numberedListItem', '1단', [
    B('bulletListItem', '2단', [
      B('toggleListItem', '3단 토글', [
        B('callout', '4단 콜아웃', [B('bulletListItem', '5단 목록', [B('callout', '6단 콜아웃')]), B('paragraph', '5단 글')]),
        B('paragraph', '4단 글'),
      ]),
      B('callout', '3단 콜아웃'),
      B('bulletListItem', '3단 평범', [B('bulletListItem', '4단 평범')]),
      B('embed', '', [B('toggleListItem', '임베드 아래 토글')], { url }),
      B('paragraph', '3단 끝'),
    ]),
    B('bulletListItem', '2단 다음'),
  ]),
  B('numberedListItem', '1단 둘'),
  B('paragraph', '맨 끝'),
];
({ md, back } = roundTrip(deep));
assert.deepEqual(show(back), show(deep), `깊게 들여도 순서·계층 그대로\n${md}`);
assert.deepEqual(show(fromMarkdown(editor, toMarkdown({ ...editor, document: back }))), show(deep), '두 번 왕복해도 같음');

// 글이 빈 부모는 빈 문단이 되지만 자식은 남음
({ back } = roundTrip([B('bulletListItem', '', [B('callout', '빈 부모 아래')])]));
assert.deepEqual(show(back), ['paragraph: ', '  callout: 빈 부모 아래']);

// 평범한 목록 들여쓰기는 예전 저장 형식 그대로 (상자 없음)
({ md, back } = roundTrip([B('bulletListItem', '위', [B('bulletListItem', '아래')])]));
assert.ok(!md.includes('<!-- children -->'), md);
assert.deepEqual(show(back), ['bulletListItem: 위', '  bulletListItem: 아래']);

// 수식 블록: $$ 줄 사이에 LaTeX 그대로 (여러 줄·목록 아래·한 줄 $$x$$·닫는 줄 없음·코드 안 $$)
const M2 = (expr) => B('math', '', [], { expr });
({ md, back } = roundTrip([B('paragraph', '앞'), M2('\\frac{a}{b} = c_1\n\\int_0^1 x^2\\,dx'), B('bulletListItem', '목록', [M2('e^{i\\pi}+1=0')]), B('paragraph', '뒤')]));
assert.ok(md.includes('$$\n\\frac{a}{b} = c_1\n\\int_0^1 x^2\\,dx\n$$'), md);
assert.deepEqual(back.map((b) => [b.type, b.props?.expr]), [['paragraph', undefined], ['math', '\\frac{a}{b} = c_1\n\\int_0^1 x^2\\,dx'], ['bulletListItem', undefined], ['paragraph', undefined]]);
assert.equal(back[2].children[0].props.expr, 'e^{i\\pi}+1=0');
assert.deepEqual(fromMarkdown(editor, '$$ x^2 $$').map((b) => b.props.expr), ['x^2']);
assert.deepEqual(show(fromMarkdown(editor, 'paragraph: 위\n$$\nx')), ['paragraph: 위', '$$: ', 'x: '], '닫는 $$가 없으면 글자로');
assert.ok(!fromMarkdown(editor, '```\n$$\n```').some((b) => b.type === 'math'), '코드 안 $$는 수식 아님');

// 인라인 수식: 마크다운으로 읽기 전에 안쪽 문장부호를 \로 감쌈(기울임·이스케이프로 사라지지 않게). 코드·돈 표기는 그대로
assert.equal(protectMath('a $x*y_z$ b'), 'a $x\\*y\\_z$ b');
assert.equal(protectMath('$\\{a\\}$'), '$\\\\\\{a\\\\\\}$');
assert.equal(protectMath('$e^{i}=0, a/b$'), '$e^\\{i\\}=0, a/b$', '해석기가 \\를 안 걷어내는 ^ = , /는 그대로');
assert.equal(protectMath('가격 $5 그리고 $10'), '가격 $5 그리고 $10');
assert.equal(protectMath('`$x*y$` 와 $a*b$'), '`$x*y$` 와 $a\\*b$');
assert.equal(protectMath('```\n$x*y$\n```'), '```\n$x*y$\n```');
assert.equal(protectMath('$ x $ 와 $$y$$'), '$ x $ 와 $$y$$', '공백으로 시작·끝나거나 $$는 인라인 수식 아님');

// 새 노트로 추출: 제목·본문 나누기
const P = (t, children = []) => B('paragraph', t, children);
let plan = extractPlan([B('heading', '  첫 제목  ', [P('하위 1')]), P('둘째'), P('셋째')]);
assert.equal(plan.title, '첫 제목');
assert.deepEqual(plan.body.map(text), ['하위 1', '둘째', '셋째'], '여러 블록: 첫 블록의 하위 + 나머지');
plan = extractPlan([P('부모', [P('자식 1'), P('자식 2')])]);
assert.deepEqual([plan.title, plan.body.map(text)], ['부모', ['자식 1', '자식 2']], '하나 + 하위: 하위가 본문');
plan = extractPlan([P('짧은 글')]);
assert.deepEqual([plan.title, plan.body], ['짧은 글', []], '하나뿐, 안 잘림: 본문 빈칸');
const long = '가'.repeat(70);
plan = extractPlan([P(long)]);
assert.deepEqual([plan.title, plan.body.map(text)], [`${'가'.repeat(60)}…`, [long]], '60자 넘으면 제목은 잘리고 본문에 전체');
plan = extractPlan([B('embed', '', [], { url }), P('아래')]);
assert.deepEqual([plan.title, plan.body.length], ['', 2], '첫 블록에 글이 없으면 전부 본문');
assert.equal(extractPlan([{ type: 'paragraph', props: {}, content: [{ type: 'link', href: '#', content: [{ type: 'text', text: '링크 글' }] }], children: [] }]).title, '링크 글');
// 옮기는 블록이 품은 하위 페이지·인라인 DB (링크된 DB 보기는 아님)
assert.deepEqual(ownedIds([B('pageLink', '', [], { pageId: 'a' }), P('x', [B('database', '', [], { dbId: 'b' }), B('database', '', [], { dbId: 'c', linked: true })])]), ['a', 'b']);

console.log('blockMd OK');
