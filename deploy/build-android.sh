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

if [ ! -d "$ANDROID_HOME/platforms/android-35" ]; then
  echo "→ 安装 platform-tools / android-35 / build-tools 35.0.0"
  yes | sdkmanager --licenses >/dev/null 2>&1 || true
  sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0"
fi

cd "$REPO"
echo "→ 安装依赖"
corepack enable >/dev/null 2>&1 || true
pnpm install --frozen-lockfile

echo "→ 构建 Web 资源"
pnpm --filter web build

echo "→ 同步到 Android 工程"
cd apps/web
npx cap sync android

echo "→ Gradle 打包"
cd android
./gradlew --no-daemon assembleDebug

APK="$REPO/apps/web/android/app/build/outputs/apk/debug/app-debug.apk"
ls -lh "$APK"
echo "APK=$APK"
