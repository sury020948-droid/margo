// 본문/UI 글꼴: 기본 제공 + 사용자가 올린 커스텀 글꼴. 무엇을 골랐는지·올린 목록은 이 기기에만 저장(localStorage),
// 글꼴 파일 자체는 notes/files에 저장돼 다른 기기와도 같이 씀. 제목(명조)은 디자인상 고정이라 안 건드림.
// '기본'을 고르면 덮어쓰지 않아 styles.css의 노트 디자인별 글꼴(기본 Pretendard, 클래식 고운바탕)이 그대로 보임.
const CUSTOM_KEY = 'custom-fonts';
const PREF_KEY = 'font-pref';

export const BUILT_IN = [
  { id: 'default', label: '기본 (노트 디자인에 맞춤)', family: "'Pretendard Variable', Pretendard, -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', 'Noto Sans KR', 'Malgun Gothic', sans-serif" },
  { id: 'serif', label: '명조 (Noto Serif KR)', family: "'Noto Serif KR Variable', 'Noto Serif KR', 'AppleMyungjo', 'Batang', serif" },
];

export const customFonts = () => { try { return JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? '[]'); } catch { return []; } };
const saveCustom = (list) => { try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(list)); } catch { /* 무시 */ } };
export const fontPref = () => { try { return localStorage.getItem(PREF_KEY) ?? 'default'; } catch { return 'default'; } };

const register = (font) => {
  const face = new FontFace(font.family, `url(${font.url})`);
  document.fonts.add(face);
  face.load().catch(() => { /* 로드 실패해도 시스템 대체 글꼴로 보임 */ });
};

// 앱을 새로 열 때: 전에 올려둔 커스텀 글꼴을 다시 등록하고, 마지막으로 고른 글꼴을 적용
export function bootFonts() {
  customFonts().forEach(register);
  applyFont(fontPref());
}

export function applyFont(id) {
  const custom = customFonts().find((f) => f.id === id);
  const family = custom ? `'${custom.family}', 'Pretendard Variable', sans-serif` : (BUILT_IN.find((f) => f.id === id) ?? BUILT_IN[0]).family;
  if (id === 'default') document.documentElement.style.removeProperty('--font');
  else document.documentElement.style.setProperty('--font', family);
  try { localStorage.setItem(PREF_KEY, id); } catch { /* 무시 */ }
}

// 파일 추가: 서버(notes/files)에 올려서 다른 기기와도 공유하고, 이 기기에는 바로 등록해서 씀
export async function addFont(file, upload) {
  const { url } = await upload(file);
  const stamp = `custom-${Date.now().toString(36)}`;
  const font = { id: stamp, family: stamp, label: file.name.replace(/\.[^.]+$/, ''), url };
  register(font);
  saveCustom([...customFonts(), font]);
  return font;
}

export function removeFont(id) {
  saveCustom(customFonts().filter((f) => f.id !== id));
  if (fontPref() === id) applyFont('default');
}
