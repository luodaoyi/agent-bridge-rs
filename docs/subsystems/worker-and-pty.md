# Worker and PTY Lifecycle

> 核心源码：[src/worker.rs](../../src/worker.rs)、[src/session.rs](../../src/session.rs)

## 职责与边界

- [src/worker.rs](../../src/worker.rs)：负责定位可执行文件（`CODEX_BIN`/`PI_BIN`/`OPENCODE_BIN`/`AGY_BIN`/`DSH_BIN` 覆写与 `PATH` 发现）、剥离父宿主环境变量、拼装 Codex/Pi PTY 及 OpenCode/AGY/DSH headless 命令行参数、探测状态目录可写性（Pi 采用仅调用模式返回 `None`，不触碰 `~/.pi/`）、识别 TUI 阻塞界面和窗口标题阶段。
- [src/session.rs](../../src/session.rs)：管理 ConPTY / Unix PTY 会话、有界 VT100 屏幕快照与增量游标流、Hook 事件状态合并、租约超时回收及 Windows Job Object / Unix 进程组级联终止。

## 关键符号与行为契约

- [src/session/registry.rs](../../src/session/registry.rs) 的 `SessionHost::stop_accepting(true)` 在同一把锁内检查准入状态和会话登记表。只有仍接收会话且登记表为空时，才会关闭准入并允许自动升级。已退出但尚未移除的会话也会阻止自动升级。
- **Windows 二进制与 `.cmd` shim 解析**（`resolve_worker_bin`、`parse_windows_node_cmd_shim`、`build_probe_command`）：
  - 当未设置对应的 `*_BIN` 时，Windows 按 `PATH` 目录顺位查找 `.exe` / `.cmd` / `.bat`，确保 pnpm 安装的新版 `codex.CMD` 优先于桌面端自带旧版 `codex.exe`。
  - 命中已识别的 `.cmd` 包装脚本时直接解包原生 `.exe`、Node 或 Electron `app.asar` 入口并以离散参数启动，避免 shell 元字符破坏 Prompt。OpenCode/AGY/DSH headless 遇到未知 shim 必须拒绝，不回退 `cmd.exe`。
  - `doctor` 探活与 `create` 启动必须共用意图一致的 `build_probe_command` / `build_worker_command`。
- **Codex 参数映射与 Windows 桌面隔离修复**（`build_worker_command`、`preferred_default_desktop_wide`、`start_detached_server`、`run_windows_job_child`）：
  - `--always-approve` 默认映射 `-s workspace-write -a never`（支持自定义 `--sandbox`）；
  - `--dangerously-bypass` 独占映射 `--dangerously-bypass-approvals-and-sandbox`。
  - Windows 桌面重置与守护进程隔离：当宿主（如 Antigravity 的 `WinSta0\exebox-*` 工具 shell）在非 `Default` 的交互式桌面上拉起 `agent-bridge` 时，`start_detached_server` 与 `run_windows_job_child` 会先确认当前属于 `WinSta0` 且可打开 `Default` 桌面，然后以 `STARTUPINFOW.lpDesktop = "WinSta0\\Default"` 启动后台服务与 gated worker（非交互窗口站或打开失败时回退 `NULL`）；同时在 Windows 下探测到 `codex --help` 支持 `--no-daemon` 时自动注入 `--no-daemon`，防止新会话误连先前在 `exebox-*` 上启动的共享 Codex `app-server` 守护进程，从而根治 `mxc` 下 `0xC0000142` / `-1073741502` 崩溃。
  - 若处于非交互窗口站或旧版 Codex 不支持 `--no-daemon`，可重启用交互桌面启动的 `app-server`，或按需经授权改用 `-c windows.sandbox="unelevated"` / `--sandbox danger-full-access`。
- **Codex `app-server --listen stdio://` 结构化多轮传输**（`src/worker/codex_app_server.rs`、`src/session/codex_app_server/`）：
  - `create --worker codex`（默认 `prefer_pty = false`）先探测本机 `codex --help` 是否宣告 `app-server` 以及 `codex app-server --help` 是否宣告 `--listen`/`--stdio`；支持时为每个会话启动独立子进程 `codex app-server --listen stdio://`（Windows 同样经 `__windows-job-child` 注入 `WinSta0\Default` 与 Job Object，Unix 独立 `setsid` 进程组），不复用全局共享 `app-server daemon`，也不读取或修改 `~/.codex/config.toml`。
  - `create` 与 `send --text` 直接通过 NDJSON `thread/start` / `turn/start` 发送任意长度 UTF-8 提示词（单次上限 512 KiB），彻底规避 ConPTY 括号粘贴、`PasteBurst` 与自定义 `tui.keymap.composer.submit`（如 `ctrl-enter`）导致的 `[Pasted Content]` 超时卡死。
  - `thread/start` 回执填充 `launch.effective.model` / `launch.effective.effort`；每轮 `turn/completed`（`status = completed`）原子落盘 `turn-<N>.txt`，支持 `output --session <id> --turn <N|latest> [--out <path>]`（来源 `codex_app_server`）；`--interrupt` 发送 `turn/interrupt`；服务端审批/提问请求置 `waiting_for_input` 并通过 `send --text` 回复（`accept`/`session`/`decline`/`cancel` 或回答文本）。
  - app-server 会话不注入 `AGENT_BRIDGE_SESSION_ID`，且 `is_active_codex_matching_cwd` 返回 `false`，防止外部 `~/.codex/hooks.json` 重复绑定污染状态。
  - `terminal --worker codex` 传递 `prefer_pty = true` 保留原生交互式 TUI PTY；旧版 Codex CLI（帮助未宣告 `app-server` 或 `--listen`/`--stdio`）透明回退既有 PTY 路径。
- **TUI 输入与提交时序**（`Session::send`、`Session::enqueue_input`、`spawn_writer`，见 [src/session/io.rs](../../src/session/io.rs)）：
  - 在 PTY 回退路径下，Codex 普通 `send --text` 将括号粘贴体与提交回车放进同一个 `WriterItem`：先写入并 flush `\x1b[200~<input>\x1b[201~`，再等待 `CODEX_PASTE_SUBMIT_DELAY`（200ms），最后单独写入并 flush `\r`。这样避开 Codex 0.172+ TUI 的 PasteBurst 窗口，同时避免其他输入或终端响应插入两次写入之间。
  - 队列按粘贴体与回车的总字节数一次性准入；完成、写入或 flush 失败、关闭取消时均释放完整预算，停止 writer 时也释放尚未处理的队列项预算。
  - 延迟期间每约 20ms 检查 `shutdown`；关闭会取消后续回车，不记录 writer 错误。
  - 单字节 ASCII 控制输入和所有 `write_raw` 均无后续写入，原始字节不变。
- **Pi Agent 仅调用模式与会话级 `-e` 扩展桥接**（`ensure_pi_bridge_extension`、`worker_bin_exists_for_launch`、`pi_missing_install_hint`）：
  - `worker_state_dir(WorkerKind::Pi, _)` 返回 `None`，不读写任何用户本地 `~/.pi/` 配置或环境。
  - 若本机未安装 `pi` 且未设置有效 `PI_BIN`，`create --worker pi` 与 `doctor --worker pi` 快速失败并提示用户本机安装 Pi Agent。
  - 启动时将内嵌的 [hooks/pi/agent-bridge-pi.mjs](../../hooks/pi/agent-bridge-pi.mjs) 物化到系统临时运行时目录，并通过 `-e <path>` 按会话注入，将 Pi 原生生命周期事件转发给 `agent-bridge __hook --worker pi`。同时为每个 Pi 会话分配独占的轮次输出目录（`AGENT_BRIDGE_TURNS_DIR`，随会话 `Drop` 清理），正常 `agent_settled` 原子落盘 `turn-<N>.txt` 后再发送 `Stop` Hook；明确失败或中断分别转发为 `StopFailure` 或 `Interrupt`，供 `agent-bridge output` 按轮次完整导出（`--out <path>`）或 UTF-8 安全分页取回。
  - Windows ConPTY 下子进程自然快速退出时，`mark_exit` 须立即关闭 writer 并释放 `master` 句柄触发 `ClosePseudoConsole`，使 reader 排空剩余输出并到达 EOF；`WaitCondition::TuiIdle` 在 `process_done` 置位后即刻结束等待，避免无意义的 180 秒阻塞。
- **阻塞与标题启发式**（`blocked_reason`、`phase_from_title`）：
  - 识别 Codex 的目录信任提示、Hook 审查提示、审批弹窗及 Codex/Pi 标题栏运行/空闲态；Pi 的结构化权限或输入等待也可提供 `blocked_reason`。Headless 不提供交互提示词恢复。

## 单次推理档位与启动回执

Codex/Pi 的 `create` 与创建态 `terminal` 可使用 `--effort off|minimal|low|medium|high|xhigh|max`，最终以各 Worker 的能力为准；挂接已有会话不能改档位。AGY 的单次档位必须有本机帮助支持，OpenCode 和 DSH 拒绝显式档位。仅显式指定档位时才要求 Worker 声明可用能力，不改变旧的 `--model` 或缺省调用。按次参数以离散 argv 传给 Worker，不改配置文件、不发模型请求来探测能力。

- Codex：用单次 `-c model_reasoning_effort="…"`（`off` 转 `none`）；先查本机 `--version` 和 `--help`，以已核实的稳定版 v0.100.0 和 v0.179.0 配置源码作为保守下限，后者才纳入 `max`。参数可传不等于具体模型支持该档位。
- Pi：使用 `--thinking`；保留旧的 `provider/model:档位`，相同档位不重复传，冲突在启动前拒绝。本机帮助宣告该参数后，Pi 1.10.0 已核实原生档位；更早版本以本机列出的档位为准。

`doctor` 的 `worker_capabilities` 记录本机可用性（未安装、未知、可用）、观察到的版本、独立的选项状态和支持档位。启动和查询回执 `launch.requested` 保留请求；`launch.applied` 记实际传递的原生值，包括旧 Pi 后缀；`launch.effective` 无可信 Worker 回报时为未知。不要用版本、命令行或界面回显填补生效值。

## 结果、恢复与停止

`wait` 和 `show` 的可选 `outcome` 独立于旧的等待字段。仅 PTY 启发式空闲为 `pty_idle`；结构化 Hook 区分 `turn_completed`、`turn_failed`、`turn_interrupted` 与未确认结束 `settled_unconfirmed`。明确的权限等待为 `permission_waiting`，无法确认类型的输入等待为 `input_waiting`。进程停止、非零退出、停滞和 Runtime 重启也各有结果。旧 `satisfied` 仅表示等待条件达成。完成 Hook 不是完整报告或工程验收；只有 Pi 本轮已落盘时 Wait/Show 才同时给出 `result_turn`。采纳新报告时须用此轮次读取；没有回执不能将历史 `latest` 当作当前结果。 Pi 按实际开始和结束的顺序转发生命周期事件；同会话重叠提交时不声称该轮结果可归属；观察到该轮结束后，新的串行轮次可正常取得回执。需要重试时先核对原会话并确认停止。没有可信结构化额度错误时不报告额度不足，也不切换模型。 `doctor` 的 `worker_capabilities.result` 给出 Worker 类型能提供的证据来源、完整输出通道和额度支持；它不是本次调用的回执，不能覆盖可用性或版本未知。

Pi 的 `output --out` 以首个响应锁定轮次，验证同会话、轮次和连续偏移；若来源或总长度改变，不覆盖现有报告。Codex app-server 会话（来源 `codex_app_server`）在每轮 `turn/completed`（`completed`）后同样支持按轮导出；OpenCode/AGY/DSH 在正常退出且结构化终态验证通过后按第 1 轮导出；仅回退 PTY 的旧版 Codex 会话只能读取终端，不能将屏幕内容等同于完整结果。

同一任务给 `create` 自己生成的唯一 `--owner` 标签，记录 Runtime 与返回的会话句柄。丢失响应时先 `list` 对照原 owner，只在与原 Runtime 和唯一会话一致时继续；未取得确定结果不要重发创建、输入或采纳输出。对同一会话 `close --session` 后核实结束，再决定是否启动写入者。owner 标签用于关联，不是认证或跨重启的通用去重令牌。

## AGY CLI 单次 Worker（#112）

核心 Worker 为 Codex、Pi、OpenCode、AGY CLI 和 DSH；仅已识别的 Codex 宿主可 `create --worker agy --prompt …`。无标记手工调用、AGY 自派、`terminal --worker agy`、Pi 角色策略和显式自动批准均不支持。不会用 Gemini CLI 代替 AGY。按 `AGY_BIN`、PATH、官方默认位置解析（Windows PATH 按目录顺序检查 `.exe`、`.cmd`、`.bat`，随后回退 `%LOCALAPPDATA%/agy/bin/agy.exe`），`doctor --worker agy` 只查本机版本与 `--help`，不登录、不发模型请求。

以独立参数调用官方 [Antigravity CLI](https://antigravity.google/docs/cli/reference/) 的单次 JSON 模式，关闭 slash 扩展、使用嵌入语言服务器，不附加权限绕过。使用会话级 `--settings` 和 `{"agentMode":""}` 固定标准模式，不继承 AGY 无界面启动可能采用的 `auto` 模式，也不写入全局配置；缺少此选项时只探测，不派发任务。既有用户权限规则仍然生效；这不是受限审计模式或 OS 沙箱。AGY 无界面模式可能拒绝需批准的工具后继续完成，因此成功 JSON 只证明收到答复，不证明工具副作用或工程验收。

AGY 跑在现有 Runtime 创建的进程组或 Job Object 里；`close --session` 仍由 Runtime 清理同一范围，不借用其他会话。stdout 单独解析，只有成功退出且返回完整 JSON 才发布一轮结果；stderr、退出码和部分内容不冒充报告。通过 `output --session <handle> --turn 1` 读取，`source=agy_headless_json`。stdout 与所得结果只在本会话内部使用；现有账号/凭据不打印。AGY 不支持在同会话发送第二个提示。已传递参数和实际模型生效仍是两件事，没有证据时保持未知。

默认 CI 只用临时可执行程序检查实际 argv、cwd、stdout/stderr 分离、结果拒绝及取消；不运行真实模型，离线全绿不表示真实验收通过。原生实测需显式执行 `node scripts/agy-worker-probe.mjs --run-live <绝对 Bridge 路径> <绝对 AGY 路径> <系统临时目录下专用空目录的绝对路径> [模型]`。使用待验提交构建的 Bridge、原生已登录的 AGY CLI 和当前用户的正常配置；未指定模型时不传 `--model`，不要求单独的 API Key，也不复制或重写登录配置。受控 Codex 宿主标记只用于桥接，不启动 Codex CLI。Windows 原生管道沿用正常账户身份；如已有 Runtime 正在运行，探针会停止且不会接管它。探针为 Bridge、工作目录和进程临时文件分配自有子目录；校验随机文件内容、同一会话正常退出、关闭及工作目录未改，只输出脱敏证据。探针不是文件系统沙箱。只清理本次创建的探针目录，不修改既有登录配置，也不删除 AGY 自身正常生成的会话历史、缓存或日志。

## OpenCode 单次 Worker（#114）

核心 Worker：仅识别为 Codex 的宿主可 `create --worker opencode --prompt …`。无标记手工调用、AGY/OpenCode 宿主、终端式创建、后续输入、Hooks、Pi 角色策略和权限放宽均不支持。不会回退到其他 Worker，也不提供受限审计角色。

`doctor --worker opencode` 按 `OPENCODE_BIN`、PATH 分别检查一次 `--version` 和 `run --help`，不登录、不发推理请求。只接纳已知参数契约的稳定 v2.0.22 及以后 v2 版本，并要求帮助宣告 `--standalone` 和 `--format` 的 `json` 值。按 [官方 CLI](https://opencode.ai/docs/cli/) 与 [v2.0.22 命令定义](https://github.com/anomalyco/opencode/blob/v2.0.22/packages/cli/src/commands/commands.ts)，Bridge 在指定工作目录启动 `opencode run --standalone --format json [--model provider/model] -- <prompt>`，不接入默认共享服务，不恢复既有 OpenCode 会话；每次调用单独创建。Windows 只接受原生可执行文件或可直接解包为原生 `.exe` / Node 调用的 npm/pnpm shim，不使用 `cmd.exe` 传递提示词。正常保留本机 OpenCode 登录、配置、权限与默认模型；显式原生模型按原样传递，省略 provider 的不完整标识不会派发，未知提供者的 CLI 错误不会生成报告。尚未验证 `--effort` 或 `#variant` 的映射，显式指定时拒绝，不向下游静默传错值。未指定模型时不覆盖原生默认，无法核对的实际生效选项仍为未知。

现有 Runtime 进程组和 Job Object 负责关闭。按 [官方 JSONL 实现](https://github.com/anomalyco/opencode/blob/v2.0.22/packages/cli/src/run/noninteractive.ts) 检查 stdout：同次启动的事件和 part 要属于同一个原生会话，仅提取最终助手消息中的非空文本（丢弃先前工具步的旁白），必须有绑定最终消息的 `step_finish`（`reason=stop`），其后只接受同一消息补发的非重复文本片段；进程必须成功退出，才原子发布 `output --session <handle> --turn 1`（来源 `opencode_headless_jsonl`）。错误、缺失终态、非零退出或超限均不发布报告，包括上游漏发终止事件的情形；不查私有数据库弥补，也不把诊断内容当结果或声称工具副作用已验证。CLI 原生会话并不是可复用的 Bridge 凭证。

Windows 原生可用性探针已在 #149 记录：pnpm `opencode.cmd` 直接解包 `.exe` 后，在未设置 `OPENCODE_BIN` 时报告 `availability=available`、版本 `1.19.6`，因低于 v2.0.22 而报告 `headless=unsupported`。这只证明该平台和版本的可发现性，不是 headless 推理验收；其他平台和版本须独立取证。本次文档更新未运行真实 CLI。默认离线测试用替身覆盖启动、输出和关闭，不需要真实登录。完整原生验收需另行执行：在有授权并能限制额外写入的环境使用同一待验构建，执行 `node scripts/opencode-worker-probe.mjs --run-live <绝对 Bridge 路径> <绝对 OpenCode 路径> <系统临时目录下专用空目录的绝对路径> [provider/model]`。复用本机登录，不读取或复制凭据；原生 CLI 仍可能写其自身历史或缓存，探针不是文件系统沙箱。真实证据应包含版本、平台、原生模型传参、随机读取、来源和关闭，不以离线替身代替。

## DeepSeek Harness 单次 Worker（#151）

DSH 是第 5 个核心 Worker。已识别的 AGY 和 Codex 宿主均可 `create --worker dsh --prompt …`；未标记或 unknown 宿主拒绝。OpenCode 和 AGY 仍只允许 Codex 宿主。DSH 拒绝 `--model`、`--effort`、`--always-approve`、`--pi-policy`、终端创建和后续输入，模型及档位由 DSH profile 配置；不安装 Hooks、不改 profile、不声称实际模型或档位已验证。

[src/worker/dsh.rs](../../src/worker/dsh.rs) 按 `DSH_BIN`、PATH、平台默认安装路径解析。Windows PATH 按目录顺序查找 exe/cmd/bat，再查 `%LOCALAPPDATA%/Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd`；macOS 查 `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`，其他 Unix 查 `~/.local/bin/dsh`。`doctor --worker dsh`（亦包含在 all 中）只执行 `--version` 和 `--profile headless --help`，要求声明 `--json`，每次探测上限 5 秒，接受如 0.3.0-rc.4 的 SemVer 预发布版本，不发推理请求。

[src/session/headless.rs](../../src/session/headless.rs) 通过 `__dsh-headless` 包装，在既有进程组或 Job Object 中启动 `dsh --profile headless --json -`。独立线程写入 UTF-8 stdin 并关闭管道发送 EOF，同时有界读取 stdout（4 MiB），stderr 不作为结果。[src/session/dsh.rs](../../src/session/dsh.rs) 要求有效 UTF-8、末尾换行、先有非空 sessionId 的 session 事件且归属不变；只允许 status/text/thinking/reasoning/tool_call/tool_result 中间事件，turn_end 与 final 必须 reason.kind=completed。仅成功退出且同会话 final 含非空文本后原子发布第 1 轮，来源 `dsh_headless_jsonl`。错误、未知事件、截断、终态缺失及 final 后事件均拒绝。

离线门禁只启动临时替身，覆盖两个宿主、stdin/EOF、选项拒绝、结果及取消；不等于真实账户验收。显式原生探针：`node scripts/dsh-worker-probe.mjs --run-live <绝对 Bridge 路径> <绝对 DSH 路径> <系统临时目录下专用空目录的绝对路径>`。复用正常本机登录，校验 sample.txt 随机内容和清理，不修改凭据或全局配置；探针不是 OS 沙箱。

## 验证命令

```sh
cargo test --locked worker::
cargo test --locked session::
```
