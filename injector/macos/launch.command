#!/bin/bash
# 双击运行：带调试端口启动 QQ，并把载荷注入主进程。
# 面板里的「启动 QQ」走同一套逻辑，这个脚本用于不想开面板时单独拉起来。
set -u
cd "$(dirname "$0")" || exit 1

PORT="${FL_CDP_PORT:-9239}"
ROOT="$(cd ../.. && pwd)"
APP="/Applications/QQ.app"
[ -d "$APP" ] || APP="$HOME/Applications/QQ.app"
BIN="$APP/Contents/MacOS/QQ"

if [ ! -x "$BIN" ]; then
  echo "找不到 QQ：$BIN"
  echo "装官方 QQ（https://im.qq.com/macqq/）后重试，或把 QQ 放到 ~/Applications。"
  exit 1
fi

if pgrep -f "$BIN" >/dev/null 2>&1; then
  echo "QQ 已在运行。若之前没带 --inspect 启动，注入会失败——先退出 QQ 再跑本脚本。"
else
  echo "启动 QQ（--inspect=$PORT）…"
  "$BIN" --inspect="$PORT" >/dev/null 2>&1 &
  sleep 4
fi

node "$ROOT/injector/macos/inject.mjs" --port "$PORT" --dir "$ROOT/payload"
rc=$?
if [ $rc -eq 0 ]; then
  echo "注入完成，可以回面板了。"
else
  echo "注入失败（code=$rc）。常见原因：QQ 不是带 --inspect 启动的；或 QQ 版本屏蔽了调试端口。"
fi
echo
echo "按回车关闭本窗口。"
read -r _
