# Worker and PTY Lifecycle

> 核心源码：[src/worker.rs](../../src/worker.rs)、[src/session.rs](../../src/session.rs)

## 职责与边界

- [src/worker.rs](../../src/worker.rs)：负责定位可执行文件（`GROK_BIN`/`CODEX_BIN`/`PI_BIN` 覆写与 `PATH` 发现）、剥离父宿主环境变量、拼装 Grok/Codex/Pi 命令行参数、探测状态目录可写性（Pi 采用仅调用模式返回 `None`，不触碰 `~/.pi/`）、识别 TUI 阻塞界面和窗口标题阶段。
- [src/session.rs](../../src/session.rs)：管理 ConPTY / Unix PTY 会话、有界 VT100 屏幕快照与增量游标流、Hook 事件状态合并、租约超时回收及 Windows Job Object / Unix 进程组级联终止。

## 关键符号与行为契约

- [src/session/registry.rs](../../src/session/registry.rs) 的 `SessionHost::stop_accepting(true)` 在同一把锁内检查准入状态和会话登记表。只有仍接收会话且登记表为空时，才会关闭准入并允许自动升级。已退出但尚未移除的会话也会阻止自动升级。
- **Windows 二进制与 `.cmd` shim 解析**（`resolve_worker_bin`、`parse_windows_node_cmd_shim`、`build_probe_command`）：
  - 当未设置 `CODEX_BIN` / `GROK_BIN` 时，Windows 按 `PATH` 目录顺位查找 `.exe` / `.cmd` / `.bat`，确保 pnpm 安装的新版 `codex.CMD` 优先于桌面端自带旧版 `codex.exe`。
  - 命中 npm/pnpm `.cmd` 包装脚本时直接解析为 `node.exe <script.js>` 离散参数启动，避免 `cmd.exe` 元字符破坏 Prompt；非 node shim 时回退 `cmd.exe /d /c`。
  - `doctor` 探活与 `create` 启动必须共用意图一致的 `build_probe_command` / `build_worker_command`。
- **Codex 参数映射与 Windows 桌面隔离修复**（`build_worker_command`、`preferred_default_desktop_wide`、`start_detached_server`、`run_windows_job_child`）：
  - `--always-approve` 默认映射 `-s workspace-write -a never`（支持自定义 `--sandbox`）；
  - `--dangerously-bypass` 独占映射 `--dangerously-bypass-approvals-and-sandbox`。
  - Windows 桌面重置与守护进程隔离：当宿主（如 Antigravity 的 `WinSta0\exebox-*` 工具 shell）在非 `Default` 的交互式桌面上拉起 `agent-bridge` 时，`start_detached_server` 与 `run_windows_job_child` 会先确认当前属于 `WinSta0` 且可打开 `Default` 桌面，然后以 `STARTUPINFOW.lpDesktop = "WinSta0\\Default"` 启动后台服务与 gated worker（非交互窗口站或打开失败时回退 `NULL`）；同时在 Windows 下探测到 `codex --help` 支持 `--no-daemon` 时自动注入 `--no-daemon`，防止新会话误连先前在 `exebox-*` 上启动的共享 Codex `app-server` 守护进程，从而根治 `mxc` 下 `0xC0000142` / `-1073741502` 崩溃。
  - 若处于非交互窗口站或旧版 Codex 不支持 `--no-daemon`，可重启用交互桌面启动的 `app-server`，或按需经授权改用 `-c windows.sandbox="unelevated"` / `--sandbox danger-full-access`。
- **TUI 输入与提交时序**（`Session::send`、`Session::enqueue_input`、`spawn_writer`，见 [src/session/io.rs](../../src/session/io.rs)）：
  - Codex 普通 `send --text` 将括号粘贴体与提交回车放进同一个 `WriterItem`：先写入并 flush `\x1b[200~<input>\x1b[201~`，再等待 `CODEX_PASTE_SUBMIT_DELAY`（200ms），最后单独写入并 flush `\r`。这样避开 Codex 0.172+ TUI 的 PasteBurst 窗口，同时避免其他输入或终端响应插入两次写入之间。
  - 队列按粘贴体与回车的总字节数一次性准入；完成、写入或 flush 失败、关闭取消时均释放完整预算，停止 writer 时也释放尚未处理的队列项预算。
  - 延迟期间每约 20ms 检查 `shutdown`；关闭会取消后续回车，不记录 writer 错误。
  - 单字节 ASCII 控制输入和所有 `write_raw` 均无后续写入，原始字节不变；Grok 仍在一次写入中发送 `\x1b[200~<input>\x1b[201~\r`。
- **Pi Agent 仅调用模式与会话级 `-e` 扩展桥接**（`ensure_pi_bridge_extension`、`worker_bin_exists_for_launch`、`pi_missing_install_hint`）：
  - `worker_state_dir(WorkerKind::Pi, _)` 返回 `None`，不读写任何用户本地 `~/.pi/` 配置或环境。
  - 若本机未安装 `pi` 且未设置有效 `PI_BIN`，`create --worker pi` 与 `doctor --worker pi` 快速失败并提示用户本机安装 Pi Agent。
  - 启动时将内嵌的 [hooks/pi/agent-bridge-pi.mjs](../../hooks/pi/agent-bridge-pi.mjs) 物化到系统临时运行时目录，并通过 `-e <path>` 按会话注入，将 Pi 原生生命周期事件转发给 `agent-bridge __hook --worker pi`。同时为每个 Pi 会话分配独占的轮次输出目录（`AGENT_BRIDGE_TURNS_DIR`，随会话 `Drop` 清理），正常 `agent_settled` 原子落盘 `turn-<N>.txt` 后再发送 `Stop` Hook；明确失败或中断分别转发为 `StopFailure` 或 `Interrupt`，供 `agent-bridge output` 按轮次完整导出（`--out <path>`）或 UTF-8 安全分页取回。
  - Windows ConPTY 下子进程自然快速退出时，`mark_exit` 须立即关闭 writer 并释放 `master` 句柄触发 `ClosePseudoConsole`，使 reader 排空剩余输出并到达 EOF；`WaitCondition::TuiIdle` 在 `process_done` 置位后即刻结束等待，避免无意义的 180 秒阻塞。
- **阻塞与标题启发式**（`blocked_reason`、`phase_from_title`）：
  - 识别 Codex / Grok 的目录信任提示、Hook 审查提示、审批弹窗及标题栏运行/空闲态。

## 单次推理档位与启动回执

`create` 与创建态 `terminal` 支持 `--effort off|minimal|low|medium|high|xhigh|max`；挂接已有会话不能改档位。仅显式指定档位时才要求 Worker 声明可用能力，不改变旧的 `--model` 或缺省调用。按次参数以离散 argv 传给 Worker，不改配置文件、不发模型请求来探测能力。

- Codex：用单次 `-c model_reasoning_effort="…"`（`off` 转 `none`）；先查本机 `--version` 和 `--help`，以已核实的稳定版 v0.100.0 和 v0.179.0 配置源码作为保守下限，后者才纳入 `max`。参数可传不等于具体模型支持该档位。
- Grok：仅使用本机 `--help` 宣告的 `--effort`（`off` 转 `none`），没有可靠证据时拒绝显式档位。
- Pi：使用 `--thinking`；保留旧的 `provider/model:档位`，相同档位不重复传，冲突在启动前拒绝。本机帮助宣告该参数后，Pi 1.10.0 已核实原生档位；更早版本以本机列出的档位为准。

`doctor` 的 `worker_capabilities` 记录本机可用性（未安装、未知、可用）、观察到的版本、独立的选项状态和支持档位。启动和查询回执 `launch.requested` 保留请求；`launch.applied` 记实际传递的原生值，包括旧 Pi 后缀；`launch.effective` 无可信 Worker 回报时为未知。不要用版本、命令行或界面回显填补生效值。

## 结果、恢复与停止

`wait` 和 `show` 的可选 `outcome` 独立于旧的等待字段。仅 PTY 启发式空闲为 `pty_idle`；结构化 Hook 区分 `turn_completed`、`turn_failed`、`turn_interrupted` 与未确认结束 `settled_unconfirmed`。明确的权限等待为 `permission_waiting`，无法确认类型的输入等待为 `input_waiting`。进程停止、非零退出、停滞和 Runtime 重启也各有结果。旧 `satisfied` 仅表示等待条件达成。完成 Hook 不是完整报告或工程验收；只有 Pi 本轮已落盘时 Wait/Show 才同时给出 `result_turn`。采纳新报告时须用此轮次读取；没有回执不能将历史 `latest` 当作当前结果。 Pi 按实际开始和结束的顺序转发生命周期事件；同会话重叠提交时不声称该轮结果可归属；观察到该轮结束后，新的串行轮次可正常取得回执。需要重试时先核对原会话并确认停止。没有可信结构化额度错误时不报告额度不足，也不切换模型。 `doctor` 的 `worker_capabilities.result` 给出 Worker 类型能提供的证据来源、完整输出通道和额度支持；它不是本次调用的回执，不能覆盖可用性或版本未知。

Pi 的 `output --out` 以首个响应锁定轮次，验证同会话、轮次和连续偏移；若来源或总长度改变，不覆盖现有报告。其他 Worker 未提供完整轮次导出时只能读取终端，不能将屏幕内容等同于完整结果。

同一任务给 `create` 自己生成的唯一 `--owner` 标签，记录 Runtime 与返回的会话句柄。丢失响应时先 `list` 对照原 owner，只在与原 Runtime 和唯一会话一致时继续；未取得确定结果不要重发创建、输入或采纳输出。对同一会话 `close --session` 后核实结束，再决定是否启动写入者。owner 标签用于关联，不是认证或跨重启的通用去重令牌。

## AGY 单次 Worker（#112）

现有五种宿主调用不变；仅已识别的 Codex 宿主可 `create --worker agy --prompt …`。无标记手工调用、AGY 自派、`terminal --worker agy`、Pi 角色策略和显式自动批准均不支持。不会用 Gemini CLI 代替 AGY。按 `AGY_BIN`、PATH、官方默认位置解析，`doctor --worker agy` 只查本机版本与 `--help`，不登录、不发模型请求。

以独立参数调用官方 [Antigravity CLI](https://antigravity.google/docs/cli/reference/) 的单次 JSON 模式，关闭 slash 扩展、使用嵌入语言服务器，不附加权限绕过。使用会话级 `--settings` 和 `{"agentMode":""}` 固定标准模式，不继承 AGY 无界面启动可能采用的 `auto` 模式，也不写入全局配置；缺少此选项时只探测，不派发任务。既有用户权限规则仍然生效；这不是受限审计模式或 OS 沙箱。AGY 无界面模式可能拒绝需批准的工具后继续完成，因此成功 JSON 只证明收到答复，不证明工具副作用或工程验收。

AGY 跑在现有 Runtime 创建的进程组或 Job Object 里；`close --session` 仍由 Runtime 清理同一范围，不借用其他会话。stdout 单独解析，只有成功退出且返回完整 JSON 才发布一轮结果；stderr、退出码和部分内容不冒充报告。通过 `output --session <handle> --turn 1` 读取，`source=agy_headless_json`。stdout 与所得结果只在本会话内部使用；现有账号/凭据不打印。AGY 不支持在同会话发送第二个提示。已传递参数和实际模型生效仍是两件事，没有证据时保持未知。

默认 CI 只用临时可执行程序检查实际 argv、cwd、stdout/stderr 分离、结果拒绝及取消；不运行真实模型，离线全绿不表示真实验收通过。原生实测需显式执行 `node scripts/agy-worker-probe.mjs --run-live <绝对 Bridge 路径> <绝对 AGY 路径> <系统临时目录下专用空目录的绝对路径> [模型]`。使用待验提交构建的 Bridge、原生已登录的 AGY CLI 和当前用户的正常配置；未指定模型时不传 `--model`，不要求单独的 API Key，也不复制或重写登录配置。受控 Codex 宿主标记只用于桥接，不启动 Codex CLI。Windows 原生管道沿用正常账户身份；如已有 Runtime 正在运行，探针会停止且不会接管它。探针为 Bridge、工作目录和进程临时文件分配自有子目录；校验随机文件内容、同一会话正常退出、关闭及工作目录未改，只输出脱敏证据。探针不是文件系统沙箱。只清理本次创建的探针目录，不修改既有登录配置，也不删除 AGY 自身正常生成的会话历史、缓存或日志。

## OpenCode 单次 Worker（#114）

候选：仅识别为 Codex 的宿主可 `create --worker opencode --prompt …`。无标记手工调用、AGY/OpenCode 宿主、终端式创建、后续输入、Hooks、Pi 角色策略和权限放宽均不支持。不会回退到其他 Worker，也不提供受限审计角色。

`doctor --worker opencode` 按 `OPENCODE_BIN`、PATH 分别检查一次 `--version` 和 `run --help`，不登录、不发推理请求。只接纳已知参数契约的稳定 v2.0.22 及以后 v2 版本，并要求帮助宣告 `--standalone` 和 `--format` 的 `json` 值。按 [官方 CLI](https://opencode.ai/docs/cli/) 与 [v2.0.22 命令定义](https://github.com/anomalyco/opencode/blob/v2.0.22/packages/cli/src/commands/commands.ts)，Bridge 在指定工作目录启动 `opencode run --standalone --format json [--model provider/model] -- <prompt>`，不接入默认共享服务，不恢复既有 OpenCode 会话；每次调用单独创建。Windows 只接受原生可执行文件或可直接解包为 Node 调用的 npm/pnpm shim，不使用 `cmd.exe` 传递提示词。正常保留本机 OpenCode 登录、配置、权限与默认模型；显式原生模型按原样传递，省略 provider 的不完整标识不会派发，未知提供者的 CLI 错误不会生成报告。尚未验证 `--effort` 或 `#variant` 的映射，显式指定时拒绝，不向下游静默传错值。未指定模型时不覆盖原生默认，无法核对的实际生效选项仍为未知。

现有 Runtime 进程组和 Job Object 负责关闭。按 [官方 JSONL 实现](https://github.com/anomalyco/opencode/blob/v2.0.22/packages/cli/src/run/noninteractive.ts) 检查 stdout：同次启动的事件和 part 要属于同一个原生会话，仅提取最终助手消息中的非空文本（丢弃先前工具步的旁白），必须有绑定最终消息的 `step_finish`（`reason=stop`），其后只接受同一消息补发的非重复文本片段；进程必须成功退出，才原子发布 `output --session <handle> --turn 1`（来源 `opencode_headless_jsonl`）。错误、缺失终态、非零退出或超限均不发布报告，包括上游漏发终止事件的情形；不查私有数据库弥补，也不把诊断内容当结果或声称工具副作用已验证。CLI 原生会话并不是可复用的 Bridge 凭证。

默认离线测试用替身覆盖启动、输出和关闭，不需要真实登录。独立原生验收尚未运行：在有授权并能限制额外写入的环境使用同一待验构建，执行 `node scripts/opencode-worker-probe.mjs --run-live <绝对 Bridge 路径> <绝对 OpenCode 路径> <系统临时目录下专用空目录的绝对路径> [provider/model]`。复用本机登录，不读取或复制凭据；原生 CLI 仍可能写其自身历史或缓存，探针不是文件系统沙箱。真实证据应包含版本、平台、原生模型传参、随机读取、来源和关闭，不以离线替身代替。

## Gemini CLI 单次 Worker（#113，待原生验收）

仅已识别的 Codex 宿主可 `create --worker gemini --prompt …`；不新增 Gemini 宿主、全局 Hook、安装目标或受限审计角色。按 `GEMINI_BIN` 或 PATH 查找独立的 `gemini`，不读 `AGY_BIN`、不回退 AGY。Windows 支持原生可执行文件和可解析为直接 Node 调用的 npm 启动脚本；不把提示词传入 `cmd.exe`。 `doctor --worker gemini` 只查询版本和帮助，不登录或调用模型。

按 [Gemini CLI 单次 JSON 合约](https://geminicli.com/docs/cli/headless/) 发送 `--prompt=<任务>`、`--output-format=json`，可选原样转发 `--model=<本机原生模型 ID>`。不传 effort 或审批选项，不覆盖 Gemini CLI 的配置；拒绝 `--always-approve` 和 `--pi-policy`。单次会话不接受 PTY 输入或恢复旧 Gemini 会话。默认沿用 CLI 自身认证、模型和权限配置，不要求另配 API Key；不可由启动参数推断实际模型或档位。

沿用 Runtime 拥有的进程组、Windows Job 和会话级报告目录。只有正常退出、stdout 为单个含非空 `response`、对象 `stats` 且无错误的 JSON 才发布 `source=gemini_headless_json`。stderr、登录提示、限额和失败不作为答复；尚未退出的登录等待可用 `close --session` 取消，不自动换模型或重试。使用 `wait --for exit` 确认成功，再用 `output --turn 1` 读取。退出和完整报告是不同证据。

默认 launcher 用临时子进程验证，不消耗额度。真实探针需显式运行：

```text
node scripts/gemini-worker-probe.mjs --run-live <绝对 Bridge 路径> <绝对 Gemini 路径> <系统临时目录下专用空目录的绝对路径> [模型]
```

用同一待验提交，复用已配置的原生 Gemini CLI。探针借助合成 Codex 标记运行真实 Bridge，不调用 Codex CLI，校验随机内容、未改工作区、退出、关闭和清理；它不是 OS 沙箱，不隔离 CLI 自己的会话、历史、缓存或日志。Windows 若已有 Runtime，不接管它；和 AGY 探针相同，可用独立子进程管道标识避开现有实例，不更改真实用户身份或凭据。实际报告请记录平台、CLI 版本、已知和未知参数及清理结果，不记录凭据。

## Cursor Agent 单次 Worker（#115）

候选：只接受已识别的 Codex 宿主 `create --worker cursor-agent --prompt …`。不开放 Cursor 宿主、无标记调用、AGY 派发、交互终端创建、后续输入、Hooks、受限审计角色或权限覆盖。

使用已安装的 [Cursor Agent CLI](https://cursor.com/cli)，按 `CURSOR_AGENT_BIN` 与 PATH 中的 `cursor-agent` 解析；通用名 `agent` 需经 `CURSOR_AGENT_BIN` 明确选择，不尝试编辑器启动入口 `cursor`。`doctor --worker cursor-agent` 只查本机 `--version` 和 `--help`，要求 CLI 的日期及修订版本（如 `2026.10.22-27dcf5f`）和明确的 `--print`、`--output-format` JSON 能力；`--model` 以实际帮助为准。仅改变该子进程的工作目录及明确指定的模型 ID，保留原生登录、配置和审批策略；不加 `--force`、`--trust`、续跑、后台或云代理参数。无单次 `--effort` 映射，显式指定时直接拒绝。已传递不等于实际生效。

按 [Cursor 支持说明](https://forum.cursor.com/t/cursor-cli-on-windows-official-way-to-run-headless-without-powershell-wrapper/179972) 的 JSON 模式，Bridge 以离散 argv 启动 `agent --print --output-format json [--model <native-id>] -- <prompt>`，stdout 必须只含一个结构化成功结果：`type=result`、`subtype=success`、`is_error=false`、非空原生会话 ID 和文本，并且进程成功退出。未观察到完整结果（例如审批或登录等待）、错误、非零退出、超限和取消不发布报告；不推断审批状态、模型或实际副作用。结果按 Bridge 会话原子写入，通过 `output --session <handle> --turn 1` 读取（来源 `cursor_agent_headless_json`）。现有 Runtime 进程组或 Job Object 负责停止本次拥有的进程。

Windows 原生发行版有 PowerShell 包装入口，但供应商尚未文档化稳定的直接启动路径；本候选只接受原生可执行文件或可解包为直接 Node 调用的 npm/pnpm shim，不把提示词交给通用 shell。遇到原生包装脚本或缺少安全入口时只报告阻塞，不安装、不切 WSL、不改用户配置。macOS/Linux 和 Windows 的真实账户验收均未运行。默认离线覆盖用替身；经授权、确认可限制额外写入后，使用待验二进制和当前原生登录执行 `node scripts/cursor-agent-worker-probe.mjs --run-live <绝对 Bridge 路径> <绝对 Cursor Agent 路径> <系统临时目录下专用空目录的绝对路径> [模型]`。记录真实版本/平台、请求与传递参数、随机文件读取、无越界写入和本次关闭；探针不修改登录配置，不替代 OS 隔离。

## 验证命令

```sh
cargo test --locked worker::
cargo test --locked session::
```

## Kimi Code CLI 单次 Worker 候选（#117）

仅已识别的 Codex 宿主可以 `create --worker kimi --prompt …`；无标记客户端、AGY、自派、PTY、第二轮输入、Pi 策略、自动批准、权限绕过及显式 `--effort` 均不支持。通过 `KIMI_BIN` 或 PATH 发现本机独立 `kimi`，Windows 仅执行原生二进制或可直接解包的 Node shim。 `doctor --worker kimi` 仅查看版本和 ACP stdio 帮助，不登录、不发模型请求。受支持候选是稳定 2.x 且不低于 2.10.1；原生初始化再次核对 ACP v1 与 `Kimi Code CLI` 标识。不回退到已归档的 Python CLI。官方当前 [`kimi -p` 文档](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-command.html) 说明无交互模式自动允许常规文件和 Shell 操作；Bridge 不走 `-p`、旧版 `--print`、`--afk` 或 `--wire`。

Bridge 启动独占 [`kimi acp` stdio 进程](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-acp.html)，遵循 [2.10.1 发布实现](https://github.com/MoonshotAI/kimi-code/blob/a0315bcad0ffa29985da02296cf2f2f53a1a45b4/packages/acp-server/src/server.ts)。请求创建新会话，以真正 cwd 和 JSON 文本块传入多行 Unicode，只发送一个普通文本提示，拒绝以 `/` 开头的原生命令入口。不载入旧会话、不启动共享服务、不提供文件系统、终端或附加 MCP 能力。仅接受原生 `default`（手工审批）或 `plan`（只读规划）作为初始模式，不把 `auto`、`yolo` 或未知模式改写为其他模式后继续。既有原生目录、规则与账户配置不改；收到本轮权限请求保持等待并显示固定提示，不回复许可，可 `close --session` 取消同一进程树。手工模式不是沙箱，原生已有规则仍可能允许操作。

不指定模型则沿用原生设置。显式模型 ID 必须在同一新会话的 ACP 模型列表中，并经 `session/set_config_option` 确认后才发提示。Bridge 启动回执此时只记 `launch.requested`，不能把早期启动登记当作本机已应用或模型实际生效证据。只捕获同一会话、本次请求返回前的 ACP `agent_message_chunk` 文本，忽略明确的进度通知；原生不总是为片段附带消息 ID，不能把这当成只含最终助手消息的证明；需要匹配请求的 `end_turn`、非空文本、原生会话关闭回执和子进程正常退出，才发布 `output --turn 1`（来源 `kimi_acp`）。RPC 错误、权限请求、拒绝、中断、截断或错误会话不发布结果；丢弃原始供应商诊断。

默认离线测试使用临时 CLI 替身，不消耗额度。真实探针仅由操作者显式执行：`node scripts/kimi-worker-probe.mjs --run-live <绝对 Bridge 路径> <绝对 Kimi 路径> <系统临时目录下专用空目录的绝对路径> [模型]`。需要专用边界内的已配置原生认证；不可复制登录数据，也不可改写用户真实配置。实际验证时请核对随机文件内容、无越界修改、进程和同一 Bridge 会话正常关闭，再记录提交号、版本、平台及脱敏证据。未实测不标为通过。
