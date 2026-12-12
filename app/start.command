#!/bin/bash
# 双击启动面板（macOS）。等价于在 app 目录跑 ./start.sh。
set -u
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "没找到 node。先装 Node.js 22 或更高版本（面板用到内置 node:sqlite）。"
  echo "推荐：https://nodejs.org/ 下载 LTS，或用 Homebrew: brew install node"
  echo
  echo "按回车关闭本窗口。"
  read -r _
  exit 1
fi

major="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$major" -lt 22 ]; then
  echo "Node 版本过低：当前 $(node -v)，需要 22 或更高（内置 node:sqlite）。"
  echo
  echo "按回车关闭本窗口。"
  read -r _
  exit 1
fi

exec node server/index.js
