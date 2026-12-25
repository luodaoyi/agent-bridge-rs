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
        ...[
          ["agy-codex-9646ccf7-1", "AGY · Release v0.14 Gate", "agy:9646ccf7-1fb6-4601-b5e8", "agy", "codex", "running", "working", "Working | Verify v0.14 release gate", 39980],
          ["agy-pi-9646ccf7-2", "AGY · Release v0.14 Gate", "agy:9646ccf7-1fb6-4601-b5e8", "agy", "pi", "idle", "done", "Ready | Confirm Pi isolation", 43812],
          ["agy-dsh-9646ccf7-3", "AGY · Release v0.14 Gate", "agy:9646ccf7-1fb6-4601-b5e8", "agy", "dsh", "idle", "done", "Completed | Headless JSONL regression summary", 46108],
          ["codex-opencode-019c7a42-1", "Codex · Cross-Model Audit", "codex:019c7a42-9b12-7731", "codex", "opencode", "running", "working", "Working | Standalone JSONL diff boundary audit", 50122],
          ["codex-agy-019c7a42-2", "Codex · Cross-Model Audit", "codex:019c7a42-9b12-7731", "codex", "agy", "idle", "done", "Completed | Headless JSON contract check", 51840],
          ["codex-dsh-019c7a42-3", "Codex · Cross-Model Audit", "codex:019c7a42-9b12-7731", "codex", "dsh", "idle", "done", "Completed | Windows Electron shim verification", 52910],
          ["codex-pi-019c7a42-4", "Codex · Cross-Model Audit", "codex:019c7a42-9b12-7731", "codex", "pi", "running", "waiting", "Waiting | Hold for audit sign-off", 54016],
        ].map(([session, owner, client_session_id, client_kind, worker, phase, activity, title, process_id], index) => ({
          session, owner, client_session_id, client_kind, client_state: "connected", worker, phase, activity, title, process_id,
          cwd: "D:\\sources\\repos-new\\gh\\agent-bridge-rs",
          hook_event: activity === "waiting" ? "user_prompt_submit" : phase === "running" ? "post_tool_use" : "stop",
          hook_at_ms: now - 1500 - index * 900,
          created_at_ms: now - 90000 + index * 5000,
          updated_at_ms: now - 1500 - index * 900,
          client_lease_ms: 600000,
          orphan_grace_ms: 1800000,
          rows: 26,
          cols: 110,
          ...(activity === "waiting" ? { waiting_reason: "Waiting for audit sign-off" } : {}),
        })),
      ],
      logs: Object.fromEntries([
        ["agy-codex-9646ccf7-1", "\x1b[1;36m>_\x1b[0m \x1b[1mOpenAI Codex\x1b[0m \x1b[90m(agent-bridge v0.14.0 · IPC: agent-bridge-runtime-v1)\x1b[0m\r\n\x1b[90m   D:\\sources\\repos-new\\gh\\agent-bridge-rs\x1b[0m\r\n\r\n\x1b[48;5;236m \x1b[37m› Verify the 2-Host × 5-Worker matrix, shim unwrapping, and docs parity for v0.14.0.\x1b[0m\r\n\r\n\x1b[32m• Explored\x1b[0m\r\n  \x1b[90m└ Read AGENTS.md, src/worker/dsh.rs, docs/app.js\x1b[0m\r\n\r\n\x1b[36m• Running checks\x1b[0m\r\n  \x1b[90m└ cargo test --all-targets --locked\x1b[0m\r\n  \x1b[32m✓\x1b[0m Codex (PTY)    · hooks.json non-destructive merge\r\n  \x1b[32m✓\x1b[0m Pi (PTY)       · private -e extension (zero ~/.pi/ write)\r\n  \x1b[32m✓\x1b[0m OpenCode       · standalone JSONL (--model passthrough)\r\n  \x1b[32m✓\x1b[0m AGY CLI        · headless JSON (session --settings)\r\n  \x1b[32m✓\x1b[0m DSH (DeepSeek) · headless JSONL (UTF-8 stdin + EOF)\r\n\r\n\x1b[32m✓ Worked for 18s\x1b[0m \x1b[90m· Toggle Keyboard in top bar for interactive PTY takeover.\x1b[0m\r\n"],
        ["agy-pi-9646ccf7-2", "\x1b[1;35mpi-agent\x1b[0m \x1b[90m· release gate\x1b[0m\r\n~/.pi/ config status: \x1b[32muntouched (read-only isolation verified)\x1b[0m\r\n\r\n\x1b[32m✓\x1b[0m Pi worker completed its release-gate check.\r\n"],
        ["agy-dsh-9646ccf7-3", "\x1b[1;34mdsh-headless\x1b[0m \x1b[90m· dsh --profile headless --json -\x1b[0m\r\n$ dsh --profile headless --json - < prompt.txt\r\n\x1b[36m{\"type\":\"session\",\"sessionId\":\"agy-dsh-9646ccf7-3\"}\x1b[0m\r\n\x1b[33m{\"type\":\"status\",\"phase\":\"turn_start\"}\x1b[0m\r\n\x1b[90m{\"type\":\"tool_call\",\"id\":\"read-1\",\"name\":\"read\",\"arguments\":{\"path\":\"release-gate.md\"}}\x1b[0m\r\n\x1b[90m{\"type\":\"tool_result\",\"id\":\"read-1\",\"text\":\"release gate notes\"}\x1b[0m\r\n\x1b[32m{\"type\":\"final\",\"sessionId\":\"agy-dsh-9646ccf7-3\",\"reason\":{\"kind\":\"completed\"},\"text\":\"Release gate notes reviewed.\"}\x1b[0m\r\n"],
        ["codex-opencode-019c7a42-1", "\x1b[1;33mopencode\x1b[0m \x1b[90m· standalone JSONL\x1b[0m\r\n$ opencode run --standalone --format json -- validate the cross-model audit\r\n\x1b[36m{\"type\":\"step_start\",\"timestamp\":1,\"sessionID\":\"codex-opencode-019c7a42-1\",\"part\":{\"type\":\"step-start\",\"sessionID\":\"codex-opencode-019c7a42-1\"}}\x1b[0m\r\n\x1b[90m{\"type\":\"text\",\"sessionID\":\"codex-opencode-019c7a42-1\",\"part\":{\"type\":\"text\",\"sessionID\":\"codex-opencode-019c7a42-1\",\"text\":\"Cross-model audit checks completed.\"}}\x1b[0m\r\n\x1b[32m{\"type\":\"step_finish\",\"timestamp\":1,\"sessionID\":\"codex-opencode-019c7a42-1\",\"part\":{\"type\":\"step-finish\",\"sessionID\":\"codex-opencode-019c7a42-1\",\"messageID\":\"msg_final\",\"reason\":\"stop\"}}\x1b[0m\r\n"],
        ["codex-agy-019c7a42-2", "\x1b[1;36magy-cli\x1b[0m \x1b[90m· --output-format json\x1b[0m\r\n$ agy --output-format json --disable-slash-commands --no-server --settings '{\"agentMode\":\"\"}' --print \"Validate AGY handoff\"\r\n\x1b[36m{\"conversation_id\":\"codex-agy-019c7a42-2\",\"status\":\"SUCCESS\",\"response\":\"AGY handoff receipt matches the audit contract.\"}\x1b[0m\r\n"],
        ["codex-dsh-019c7a42-3", "\x1b[1;34mdsh-headless\x1b[0m \x1b[90m· dsh --profile headless --json -\x1b[0m\r\n$ dsh --profile headless --json - < prompt.txt\r\n\x1b[36m{\"type\":\"session\",\"sessionId\":\"codex-dsh-019c7a42-3\"}\x1b[0m\r\n\x1b[33m{\"type\":\"status\",\"phase\":\"turn_start\"}\x1b[0m\r\n\x1b[90m{\"type\":\"text\",\"text\":\"Checking headless completion envelope.\"}\x1b[0m\r\n\x1b[32m{\"type\":\"final\",\"sessionId\":\"codex-dsh-019c7a42-3\",\"reason\":{\"kind\":\"completed\"},\"text\":\"Headless completion envelope validated.\"}\x1b[0m\r\n"],
        ["codex-pi-019c7a42-4", "\x1b[1;35mpi-agent\x1b[0m \x1b[90m· waiting\x1b[0m\r\n\r\n\x1b[33m❯ Waiting for audit sign-off...\x1b[0m\r\n"],
      ]),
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
          current: "0.14.0",
          latest: "0.14.0",
          update_available: false,
          release_url: "https://github.com/luodaoyi/agent-bridge-rs/releases/latest",
          checked_at_ms: Date.now(),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (path === "/api/server" && method === "GET") {
      return new Response(
        JSON.stringify({
          running: true,
          pid: 17024,
          version: "0.14.0",
          installed_version: "0.14.0",
          upgrade_available: false,
          active_sessions: state.sessions.length,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (path === "/api/server/restart" && method === "POST") {
      return new Response(
        JSON.stringify({ restarting: true, active_sessions: state.sessions.length }),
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
      const session = state.sessions.find((item) => item.session === msg.session);
      if (msg.type === "terminal_resize") {
        setTimeout(() => {
          this.dispatchMessage(
            JSON.stringify({
              type: "resize_result",
              id: msg.id,
              session: msg.session,
              ok: Boolean(session),
              ...(!session ? { error: "session not found" } : {}),
            }),
          );
        }, 10);
        return;
      }
      if (msg.type === "terminal_input") {
        setTimeout(() => {
          if (!session || !["codex", "pi"].includes(session.worker)) {
            this.dispatchMessage(
              JSON.stringify({
                type: "input_result",
                id: msg.id,
                session: msg.session,
                ok: false,
                error: !session
                  ? "session not found"
                  : "interactive input is unavailable for headless workers",
              }),
            );
            return;
          }
          const text = decodeBase64Utf8(msg.data_base64 || "");
          const buf = (state.inputBuffers[msg.session] || "") + text;
          if (text.includes("\r") || text.includes("\n")) {
            const cmd = buf.replace(/[\r\n]+/g, "").trim();
            state.inputBuffers[msg.session] = "";
            if (!cmd) {
              appendTerminalOutput(msg.session, "\r\n❯ ");
              this.dispatchMessage(
                JSON.stringify({
                  type: "input_result",
                  id: msg.id,
                  session: msg.session,
                  ok: true,
                }),
              );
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
          this.dispatchMessage(
            JSON.stringify({
              type: "input_result",
              id: msg.id,
              session: msg.session,
              ok: true,
            }),
          );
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
