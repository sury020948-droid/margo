# Margo

## 켜기
    sh start.sh        # 또는 npm start
브라우저에서 http://localhost:3456 열기.

## 저장 폴더 바꾸기
`config.json`의 `notesDir`를 원하는 경로로 바꾸고 다시 켜기. (예: Syncthing 폴더)

## 태블릿 켤 때 자동 실행 (Termux:Boot)
Termux(데비안 말고 바깥)에서:
    mkdir -p ~/.termux/boot
    cp $PREFIX/var/lib/proot-distro/installed-rootfs/debian/root/projects/my-notes-app/termux-boot.sh ~/.termux/boot/

## 코드를 고친 뒤
    npm run build

## 태블릿 홈 화면 위젯 (브리핑 아침 인사 · 다가오는 일정)
    DB=<브리핑 DB id> CAL=<일정 DB id> sh android/build.sh    # .env의 주소로 android/build/MargoWidget.apk를 만듦
태블릿에서 APK를 설치하고 「Margo 위젯」 앱을 열면 홈 화면에 위젯을 놓을지 물어봅니다(처음엔 아침 인사, 한 번 더 열면 다가오는 일정).
두 위젯은 따로라 홈 화면에서 각자 옮기고 크기를 바꿀 수 있습니다.

## 노트 파일 구조
카테고리 = 폴더, 노트 = `.md` 파일. 맨 위 프론트매터에 `id, title, type, date, tags, created, updated`.
직접 추가한 다른 속성도 앱이 지우지 않고 그대로 둡니다. 삭제한 노트는 `.trash` 폴더로 이동합니다.
