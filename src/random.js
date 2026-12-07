// 무작위로 하나 고르기 / 전체 섞기 — 여러 화면에서 재사용하는 순수 유틸리티(화면·데이터 구조와 무관).
// 모든 함수는 마지막 인자로 rand(0~1 난수 함수)를 받음. 안 주면 매번 새로 뽑고(Math.random),
// rng(시드)를 주면 시드가 같은 동안 결과가 고정됨. 시드에 periodKey(간격)를 섞으면 "하루마다" 등이 됨:
//   shuffle(rows, rng(`${view.seed}:${periodKey('day')}`))  → 하루 동안 같은 순서, 다음 날 새로
// "최근에 안 뽑힌 것 우선"은 pickWeighted + recencyWeight. 뽑힌 기록은 이 기기 localStorage에만 남김
// — 서버에 저장하면 '최종 편집 일시'가 랜덤 뽑기 때문에 바뀌어버리기 때문.

// 시드(문자열/숫자) → 결정적 난수 함수. FNV-1a 해시 + mulberry32.
export function rng(seed) {
  let h = 2166136261;
  for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = (h + 0x6D2B79F5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 새로 뽑는 간격. 'manual'은 시드를 직접 바꿀 때("다시 뽑기")만 바뀜.
export const INTERVALS = { load: '새로고침할 때마다', hour: '1시간마다', day: '하루마다', week: '일주일마다', manual: '직접 다시 뽑을 때만' };
const LOAD_KEY = Math.random().toString(36).slice(2); // 앱(페이지)을 열 때마다 새 값
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function periodKey(interval, now = new Date()) {
  switch (interval) {
    case 'load': return LOAD_KEY;
    case 'hour': return `${ymd(now)}T${pad(now.getHours())}`;
    case 'day': return ymd(now);
    case 'week': { const d = new Date(now); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return `w${ymd(d)}`; } // 월요일 기준
    default: return '';
  }
}

export const pick = (items, rand = Math.random) => (items.length ? items[Math.floor(rand() * items.length)] : undefined);

export function shuffle(items, rand = Math.random) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// 가중치 있는 무작위 뽑기. weightOf(item)은 0 이상의 수를 돌려줘야 함.
export function pickWeighted(items, weightOf, rand = Math.random) {
  const weights = items.map((it) => Math.max(0, weightOf(it) || 0));
  const total = weights.reduce((a, b) => a + b, 0);
  if (!total) return pick(items, rand);
  let r = rand() * total;
  for (let i = 0; i < items.length; i++) { r -= weights[i]; if (r <= 0) return items[i]; }
  return items.at(-1);
}

// 마지막으로 뽑힌 지 오래일수록 1에 가까워지는 가중치(막 뽑힌 건 0). 한 번도 안 뽑혔으면 더 우대(2).
export function recencyWeight(lastPickedIso, { halfLifeDays = 7 } = {}) {
  if (!lastPickedIso) return 2;
  const days = (Date.now() - new Date(lastPickedIso).getTime()) / 86400000;
  return 1 - 2 ** (-Math.max(0, days) / halfLifeDays);
}

// ── 이 기기에서 "언제 뽑혔는지" 기록 (기기별, 서버에 저장 안 함) ─────────
const KEY = 'random-picked';
const loadMap = () => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; } };

export const picks = loadMap; // 한 번 읽어서 여러 항목에 씀 (항목마다 읽으면 후보 수만큼 JSON을 다시 풂)
export function markPicked(id) {
  try {
    const m = loadMap();
    m[id] = new Date().toISOString();
    localStorage.setItem(KEY, JSON.stringify(m));
  } catch { /* 무시 */ }
}
