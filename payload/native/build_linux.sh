#!/usr/bin/env bash
# 编译 Linux 进程内载荷（.so）。产物不入库，发布包由 tools/package.py 带上。
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
OUT="$ROOT/payload/libfrishluna-payload.so"

CC="${CC:-gcc}"
CFLAGS="${CFLAGS:--O2 -fPIC -fvisibility=hidden -Wall -Wextra -Wno-unused-parameter}"

echo "[1/3] 检查编译器：$($CC --version | head -1)"
echo "[2/3] 编译 $OUT"
# shellcheck disable=SC2086
$CC $CFLAGS -shared -o "$OUT" "$HERE/payload_linux.c" -ldl -lpthread

PKT="$ROOT/payload/native/frishluna-pkt-linux.node"
echo "[3/3] 编译 $PKT"
# SSO hook 模块：纯 dlsym，不需要 node 头文件；关掉 fortify 以免产物依赖新 glibc
$CC $CFLAGS -shared -U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=0 -o "$PKT" "$HERE/pkt_linux.c" -ldl

ls -l "$OUT"
echo "[ok] 完成。用 LD_PRELOAD=$OUT <qq> 启动，或 injector/linux/inject.py --pid <pid> 注入"
