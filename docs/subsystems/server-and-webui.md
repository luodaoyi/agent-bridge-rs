# Server, WebUI, and Desktop Terminal

> 核心源码：[src/server.rs](../../src/server.rs)、[src/terminal_gui.rs](../../src/terminal_gui.rs)、[src/gui_fonts.rs](../../src/gui_fonts.rs)、[src/tui.rs](../../src/tui.rs)、[src/version_check.rs](../../src/version_check.rs)、[webui/](../../webui/index.html)

## 职责与边界

- [src/server.rs](../../src/server.rs)：维护本地 IPC 与 HTTP/WebSocket 服务器（默认仅绑定 loopback `127.0.0.1:47654`，可通过 `AGENT_BRIDGE_WEB_ADDR` 覆写），提供 `/api/sessions`、`/api/events`、`/api/version` 及按会话/按宿主分组关闭接口，内嵌 `webui/dist` 编译产物。
- `GET /api/server` 返回 [ServerInfo](protocol-and-transport.md)。`POST /api/server/restart` 要求同源 loopback `Origin` 和 `X-Agent-Bridge-WebUI: 1`。服务停止接收新会话后返回 `restarting` 和 `active_sessions`，随后清理会话、释放 Web 与 IPC 监听器，再启动替代实例。并发重启请求在关停期间返回 HTTP 409。
- [webui/](../../webui/index.html)：基于 Tabler + Bootstrap + xterm.js 的只读优先看板与可切换交互终端，展示 AGY/Codex 宿主徽章与 Codex/Pi/OpenCode/AGY/DSH 五种 Worker 徽章，内置 15 种语言目录及 RTL 支持。
- [src/terminal_gui.rs](../../src/terminal_gui.rs) & [src/gui_fonts.rs](../../src/gui_fonts.rs)：基于 `eframe`/`egui` 的原生接管终端（关闭窗口只 detach，不终止底层 Worker）；Windows 强制 `Consolas` 英文优先 + `微软雅黑` CJK fallback（支持 `AGENT_BRIDGE_CJK_FONT` 显式覆写）。
- [src/tui.rs](../../src/tui.rs)：无参数 TTY 启动时的中文配置与安装 TUI。

Codex/Pi 为交互 PTY，可只读观测及显式接管。OpenCode/AGY/DSH 为单次 headless 会话，展示进程与结构化结果状态，不提供键盘输入或后续提示词；其结果通过 `output --turn 1` 读取。宿主仅 AGY/Codex，徽章不代表任意宿主与 Worker 组合均获准。

## 核心不变量

1. **严格仅限 Loopback 与 Origin/Header 防护**：WebUI 不设账号登录，绝不允许绑定非 loopback 地址；关闭与 WebSocket 升级接口强制校验同源及 `X-Agent-Bridge-WebUI` 头，连接数采用无锁可移植 CAS（`compare_exchange_weak`）有界准入。
2. **只读终端与租约续命**：WebUI 默认关闭**键鼠开关（Keyboard & Mouse）**；开启后需点击目标终端激活（也可通过键盘聚焦激活），才允许键盘输入与终端内鼠标滚轮/触摸板滚动。未激活的终端不截获网页滚动；点击终端外部、聚焦其他控件或关闭开关会失活，刷新页面后开关自动关闭。`reset()`/`fit()` 导致的临时空目标失焦保留激活态与焦点恢复；禁止通过改变 `.xterm-viewport` 的 `overflow-y` 实现门控，以免滚动条宽度变化引发列数抖动与多余 `terminal_resize`。仅显式交互式输入（`terminal_input`）刷新宿主租约，只读态连接与自动视口 `terminal_resize` 均不刷新租约。
3. **15 语言全量一致性**：修改 `webui/src/i18n/catalog/*.js` 须同步全部 15 个语种并通过 `i18n.test.jsx`；修改前端后必须重新运行 `npm run build` 更新 `webui/dist`。
4. **零布局跳动（Zero-Shift）不变量**：分组与组内会话严格按 `(created_at_ms, key/session)` 升序固定，不随 `hook_at_ms`、输出或状态切换重排；元数据卡片使用固定 CSS Grid 渲染全部 7 个槽位（空值占位 `-`）；标题栏与终端顶栏锁死单行高度；卡片级与页面级告警提示采用非文档流浮层/徽章，禁止在终端上方条件插入不定高块。

## 验证命令

```sh
cd webui && npm test && npm run build
cargo test --locked server::
cargo test --locked terminal_gui::
cargo test --locked gui_fonts::
```
