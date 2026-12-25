# Protocol and Transport

> 核心源码：[src/protocol.rs](../../src/protocol.rs)、[src/transport.rs](../../src/transport.rs)

## 职责与边界

- 定义 CLI 客户端与每用户单例 Daemon 之间的本地 NDJSON 请求/响应契约（单帧上限 1 MiB）。
- 管理跨平台本地 IPC 传输（Windows Named Pipe 与 Unix Domain Socket，运行时命名空间 `agent-bridge-runtime-v1-*`），按需自动拉起后台 Daemon。
- 解析并校验当前调用方的宿主身份与租约 ID，实现多并发宿主会话隔离。

## 关键类型与符号

- [src/protocol.rs](../../src/protocol.rs)：
  - `ServerInfo` 通过 `instance_id` 标识本次启动，并报告 `executable_path`、`installed_version` 和 `upgrade_available`。CLI 兼容缺少这些字段的旧服务，也会忽略新服务返回的未知字段。
  - 服务用全局程序的 `--version` 与运行版本比较 SemVer 优先级，忽略构建元数据。探测超时为 2 秒。程序路径、修改时间和文件大小不变时，服务会复用探测结果，包括失败。
  - `server start` 和 `create` 在服务报告 `installed_version` 时仅依据 `upgrade_available` 决定是否请求 `server_restart`。只有缺少安装版本时，才比较 CLI 和运行版本。自动重启传入 `if_idle: true`，被拒绝时继续使用原服务，获准时最多等待约 5 秒确认新实例。手动 `server restart` 使用默认的 `if_idle: false`，会关闭所有会话。
  - `WaitResult` 与进度停滞等待：`wait` 默认采用 `300s` 无进展停滞超时（`--stall-timeout-ms`），支持硬墙钟 `--timeout-ms` 与无限等待 `--no-timeout`。CLI 以最长 `30s` 的分段 `Wait` 切片（`progress_revision` 推进即重置停滞计时）兼顾宿主租约续期，并在服务端重启时返回 `runtime_restarted: true`（而非静默吞错）。默认宿主租约 `600s`、孤儿宽限 `1800s`。
  - `WorkerKind`：`Request::Create` 显式选择 `Codex`、`Pi`、`OpenCode`、`Agy`、`Dsh`；创建态 `terminal` 仅接受 Codex/Pi，没有隐式回退。CLI 与 Runtime 共用 `validate_host_worker`，以便已识别的 Codex 宿主在新客户端连接旧 Runtime 时也不能启动 Codex Worker。手工调用和宿主声明的边界见 [支持矩阵](../../AGENTS.md#项目定位与边界)。
  - `ClientKind`（`Codex` / `Agy` / `Unknown`）与 `CodexSandboxMode`（`ReadOnly` / `WorkspaceWrite` / `DangerFullAccess`）。
  - 仅在启动声明 `launch_effort` 的 Runtime 上传递显式 `Create.effort`。旧 Runtime 不返回能力时明确报错；旧调用不发送字段。`SessionState.launch` 是可选的单次启动回执，旧客户端可忽略。参见[档位和回执](worker-and-pty.md#单次推理档位与启动回执)。
  - `Request::CloseClient`（保留 `close_codex` serde 别名向后兼容）。
  - `Request::Output` / `TurnOutputResult`：按轮次读取 Pi 纯文本答复及 OpenCode/AGY/DSH 的已验证单次结果（`offset`/`limit` UTF-8 字符边界分页，`limit` 范围为 `1..=65536` 字节）。
  - `ReadResult`：在 `truncated == true` 时附带 `requested_cursor` 与 `dropped_bytes`（向后兼容可选字段），明确告知因超过 512 KiB 保留窗口而淘汰的字节范围。
  - `validate_create` 与 `decode_request_preserving_id`：按 Worker 校验宿主、非空提示词与受支持选项；当请求帧 JSON 与 `id` 合法但参数校验失败时，保留原 `request_id` 返回 `invalid_request` 错误，不再用 `"invalid-request"` 掩盖真实校验原因（同时保留客户端对真正 ID 不匹配的校验）。
- [src/transport.rs](../../src/transport.rs)：
  - 首次启动和重启都优先使用全局安装目录下的 `bin/agent-bridge`（Windows 为 `agent-bridge.exe`），未安装时使用当前程序。Windows 在宿主允许时脱离 Job，拒绝时会提示运行时仍可能随宿主退出。无需计划任务。
  - `current_client_identity()` / `client_identity_from()`：按 `AGENT_BRIDGE_CLIENT_*` → `CODEX_THREAD_ID`/`CODEX_SESSION_ID` → `ANTIGRAVITY_CONVERSATION_ID`/`ANTIGRAVITY_TRAJECTORY_ID` 优先级推导身份，生成 `codex:<id>`、`agy:<id>` 或 `unknown:<id>` 租约键。
  - `ShortTempDir` 与 Windows `PIPE_NOWAIT` 分块读写重试逻辑。

OpenCode/AGY 只接受已识别的 Codex 宿主，DSH 接受已识别的 AGY/Codex 宿主；三者均拒绝终端创建、后续输入、Pi 策略及显式自动批准。DSH 另拒绝模型和档位覆盖，使用 profile。无标记 / `Unknown` 仅保留手工 Codex/Pi 兼容性，宿主声明不授予权限。Headless 仅在正常退出及完整结构化终态后发布第 1 轮；`wait --for exit` 达成不等于任务成功或工程验收。

## 核心不变量

1. **严格租约隔离**：`close-client` / `heartbeat` 仅作用于当前 `client_session_id` 命名的会话集合，不得误关其他并行 AGY 或 Codex 对话派生的子进程。
2. **禁止跨租约污染**：子 Worker 启动时必须在 [src/worker.rs](../../src/worker.rs) 剥离所有父宿主环境变量，防止子 Agent 反向读取父进程 `ANTIGRAVITY_CONVERSATION_ID` 或 `CODEX_THREAD_ID`。
3. **帧长与参数在握手/入队前校验**：非法会话句柄、超长帧或非法 `Write` 字节长度必须立即拒绝，不得穿透到 PTY 或宿主管理状态。

## 验证命令

```sh
cargo test --locked protocol::
cargo test --locked transport::
```
