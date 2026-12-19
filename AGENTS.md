# AGENTS.md

> 本页是本仓库的维护入口。动手前先读完本页与 [LESSONS.md](LESSONS.md)。

## 项目定位与边界

`agent-bridge-rs` 是本地优先的交互式 Subagent Runtime（CLI `agent-bridge`，默认 WebUI `127.0.0.1:47654`，IPC `agent-bridge-runtime-v1-*`）。维护范围限定为下列两个宿主。新增 Worker 在原生验收通过前单独标为候选：

| 宿主 | 已批准 Worker | 本步新增候选 |
| --- | --- | --- |
| Codex | Grok、Pi、AGY（已验证 Windows x64） | Gemini CLI、OpenCode、Cursor Agent、Copilot CLI（待各自验收） |
| Antigravity (AGY) | Codex、Grok、Pi | 无 |

CLI 与 Runtime 在启动目标进程前拒绝标记为 Codex 宿主的 Codex Worker 创建。未标记客户端与 `unknown` 保留手工调用兼容性，不是第三个受支持宿主，不提供新宿主别名或发现。现有宿主标签是客户端声明，不是身份认证，不授予额外权限。#112 仅增加 Codex 宿主的 AGY 单次 Worker 候选；独立 AGY 宿主标签不能调用该 Worker，普通 Gemini CLI 也不作为替代。真实账户探针通过前不宣称 AGY 已正式支持。AGY Worker（先由 Codex 宿主验证）、Gemini CLI、OpenCode、Cursor Agent CLI、GitHub Copilot CLI、Kimi CLI、Qwen Code、Qoder CLI 均为 [#108](https://github.com/luodaoyi/agent-bridge-rs/issues/108) 的候选，未通过各自验收前不得列为已批准。#113 Gemini、#114 OpenCode、#115 Cursor Agent 和 #116 Copilot 都仅是 Codex 的单次候选，各自原生验收尚未运行。Copilot 仍无法用原生单次 JSONL 区分实时许可等待与普通停滞，不满足合并条件。**不支持 Claude Code 或 Anthropic 官方 Agent；不提供宿主、Worker、别名、自动识别、安装、Hooks、调用示例或隐式回退。**

| 已有 Worker | 单次启动参数（当前 Runtime） | 当前回执边界 |
| --- | --- | --- |
| Codex | 工作目录及 `-C`；`--model` 转为子进程 `-m`；可选首轮提示词 | Codex Hooks、PTY、会话和停止状态；启动模型参数不等于 Worker 实际模型 |
| Grok | 工作目录；`--model` 原样转发；独立会话 ID；可选首轮提示词 | Grok Hooks、PTY、会话和停止状态；同上 |
| Pi | 工作目录；`--model` 原样转发（不改写原有后缀）；独立会话 ID；可选首轮提示词 | Pi 扩展、PTY、按轮取回结果；受限模式的权限回执不是模型或推理档位回执 |
| AGY | 独立 `agy`，单次 JSON；本机能力已声明时可传模型与档位 | 正常退出后读第 1 轮，不表示生效模型或档位已知 |
| Gemini（#113 候选） | 独立 `gemini`，单次 JSON；可传模型，不支持显式档位 | 正常退出后读第 1 轮，不表示生效模型已知 |

`create` 与 `terminal` 创建态走现有 Runtime；`doctor --worker all` 检查本机 CLI 可用性，不证明授权组合、任务完成或工程验收。安装器仍使用一份全局二进制及现有 `all / codex / agy` 目标，不安装候选 Worker。统一单次推理参数和启动回执属于 #110，完整结束与恢复增强属于 #111；本步不改 #97 审计角色及默认值。各平台/版本的真实 CLI 结果只能按独立探针证据声明；默认测试用临时 CLI 替身并检查实际 argv、cwd、子进程及清理，不消耗额度。命令：先构建当前二进制，设置 `AGENT_BRIDGE_TEST_BINARY` 后运行 `node test/launcher.test.js`；正式门禁见下文。

保持 Magpie/Orca 风格轻量本地守护进程：**不扩展为网络服务、数据库、Git/Worktree 管理器或开放式多 Provider 抽象**。Pi 仅按会话调用本地 `pi` CLI；本项目不读取或修改用户 `~/.pi/` 配置。

## 文档与避坑地图

修改任何模块前，先阅读 [编码规范与提交纪律](docs/code-standards.md)、[最近踩坑教训](LESSONS.md) 与对应的子系统参考卡：

| 子系统 | 说明文档 | 对应核心代码 |
| --- | --- | --- |
| 总索引与文档契约 | [docs/subsystems/README.md](docs/subsystems/README.md) | 跨模块联动规则与 PR 语义说明 |
| 协议与宿主租约 | [protocol-and-transport.md](docs/subsystems/protocol-and-transport.md) | [src/protocol.rs](src/protocol.rs)、[src/transport.rs](src/transport.rs) |
| 执行器与 PTY 生命周期 | [worker-and-pty.md](docs/subsystems/worker-and-pty.md) | [src/worker.rs](src/worker.rs)、[src/session.rs](src/session.rs) |
| Hooks 与双宿主安装器 | [hooks-and-installer.md](docs/subsystems/hooks-and-installer.md) | [src/hooks.rs](src/hooks.rs)、[src/install.rs](src/install.rs)、[skills/](skills/) |
| Server、WebUI 与桌面终端 | [server-and-webui.md](docs/subsystems/server-and-webui.md) | [src/server.rs](src/server.rs)、[src/terminal_gui.rs](src/terminal_gui.rs)、[webui/](webui/) |
| Issue Loop 与发版流水线 | [loop-and-release.md](docs/subsystems/loop-and-release.md) | [scripts/](scripts/)、[.github/workflows/](.github/workflows/) |

## 必跑质量门禁（提交前全量执行）

改动 `webui/` 时先跑前端构建（内嵌静态资源供 `src/server.rs` `include_bytes!` 编译）：

```sh
cd webui && npm ci && npm test && npm run build
```

每次代码或文档提交前必跑全量检查（禁止只跑单个测试子集后宣称通过）：

```sh
cargo fmt --check
cargo test --all-targets --locked
cargo clippy --all-targets --all-features --locked -- -D warnings
cargo build --locked
node test/launcher.test.js
node scripts/check-governance.mjs
node --test test/governance.test.js
```

若启用了 `CARGO_TARGET_DIR`，先用对应 target 下的二进制运行 `node test/launcher.test.js`（可通过 `AGENT_BRIDGE_TEST_BINARY` 指定）。默认自动化测试不得调用真实 `grok`/`codex`/`pi` CLI、消耗额度或修改用户真实目录（`~/.codex/`、`~/.grok/`、`~/.agents/`、`~/.gemini/`、`~/.pi/`）。

## 轻量协作与安全红线

1. **轻量 3 角色边界**：
   - **Maintainer（人）**：打 `ready` 标签准入 Issue、PR 合并终审、发版拍板。
   - **Implementer（本地 Worker / `magpie-loop`）**：在独占 `.worktrees/issue-<N>` 内先写失败复现测试，再做最小修复，跑通全量门禁后提 PR（禁止直接推 `main`、禁止 force-push、禁止自审自合）。
   - **CI & Review（GitHub Actions + CodeRabbit + Maintainer）**：6 平台构建/Clippy/Launcher 验证 + 治理路径检查 + 人类合并。
2. **通读全量评论**：处理任何 Issue 前必须读到最后一条评论；若存在“先别做 / 暂缓 / on hold”等信号，立即停止并标记 `needs:human`。
3. **禁止越权改流程红线**：自动修复 Loop 严禁修改 `.github/workflows/**` 或泄露任何密钥/Token；触及流程与依赖重大调整时标记 `needs:human` 交人拍板。
4. **验证证据留痕**：Commit Body 必须写明受影响子系统、实跑验证命令与关键回归测试名；只报告实际观察到的输出，禁止编造证据。
