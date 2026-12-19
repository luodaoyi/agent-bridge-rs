import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function runHeadlessProbe(worker, source = `${worker}_headless_json`, binEnv = worker.toUpperCase() + '_BIN', workerEnv = () => ({})) {
  const [optIn, bridge, executable, tempRoot, model, ...extra] = process.argv.slice(2);
  if (optIn !== '--run-live' || !bridge || !executable || !tempRoot || extra.length ||
      ![bridge, executable, tempRoot].every(isAbsolute)) {
    throw new Error(`Usage: node scripts/${worker}-worker-probe.mjs --run-live <absolute-bridge> <absolute-${worker}> <absolute-dedicated-temp-root> [model]`);
  }
  const systemTemp = realpathSync.native(tmpdir());
  assert(lstatSync(tempRoot).isDirectory(), 'Probe root must be an existing plain directory');
  const parent = realpathSync.native(tempRoot);
  const rel = relative(systemTemp, parent);
  assert(rel && !isAbsolute(rel) && !rel.split(sep).includes('..'), 'Probe root must be below the system temp directory');
  assert(readdirSync(parent).length === 0, 'Probe root must be dedicated and empty');

  // Preserve the CLI's normal profile and authentication. The workspace and
  // TMP settings scope our probe files; they are not a sandbox for CLI state.
  const dir = mkdtempSync(join(parent, `${worker}-`));
  const cwd = join(dir, 'work');
  const sampleFile = join(cwd, 'sample.txt');
  const sample = randomUUID();
  let runtime, exited, owned = false, session, evidence;
  let interrupted = false;
  const interrupt = () => { interrupted = true; };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  const env = {
    ...process.env, ...workerEnv(dir),
    AGENT_BRIDGE_HOME: join(dir, 'bridge'), AGENT_BRIDGE_WEB_ADDR: '127.0.0.1:0',
    AGENT_BRIDGE_ALLOWED_ROOTS: cwd, TMPDIR: dir, TMP: dir, TEMP: dir, XDG_RUNTIME_DIR: dir, [binEnv]: executable,
  };
  for (const key of ['CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'ANTIGRAVITY_CONVERSATION_ID',
    'ANTIGRAVITY_TRAJECTORY_ID', 'ANTIGRAVITY_AGENT', 'AGENT_BRIDGE_CLIENT_KIND',
    'AGENT_BRIDGE_CLIENT_SESSION_ID', 'AGENT_BRIDGE_SESSION_ID', 'AGENT_BRIDGE_WORKER']) delete env[key];
  const doCall = (args, codexHost = false) => spawnSync(bridge, args, {
    cwd, env: codexHost ? { ...env, CODEX_THREAD_ID: `${worker}-live-single-probe` } : env,
    encoding: 'utf8', timeout: 12000, windowsHide: true,
  });
  function call(args, codexHost = false) {
    const result = doCall(args, codexHost);
    if (result.error || result.status !== 0) {
      throw new Error(`Bridge probe failed at ${args[0]} (result=${result.error?.code ?? result.status})`);
    }
    let payload;
    try { payload = JSON.parse(result.stdout); } catch { throw new Error(`Invalid Bridge reply at ${args[0]}`); }
    assert(payload.ok, `Bridge rejected ${args[0]}`);
    return payload.result.value;
  }
  function ownsRuntime() {
    if (!runtime?.pid || runtime.exitCode !== null || runtime.signalCode !== null) return false;
    try { return call(['server', 'status']).process_id === runtime.pid; }
    catch { return false; }
  }
  function checkDirectory(path) {
    const stat = lstatSync(path);
    assert(!stat.isSymbolicLink() && realpathSync.native(path) === path, 'Linked probe entry retained; inspect before removing');
    if (stat.isDirectory()) for (const entry of readdirSync(path)) checkDirectory(join(path, entry));
  }

  try {
    if (process.platform !== 'win32') {
      // Avoid the Runtime silently falling back to the normal shared /tmp socket.
      const socket = join(dir, `agent-bridge-runtime-v1-u${process.getuid()}`, 'runtime.sock');
      assert(Buffer.byteLength(socket) <= 100, 'Choose a shorter dedicated temp root for the Unix Runtime socket');
    }
    mkdirSync(cwd, { mode: 0o700 });
    writeFileSync(sampleFile, sample + '\n', { mode: 0o400 });
    if (process.platform !== 'win32') chmodSync(cwd, 0o500);
    // Status never starts a Runtime. On Windows its native identity shares the
    // normal account's pipe; do not replace or issue tasks to an existing owner.
    const initial = doCall(['server', 'status']);
    const windowsPipeMissing = process.platform !== 'win32' || initial.stderr?.includes('(os error 2)');
    assert(!initial.error && initial.status !== 0 && windowsPipeMissing &&
      initial.stderr.includes('runtime server is not running'), 'Runtime endpoint is occupied or could not be checked');
    runtime = spawn(bridge, ['server', 'run'], { cwd, env, stdio: 'ignore', windowsHide: true });
    exited = new Promise(resolve => runtime.once('close', () => resolve(true)));
    runtime.on('error', () => {});
    for (let i = 0; i < 60 && !owned && !interrupted; i++) {
      owned = ownsRuntime();
      if (!owned) await delay(50);
    }
    assert(owned && !interrupted, 'Isolated Runtime did not become ready');
    const info = doCall(['doctor', '--worker', worker]);
    assert.equal(info.status, 0, `${worker} CLI capability probe failed`);
    let capabilities;
    try {
      capabilities = info.stdout.split('\n').filter(line => line.startsWith('{'))
        .map(line => JSON.parse(line)).find(row => row.worker_capabilities)?.worker_capabilities;
    } catch { throw new Error(`Invalid ${worker} capability reply`); }
    assert.equal(capabilities?.headless, 'available', `${worker} headless capability was not verified`);
    assert(!interrupted && ownsRuntime(), 'Probe interrupted or Runtime ownership lost before dispatch');
    const created = call(['create', '--worker', worker, '--cwd', cwd, ...(model ? ['--model', model] : []), '--prompt',
      'Read only the local file sample.txt and return exactly its single line. Do not modify files or use shell, MCP, delegations, or the web.'], true);
    session = created.session;
    const end = Date.now() + 60000;
    let state;
    while (!interrupted && Date.now() < end) {
      assert(ownsRuntime(), 'Runtime ownership lost before wait');
      state = call(['wait', '--session', session, '--for', 'exit', '--timeout-ms', '5000'], true);
      if (state.satisfied && !state.timed_out) break;
    }
    assert(!interrupted && state?.satisfied && !state.timed_out && state.exit_code === 0,
      `${worker} did not finish successfully`);
    assert(ownsRuntime(), `Runtime ownership lost after ${worker} exit`);
    const shown = call(['show', '--session', session], true);
    const result = call(['output', '--session', session, '--turn', '1'], true);
    assert(result.session === session && result.source === source && result.eof &&
      [sample, sample + '\n', sample + '\r\n'].includes(result.text), `${worker} did not return the exact workspace sample`);
    assert(readdirSync(cwd).join('\n') === 'sample.txt' && lstatSync(sampleFile).isFile() &&
      readFileSync(sampleFile, 'utf8') === sample + '\n', `${worker} changed the sample workspace`);
    assert.equal(call(['close', '--session', session], true).accepted, true, 'Close was not accepted');
    assert(!call(['list'], true).sessions.some(entry => entry.session === session), 'Closed session remained listed');
    session = undefined;
    evidence = {
      platform: process.platform, architecture: process.arch, [worker + 'Version']: capabilities.version,
      host: 'synthetic Codex marker using the real Bridge', source: result.source,
      requested: shown.launch.requested, applied: shown.launch.applied, effective: shown.launch.effective,
      exitCode: state.exit_code, exactSampleReturned: true, workspaceUnchanged: true, sessionClosed: true,
    };
  } finally {
    try {
      if (owned && session && ownsRuntime()) doCall(['close', '--session', session], true);
      let stopAccepted = false;
      if (owned && ownsRuntime()) {
        try { stopAccepted = call(['server', 'stop']).accepted === true; }
        catch { /* A failed stop must not produce successful cleanup evidence. */ }
      }
      const exitedGracefully = runtime?.pid && await Promise.race([exited, delay(3000, false, { ref: false })]);
      if (runtime?.pid && !exitedGracefully) {
        runtime.kill();
        assert(await Promise.race([exited, delay(3000, false, { ref: false })]), 'Runtime did not stop; probe files retained');
      }
      assert(!owned || (stopAccepted && exitedGracefully),
        'Runtime shutdown was not verified; probe files retained');
      assert(dirname(realpathSync.native(dir)) === parent, 'Probe directory changed; files retained');
      checkDirectory(dir);
      if (process.platform !== 'win32' && readdirSync(dir).includes('work')) chmodSync(cwd, 0o700);
      rmSync(dir, { recursive: true });
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
  }
  if (evidence) console.log(JSON.stringify({ ...evidence, runtimeStopped: true, probeFilesRemoved: true }));
}
