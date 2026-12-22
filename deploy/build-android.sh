#!/usr/bin/env bash
# 在 Linux 上构建 Android debug APK。
# 用法：REPO=/opt/etoe-build bash deploy/build-android.sh
set -euo pipefail

export ANDROID_HOME=${ANDROID_HOME:-/opt/android-sdk}
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH"
REPO=${REPO:-$(cd "$(dirname "$0")/.." && pwd)}

if [ ! -x "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" ]; then
  echo "× 没找到 Android cmdline-tools：$ANDROID_HOME/cmdline-tools/latest"
  exit 1
fi

if [ ! -d "$ANDROID_HOME/platforms/android-36" ]; then
  echo "→ 安装 platform-tools / android-36 / build-tools 36.0.0"
  yes | sdkmanager --licenses >/dev/null 2>&1 || true
  sdkmanager "platform-tools" "platforms;android-36" "build-tools;36.0.0"
fi

cd "$REPO/apps/web/android"
echo "→ Gradle 打包（纯原生工程，无需 web 构建 / cap sync）"
chmod +x gradlew
JAVA_HOME=${JAVA_HOME:-/usr/lib/jvm/java-21} ./gradlew --no-daemon -Dorg.gradle.java.home=${JAVA_HOME:-/usr/lib/jvm/java-21} assembleDebug

APK="$REPO/apps/web/android/app/build/outputs/apk/debug/app-debug.apk"
ls -lh "$APK"
echo "APK=$APK"
