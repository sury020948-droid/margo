#!/data/data/com.termux/files/usr/bin/sh
# Termux:Boot용: 이 파일을 Termux의 ~/.termux/boot/ 폴더에 복사하면 태블릿 켤 때 앱이 자동으로 켜집니다.
termux-wake-lock
proot-distro login debian -- sh /root/projects/my-notes-app/start.sh
