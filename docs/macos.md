# macOS 版

面板与 OneBot 是同一份 Node 代码，macOS 上换了「怎么进 QQ 进程」这一层：
Windows/Linux 是原生载荷（dll / so），macOS 走 **CDP**——QQ 带调试端口启动，
我们把一段 JS 送进它的主进程，由这段 JS 自己开 unix socket 对接面板。

因此 macOS 包**没有 Mach-O 编译产物**，Intel 与 Apple Silicon 通用。

## 环境要求

| 项 | 要求 |
|---|---|
| 系统 | macOS 11 或更高 |
| QQ | 官方 QQ（NT 内核版），默认装在 `/Applications/QQ.app` |
| Node.js | **22 或更高**（面板用到内置 `node:sqlite`） |

Node 用官方安装包或 `brew install node` 都行。

## 三步跑起来

```bash
unzip FrishLuna-<版本>-macos-arm64.zip
cd FrishLuna-<版本>-macos-arm64
./app/start.command          # 也可以双击 app/start.command
```

打开面板（默认 <http://127.0.0.1:5701>）后：

1. 设置里确认 QQ 路径（默认 `/Applications/QQ.app/Contents/MacOS/QQ`）
2. 点「启动 QQ」——面板会自动带 `--inspect=9239` 起 QQ 并注入
3. 等日志出现「连接成功」

不想开面板时，直接双击 `injector/macos/launch.command` 也能拉起 QQ 并注入。

> 已经用老方式开着的 QQ 不能被注入：没有 `--inspect` 就没有调试端口。
> 先退出 QQ 再从面板/脚本启动。

## 原理（一句话版）

```
QQ 主进程（--inspect=9239）
  └─ CDP Runtime.evaluate → 注入引导脚本
       ├─ 建 unix socket：$TMPDIR/frishluna-<uid>/frishluna-<pid>.{evt,cmd}.sock
       ├─ 定义 __fl_emit / __fl_poll / __fl_dir
       └─ eval bridge.js（后续 ops / media / inbound 由它按需读入）
```

面板照旧连这两个 socket，帧格式与 Linux 版一致（4 字节小端长度 + JSON）。

## 已知限制

| 项 | 说明 |
|---|---|
| 二进制 OIDB | macOS 没有原生 pkt 模块，`sendSsoCmdReq` 的 Buffer 直传不可用。私聊传文件、部分 OIDB 裸 Buffer 调用会退回有损路径或失败；文本消息、群操作、公告、合并转发等不受影响 |
| 注入时机 | 必须先带 `--inspect` 启动。QQ 自己双击起的进程注入不了 |
| 调试端口 | 默认 9239，被占用时用 `FL_CDP_PORT` 换一个（面板与脚本读同一个变量） |

## 排错

| 现象 | 处理 |
|---|---|
| 注入报「连不上 127.0.0.1:9239」 | QQ 不是带 `--inspect` 起的；退出 QQ 用面板重开 |
| 注入报 `no-require` | QQ 版本把主进程的 `require` 收得太死；把注入时报的原文发出来，需要按版本适配 |
| 面板一直「消息服务已断开」 | 看 `$TMPDIR/frishluna-$(id -u)/` 下有没有 socket 文件；没有说明注入没成功 |
| 换 Node 版本后面板起不来 | 需要 22+；`node -v` 确认，`app/start.command` 会先检查 |

## 验收状态

代码与传输协议已按 macOS 目标实现，并在 Node 侧做了收发与分片自测；
**尚未在真机（真 Mac + 真 QQ）上跑过完整链路**。首次在 Mac 上使用时按上面的排错项逐条看，
把注入返回值和 `$TMPDIR/frishluna-$(id -u)/` 的目录内容带回来即可继续定位。
