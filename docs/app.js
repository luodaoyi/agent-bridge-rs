(() => {
  const ROUTES = [
    {
      id: "agy-codex",
      label: "AGY → Codex",
      supNode: "sup-agy",
      wrkNode: "wrk-codex",
      badge: "Worktree + Adversarial Review",
      tags: ["Supervisor: Antigravity", "Worker: Codex CLI", "Non-destructive hooks.json"],
      cmd: `agent-bridge create --worker codex --cwd /path/to/worktree --owner "task-1" --prompt "Objective: ..." --always-approve`,
      descKey: "route_agy_codex"
    },
    {
      id: "agy-grok",
      label: "AGY → Grok",
      supNode: "sup-agy",
      wrkNode: "wrk-grok",
      badge: "14 Lifecycle Hooks",
      tags: ["Supervisor: Antigravity", "Worker: Grok Build", "~/.grok/hooks/agent-bridge.json"],
      cmd: `agent-bridge create --worker grok --cwd /path/to/repo --owner "task-2" --prompt "Objective: ..." --always-approve`,
      descKey: "route_agy_grok"
    },
    {
      id: "agy-pi",
      label: "AGY → Pi",
      supNode: "sup-agy",
      wrkNode: "wrk-pi",
      badge: "Zero ~/.pi/ Mutation",
      tags: ["Supervisor: Antigravity", "Worker: Pi Agent", "Private -e extension"],
      cmd: `agent-bridge create --worker pi --cwd /path/to/repo --owner "task-3" --prompt "Objective: ..." --always-approve`,
      descKey: "route_agy_pi"
    },
    {
      id: "codex-grok",
      label: "Codex → Grok",
      supNode: "sup-codex",
      wrkNode: "wrk-grok",
      badge: "CODEX_THREAD_ID Lease",
      tags: ["Supervisor: Codex CLI", "Worker: Grok Build", "close-client cleanup"],
      cmd: `agent-bridge create --worker grok --cwd /path/to/repo --owner "task-4" --prompt "Objective: ..." --always-approve`,
      descKey: "route_codex_grok"
    },
    {
      id: "codex-pi",
      label: "Codex → Pi",
      supNode: "sup-codex",
      wrkNode: "wrk-pi",
      badge: "--model Passthrough",
      tags: ["Supervisor: Codex CLI", "Worker: Pi Agent", "Invoke-only"],
      cmd: `agent-bridge create --worker pi --cwd /path/to/repo --owner "task-5" --prompt "Objective: ..." --always-approve --model provider/id`,
      descKey: "route_codex_pi"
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
      title: "agent-bridge — 本地 Rust PTY 多 Agent 运行时",
      nav_features: "核心优势",
      nav_matrix: "调度矩阵",
      nav_webui: "界面预览",
      nav_compare: "竞品对比",
      nav_install: "快速安装",
      nav_faq: "常见问题",
      hero_badge: "Rust 2024 单二进制 · 6 平台预编译 · MIT 开源",
      hero_h1_pre: "一个本地 Rust PTY 运行时",
      hero_h1_grad: "让所有 AI 编程 Agent 协同作战",
      hero_sub: "在 Antigravity 或 Codex 中原生调度 Codex、Grok Build 与 Pi Agent。持久化交互式 PTY 守护进程，内置 15 国语言实时 WebUI 与原生 egui 桌面接管终端。",
      cta_start: "30 秒安装",
      cta_github: "GitHub 仓库",
      copy: "复制",
      copied: "已复制",
      pillars_title: "为什么开发者选择 agent-bridge",
      pillars_sub: "拒绝脆弱脚本拼凑与云端中继，用原生系统级工程能力把多 Agent 协同做到稳定可控。",
      p1_t: "单机 Rust 零依赖二进制",
      p1_d: "无需 Python 虚拟环境、Node 常驻服务或 tmux，单一预编译二进制覆盖 Win / macOS / Linux (x64 & arm64)。",
      p2_t: "真·持久化交互式 PTY",
      p2_d: "子代理常驻后台 PTY，支持多轮对抗打回、WebSocket 实时推流与 WebUI / egui 桌面随时人工接管。",
      p3_t: "2×3 双宿主多执行器矩阵",
      p3_d: "支持 Antigravity 与 Codex 作为监督者，按需派发 Codex、Grok 与 Pi，且不侵入用户 ~/.pi/ 配置。",
      p4_t: "Windows 实战级深度加固",
      p4_d: "根治 exebox-* -1073741502、.cmd 参数损坏、PasteBurst 吞回车，内置 Job Object 进程树清理。",
      matrix_title: "交互式 2×3 调度矩阵",
      matrix_sub: "点击任意产品节点或调度链路，直观查看监督者、PTY 核心与执行器之间的连接关系。",
      route_agy_codex: "Antigravity 负责路线规划、Diff 审计与对抗式挑战打回；Codex 在隔离 Worktree 中编码并自测，无损合并 ~/.codex/hooks.json。",
      route_agy_grok: "Antigravity 负责方案规划与验收门禁，Grok Build 通过 14 类生命周期 Hook 实时回报执行进度。",
      route_agy_pi: "Antigravity 调度 Pi Agent 执行编码任务，通过私有目录 -e 扩展桥接事件，绝不读取或修改 ~/.pi/。",
      route_codex_grok: "Codex 作为监督者规划并终验，将子任务派发给 Grok Build，共享 CODEX_THREAD_ID 租约与一键清理。",
      route_codex_pi: "Codex 调度 Pi Agent，支持透传 --model provider/id[:thinking] 参数，纯按需调用。",
      loop_title: "对抗式工程闭环：Plan → PTY → Gate → Challenge",
      loop_sub: "主 Agent 掌握规划与独立验收，Worker 在持久化 PTY 中迭代返修，人工随时可接管。",
      webui_title: "WebUI 控制台与原生桌面终端预览",
      webui_sub: "内置 Tabler + xterm.js 看板（支持 15 种语言含 RTL）与 eframe/egui 原生桌面终端，关闭视图绝不终止后台 Worker。",
      btn_dark: "🌙 深色主题",
      btn_light: "☀️ 浅色主题",
      btn_reset_demo: "↺ 重置演示数据",
      btn_open_tab: "↗ 新窗口打开",
      webui_live_hint: "真实 agent-bridge WebUI (React + Tabler + xterm.js)",
      hardening_title: "Windows 与跨平台核心工程加固",
      hardening_sub: "每一项防御都来自真实线上踩坑复盘与自动化回归测试守卫。",
      arch_title: "系统架构总览",
      arch_sub: "本地 Named Pipe / Unix Socket IPC 优先，受限环境自动切换带 Token 校验的回环 HTTP Hook 通道。",
      cmp_title: "GitHub 同类开源项目横向对比（高星 → 低星）",
      cmp_sub: "基于 2026 年 12 月 GitHub 公开数据，客观对比运行形态、调度范围与交互能力。",
      th_proj: "项目",
      th_star: "★ Star",
      th_stack: "技术栈",
      th_scope: "调度范围",
      th_exec: "执行模型",
      th_ui: "实时 UI / 接管",
      th_win: "Windows 加固",
      install_title: "立即开始使用",
      install_sub: "支持 pnpm、npm 全局安装、Cargo 源码编译，或直接让你的 AI Agent 自动安装。",
      tab_prompt: "AI 一句话安装",
      faq_title: "常见问题 (FAQ)",
      q1: "为什么采用持久化 Rust PTY 守护进程，而不是一次性 codex exec 或 MCP？",
      a1: "一次性命令每次结束都会丢失交互状态，难以人工插手。agent-bridge 将子代理保持在轻量 Rust PTY 守护进程中，既支持多轮 send 打回，又提供实时 WebUI 与 egui 接管窗口。",
      q2: "agent-bridge install 会覆盖我原有的 Codex、Grok 或 Pi 配置吗？",
      a2: "不会。Codex 采用无损合并保留原有第三方 Hook（如 rtk hook codex）；Grok 仅提醒旧配置而不擅自删除；Pi 完全走私有运行目录 -e 扩展，零写入 ~/.pi/。",
      q3: "关闭浏览器或 egui 接管窗口会杀死后台任务吗？",
      a3: "不会。WebUI 与 egui 窗口均为可分离视图，关闭只断开显示；需要终止任务时使用 close、close-client 或 WebUI 一键关闭按钮。",
      q4: "如何启用 GitHub Pages 官网或贡献代码？",
      a4: "本官网源码位于仓库 docs/ 目录。欢迎查看 AGENTS.md 与 docs/subsystems/README.md 了解完整治理门禁与架构约定。",
      footer_note: "MIT 开源协议 · 100% 本地优先 · 零遥测"
    },
    en: {
      title: "agent-bridge — Local Rust PTY Multi-Agent Runtime",
      nav_features: "Highlights",
      nav_matrix: "2×3 Matrix",
      nav_webui: "WebUI",
      nav_compare: "Comparison",
      nav_install: "Quick Start",
      nav_faq: "FAQ",
      hero_badge: "Rust 2024 Single Binary · 6 Targets · MIT License",
      hero_h1_pre: "One Local Rust PTY Runtime",
      hero_h1_grad: "Every AI Coding Agent in Sync",
      hero_sub: "Orchestrate Codex, Grok Build, and Pi Agent from Antigravity or Codex. Persistent interactive PTY daemon with a 15-locale live WebUI and native egui desktop takeover.",
      cta_start: "30s Quick Start",
      cta_github: "View on GitHub",
      copy: "Copy",
      copied: "Copied",
      pillars_title: "Why Developers Choose agent-bridge",
      pillars_sub: "Built as a single native systems binary — no Python venvs, no Node daemons, no cloud relays.",
      p1_t: "Zero-Dependency Rust Binary",
      p1_d: "Prebuilt for Windows, macOS, and Linux (x64 & arm64) with embedded WebUI assets via include_bytes!.",
      p2_t: "Persistent Interactive PTY",
      p2_d: "Keeps subagents alive in one daemon with WebSocket ANSI streaming and instant WebUI or egui keyboard takeover.",
      p3_t: "2×3 Dual-Host Matrix",
      p3_d: "Both Antigravity and Codex act as supervisors dispatching Codex, Grok, and Pi without touching ~/.pi/.",
      p4_t: "Battle-Tested Windows Hardening",
      p4_d: "Solves exebox-* -1073741502, .cmd metachar bugs, 200ms PasteBurst submit splits, and Job Object cleanup.",
      matrix_title: "Interactive 2×3 Dispatch Matrix",
      matrix_sub: "Click any product node or route pill to inspect the supervisor, PTY runtime, and worker connection.",
      route_agy_codex: "Antigravity plans, audits git diffs, and sends adversarial challenges; Codex edits & tests in an isolated worktree with non-destructive ~/.codex/hooks.json merge.",
      route_agy_grok: "Antigravity plans and gates work while Grok Build reports live progress across 14 lifecycle hook events.",
      route_agy_pi: "Antigravity dispatches Pi Agent via a private -e extension in agent-bridge's runtime dir — zero reads or writes to ~/.pi/.",
      route_codex_grok: "Codex plans and performs final verification while Grok Build executes tasks under shared CODEX_THREAD_ID lease.",
      route_codex_pi: "Codex dispatches Pi Agent on demand with optional --model provider/id[:thinking] passthrough.",
      loop_title: "Adversarial Closed Loop: Plan → PTY → Gate → Challenge",
      loop_sub: "Supervisors hold planning and verification gates while workers iterate in persistent PTYs.",
      webui_title: "Embedded WebUI & Native Desktop Takeover",
      webui_sub: "Tabler + xterm.js console (15 locales + RTL) and detachable eframe/egui terminal — closing views never kills running workers.",
      btn_dark: "🌙 Dark Theme",
      btn_light: "☀️ Light Theme",
      btn_reset_demo: "↺ Reset Demo",
      btn_open_tab: "↗ Open Fullscreen",
      webui_live_hint: "Real agent-bridge WebUI (React + Tabler + xterm.js)",
      hardening_title: "OS & Windows Engineering Hardening",
      hardening_sub: "Every safeguard is backed by real-world postmortems and automated regression guards.",
      arch_title: "Architecture Overview",
      arch_sub: "Prefers local IPC (Named Pipe / Unix Socket) with automatic authenticated loopback HTTP fallback.",
      cmp_title: "GitHub Competitor Comparison (High ★ → Low ★)",
      cmp_sub: "Factual comparison across stack, routing scope, PTY persistence, and live UI takeover (Dec 2026).",
      th_proj: "Project",
      th_star: "★ Stars",
      th_stack: "Stack",
      th_scope: "Routing Scope",
      th_exec: "Execution Model",
      th_ui: "Live UI / Takeover",
      th_win: "Windows Hardening",
      install_title: "Get Started in 30 Seconds",
      install_sub: "Install globally via pnpm or npm, build with Cargo, or let your AI agent install it for you.",
      tab_prompt: "AI Prompt",
      faq_title: "Frequently Asked Questions",
      q1: "Why a persistent Rust PTY daemon instead of one-shot codex exec or MCP?",
      a1: "One-shot exec wrappers lose TUI state between turns and prevent live steering. agent-bridge keeps sessions alive for multi-round send challenges, live WebUI streaming, and instant human keyboard takeover.",
      q2: "Will agent-bridge install overwrite my Codex or Pi configuration?",
      a2: "No. It non-destructively merges ~/.codex/hooks.json (preserving hooks like rtk hook codex), warns instead of deleting legacy Grok hooks, and bridges Pi via a private -e extension without touching ~/.pi/.",
      q3: "Does closing the WebUI tab or egui window terminate workers?",
      a3: "No. Both are detachable views over the daemon. Use close, close-client, or the WebUI cleanup button when you want to stop workers.",
      q4: "How is this website hosted and maintained?",
      a4: "This site lives in docs/ for GitHub Pages. Check AGENTS.md and docs/subsystems/README.md for contributor rules and governance checks.",
      footer_note: "MIT License · 100% Local-First · Zero Telemetry"
    },
    "zh-TW": {
      title: "agent-bridge — 本地 Rust PTY 多 Agent 運行時",
      nav_features: "核心優勢",
      nav_matrix: "調度矩陣",
      nav_webui: "介面預覽",
      nav_compare: "競品對比",
      nav_install: "快速安裝",
      nav_faq: "常見問題",
      hero_badge: "Rust 2024 單一執行檔 · 6 平台預編譯 · MIT 開源",
      hero_h1_pre: "一個本地 Rust PTY 運行時",
      hero_h1_grad: "讓所有 AI 編程 Agent 協同作戰",
      hero_sub: "在 Antigravity 或 Codex 中原生調度 Codex、Grok Build 與 Pi Agent。持久化互動式 PTY 守護進程，內建 15 國語言即時 WebUI 與原生 egui 桌面接管終端。",
      cta_start: "30 秒安裝",
      cta_github: "GitHub 倉庫",
      copy: "複製",
      copied: "已複製",
      pillars_title: "為什麼開發者選擇 agent-bridge",
      pillars_sub: "拒絕脆弱腳本拼湊與雲端中繼，以原生系統級工程能力讓多 Agent 協同穩定可控。",
      p1_t: "單機 Rust 零依賴執行檔",
      p1_d: "無需 Python 虛擬環境、Node 常駐服務或 tmux，單一預編譯執行檔覆蓋 Win / macOS / Linux。",
      p2_t: "真·持久化互動式 PTY",
      p2_d: "子代理常駐背景 PTY，支援多輪對抗打回、WebSocket 即時串流與 WebUI / egui 隨時人工接管。",
      p3_t: "2×3 雙宿主多執行器矩陣",
      p3_d: "支援 Antigravity 與 Codex 作為監督者派發 Codex、Grok 與 Pi，且絕不寫入 ~/.pi/。",
      p4_t: "Windows 實戰級深度加固",
      p4_d: "根治 exebox-* -1073741502、.cmd 參數損壞、PasteBurst 吞回車與 Job Object 進程樹清理。",
      matrix_title: "互動式 2×3 調度矩陣",
      matrix_sub: "點擊任一產品節點或調度鏈路，直觀檢視監督者、PTY 核心與執行器之間的連線關係。",
      route_agy_codex: "Antigravity 負責路線規劃、Diff 審計與對抗式挑戰；Codex 在隔離 Worktree 中編碼並自測，無損合併 ~/.codex/hooks.json。",
      route_agy_grok: "Antigravity 負責方案規劃與驗收門禁，Grok Build 透過 14 類生命週期 Hook 即時回報進度。",
      route_agy_pi: "Antigravity 調度 Pi Agent 執行任務，透過私有目錄 -e 擴展橋接事件，絕不讀寫 ~/.pi/。",
      route_codex_grok: "Codex 負責規劃與終驗，將子任務派發給 Grok Build，共享 CODEX_THREAD_ID 租約與一鍵清理。",
      route_codex_pi: "Codex 按需調度 Pi Agent，支援透傳 --model provider/id[:thinking] 參數。",
      loop_title: "對抗式工程閉環：Plan → PTY → Gate → Challenge",
      loop_sub: "主 Agent 掌握規劃與獨立驗收，Worker 在持久化 PTY 中迭代返修。",
      webui_title: "WebUI 控制台與原生桌面終端預覽",
      webui_sub: "內建 Tabler + xterm.js 看板（支援 15 種語言含 RTL）與 eframe/egui 原生桌面終端，關閉視圖絕不終止背景 Worker。",
      btn_dark: "🌙 深色主題",
      btn_light: "☀️ 淺色主題",
      btn_reset_demo: "↺ 重置演示資料",
      btn_open_tab: "↗ 新視窗開啟",
      webui_live_hint: "真實 agent-bridge WebUI (React + Tabler + xterm.js)",
      hardening_title: "Windows 與跨平台核心工程加固",
      hardening_sub: "每項防禦皆來自真實踩坑復盤與自動化回歸測試守衛。",
      arch_title: "系統架構總覽",
      arch_sub: "本地 IPC 優先，受限環境自動切換帶 Token 校驗的迴圈 HTTP Hook 通道。",
      cmp_title: "GitHub 同類開源專案橫向對比（高星 → 低星）",
      cmp_sub: "基於 2026 年 12 月 GitHub 公開數據，客觀對比運行形態、調度範圍與互動能力。",
      th_proj: "專案",
      th_star: "★ Star",
      th_stack: "技術棧",
      th_scope: "調度範圍",
      th_exec: "執行模型",
      th_ui: "即時 UI / 接管",
      th_win: "Windows 加固",
      install_title: "立即開始使用",
      install_sub: "支援 pnpm、npm 全域安裝、Cargo 源碼編譯，或直接讓 AI Agent 自動安裝。",
      tab_prompt: "AI 一句話安裝",
      faq_title: "常見問題 (FAQ)",
      q1: "為什麼採用持久化 Rust PTY 守護進程，而非一次性 codex exec？",
      a1: "一次性指令結束即遺失互動狀態。agent-bridge 維持背景 PTY 會話，支援多輪打回與隨時人工接管。",
      q2: "agent-bridge install 會覆蓋現有的 Codex 或 Pi 設定嗎？",
      a2: "不會。Codex 採無損合併保留既有 Hook；Pi 僅透過私有目錄 -e 擴展橋接，絕不寫入 ~/.pi/。",
      q3: "關閉瀏覽器或 egui 視窗會終止背景任務嗎？",
      a3: "不會。視窗僅為可分離視圖，關閉只斷開連線；需結束任務請使用 close 或 close-client。",
      q4: "如何維護與部署本官網？",
      a4: "本網站位於 docs/ 目錄並透過 GitHub Pages 發布，詳見 AGENTS.md。",
      footer_note: "MIT 開源授權 · 100% 本地優先 · 零遙測"
    },
    ja: {
      title: "agent-bridge — ローカル Rust PTY マルチエージェント実行基盤",
      nav_features: "特長",
      nav_matrix: "2×3 マトリクス",
      nav_webui: "WebUI",
      nav_compare: "競合比較",
      nav_install: "導入",
      nav_faq: "FAQ",
      hero_badge: "Rust 2024 単一バイナリ · 6プラットフォーム対応 · MIT",
      hero_h1_pre: "単一のローカル Rust PTY 基盤で",
      hero_h1_grad: "すべての AI コーディングエージェントを連携",
      hero_sub: "Antigravity や Codex から Codex・Grok Build・Pi Agent を直接オーケストレーション。15言語対応ライブ WebUI とネイティブ egui ターミナルを搭載。",
      cta_start: "30秒で開始",
      cta_github: "GitHub",
      copy: "コピー",
      copied: "コピー完了",
      pillars_title: "agent-bridge が選ばれる理由",
      pillars_sub: "Python 環境や Node 常駐サーバーは不要。単一 Rust バイナリで堅牢なマルチエージェント協調を実現。",
      p1_t: "依存ゼロの単一 Rust バイナリ",
      p1_d: "Win / macOS / Linux (x64 & arm64) 向けの単一バイナリに WebUI を内蔵。",
      p2_t: "常駐インタラクティブ PTY",
      p2_d: "バックグラウンド PTY を維持し、WebSocket ストリーミングと WebUI / egui での即時キーボード介入に対応。",
      p3_t: "2×3 デュアルホスト・マトリクス",
      p3_d: "Antigravity と Codex の双方を監督役として Codex / Grok / Pi を安全に呼び出し可能。",
      p4_t: "Windows 徹底強化",
      p4_d: "exebox-* -1073741502、.cmd 引数破損、PasteBurst 問題を解決し Job Object で確実に回収。",
      matrix_title: "インタラクティブ 2×3 ディスパッチ・マトリクス",
      matrix_sub: "製品ノードやルートをクリックして、監督役・PTY ハブ・ワーカー間の接続を確認できます。",
      route_agy_codex: "Antigravity が設計と差分レビューを担当し、Codex が隔離ワークツリーで実装・テストを実行します。",
      route_agy_grok: "Antigravity が計画とゲートを担い、Grok Build が 14 種類のフックで進捗を通知します。",
      route_agy_pi: "Antigravity から Pi Agent を呼び出し、~/.pi/ には一切触れず専用 -e 拡張で連携します。",
      route_codex_grok: "Codex が計画・最終検証を行い、Grok Build へ実装を委任します。",
      route_codex_pi: "Codex から Pi Agent をオンデマンド呼び出し（--model パススルー対応）。",
      loop_title: "検証ループ：Plan → PTY → Gate → Challenge",
      loop_sub: "監督役が仕様と検証ゲートを握り、ワーカーは永続 PTY 内で反復修正を行います。",
      webui_title: "内蔵 WebUI & ネイティブデスクトップ端末",
      webui_sub: "Tabler + xterm.js（15言語・RTL対応）と eframe/egui 端末。ウィンドウを閉じてもワーカーは継続します。",
      btn_dark: "🌙 ダークテーマ",
      btn_light: "☀️ ライトテーマ",
      btn_reset_demo: "↺ デモをリセット",
      btn_open_tab: "↗ 新しいタブで開く",
      webui_live_hint: "実物 agent-bridge WebUI (React + Tabler + xterm.js)",
      hardening_title: "Windows & クロスプラットフォーム堅牢化",
      hardening_sub: "実運用のトラブルシュートから生まれた回帰テスト付きの安全機構。",
      arch_title: "システムアーキテクチャ",
      arch_sub: "ローカル IPC を優先し、制限環境ではトークン認証付きループバック HTTP へ自動フォールバック。",
      cmp_title: "GitHub 類似プロジェクト比較（Star 順）",
      cmp_sub: "技術スタック・対応ルート・永続 PTY・ライブ UI 介入機能の比較（2026年12月時点）。",
      th_proj: "プロジェクト",
      th_star: "★ Star",
      th_stack: "技術スタック",
      th_scope: "対応ルート",
      th_exec: "実行モデル",
      th_ui: "ライブ UI / 介入",
      th_win: "Windows 対策",
      install_title: "クイックスタート",
      install_sub: "pnpm / npm / Cargo または AI エージェントへのプロンプトで即座に導入できます。",
      tab_prompt: "AI プロンプト",
      faq_title: "よくある質問 (FAQ)",
      q1: "なぜ単発の codex exec ではなく永続 Rust PTY デーモンなのですか？",
      a1: "単発実行はターン間の TUI 状態を失います。永続 PTY により多段階の差し戻しと人間による即時介入が可能になります。",
      q2: "agent-bridge install は既存の Codex や Pi 設定を上書きしますか？",
      a2: "いいえ。~/.codex/hooks.json は非破壊マージを行い、~/.pi/ には一切書き込みません。",
      q3: "WebUI や egui ウィンドウを閉じるとワーカーも終了しますか？",
      a3: "いいえ。ビューが切り離されるだけでバックグラウンド実行は継続します。",
      q4: "この公式サイトはどこでホスティングされていますか？",
      a4: "リポジトリの docs/ ディレクトリから GitHub Pages として配信されています。",
      footer_note: "MIT ライセンス · 100% ローカル動作 · テレメトリなし"
    },
    ko: {
      title: "agent-bridge — 로컬 Rust PTY 멀티 에이전트 런타임",
      nav_features: "핵심 강점",
      nav_matrix: "2×3 매트릭스",
      nav_webui: "WebUI",
      nav_compare: "경쟁 비교",
      nav_install: "빠른 설치",
      nav_faq: "FAQ",
      hero_badge: "Rust 2024 단일 바이너리 · 6개 플랫폼 · MIT 라이선스",
      hero_h1_pre: "하나의 로컬 Rust PTY 런타임으로",
      hero_h1_grad: "모든 AI 코딩 에이전트를 하나로",
      hero_sub: "Antigravity 또는 Codex에서 Codex, Grok Build, Pi Agent를 오케스트레이션하세요. 15개 언어 지원 실시간 WebUI와 네이티브 egui 데스크톱 터미널을 제공합니다.",
      cta_start: "30초 설치",
      cta_github: "GitHub 저장소",
      copy: "복사",
      copied: "복사됨",
      pillars_title: "왜 agent-bridge인가",
      pillars_sub: "Python 가상환경이나 Node 데몬 없이 단일 네이티브 바이너리로 안정적인 멀티 에이전트 협업을 제공합니다.",
      p1_t: "무의존성 단일 Rust 바이너리",
      p1_d: "Win / macOS / Linux (x64 & arm64)용 프리빌드 바이너리에 WebUI 자산을 내장했습니다.",
      p2_t: "영속형 인터랙티브 PTY",
      p2_d: "백그라운드 PTY 세션을 유지하며 WebSocket 스트리밍과 WebUI / egui 키보드 개입을 지원합니다.",
      p3_t: "2×3 듀얼 호스트 매트릭스",
      p3_d: "Antigravity와 Codex가 감독자로 동작하며 ~/.pi/를 건드리지 않고 Codex, Grok, Pi를 호출합니다.",
      p4_t: "Windows 실전 하드닝",
      p4_d: "exebox-* -1073741502, .cmd 인자 깨짐, PasteBurst 문제를 해결하고 Job Object로 프로세스 트리를 정리합니다.",
      matrix_title: "인터랙티브 2×3 디스패치 매트릭스",
      matrix_sub: "제품 노드나 경로를 클릭하여 감독자, PTY 허브, 워커 간의 연결 관계를 확인하세요.",
      route_agy_codex: "Antigravity가 설계와 Diff 검증을 맡고, Codex가 격리된 워크트리에서 구현 및 테스트를 수행합니다.",
      route_agy_grok: "Antigravity가 계획과 게이트를 담당하고 Grok Build가 14개 라이프사이클 훅으로 진행 상황을 보고합니다.",
      route_agy_pi: "Antigravity가 ~/.pi/ 수정 없이 전용 -e 확장으로 Pi Agent를 호출합니다.",
      route_codex_grok: "Codex가 계획 및 최종 검증을 맡고 Grok Build에 작업을 위임합니다.",
      route_codex_pi: "Codex가 --model 패스스루와 함께 Pi Agent를 온디맨드로 호출합니다.",
      loop_title: "적대적 검증 루프: Plan → PTY → Gate → Challenge",
      loop_sub: "감독자가 계획과 검증 게이트를 유지하고 워커는 영속 PTY에서 반복 수정합니다.",
      webui_title: "내장 WebUI 및 네이티브 데스크톱 터미널",
      webui_sub: "Tabler + xterm.js(15개 언어 + RTL) 및 eframe/egui 터미널. 창을 닫아도 워커는 종료되지 않습니다.",
      btn_dark: "🌙 다크 테마",
      btn_light: "☀️ 라이트 테마",
      btn_reset_demo: "↺ 데모 초기화",
      btn_open_tab: "↗ 새 창으로 열기",
      webui_live_hint: "실제 agent-bridge WebUI (React + Tabler + xterm.js)",
      hardening_title: "Windows 및 크로스 플랫폼 엔지니어링 강화",
      hardening_sub: "모든 방어 로직은 실제 장애 복기 및 자동화된 회귀 테스트로 보호됩니다.",
      arch_title: "시스템 아키텍처",
      arch_sub: "로컬 IPC를 우선 사용하며 제한된 환경에서는 토큰 인증 루프백 HTTP로 자동 폴백합니다.",
      cmp_title: "GitHub 유사 프로젝트 비교 (Star 높은 순)",
      cmp_sub: "스택, 라우팅 범위, 영속 PTY 및 실시간 개입 기능을 기준으로 비교했습니다 (2026년 12월).",
      th_proj: "프로젝트",
      th_star: "★ Star",
      th_stack: "스택",
      th_scope: "라우팅 범위",
      th_exec: "실행 모델",
      th_ui: "실시간 UI / 개입",
      th_win: "Windows 대응",
      install_title: "30초 만에 시작하기",
      install_sub: "pnpm, npm, Cargo 빌드 또는 AI 에이전트 프롬프트로 바로 설치하세요.",
      tab_prompt: "AI 프롬프트",
      faq_title: "자주 묻는 질문 (FAQ)",
      q1: "왜 일회성 codex exec 대신 영속 Rust PTY 데몬을 사용하나요?",
      a1: "일회성 실행은 턴 간 TUI 상태가 사라집니다. 영속 PTY를 통해 다회차 반려 및 실시간 키보드 개입이 가능합니다.",
      q2: "agent-bridge install이 기존 Codex나 Pi 설정을 덮어쓰나요?",
      a2: "아니요. ~/.codex/hooks.json은 비파괴 병합을 수행하며 ~/.pi/에는 절대 쓰지 않습니다.",
      q3: "WebUI나 egui 창을 닫으면 워커가 종료되나요?",
      a3: "아니요. 뷰만 분리되며 백그라운드 워커는 계속 실행됩니다.",
      q4: "이 공식 사이트는 어떻게 호스팅되나요?",
      a4: "저장소의 docs/ 디렉터리에서 GitHub Pages로 제공됩니다.",
      footer_note: "MIT 라이선스 · 100% 로컬 우선 · 텔레메트리 없음"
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
    });
    document.querySelectorAll("#matrix-graph .graph-node").forEach((node) => {
      const id = node.getAttribute("data-node");
      node.classList.toggle("active", id === "hub" || id === route.supNode || id === route.wrkNode);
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

    document.getElementById("matrix-graph")?.addEventListener("click", (e) => {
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
