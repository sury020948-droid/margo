// 마크다운 ↔ BlockNote 블록 (Editor.jsx가 저장·불러오기에 씀)
// editor는 blocksToMarkdownLossy·tryParseMarkdownToBlocks만 씀 → test/blockMd.test.mjs가 가짜 editor로 점검
//
// 커스텀 블록은 마크다운 안에 주석 한 줄로 저장됨 (다른 마크다운 앱에서도 깨지지 않음):
//   <!-- block {"type":"database","dbId":"...","linked":false,"mode":"copy"} -->
// 컬럼(다단)은 주석으로 감싼 구간. 각 컬럼 안은 평범한 마크다운:
//   <!-- columns -->  <!-- column -->  …  <!-- column {"width":1.5} -->  …  <!-- /columns -->
// 들여쓴 자식은 보통 마크다운 들여쓰기. 자식에 특수 블록이 섞였거나 특수 블록 아래 자식이면 부모 다음에:
//   <!-- children -->  …자식들…  <!-- /children -->
// 수식 블록은 다른 마크다운 앱(옵시디언 등)과 같은 `$$` 줄 사이:  $$  …LaTeX…  $$

const CUSTOM = new Set(['database', 'pageLink', 'callout', 'embed', 'button', 'toc', 'randomQuote', 'math']);
// 사진: 마크다운 ![](주소)엔 크기·정렬이 없어서, 크기를 바꾸거나 정렬한 사진만 `<!-- block {"type":"image",…} -->`로 저장
const sizedImage = (b) => b.type === 'image' && (b.props.previewWidth || b.props.textAlignment !== 'left');
const MARKED = new Set([...CUSTOM, 'image']);

// ── 마크다운 ↔ 블록 ─────────────────────────────────────
const MARK = /^<!-- block (\{.*\}) -->$/;
const enc = (o) => JSON.stringify(o).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');

const COLS_OPEN = '<!-- columns -->', COLS_CLOSE = '<!-- /columns -->';
const COL_RE = /^<!-- column( \{.*\})? -->$/;
// 안에 블록이 드는 상자: 여는 줄에 속성·첫 줄(md), 닫는 줄까지가 안쪽 블록
//  - 콜아웃(노션처럼 여러 줄·목록·콜아웃 안 콜아웃). 안쪽이 없으면 예전처럼 `<!-- block … -->` 한 줄
//  - 토글 목록·접을 수 있는 제목: 마크다운엔 토글이 없어서 그냥 두면 글머리 목록·보통 제목으로 바뀜 → 항상 이 표기
const MATH_FENCE = '$$', MATH_LINE = /^\$\$(.+)\$\$$/;
// 본문 속 인라인 수식 $…$ (옵시디언 규칙: 여는 $ 뒤·닫는 $ 앞은 공백이 아니고, 닫는 $ 뒤는 숫자가 아님 → 「$5와 $10」은 수식 아님)
export const MATH_RE = /(?<![\\$])\$(?=[^\s$])([^$\n]*?[^\s\\$])\$(?![\d$])/g;
// 마크다운으로 읽기 전에 수식 안 문장부호를 \로 감쌈 → `*`·`_`·`\{` 등이 기울임·이스케이프로 사라지지 않고 글자 그대로 남음.
// 감싸는 건 편집기(BlockNote) 해석기가 \를 걷어내는 글자만 (^ = , 등은 \가 그대로 남아서 안 감쌈).
// 저장할 땐 편집기가 이스케이프 없이 내보내서 파일엔 원래 LaTeX 그대로. 코드(``` 블록·`인라인`) 안은 건드리지 않음
// ponytail: $x<b>y$처럼 <글자…>는 해석기가 HTML 태그로 먹음 — 수식에선 a < b(띄어쓰기)나 \lt로
export function protectMath(md) {
  let fence = false;
  return md.split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return line; }
    if (fence || !line.includes('$')) return line;
    return line.split(/(`[^`]*`)/).map((part, i) => (i % 2 ? part
      : part.replace(MATH_RE, (_, x) => `$${x.replace(/[!#()*+\-.>[\\\]_`{|}~]/g, '\\$&')}$`))).join('');
  }).join('\n');
}
const BOX_RE = /^<!-- (callout|toggle) (\{.*\}) -->$/, BOX_CLOSE_RE = /^<!-- \/(callout|toggle|children) -->$/;
const CHILD_OPEN = '<!-- children -->', CHILD_CLOSE = '<!-- /children -->';
const isToggle = (b) => b.type === 'toggleListItem' || (b.type === 'heading' && b.props?.isToggleable);
// BlockNote 마크다운 변환에 맡기면 글자로 뭉개지는 블록 (뒤 항목과 한 줄로 합쳐짐)
const special = (b) => b.type === 'columnList' || CUSTOM.has(b.type) || isToggle(b) || sizedImage(b);
const hasSpecial = (bs) => bs.some((c) => special(c) || hasSpecial(c.children ?? []));
const inlineMd = (editor, b) => editor.blocksToMarkdownLossy([{ type: 'paragraph', content: b.content }]).trim();
// 빈 문단(엔터만 친 줄): 마크다운은 빈 줄을 문단 구분으로만 써서 그냥 두면 사라짐 → `&nbsp;` 한 줄로 남김(다른 마크다운 앱에서도 빈 줄로 보임)
const EMPTY = '&nbsp;';
export const isEmptyPara = (b) => b.type === 'paragraph' && !b.content?.length && !b.children?.length;

function blocksToMd(editor, blocks) {
  const out = [];
  blocks = blocks.slice(0, blocks.findLastIndex((b) => !isEmptyPara(b)) + 1); // 끝의 빈 줄은 에디터가 늘 붙이는 자리라 저장 안 함
  let run = [];
  const flush = () => { if (run.length) { out.push(editor.blocksToMarkdownLossy(run).trim()); run = []; } };
  for (const b of blocks) {
    if (b.type === 'columnList') {
      flush();
      out.push(COLS_OPEN);
      for (const c of b.children) {
        const w = Number(c.props?.width ?? 1);
        out.push(w === 1 ? '<!-- column -->' : `<!-- column ${enc({ width: Math.round(w * 100) / 100 })} -->`);
        out.push(blocksToMd(editor, c.children).trim());
      }
      out.push(COLS_CLOSE);
      continue;
    }
    if (isEmptyPara(b)) { flush(); out.push(EMPTY); continue; }
    if (isToggle(b)) {
      flush();
      const props = Object.fromEntries(Object.entries(b.props).filter(([, v]) => v !== 'default' && v !== 'left')); // 기본값은 생략
      out.push(`<!-- toggle ${enc({ type: b.type, ...props, md: inlineMd(editor, b) })} -->`);
      if (b.children?.length) out.push(blocksToMd(editor, b.children).trim());
      out.push('<!-- /toggle -->');
      continue;
    }
    const kids = b.children?.length ? b.children : null;
    if (sizedImage(b)) {
      flush();
      const props = Object.fromEntries(Object.entries(b.props).filter(([, v]) => v !== 'default' && v !== 'left' && v !== '' && v !== true && v != null)); // 기본값은 생략
      out.push(`<!-- block ${enc({ type: 'image', ...props })} -->`);
    } else if (!CUSTOM.has(b.type)) {
      if (!kids || !hasSpecial(kids)) { run.push(b); continue; }
      flush();
      // 글이 빈 부모는 빈 줄로 (빈 글머리 `*`는 다시 읽으면 글자 `*`가 됨)
      out.push(b.content?.length ? editor.blocksToMarkdownLossy([{ ...b, children: [] }]).trim() : EMPTY);
    } else {
      flush();
      const extra = b.type === 'callout' ? { md: inlineMd(editor, b) } : {};
      if (b.type === 'callout' && kids) {
        out.push(`<!-- callout ${enc({ ...b.props, ...extra })} -->`, blocksToMd(editor, kids).trim(), '<!-- /callout -->');
        continue;
      }
      out.push(b.type === 'math' ? `${MATH_FENCE}\n${b.props.expr ?? ''}\n${MATH_FENCE}` : `<!-- block ${enc({ type: b.type, ...b.props, ...extra })} -->`);
    }
    if (kids) out.push(CHILD_OPEN, blocksToMd(editor, kids).trim(), CHILD_CLOSE);
  }
  flush();
  return out.filter(Boolean).join('\n\n');
}
export const toMarkdown = (editor) => `${blocksToMd(editor, editor.document)}\n`;

// 블록 글자만 (링크 안 글자 포함)
export const plainOf = (content) => (Array.isArray(content) ? content.map((c) => c.text ?? plainOf(c.content)).join('') : '');
// 블록들(하위 포함)이 품은 하위 페이지·인라인 DB id (페이지 블록, 링크 아닌 데이터베이스 블록)
export const ownedIds = (blocks, out = []) => {
  for (const b of blocks) {
    const id = b.type === 'pageLink' ? b.props.pageId : b.type === 'database' && !b.props.linked ? b.props.dbId : null;
    if (id) out.push(id);
    ownedIds(b.children ?? [], out);
  }
  return out;
};
// 블록 → 새 노트로 추출: 첫 블록 글(max자까지, 넘으면 …)이 제목, 본문 = 첫 블록의 하위 블록 + 나머지 블록.
// 블록 하나뿐이고 하위가 없으면 제목이 잘렸을 때만 그 블록을 본문으로(안 잘렸으면 제목과 같은 글이라 본문은 빈칸).
// 첫 블록에 글이 없으면(그림·표·DB 등) 제목 없이 전부 본문으로
export function extractPlan(blocks, max = 60) {
  const [first, ...rest] = blocks;
  const text = plainOf(first.content).replace(/\s+/g, ' ').trim();
  if (!text) return { title: '', body: blocks };
  const cut = text.length > max;
  const body = [...(first.children ?? []), ...rest];
  return { title: cut ? `${text.slice(0, max).trim()}…` : text, body: body.length || !cut ? body : [{ ...first, children: [] }] };
}

export function fromMarkdown(editor, md) {
  const root = { blocks: [], buf: [] };
  const stack = [root];   // 지금 블록을 넣는 곳 (페이지 또는 컬럼)
  const lists = [];       // 열려 있는 컬럼 묶음
  const cur = () => stack.at(-1);
  const parse = (s) => editor.tryParseMarkdownToBlocks(protectMath(s));
  const flush = () => { const c = cur(); if (c.buf.join('').trim()) c.blocks.push(...parse(c.buf.join('\n'))); c.buf = []; };
  let math = null, code = false; // math: `$$` 안의 줄들, code: ``` 코드 블록 안 (그 안의 $$는 글자)
  for (const line of (md ?? '').split('\n')) {
    const t = line.trim();
    if (math) {
      if (t === MATH_FENCE) { cur().blocks.push({ type: 'math', props: { expr: math.join('\n') } }); math = null; } else math.push(line);
      continue;
    }
    if (/^(```|~~~)/.test(t)) code = !code;
    else if (!code && t === MATH_FENCE) { flush(); math = []; continue; }
    const ml = !code && t.match(MATH_LINE);
    if (ml) { flush(); cur().blocks.push({ type: 'math', props: { expr: ml[1].trim() } }); continue; }
    if (t === COLS_OPEN) {
      flush();
      const list = { type: 'columnList', cols: [] };
      cur().blocks.push(list);
      lists.push({ list, depth: stack.length });
      continue;
    }
    const cm = lists.length && t.match(COL_RE);
    if (cm) {
      flush();
      const L = lists.at(-1);
      stack.length = L.depth;
      let props = {};
      try { props = cm[1] ? JSON.parse(cm[1]) : {}; } catch { /* 무시 */ }
      const col = { props, blocks: [], buf: [] };
      L.list.cols.push(col);
      stack.push(col);
      continue;
    }
    if (t === COLS_CLOSE && lists.length) { flush(); stack.length = lists.pop().depth; continue; }
    const bo = t.match(BOX_RE);
    if (bo) {
      try {
        const { md: inner = '', type = bo[1] === 'toggle' ? 'toggleListItem' : 'callout', ...props } = JSON.parse(bo[2]);
        flush();
        const box = { blocks: [], buf: [], box: true };
        cur().blocks.push({ type, props, content: parse(inner)[0]?.content ?? [], box });
        stack.push(box);
        continue;
      } catch { /* 모르는 주석은 글자 그대로 둠 */ }
    }
    if (t === CHILD_OPEN) {
      flush();
      const parent = cur().blocks.at(-1); // 바로 앞 블록이 부모
      if (parent && !parent.box && parent.type !== 'columnList') { parent.box = { blocks: [], buf: [], box: true }; stack.push(parent.box); continue; }
    }
    if (BOX_CLOSE_RE.test(t)) {
      const i = stack.findLastIndex((x) => x.box);
      if (i > 0) { flush(); while (stack.length > i) { flush(); stack.pop(); } continue; }
    }
    if (t === EMPTY) { flush(); cur().blocks.push({ type: 'paragraph' }); continue; }
    const m = t.match(MARK);
    if (m) {
      try {
        const { type, md: inner, ...props } = JSON.parse(m[1]);
        if (!MARKED.has(type)) throw new Error(type);
        flush();
        const b = { type, props };
        if (inner !== undefined) b.content = parse(inner)[0]?.content ?? [];
        cur().blocks.push(b);
        continue;
      } catch { /* 모르는 주석은 글자 그대로 둠 */ }
    }
    cur().buf.push(line);
  }
  if (math) cur().buf.push(MATH_FENCE, ...math); // 닫는 $$가 없으면 글자 그대로
  while (stack.length > 1) { flush(); stack.pop(); }
  flush();
  // 컬럼 묶음 → BlockNote 블록 (빈 컬럼엔 빈 문단 하나, 컬럼이 1개뿐이면 그냥 풀어 놓음)
  const build = (blocks) => blocks.flatMap((b) => {
    if (b.box) { const { box, ...rest } = b; return [{ ...rest, children: build(box.blocks) }]; }
    if (b.type !== 'columnList') return [b];
    const cols = b.cols.map((c) => ({ type: 'column', props: c.props, children: build(c.blocks).length ? build(c.blocks) : [{ type: 'paragraph' }] }));
    return cols.length > 1 ? [{ type: 'columnList', children: cols }] : cols.flatMap((c) => c.children);
  });
  return build(root.blocks);
}
