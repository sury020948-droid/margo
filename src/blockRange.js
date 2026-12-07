// 블록 단위 선택 (노션처럼 블록 전체가 파랗게): 선택의 시작·끝이 블록과 블록 사이 경계.
// BlockNote 내부의 MultipleNodeSelection(공개 안 됨)과 같은 구조라 ⠿ 끌기는 선택된 블록을 한꺼번에 옮기고,
// Delete·Backspace·복사도 블록 통째로(페이지 링크·DB·그림 블록 포함) 적용됨. 화면과 무관한 순수 로직(테스트 가능).
import { Selection } from 'prosemirror-state';
import { Fragment, Slice } from 'prosemirror-model';

export class BlockRange extends Selection {
  constructor($anchor, $head) {
    super($anchor, $head);
    const parent = $anchor.node();
    this.nodes = [];
    $anchor.doc.nodesBetween($anchor.pos, $head.pos, (node, _pos, par) => (par === parent ? (this.nodes.push(node), false) : undefined));
  }
  content() { return new Slice(Fragment.from(this.nodes), 0, 0); }
  eq(o) { return o instanceof BlockRange && o.from === this.from && o.to === this.to; }
  map(doc, mapping) {
    const a = mapping.mapResult(this.from), b = mapping.mapResult(this.to);
    if (a.deleted || b.deleted) return Selection.near(doc.resolve(a.deleted ? b.pos : a.pos));
    return new BlockRange(doc.resolve(a.pos), doc.resolve(b.pos));
  }
  toJSON() { return { type: 'notes-block-range', anchor: this.anchor, head: this.head }; }
}
BlockRange.prototype.visible = false; // 브라우저 글자 선택 대신 장식(파란 배경)으로 보여줌
try { Selection.jsonID('notes-block-range', BlockRange); } catch { /* 개발 중 다시 불러올 때 */ }

export const containerDepth = ($p) => { for (let d = $p.depth; d > 0; d--) if ($p.node(d).type.name === 'blockContainer') return d; return 0; };

// a가 들어 있는 블록 ~ b가 들어 있는 블록을 통째로. 깊이가 다르면(하위 블록 등) 같은 층이 될 때까지 바깥 블록으로 넓힘.
export function blockRange(doc, a, b) {
  const $a = doc.resolve(Math.min(a, b)), $b = doc.resolve(Math.max(a, b));
  const da = containerDepth($a), db = containerDepth($b);
  if (!da || !db) return null;
  let from = $a.before(da), to = $b.after(db);
  for (let i = 0; i < 60; i++) {
    const $f = doc.resolve(from), $t = doc.resolve(to);
    if ($f.depth === $t.depth && $f.sameParent($t)) return new BlockRange($f, $t);
    if ($f.depth >= $t.depth && $f.depth > 1) from = $f.before($f.depth - 1);
    if ($t.depth >= $f.depth && $t.depth > 1) to = $t.after($t.depth - 1);
  }
  return null;
}
