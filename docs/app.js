(() => {
  const ROUTES = [
    {
      "id": "agy-codex",
      "label": "AGY → Codex",
      "supNode": "sup-agy",
      "wrkNode": "wrk-codex",
      "badge": "Interactive PTY · hooks.json",
      "tags": [
        "Host: AGY",
        "Worker: Codex",
        "Multi-turn PTY"
      ],
      "cmd": "agent-bridge create --worker codex --cwd /path/to/repo --owner \"task-agy-codex\" --prompt \"Review the release changes\"\nagent-bridge wait --session <session> --for tui-idle\nagent-bridge read --session <session> --cursor 0 --limit 4096",
      "descKey": "route_agy_codex"
    },
    {
      "id": "agy-pi",
      "label": "AGY → Pi",
      "supNode": "sup-agy",
      "wrkNode": "wrk-pi",
      "badge": "Interactive PTY · private extension",
      "tags": [
        "Host: AGY",
        "Worker: Pi",
        "Multi-turn PTY"
      ],
      "cmd": "agent-bridge create --worker pi --cwd /path/to/repo --owner \"task-agy-pi\" --prompt \"Review the release changes\"\nagent-bridge wait --session <session> --for tui-idle\nagent-bridge output --session <session> --turn latest",
      "descKey": "route_agy_pi"
    },
    {
      "id": "agy-dsh",
      "label": "AGY → DSH",
      "supNode": "sup-agy",
      "wrkNode": "wrk-dsh",
      "badge": "Headless JSONL · UTF-8 stdin",
      "tags": [
        "Host: AGY",
        "Worker: DSH",
        "One-shot · nonempty prompt"
      ],
      "cmd": "agent-bridge create --worker dsh --cwd /path/to/repo --owner \"task-agy-dsh\" --prompt \"Review the release changes\"\nagent-bridge wait --session <session> --for exit\nagent-bridge output --session <session> --turn 1",
      "descKey": "route_agy_dsh"
    },
    {
      "id": "codex-pi",
      "label": "Codex → Pi",
      "supNode": "sup-codex",
      "wrkNode": "wrk-pi",
      "badge": "Interactive PTY · private extension",
      "tags": [
        "Host: Codex",
        "Worker: Pi",
        "Multi-turn PTY"
      ],
      "cmd": "agent-bridge create --worker pi --cwd /path/to/repo --owner \"task-codex-pi\" --prompt \"Review the release changes\"\nagent-bridge wait --session <session> --for tui-idle\nagent-bridge output --session <session> --turn latest",
      "descKey": "route_codex_pi"
    },
    {
      "id": "codex-opencode",
      "label": "Codex → OpenCode",
      "supNode": "sup-codex",
      "wrkNode": "wrk-opencode",
      "badge": "Headless JSONL · --standalone",
      "tags": [
        "Host: Codex",
        "Worker: OpenCode",
        "One-shot · nonempty prompt"
      ],
      "cmd": "agent-bridge create --worker opencode --cwd /path/to/repo --owner \"task-codex-opencode\" --prompt \"Review the release changes\"\nagent-bridge wait --session <session> --for exit\nagent-bridge output --session <session> --turn 1",
      "descKey": "route_codex_opencode"
    },
    {
      "id": "codex-agy",
      "label": "Codex → AGY",
      "supNode": "sup-codex",
      "wrkNode": "wrk-agy",
      "badge": "Headless JSON · session settings",
      "tags": [
        "Host: Codex",
        "Worker: AGY",
        "One-shot · nonempty prompt"
      ],
      "cmd": "agent-bridge create --worker agy --cwd /path/to/repo --owner \"task-codex-agy\" --prompt \"Review the release changes\"\nagent-bridge wait --session <session> --for exit\nagent-bridge output --session <session> --turn 1",
      "descKey": "route_codex_agy"
    },
    {
      "id": "codex-dsh",
      "label": "Codex → DSH",
      "supNode": "sup-codex",
      "wrkNode": "wrk-dsh",
      "badge": "Headless JSONL · UTF-8 stdin",
      "tags": [
        "Host: Codex",
        "Worker: DSH",
        "One-shot · nonempty prompt"
      ],
      "cmd": "agent-bridge create --worker dsh --cwd /path/to/repo --owner \"task-codex-dsh\" --prompt \"Review the release changes\"\nagent-bridge wait --session <session> --for exit\nagent-bridge output --session <session> --turn 1",
      "descKey": "route_codex_dsh"
    }
  ];

  const INSTALL_SNIPPETS = {
    pnpm: `pnpm add -g agent-bridge-rs@latest\nagent-bridge install\nagent-bridge doctor --worker all`,
    npm: `npm install -g @asural/agent-bridge@latest\nagent-bridge install\nagent-bridge doctor --worker all`,
    cargo: `git clone https://github.com/luodaoyi/agent-bridge-rs.git\ncd agent-bridge-rs && cargo build --release\n./target/release/agent-bridge install`,
    prompt: `Install agent-bridge-rs@latest globally, run \`agent-bridge install\`, and verify with \`agent-bridge doctor --worker all\`.`
  };

  const I18N = {
    "zh-CN": {
      "title": "agent-bridge v0.14.0 — 本地 Rust PTY + Headless 多 Agent 运行时",
      "nav_features": "核心优势",
      "nav_matrix": "调度矩阵",
      "nav_webui": "界面预览",
      "nav_compare": "竞品对比",
      "nav_install": "快速安装",
      "nav_faq": "常见问题",
      "hero_badge": "v0.14.0 · Rust 单二进制 · 2 宿主 · 5 核心 Worker",
      "hero_h1_pre": "一个本地 Rust 运行时",
      "hero_h1_grad": "让所有 AI 编程 Agent 协同作战",
      "hero_sub": "由 Antigravity (AGY) 或 Codex 调度 Codex、Pi、OpenCode、AGY 与 DSH。7 条受支持路由，统一管理持久化 PTY 与单次 Headless JSON/JSONL，内置 15 种语言 WebUI。",
      "cta_start": "30 秒安装",
      "cta_github": "GitHub 仓库",
      "copy": "复制",
      "copied": "已复制",
      "pillars_title": "为什么开发者选择 agent-bridge",
      "pillars_sub": "拒绝脆弱脚本拼凑与云端中继，用原生系统级工程能力把多 Agent 协同做到稳定可控。",
      "p1_t": "单一 Rust 运行时",
      "p1_d": "预编译二进制覆盖 Windows / macOS / Linux（x64 与 arm64），内嵌 WebUI；Worker 使用各自本地 CLI。",
      "p2_t": "持久化 PTY + Headless",
      "p2_d": "Codex/Pi 支持多轮 PTY 与人工接管；OpenCode/AGY/DSH 采用单次 Headless JSON/JSONL，正常完成后按轮取回结果。",
      "p3_t": "2 宿主 × 5 核心 Worker",
      "p3_d": "AGY → Codex/Pi/DSH；Codex → Pi/OpenCode/AGY/DSH。共 7 条路由，Pi 不读取或修改 ~/.pi/。",
      "p4_t": "Windows 实战级深度加固",
      "p4_d": "ConPTY、Job Object 与 WinSta0\\Default 加固；解包原生、Node 和 Electron shim，Headless Worker 不回退 cmd.exe。",
      "matrix_title": "交互式 2×5 调度矩阵",
      "matrix_sub": "2 个宿主、5 个核心 Worker、7 条受支持路由。点击节点或路由查看 PTY 与 Headless 的实际调用方式。",
      "route_agy_codex": "AGY 规划与审查，Codex 在指定工作目录中执行交互式 PTY 任务。等待 tui-idle 后用 read 读取终端输出；支持 send 与人工接管。",
      "route_agy_pi": "AGY 调度 Pi 的交互式 PTY；私有 -e 扩展桥接事件，不读取或写入 ~/.pi/。等待 tui-idle 后按轮读取结果。",
      "route_codex_pi": "Codex 调度 Pi 交互式 PTY，可透传原生 --model 参数。等待 tui-idle 后按轮取回答复，支持后续输入。",
      "loop_title": "工程闭环：Plan → PTY / Headless → Gate → Challenge",
      "loop_sub": "宿主掌握规划与验收。PTY 支持多轮返修；Headless 每次以非空提示词启动，完成后读取结果。",
      "webui_title": "WebUI 控制台与原生桌面终端预览",
      "webui_sub": "内置 Tabler + xterm.js 看板（支持 15 种语言含 RTL）与 eframe/egui 原生桌面终端，关闭视图绝不终止后台 Worker。",
      "btn_dark": "🌙 深色主题",
      "btn_light": "☀️ 浅色主题",
      "btn_reset_demo": "↺ 重置演示数据",
      "btn_open_tab": "↗ 新窗口打开",
      "webui_live_hint": "真实 agent-bridge WebUI (React + Tabler + xterm.js)",
      "hardening_title": "Windows 与跨平台核心工程加固",
      "hardening_sub": "每一项防御都来自真实线上踩坑复盘与自动化回归测试守卫。",
      "arch_title": "系统架构总览",
      "arch_sub": "本地 Named Pipe / Unix Socket IPC 优先，受限环境自动切换带 Token 校验的回环 HTTP Hook 通道。",
      "cmp_title": "开源项目能力对比",
      "cmp_sub": "功能依据各项目链接文档整理；星数随时变化，此处不显示排名。",
      "th_proj": "项目",
      "th_star": "★ Star",
      "th_stack": "技术栈",
      "th_scope": "调度范围",
      "th_exec": "执行模型",
      "th_ui": "实时 UI / 接管",
      "th_win": "Windows 加固",
      "install_title": "立即开始使用",
      "install_sub": "支持 pnpm、npm 全局安装、Cargo 源码编译，或直接让你的 AI Agent 自动安装。",
      "tab_prompt": "AI 一句话安装",
      "faq_title": "常见问题 (FAQ)",
      "q1": "v0.14.0 支持哪些宿主与 Worker？",
      "a1": "仅支持 AGY 与 Codex 两个宿主。AGY 可调度 Codex、Pi、DSH；Codex 可调度 Pi、OpenCode、AGY、DSH。5 个核心 Worker 共 7 条路由，Codex 宿主不能创建 Codex Worker。",
      "q2": "安装会覆盖现有配置吗？",
      "a2": "Codex hooks.json 采用无损合并并保留第三方 Hook；Pi 使用私有运行目录中的 -e 扩展，不读取或修改 ~/.pi/。Worker 仍使用各自的本地 CLI 与授权。",
      "q3": "关闭视图会结束任务或续租吗？",
      "a3": "关闭 WebUI 或 egui 只分离视图，不主动终止任务。只读查看不刷新宿主租约；租约为 600 秒，孤儿宽限为 1800 秒。主动终止请使用 close 或 close-client。",
      "q4": "如何读取 Headless 结果，能继续输入吗？",
      "a4": "OpenCode、AGY、DSH 仅支持非空提示词的单次调用。先 wait --for exit，确认正常退出且输出完整成功，再 output --turn 1；不支持 send、PTY 创建或交互式接管。实际模型与档位未知。",
      "footer_note": "MIT 开源协议 · 100% 本地优先 · 零遥测",
      "route_agy_dsh": "AGY 通过 DSH headless profile 单次调用，以 UTF-8 stdin 传提示词并以 EOF 结束。正常退出且完整 final（completed）后读取第 1 轮；模型与档位由 profile 配置。",
      "route_codex_opencode": "仅 Codex 宿主可单次调用 opencode run --standalone，必须提供非空提示词。正常退出且 JSONL 完整终态后读取第 1 轮；不支持后续输入或 PTY。",
      "route_codex_agy": "仅 Codex 宿主可单次调用 AGY CLI，必须提供非空提示词。正常退出且完整成功 JSON 信封后读取第 1 轮；实际模型与档位未知。",
      "route_codex_dsh": "Codex 调度 DSH 单次 Headless JSONL。正常退出且同会话 final（completed）完整后读取第 1 轮；不接受模型、档位、自动批准或终端创建。",
      "terminal_pty": "# PTY：创建 → 等待 tui-idle → send",
      "terminal_headless": "# Headless：等待正常退出与完整结果",
      "terminal_result": "# 成功完成后读取第 1 轮；不支持后续输入",
      "terminal_continue": "# 等待交互提示符后继续输入",
      "terminal_views": "# 可分离的本地视图不会续租",
      "cmp_self_scope": "2 宿主 × 5 Worker（AGY/Codex → Codex/Pi/OpenCode/AGY/DSH）",
      "cmp_self_exec": "持久化 PTY + Headless JSON/JSONL"
    },
    "en": {
      "title": "agent-bridge v0.14.0 — Local Rust PTY + Headless Multi-Agent Runtime",
      "nav_features": "Highlights",
      "nav_matrix": "2×5 Matrix",
      "nav_webui": "WebUI",
      "nav_compare": "Comparison",
      "nav_install": "Quick Start",
      "nav_faq": "FAQ",
      "hero_badge": "v0.14.0 · One Rust Binary · 2 Hosts · 5 Core Workers",
      "hero_h1_pre": "One Local Rust Runtime",
      "hero_h1_grad": "Every Agent in Sync",
      "hero_sub": "Dispatch Codex, Pi, OpenCode, AGY, and DSH from Antigravity (AGY) or Codex. Seven supported routes combine persistent PTY sessions with one-shot Headless JSON/JSONL and a 15-locale WebUI.",
      "cta_start": "30s Quick Start",
      "cta_github": "View on GitHub",
      "copy": "Copy",
      "copied": "Copied",
      "pillars_title": "Why Developers Choose agent-bridge",
      "pillars_sub": "Built as a single native systems binary — no Python venvs, no Node daemons, no cloud relays.",
      "p1_t": "One Rust Runtime",
      "p1_d": "Prebuilt for Windows, macOS, and Linux (x64 & arm64), with an embedded WebUI. Workers use their own local CLIs.",
      "p2_t": "Persistent PTY + Headless",
      "p2_d": "Codex/Pi support multi-turn PTY sessions and human takeover. OpenCode/AGY/DSH run once via Headless JSON/JSONL with completed-turn output.",
      "p3_t": "2 Hosts × 5 Core Workers",
      "p3_d": "AGY → Codex/Pi/DSH; Codex → Pi/OpenCode/AGY/DSH. Seven routes; zero reads or writes to ~/.pi/.",
      "p4_t": "Battle-Tested Windows Hardening",
      "p4_d": "ConPTY, Job Object, and WinSta0\\Default safeguards; native, Node, and Electron shim unwrapping with no cmd.exe fallback for headless workers.",
      "matrix_title": "Interactive 2×5 Dispatch Matrix",
      "matrix_sub": "Two hosts, five core workers, seven supported routes. Select a node or route to inspect its PTY or Headless workflow.",
      "route_agy_codex": "AGY plans and reviews while Codex runs an interactive PTY in the selected working directory. Wait for tui-idle, then read terminal output; send and human takeover are supported.",
      "route_agy_pi": "AGY dispatches an interactive Pi PTY through a private -e extension without reading or writing ~/.pi/. Wait for tui-idle, then retrieve the completed turn.",
      "route_codex_pi": "Codex dispatches an interactive Pi PTY with optional native --model passthrough. Wait for tui-idle, retrieve the completed turn, and send follow-up input as needed.",
      "loop_title": "Engineering Loop: Plan → PTY / Headless → Gate → Challenge",
      "loop_sub": "Hosts own planning and verification. PTY sessions support follow-up turns; each Headless task starts with a nonempty prompt and yields a completed result.",
      "webui_title": "Embedded WebUI & Native Desktop Takeover",
      "webui_sub": "Tabler + xterm.js console (15 locales + RTL) and detachable eframe/egui terminal — closing views never kills running workers.",
      "btn_dark": "🌙 Dark Theme",
      "btn_light": "☀️ Light Theme",
      "btn_reset_demo": "↺ Reset Demo",
      "btn_open_tab": "↗ Open Fullscreen",
      "webui_live_hint": "Real agent-bridge WebUI (React + Tabler + xterm.js)",
      "hardening_title": "OS & Windows Engineering Hardening",
      "hardening_sub": "Every safeguard is backed by real-world postmortems and automated regression guards.",
      "arch_title": "Architecture Overview",
      "arch_sub": "Prefers local IPC (Named Pipe / Unix Socket) with automatic authenticated loopback HTTP fallback.",
      "cmp_title": "Open-Source Project Comparison",
      "cmp_sub": "Capabilities summarized from linked project documentation. Changing star counts and rankings are omitted.",
      "th_proj": "Project",
      "th_star": "★ Stars",
      "th_stack": "Stack",
      "th_scope": "Routing Scope",
      "th_exec": "Execution Model",
      "th_ui": "Live UI / Takeover",
      "th_win": "Windows Hardening",
      "install_title": "Get Started in 30 Seconds",
      "install_sub": "Install globally via pnpm or npm, build with Cargo, or let your AI agent install it for you.",
      "tab_prompt": "AI Prompt",
      "faq_title": "Frequently Asked Questions",
      "q1": "Which hosts and workers does v0.14.0 support?",
      "a1": "Two hosts: AGY dispatches Codex, Pi, and DSH; Codex dispatches Pi, OpenCode, AGY, and DSH. Five core workers, seven routes. A Codex host cannot create a Codex worker.",
      "q2": "Does installation overwrite existing configuration?",
      "a2": "Codex hooks.json is merged without replacing third-party hooks. Pi uses a private runtime -e extension without reading or writing ~/.pi/. Each worker still uses its own local CLI and authorization.",
      "q3": "Does closing a view stop tasks or renew the lease?",
      "a3": "Closing WebUI or egui only detaches the view. Read-only observation does not refresh the host lease: 600 seconds with an 1800-second orphan grace period. Use close or close-client to stop tasks explicitly.",
      "q4": "How do I read Headless results, and can I send more input?",
      "a4": "OpenCode, AGY, and DSH accept one-shot nonempty prompts. Use wait --for exit, verify normal exit and complete successful output, then output --turn 1. No send, PTY creation, or interactive takeover. Actual model and tier are unknown.",
      "footer_note": "MIT License · 100% Local-First · Zero Telemetry",
      "route_agy_dsh": "AGY invokes DSH once through its headless profile, passing UTF-8 stdin followed by EOF. Read turn 1 only after normal exit and a complete final (completed); the profile sets the model and tier.",
      "route_codex_opencode": "Only a Codex host can invoke opencode run --standalone with a nonempty prompt. Read turn 1 after normal exit and a complete terminal JSONL event; no follow-up input or PTY.",
      "route_codex_agy": "Only a Codex host can invoke AGY CLI once with a nonempty prompt. Read turn 1 after normal exit and a complete successful JSON envelope; actual model and tier remain unknown.",
      "route_codex_dsh": "Codex dispatches one-shot DSH Headless JSONL. Read turn 1 after normal exit and a complete same-session final (completed); no model, tier, auto-approval, or terminal options.",
      "terminal_pty": "# PTY: create → wait tui-idle → send",
      "terminal_headless": "# Headless: wait for normal exit and complete output",
      "terminal_result": "# Read turn 1 after success; no follow-up input",
      "terminal_continue": "# Wait for the interactive prompt, then continue",
      "terminal_views": "# Detachable local views do not renew the lease",
      "cmp_self_scope": "2 Hosts × 5 Workers (AGY/Codex → Codex/Pi/OpenCode/AGY/DSH)",
      "cmp_self_exec": "Persistent PTY + Headless JSON/JSONL"
    },
    "zh-TW": {
      "title": "agent-bridge v0.14.0 — 本地 Rust PTY + Headless 多 Agent 執行環境",
      "nav_features": "核心優勢",
      "nav_matrix": "調度矩陣",
      "nav_webui": "介面預覽",
      "nav_compare": "競品對比",
      "nav_install": "快速安裝",
      "nav_faq": "常見問題",
      "hero_badge": "v0.14.0 · Rust 單一執行檔 · 2 宿主 · 5 核心 Worker",
      "hero_h1_pre": "一個本地 Rust 執行環境",
      "hero_h1_grad": "讓所有 AI 編程 Agent 協同作戰",
      "hero_sub": "由 Antigravity (AGY) 或 Codex 調度 Codex、Pi、OpenCode、AGY 與 DSH。7 條支援路由，統一管理持久化 PTY 與單次 Headless JSON/JSONL，內建 15 種語言 WebUI。",
      "cta_start": "30 秒安裝",
      "cta_github": "GitHub 倉庫",
      "copy": "複製",
      "copied": "已複製",
      "pillars_title": "為什麼開發者選擇 agent-bridge",
      "pillars_sub": "拒絕脆弱腳本拼湊與雲端中繼，以原生系統級工程能力讓多 Agent 協同穩定可控。",
      "p1_t": "單一 Rust 執行環境",
      "p1_d": "預編譯執行檔涵蓋 Windows / macOS / Linux（x64 與 arm64），內嵌 WebUI；Worker 使用各自本地 CLI。",
      "p2_t": "持久化 PTY + Headless",
      "p2_d": "Codex/Pi 支援多輪 PTY 與人工接管；OpenCode/AGY/DSH 採用單次 Headless JSON/JSONL，正常完成後按輪取回結果。",
      "p3_t": "2 宿主 × 5 核心 Worker",
      "p3_d": "AGY → Codex/Pi/DSH；Codex → Pi/OpenCode/AGY/DSH。共 7 條路由，不讀取或修改 ~/.pi/。",
      "p4_t": "Windows 實戰級深度加固",
      "p4_d": "ConPTY、Job Object 與 WinSta0\\Default 加固；解包原生、Node 與 Electron shim，Headless Worker 不回退 cmd.exe。",
      "matrix_title": "互動式 2×5 調度矩陣",
      "matrix_sub": "2 個宿主、5 個核心 Worker、7 條支援路由。點選節點或路由查看 PTY 與 Headless 的呼叫方式。",
      "route_agy_codex": "AGY 規劃與審查，Codex 在指定目錄執行互動式 PTY。等待 tui-idle 後以 read 讀取輸出，支援 send 與人工接管。",
      "route_agy_pi": "AGY 透過私有 -e 擴充呼叫 Pi PTY，不讀寫 ~/.pi/。等待 tui-idle 後按輪讀取結果。",
      "route_codex_pi": "Codex 呼叫 Pi 互動式 PTY，可透傳原生 --model。等待 tui-idle 後按輪讀取答覆，支援後續輸入。",
      "loop_title": "工程閉環：Plan → PTY / Headless → Gate → Challenge",
      "loop_sub": "宿主負責規劃與驗收。PTY 支援多輪修正；Headless 每次以非空提示詞啟動，完成後讀取結果。",
      "webui_title": "WebUI 控制台與原生桌面終端預覽",
      "webui_sub": "內建 Tabler + xterm.js 看板（支援 15 種語言含 RTL）與 eframe/egui 原生桌面終端，關閉視圖絕不終止背景 Worker。",
      "btn_dark": "🌙 深色主題",
      "btn_light": "☀️ 淺色主題",
      "btn_reset_demo": "↺ 重置演示資料",
      "btn_open_tab": "↗ 新視窗開啟",
      "webui_live_hint": "真實 agent-bridge WebUI (React + Tabler + xterm.js)",
      "hardening_title": "Windows 與跨平台核心工程加固",
      "hardening_sub": "每項防禦皆來自真實踩坑復盤與自動化回歸測試守衛。",
      "arch_title": "系統架構總覽",
      "arch_sub": "本地 IPC 優先，受限環境自動切換帶 Token 校驗的迴圈 HTTP Hook 通道。",
      "cmp_title": "開源專案能力比較",
      "cmp_sub": "功能依各專案連結文件整理；星數隨時變動，此處不顯示排名。",
      "th_proj": "專案",
      "th_star": "★ Star",
      "th_stack": "技術棧",
      "th_scope": "調度範圍",
      "th_exec": "執行模型",
      "th_ui": "即時 UI / 接管",
      "th_win": "Windows 加固",
      "install_title": "立即開始使用",
      "install_sub": "支援 pnpm、npm 全域安裝、Cargo 源碼編譯，或直接讓 AI Agent 自動安裝。",
      "tab_prompt": "AI 一句話安裝",
      "faq_title": "常見問題 (FAQ)",
      "q1": "v0.14.0 支援哪些宿主與 Worker？",
      "a1": "僅支援 AGY 與 Codex。AGY 可調度 Codex、Pi、DSH；Codex 可調度 Pi、OpenCode、AGY、DSH。5 個核心 Worker 共 7 條路由，Codex 宿主不能建立 Codex Worker。",
      "q2": "安裝會覆蓋既有設定嗎？",
      "a2": "Codex hooks.json 採無損合併並保留第三方 Hook；Pi 使用私有目錄 -e 擴充，不讀取或修改 ~/.pi/。各 Worker 仍使用自己的本地 CLI 與授權。",
      "q3": "關閉視圖會結束任務或續租嗎？",
      "a3": "關閉 WebUI 或 egui 僅分離視圖，不主動終止任務。唯讀查看不刷新宿主租約；租約為 600 秒，孤兒寬限為 1800 秒。終止請使用 close 或 close-client。",
      "q4": "如何讀取 Headless 結果，能繼續輸入嗎？",
      "a4": "OpenCode、AGY、DSH 僅支援非空提示詞的單次呼叫。先 wait --for exit，確認正常退出且輸出完整成功，再 output --turn 1；不支援 send、PTY 建立或互動接管。實際模型與檔位未知。",
      "footer_note": "MIT 開源授權 · 100% 本地優先 · 零遙測",
      "route_agy_dsh": "AGY 以 headless profile 單次呼叫 DSH，透過 UTF-8 stdin 與 EOF 傳入提示詞。正常退出且 final（completed）完整後讀取第 1 輪；模型與檔位由 profile 設定。",
      "route_codex_opencode": "僅 Codex 宿主可單次呼叫 opencode run --standalone，提示詞不可為空。正常退出且 JSONL 終態完整後讀取第 1 輪；不支援後續輸入或 PTY。",
      "route_codex_agy": "僅 Codex 宿主可單次呼叫 AGY CLI，提示詞不可為空。正常退出且成功 JSON 信封完整後讀取第 1 輪；實際模型與檔位未知。",
      "route_codex_dsh": "Codex 單次呼叫 DSH Headless JSONL。正常退出且同會話 final（completed）完整後讀取第 1 輪；不接受模型、檔位、自動批准或終端選項。",
      "terminal_pty": "# PTY：建立 → 等待 tui-idle → send",
      "terminal_headless": "# Headless：等待正常退出與完整結果",
      "terminal_result": "# 成功完成後讀取第 1 輪；不支援後續輸入",
      "terminal_continue": "# 等待互動提示符後繼續輸入",
      "terminal_views": "# 可分離的本地視圖不會續租",
      "cmp_self_scope": "2 宿主 × 5 Worker（AGY/Codex → Codex/Pi/OpenCode/AGY/DSH）",
      "cmp_self_exec": "持久化 PTY + Headless JSON/JSONL"
    },
    "ja": {
      "title": "agent-bridge v0.14.0 — ローカル Rust PTY + Headless 実行基盤",
      "nav_features": "特長",
      "nav_matrix": "2×5 マトリクス",
      "nav_webui": "WebUI",
      "nav_compare": "競合比較",
      "nav_install": "導入",
      "nav_faq": "FAQ",
      "hero_badge": "v0.14.0 · Rust 単一バイナリ · 2 ホスト · 5 ワーカー",
      "hero_h1_pre": "単一のローカル Rust 実行基盤",
      "hero_h1_grad": "すべての AI コーディングエージェントを連携",
      "hero_sub": "Antigravity (AGY) または Codex から Codex・Pi・OpenCode・AGY・DSH を呼び出します。7 本の対応ルートで永続 PTY と単発 Headless JSON/JSONL を管理。15 言語の WebUI を内蔵。",
      "cta_start": "30秒で開始",
      "cta_github": "GitHub",
      "copy": "コピー",
      "copied": "コピー完了",
      "pillars_title": "agent-bridge が選ばれる理由",
      "pillars_sub": "Python 環境や Node 常駐サーバーは不要。単一 Rust バイナリで堅牢なマルチエージェント協調を実現。",
      "p1_t": "単一 Rust ランタイム",
      "p1_d": "Windows / macOS / Linux（x64・arm64）向けバイナリに WebUI を内蔵。各ワーカーはローカル CLI を利用します。",
      "p2_t": "永続 PTY + Headless",
      "p2_d": "Codex/Pi は複数ターンの PTY と人による介入に対応。OpenCode/AGY/DSH は単発 Headless JSON/JSONL で実行し、正常完了後に結果を取得します。",
      "p3_t": "2 ホスト × 5 コアワーカー",
      "p3_d": "AGY → Codex/Pi/DSH、Codex → Pi/OpenCode/AGY/DSH の 7 ルート。~/.pi/ は読み書きしません。",
      "p4_t": "Windows 徹底強化",
      "p4_d": "ConPTY、Job Object、WinSta0\\Default を強化。ネイティブ・Node・Electron shim を展開し、Headless では cmd.exe にフォールバックしません。",
      "matrix_title": "インタラクティブ 2×5 マトリクス",
      "matrix_sub": "2 ホスト、5 ワーカー、7 対応ルート。ノードやルートを選び、PTY / Headless の呼び出し方法を確認できます。",
      "route_agy_codex": "AGY が計画とレビューを担当し、Codex が指定ディレクトリの対話型 PTY で実行します。tui-idle を待ち read で出力を取得。send と手動介入に対応します。",
      "route_agy_pi": "AGY が専用 -e 拡張で Pi PTY を呼び出します。~/.pi/ の読み書きはありません。tui-idle 後に完了ターンを取得します。",
      "route_codex_pi": "Codex が Pi 対話型 PTY を呼び出し、ネイティブ --model を転送できます。tui-idle 後に結果を取得し、追加入力も可能です。",
      "loop_title": "開発ループ：Plan → PTY / Headless → Gate → Challenge",
      "loop_sub": "ホストが計画と検証を担当。PTY は複数ターン、Headless は毎回空でないプロンプトで開始し、完了結果を取得します。",
      "webui_title": "内蔵 WebUI & ネイティブデスクトップ端末",
      "webui_sub": "Tabler + xterm.js（15言語・RTL対応）と eframe/egui 端末。ウィンドウを閉じてもワーカーは継続します。",
      "btn_dark": "🌙 ダークテーマ",
      "btn_light": "☀️ ライトテーマ",
      "btn_reset_demo": "↺ デモをリセット",
      "btn_open_tab": "↗ 新しいタブで開く",
      "webui_live_hint": "実物 agent-bridge WebUI (React + Tabler + xterm.js)",
      "hardening_title": "Windows & クロスプラットフォーム堅牢化",
      "hardening_sub": "実運用のトラブルシュートから生まれた回帰テスト付きの安全機構。",
      "arch_title": "システムアーキテクチャ",
      "arch_sub": "ローカル IPC を優先し、制限環境ではトークン認証付きループバック HTTP へ自動フォールバック。",
      "cmp_title": "オープンソースプロジェクト比較",
      "cmp_sub": "機能はリンク先の各プロジェクト文書に基づきます。変動するスター数や順位は表示しません。",
      "th_proj": "プロジェクト",
      "th_star": "★ Star",
      "th_stack": "技術スタック",
      "th_scope": "対応ルート",
      "th_exec": "実行モデル",
      "th_ui": "ライブ UI / 介入",
      "th_win": "Windows 対策",
      "install_title": "クイックスタート",
      "install_sub": "pnpm / npm / Cargo または AI エージェントへのプロンプトで即座に導入できます。",
      "tab_prompt": "AI プロンプト",
      "faq_title": "よくある質問 (FAQ)",
      "q1": "v0.14.0 の対応ホストとワーカーは？",
      "a1": "AGY は Codex・Pi・DSH、Codex は Pi・OpenCode・AGY・DSH を呼び出せます。2 ホスト、5 ワーカー、7 ルート。Codex ホストから Codex ワーカーは作成できません。",
      "q2": "インストールは既存の設定を上書きしますか？",
      "a2": "Codex hooks.json は既存のフックを保持してマージします。Pi は専用 -e 拡張を使用し ~/.pi/ を読み書きしません。各ワーカーは既存のローカル CLI と認証を使用します。",
      "q3": "ビューを閉じるとタスクは終了し、リースは更新されますか？",
      "a3": "WebUI / egui を閉じても表示が切り離されるだけです。読み取り専用の閲覧ではホストのリースを更新しません。リース 600 秒、孤立時の猶予 1800 秒。終了には close / close-client を使います。",
      "q4": "Headless の結果取得や追加入力は？",
      "a4": "OpenCode・AGY・DSH は空でないプロンプトの単発実行のみ。wait --for exit で正常終了と完全な成功出力を確認し output --turn 1 で取得します。send・PTY 作成・手動介入は非対応。実際のモデルと設定は不明です。",
      "footer_note": "MIT ライセンス · 100% ローカル動作 · テレメトリなし",
      "route_agy_dsh": "AGY が headless profile で DSH を単発実行。UTF-8 stdin と EOF でプロンプトを渡し、正常終了と完全な final（completed）後にターン 1 を取得。モデルと設定は profile が管理します。",
      "route_codex_opencode": "Codex ホストのみ opencode run --standalone を空でないプロンプトで単発実行できます。正常終了と完全な JSONL 終端後にターン 1 を取得。追加入力や PTY は非対応です。",
      "route_codex_agy": "Codex ホストのみ AGY CLI を空でないプロンプトで単発実行できます。正常終了と完全な成功 JSON 後にターン 1 を取得。実際のモデルと設定は不明です。",
      "route_codex_dsh": "Codex が DSH Headless JSONL を単発実行。正常終了と同一セッションの完全な final（completed）後にターン 1 を取得。モデル・設定・自動承認・端末オプションは非対応です。",
      "terminal_pty": "# PTY: 作成 → tui-idle を待機 → send",
      "terminal_headless": "# Headless: 正常終了と完全な出力を待つ",
      "terminal_result": "# 成功後にターン 1 を取得。追加入力は非対応",
      "terminal_continue": "# 対話プロンプトを待ってから入力を続行",
      "terminal_views": "# ローカルビューの表示ではリースを更新しません",
      "cmp_self_scope": "2 ホスト × 5 ワーカー (AGY/Codex → Codex/Pi/OpenCode/AGY/DSH)",
      "cmp_self_exec": "永続 PTY + Headless JSON/JSONL"
    },
    "ko": {
      "title": "agent-bridge v0.14.0 — 로컬 Rust PTY + Headless 런타임",
      "nav_features": "핵심 강점",
      "nav_matrix": "2×5 매트릭스",
      "nav_webui": "WebUI",
      "nav_compare": "경쟁 비교",
      "nav_install": "빠른 설치",
      "nav_faq": "FAQ",
      "hero_badge": "v0.14.0 · Rust 단일 바이너리 · 호스트 2개 · 워커 5개",
      "hero_h1_pre": "하나의 로컬 Rust 런타임",
      "hero_h1_grad": "모든 AI 코딩 에이전트를 하나로",
      "hero_sub": "Antigravity (AGY) 또는 Codex에서 Codex, Pi, OpenCode, AGY, DSH를 호출합니다. 지원 경로 7개로 영속 PTY와 일회성 Headless JSON/JSONL을 관리하며 15개 언어 WebUI를 제공합니다.",
      "cta_start": "30초 설치",
      "cta_github": "GitHub 저장소",
      "copy": "복사",
      "copied": "복사됨",
      "pillars_title": "왜 agent-bridge인가",
      "pillars_sub": "Python 가상환경이나 Node 데몬 없이 단일 네이티브 바이너리로 안정적인 멀티 에이전트 협업을 제공합니다.",
      "p1_t": "단일 Rust 런타임",
      "p1_d": "Windows / macOS / Linux(x64 및 arm64) 바이너리에 WebUI를 내장합니다. 워커는 각자의 로컬 CLI를 사용합니다.",
      "p2_t": "영속 PTY + Headless",
      "p2_d": "Codex/Pi는 여러 턴의 PTY와 수동 개입을 지원합니다. OpenCode/AGY/DSH는 일회성 Headless JSON/JSONL로 실행하고 정상 완료 후 결과를 읽습니다.",
      "p3_t": "호스트 2개 × 핵심 워커 5개",
      "p3_d": "AGY → Codex/Pi/DSH, Codex → Pi/OpenCode/AGY/DSH의 7개 경로. ~/.pi/를 읽거나 수정하지 않습니다.",
      "p4_t": "Windows 실전 하드닝",
      "p4_d": "ConPTY, Job Object, WinSta0\\Default 보호 및 네이티브·Node·Electron shim 해제. Headless 워커는 cmd.exe로 폴백하지 않습니다.",
      "matrix_title": "인터랙티브 2×5 매트릭스",
      "matrix_sub": "호스트 2개, 핵심 워커 5개, 지원 경로 7개. 노드나 경로를 선택하여 PTY / Headless 호출 방법을 확인하세요.",
      "route_agy_codex": "AGY가 계획과 검토를 맡고 Codex가 지정 디렉터리에서 대화형 PTY로 실행합니다. tui-idle 후 read로 출력을 읽으며 send와 수동 개입을 지원합니다.",
      "route_agy_pi": "AGY가 전용 -e 확장으로 Pi PTY를 호출합니다. ~/.pi/를 읽거나 쓰지 않습니다. tui-idle 후 완료된 턴을 읽습니다.",
      "route_codex_pi": "Codex가 Pi 대화형 PTY를 호출하며 네이티브 --model 전달을 지원합니다. tui-idle 후 결과를 읽고 후속 입력을 보낼 수 있습니다.",
      "loop_title": "개발 루프: Plan → PTY / Headless → Gate → Challenge",
      "loop_sub": "호스트가 계획과 검증을 맡습니다. PTY는 여러 턴을 지원하고 Headless는 매번 비어 있지 않은 프롬프트로 시작해 완료 결과를 읽습니다.",
      "webui_title": "내장 WebUI 및 네이티브 데스크톱 터미널",
      "webui_sub": "Tabler + xterm.js(15개 언어 + RTL) 및 eframe/egui 터미널. 창을 닫아도 워커는 종료되지 않습니다.",
      "btn_dark": "🌙 다크 테마",
      "btn_light": "☀️ 라이트 테마",
      "btn_reset_demo": "↺ 데모 초기화",
      "btn_open_tab": "↗ 새 창으로 열기",
      "webui_live_hint": "실제 agent-bridge WebUI (React + Tabler + xterm.js)",
      "hardening_title": "Windows 및 크로스 플랫폼 엔지니어링 강화",
      "hardening_sub": "모든 방어 로직은 실제 장애 복기 및 자동화된 회귀 테스트로 보호됩니다.",
      "arch_title": "시스템 아키텍처",
      "arch_sub": "로컬 IPC를 우선 사용하며 제한된 환경에서는 토큰 인증 루프백 HTTP로 자동 폴백합니다.",
      "cmp_title": "오픈 소스 프로젝트 비교",
      "cmp_sub": "기능은 연결된 각 프로젝트 문서를 기준으로 합니다. 변동하는 스타 수와 순위는 표시하지 않습니다.",
      "th_proj": "프로젝트",
      "th_star": "★ Star",
      "th_stack": "스택",
      "th_scope": "라우팅 범위",
      "th_exec": "실행 모델",
      "th_ui": "실시간 UI / 개입",
      "th_win": "Windows 대응",
      "install_title": "30초 만에 시작하기",
      "install_sub": "pnpm, npm, Cargo 빌드 또는 AI 에이전트 프롬프트로 바로 설치하세요.",
      "tab_prompt": "AI 프롬프트",
      "faq_title": "자주 묻는 질문 (FAQ)",
      "q1": "v0.14.0은 어떤 호스트와 워커를 지원하나요?",
      "a1": "AGY는 Codex, Pi, DSH를 호출하고 Codex는 Pi, OpenCode, AGY, DSH를 호출합니다. 호스트 2개, 워커 5개, 경로 7개입니다. Codex 호스트에서 Codex 워커를 만들 수 없습니다.",
      "q2": "설치하면 기존 설정을 덮어쓰나요?",
      "a2": "Codex hooks.json은 타사 훅을 유지하여 병합합니다. Pi는 전용 -e 확장을 사용하며 ~/.pi/를 읽거나 쓰지 않습니다. 각 워커는 로컬 CLI와 기존 인증을 사용합니다.",
      "q3": "뷰를 닫으면 작업이 종료되거나 임대가 갱신되나요?",
      "a3": "WebUI / egui를 닫으면 뷰만 분리됩니다. 읽기 전용 관찰은 호스트 임대를 갱신하지 않습니다. 임대는 600초, 고아 세션 유예는 1800초입니다. 종료하려면 close / close-client를 사용하세요.",
      "q4": "Headless 결과를 읽고 추가 입력을 보낼 수 있나요?",
      "a4": "OpenCode, AGY, DSH는 비어 있지 않은 프롬프트의 일회성 호출만 지원합니다. wait --for exit로 정상 종료와 완전한 성공 출력을 확인한 뒤 output --turn 1로 읽습니다. send, PTY 생성, 수동 개입은 지원하지 않습니다. 실제 모델과 설정은 알 수 없습니다.",
      "footer_note": "MIT 라이선스 · 100% 로컬 우선 · 텔레메트리 없음",
      "route_agy_dsh": "AGY가 headless profile로 DSH를 한 번 호출합니다. UTF-8 stdin과 EOF로 프롬프트를 전달하며 정상 종료 및 완전한 final(completed) 후 1번 턴을 읽습니다. 모델과 설정은 profile에서 관리합니다.",
      "route_codex_opencode": "Codex 호스트만 비어 있지 않은 프롬프트로 opencode run --standalone을 한 번 호출합니다. 정상 종료 및 완전한 JSONL 종결 이벤트 후 1번 턴을 읽습니다. 후속 입력과 PTY는 지원하지 않습니다.",
      "route_codex_agy": "Codex 호스트만 비어 있지 않은 프롬프트로 AGY CLI를 한 번 호출합니다. 정상 종료 및 완전한 성공 JSON 후 1번 턴을 읽습니다. 실제 모델과 설정은 알 수 없습니다.",
      "route_codex_dsh": "Codex가 DSH Headless JSONL을 한 번 실행합니다. 정상 종료 및 동일 세션의 완전한 final(completed) 후 1번 턴을 읽습니다. 모델·설정·자동 승인·터미널 옵션은 지원하지 않습니다.",
      "terminal_pty": "# PTY: 생성 → tui-idle 대기 → send",
      "terminal_headless": "# Headless: 정상 종료 및 완전한 출력 대기",
      "terminal_result": "# 성공 후 1번 턴 읽기; 후속 입력 미지원",
      "terminal_continue": "# 대화형 프롬프트를 기다린 뒤 입력 계속",
      "terminal_views": "# 분리 가능한 로컬 뷰는 임대를 갱신하지 않음",
      "cmp_self_scope": "호스트 2개 × 워커 5개 (AGY/Codex → Codex/Pi/OpenCode/AGY/DSH)",
      "cmp_self_exec": "영속 PTY + Headless JSON/JSONL"
    }
  };

  let currentLang = "zh-CN";
  let currentTheme = "dark";
  let currentPreviewTheme = "dark";
  let currentInstallTab = "pnpm";
  let currentRouteId = "agy-codex";

  function detectLang() {
    const param = new URLSearchParams(window.location.search).get("lang");
    if (param && I18N[param]) return param;
    const saved = localStorage.getItem("ab-site-lang");
    if (saved && I18N[saved]) return saved;
    const nav = (navigator.language || "en").toLowerCase();
    if (nav.startsWith("zh-tw") || nav.startsWith("zh-hk")) return "zh-TW";
    if (nav.startsWith("zh")) return "zh-CN";
    if (nav.startsWith("ja")) return "ja";
    if (nav.startsWith("ko")) return "ko";
    return "en";
  }

  function detectTheme() {
    const saved = localStorage.getItem("ab-site-theme");
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }

  function applyTheme(theme) {
    currentTheme = theme;
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("ab-site-theme", theme);
    const toggle = document.getElementById("theme-toggle");
    if (toggle) toggle.textContent = theme === "dark" ? "☀️" : "🌙";
    const archImg = document.getElementById("arch-img");
    if (archImg) {
      archImg.src = theme === "dark" ? "./assets/architecture-dark.svg" : "./assets/architecture-light.svg";
    }
  }

  function updateWebuiImage() {
    const frame = document.getElementById("real-webui-frame");
    if (frame?.contentWindow) {
      frame.contentWindow.postMessage({ type: "ab-demo-theme", theme: currentPreviewTheme }, "*");
    }
  }

  function renderRouteDetail() {
    const route = ROUTES.find((r) => r.id === currentRouteId) || ROUTES[0];
    const dict = I18N[currentLang];
    document.querySelectorAll(".route-pill").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.route === route.id);
      btn.setAttribute("aria-pressed", String(btn.dataset.route === route.id));
    });
    document.querySelectorAll("#matrix-graph .graph-node").forEach((node) => {
      const id = node.getAttribute("data-node");
      node.classList.toggle("active", id === "hub" || id === route.supNode || id === route.wrkNode);
      if (id !== "hub") node.setAttribute("aria-pressed", String(id === route.supNode || id === route.wrkNode));
    });
    document.querySelectorAll("#matrix-graph .graph-edge-flow").forEach((edge) => {
      edge.classList.toggle(
        "active",
        edge.id === `edge-${route.supNode}` || edge.id === `edge-${route.wrkNode}`
      );
    });
    const titleEl = document.getElementById("route-title");
    const descEl = document.getElementById("route-desc");
    const tagsEl = document.getElementById("route-tags");
    const cmdEl = document.getElementById("route-cmd");
    if (titleEl) titleEl.textContent = `${route.label} — ${route.badge}`;
    if (descEl) descEl.textContent = dict[route.descKey] || "";
    if (tagsEl) {
      tagsEl.innerHTML = route.tags.map((t) => `<span class="tag">${t}</span>`).join("");
    }
    if (cmdEl) cmdEl.textContent = route.cmd;
  }

  function applyLang(lang) {
    currentLang = I18N[lang] ? lang : "en";
    localStorage.setItem("ab-site-lang", currentLang);
    document.documentElement.lang = currentLang;
    const dict = I18N[currentLang];
    document.title = dict.title;
    document.querySelector('meta[name="description"]')?.setAttribute("content", dict.hero_sub);
    document.querySelector('meta[property="og:description"]')?.setAttribute("content", dict.hero_sub);
    document.querySelector('meta[property="og:title"]')?.setAttribute("content", dict.title);
    const sel = document.getElementById("lang-select");
    if (sel) sel.value = currentLang;

    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      if (dict[key]) el.textContent = dict[key];
    });

    renderRouteDetail();
    updateWebuiImage();
  }

  function renderInstallTab() {
    document.querySelectorAll("[data-install-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.installTab === currentInstallTab);
    });
    const code = document.getElementById("install-code");
    if (code) code.textContent = INSTALL_SNIPPETS[currentInstallTab];
  }

  function wireCopyButtons() {
    document.querySelectorAll("[data-copy-target]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const target = document.getElementById(btn.getAttribute("data-copy-target"));
        if (!target) return;
        try {
          await navigator.clipboard.writeText(target.textContent);
          const orig = I18N[currentLang].copy;
          btn.textContent = I18N[currentLang].copied;
          setTimeout(() => {
            btn.textContent = I18N[currentLang].copy || orig;
          }, 1400);
        } catch {
          // Clipboard fallback ignored when browser blocks permission.
        }
      });
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    const routePills = document.getElementById("route-pills");
    if (routePills) {
      routePills.innerHTML = ROUTES.map(
        (r) => `<button type="button" class="route-pill" data-route="${r.id}">${r.label}</button>`
      ).join("");
      routePills.addEventListener("click", (e) => {
        const btn = e.target.closest(".route-pill");
        if (!btn) return;
        currentRouteId = btn.dataset.route;
        renderRouteDetail();
      });
    }

    function selectGraphNode(e) {
      const nodeEl = e.target.closest("[data-node]");
      if (!nodeEl) return;
      const nodeId = nodeEl.getAttribute("data-node");
      const current = ROUTES.find((r) => r.id === currentRouteId) || ROUTES[0];
      if (nodeId === "sup-agy" || nodeId === "sup-codex") {
        const match = ROUTES.find((r) => r.supNode === nodeId && r.wrkNode === current.wrkNode)
          || ROUTES.find((r) => r.supNode === nodeId);
        if (match) {
          currentRouteId = match.id;
          renderRouteDetail();
        }
      } else if (nodeId.startsWith("wrk-")) {
        const match = ROUTES.find((r) => r.supNode === current.supNode && r.wrkNode === nodeId)
          || ROUTES.find((r) => r.wrkNode === nodeId);
        if (match) {
          currentRouteId = match.id;
          renderRouteDetail();
        }
      }
    }
    const graph = document.getElementById("matrix-graph");
    graph?.addEventListener("click", selectGraphNode);
    graph?.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      if (!e.target.closest('[data-node]:not([data-node="hub"])')) return;
      e.preventDefault();
      selectGraphNode(e);
    });

    document.getElementById("lang-select")?.addEventListener("change", (e) => applyLang(e.target.value));
    document.getElementById("theme-toggle")?.addEventListener("click", () => {
      applyTheme(currentTheme === "dark" ? "light" : "dark");
    });

    document.querySelectorAll("[data-preview-theme]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentPreviewTheme = btn.dataset.previewTheme;
        document.querySelectorAll("[data-preview-theme]").forEach((b) => {
          b.classList.toggle("active", b.dataset.previewTheme === currentPreviewTheme);
        });
        updateWebuiImage();
      });
    });

    document.querySelectorAll("[data-install-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentInstallTab = btn.dataset.installTab;
        renderInstallTab();
      });
    });

    document.getElementById("webui-reset-btn")?.addEventListener("click", () => {
      const frame = document.getElementById("real-webui-frame");
      frame?.contentWindow?.postMessage({ type: "ab-demo-reset" }, "*");
    });

    wireCopyButtons();
    applyTheme(detectTheme());
    applyLang(detectLang());
    renderInstallTab();
  });
})();
