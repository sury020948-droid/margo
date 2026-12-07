#!/bin/sh
# 태블릿 홈 화면 위젯 앱(Margo 위젯)을 SDK 도구로 바로 빌드 — Gradle 없이. 결과: build/MargoWidget.apk
# 주소·비밀번호는 ../.env(NOTES_URL, PASSWORD)에서 읽지만, APK에는 비밀번호 대신 「브리핑 DB의 최신 항목 하나 + 일정 DB의 다가오는 일정만
# 읽는 위젯 열쇠」만 넣음(worker/index.js의 /api/widget이 같은 방법으로 확인). 실행: DB=<id> CAL=<id> sh android/build.sh
set -e
cd "$(dirname "$0")"
SDK=/usr/lib/android-sdk
JAR=$SDK/platforms/android-34/android.jar
D8=$SDK/build-tools/33.0.1/lib/d8.jar
export DB="${DB:?브리핑 데이터베이스 id를 DB=<id>로 넘겨 주세요}" # 아침 인사 위젯에 쓸 데이터베이스
export CAL="${CAL:?일정 데이터베이스 id를 CAL=<id>로 넘겨 주세요}" # 다가오는 일정 위젯에 쓸 데이터베이스
# 안드로이드 12(API 31) 이상만: 일정 위젯의 밀어서 넘기는 목록(RemoteCollectionItems)이 12부터 있음

rm -rf build && mkdir -p build/classes build/gen/app/margo/widget
node -e '
process.loadEnvFile("../.env");
const { NOTES_URL, PASSWORD, DB, CAL } = process.env;
const key = require("crypto").createHmac("sha256", PASSWORD).update(`widget:${DB}:${CAL}`).digest("hex");
console.log(`package app.margo.widget;
final class Config { static final String URL = ${JSON.stringify(NOTES_URL.replace(/\/+$/, ""))}, DB = ${JSON.stringify(DB)}, CAL = ${JSON.stringify(CAL)}, KEY = "${key}"; }`);
' > build/gen/app/margo/widget/Config.java
aapt2 compile --dir res -o build/res.zip
aapt2 link -I "$JAR" --manifest AndroidManifest.xml --java build/gen \
  --min-sdk-version 31 --target-sdk-version 34 --version-code 4 --version-name 1.3 \
  -o build/unsigned.apk build/res.zip
javac --release 8 -Xlint:-options -cp "$JAR" -d build/classes $(find src build/gen -name '*.java')
java -cp "$D8" com.android.tools.r8.D8 --lib "$JAR" --min-api 31 --output build $(find build/classes -name '*.class')
python3 -c "import zipfile; zipfile.ZipFile('build/unsigned.apk','a').write('build/classes.dex','classes.dex')"
zipalign -f 4 build/unsigned.apk build/aligned.apk
apksigner sign --ks ~/.android/debug.keystore --ks-pass pass:android --key-pass pass:android \
  --out build/MargoWidget.apk build/aligned.apk
echo "built android/build/MargoWidget.apk → $(grep -o 'URL = "[^"]*"' build/gen/app/margo/widget/Config.java)"
