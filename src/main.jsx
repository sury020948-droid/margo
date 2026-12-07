import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import * as S from './store.js';
import './styles.css';

// 크롬이 "설치 가능"하다고 판단하면 보내는 신호. 화면이 뜨기 전에 올 수 있어 여기서 붙잡아 둠.
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); // 크롬 기본 배너 대신 앱 안의 설치 버튼으로 띄움
  window.installPrompt = e;
  dispatchEvent(new Event('notes:installable'));
});
addEventListener('appinstalled', () => { window.installPrompt = null; dispatchEvent(new Event('notes:installable')); });

// 새 버전 자동 적용: 탭을 다시 열어도 예전 화면이 남지 않게
if ('serviceWorker' in navigator) {
  const hadOld = !!navigator.serviceWorker.controller; // 처음 설치 땐 새로고침하지 않음
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadOld) return;
    dispatchEvent(new Event('notes:save-now')); // 쓰던 내용 먼저 저장
    setTimeout(() => location.reload(), 300);
  });
  // 앱으로 돌아올 때마다 새 버전 확인 (안드로이드는 탭을 이어서 보여줘 새로 불러오지 않음)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => {});
  });
}

// 기기 사본(IndexedDB)을 먼저 메모리로 올려야 첫 화면에 노트가 보임
S.init().finally(() => createRoot(document.getElementById('root')).render(<App />));
