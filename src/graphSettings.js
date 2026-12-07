// LLM 위키 그래프 뷰 화면 표시 설정. 이 기기에만 저장(localStorage) — 노트 내용·연결 자체와는 무관.
// spacing: 노드 간격(반발력·연결선 길이·중심으로 모이는 힘을 한 배율로 묶음)
// nodeSize: 노드(점) 크기 배율, linkWidth: 연결선 굵기 배율
// fontSize: 라벨 글자 크기(px), labelZoom: 이 확대 배율 이상일 때부터 라벨이 보이기 시작
const KEY = 'graph-settings';

export const DEFAULTS = { spacing: 1, nodeSize: 1, linkWidth: 1, fontSize: 12, labelZoom: 0.75 };

export const PRESETS = {
  촘촘하게: { spacing: 0.6, nodeSize: 0.85, linkWidth: 0.8, fontSize: 11, labelZoom: 0.9 },
  보통: { ...DEFAULTS },
  넓게: { spacing: 1.6, nodeSize: 1.15, linkWidth: 1.1, fontSize: 13, labelZoom: 0.55 },
};

export function getGraphSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { ...DEFAULTS, ...saved };
  } catch { return { ...DEFAULTS }; }
}

export function setGraphSettings(partial) {
  const next = { ...getGraphSettings(), ...partial };
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* 무시 */ }
  dispatchEvent(new Event('graph-settings-changed'));
  return next;
}

export function resetGraphSettings() {
  try { localStorage.removeItem(KEY); } catch { /* 무시 */ }
  dispatchEvent(new Event('graph-settings-changed'));
  return { ...DEFAULTS };
}
