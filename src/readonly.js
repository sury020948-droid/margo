// 읽기 전용 모드: 켜면 글·칸을 눌러도 태블릿 화면 키보드가 안 올라옴. 블루투스 키보드로 키를 치면 그 기기에서 자동으로 편집 모드가 됨.
// 본문 편집기의 editable은 일부러 안 바꿈 — 바꾸면 tiptap이 문서 전체를 다시 그려서 긴 문서에선 태블릿이 수십 초 멈추고 화면이 까매졌음(1.43.0).
// 대신 포커스가 가는 순간 풀고(키보드 안 뜸), 체크박스·블록 손잡이·서식 막대는 html.ro CSS로 막음.
import { useSyncExternalStore } from 'react';

const load = () => { try { return localStorage.getItem('readonly') === '1'; } catch { return false; } };
let manual = load(); // 버튼으로 켜 둔 값(이 기기에 저장)
let kb = false; // 이번에 앱을 연 뒤 실제 키보드 키가 눌렸는지 (저장 안 함)
const subs = new Set();

export const isReadOnly = () => manual && !kb;
const blocked = (t) => (t?.isContentEditable || t?.matches?.(TEXT)) && !t.closest(EXEMPT);
const emit = () => {
  const ro = isReadOnly();
  document.documentElement.classList.toggle('ro', ro);
  document.documentElement.classList.toggle('kb', kb); // 터치 기기에서 단축키 안내를 보일지 (styles.css)
  if (ro && blocked(document.activeElement)) document.activeElement.blur(); // 쓰던 중에 켜면 키보드도 바로 내림
  subs.forEach((f) => f());
};

export function toggleReadOnly() {
  manual = !isReadOnly();
  kb = false;
  try { localStorage.setItem('readonly', manual ? '1' : '0'); } catch { /* 저장 못 해도 동작엔 지장 없음 */ }
  emit();
}
export const useReadOnly = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, isReadOnly);

// 터치가 주된 입력인 기기에선 새 페이지를 열 때 제목 칸에 자동으로 커서를 주지 않음(키보드가 가림). 실제 키보드를 쓴 뒤엔 다시 줌.
export const autoKeyboardOk = () => kb || !matchMedia('(pointer: coarse)').matches;

// 글자를 쓰는 칸이 아니거나, 검색·비밀번호처럼 읽기 전용에서도 쳐야 하는 칸은 그대로 둠
const TEXT = 'textarea, input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=color]):not([type=button]):not([type=submit])';
const EXEMPT = '.db-search, .pal-input input, .find-bar input, input[type=password]';

if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (e) => {
    if (isReadOnly() && blocked(e.target)) e.target.blur(); // 본문을 눌렀을 때, autoFocus로 열린 입력칸도 여기서 바로 풀림
  }, true);
  // 화면 키보드는 keyCode 229/"Unidentified"를 보내고 Backspace·Enter만 진짜 값을 보내므로 그 둘은 제외
  document.addEventListener('keydown', (e) => {
    const k = e.key;
    if (kb || !e.isTrusted || e.isComposing || e.keyCode === 229) return;
    if (k.length === 1 || /^(Arrow|Tab$|Escape$|Control$|Alt$|Meta$|F\d)/.test(k)) { kb = true; emit(); } // ponytail: 연결을 끊어도 앱을 다시 열 때까지 편집 모드 유지
  }, true);
  emit();
}
