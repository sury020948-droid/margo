import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'Margo',
        short_name: 'Margo',
        description: '로컬 우선 개인 노트',
        lang: 'ko',
        start_url: '/',
        display: 'standalone',
        // 설치한 앱의 바깥 색(갤럭시 태스크바·켤 때 첫 화면). 안드로이드 크롬은 다크 모드용 색을 따로 받지 않아서
        // 다크 배경색 하나로 고정 → 라이트 모드에서도 태스크바는 어두움. 위쪽 상태 표시줄은 화면 안 meta theme-color가 따로 맞춤
        background_color: '#1c1b1a',
        theme_color: '#1c1b1a',
        // 설치한 앱 아이콘을 길게 누르면 나오는 바로가기 (App.jsx launch)
        shortcuts: [
          { name: '새 페이지', url: '/#/new' },
          { name: '빠른 캡처 (인박스)', short_name: '빠른 캡처', url: '/#/w/inbox' },
          { name: '검색', url: '/#/search' },
        ],
        // 다른 앱의 「공유」 목록에 Margo가 나옴 → 받은 글·링크를 LLM 위키 인박스에 넣음
        share_target: { action: '/', method: 'GET', params: { title: 'title', text: 'text', url: 'url' } },
        // 바로가기·공유로 열 때 새 창 대신 이미 열린 앱 창을 씀
        launch_handler: { client_mode: 'navigate-existing' },
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png}'],
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api/, /^\/files/],
        // 첨부 이미지는 한 번 본 뒤엔 오프라인에서도 보이게
        // 한글 글꼴은 조각이 수백 개라 미리 받지 않고, 화면에 쓰인 조각만 한 번 받아 보관
        runtimeCaching: [
          // 둘 다 개수·기간 상한(안 그러면 끝없이 쌓임), 기기 저장 공간이 모자라면 이 보관분부터 비움.
          // 글꼴은 한 벌이 조각 100개 안팎이라 넉넉히. 오래 안 본 첨부는 다시 받아 옴
          { urlPattern: ({ url }) => url.pathname.startsWith('/files/'), handler: 'CacheFirst',
            options: { cacheName: 'files', expiration: { maxEntries: 200, maxAgeSeconds: 60 * 60 * 24 * 90, purgeOnQuotaError: true } } },
          { urlPattern: ({ url }) => url.pathname.endsWith('.woff2'), handler: 'CacheFirst',
            options: { cacheName: 'fonts', expiration: { maxEntries: 400, maxAgeSeconds: 60 * 60 * 24 * 365, purgeOnQuotaError: true } } },
        ],
      },
    }),
  ],
  // 잘 안 바뀌는 라이브러리(React·BlockNote·Mantine 등)는 따로 한 덩어리로 → 앱 코드만 바뀐 업데이트 땐 그 덩어리를 다시 안 받음.
  // 이모지 고르기(emoji-mart)는 BlockNote가 필요할 때만 불러오는 조각, 수식(KaTeX)은 수식이 처음 보일 때 불러오는 조각이라 그대로 둠.
  // vendor는 일부러 한 덩어리(약 1.2MB)라 크기 경고 기준을 그보다 위로
  build: {
    chunkSizeWarningLimit: 1600,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: 'vendor', test: (id) => /[\\/]node_modules[\\/]/.test(id) && !/emoji-mart|katex/.test(id) }],
        },
      },
    },
  },
  server: { proxy: { '/api': 'http://localhost:3456' } },
});
