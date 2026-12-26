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
      const row = { worker: 'codex', pid: 123 };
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
        ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: home,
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
    const cwd = join(home, 'worker cwd');
    mkdirSync(cwd);
    // The Windows runner may spell the same directory using a DOS 8.3 alias.
    const expectedCwd = realPath(cwd);
    const trace = join(home, 'worker-trace.jsonl');
    const versionOverride = join(home, 'fixture-version');
    const openCodeHelp = join(home, 'opencode-help');
    const agyHelpVariant = join(home, 'agy-help-variant');
    const hostKeys = [
      'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_TRAJECTORY_ID', 'ANTIGRAVITY_AGENT',
      'CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'AGENT_BRIDGE_CLIENT_KIND', 'AGENT_BRIDGE_CLIENT_SESSION_ID',
    ];
    const isoEnv = {
      ...process.env,
      HOME: home, USERPROFILE: home, LOCALAPPDATA: home, CODEX_HOME: join(home, 'codex-state'),
      AGENT_BRIDGE_HOME: join(home, 'bridge'),
      XDG_RUNTIME_DIR: home, USERNAME: 'ab-matrix-' + process.pid, USERDOMAIN: 'local',
      AGENT_BRIDGE_WEB_ADDR: '127.0.0.1:0',
      PATH: home + delimiter + process.env.PATH,
    };
    for (const name of [...hostKeys, 'AGENT_BRIDGE_SESSION_ID', 'AGENT_BRIDGE_WORKER']) delete isoEnv[name];
    mkdirSync(join(home, 'node_modules'));
    const makeStub = (worker) => {
      const script = join('node_modules', worker + '-stub.cjs');
      writeFileSync(join(home, script), [
        "const { appendFileSync } = require('node:fs');",
        'const argv = process.argv.slice(2);',
        'appendFileSync(' + JSON.stringify(trace) + ', JSON.stringify({ worker: ' + JSON.stringify(worker) +
          ', argv, cwd: process.cwd(), pid: process.pid, marker: process.env.AGENT_BRIDGE_WORKER ?? null,' +
          ' session: process.env.AGENT_BRIDGE_SESSION_ID ?? null, inheritedHost: ' + JSON.stringify(hostKeys) +
          '.some(key => Object.hasOwn(process.env, key)) }) + "\\n");',
        'if (argv.includes("--version")) { const file = ' + JSON.stringify(versionOverride) +
          '; console.log(require("node:fs").existsSync(file) ? require("node:fs").readFileSync(file, "utf8") : ' +
          JSON.stringify(worker === 'dsh' ? '0.3.0-rc.4' : worker === 'opencode' ? '2.0.22' : '1.10.0') + '); process.exit(0); }',
        "if (argv.includes('--help')) {",
        '  if (' + JSON.stringify(worker) + ' === "dsh") {',
        '    if (argv.join(" ") !== "--profile headless --help") process.exit(2);',
        '    console.log("  --json  JSONL events"); process.exit(0);',
        '  }',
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
        '  process.exit(0);',
        '}',
        '  const prompt = argv[argv.indexOf("--") + 1];',
        '  const model = argv[argv.indexOf("--model") + 1];',
        '  const sessionID = "ses_fixture_" + process.pid;',
        '  if (' + JSON.stringify(worker) + ' === "opencode") {',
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
        '} else if (' + JSON.stringify(worker) + ' === "agy") {',
        '  const prompt = argv[argv.indexOf("--print") + 1];',
        '  if (prompt === "hold AGY fixture") { setTimeout(() => {}, 20000); } else {',
        '    const input = require("node:fs").readFileSync("agy-sample.txt", "utf8");',
        '    console.error(JSON.stringify({ conversation_id: "diagnostic", status: "SUCCESS", response: "stderr only" }));',
        '    console.log(JSON.stringify({ conversation_id: "fixture-cid", status: prompt === "fail AGY fixture" ? "ERROR" : "SUCCESS", response: input }));',
        '  }',
        '} else if (' + JSON.stringify(worker) + ' === "dsh") {',
        '  if (argv.join(" ") !== "--profile headless --json -") process.exit(2);',
        '  const chunks = [];',
        '  process.stdin.on("data", chunk => chunks.push(chunk));',
        '  process.stdin.on("end", () => {',
        '    const prompt = Buffer.concat(chunks).toString("utf8");',
        '    appendFileSync(' + JSON.stringify(trace) + ', JSON.stringify({worker:"dsh", stdin:prompt, pid:process.pid}) + "\\n");',
        '    const sessionId = "dsh-fixture-" + process.pid;',
        '    console.log(JSON.stringify({type:"session",sessionId}));',
        '    if (prompt === "hold DSH fixture") { setTimeout(() => {}, 20000); return; }',
        '    console.error(JSON.stringify({type:"error",message:"stderr only"}));',
        '    if (prompt === "fail DSH fixture") { console.log(JSON.stringify({type:"error"})); return; }',
        '    console.log(JSON.stringify({type:"final",sessionId,reason:{kind:"completed"},text:prompt}));',
        '  });',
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
    for (const worker of ['codex', 'pi', 'opencode']) isoEnv[worker.toUpperCase() + '_BIN'] = makeStub(worker);
    makeStub('agy');
    // Exercise PATH discovery of Windows .cmd stubs without AGY_BIN.
    delete isoEnv.AGY_BIN;
    makeStub('dsh');
    delete isoEnv.DSH_BIN;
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
    const bridge = (args, host) => spawnSync(binary, args, {
      cwd: home, env: { ...isoEnv, ...hostEnv[host] }, encoding: 'utf8', timeout: 8000, windowsHide: true,
    });
    const success = (args, host) => {
      const result = bridge(args, host);
      assert.strictEqual(result.status, 0, result.stdout || result.stderr || String(result.error));
      const body = JSON.parse(result.stdout);
      assert.strictEqual(body.ok, true, result.stdout);
      return body.result.value;
    };
    const runtime = spawn(binary, ['server', 'run'], { cwd: home, stdio: 'ignore', windowsHide: true,
      env: { ...isoEnv, CODEX_THREAD_ID: 'runtime-host-marker', ANTIGRAVITY_CONVERSATION_ID: 'runtime-host-marker' } });
    const stopped = once(runtime, 'close');
    let owned = false;
    try {
      await poll(() => {
        const status = bridge(['server', 'status']);
        return (owned = status.status === 0 && JSON.parse(status.stdout).result.value.process_id === runtime.pid);
      }, 'isolated fixture Runtime did not start');
      for (const [host, worker] of [['codex', 'pi'], ['manual', 'codex']]) {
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
              exitCode: state.exit_code, error: state.error, pty,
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
          assert.strictEqual(launch.marker, worker);
          assert.match(launch.session, /^[a-f0-9-]{36}$/i);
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
      const deniedEffort = (worker, model, effort, allowHelp = false) => {
        const before = readTrace().length;
        const result = bridge(['create', '--worker', worker, '--cwd', cwd, '--model', model, '--effort', effort], 'agy');
        assert.strictEqual(result.error, undefined, String(result.error));
        assert.notStrictEqual(result.status, 0);
        assert.match(result.stderr + result.stdout, /effort|thinking|reasoning/i);
        const started = readTrace().slice(before);
        assert.ok(started.every(entry => allowHelp && entry.argv.every(arg => arg === '--help' || arg === '--version')),
          'denied effort must not launch the target Worker');
      };
      deniedEffort('pi', 'fixture/pi:low', 'high');
      deniedEffort('codex', 'fixture-codex', 'nonsense');

      const discover = (override, worker = 'codex', installedFixtureEnv = {}) => {
        const first = readTrace().length;
        const env = { ...isoEnv, ...hostEnv.agy, ...installedFixtureEnv };
        if (override) env[worker.toUpperCase() + '_BIN'] = override;
        if (Object.hasOwn(env, 'AGY_BIN') && env.AGY_BIN === undefined) delete env.AGY_BIN;
        const result = spawnSync(binary, ['doctor', '--worker', worker], {
          cwd: home, env,
          encoding: 'utf8', timeout: 8000, windowsHide: true,
        });
        assert.strictEqual(result.error, undefined, String(result.error));
        const probes = readTrace().slice(first);
        assert.ok(probes.every(entry => entry.worker === worker && !entry.inheritedHost &&
          (worker === 'opencode'
            ? ['--version', 'run --help'].includes(entry.argv.join(' '))
            : worker === 'dsh' ? ['--version', '--profile headless --help'].includes(entry.argv.join(' '))
            : entry.argv.length === 1 && ['--version', '--help'].includes(entry.argv[0]))));
        if (!override) assert.equal(probes[0]?.argv[0], '--version');
        return result.stdout.split('\n').filter(line => line.trim().startsWith('{'))
          .map(line => JSON.parse(line)).find(entry => entry.worker_capabilities)
          .worker_capabilities;
      };
      assert.equal(discover(join(home, 'missing-codex')).availability, 'not_installed');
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
        ]) {
          const id = await launchEffort(worker, model, effort, native);
          assert.strictEqual(success(['close', '--session', id], 'agy').accepted, true);
          active.pop();
        }
        assert.deepStrictEqual(readFileSync(config), configBytes);
      } finally {
        for (const id of active) assert.strictEqual(success(['close', '--session', id], 'agy').accepted, true);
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
      assert.equal(agyDoctor.effort, 'available');
      assert.equal(agyDoctor.model, 'available');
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
        assert.equal(launch.requested.effort, 'low');
        assert.equal(launch.applied.effort, 'low');
        assert.equal(launch.requested.model, agyModel);
        assert.equal(launch.applied.model, agyModel);
        const transcript = success(['read', '--session', agy.session], 'codex');
        assert(Buffer.from(transcript.data_base64, 'base64').toString('utf8').includes('stderr only'));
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

      const beforeAgyDenied = readTrace();
      for (const options of [['--always-approve'], ['--pi-policy', join(home, 'no-policy')]]) {
        const denied = bridge(['create', '--worker', 'agy', '--cwd', cwd, '--prompt', 'denied option', ...options], 'codex');
        assert.notStrictEqual(denied.status, 0);
      }
      assert.notStrictEqual(bridge(['terminal', '--worker', 'agy', '--cwd', cwd], 'codex').status, 0);
      assert.deepStrictEqual(readTrace(), beforeAgyDenied, 'forbidden AGY options must not probe or launch');
      const noEffort = bridge(['create', '--worker', 'agy', '--cwd', cwd, '--prompt', 'denied effort', '--effort', 'minimal'], 'codex');
      assert.notStrictEqual(noEffort.status, 0);
      assert.match(noEffort.stderr + noEffort.stdout, /effort/i);
      assert.ok(readTrace().slice(beforeAgyDenied.length).every(entry => entry.worker === 'agy' &&
        entry.argv.length === 1 && ['--version', '--help'].includes(entry.argv[0])), 'unsupported effort must never dispatch');
      assert.deepStrictEqual(success(['list']).sessions, [], 'AGY fixture sessions must be cleaned up');
      const dshDoctor = discover(undefined, 'dsh');
      assert.equal(dshDoctor.version, '0.3.0-rc.4');
      assert.equal(dshDoctor.headless, 'available');
      assert.equal(dshDoctor.model, 'unsupported');
      assert.equal(dshDoctor.effort, 'unsupported');
      assert.deepStrictEqual(dshDoctor.result, {
        completion_evidence: 'dsh_headless_jsonl', output: 'dsh_headless_jsonl', quota: 'unknown',
      });
      const startDsh = (prompt, host) => success([
        'create', '--worker', 'dsh', '--cwd', cwd, '--prompt', prompt,
      ], host).session;
      for (const host of ['agy', 'codex']) {
        const prompt = 'DSH UTF-8 中文 & | < > % ^ "\n' + 'large stdin '.repeat(1500);
        const before = readTrace().length;
        const id = startDsh(prompt, host);
        try {
          const state = success(['wait', '--session', id, '--for', 'exit', '--timeout-ms', '5000'], host);
          assert(state.satisfied && !state.timed_out && state.exit_code === 0);
          const launches = readTrace().slice(before);
          const proc = launches.find(entry => entry.worker === 'dsh' && entry.argv?.includes('--json'));
          assert(proc, 'DSH process did not start');
          assert.equal(realPath(proc.cwd), expectedCwd);
          assert.equal(proc.inheritedHost, false);
          assert.deepStrictEqual(proc.argv, ['--profile', 'headless', '--json', '-']);
          assert.equal(launches.find(entry => entry.stdin !== undefined)?.stdin, prompt);
          const report = success(['output', '--session', id, '--turn', '1', '--limit', '65536'], host);
          assert.equal(report.source, 'dsh_headless_jsonl');
          let text = report.text, page = report;
          while (!page.eof) {
            page = success(['output', '--session', id, '--turn', '1', '--offset', String(page.next_offset), '--limit', '65536'], host);
            text += page.text;
          }
          assert.equal(text, prompt);
          const receipt = success(['show', '--session', id], host).launch;
          for (const selection of ['requested', 'applied', 'effective']) {
            assert.equal(receipt[selection].model ?? null, null);
            assert.equal(receipt[selection].effort ?? null, null);
          }
          assert.notStrictEqual(bridge(['send', '--session', id, '--text', 'again'], host).status, 0);
        } finally { success(['close', '--session', id], host); }
      }
      const beforeDshDenied = readTrace();
      for (const host of ['agy', 'codex', 'manual']) {
        for (const options of [['--model', 'fixture/model'], ['--effort', 'low'], ['--always-approve'],
          ['--pi-policy', join(home, 'no-policy')], ['--prompt', ' ']]) {
          assert.notStrictEqual(bridge(['create', '--worker', 'dsh', '--cwd', cwd, '--prompt', 'denied', ...options], host).status, 0);
        }
        assert.notStrictEqual(bridge(['terminal', '--worker', 'dsh', '--cwd', cwd], host).status, 0);
        assert.notStrictEqual(bridge(['create', '--worker', 'dsh', '--cwd', cwd], host).status, 0);
      }
      assert.notStrictEqual(bridge(['create', '--worker', 'dsh', '--cwd', cwd, '--prompt', 'denied'], 'manual').status, 0);
      assert.deepStrictEqual(readTrace(), beforeDshDenied, 'denied DSH options/hosts must not probe or launch');
      const failedDsh = startDsh('fail DSH fixture', 'codex');
      try {
        const state = success(['wait', '--session', failedDsh, '--for', 'exit', '--timeout-ms', '5000'], 'codex');
        assert.notStrictEqual(state.exit_code, 0);
        assert.notStrictEqual(bridge(['output', '--session', failedDsh, '--turn', '1'], 'codex').status, 0);
      } finally { success(['close', '--session', failedDsh], 'codex'); }
      const beforeHold = readTrace().length;
      const heldDsh = startDsh('hold DSH fixture', 'agy');
      let dshClosed = false;
      try {
        const proc = await poll(() => readTrace().slice(beforeHold).find(entry => entry.stdin === 'hold DSH fixture'),
          'DSH cancellation fixture did not receive EOF');
        assert.equal(success(['close', '--session', heldDsh], 'agy').accepted, true);
        dshClosed = true;
        await poll(() => {
          try { process.kill(proc.pid, 0); return false; }
          catch (error) { if (error.code === 'ESRCH') return true; throw error; }
        }, 'DSH child remained after closing its owning session');
      } finally { if (!dshClosed) success(['close', '--session', heldDsh], 'agy'); }
      assert.deepStrictEqual(success(['list']).sessions, []);
      const beforeRejected = readTrace();
      for (const [host, worker] of [
        ['codex', 'codex'], ['codex', 'gemini'], ['codex', 'unknown-worker'], ['agy', 'unknown-worker'],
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
      if (owned) bridge(['server', 'stop']);
      await Promise.race([stopped, delay(2000)]);
      if (runtime.exitCode === null && runtime.signalCode === null) {
        runtime.kill();
        await stopped;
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

  await test('codex app-server e2e: handles >6000-char send, output turns, approvals, interrupt, failure, hook isolation, and clean close', async () => {
    const { once } = require('node:events');
    const { setTimeout: delay } = require('node:timers/promises');
    const workDir = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'ab-cas-'));
    const repoDir = join(workDir, 'repo');
    mkdirSync(repoDir, { recursive: true });
    const tracePath = join(workDir, 'app-server-trace.jsonl');
    const stubScript = join(workDir, 'codex-app-server-stub.cjs');
    const stubSource = `
      const fs = require('node:fs');
      const readline = require('node:readline');
      const args = process.argv.slice(2);
      const trace = ${JSON.stringify(tracePath)};
      const record = (entry) => fs.appendFileSync(trace, JSON.stringify({ pid: process.pid, ...entry }) + '\\n');
      if (args.length === 1 && args[0] === '--version') {
        console.log('codex-cli 0.180.0');
        process.exit(0);
      }
      if (args.length === 1 && args[0] === '--help') {
        console.log('Commands:\\n  app-server  Run the app server\\nOptions:\\n  -c, --config <key=value>\\n  -m, --model <MODEL>');
        process.exit(0);
      }
      if (args.length === 2 && args[0] === 'app-server' && args[1] === '--help') {
        console.log('Options:\\n  --listen <URL>\\n  --stdio');
        process.exit(0);
      }
      if (args[0] !== 'app-server' || !args.includes('stdio://')) {
        record({ unexpectedArgs: args });
        process.exit(2);
      }
      record({ event: 'spawn', args, cwd: process.cwd(), hasSessionEnv: Boolean(process.env.AGENT_BRIDGE_SESSION_ID) });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
      let turnCounter = 0;
      let heldTurnId = null;
      let pendingApprovalTurnId = null;
      const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
      rl.on('line', (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        record({ event: 'recv', msg });
        if (msg.method === 'initialize') {
          send({ id: msg.id, result: { userAgent: 'codex-stub/0.180.0' } });
          return;
        }
        if (msg.method === 'initialized') return;
        if (msg.method === 'thread/start') {
          send({
            id: msg.id,
            result: {
              thread: { id: 'thr-fixture-1' },
              model: msg.params.model || 'default-effective-model',
              reasoningEffort: 'high',
            },
          });
          return;
        }
        if (msg.method === 'turn/start') {
          turnCounter += 1;
          const turnId = 'turn-fixture-' + turnCounter;
          const prompt = msg.params.input?.[0]?.text || '';
          send({ id: msg.id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } });
          send({ method: 'turn/started', params: { threadId: msg.params.threadId, turn: { id: turnId, status: 'inProgress', items: [] } } });
          if (prompt === 'TRIGGER_APPROVAL') {
            pendingApprovalTurnId = turnId;
            send({ id: 900, method: 'item/commandExecution/requestApproval', params: { threadId: msg.params.threadId, turnId, itemId: 'cmd-1', command: 'echo ok' } });
            return;
          }
          if (prompt === 'TRIGGER_HOLD') {
            heldTurnId = turnId;
            send({ method: 'item/started', params: { threadId: msg.params.threadId, turnId, item: { type: 'commandExecution', id: 'hold-1', command: 'sleep 999' } } });
            return;
          }
          if (prompt === 'TRIGGER_FAIL') {
            send({ method: 'turn/completed', params: { threadId: msg.params.threadId, turn: { id: turnId, status: 'failed', items: [], error: { message: 'boom-turn-error' } } } });
            return;
          }
          const reply = 'ACK:' + prompt.length + ':' + prompt.slice(0, 12) + ':' + prompt.slice(-12);
          send({ method: 'item/started', params: { threadId: msg.params.threadId, turnId, item: { type: 'agentMessage', id: 'msg-' + turnCounter, text: '' } } });
          send({ method: 'item/agentMessage/delta', params: { threadId: msg.params.threadId, turnId, itemId: 'msg-' + turnCounter, delta: reply } });
          send({ method: 'item/completed', params: { threadId: msg.params.threadId, turnId, item: { type: 'agentMessage', id: 'msg-' + turnCounter, text: reply } } });
          send({ method: 'turn/completed', params: { threadId: msg.params.threadId, turn: { id: turnId, status: 'completed', items: [] } } });
          return;
        }
        if (msg.method === 'turn/interrupt') {
          if (heldTurnId && msg.params.turnId === heldTurnId) {
            const tid = heldTurnId;
            heldTurnId = null;
            send({ id: msg.id, result: {} });
            send({ method: 'turn/completed', params: { threadId: msg.params.threadId, turn: { id: tid, status: 'interrupted', items: [] } } });
          } else {
            send({ id: msg.id, result: {} });
          }
          return;
        }
        if (msg.id === 900 && pendingApprovalTurnId) {
          const tid = pendingApprovalTurnId;
          pendingApprovalTurnId = null;
          const decision = msg.result?.decision || 'none';
          const reply = 'APPROVAL_DECISION:' + decision;
          send({ method: 'item/completed', params: { threadId: 'thr-fixture-1', turnId: tid, item: { type: 'agentMessage', id: 'msg-app', text: reply } } });
          send({ method: 'turn/completed', params: { threadId: 'thr-fixture-1', turn: { id: tid, status: 'completed', items: [] } } });
        }
      });
      rl.on('close', () => process.exit(0));
    `;
    writeFileSync(stubScript, stubSource, 'utf8');
    const win = process.platform === 'win32';
    const stubBin = join(workDir, win ? 'codex.cmd' : 'codex');
    writeFileSync(
      stubBin,
      win
        ? '@echo off\r\n"' + process.execPath + '" "%~dp0codex-app-server-stub.cjs" %*\r\n'
        : '#!/usr/bin/env sh\nexec "' + process.execPath + '" "' + stubScript + '" "$@"\n',
      { mode: 0o700 }
    );
    const isoEnv = {
      ...process.env,
      HOME: workDir,
      USERPROFILE: workDir,
      LOCALAPPDATA: workDir,
      CODEX_HOME: join(workDir, 'codex-state'),
      AGENT_BRIDGE_HOME: join(workDir, 'bridge'),
      XDG_RUNTIME_DIR: workDir,
      USERNAME: 'ab-cas-' + process.pid,
      USERDOMAIN: 'local',
      AGENT_BRIDGE_WEB_ADDR: '127.0.0.1:0',
      CODEX_BIN: stubBin,
      ANTIGRAVITY_CONVERSATION_ID: 'agy-cas-test',
    };
    delete isoEnv.CODEX_THREAD_ID;
    delete isoEnv.CODEX_SESSION_ID;
    delete isoEnv.AGENT_BRIDGE_SESSION_ID;
    const bridge = (args, allowFail = false) => {
      const res = spawnSync(binary, args, { cwd: repoDir, env: isoEnv, encoding: 'utf8', timeout: 10000, windowsHide: true });
      if (!allowFail) assert.strictEqual(res.status, 0, res.stdout || res.stderr || String(res.error));
      return res;
    };
    const ok = (args) => JSON.parse(bridge(args).stdout).result.value;
    const runtime = spawn(binary, ['server', 'run'], { cwd: repoDir, env: isoEnv, stdio: 'ignore', windowsHide: true });
    const stopped = once(runtime, 'close');
    try {
      await poll(() => {
        const res = bridge(['server', 'status'], true);
        return res.status === 0 && JSON.parse(res.stdout).result.value.process_id === runtime.pid;
      }, 'isolated codex app-server runtime did not start');

      const docLines = bridge(['doctor', '--worker', 'codex']).stdout.split('\n').filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l));
      const caps = docLines.find((d) => d.worker_capabilities).worker_capabilities;
      assert.strictEqual(caps.availability, 'available');
      assert.strictEqual(caps.app_server, 'available');
      assert.deepStrictEqual(caps.result, {
        completion_evidence: 'codex_app_server',
        output: 'codex_app_server',
        quota: 'unknown',
      });

      const created = ok(['create', '--worker', 'codex', '--cwd', repoDir, '--model', 'fixture-codex', '--effort', 'high', '--always-approve', '--prompt', 'START_TURN_1']);
      const sid = created.session;
      assert.strictEqual(created.launch.effective.model, 'fixture-codex');
      assert.strictEqual(created.launch.effective.effort, 'high');

      const w1 = ok(['wait', '--session', sid, '--for', 'tui-idle', '--timeout-ms', '5000']);
      assert.strictEqual(w1.satisfied, true);
      assert.strictEqual(w1.outcome, 'turn_completed');
      assert.strictEqual(w1.result_turn, 1);
      const out1 = ok(['output', '--session', sid, '--turn', '1']);
      assert.strictEqual(out1.source, 'codex_app_server');
      assert.strictEqual(out1.text, 'ACK:' + 'START_TURN_1'.length + ':START_TURN_1:START_TURN_1');

      const largePrompt = 'PREFIX-中文-' + '长'.repeat(6200) + '-"quoted"-\nTAIL-END';
      assert(largePrompt.length > 6200, 'test prompt must exceed 6200 chars');
      ok(['send', '--session', sid, '--text', largePrompt]);
      const w2 = ok(['wait', '--session', sid, '--for', 'tui-idle', '--timeout-ms', '5000']);
      assert.strictEqual(w2.satisfied, true);
      assert.strictEqual(w2.outcome, 'turn_completed');
      assert.strictEqual(w2.result_turn, 2);
      const out2 = ok(['output', '--session', sid, '--turn', '2']);
      assert.strictEqual(out2.source, 'codex_app_server');
      assert.strictEqual(out2.text, 'ACK:' + largePrompt.length + ':' + largePrompt.slice(0, 12) + ':' + largePrompt.slice(-12));

      const traces = readFileSync(tracePath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      const spawnRec = traces.find((t) => t.event === 'spawn');
      assert.strictEqual(spawnRec.hasSessionEnv, false, 'app-server must not inherit hook session env');
      const turn2Recv = traces.find((t) => t.event === 'recv' && t.msg.method === 'turn/start' && t.msg.params.input[0].text === largePrompt);
      assert(turn2Recv, 'stub must receive exact >6200-char prompt in turn/start JSON');

      const hookInject = spawnSync(binary, ['__hook', '--worker', 'codex'], {
        cwd: repoDir,
        env: isoEnv,
        input: JSON.stringify({ hookEventName: 'Stop', session_id: '00000000-0000-4000-8000-0000000000aa', cwd: repoDir }),
        encoding: 'utf8',
      });
      assert.strictEqual(hookInject.status, 0);
      const afterHook = ok(['show', '--session', sid]);
      assert.strictEqual(afterHook.result_turn, 2, 'external hook must not bind to app-server session');

      // Hold + interrupt
      ok(['send', '--session', sid, '--text', 'TRIGGER_HOLD']);
      await poll(() => ok(['show', '--session', sid]).phase === 'running', 'hold turn did not enter running');
      ok(['send', '--session', sid, '--interrupt']);
      const wInt = ok(['wait', '--session', sid, '--for', 'tui-idle', '--timeout-ms', '5000']);
      assert.strictEqual(wInt.outcome, 'turn_interrupted');
      assert.strictEqual(wInt.result_turn ?? null, null);

      // Failure
      ok(['send', '--session', sid, '--text', 'TRIGGER_FAIL']);
      const wFail = ok(['wait', '--session', sid, '--for', 'tui-idle', '--timeout-ms', '5000']);
      assert.strictEqual(wFail.outcome, 'turn_failed');
      assert.strictEqual(wFail.result_turn ?? null, null);
      const readFail = ok(['read', '--session', sid, '--cursor', '0', '--limit', '65536']);
      assert((readFail.screen || '').includes('boom-turn-error'));

      // Close main session and verify child exited
      const pid = ok(['show', '--session', sid]).process_id;
      assert.strictEqual(ok(['close', '--session', sid]).accepted, true);
      await poll(() => {
        try { process.kill(pid, 0); return false; } catch (e) { if (e.code === 'ESRCH') return true; throw e; }
      }, 'codex app-server child did not exit after close');

      // Approval flow on a second session without --always-approve
      const sApp = ok(['create', '--worker', 'codex', '--cwd', repoDir, '--prompt', 'TRIGGER_APPROVAL']).session;
      const wWait = ok(['wait', '--session', sApp, '--for', 'tui-idle', '--timeout-ms', '5000']);
      assert.strictEqual(wWait.wait_reason, 'waiting_for_input');
      assert.strictEqual(wWait.outcome, 'permission_waiting');
      ok(['send', '--session', sApp, '--text', 'approve']);
      const wAppDone = ok(['wait', '--session', sApp, '--for', 'tui-idle', '--timeout-ms', '5000']);
      assert.strictEqual(wAppDone.outcome, 'turn_completed');
      assert.strictEqual(ok(['output', '--session', sApp, '--turn', '1']).text, 'APPROVAL_DECISION:accept');
      assert.strictEqual(ok(['close', '--session', sApp]).accepted, true);
    } finally {
      bridge(['server', 'stop'], true);
      await Promise.race([stopped, delay(5000)]);
      rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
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
