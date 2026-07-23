#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "未找到 Node.js。请先安装 Node.js 22 或更高版本：https://nodejs.org/"
  exit 1
fi

node_major="$(node --version | sed 's/^v//' | cut -d. -f1)"
if [ "$node_major" -lt 22 ]; then
  echo "当前 Node.js 版本过低，需要 22 或更高版本。"
  exit 1
fi

if [ ! -d node_modules ]; then
  npm ci
fi

npm run build
npm start
