// 클래식(줄노트) 전용: 본문의 모든 블록과 페이지 머리·속성의 높이를 괘선 간격(32px)의 배수로 올림.
// 그림·표·코드·데이터베이스처럼 높이가 제각각인 블록 뒤에도 다음 블록이 항상 괘선에서 시작하게.
// 에디터(ProseMirror)가 그린 요소는 직접 건드리지 않고(되돌리거나 꼬일 수 있음) 블록 id로 만든 스타일 규칙으로 아래 여백만 줌.
// 여백(margin)은 요소 자체 높이에 안 들어가서 다시 재도 값이 그대로 → 무한 반복 없음.
const LINE = 32;
const PLAIN = '.page-head, .props, .tpl-bar, .editor'; // 앱이 그린 요소: style을 직접 줘도 됨
const SEL = `${PLAIN}, .editor .bn-block-content`;

export const extraFor = (h) => {
  const r = h % LINE;
  return r < 0.05 || r > LINE - 0.05 ? 0 : Math.round((LINE - r) * 100) / 100;
};

export function startLineSnap(root = document.body) {
  const style = document.createElement('style');
  document.head.append(style);
  const blocks = new Map(); // 블록 id → 채울 px
  const seen = new WeakSet();
  const write = () => {
    style.textContent = [...blocks]
      .filter(([, px]) => px)
      .map(([id, px]) => {
        const b = `[data-note='classic'] .bn-block-outer[data-id="${CSS.escape(id)}"] > .bn-block >`;
        return `${b} .bn-block-content, ${b} .react-renderer > .bn-block-content { margin-bottom: ${px}px; }`;
      })
      .join('\n');
  };
  const ro = new ResizeObserver((entries) => {
    let dirty = false;
    for (const e of entries) {
      const el = e.target;
      if (!el.isConnected) { ro.unobserve(el); continue; }
      const px = extraFor(e.borderBoxSize?.[0]?.blockSize ?? el.getBoundingClientRect().height);
      const id = el.classList.contains('bn-block-content') && el.closest('.bn-block-outer')?.dataset.id;
      if (id) { if (blocks.get(id) !== px) { blocks.set(id, px); dirty = true; } } else el.style.marginBottom = px ? `${px}px` : '';
    }
    if (dirty) write();
  });
  const watch = (el) => { if (!seen.has(el)) { seen.add(el); ro.observe(el); } };
  const scan = (el) => { if (el.matches(SEL)) watch(el); el.querySelectorAll(SEL).forEach(watch); };
  // 변경 기록에 들어온 요소(와 그 안)만 봄. 사라진 블록은 같은 id가 화면에 더 없으면 규칙에서 뺌
  // (빠진 규칙은 맞는 요소가 없어 화면엔 영향 없음 → 다음 write 때 같이 정리, 따로 다시 쓰지 않음)
  const OUTER = '.bn-block-outer[data-id]';
  const mo = new MutationObserver((recs) => {
    const gone = new Set();
    for (const r of recs) {
      for (const n of r.addedNodes) if (n.nodeType === 1) scan(n);
      for (const n of r.removedNodes) {
        if (n.nodeType !== 1 || !blocks.size) continue;
        if (n.matches(OUTER)) gone.add(n.dataset.id);
        n.querySelectorAll(OUTER).forEach((el) => gone.add(el.dataset.id));
      }
    }
    for (const id of gone) if (blocks.has(id) && !root.querySelector(`.bn-block-outer[data-id="${CSS.escape(id)}"]`)) blocks.delete(id);
  });
  mo.observe(root, { childList: true, subtree: true });
  scan(root);
  return () => {
    mo.disconnect(); ro.disconnect(); style.remove();
    root.querySelectorAll(PLAIN).forEach((el) => { el.style.marginBottom = ''; });
  };
}
