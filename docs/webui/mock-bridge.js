(() => {
  function encodeBase64Utf8(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 1) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
  }

  function decodeBase64Utf8(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }

  function createInitialState() {
    const now = Date.now();
    return {
      sessions: [
        {
          session: "gbt-857c-1a21cbb579f-1",
          owner: "agent-bridge Showcase",
          client_session_id: "agy:81610fd2-f1b1-44d0-8f85-4a90d2124883",
          client_kind: "agy",
          client_state: "connected",
          worker: "codex",
          phase: "idle",
          activity: "done",
          title: "Ready | Summarize three supported flows",
          pid: 39980,
          cwd: "D:\\sources\\repos-new\\gh\\agent-bridge-rs",
          hook_event: "stop",
          hook_at_ms: now - 4000,
          created_at_ms: now - 60000,
          updated_at_ms: now - 4000,
          client_lease_ms: 120000,
          orphan_grace_ms: 600000,
        },
        {
          session: "grok-912e-4f0b12a88c-2",
          owner: "agent-bridge Showcase",
          client_session_id: "agy:81610fd2-f1b1-44d0-8f85-4a90d2124883",
          client_kind: "agy",
          client_state: "connected",
          worker: "grok",
          phase: "running",
          activity: "working",
          title: "Running | Verify dual-channel hook fallback",
          pid: 41204,
          cwd: "D:\\sources\\repos-new\\gh\\agent-bridge-rs\\.worktrees\\issue-42",
          hook_event: "post_tool_use",
          tool_name: "cargo test",
          hook_at_ms: now - 1500,
          created_at_ms: now - 45000,
          updated_at_ms: now - 1500,
          client_lease_ms: 120000,
          orphan_grace_ms: 600000,
        },
        {
          session: "pi-304a-7c9d81b44e-3",
          owner: "agent-bridge Showcase",
          client_session_id: "agy:81610fd2-f1b1-44d0-8f85-4a90d2124883",
          client_kind: "agy",
          client_state: "connected",
          worker: "pi",
          phase: "running",
          activity: "waiting",
          waiting_reason: "Waiting for supervisor review or interactive input",
          title: "Waiting | Audit zero ~/.pi/ config isolation",
          pid: 43812,
          cwd: "D:\\sources\\repos-new\\gh\\agent-bridge-rs",
          hook_event: "user_prompt_submit",
          hook_at_ms: now - 8000,
          created_at_ms: now - 30000,
          updated_at_ms: now - 8000,
          client_lease_ms: 120000,
          orphan_grace_ms: 600000,
        },
        {
          session: "pi-772b-0e5a22c91f-4",
          owner: "CLI Orchestrator",
          client_session_id: "codex:019c7a42-9b12-7731-a014",
          client_kind: "codex",
          client_state: "connected",
          worker: "pi",
          phase: "idle",
          activity: "done",
          title: "Ready | Audit Cargo.toml dependency hygiene",
          pid: 50122,
          cwd: "D:\\sources\\repos-new\\gh\\agent-bridge-rs",
          hook_event: "stop",
          hook_at_ms: now - 18000,
          created_at_ms: now - 90000,
          updated_at_ms: now - 18000,
          client_lease_ms: 120000,
          orphan_grace_ms: 600000,
        },
      ],
      logs: {
        "gbt-857c-1a21cbb579f-1":
          "\x1b[1;36m>_\x1b[0m \x1b[1mOpenAI Codex\x1b[0m \x1b[90m(v0.172.0)\x1b[0m\r\n" +
          "   \x1b[90mD:\\sources\\repos-new\\gh\\agent-bridge-rs\x1b[0m\r\n\r\n" +
          "\x1b[48;5;236m \x1b[37m› Read README.md and reply with a concise 3-bullet summary of the supported flows.\x1b[0m\r\n\r\n" +
          "\x1b[32m• Explored\x1b[0m\r\n" +
          "  \x1b[90m└ Read README.md\x1b[0m\r\n\r\n" +
          "  • \x1b[1;33mCodex → Grok\x1b[0m: Codex plans & verifies while Grok implements.\r\n" +
          "  • \x1b[1;36mAGY → Codex\x1b[0m: Antigravity plans & challenges while Codex edits in worktree.\r\n" +
          "  • \x1b[1;35mAGY → Pi\x1b[0m: Antigravity dispatches Pi Agent with zero ~/.pi/ mutation.\r\n\r\n" +
          "\x1b[32m✓ Worked for 17s\x1b[0m \x1b[90m· Toggle Keyboard in top bar to type interactively!\x1b[0m\r\n",
        "grok-912e-4f0b12a88c-2":
          "\x1b[1;33mgrok-build\x1b[0m \x1b[90mv0.8.4 · IPC: agent-bridge-runtime-v1\x1b[0m\r\n\r\n" +
          "\x1b[36m[pre_tool_use]\x1b[0m edit_file src/hooks/http_fallback.rs\r\n" +
          "\x1b[36m[post_tool_use]\x1b[0m cargo test hooks::tests --locked\r\n" +
          "  \x1b[90mrunning 12 tests\x1b[0m\r\n" +
          "  test hooks::tests::loopback_hook_url_parser_accepts_only_loopback ... \x1b[32mok\x1b[0m\r\n" +
          "  test hooks::tests::builds_fast_and_encoded_windows_hook_commands ... \x1b[32mok\x1b[0m\r\n" +
          "  \x1b[32mtest result: ok. 12 passed; 0 failed\x1b[0m\r\n\r\n" +
          "\x1b[33m⠋ Streaming live output over ws://127.0.0.1:47654/api/events...\x1b[0m\r\n",
        "pi-304a-7c9d81b44e-3":
          "\x1b[1;35mpi-agent\x1b[0m \x1b[90m· invoke-only (-e private runtime extension)\x1b[0m\r\n" +
          "~/.pi/ config status: \x1b[32muntouched (read-only isolation verified)\x1b[0m\r\n\r\n" +
          "\x1b[33m❯ Waiting for supervisor challenge or interactive takeover...\x1b[0m\r\n",
        "pi-772b-0e5a22c91f-4":
          "\x1b[1;35mpi-agent\x1b[0m \x1b[90m--model anthropic/claude-sonnet-4\x1b[0m\r\n" +
          "\x1b[32m✓\x1b[0m Audited Cargo.lock & Cargo.toml: zero unused features.\r\n" +
          "\x1b[32m✓\x1b[0m Ready for close-client cleanup.\r\n",
      },
      cursors: {},
      inputBuffers: {},
    };
  }

  let state = createInitialState();
  const activeSockets = new Set();

  function buildFullTerminalFrames() {
    return state.sessions.map((s) => {
      const text = state.logs[s.session] || "";
      const b64 = encodeBase64Utf8(text);
      state.cursors[s.session] = text.length;
      return {
        session: s.session,
        reset: true,
        cursor: 0,
        next_cursor: text.length,
        data_base64: b64,
      };
    });
  }

  function broadcastSessions(terminals = []) {
    const payload = JSON.stringify({
      type: "sessions",
      sessions: state.sessions,
      terminals,
    });
    for (const sock of activeSockets) {
      if (sock.readyState === 1) {
        sock.dispatchMessage(payload);
      }
    }
  }

  function appendTerminalOutput(sessionId, text) {
    const prev = state.logs[sessionId] || "";
    const cursor = prev.length;
    state.logs[sessionId] = prev + text;
    const nextCursor = state.logs[sessionId].length;
    state.cursors[sessionId] = nextCursor;
    const s = state.sessions.find((item) => item.session === sessionId);
    if (s) {
      s.updated_at_ms = Date.now();
      s.hook_at_ms = Date.now();
      s.hook_event = "post_tool_use";
    }
    broadcastSessions([
      {
        session: sessionId,
        reset: false,
        cursor,
        next_cursor: nextCursor,
        data_base64: encodeBase64Utf8(text),
      },
    ]);
  }

  const origFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const path = new URL(url, window.location.origin).pathname;
    const method = (init?.method || "GET").toUpperCase();

    if (path === "/api/sessions" && method === "GET") {
      return new Response(JSON.stringify(state.sessions), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (path === "/api/version" && method === "GET") {
      return new Response(
        JSON.stringify({
          current: "0.10.0",
          latest: "0.10.0",
          update_available: false,
          release_url: "https://github.com/luodaoyi/agent-bridge-rs/releases/latest",
          checked_at_ms: Date.now(),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    const sessMatch = path.match(/^\/api\/sessions\/([^/]+)\/close$/);
    if (sessMatch && method === "POST") {
      const id = decodeURIComponent(sessMatch[1]);
      state.sessions = state.sessions.filter((s) => s.session !== id);
      setTimeout(() => broadcastSessions(), 40);
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const clientMatch = path.match(/^\/api\/clients\/([^/]+)\/close$/);
    if (clientMatch && method === "POST") {
      const cid = decodeURIComponent(clientMatch[1]);
      state.sessions = state.sessions.filter((s) => s.client_session_id !== cid);
      setTimeout(() => broadcastSessions(), 40);
      return new Response(JSON.stringify({ closed: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    const ownerMatch = path.match(/^\/api\/owners\/([^/]+)\/close$/);
    if (ownerMatch && method === "POST") {
      const owner = decodeURIComponent(ownerMatch[1]);
      state.sessions = state.sessions.filter((s) => s.owner !== owner);
      setTimeout(() => broadcastSessions(), 40);
      return new Response(JSON.stringify({ closed: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return origFetch(input, init);
  };

  class MockWebSocket extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 0; // CONNECTING
      activeSockets.add(this);
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1; // OPEN
        const openEvt = new Event("open");
        this.onopen?.(openEvt);
        this.dispatchEvent(openEvt);
        this.dispatchMessage(
          JSON.stringify({
            type: "sessions",
            sessions: state.sessions,
            terminals: buildFullTerminalFrames(),
          }),
        );
      }, 30);
    }

    dispatchMessage(data) {
      const msgEvt = new MessageEvent("message", { data });
      this.onmessage?.(msgEvt);
      this.dispatchEvent(msgEvt);
    }

    send(raw) {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg.type === "terminal_resize") {
        setTimeout(() => {
          this.dispatchMessage(
            JSON.stringify({
              type: "resize_result",
              id: msg.id,
              session: msg.session,
              ok: true,
            }),
          );
        }, 10);
        return;
      }
      if (msg.type === "terminal_input") {
        setTimeout(() => {
          this.dispatchMessage(
            JSON.stringify({
              type: "input_result",
              id: msg.id,
              session: msg.session,
              ok: true,
            }),
          );
          const text = decodeBase64Utf8(msg.data_base64 || "");
          const buf = (state.inputBuffers[msg.session] || "") + text;
          if (text.includes("\r") || text.includes("\n")) {
            const cmd = buf.replace(/[\r\n]+/g, "").trim();
            state.inputBuffers[msg.session] = "";
            if (!cmd) {
              appendTerminalOutput(msg.session, "\r\n❯ ");
              return;
            }
            let reply = `\r\n\x1b[32m[PTY]\x1b[0m executed "${cmd}" -> exit 0 (demo)\r\n`;
            if (cmd === "help") {
              reply = "\r\n\x1b[36mDemo commands:\x1b[0m status, help, cargo test\r\n";
            } else if (cmd === "status") {
              reply = `\r\n\x1b[32m✓\x1b[0m session=${msg.session} lease=active ipc=agent-bridge-runtime-v1\r\n`;
            }
            appendTerminalOutput(msg.session, text.replace(/\r/g, "\r\n") + reply);
          } else {
            state.inputBuffers[msg.session] = buf;
            appendTerminalOutput(msg.session, text);
          }
        }, 15);
      }
    }

    close() {
      this.readyState = 3; // CLOSED
      activeSockets.delete(this);
      const closeEvt = new CloseEvent("close", { code: 1000, wasClean: true });
      this.onclose?.(closeEvt);
      this.dispatchEvent(closeEvt);
    }
  }
  MockWebSocket.CONNECTING = 0;
  MockWebSocket.OPEN = 1;
  MockWebSocket.CLOSING = 2;
  MockWebSocket.CLOSED = 3;
  window.WebSocket = MockWebSocket;

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.type === "ab-demo-reset") {
      state = createInitialState();
      broadcastSessions(buildFullTerminalFrames());
    } else if (data.type === "ab-demo-theme") {
      const theme = data.theme === "light" ? "light" : "dark";
      try {
        localStorage.setItem("agent-bridge-theme", theme);
      } catch {}
      document.documentElement.dataset.theme = theme;
      document.documentElement.dataset.resolvedTheme = theme;
      document.documentElement.dataset.bsTheme = theme;
      document.documentElement.style.colorScheme = theme;
      const meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.content = theme;
    }
  });
})();
