#!/usr/bin/env node

const assert = require('node:assert');
const { spawnSync, spawn } = require('node:child_process');
const { closeSync, chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, readSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: pollDelay } = require('node:timers/promises');

const cliJs = join(__dirname, '..', 'bin', 'cli.js');
const root = join(__dirname, '..');
const targetRoot = process.env.CARGO_TARGET_DIR
  ? resolve(root, process.env.CARGO_TARGET_DIR)
  : join(root, 'target');
const binary = process.env.AGENT_BRIDGE_TEST_BINARY
  ? resolve(root, process.env.AGENT_BRIDGE_TEST_BINARY)
  : join(
      targetRoot,
      'debug',
      process.platform === 'win32' ? 'agent-bridge.exe' : 'agent-bridge'
    );

async function test(name, fn) {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (error) {
    console.error(`✗ ${name}`);
    console.error(error.message);
    process.exit(1);
  }
}

if (!existsSync(binary)) {
  console.log(`⚠ Skipping launcher tests: ${binary} not found (run 'cargo build' first)`);
  process.exit(0);
}

async function poll(fn, message, sleep = pollDelay) {
  for (let waits = 0; waits <= 60; waits++) {
    const value = fn();
    if (value) return value;
    if (waits < 60) await sleep(50);
  }
  assert.fail(typeof message === 'function' ? message() : message);
}

async function runAll() {
  await test('launcher polls after the sixtieth wait without creating a new wait or promoting diagnostics', async () => {
    for (const readyAfter of [59, 60, 61]) {
      const row = { worker: 'grok', pid: 123 };
      const observations = [];
      let waits = 0;
      let diagnostics = 0;
      const result = poll(() => {
        observations.push(waits);
        return waits >= readyAfter ? row : undefined;
      }, () => {
        diagnostics++;
        return 'fixture still missing at the deadline';
      }, async ms => {
        assert.strictEqual(ms, 50);
        waits++;
      });
      if (readyAfter <= 60) {
        assert.strictEqual(await result, row);
      } else {
        await assert.rejects(result, /fixture still missing at the deadline/);
      }
      assert.strictEqual(waits, Math.min(readyAfter, 60));
      assert.deepStrictEqual(observations, Array.from({ length: waits + 1 }, (_, i) => i));
      assert.strictEqual(diagnostics, readyAfter > 60 ? 1 : 0);
    }
  });

  await test('resolves binary via environment override', () => {
  const result = spawnSync(process.execPath, [cliJs, '--version'], {
    env: { ...process.env, AGENT_BRIDGE_BINARY: binary },
    encoding: 'utf8',
  });
  assert(result.status === 0, `should succeed with AGENT_BRIDGE_BINARY override: ${result.stderr}`);
});

  await test('errors when AGENT_BRIDGE_BINARY does not exist', () => {
  const result = spawnSync(process.execPath, [cliJs, '--version'], {
    env: { ...process.env, AGENT_BRIDGE_BINARY: '/nonexistent/agent-bridge' },
    encoding: 'utf8',
  });
  assert(result.status !== 0, 'should fail with nonexistent override');
  assert(result.stderr.includes('not found'), 'should mention not found');
});

  await test('__hook consumes the entire inherited stdin file', () => {
  const home = mkdtempSync(join(tmpdir(), 'agent-bridge-hook-'));
  const input = join(home, 'stdin.json');
  let fd;
  try {
    writeFileSync(input, '{"hookEventName":"Stop","message":"stdin 转发"}\n');
    fd = openSync(input, 'r');
    const result = spawnSync(process.execPath, [cliJs, '__hook', '--worker', 'codex', '--protocol', '5'], {
      cwd: home,
      stdio: [fd, 'pipe', 'pipe'],
      env: {
        ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: home, GROK_HOME: home,
        AGENT_BRIDGE_BINARY: binary, AGENT_BRIDGE_HOME: home, AGENT_BRIDGE_SESSION_ID: '',
      },
      encoding: 'utf8',
    });
    assert.strictEqual(result.status, 0, result.stderr);
    assert.strictEqual(readSync(fd, Buffer.alloc(1), 0, 1, null), 0, '__hook left stdin unread');
  } finally {
    if (fd !== undefined) closeSync(fd);
    rmSync(home, { recursive: true });
  }
});

  // Help dispatch is stateless; a bare "list" may start a detached normal Runtime.
  const argvSmoke = [cliJs, 'read', '--help'];
  await test('passes argv to binary', () => {
    const result = spawnSync(process.execPath, argvSmoke, {
      env: { ...process.env, AGENT_BRIDGE_BINARY: binary },
      encoding: 'utf8',
    });
    assert.strictEqual(result.status, 0, result.stderr);
    assert.match(result.stdout, /--cursor/, 'should forward the read subcommand');
  });

  await test('argv invocation does not block when stdin remains open', () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, argvSmoke, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, AGENT_BRIDGE_BINARY: binary },
    });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('argv invocation blocked while stdin remained open'));
    }, 3000);
    child.on('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on('close', (status) => {
      clearTimeout(timeout);
      try {
        assert.strictEqual(status, 0, `should exit quickly: ${stderr}`);
        assert.match(stdout, /--cursor/, 'should forward read help with stdin open');
        resolve();
      } catch (err) {
        reject(err);
      }
    });
  }));

  await test('read validates limit bounds and supports subcommand --help', () => {
  for (const cmd of ['read', 'output']) {
    const help = spawnSync(process.execPath, [cliJs, cmd, '--help'], {
      env: { ...process.env, AGENT_BRIDGE_BINARY: binary },
      encoding: 'utf8',
    });
    assert(help.status === 0, `${cmd} --help should succeed: ${help.stderr}`);
    assert(help.stdout.includes('1..=65536'), `${cmd} --help should document 1..=65536`);
  }

  for (const bad of ['0', '65537', '200000']) {
    const res = spawnSync(
      process.execPath,
      [cliJs, 'read', '--session', 'gbt-1', '--cursor', '0', '--limit', bad],
      {
        env: { ...process.env, AGENT_BRIDGE_BINARY: binary },
        encoding: 'utf8',
      }
    );
    assert(res.status !== 0, `read --limit ${bad} should fail`);
    assert(
      res.stderr.includes('1') && res.stderr.includes('65536'),
      `read --limit ${bad} should report 1..65536, got: ${res.stderr}`
    );
  }
});

  await test('pi extension captures >64 KiB multi-turn Chinese reports without ANSI corruption', () => {
  const { pathToFileURL } = require('node:url');
  const { readFileSync, mkdirSync } = require('node:fs');
  const extUrl = pathToFileURL(join(root, 'hooks', 'pi', 'agent-bridge-pi.mjs')).href;
  const turnsDir = mkdtempSync(join(tmpdir(), 'agent-bridge-pi-turns-'));
  try {
    mkdirSync(turnsDir, { recursive: true });
    const makeReport = (turn) => {
      const lines = [`BEGIN-TURN-${turn}`];
      for (let i = 1; i <= 700; i += 1) {
        lines.push(
          `[${i}] 第${turn}轮审计条目：中文内容校验与多行排版测试，确保超过六十四千字节时首尾和全部编号完整无缺。`
        );
      }
      lines.push(`END-TURN-${turn}`);
      return lines.join('\n');
    };
    const report1 = makeReport(1);
    const report2 = makeReport(2);
    assert(Buffer.byteLength(report1, 'utf8') > 65536, 'turn 1 must exceed 64 KiB');
    assert(Buffer.byteLength(report2, 'utf8') > 65536, 'turn 2 must exceed 64 KiB');

    const runnerPath = join(turnsDir, 'run-mock-pi.mjs');
    const script = `
      import ext from ${JSON.stringify(extUrl)};
      const handlers = new Map();
      ext({ on(event, fn) { handlers.set(event, fn); } });
      const report1 = ${JSON.stringify(report1)};
      const report2 = ${JSON.stringify(report2)};

      // Turn 1 succeeds despite ANSI redraws simulated in PTY stream.
      handlers.get('agent_start')();
      handlers.get('agent_end')({
        messages: [
          { role: 'user', content: 'run turn 1' },
          { role: 'assistant', content: [{ type: 'text', text: report1 }] },
        ],
      });
      handlers.get('agent_settled')({ aborted: false });

      // Error / empty final stop / aborted turns must NOT publish intermediate toolUse text as a completed turn.
      handlers.get('agent_start')();
      handlers.get('turn_end')({
        turnIndex: 0,
        message: { role: 'assistant', content: [{ type: 'toolCall', name: 'read' }, { type: 'text', text: 'partial intermediate' }] },
      });
      handlers.get('agent_end')({
        messages: [
          { role: 'assistant', content: [{ type: 'toolCall', name: 'read' }, { type: 'text', text: 'partial intermediate' }] },
          { role: 'assistant', stopReason: 'stop', content: [] },
        ],
      });
      handlers.get('agent_settled')({ aborted: false });

      handlers.get('agent_start')();
      handlers.get('agent_end')({
        messages: [{ role: 'assistant', stopReason: 'aborted', content: [{ type: 'text', text: 'aborted text' }] }],
      });
      handlers.get('agent_settled')({ aborted: false });

      handlers.get('agent_start')();
      handlers.get('turn_end')({
        turnIndex: 0,
        message: { role: 'assistant', content: 'cancelled on settle' },
      });
      handlers.get('agent_settled')({ aborted: true });

      // Simulate extension reload (new instance) + Turn 2: must write turn-2.txt, NOT overwrite turn-1.txt.
      const reloadedHandlers = new Map();
      ext({ on(event, fn) { reloadedHandlers.set(event, fn); } });
      reloadedHandlers.get('agent_start')();
      reloadedHandlers.get('turn_end')({
        turnIndex: 1,
        message: { role: 'assistant', content: report2 },
      });
      reloadedHandlers.get('agent_settled')({ aborted: false });
    `;
    writeFileSync(runnerPath, script, 'utf8');
    const run = spawnSync(process.execPath, [runnerPath], {
      env: {
        ...process.env,
        AGENT_BRIDGE_BIN: binary,
        AGENT_BRIDGE_SESSION_ID: '00000000-0000-4000-8000-000000000087',
        AGENT_BRIDGE_TURNS_DIR: turnsDir,
      },
      encoding: 'utf8',
    });
    assert(run.status === 0, `mock pi runner failed: ${run.error?.message || run.stderr}`);

    const out1 = readFileSync(join(turnsDir, 'turn-1.txt'), 'utf8');
    const out2 = readFileSync(join(turnsDir, 'turn-2.txt'), 'utf8');
    assert.strictEqual(out1, report1);
    assert.strictEqual(out2, report2);
    assert(!out1.includes('\x1b['), 'turn 1 transcript must not contain ANSI escapes');
    assert(!out2.includes('\x1b['), 'turn 2 transcript must not contain ANSI escapes');
  } finally {
    rmSync(turnsDir, { recursive: true, force: true });
  }
});

  await test('pi-extension unit suite passes', () => {
  const result = spawnSync(
    process.execPath,
    ['--test', join(__dirname, 'pi-extension.test.mjs'), join(__dirname, 'pi-policy.test.mjs')],
    { encoding: 'utf8' }
  );
  assert.strictEqual(
    result.status,
    0,
    `pi-extension.test.mjs failed:\n${result.stdout}\n${result.stderr}`
  );
});


  await test('binary e2e: existing host and Worker matrix starts only synthetic subprocesses', async () => {
    const { realpathSync: { native: realPath } } = require('node:fs');
    const { delimiter } = require('node:path');
    const { once } = require('node:events');
    const { setTimeout: delay } = require('node:timers/promises');
    const home = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'ab-matrix-'));
    let runtime, stopped, bridge, owned = false;
    try {
      const cwd = join(home, 'worker cwd');
      mkdirSync(cwd);
      // The Windows runner may spell the same directory using a DOS 8.3 alias.
      const expectedCwd = realPath(cwd);
      const trace = join(home, 'worker-trace.jsonl');
      const grokEntered = join(home, 'grok-js-entered-');
      const grokEffort = join(home, 'fixture-grok-effort');
      const permissionPrompt = 'fixture structured permission';
      const permissionTrace = join(home, 'permission-events');
      const permissionStage = join(home, 'permission-stage');
      const versionOverride = join(home, 'fixture-version');
      const agyHelpVariant = join(home, 'agy-help-variant');
      const openCodeHelp = join(home, 'opencode-help');
      const geminiHelpVariant = join(home, 'gemini-help-variant');
      const geminiPrivateDiagnostic = 'synthetic-gemini-private-diagnostic';
      const cursorModel = 'fixture-cursor-model';
      const cursorBlocked = 'Cursor fixture waits for permission';
      const cursorBin = 'CURSOR_AGENT_BIN';
      const kimiModeFile = join(home, 'kimi-permission-mode');
      const kimiTrace = join(home, 'kimi-acp.jsonl');
      const kimiFixture = join(home, 'node_modules', 'kimi-acp.cjs');
      const kimiModel = 'fixture-kimi-model';
      const hostKeys = [
        'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_TRAJECTORY_ID', 'ANTIGRAVITY_AGENT',
        'CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'AGENT_BRIDGE_CLIENT_KIND', 'AGENT_BRIDGE_CLIENT_SESSION_ID',
      ];
      const isoEnv = {
        ...process.env,
        HOME: home, USERPROFILE: home, LOCALAPPDATA: home, CODEX_HOME: join(home, 'codex-state'),
        GROK_HOME: join(home, 'grok-state'), AGENT_BRIDGE_HOME: join(home, 'bridge'),
        XDG_RUNTIME_DIR: home, USERNAME: 'ab-matrix-' + process.pid, USERDOMAIN: 'local',
        AGENT_BRIDGE_WEB_ADDR: '127.0.0.1:0',
        PATH: home + delimiter + process.env.PATH,
      };
      for (const name of [...hostKeys, 'AGENT_BRIDGE_SESSION_ID', 'AGENT_BRIDGE_WORKER']) delete isoEnv[name];
      mkdirSync(join(home, 'node_modules'));
      writeFileSync(kimiFixture, readFileSync(join(root, 'test', 'fixtures', 'kimi-acp.cjs')));
      const makeStub = (worker) => {
        const script = join('node_modules', worker + '-stub.cjs');
        writeFileSync(join(home, script), [
          ...(process.platform === 'win32' && worker === 'grok' ? [
            'try { require("node:fs").writeFileSync(' + JSON.stringify(grokEntered) + ' + process.pid, ""); } catch {}',
          ] : []),
          "const { appendFileSync } = require('node:fs');",
          'const argv = process.argv.slice(2);',
          'appendFileSync(' + JSON.stringify(trace) + ', JSON.stringify({ worker: ' + JSON.stringify(worker) +
            ', argv, cwd: process.cwd(), pid: process.pid, marker: process.env.AGENT_BRIDGE_WORKER ?? null,' +
            ' session: process.env.AGENT_BRIDGE_SESSION_ID ?? null, inheritedHost: ' + JSON.stringify(hostKeys) +
            '.some(key => Object.hasOwn(process.env, key)) }) + "\\n");',
          'if (argv.includes("--version")) { const file = ' + JSON.stringify(versionOverride) +
            '; console.log(require("node:fs").existsSync(file) ? require("node:fs").readFileSync(file, "utf8") : ' +
            JSON.stringify(worker === 'opencode' ? '2.0.22' : worker === 'cursor-agent' ? '2026.10.22-27dcf5f' : worker === 'kimi' ? '2.10.1' : '1.10.0') + '); process.exit(0); }',
          "if (argv.includes('--help')) {",
          '  if (' + JSON.stringify(worker) + ' === "opencode") {',
          '    if (argv[0] !== "run") process.exit(2);',
          '    const path = ' + JSON.stringify(openCodeHelp) + ', fs = require("node:fs");',
          '    const variant = fs.existsSync(path) ? fs.readFileSync(path, "utf8") : "";',
          '    console.log("  -m, --model  provider/model [string]");',
          '    if (variant !== "no-standalone") console.log("  --standalone  run with a private server [boolean]");',
          '    console.log("  --format  output format");',
          '    console.log(variant === "no-json" ? "      [choices: default]" : "      [choices: default, json]");',
          '    console.log("  --unrelated [choices: default, json]");',
          '    process.exit(0);',
          '  }',
          '  console.log("  --model <MODEL>");',
          '  if (' + JSON.stringify(worker) + ' === "kimi") console.log("  acp  Run Agent Client Protocol (ACP) over stdio");',
          '  if (' + JSON.stringify(worker) + ' === "cursor-agent") {',
          '    console.log("  -p, --print                    Print response");',
          '    console.log("  --output-format <format>       Output format");',
          '    console.log("                               text, json, stream-json");',
          '  }',
          '  if (' + JSON.stringify(worker) + ' === "codex") console.log("  -c, --config <key=value>");',
          '  if (' + JSON.stringify(worker) + ' === "pi") console.log("  --thinking <level>  Thinking level (off, minimal, low, medium, high, xhigh)");',
          '  if (' + JSON.stringify(worker) + ' === "agy") {',
          '    const fs = require("node:fs"), variantPath = ' + JSON.stringify(agyHelpVariant) + ';',
          '    const variant = fs.existsSync(variantPath) ? fs.readFileSync(variantPath, "utf8") : "";',
          '    console.error("  --input-format                  Input format: it requires --output-format stream-json (default text)");',
          '    const formats = variant === "no-json" ? "text, stream-json" : "text, json, stream-json";',
          '    console.error("  --output-format                 Output format for print mode (" + formats + ") (default text)");',
          '    for (const option of ["-p, --print <prompt>", "--disable-slash-commands", "--no-server", "--effort <level> (none|low|medium|high|xhigh|max)"]) console.error("  " + option);',
          '    if (variant !== "no-settings") console.error("  --settings <json>");',
          '  }',
          '  if (' + JSON.stringify(worker) + ' === "gemini") {',
          '    const fs = require("node:fs"), file = ' + JSON.stringify(geminiHelpVariant) + ';',
          '    const variant = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";',
          '    if (variant !== "no-prompt") console.log("  -p, --prompt <prompt>");',
          '    console.log("  -o, --output-format   The format of the output.");',
          '    console.log(variant === "no-json" ? \'              [string] [choices: "text", "stream-json"]\' : \'              [string] [choices: "text", "json", "stream-json"]\');',
          '    console.log(\'  --fixture-other       [choices: "text", "json"]\');',
          '  }',
          '  if (' + JSON.stringify('grok') + ' === ' + JSON.stringify(worker) +
            ' && require("node:fs").existsSync(' + JSON.stringify(grokEffort) + ')) console.log("  --effort <level>  Reasoning effort");',
          '  process.exit(0);',
          '}',
          'if (argv.includes(' + JSON.stringify(permissionPrompt) + ')) {',
          '  const session_id = argv[argv.indexOf("--session-id") + 1];',
          '  const fire = (kind, tool) => {',
          '    const result = require("node:child_process").spawnSync(' + JSON.stringify(binary) +
            ', ["__hook", "--worker", "grok"], { windowsHide: true, input: JSON.stringify({' +
            ' hook_event_name: kind, session_id, cwd: process.cwd(), tool_name: "fixture-helper", tool_call_id: tool }) });',
          '    if (result.status !== 0) process.exit(3);',
          '    appendFileSync(' + JSON.stringify(permissionTrace) + ', kind + ":" + tool + "\\n");',
          '  };',
          '  fire("PermissionRequest", "permission-1");',
          '  let lastStage = "";',
          '  const fs = require("node:fs"), stagePath = ' + JSON.stringify(permissionStage) + ';',
          '  const stages = setInterval(() => {',
          '    const stage = fs.existsSync(stagePath) ? fs.readFileSync(stagePath, "utf8") : "";',
          '    if (stage === lastStage) return;',
          '    lastStage = stage;',
          '    if (stage === "unrelated") fire("PostToolUse", "other-2");',
          '    if (stage === "resolved") fire("PostToolUse", "permission-1");',
          '    if (stage === "stopped") { fire("Stop", "permission-1"); clearInterval(stages); }',
          '  }, 25);',
          '}',
          'if (' + JSON.stringify(worker) + ' === "agy") {',
          '  const prompt = argv[argv.indexOf("--print") + 1];',
          '  if (prompt === "hold AGY fixture") { setTimeout(() => {}, 20000); } else {',
          '    const input = require("node:fs").readFileSync("agy-sample.txt", "utf8");',
          '    console.error(JSON.stringify({ conversation_id: "diagnostic", status: "SUCCESS", response: "stderr only" }));',
          '    console.log(JSON.stringify({ conversation_id: "fixture-cid", status: prompt === "fail AGY fixture" ? "ERROR" : "SUCCESS", response: input }));',
          '  }',
          '} else if (' + JSON.stringify(worker) + ' === "opencode") {',
          '  const prompt = argv[argv.indexOf("--") + 1];',
          '  const model = argv[argv.indexOf("--model") + 1];',
          '  const sessionID = "ses_fixture_" + process.pid;',
          '  const emit = (type, part) => console.log(JSON.stringify({ type, timestamp: 1, sessionID, part }));',
          '  if (model === "unknown/fixture-model") {',
          '    console.log(JSON.stringify({ type: "error", timestamp: 1, sessionID, error: { name: "ProviderModelNotFoundError" } }));',
          '  } else if (prompt === "hold OpenCode fixture") {',
          '    emit("step_start", { type: "step-start", sessionID });',
          '    setTimeout(() => {}, 20000);',
          '  } else {',
          '    const text = require("node:fs").readFileSync("opencode-sample.txt", "utf8");',
          '    console.error(JSON.stringify({ type: "text", sessionID, part: { type: "text", sessionID, text: "stderr only" } }));',
          '    emit("step_start", { type: "step-start", sessionID });',
          '    const finish = () => emit("step_finish", { type: "step-finish", sessionID, messageID: "msg_final", reason: "stop" });',
          '    const reconciled = prompt.startsWith("Reconcile OpenCode late text");',
          '    if (reconciled) finish();',
          '    emit("text", { type: "text", sessionID: prompt === "mixed OpenCode session" ? "ses_other" : sessionID, messageID: "msg_final", id: "prt_final", text });',
          '    if (!reconciled && prompt !== "incomplete OpenCode result") finish();',
          '  }',
          '} else if (' + JSON.stringify(worker) + ' === "gemini") {',
          '  const prompt = argv.find(arg => arg.startsWith("--prompt="))?.slice("--prompt=".length);',
          '  if (prompt === "hold Gemini login fixture") {',
          '    console.error("Waiting for login");',
          '    setTimeout(() => {}, 20000);',
          '  } else {',
          '    const response = require("node:fs").readFileSync("gemini-sample.txt", "utf8");',
          '    console.error(JSON.stringify({ response: ' + JSON.stringify(geminiPrivateDiagnostic) + ', stats: {} }));',
          '    const reply = { response, stats: {} };',
          '    if (prompt === "Gemini error envelope fixture") reply.error = { message: "fixture error" };',
          '    console.log(JSON.stringify(reply));',
          '    if (prompt === "Gemini nonzero exit fixture") process.exitCode = 9;',
          '  }',
          '} else if (' + JSON.stringify(worker) + ' === "cursor-agent") {',
          '  const prompt = argv.at(-1);',
          '  const result = require("node:fs").readFileSync("cursor-sample.txt", "utf8");',
          '  const session_id = "cursor-fixture-" + process.pid;',
          '  const output = { type: "result", subtype: "success", is_error: false, result, session_id };',
          '  if (prompt === ' + JSON.stringify(cursorBlocked) + ') {',
          '    console.error("Waiting for approval");',
          '    setTimeout(() => {}, 20000);',
          '  } else {',
          '    if (prompt === "Cursor explicit error") Object.assign(output, {subtype: "error", is_error: true});',
          '    if (prompt === "Cursor missing association") delete output.session_id;',
          '    console.error(JSON.stringify({...output, result: "stderr text is not the result"}));',
          '    if (prompt === "Cursor incomplete result") process.stdout.write(JSON.stringify(output).slice(0, -1));',
          '    else console.log(JSON.stringify(output));',
          '    if (prompt === "Cursor unsuccessful exit") process.exitCode = 9;',
          '  }',
          '} else if (' + JSON.stringify(worker) + ' === "kimi") {',
          '  require(' + JSON.stringify(kimiFixture) + ').run(' + JSON.stringify({ trace: kimiTrace, modeFile: kimiModeFile, model: kimiModel }) + ');',
          '} else { setTimeout(() => {}, 20000); }',
        ].join('\n'));
        const win = process.platform === 'win32';
        const stub = join(home, worker + (win ? '.cmd' : ''));
        writeFileSync(stub, win
          ? '@echo off\r\n"' + process.execPath + '" "%~dp0' + script + '" %*\r\n'
          : '#!/usr/bin/env sh\nexec "' + process.execPath + '" "' + join(home, script) + '" "$@"\n',
        { mode: 0o700 });
        return stub;
      };
      for (const worker of ['codex', 'grok', 'pi', 'agy', 'opencode', 'kimi']) isoEnv[worker.toUpperCase() + '_BIN'] = makeStub(worker);
      isoEnv.GEMINI_BIN = makeStub('gemini');
      isoEnv[cursorBin] = makeStub('cursor-agent');
      const cursorEditor = makeStub('cursor');
      for (const worker of ['claude', 'claude-code', 'anthropic', 'anthropic-agent', 'unknown-worker']) makeStub(worker);
      const hostEnv = {
        codex: { CODEX_THREAD_ID: 'fixture-codex-host' },
        agy: { ANTIGRAVITY_CONVERSATION_ID: 'fixture-agy-host' },
        gemini: { AGENT_BRIDGE_CLIENT_KIND: 'gemini', AGENT_BRIDGE_CLIENT_SESSION_ID: 'fixture-gemini-host' },
        claude: { AGENT_BRIDGE_CLIENT_KIND: 'claude', AGENT_BRIDGE_CLIENT_SESSION_ID: 'fixture-unsupported' },
        anthropic: { AGENT_BRIDGE_CLIENT_KIND: 'anthropic', AGENT_BRIDGE_CLIENT_SESSION_ID: 'fixture-unsupported' },
      };
      const readTrace = () => existsSync(trace)
        ? readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
        : [];
      const windowsGrokProcess = (pid) => {
        if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0xffffffff) return { snapshot: 'unknown' };
        // The query only returns a classification and comparisons, never raw paths or arguments.
        const query = String.raw`
        $ErrorActionPreference = 'Stop'
        $worker = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'
        if (!$worker) { '{"snapshot":"not-found"}'; exit }
        function Read-ImageMachine($image) {
          if (!$image) { return $null }
          $file = $null
          try {
            $file = [IO.BinaryReader]::new([IO.File]::OpenRead($image))
            if ($file.BaseStream.Length -lt 64 -or $file.ReadUInt16() -ne 0x5a4d) { return $null }
            $file.BaseStream.Position = 60
            $pe = $file.ReadUInt32()
            if ($pe -lt 64 -or $pe -gt ($file.BaseStream.Length - 6)) { return $null }
            $file.BaseStream.Position = $pe
            if ($file.ReadUInt32() -ne 0x4550) { return $null }
            switch ($file.ReadUInt16()) {
              0x8664 { return 'x64' }
              0xaa64 { return 'arm64' }
              0x014c { return 'x86' }
              default { return $null }
            }
          } catch {
            return $null
          } finally {
            if ($file) { $file.Dispose() }
          }
        }
        $script = [regex]::Escape($env:AB_FIXTURE_SCRIPT)
        $scriptArg = '"' + $script + '"'
        if ($env:AB_FIXTURE_SCRIPT -notmatch '\s') { $scriptArg += '|' + $script }
        [ordered]@{
          snapshot = 'found'
          nodeImage = if ($worker.Name) { $worker.Name -ieq 'node.exe' } else { $null }
          imageMachine = Read-ImageMachine $worker.ExecutablePath
          sameNodePath = if ($worker.ExecutablePath) { $worker.ExecutablePath -ieq $env:AB_FIXTURE_NODE } else { $null }
          expectedScriptArg = if ($worker.CommandLine) {
            $worker.CommandLine -match ('^(?:"[^"]+"|\S+)\s+(?:' + $scriptArg + ')(?:\s|$)')
          } else { $null }
        } | ConvertTo-Json -Compress
      `;
        const result = spawnSync('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(query, 'utf16le').toString('base64'),
        ], {
          encoding: 'utf8', timeout: 2000, maxBuffer: 4096, windowsHide: true,
          env: { ...process.env, AB_FIXTURE_NODE: process.execPath,
            AB_FIXTURE_SCRIPT: join(home, 'node_modules', 'grok-stub.cjs') },
        });
        const unknown = reason => ({ snapshot: 'unknown', reason });
        if (result.error) return unknown(result.error.code === 'ETIMEDOUT' ? 'timeout' : 'query-error');
        if (result.status == null) return unknown('no-exit-status');
        if (result.status !== 0) return unknown('nonzero-exit');

        let snapshot;
        try { snapshot = JSON.parse(result.stdout); } catch { return unknown('invalid-json'); }
        if (snapshot?.snapshot === 'not-found') return { snapshot: 'not-found' };
        if (snapshot?.snapshot !== 'found') return unknown('unexpected-response');
        const flag = value => typeof value === 'boolean' ? value : null;
        return {
          snapshot: 'found',
          nodeImage: flag(snapshot.nodeImage),
          imageMachine: ['x86', 'x64', 'arm64'].includes(snapshot.imageMachine) ? snapshot.imageMachine : null,
          sameNodePath: flag(snapshot.sameNodePath),
          expectedScriptArg: flag(snapshot.expectedScriptArg),
        };
      };
      bridge = (args, host) => spawnSync(binary, args, {
        cwd: home, env: { ...isoEnv, ...hostEnv[host] }, encoding: 'utf8', timeout: 8000, windowsHide: true,
      });
      const success = (args, host) => {
        const result = bridge(args, host);
        assert.strictEqual(result.status, 0, result.stdout || result.stderr || String(result.error));
        const body = JSON.parse(result.stdout);
        assert.strictEqual(body.ok, true, result.stdout);
        return body.result.value;
      };
      runtime = spawn(binary, ['server', 'run'], { cwd: home, stdio: 'ignore', windowsHide: true,
        env: { ...isoEnv, CODEX_THREAD_ID: 'runtime-host-marker', ANTIGRAVITY_CONVERSATION_ID: 'runtime-host-marker' } });
      stopped = once(runtime, 'close');
      await poll(() => {
        const status = bridge(['server', 'status']);
        return (owned = status.status === 0 && JSON.parse(status.stdout).result.value.process_id === runtime.pid);
      }, 'isolated fixture Runtime did not start');
      for (const [host, worker] of [['codex', 'grok'], ['codex', 'pi'], ['agy', 'codex'], ['agy', 'grok'],
        ['agy', 'pi'], ['manual', 'codex']]) {
        const model = worker === 'pi' ? 'fixture/pi:low' : 'fixture-' + worker;
        const prompt = 'fixture ' + host + ' to ' + worker + ' & literal\nsecond line';
        const before = readTrace().length;
        const session = success(['create', '--worker', worker, '--cwd', cwd, '--model', model, '--prompt', prompt], host);
        let launch;
        try {
          assert.strictEqual(session.worker, worker);
          assert.strictEqual(session.client_kind ?? null, host === 'manual' ? null : host);
          // Windows create already waits for the native worker PID. Match that PID
          // before inspecting argv so a mangled prompt doesn't look like no launch.
          launch = await poll(() => readTrace().slice(before).find(entry => entry.worker === worker &&
            (process.platform === 'win32' ? entry.pid === session.process_id : entry.argv.includes(prompt))),
          () => {
            const rows = readTrace().slice(before).map(({ worker: name, pid, argv }) => ({ name, pid, argv }));
            const windowsGrok = process.platform === 'win32' && host === 'codex' && worker === 'grok'
              ? { jsEntry: existsSync(grokEntered + session.process_id) ? 'observed' : 'unknown',
                process: windowsGrokProcess(session.process_id) }
              : undefined;
            const inspect = (args) => {
              const output = bridge(args, host);
              if (output.status !== 0) return { status: output.status, error: output.error?.code };
              return JSON.parse(output.stdout).result.value;
            };
            const status = inspect(['server', 'status']);
            const state = status.process_id === runtime.pid
              ? inspect(['show', '--session', session.session]) : {};
            const read = state.session === session.session
              ? inspect(['read', '--session', session.session, '--limit', '512']) : {};
            const pty = read.data_base64 ? Buffer.from(read.data_base64, 'base64').toString('utf8') : null;
            return 'no recorded ' + host + ' → ' + worker + ' subprocess: ' + JSON.stringify({
              expectedPid: session.process_id, rows, phase: state.phase, processId: state.process_id,
              exitCode: state.exit_code, error: state.error, pty, windowsGrok,
            });
          });
          assert.strictEqual(launch.worker, worker);
          assert.strictEqual(realPath(launch.cwd), expectedCwd);
          assert.strictEqual(launch.argv.at(-1), prompt);
          assert.strictEqual(launch.argv[launch.argv.indexOf(worker === 'codex' ? '-m' : '--model') + 1], model);
          if (worker === 'codex') {
            assert.strictEqual(realPath(launch.argv[launch.argv.indexOf('-C') + 1]), expectedCwd);
          } else {
            assert.match(launch.argv[launch.argv.indexOf('--session-id') + 1], /^[a-f0-9-]{36}$/i);
          }
          if (worker !== 'grok') {
            assert.strictEqual(launch.marker, worker);
            assert.match(launch.session, /^[a-f0-9-]{36}$/i);
          }
          assert.strictEqual(launch.inheritedHost, false);
        } finally {
          assert.strictEqual(success(['close', '--session', session.session], host).accepted, true);
          if (launch) await poll(() => {
            try { process.kill(launch.pid, 0); return false; }
            catch (error) { if (error.code === 'ESRCH') return true; throw error; }
          }, 'owned synthetic Worker did not exit after close');
        }
      }
      // Change only a fixture help flag; the actual global configuration stays byte-identical.
      const config = join(isoEnv.CODEX_HOME, 'config.toml');
      mkdirSync(isoEnv.CODEX_HOME, { recursive: true });
      const configBytes = Buffer.from('# isolated fixture config\nmodel_reasoning_effort = "medium"\n');
      writeFileSync(config, configBytes);
      const classifyDeniedEffort = result => {
        let envelope = null;
        const line = result.stdout.split('\\n').find(value => value.trim().startsWith('{'));
        if (line) {
          try {
            const parsed = JSON.parse(line);
            envelope = {
              ok: typeof parsed?.ok === 'boolean' ? parsed.ok : null,
              code: typeof parsed?.error?.code === 'string' ? parsed.error.code
                : typeof parsed?.code === 'string' ? parsed.code : null,
              type: typeof parsed?.error?.type === 'string' ? parsed.error.type
                : typeof parsed?.type === 'string' ? parsed.type : null,
            };
          } catch {}
        }
        const classifyText = text => {
          const normalized = text.toLowerCase();
          if (!normalized) return 'empty';
          if (/pi model thinking suffix/.test(normalized)) return 'pi-suffix-conflict';
          if (/effort|thinking|reasoning/.test(normalized)) return 'effort-related';
          return 'other';
        };
        return {
          status: result.status,
          signal: result.signal,
          error: result.error?.code ?? null,
          envelope,
          stdout: { bytes: Buffer.byteLength(result.stdout), class: classifyText(result.stdout) },
          stderr: { bytes: Buffer.byteLength(result.stderr), class: classifyText(result.stderr) },
        };
      };
      const deniedEffort = (caseLabel, worker, model, effort, allowHelp = false) => {
        const before = readTrace().length;
        const result = bridge(['create', '--worker', worker, '--cwd', cwd, '--model', model, '--effort', effort], 'agy');
        const diagnostic = JSON.stringify({ case: caseLabel, result: classifyDeniedEffort(result) });
        assert.strictEqual(result.error, undefined, diagnostic);
        assert.notStrictEqual(result.status, 0, diagnostic);
        assert.match(result.stderr + result.stdout, /effort|thinking|reasoning/i, diagnostic);
        const started = readTrace().slice(before);
        assert.ok(started.every(entry => allowHelp && entry.argv.every(arg => arg === '--help' || arg === '--version')),
          JSON.stringify({ case: caseLabel, reason: 'denied effort must not launch the target Worker', result: classifyDeniedEffort(result) }));
      };
      deniedEffort('pi-suffix-conflict', 'pi', 'fixture/pi:low', 'high');
      deniedEffort('codex-invalid-effort', 'codex', 'fixture-codex', 'nonsense');
      deniedEffort('grok-help-capability', 'grok', 'fixture-grok', 'off', true);
      writeFileSync(grokEffort, 'help capability applies only to fixture');

      const discover = (override, worker = 'grok', installedFixtureEnv = {}) => {
        const first = readTrace().length;
        const env = { ...isoEnv, ...hostEnv.agy, ...installedFixtureEnv };
        if (override) env[worker === 'cursor-agent' ? cursorBin : worker.toUpperCase() + '_BIN'] = override;
        if (Object.hasOwn(env, 'GEMINI_BIN') && env.GEMINI_BIN === undefined) delete env.GEMINI_BIN;
        const result = spawnSync(binary, ['doctor', '--worker', worker], {
          cwd: home, env,
          encoding: 'utf8', timeout: 8000, windowsHide: true,
        });
        assert.strictEqual(result.error, undefined, String(result.error));
        const probes = readTrace().slice(first);
        assert.ok(probes.every(entry => entry.worker === worker && !entry.inheritedHost &&
          (worker === 'opencode'
            ? ['--version', 'run --help'].includes(entry.argv.join(' '))
            : entry.argv.length === 1 && ['--version', '--help'].includes(entry.argv[0]))));
        if (!override) assert.equal(probes[0]?.argv[0], '--version');
        return result.stdout.split('\n').filter(line => line.trim().startsWith('{'))
          .map(line => JSON.parse(line)).find(entry => entry.worker_capabilities)
          .worker_capabilities;
      };
      assert.equal(discover(join(home, 'missing-grok')).availability, 'not_installed');
      writeFileSync(versionOverride, 'fixture without a version');
      assert.equal(discover().availability, 'unknown');
      rmSync(versionOverride);
      const capabilities = discover();
      assert.equal(capabilities.availability, 'available');
      assert.equal(capabilities.version, '1.10.0');
      assert.equal(capabilities.effort, 'available');
      assert.deepStrictEqual(capabilities.result,
        { completion_evidence: 'worker_hooks', output: 'terminal_only', quota: 'unknown' });
      assert.deepStrictEqual(discover(undefined, 'pi').result,
        { completion_evidence: 'pi_extension', output: 'pi_turn_transcript', quota: 'unknown' });


      const active = [];
      async function launchEffort(worker, model, effort, nativeEffort) {
        const before = readTrace().length;
        const prompt = 'fixture 中文 with spaces ' + worker + ' / ' + effort;
        const s = success(['create', '--worker', worker, '--cwd', cwd, '--model', model,
          '--effort', effort, '--prompt', prompt], 'agy');
        active.push(s.session);
        const actual = await poll(() => readTrace().slice(before).find(entry => entry.argv.includes(prompt)),
          'missing launched effort fixture');
        assert.strictEqual(actual.argv.at(-1), prompt);
        const probes = readTrace().slice(before).filter(entry => entry.argv.length === 1 &&
          ['--version', '--help'].includes(entry.argv[0]));
        assert.ok(probes.some(entry => entry.argv[0] === '--version'));
        assert.ok(probes.some(entry => entry.argv[0] === '--help'));
        assert.ok(probes.every(entry => !entry.inheritedHost), 'capability probe inherited host session markers');
        const value = flag => {
          assert.strictEqual(actual.argv.filter(arg => arg === flag).length, 1, 'expected exactly one ' + flag);
          return actual.argv[actual.argv.indexOf(flag) + 1];
        };
        assert.strictEqual(value(worker === 'codex' ? '-m' : '--model'), model);
        if (worker === 'codex') assert.strictEqual(value('-c'), 'model_reasoning_effort="' + nativeEffort + '"');
        if (worker === 'grok') assert.strictEqual(value('--effort'), nativeEffort);
        if (worker === 'pi') {
          if (model.endsWith(':' + nativeEffort)) assert.ok(!actual.argv.includes('--thinking'));
          else assert.strictEqual(value('--thinking'), nativeEffort);
        }
        const show = success(['show', '--session', s.session], 'agy');
        assert.deepStrictEqual({ model: show.launch.requested.model, effort: show.launch.requested.effort }, { model, effort });
        assert.deepStrictEqual({ model: show.launch.applied.model, effort: show.launch.applied.effort }, { model, effort: nativeEffort });
        assert.ok(show.launch.effective && typeof show.launch.effective === 'object');
        assert.equal(show.launch.effective.model ?? null, null);
        assert.equal(show.launch.effective.effort ?? null, null);
        return s.session;
      }
      try {
        const a = await launchEffort('codex', 'fixture-one', 'off', 'none');
        const b = await launchEffort('codex', 'fixture-two', 'high', 'high');
        assert.notStrictEqual(a, b);
        const live = success(['list'], 'agy').sessions.map(s => s.session);
        assert.ok(live.includes(a) && live.includes(b), 'distinct effort sessions must overlap');
        writeFileSync(versionOverride, '0.79.4');
        deniedEffort('pi', 'fixture/pi:max', 'max', true);
        const legacyModel = 'fixture/pi:max';
        const legacyPrompt = 'legacy suffix-only launch';
        const legacy = success(['create', '--worker', 'pi', '--cwd', cwd, '--model', legacyModel,
          '--prompt', legacyPrompt], 'agy').session;
        active.push(legacy);
        const legacyTrace = await poll(() => readTrace().find(entry => entry.argv.includes(legacyPrompt)),
          'missing Pi suffix-only launch');
        assert.ok(legacyTrace.argv.includes(legacyModel));
        assert.ok(!legacyTrace.argv.includes('--thinking'));
        assert.strictEqual(success(['close', '--session', legacy], 'agy').accepted, true);
        active.pop();
        const supported = await launchEffort('pi', 'fixture/pi:low', 'low', 'low');
        assert.strictEqual(success(['close', '--session', supported], 'agy').accepted, true);
        active.pop();
        rmSync(versionOverride);
        for (const [worker, model, effort, native] of [
          ['pi', 'fixture/pi', 'high', 'high'],
          ['grok', 'fixture-grok', 'off', 'none'],
        ]) {
          const id = await launchEffort(worker, model, effort, native);
          assert.strictEqual(success(['close', '--session', id], 'agy').accepted, true);
          active.pop();
        }
        assert.deepStrictEqual(readFileSync(config), configBytes);
      } finally {
        for (const id of active) assert.strictEqual(success(['close', '--session', id], 'agy').accepted, true);
      }

      const agySample = '实测随机内容 ' + require('node:crypto').randomUUID();
      writeFileSync(join(cwd, 'agy-sample.txt'), agySample);
      const agyModel = 'fixture/agy-v1';
      const beginAgy = (prompt) => success(['create', '--worker', 'agy', '--cwd', cwd,
        '--prompt', prompt, '--model', agyModel, '--effort', 'low'], 'codex');
      const awaitAgy = (session) => {
        const state = success(['wait', '--session', session, '--for', 'exit',
          '--timeout-ms', '5000'], 'codex');
        assert.strictEqual(state.satisfied, true);
        assert.strictEqual(state.timed_out, false);
        assert.ok(Number.isInteger(state.exit_code), 'AGY process exit was not observed');
        return state;
      };
      const agyOutputArgs = (session) => ['output', '--session', session, '--turn', '1'];
      const agyDoctor = discover(undefined, 'agy');
      assert.equal(agyDoctor.availability, 'available');
      assert.equal(agyDoctor.headless, 'available');
      assert.notEqual(discover(join(home, 'missing-agy'), 'agy').availability, 'available');
      for (const variant of ['no-settings', 'no-json']) {
        writeFileSync(agyHelpVariant, variant);
        try {
          const before = readTrace().length;
          const denied = bridge(['create', '--worker', 'agy', '--cwd', cwd, '--prompt', variant], 'codex');
          assert.strictEqual(denied.error, undefined, String(denied.error));
          assert.notStrictEqual(denied.status, 0);
          assert.match(denied.stderr + denied.stdout, /headless JSON launch capability/);
          assert.deepStrictEqual(readTrace().slice(before).map(entry => entry.argv), [['--version'], ['--help']]);
        } finally {
          rmSync(agyHelpVariant);
        }
      }
      const agyPrompt = 'read local file with 中文 spaces';
      const agy = beginAgy(agyPrompt);
      try {
        const proc = await poll(() => readTrace().find(entry => entry.argv.includes(agyPrompt)),
          'AGY process did not start');
        assert.strictEqual(proc.worker, 'agy');
        assert.strictEqual(realPath(proc.cwd), expectedCwd);
        assert.strictEqual(proc.inheritedHost, false);
        assert.deepStrictEqual(proc.argv, ['--model', agyModel, '--effort', 'low',
          '--output-format', 'json', '--disable-slash-commands', '--no-server',
          '--settings', '{"agentMode":""}', '--print', agyPrompt]);
        assert.strictEqual(awaitAgy(agy.session).exit_code, 0);
        const report = success(agyOutputArgs(agy.session), 'codex');
        assert.strictEqual(report.session, agy.session);
        assert.strictEqual(report.source, 'agy_headless_json');
        assert.strictEqual(report.text, agySample);
        assert.strictEqual(readFileSync(join(cwd, 'agy-sample.txt'), 'utf8'), agySample);
        const launch = success(['show', '--session', agy.session], 'codex').launch;
        assert.strictEqual(launch.effective.model ?? null, null);
        assert.strictEqual(launch.effective.effort ?? null, null);
      } finally {
        assert.strictEqual(success(['close', '--session', agy.session], 'codex').accepted, true);
      }

      const failedAgy = beginAgy('fail AGY fixture');
      try {
        const state = awaitAgy(failedAgy.session);
        assert.notStrictEqual(state.exit_code, 0, 'ERROR envelope cannot pass on vendor exit 0');
        assert.strictEqual(state.outcome, 'process_failed');
        const absent = bridge(agyOutputArgs(failedAgy.session), 'codex');
        assert.notStrictEqual(absent.status, 0);
        assert.strictEqual(JSON.parse(absent.stdout).ok, false);
      } finally {
        success(['close', '--session', failedAgy.session], 'codex');
      }
      const canceledAgy = beginAgy('hold AGY fixture');
      let agyClosed = false;
      try {
        const proc = await poll(() => readTrace().find(entry => entry.argv.includes('hold AGY fixture')),
          'AGY cancellation fixture did not start');
        assert.strictEqual(success(['close', '--session', canceledAgy.session], 'codex').accepted, true);
        agyClosed = true;
        await poll(() => {
          try { process.kill(proc.pid, 0); return false; }
          catch (error) { if (error.code === 'ESRCH') return true; throw error; }
        }, 'AGY child remained after closing its owning session');
      } finally {
        if (!agyClosed) success(['close', '--session', canceledAgy.session], 'codex');
      }
      const traceBeforeInvalidModel = readTrace().length;
      const invalidModel = bridge(['create', '--worker', 'agy', '--cwd', cwd,
        '--prompt', agyPrompt, '--model', 'fixture agy 中文'], 'codex');
      assert.notStrictEqual(invalidModel.status, 0);
      assert.match(JSON.parse(invalidModel.stdout).error.message, /model contains unsupported characters/);
      assert.strictEqual(readTrace().length, traceBeforeInvalidModel);

      for (const host of ['agy', 'manual']) {
        const before = readTrace().length;
        const denied = bridge(['create', '--worker', 'agy', '--cwd', cwd, '--prompt', 'denied AGY'], host);
        assert.notStrictEqual(denied.status, 0);
        assert.strictEqual(readTrace().length, before);
      }

      const openCodeModel = 'fixture/fixture-model';
      const openCodeDoctor = discover(undefined, 'opencode');
      assert.equal(openCodeDoctor.availability, 'available');
      assert.equal(openCodeDoctor.headless, 'available');
      assert.equal(openCodeDoctor.effort, 'unsupported');
      const beforeMissingOpenCode = readTrace().length;
      assert.equal(discover(join(home, 'missing-opencode'), 'opencode').availability, 'not_installed');
      assert.equal(readTrace().length, beforeMissingOpenCode, 'missing OpenCode cannot probe an unrelated Worker');
      const openCodePrompt = 'OpenCode & literal 中文\nsecond line';
      const startOpenCode = (prompt, model = openCodeModel, work = cwd) => success([
        'create', '--worker', 'opencode', '--cwd', work, ...(model ? ['--model', model] : []), '--prompt', prompt,
      ], 'codex').session;
      const waitOpenCode = session => success(['wait', '--session', session, '--for', 'exit',
        '--timeout-ms', '5000'], 'codex');
      const closeOpenCode = session => success(['close', '--session', session], 'codex').accepted;
      const openCodeOutput = session => ['output', '--session', session, '--turn', '1'];
      const assertNoOpenCodeOutput = session => {
        const reply = bridge(openCodeOutput(session), 'codex');
        assert.notStrictEqual(reply.status, 0);
        assert.strictEqual(JSON.parse(reply.stdout).ok, false);
      };
      const rooms = [cwd, join(home, 'second OpenCode project')];
      mkdirSync(rooms[1]);
      const samples = rooms.map((work, i) => {
        const value = 'OpenCode 临时内容 ' + i + ':' + require('node:crypto').randomUUID();
        writeFileSync(join(work, 'opencode-sample.txt'), value);
        return value;
      });
      const openCodeSessions = [];
      try {
        for (const [i, work] of rooms.entries()) {
          const prompt = i === 0 ? openCodePrompt : 'Reconcile OpenCode late text ' + openCodePrompt;
          const before = readTrace().length;
          const session = startOpenCode(prompt, i === 0 ? openCodeModel : null, work);
          openCodeSessions.push(session);
          const proc = await poll(() => readTrace().slice(before).find(entry => entry.argv.at(-1) === prompt),
            'OpenCode fixture did not receive the literal prompt');
          assert.equal(proc.worker, 'opencode');
          assert.equal(realPath(proc.cwd), realPath(work));
          assert.strictEqual(proc.inheritedHost, false);
          assert.deepStrictEqual(proc.argv, ['run', '--standalone', '--format', 'json',
            ...(i === 0 ? ['--model', openCodeModel] : []), '--', prompt]);
        }
        assert.notStrictEqual(openCodeSessions[0], openCodeSessions[1]);
        for (const [i, session] of openCodeSessions.entries()) {
          const state = waitOpenCode(session);
          assert(state.satisfied && !state.timed_out && state.exit_code === 0);
          const report = success(openCodeOutput(session), 'codex');
          assert.equal(report.session, session);
          assert.equal(report.source, 'opencode_headless_jsonl');
          assert.equal(report.text, samples[i]);
          assert.equal(report.eof, true);
          assert.equal(readFileSync(join(rooms[i], 'opencode-sample.txt'), 'utf8'), samples[i]);
          const { launch } = success(['show', '--session', session], 'codex');
          assert.equal(launch.requested.model ?? null, i === 0 ? openCodeModel : null);
          assert.equal(launch.applied.model ?? null, i === 0 ? openCodeModel : null);
          assert.equal(launch.effective.model ?? null, null);
        }
      } finally {
        for (const session of openCodeSessions) assert.strictEqual(closeOpenCode(session), true);
      }
      for (const [prompt, model] of [
        ['unknown OpenCode provider', 'unknown/fixture-model'],
        ['mixed OpenCode session', openCodeModel],
        ['incomplete OpenCode result', openCodeModel],
      ]) {
        const before = readTrace().length;
        const session = startOpenCode(prompt, model);
        try {
          const state = waitOpenCode(session);
          assert(state.satisfied && !state.timed_out && Number.isInteger(state.exit_code) && state.exit_code !== 0);
          assert.equal(state.outcome, 'process_failed');
          assertNoOpenCodeOutput(session);
          assert.deepStrictEqual(readTrace().slice(before)
            .filter(entry => entry.argv.at(-1) === prompt).map(entry => entry.worker), ['opencode']);
        } finally {
          assert.strictEqual(closeOpenCode(session), true);
        }
      }
      const heldOpenCode = startOpenCode('hold OpenCode fixture');
      let openCodeClosed = false;
      try {
        const proc = await poll(() => readTrace().find(entry => entry.argv.at(-1) === 'hold OpenCode fixture'),
          'OpenCode cancel fixture did not start');
        assertNoOpenCodeOutput(heldOpenCode);
        assert.strictEqual(closeOpenCode(heldOpenCode), true);
        openCodeClosed = true;
        assert(!success(['list'], 'codex').sessions.some(entry => entry.session === heldOpenCode));
        await poll(() => {
          try { process.kill(proc.pid, 0); return false; }
          catch (error) { if (error.code === 'ESRCH') return true; throw error; }
        }, 'OpenCode child remained after closing its owning session');
      } finally {
        if (!openCodeClosed) assert.strictEqual(closeOpenCode(heldOpenCode), true);
      }
      const openCodeArgs = ['create', '--worker', 'opencode', '--cwd', cwd, '--prompt', 'do not start OpenCode'];
      const beforeDeniedOpenCode = readTrace().length;
      for (const host of ['agy', 'manual']) {
        assert.notStrictEqual(bridge(openCodeArgs, host).status, 0);
      }
      for (const extra of [
        ['--always-approve'], ['--pi-policy', join(home, 'no-policy')], ['--model', openCodeModel + '#variant'],
      ]) assert.notStrictEqual(bridge([...openCodeArgs, ...extra], 'codex').status, 0);
      assert.notStrictEqual(bridge(['terminal', '--worker', 'opencode', '--cwd', cwd], 'codex').status, 0);
      assert.equal(readTrace().length, beforeDeniedOpenCode, 'unsupported host or option must not probe or start OpenCode');
      for (const variant of ['no-json', 'no-standalone', 'effort']) {
        const extra = variant === 'effort' ? ['--effort', 'low'] : [];
        if (!extra.length) writeFileSync(openCodeHelp, variant);
        try {
          const before = readTrace().length;
          const denied = bridge([...openCodeArgs, ...extra], 'codex');
          assert.notStrictEqual(denied.status, 0);
          assert.match(denied.stdout + denied.stderr, extra.length ? /effort/i : /headless|json|standalone/i);
          assert.deepStrictEqual(readTrace().slice(before).map(entry => [entry.worker, entry.argv]),
            extra.length ? [] : [['opencode', ['--version']], ['opencode', ['run', '--help']]]);
        } finally {
          if (!extra.length) rmSync(openCodeHelp);
        }
      }
      // Each override applies to the doctor process only; the Runtime below
      // still has both fixtures. A missing override must not fall back to the
      // other installed CLI, and probing must never submit a prompt.
      const missingAgy = join(home, 'missing-agy');
      const missingGemini = join(home, 'missing-gemini');
      for (const [agyBin, geminiBin, expectedAgy, expectedGemini] of [
        [undefined, undefined, 'available', 'available'],
        [missingAgy, undefined, 'not_installed', 'available'],
        [undefined, missingGemini, 'available', 'not_installed'],
      ]) {
        const fixtureEnv = {
          AGY_BIN: agyBin ?? isoEnv.AGY_BIN,
          GEMINI_BIN: geminiBin ?? isoEnv.GEMINI_BIN,
        };
        assert.equal(discover(agyBin, 'agy', fixtureEnv).availability, expectedAgy);
        const info = discover(geminiBin, 'gemini', fixtureEnv);
        assert.equal(info.availability, expectedGemini);
        if (!geminiBin) {
          assert.equal(info.headless, 'available');
          assert.equal(info.model, 'available');
          assert.equal(info.effort, 'unsupported');
        }
      }
      assert.equal(discover(undefined, 'gemini', { GEMINI_BIN: undefined }).headless, 'available');
      for (const variant of ['no-prompt', 'no-json']) {
        writeFileSync(geminiHelpVariant, variant);
        try {
          const before = readTrace().length;
          const result = bridge(['create', '--worker', 'gemini', '--cwd', cwd, '--prompt', variant], 'codex');
          assert.notStrictEqual(result.status, 0);
          assert.match(result.stderr + result.stdout, /headless|prompt|output-format/i);
          assert.deepStrictEqual(readTrace().slice(before).map(entry => [entry.worker, entry.argv]),
            [['gemini', ['--version']], ['gemini', ['--help']]]);
        } finally {
          rmSync(geminiHelpVariant);
        }
      }
      const samplePath = join(cwd, 'gemini-sample.txt');
      const geminiSample = 'Gemini 临时内容 ' + require('node:crypto').randomUUID();
      writeFileSync(samplePath, geminiSample);
      const beginGemini = (prompt, model) => success(['create', '--worker', 'gemini', '--cwd', cwd,
        ...(model ? ['--model', model] : []), '--prompt', prompt], 'codex').session;
      const waitGemini = (session, timeout = '5000') => success(['wait', '--session', session,
        '--for', 'exit', '--timeout-ms', timeout], 'codex');
      const geminiOutput = session => ['output', '--session', session, '--turn', '1'];
      const assertNoGeminiOutput = session => {
        const reply = bridge(geminiOutput(session), 'codex');
        assert.notStrictEqual(reply.status, 0);
        assert.strictEqual(JSON.parse(reply.stdout).ok, false);
      };
      for (const model of [undefined, 'fixture/gemini-v1']) {
        const prompt = model ? 'Read Gemini file with 中文 spaces & literal' : 'Read Gemini file with default model';
        const session = beginGemini(prompt, model);
        try {
          const proc = await poll(() => readTrace().find(entry => entry.argv.includes('--prompt=' + prompt)),
            'Gemini CLI was not started');
          assert.equal(proc.worker, 'gemini');
          assert.equal(realPath(proc.cwd), expectedCwd);
          assert.equal(proc.inheritedHost, false);
          const expected = ['--output-format=json', '--prompt=' + prompt];
          if (model) expected.push('--model=' + model);
          assert.deepStrictEqual([...proc.argv].sort(), expected.sort());
          const state = waitGemini(session);
          assert(state.satisfied && !state.timed_out && state.exit_code === 0);
          const report = success(geminiOutput(session), 'codex');
          assert.equal(report.session, session);
          assert.equal(report.source, 'gemini_headless_json');
          assert.equal(report.text, geminiSample);
          const transcript = success(['read', '--session', session], 'codex');
          assert(!Buffer.from(transcript.data_base64, 'base64').toString('utf8')
            .includes(geminiPrivateDiagnostic), 'Gemini diagnostics must not reach the Bridge transcript');
          assert.equal(report.eof, true);
          assert.equal(readFileSync(samplePath, 'utf8'), geminiSample);
          const { launch } = success(['show', '--session', session], 'codex');
          assert.strictEqual(launch.requested.model ?? null, model ?? null);
          assert.strictEqual(launch.applied.model ?? null, model ?? null);
          assert.strictEqual(launch.effective.model ?? null, null);
        } finally {
          assert.equal(success(['close', '--session', session], 'codex').accepted, true);
        }
      }
      for (const [absent, installed] of [['agy', 'gemini'], ['gemini', 'agy']]) {
        const executable = isoEnv[absent.toUpperCase() + '_BIN'];
        const parked = executable + '.parked';
        renameSync(executable, parked);
        try {
          const before = readTrace().length;
          const denied = bridge(['create', '--worker', absent, '--cwd', cwd, '--prompt', 'cannot fall back'], 'codex');
          assert.notEqual(denied.status, 0);
          assert.equal(readTrace().length, before, 'missing CLI must not start or probe the other CLI');
          const session = success(['create', '--worker', installed, '--cwd', cwd, '--prompt',
            'only ' + installed + ' installed'], 'codex').session;
          try {
            assert.equal(waitGemini(session).exit_code, 0);
            const report = success(geminiOutput(session), 'codex');
            assert.equal(report.source, installed + '_headless_json');
            assert.equal(report.text, installed === 'gemini' ? geminiSample : agySample);
            const launched = readTrace().slice(before);
            assert.ok(launched.length > 0 && launched.every(entry => entry.worker === installed));
          } finally {
            assert.equal(success(['close', '--session', session], 'codex').accepted, true);
          }
        } finally {
          renameSync(parked, executable);
        }
      }
      for (const prompt of ['Gemini error envelope fixture', 'Gemini nonzero exit fixture']) {
        const session = beginGemini(prompt);
        try {
          const state = waitGemini(session);
          assert(state.satisfied && !state.timed_out && Number.isInteger(state.exit_code) && state.exit_code !== 0);
          assert.equal(state.outcome, 'process_failed');
          assertNoGeminiOutput(session);
        } finally {
          assert.equal(success(['close', '--session', session], 'codex').accepted, true);
        }
      }
      const loginPrompt = 'hold Gemini login fixture';
      const loginSession = beginGemini(loginPrompt);
      let geminiClosed = false;
      try {
        const proc = await poll(() => readTrace().find(entry => entry.argv.includes('--prompt=' + loginPrompt)),
          'Gemini login fixture did not start');
        const state = waitGemini(loginSession, '50');
        assert(!state.satisfied && state.timed_out, 'login waiting is not a completed result');
        assertNoGeminiOutput(loginSession);
        const send = bridge(['send', '--session', loginSession, '--text', 'not a Gemini prompt'], 'codex');
        assert.notStrictEqual(send.status, 0, 'headless Gemini must not accept PTY input');
        assert.equal(success(['close', '--session', loginSession], 'codex').accepted, true);
        geminiClosed = true;
        await poll(() => {
          try { process.kill(proc.pid, 0); return false; }
          catch (error) { if (error.code === 'ESRCH') return true; throw error; }
        }, 'Gemini child remained after closing its owning session');
      } finally {
        if (!geminiClosed) success(['close', '--session', loginSession], 'codex');
      }
      const beforeGeminiDenied = readTrace();
      for (const host of ['agy', 'gemini', 'manual']) {
        const denied = bridge(['create', '--worker', 'gemini', '--cwd', cwd, '--prompt', 'denied Gemini'], host);
        assert.notStrictEqual(denied.status, 0);
      }
      assert.deepStrictEqual(readTrace(), beforeGeminiDenied, 'forbidden hosts must not probe or launch Gemini');
      for (const options of [['--always-approve'], ['--pi-policy', join(home, 'no-policy')]]) {
        const denied = bridge(['create', '--worker', 'gemini', '--cwd', cwd, '--prompt', 'denied option', ...options], 'codex');
        assert.notStrictEqual(denied.status, 0);
      }
      const terminal = bridge(['terminal', '--worker', 'gemini', '--cwd', cwd], 'codex');
      assert.notStrictEqual(terminal.status, 0);
      assert.deepStrictEqual(readTrace(), beforeGeminiDenied, 'forbidden Gemini requests must not probe or launch');
      const noEffort = bridge(['create', '--worker', 'gemini', '--cwd', cwd, '--prompt', 'denied effort', '--effort', 'low'], 'codex');
      assert.notStrictEqual(noEffort.status, 0);
      assert.match(noEffort.stderr + noEffort.stdout, /effort/i);
      assert.ok(readTrace().slice(beforeGeminiDenied.length).every(entry => entry.worker === 'gemini' &&
        entry.argv.length === 1 && ['--version', '--help'].includes(entry.argv[0])), 'unsupported effort must never dispatch');
      assert.deepStrictEqual(success(['list']).sessions, [], 'Gemini fixture sessions must be cleaned up');
      const cursorCaps = discover(undefined, 'cursor-agent');
      assert.equal(cursorCaps.availability, 'available');
      assert.equal(cursorCaps.version, '2026.10.22-27dcf5f');
      assert.equal(cursorCaps.headless, 'available');
      assert.equal(cursorCaps.effort, 'unsupported');
      assert.notEqual(discover(cursorEditor, 'cursor-agent').headless, 'available');

      const cursorWork = join(home, 'Cursor project');
      mkdirSync(cursorWork);
      const cursorSample = 'Cursor 临时内容:' + require('node:crypto').randomUUID();
      writeFileSync(join(cursorWork, 'cursor-sample.txt'), cursorSample);
      const cursorArgs = ['create', '--worker', 'cursor-agent', '--cwd', cursorWork];
      const startCursor = (prompt, model) => success([...cursorArgs,
        ...(model ? ['--model', model] : []), '--prompt', prompt], 'codex').session;
      const cursorOutput = session => ['output', '--session', session, '--turn', '1'];
      const assertNoCursorOutput = session => {
        const reply = bridge(cursorOutput(session), 'codex');
        assert.notStrictEqual(reply.status, 0);
        assert.strictEqual(JSON.parse(reply.stdout).ok, false);
      };
      const cursorWait = (session, ms) => success(['wait', '--session', session, '--for', 'exit',
        '--timeout-ms', String(ms)], 'codex');
      const closeCursor = session => {
        assert.strictEqual(success(['close', '--session', session], 'codex').accepted, true);
        assert(!success(['list'], 'codex').sessions.some(entry => entry.session === session));
      };

      const cursorPrompt = 'Cursor & literal 中文\nsecond line';
      const cursorSession = startCursor(cursorPrompt, cursorModel);
      try {
        const proc = await poll(() => readTrace().find(entry => entry.argv.at(-1) === cursorPrompt),
          'Cursor Agent fixture did not receive the literal prompt');
        assert.equal(proc.worker, 'cursor-agent');
        assert.equal(realpathSync.native(proc.cwd), realpathSync.native(cursorWork));
        assert.strictEqual(proc.inheritedHost, false);
        assert.deepStrictEqual(proc.argv, ['--print', '--output-format', 'json',
          '--model', cursorModel, '--', cursorPrompt]);
        const state = cursorWait(cursorSession, 5000);
        assert(state.satisfied && !state.timed_out && state.exit_code === 0);
        const report = success(cursorOutput(cursorSession), 'codex');
        assert.equal(report.session, cursorSession);
        assert.equal(report.source, 'cursor_agent_headless_json');
        assert.equal(report.text, cursorSample);
        assert.equal(report.eof, true);
        assert.equal(readFileSync(join(cursorWork, 'cursor-sample.txt'), 'utf8'), cursorSample);
        const { launch } = success(['show', '--session', cursorSession], 'codex');
        assert.equal(launch.requested.model, cursorModel);
        assert.equal(launch.applied.model, cursorModel);
        assert.equal(launch.effective.model ?? null, null);
      } finally {
        closeCursor(cursorSession);
      }
      for (const prompt of ['Cursor explicit error', 'Cursor missing association',
        'Cursor incomplete result', 'Cursor unsuccessful exit']) {
        const session = startCursor(prompt);
        try {
          const state = cursorWait(session, 5000);
          assert(state.satisfied && !state.timed_out && Number.isInteger(state.exit_code) && state.exit_code !== 0);
          assert.equal(state.outcome, 'process_failed');
          assertNoCursorOutput(session);
          const calls = readTrace().filter(entry => entry.argv.at(-1) === prompt);
          assert.deepStrictEqual(calls.map(entry => [entry.worker, entry.argv]),
            [['cursor-agent', ['--print', '--output-format', 'json', '--', prompt]]]);
        } finally {
          closeCursor(session);
        }
      }

      const waitingCursor = startCursor(cursorBlocked);
      let cursorClosed = false;
      try {
        const proc = await poll(() => readTrace().find(entry => entry.argv.at(-1) === cursorBlocked),
          'Cursor permission fixture did not start');
        const state = cursorWait(waitingCursor, 250);
        assert(!state.satisfied && state.timed_out);
        assertNoCursorOutput(waitingCursor);
        closeCursor(waitingCursor);
        cursorClosed = true;
        await poll(() => {
          try { process.kill(proc.pid, 0); return false; }
          catch (error) { if (error.code === 'ESRCH') return true; throw error; }
        }, 'Cursor child remained after closing its owning session');
        assertNoCursorOutput(waitingCursor);
      } finally {
        if (!cursorClosed) closeCursor(waitingCursor);
      }
      const beforeCursorDenied = readTrace().length;
      for (const host of ['agy', 'manual']) {
        assert.notStrictEqual(bridge([...cursorArgs, '--prompt', 'do not start Cursor'], host).status, 0);
      }
      for (const extra of [['--always-approve'], ['--pi-policy', join(home, 'no-policy')],
        ['--effort', 'low'], ['--dangerously-bypass']]) {
        assert.notStrictEqual(bridge([...cursorArgs, '--prompt', 'do not start Cursor', ...extra], 'codex').status, 0);
      }
      assert.notStrictEqual(bridge(['terminal', '--worker', 'cursor-agent', '--cwd', cursorWork], 'codex').status, 0);
      assert.equal(readTrace().length, beforeCursorDenied, 'denied Cursor host or option must not probe or launch');

      const kimiCapabilities = discover(undefined, 'kimi');
      assert.equal(kimiCapabilities.availability, 'available');
      assert.equal(kimiCapabilities.version, '2.10.1');
      assert.equal(kimiCapabilities.headless, 'available');
      assert.equal(kimiCapabilities.effort, 'unsupported');
      const beforeMissingKimi = readTrace().length;
      assert.equal(discover(join(home, 'missing-kimi'), 'kimi').availability, 'not_installed');
      assert.equal(readTrace().length, beforeMissingKimi, 'a missing Kimi CLI must not probe a fallback Worker');

      const kimiWork = join(home, 'Kimi project');
      mkdirSync(kimiWork);
      const kimiSample = 'Kimi 临时内容:' + require('node:crypto').randomUUID();
      writeFileSync(join(kimiWork, 'kimi-sample.txt'), kimiSample);
      const kimiArgs = ['create', '--worker', 'kimi', '--cwd', kimiWork];
      const startKimi = (prompt, model) => success([...kimiArgs,
        ...(model ? ['--model', model] : []), '--prompt', prompt], 'codex').session;
      const kimiOutput = session => ['output', '--session', session, '--turn', '1'];
      const assertNoKimiOutput = session => {
        const reply = bridge(kimiOutput(session), 'codex');
        assert.notStrictEqual(reply.status, 0);
        assert.strictEqual(JSON.parse(reply.stdout).ok, false);
      };
      const kimiWait = (session, ms) => success(['wait', '--session', session, '--for', 'exit',
        '--timeout-ms', String(ms)], 'codex');
      const closeKimi = session => {
        assert.strictEqual(success(['close', '--session', session], 'codex').accepted, true);
        assert(!success(['list'], 'codex').sessions.some(entry => entry.session === session));
      };
      const rpc = pid => existsSync(kimiTrace) ? readFileSync(kimiTrace, 'utf8').split('\n').filter(Boolean)
        .map(line => JSON.parse(line)).filter(row => row.pid === pid).map(row => row.message) : [];
      const dispatchedKimi = (before, text) => poll(() => readTrace().slice(before)
        .find(entry => entry.worker === 'kimi' && entry.argv[0] === 'acp' &&
          rpc(entry.pid).some(row => row.method === 'session/prompt' && row.params.prompt[0].text === text)),
      'Kimi ACP process did not receive the prompt');

      const kimiPrompt = 'Kimi & literal 中文\nsecond line';
      const beforeKimi = readTrace().length;
      const kimiSession = startKimi(kimiPrompt, kimiModel);
      try {
        const proc = await dispatchedKimi(beforeKimi, kimiPrompt);
        assert.deepStrictEqual(proc.argv, ['acp']);
        assert.equal(realPath(proc.cwd), realPath(kimiWork));
        assert.strictEqual(proc.inheritedHost, false);
        const state = kimiWait(kimiSession, 5000);
        assert(state.satisfied && !state.timed_out && state.exit_code === 0);
        const messages = rpc(proc.pid).filter(row => row.method !== 'session/close');
        assert.deepStrictEqual(messages.map(row => row.method),
          ['initialize', 'session/new', 'session/set_config_option', 'session/prompt']);
        assert.deepStrictEqual(messages.map(row => [row.jsonrpc, row.id]),
          [['2.0', 1], ['2.0', 2], ['2.0', 3], ['2.0', 4]]);
        const [init, create, set, ask] = messages.map(row => row.params);
        assert.equal(init.protocolVersion, 1);
        assert.deepStrictEqual(init.clientCapabilities, {session: {notices: true}});
        assert.equal(realPath(create.cwd), realPath(kimiWork));
        assert.deepStrictEqual(create.mcpServers, []);
        assert.deepStrictEqual(set, {sessionId: 'kimi-fixture-' + proc.pid, configId: 'model', value: kimiModel});
        assert.deepStrictEqual(ask, {sessionId: set.sessionId, prompt: [{type: 'text', text: kimiPrompt}]});
        const report = success(kimiOutput(kimiSession), 'codex');
        assert.equal(report.session, kimiSession);
        assert.equal(report.source, 'kimi_acp');
        assert.equal(report.text, kimiSample);
        assert.equal(report.eof, true);
        assert.equal(readFileSync(join(kimiWork, 'kimi-sample.txt'), 'utf8'), kimiSample);
        const { launch } = success(['show', '--session', kimiSession], 'codex');
        assert.equal(launch.requested.model, kimiModel);
      } finally {
        closeKimi(kimiSession);
      }
      for (const prompt of ['Kimi fixture RPC error', 'Kimi fixture foreign session', 'Kimi fixture wrong request',
        'Kimi fixture truncated', 'Kimi fixture refused']) {
        const before = readTrace().length;
        const session = startKimi(prompt);
        try {
          await dispatchedKimi(before, prompt);
          const state = kimiWait(session, 5000);
          const diagnostic = JSON.stringify({
            fixture: prompt, satisfied: state.satisfied, timedOut: state.timed_out,
            exitCode: state.exit_code, outcome: state.outcome, waitReason: state.wait_reason,
          });
          assert(state.satisfied && !state.timed_out && Number.isInteger(state.exit_code) && state.exit_code !== 0,
            diagnostic);
          assert.equal(state.outcome, 'process_failed', diagnostic);
          assertNoKimiOutput(session);
          assert.deepStrictEqual(readTrace().slice(before).filter(entry => entry.argv[0] === 'acp').map(entry => entry.worker), ['kimi']);
        } finally {
          closeKimi(session);
        }
      }
      for (const [unsafeMode, model] of [['auto', null], ['yolo', null], ['default', 'unlisted-kimi-model']]) {
        const before = readTrace().length;
        writeFileSync(kimiModeFile, unsafeMode);
        const session = startKimi('Kimi must not prompt', model);
        try {
          const proc = await poll(() => readTrace().slice(before).find(entry => entry.argv[0] === 'acp'),
            'Kimi ACP subprocess did not start for capability validation');
          const state = kimiWait(session, 5000);
          assert(state.satisfied && !state.timed_out && state.exit_code !== 0);
          assertNoKimiOutput(session);
          assert.deepStrictEqual(rpc(proc.pid).filter(row => row.method !== 'session/close').map(row => row.method),
            ['initialize', 'session/new']);
        } finally {
          closeKimi(session);
          rmSync(kimiModeFile);
        }
      }
      const blockedPrompt = 'Kimi fixture waits for permission';
      const beforeBlockedKimi = readTrace().length;
      const waitingKimi = startKimi(blockedPrompt);
      let kimiClosed = false;
      try {
        const proc = await dispatchedKimi(beforeBlockedKimi, blockedPrompt);
        const state = kimiWait(waitingKimi, 250);
        assert(!state.satisfied && state.timed_out);
        assertNoKimiOutput(waitingKimi);
        assert(!rpc(proc.pid).some(row => row.id === 'fixture-approval'), 'Bridge must not answer a Kimi permission request');
        closeKimi(waitingKimi);
        kimiClosed = true;
        await poll(() => {
          try { process.kill(proc.pid, 0); return false; }
          catch (error) { if (error.code === 'ESRCH') return true; throw error; }
        }, 'Kimi child remained after closing its owning session');
        assertNoKimiOutput(waitingKimi);
      } finally {
        if (!kimiClosed) closeKimi(waitingKimi);
      }
      const beforeKimiDenied = readTrace().length;
      assert.notStrictEqual(bridge([...kimiArgs, '--prompt', ' /auto'], 'codex').status, 0);
      for (const host of ['agy', 'manual']) {
        assert.notStrictEqual(bridge([...kimiArgs, '--prompt', 'do not start Kimi'], host).status, 0);
      }
      for (const extra of [['--always-approve'], ['--pi-policy', join(home, 'no-policy')],
        ['--effort', 'low'], ['--dangerously-bypass']]) {
        assert.notStrictEqual(bridge([...kimiArgs, '--prompt', 'do not start Kimi', ...extra], 'codex').status, 0);
      }
      assert.notStrictEqual(bridge(['terminal', '--worker', 'kimi', '--cwd', kimiWork], 'codex').status, 0);
      assert.equal(readTrace().length, beforeKimiDenied, 'denied Kimi host or option must not probe or launch');

      const permission = success(['create', '--worker', 'grok', '--cwd', cwd,
        '--prompt', permissionPrompt], 'agy').session;
      try {
        const waiting = success(['wait', '--session', permission, '--for', 'tui-idle',
          '--timeout-ms', '5000'], 'agy');
        assert.strictEqual(waiting.outcome, 'permission_waiting');
        assert.strictEqual(waiting.satisfied, false);
        const sendStage = (stage, event) => {
          writeFileSync(permissionStage, stage);
          return poll(() => existsSync(permissionTrace) &&
            readFileSync(permissionTrace, 'utf8').split('\n').includes(event), 'fixture did not emit ' + event);
        };
        await sendStage('unrelated', 'PostToolUse:other-2');
        assert.strictEqual(success(['show', '--session', permission], 'agy').outcome, 'permission_waiting');
        await sendStage('resolved', 'PostToolUse:permission-1');
        assert.notStrictEqual(success(['show', '--session', permission], 'agy').outcome, 'permission_waiting');
        await sendStage('stopped', 'Stop:permission-1');
        assert.strictEqual(success(['show', '--session', permission], 'agy').outcome, 'turn_completed');
        const ended = success(['wait', '--session', permission, '--for', 'tui-idle', '--timeout-ms', '5000'], 'agy');
        assert.strictEqual(ended.outcome, 'turn_completed');
      } finally {
        assert.strictEqual(success(['close', '--session', permission], 'agy').accepted, true);
      }

      const beforeRejected = readTrace();
      for (const [host, worker] of [
        ['codex', 'codex'], ['codex', 'unknown-worker'], ['agy', 'unknown-worker'],
        ['claude', 'pi'], ['anthropic', 'pi'],
        ...['claude', 'claude-code', 'anthropic', 'anthropic-agent', '@anthropic-ai/claude-code']
          .map(worker => ['agy', worker]),
      ]) {
        const result = bridge(['create', '--worker', worker, '--cwd', cwd], host);
        assert.strictEqual(result.error, undefined, String(result.error));
        assert.notStrictEqual(result.status, 0, host + ' → ' + worker + ' unexpectedly succeeded');
        assert.match(result.stderr + result.stdout, /worker|unsupported|not allowed|forbidden/i);
        assert.deepStrictEqual(readTrace(), beforeRejected, 'unexpected Worker/probe process for ' + worker);
      }
      const deniedTerminal = bridge(['terminal', '--worker', 'codex', '--cwd', cwd], 'codex');
      assert.strictEqual(deniedTerminal.error, undefined, String(deniedTerminal.error));
      assert.notStrictEqual(deniedTerminal.status, 0, 'forbidden terminal creation unexpectedly succeeded');
      assert.match(deniedTerminal.stderr + deniedTerminal.stdout, /worker|unsupported|not allowed|forbidden/i);
      assert.deepStrictEqual(success(['list']).sessions, []);
      assert.deepStrictEqual(readTrace(), beforeRejected, 'forbidden terminal must not launch or probe a Worker');
    } finally {
      if (runtime) {
        if (owned) bridge(['server', 'stop']);
        await Promise.race([stopped, delay(2000)]);
        if (runtime.exitCode === null && runtime.signalCode === null) {
          runtime.kill();
          await stopped;
        }
      }
      rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  await test('binary e2e: Pi extension + PTY Preparing tools redraw separates tool stalls from complete reports and owns cleanup', async () => {
  const tmpBase = process.platform === 'win32' ? tmpdir() : '/tmp';
  const workDir = mkdtempSync(join(tmpBase, 'ab88-'));
  const homeDir = join(workDir, 'home');
  const repoDir = join(workDir, 'repo');
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(repoDir, { recursive: true });
  if (process.platform !== 'win32') {
    chmodSync(workDir, 0o700);
    chmodSync(homeDir, 0o700);
  }

  const failedChecksReport = 'FAIL: independent check failed\n' +
    Array.from({ length: 1200 }, (_, i) => `[${i}] 分页报告，要完整保留中文、编号与换行。\n`).join('') +
    'REPORT-END';
  assert(Buffer.byteLength(failedChecksReport, 'utf8') > 65536);
  const mockPiJs = join(workDir, 'mock-pi.mjs');
  writeFileSync(
    mockPiJs,
    `
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const eIdx = args.indexOf('-e');
if (eIdx === -1 || !args[eIdx + 1]) {
  console.error('missing -e extension arg');
  process.exit(2);
}
const extMod = await import(pathToFileURL(args[eIdx + 1]).href);
const handlers = new Map();
extMod.default({
  on(event, fn) {
    if (!handlers.has(event)) handlers.set(event, []);
    handlers.get(event).push(fn);
  },
});
const emitExt = (event, payload) => {
  for (const fn of handlers.get(event) ?? []) {
    fn(payload);
  }
};

emitExt('session_start', {});
emitExt('input', {});
emitExt('agent_start', {});
emitExt('turn_start', { turnIndex: 0 });
process.stdout.write('Preparing tools...\\n');

let frame = 0;
const frames = ['⠋', '⠙', '⠹', '⠸'];
const timer = setInterval(() => {
  process.stdout.write('\\x1b[2K\\r' + frames[frame++ % frames.length] + ' Preparing tools...');
}, 40);

let buf = '';
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  if (buf.includes('TOOL_SILENT')) {
    buf = buf.replace('TOOL_SILENT', '');
    emitExt('tool_execution_start', { toolCallId: 'call-e2e-1', toolName: 'bash' });
  }
  if (buf.includes('EXIT_NONZERO')) {
    clearInterval(timer);
    process.exit(7);
  }
  if (buf.includes('BEGIN_EMPTY')) {
    buf = buf.replace('BEGIN_EMPTY', '');
    emitExt('input', {});
    emitExt('agent_start', {});
  }
  if (buf.includes('SETTLE_EMPTY')) {
    buf = buf.replace('SETTLE_EMPTY', '');
    emitExt('agent_end', { messages: [{ role: 'assistant', content: [] }] });
    emitExt('agent_settled', { aborted: false });
  }
  if (buf.includes('FINISH')) {
    buf = buf.replace('FINISH', '');
    clearInterval(timer);
    emitExt('tool_execution_end', { toolCallId: 'call-e2e-1', toolName: 'bash', isError: false });
    emitExt('agent_end', {
      messages: [{ role: 'assistant', content: [{ type: 'text', text: ${JSON.stringify(failedChecksReport)} }] }],
    });
    emitExt('agent_settled', { aborted: false });
  }
});

setTimeout(() => {
  clearInterval(timer);
  process.exit(0);
}, 30000);
`,
    'utf8'
  );

  let mockPiBin;
  if (process.platform === 'win32') {
    mockPiBin = join(workDir, 'mock-pi.cmd');
    writeFileSync(
      mockPiBin,
      `@echo off\r\n"${process.execPath}" "%~dp0mock-pi.mjs" %*\r\n`,
      'utf8'
    );
  } else {
    mockPiBin = join(workDir, 'mock-pi.sh');
    writeFileSync(
      mockPiBin,
      `#!/usr/bin/env sh\nexec "${process.execPath}" "${mockPiJs}" "$@"\n`,
      'utf8'
    );
    chmodSync(mockPiBin, 0o755);
  }

  const unique = `${process.pid}-${Date.now()}`;
  const isoEnv = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    LOCALAPPDATA: homeDir,
    AGENT_BRIDGE_HOME: join(workDir, 'ab-home'),
    AGENTS_DIR: join(workDir, 'agents'),
    AGY_CONFIG_DIR: join(workDir, 'agy'),
    XDG_RUNTIME_DIR: workDir,
    USERNAME: `ab88-${unique}`,
    USERDOMAIN: 'local',
    AGENT_BRIDGE_WEB_ADDR: '127.0.0.1:0',
    PI_BIN: mockPiBin,
  };

  const runBridge = (bridgeArgs, allowFail = false) => {
    const res = spawnSync(binary, bridgeArgs, {
      cwd: repoDir,
      env: isoEnv,
      encoding: 'utf8',
    });
    if (!allowFail && res.status !== 0) {
      throw new Error(
        `agent-bridge ${bridgeArgs.join(' ')} failed (${res.status}):\nstdout: ${res.stdout}\nstderr: ${res.stderr}`
      );
    }
    return JSON.parse(res.stdout);
  };

  // These bytes steer the local fixture; they are not new prompts or submissions.
  const control = (id, signal) => runBridge(['write', '--session', id, '--data-base64',
    Buffer.from(signal, 'utf8').toString('base64')]);
  try {
    const owner = 'fixture-111-task-a';
    const created = runBridge(['create', '--worker', 'pi', '--cwd', repoDir, '--owner', owner]);
    assert.strictEqual(created.ok, true);
    const sessionId = created.result.value.session;

    // 1. Pure PTY Preparing tools spinner redraws must trigger wait_reason=stalled.
    const stalled = runBridge([
      'wait',
      '--session',
      sessionId,
      '--for',
      'tui-idle',
      '--stall-timeout-ms',
      '1200',
    ]);
    assert.strictEqual(stalled.ok, true, `stalled not ok: ${JSON.stringify(stalled)}`);
    const stalledVal = stalled.result.value;
    assert.strictEqual(stalledVal.outcome, 'stalled');
    assert.strictEqual(stalledVal.timed_out, true, `stalled expected timed_out=true: ${JSON.stringify(stalledVal)}`);
    assert.strictEqual(stalledVal.stalled, true, `stalled expected stalled=true: ${JSON.stringify(stalledVal)}`);
    assert.strictEqual(stalledVal.wait_reason, 'stalled', `stalled expected wait_reason=stalled: ${JSON.stringify(stalledVal)}`);

    // 2. Trigger tool_execution_start(bash) while PTY keeps redrawing -> must report tool_silent without killing session.
    control(sessionId, 'TOOL_SILENT');
    const toolSilent = runBridge([
      'wait',
      '--session',
      sessionId,
      '--for',
      'tui-idle',
      '--stall-timeout-ms',
      '1200',
    ]);
    assert.strictEqual(toolSilent.ok, true, `toolSilent not ok: ${JSON.stringify(toolSilent)}`);
    const toolVal = toolSilent.result.value;
    assert.strictEqual(toolVal.timed_out, true, `toolSilent expected timed_out=true: ${JSON.stringify(toolVal)}`);
    assert.strictEqual(toolVal.stalled, true, `toolSilent expected stalled=true: ${JSON.stringify(toolVal)}`);
    assert.strictEqual(toolVal.wait_reason, 'tool_silent', `toolSilent expected wait_reason=tool_silent: ${JSON.stringify(toolVal)}`);
    assert.strictEqual(toolVal.tool_name, 'bash', `toolSilent expected tool_name=bash: ${JSON.stringify(toolVal)}`);

    // 3. Finish turn -> wait returns completed and raw read + structured output remain intact.
    control(sessionId, 'FINISH');
    const completed = runBridge([
      'wait',
      '--session',
      sessionId,
      '--for',
      'tui-idle',
      '--stall-timeout-ms',
      '5000',
    ]);
    assert.strictEqual(completed.ok, true, `completed not ok: ${JSON.stringify(completed)}`);
    assert.strictEqual(
      completed.result.value.satisfied,
      true,
      `completed expected satisfied=true: ${JSON.stringify(completed.result.value)}`
    );
    assert.strictEqual(
      completed.result.value.wait_reason,
      'completed',
      `completed expected wait_reason=completed: ${JSON.stringify(completed.result.value)}`
    );

    assert.strictEqual(completed.result.value.outcome, 'turn_completed');
    const rawRead = runBridge(['read', '--session', sessionId, '--cursor', '0', '--limit', '65536']);
    assert(rawRead.result.value.next_cursor > 0, 'expected non-empty raw PTY bytes');
    assert(
      (rawRead.result.value.screen || '').includes('Preparing tools...'),
      `expected rendered screen to contain Preparing tools..., got: ${rawRead.result.value.screen}`
    );

    const reportTurn = completed.result.value.result_turn;
    assert.strictEqual(reportTurn, 1);
    const first = runBridge(['output', '--session', sessionId, '--turn', String(reportTurn)]).result.value;
    assert.strictEqual(first.session, sessionId);
    assert.strictEqual(first.eof, false);
    assert(first.next_offset > 0);

    const sibling = runBridge(['create', '--worker', 'pi', '--cwd', repoDir,
      '--owner', 'fixture-111-task-b']).result.value;
    const wrongSession = runBridge(['output', '--session', sibling.session, '--turn', String(first.turn)], true);
    assert.strictEqual(wrongSession.ok, false, 'unfinished sibling cannot supply task A report');
    const exportPath = join(workDir, 'paged-report.txt');
    const report = runBridge(['output', '--session', sessionId, '--turn', String(first.turn),
      '--out', exportPath]).result.value;
    assert.strictEqual(report.session, sessionId);
    assert.strictEqual(report.turn, first.turn);
    assert.strictEqual(report.truncated, false);
    assert.strictEqual(report.total_bytes, Buffer.byteLength(failedChecksReport));
    assert.strictEqual(readFileSync(exportPath, 'utf8'), failedChecksReport);
    const { setTimeout: delay } = require('node:timers/promises');
    runBridge(['send', '--session', sessionId, '--text', 'BEGIN_EMPTY']);
    for (let i = 0; i < 60; i++) {
      const restarted = runBridge(['show', '--session', sessionId]).result.value;
      if (restarted.phase === 'running' && restarted.result_turn == null) break;
      assert(i < 59, 'new Pi turn did not clear its old receipt');
      await delay(50);
    }
    control(sessionId, 'SETTLE_EMPTY');
    const empty = runBridge(['wait', '--session', sessionId, '--for', 'tui-idle',
      '--timeout-ms', '5000']).result.value;
    assert.strictEqual(empty.outcome, 'turn_completed');
    assert.strictEqual(empty.result_turn ?? null, null, 'an empty turn must not inherit the previous report');
    const historical = runBridge(['output', '--session', sessionId, '--turn', String(reportTurn)]).result.value;
    assert.strictEqual(historical.turn, reportTurn);
    assert.strictEqual(historical.text, first.text);

    // A fresh client can reconcile the original handle after losing its create response.
    const listed = runBridge(['list']).result.value.sessions;
    assert.deepStrictEqual(listed.filter(s => s.owner === owner).map(s => s.session), [sessionId]);
    const aPid = runBridge(['show', '--session', sessionId]).result.value.process_id;
    assert(Number.isInteger(aPid) && aPid > 0);
    assert.strictEqual(runBridge(['close', '--session', sessionId]).result.value.accepted, true);
    for (let i = 0; i < 60; i++) {
      try {
        process.kill(aPid, 0);
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
        break;
      }
      assert(i < 59, 'owned task A process survived close');
      await delay(50);
    }
    assert.strictEqual(runBridge(['close', '--session', sessionId]).result.value.accepted, true);
    assert.strictEqual(runBridge(['show', '--session', sibling.session]).ok, true);
    control(sibling.session, 'EXIT_NONZERO');
    const exit = runBridge(['wait', '--session', sibling.session, '--for', 'exit',
      '--timeout-ms', '5000']).result.value;
    assert.strictEqual(exit.exit_code, 7);
    assert.strictEqual(exit.outcome, 'process_failed');
    runBridge(['close', '--session', sibling.session]);
  } finally {
    spawnSync(binary, ['server', 'stop'], {
      cwd: repoDir,
      env: isoEnv,
      encoding: 'utf8',
    });
    assert(resolve(workDir).startsWith(join(resolve(tmpBase), 'ab88-')), 'cleanup must stay in the owned test directory');
    // Runtime stop is acknowledged before its process releases Windows cwd handles.
    rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

  for (const worker of ['agy', 'opencode', 'gemini', 'cursor-agent', 'kimi']) await test(worker + ' native probe requires explicit opt-in and a dedicated temporary directory', () => {
    const probe = join(root, 'scripts', worker + '-worker-probe.mjs');
    const call = (args) => spawnSync(process.execPath, [probe, ...args], {
      encoding: 'utf8', windowsHide: true,
    });
    const missingOptIn = call([]);
    assert.notStrictEqual(missingOptIn.status, 0);
    assert.match(missingOptIn.stderr, /--run-live/);
    const sharedTemp = call(['--run-live', process.execPath, process.execPath, tmpdir()]);
    assert.notStrictEqual(sharedTemp.status, 0);
    assert.match(sharedTemp.stderr, /Probe root must be below the system temp directory/);
  });

  await test('live policy probe requires explicit opt-in and configured roles before Runtime launch', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'policy-probe-optin-'));
    try {
      const config = join(workDir, 'models.json');
      const output = join(workDir, 'evidence');
      writeFileSync(config, '{}');
      const args = [join(root, 'scripts', 'pi-policy-probe.mjs'), '--binary', join(workDir, 'missing-binary'), '--config', config, '--output', output];
      const missingOptIn = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true });
      assert.notStrictEqual(missingOptIn.status, 0);
      assert.match(missingOptIn.stderr, /Explicit opt-in required/);
      assert.strictEqual(existsSync(output), false);
      const missingRoles = spawnSync(process.execPath, [...args, '--run-live'], { encoding: 'utf8', windowsHide: true });
      assert.notStrictEqual(missingRoles.status, 0);
      assert.match(missingRoles.stderr, /Explicit role models required/);
      assert.strictEqual(existsSync(join(output, 'runtime')), false);
      assert.strictEqual(existsSync(join(output, 'pi-sessions')), false);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  console.log('\nAll launcher tests passed.\n');
}

runAll().catch((error) => {
  console.error(error);
  process.exit(1);
});
