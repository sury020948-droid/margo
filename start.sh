#!/bin/sh
# 노트 앱 실행: 처음이면 설치·빌드까지 하고 서버를 켭니다.
cd "$(dirname "$0")" || exit 1
[ -d node_modules ] || npm install
[ -f dist/index.html ] || npm run build
exec node server.js
