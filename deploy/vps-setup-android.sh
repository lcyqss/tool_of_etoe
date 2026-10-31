#!/usr/bin/env bash
# 在 Linux 构建机上准备 Android 构建环境（Node 22 + Android SDK）
# 只需要跑一次：bash deploy/vps-setup-android.sh
set -euo pipefail

export ANDROID_HOME=${ANDROID_HOME:-/opt/android-sdk}
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"

if ! command -v node >/dev/null 2>&1; then
  echo "→ 安装 Node 22"
  curl -fsSL https://rpm.nodesource.com/setup_22.x | bash - >/dev/null 2>&1
  dnf install -y nodejs >/dev/null 2>&1
fi
echo -n "node "; node -v

if ! command -v pnpm >/dev/null 2>&1; then
  corepack enable --install-directory /usr/local/bin >/dev/null 2>&1 || true
  corepack prepare pnpm@10.33.2 --activate >/dev/null 2>&1 || npm i -g pnpm@10.33.2 >/dev/null 2>&1
fi
echo -n "pnpm "; pnpm -v

if [ ! -x "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" ]; then
  echo "× 缺少 cmdline-tools"
  exit 1
fi

if [ ! -d "$ANDROID_HOME/platforms/android-35" ]; then
  echo "→ 安装 Android SDK 组件"
  yes | sdkmanager --licenses >/dev/null 2>&1 || true
  sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0" >/dev/null
fi
echo "→ SDK 就绪：$(ls "$ANDROID_HOME/platforms")"
