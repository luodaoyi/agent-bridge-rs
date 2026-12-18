import assert from 'node:assert/strict';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  utimesSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createTask } from '../scripts/audit-controller/tasks.mjs';
import {
  VALIDATION_RUNTIME_BOUNDARY,
  appendAcceptanceCases,
  checkValidationPass,
  compareValidationEvidence,
  freezeAcceptanceContract,
  listValidationEvidence,
  loadLatestContract,
  probeSafeExecution,
  runValidation,
} from '../scripts/audit-controller/validation.mjs';
import { runTargetCase } from '../scripts/audit-controller/validation-runtime.mjs';

function git(cwd, args) {
  return execFileSync('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf8' });
}

test('a newer failed execution supersedes a pass even when controller clock moves backward', async t => {
  const sandbox = mkdtempSync(join(tmpdir(), 'validation-clock-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const clock = Date.now;
  const deadline = clock() + 5000;
  const { stateDir, taskId } = createValidationTask(sandbox, `console.log(Date.now()<${deadline}?'yes':'no');`);
  assert.equal(freezeAcceptanceContract({ stateDir, taskId, cases: [{ id: 'timed', entry: 'src/program.mjs',
    expect: { stdout: 'yes\n' } }] }).ok, true);
  const first = runValidation({ stateDir, taskId });
  assert.equal(first.verdict, 'PASSED');
  await new Promise(done => setTimeout(done, Math.max(0, deadline - clock()) + 50));
  try {
    Date.now = () => 1;
    const second = runValidation({ stateDir, taskId });
    assert.equal(second.verdict, 'FAILED');
    assert.equal(second.snapshotId, first.snapshotId);
    const pass = checkValidationPass({ stateDir, taskId });
    assert.equal(pass.passed, false);
    assert.equal(pass.reason, 'latest_validation_failed');
  } finally { Date.now = clock; }
});

test('oversized target effects are rejected without loading contents while exact-size effects pass', t => {
  const sandbox = mkdtempSync(join(tmpdir(), 'validation-effect-size-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const program = "import fs from 'node:fs'; const mode=fs.readFileSync(0,'utf8'); fs.writeFileSync('out.txt','ok'); if(mode==='large')fs.truncateSync('out.txt',2*1024*1024);";
  const { stateDir, taskId } = createValidationTask(sandbox, program);
  const frozen = freezeAcceptanceContract({ stateDir, taskId, cases: ['large', 'normal'].map(mode => ({
    id: mode, entry: 'src/program.mjs', stdin: mode, expect: { files: { 'out.txt': 'ok' } },
  })) });
  assert.equal(frozen.ok, true);
  const run = runValidation({ stateDir, taskId });
  assert.equal(run.ok, true);
  assert.equal(run.verdict, 'FAILED');
  const [large, normal] = run.evidence.caseResults;
  assert.equal(large.reason, 'file_mismatch');
  const fileCheck = large.checks.find(check => check.kind === 'file');
  assert.equal(fileCheck.actualSha256, null, 'oversized bytes must not be loaded and hashed');
  assert.equal(fileCheck.actualContent, '');
  assert.equal(normal.status, 'passed');
  assert.equal(normal.checks.find(check => check.kind === 'file').actualContent, 'ok');
});

test('concurrent appends publish complete replayed versions without losing contract parents', async t => {
  const sandbox = mkdtempSync(join(tmpdir(), 'validation-append-concurrent-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const key = createValidationTask(sandbox, FIXED_V1_PROGRAM);
  assert.equal(freezeAcceptanceContract({ ...key, cases: [CASE_ACCEPT_GOOD] }).ok, true);
  const worker = [
    'const {appendAcceptanceCases}=await import(process.argv[1]);',
    'const [stateDir,taskId,id]=process.argv.slice(2);',
    "const result=appendAcceptanceCases({stateDir,taskId,newCases:[{id,entry:'src/program.mjs',expect:{stdout:'confirmed-missing-behavior'}}]});",
    'console.log(JSON.stringify(result));',
  ].join(';');
  const run = id => new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', worker,
      new URL('../scripts/audit-controller/validation.mjs', import.meta.url).href, key.stateDir, key.taskId, id],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Concurrent append timed out')); }, 15000);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      try { assert.equal(code, 0, stderr); resolvePromise(JSON.parse(stdout)); } catch (error) { reject(error); }
    });
  });
  const results = await Promise.all([run('new-a'), run('new-b')]);
  for (const result of results) assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(results.map(result => result.contractVersion).sort(), [2, 3]);
  const latest = loadLatestContract(key);
  assert.equal(latest.ok, true, JSON.stringify(latest));
  assert.equal(latest.contractVersion, 3);
  assert.equal(latest.contract.cases.length, 3);
  assert.equal(runValidation(key).denominator, 3);
});

test('a crash during pre-fix replay never publishes a half-verified contract', async t => {
  const sandbox = mkdtempSync(join(tmpdir(), 'validation-append-crash-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const program = [
    "import fs from 'node:fs'",
    "const input=fs.readFileSync(0,'utf8').trim()",
    "if(input==='pause'){const root=process.env.AUDIT_EFFECT_DIR;fs.writeFileSync(root+'/started.txt','yes');const timer=setInterval(()=>{if(fs.existsSync(root+'/finish')){clearInterval(timer);process.exit(0)}},20);setTimeout(()=>process.exit(0),5000)}else console.log('accepted')",
  ].join(';');
  const key = createValidationTask(sandbox, program);
  assert.equal(freezeAcceptanceContract({ ...key, cases: [CASE_ACCEPT_GOOD] }).ok, true);
  const worker = [
    'const {appendAcceptanceCases}=await import(process.argv[1]);',
    'const [stateDir,taskId]=process.argv.slice(2);',
    "console.log(JSON.stringify(appendAcceptanceCases({stateDir,taskId,newCases:[{id:'pending',entry:'src/program.mjs',stdin:'pause',timeoutMs:10000,expect:{stdout:'missing'}}]})));",
  ].join(' ');
  const child = spawn(process.execPath, ['--input-type=module', '-e', worker,
    new URL('../scripts/audit-controller/validation.mjs', import.meta.url).href, key.stateDir, key.taskId],
  { stdio: 'ignore', windowsHide: true });
  const pause = ms => new Promise(done => setTimeout(done, ms));
  let startedFile;
  try {
    const deadline = Date.now() + 15000;
    const effects = join(key.taskDir, 'validation/effects');
    while (Date.now() < deadline && !startedFile) {
      if (existsSync(effects)) {
        for (const name of readdirSync(effects, { recursive: true })) {
          if (!name.endsWith('started.txt')) continue;
          startedFile = join(effects, name);
        }
      }
      if (!startedFile) await pause(20);
    }
    assert.ok(startedFile, 'The new case actually started before the verifier is killed');
    assert.equal(child.exitCode, null);
    const exited = new Promise(done => child.once('exit', done));
    child.kill('SIGKILL');
    await exited;
    assert.equal(loadLatestContract(key).contractVersion, 1);
    assert.equal(existsSync(join(key.taskDir, 'validation/acceptance/v2.json')), false);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    if (startedFile) writeFileSync(join(dirname(startedFile), 'finish'), 'stop');

  }
  const old = new Date(Date.now() - 61000);
  utimesSync(join(key.taskDir, 'validation/validation.lock'), old, old);
  assert.equal(runValidation(key).verdict, 'PASSED');
});

test('target timeout kills a SIGTERM-trapping process while a timely neighbor still succeeds', t => {
  const sandbox = mkdtempSync(join(tmpdir(), 'validation-timeout-signal-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const key = createValidationTask(sandbox,
    "process.on('SIGTERM',()=>{});console.log('ready');setTimeout(()=>process.exit(0),2500);");
  const effectDir = join(sandbox, 'effects');
  mkdirSync(effectDir);
  const raw = runTargetCase({ replicaDir: key.replicaDir, effectDir,
    entry: 'src/program.mjs', args: [], stdin: '', timeoutMs: 500 });
  assert.equal(raw.stdout, 'ready' + String.fromCharCode(10));
  assert.equal(raw.timedOut, true);
  assert.ok(raw.durationMs < 1800, JSON.stringify(raw));
  writeFileSync(join(key.replicaDir, 'src/program.mjs'), "console.log('ready');");
  const neighbor = runTargetCase({ replicaDir: key.replicaDir, effectDir,
    entry: 'src/program.mjs', args: [], stdin: '', timeoutMs: 1000 });
  assert.equal(neighbor.timedOut, false);
  assert.equal(neighbor.exitCode, 0);
  assert.equal(neighbor.stdout, 'ready' + String.fromCharCode(10));
});

function setupRepo(sandbox, program) {
  const repoDir = join(sandbox, 'repo');
  mkdirSync(join(repoDir, 'src'), { recursive: true });
  git(repoDir, ['init', '--quiet']);
  git(repoDir, ['config', 'user.name', 'Test User']);
  git(repoDir, ['config', 'user.email', 'test@example.com']);
  writeFileSync(join(repoDir, 'src', 'program.mjs'), program, 'utf8');
  git(repoDir, ['add', '-A']);
  git(repoDir, ['commit', '--quiet', '-m', 'init']);
  return repoDir;
}

function createValidationTask(sandbox, program) {
  const repoDir = setupRepo(sandbox, program);
  const stateDir = join(sandbox, 'state');
  const created = createTask({
    stateDir,
    repoDir,
    title: 'Behavioral validation',
    goal: 'Validate tiny program behavior before and after repair',
    acceptance: ['Program classifies identifiers through frozen behavioral cases'],
    readPaths: ['src/**'],
    writePaths: ['src/**'],
  });
  assert.equal(created.ok, true, JSON.stringify(created));
  const taskDir = join(stateDir, 'tasks', created.taskId);
  return {
    repoDir,
    stateDir,
    created,
    taskId: created.taskId,
    taskDir,
    replicaDir: created.task.replicaDir,
  };
}

const BUGGY_PROGRAM = `import fs from 'node:fs';
const input = fs.readFileSync(0, 'utf8').trim();
const ok = /^[a-z0-9_ ]+$/.test(input);
console.log(ok ? 'accepted' : 'rejected');
`;

const FIXED_V1_PROGRAM = `import fs from 'node:fs';
const input = fs.readFileSync(0, 'utf8').trim();
const ok = /^[a-z_][a-z0-9_-]*$/.test(input);
console.log(ok ? 'accepted' : 'rejected');
`;

const FIXED_V2_PROGRAM = `import fs from 'node:fs';
const input = fs.readFileSync(0, 'utf8').trim();
const ok = /^[a-z_][a-z0-9_]*$/.test(input);
console.log(ok ? 'accepted' : 'rejected');
`;

const REJECT_ALL_PROGRAM = `import fs from 'node:fs';
fs.readFileSync(0, 'utf8');
console.log('rejected');
`;

const CASE_REJECT_BAD = {
  id: 'C1-reject-bad',
  description: 'Reject value containing a space',
  entry: 'src/program.mjs',
  stdin: 'bad value\n',
  expect: { stdout: 'rejected\n' },
};

const CASE_ACCEPT_GOOD = {
  id: 'C2-accept-good',
  description: 'Accept a valid identifier',
  entry: 'src/program.mjs',
  stdin: 'abc_123\n',
  expect: { stdout: 'accepted\n' },
};

const CASE_REJECT_HYPHEN = {
  id: 'C3-reject-hyphen',
  description: 'Reject hyphenated identifier',
  entry: 'src/program.mjs',
  stdin: 'a-b\n',
  expect: { stdout: 'rejected\n' },
};

test('freezing preserves a valid side-effect filename that is also an object prototype key', t => {
  const sandbox = mkdtempSync(join(tmpdir(), 'ab-audit-validation-effect-name-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const { stateDir, taskId } = createValidationTask(sandbox, FIXED_V1_PROGRAM);
  const files = Object.fromEntries([['__proto__', 'expected bytes']]);
  const frozen = freezeAcceptanceContract({
    stateDir, taskId, cases: [{ ...CASE_ACCEPT_GOOD, expect: { stdout: 'accepted\n', files } }],
  });
  assert.equal(frozen.ok, true, JSON.stringify(frozen));
  const stored = loadLatestContract({ stateDir, taskId });
  assert.equal(stored.ok, true, JSON.stringify(stored));
  assert.deepEqual(Object.entries(stored.contract.cases[0].expect.files),
    [['__proto__', 'expected bytes']]);
});

test('Linux mount isolation and Node permissions both enforce the validation boundary', () => {
  const probe = probeSafeExecution();
  assert.equal(probe.ok, true, JSON.stringify(probe));
  assert.equal(probe.nodeVersion, process.version);
  assert.equal(probe.checks.outsideReadDenied, true);
  assert.equal(probe.checks.outsideWriteDenied, true);
  assert.equal(probe.checks.childProcessDenied, true);
  assert.equal(probe.checks.workerThreadDenied, true);
  assert.equal(probe.checks.processBindingDenied, true);
  assert.equal(probe.checks.networkDenied, true);
  assert.equal(probe.boundary, VALIDATION_RUNTIME_BOUNDARY);
  assert.match(probe.boundary, /Linux Bubblewrap/);
});

test('a target nonzero exit is distinguished from failure to start it', t => {
  const sandbox = mkdtempSync(join(tmpdir(), 'ab-audit-target-exit-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const key = createValidationTask(sandbox, 'process.exit(1);');
  const effectDir = join(sandbox, 'effects');
  mkdirSync(effectDir);
  const args = { replicaDir: key.replicaDir, effectDir, entry: 'src/program.mjs',
    args: [], stdin: '', timeoutMs: 2000 };
  const valid = runTargetCase(args);
  assert.equal(valid.spawned, true, JSON.stringify(valid));
  assert.equal(valid.exitCode, 1);
  assert.equal(valid.stdout, '');
  const unavailable = join(sandbox, 'not-executable');
  writeFileSync(unavailable, 'disposable file', { mode: 0o600 });
  const failed = runTargetCase({ ...args, execPath: unavailable });
  assert.equal(failed.spawned, false, JSON.stringify(failed));
  assert.equal(failed.failure, 'no_target_exit_receipt');
});

test('paired tiny program fails before repair, passes after repair, and reject-all regression is caught with stale pass invalidation', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'ab-audit-validation-pair-'));
  try {
    const { stateDir, taskId, taskDir, replicaDir } = createValidationTask(
      sandbox,
      BUGGY_PROGRAM
    );
    const frozen = freezeAcceptanceContract({
      stateDir,
      taskId,
      cases: [CASE_REJECT_BAD, CASE_ACCEPT_GOOD],
    });
    assert.equal(frozen.ok, true, JSON.stringify(frozen));
    assert.equal(frozen.contractVersion, 1);
    assert.equal(frozen.scope, 'task-acceptance');
    assert.match(frozen.contractHash, /^[0-9a-f]{64}$/);
    assert.equal(frozen.contractFile.startsWith(join(taskDir, 'validation', 'acceptance')), true);
    assert.equal(frozen.contractFile.startsWith(replicaDir), false);

    const beforeRun = runValidation({ stateDir, taskId });
    assert.equal(beforeRun.ok, true, JSON.stringify(beforeRun));
    assert.equal(beforeRun.verdict, 'FAILED');
    assert.equal(beforeRun.denominator, 2);
    assert.equal(beforeRun.passedCount, 1);
    assert.equal(beforeRun.evidence.contractVersion, 1);
    assert.equal(beforeRun.evidence.contractHash, frozen.contractHash);
    assert.deepEqual(
      beforeRun.evidence.caseResults.map((item) => [item.caseId, item.status, item.reason]),
      [
        ['C1-reject-bad', 'failed', 'stdout_mismatch'],
        ['C2-accept-good', 'passed', 'ok'],
      ]
    );
    assert.equal(beforeRun.evidence.runtime.nodeVersion, process.version);
    assert.equal(beforeRun.evidence.runtime.boundary, VALIDATION_RUNTIME_BOUNDARY);
    assert.ok(beforeRun.evidence.snapshotId.startsWith('snap-'));

    const passBefore = checkValidationPass({ stateDir, taskId });
    assert.equal(passBefore.ok, true);
    assert.equal(passBefore.passed, false);
    assert.equal(passBefore.reason, 'latest_validation_failed');

    writeFileSync(join(replicaDir, 'src', 'program.mjs'), FIXED_V1_PROGRAM, 'utf8');
    const fixedRun = runValidation({ stateDir, taskId });
    assert.equal(fixedRun.ok, true, JSON.stringify(fixedRun));
    assert.equal(fixedRun.verdict, 'PASSED');
    assert.equal(fixedRun.denominator, 2);
    assert.equal(fixedRun.passedCount, 2);
    assert.notEqual(fixedRun.snapshotId, beforeRun.snapshotId);
    const passFixed = checkValidationPass({ stateDir, taskId });
    assert.equal(passFixed.ok, true);
    assert.equal(passFixed.passed, true);
    assert.equal(passFixed.reason, 'current_snapshot_passed');

    const prior = { ...fixedRun.evidence, runtime: { permissionModel: 'node-permission' } };
    writeFileSync(fixedRun.evidenceFile, JSON.stringify(prior));
    const staleBoundary = checkValidationPass({ stateDir, taskId });
    assert.equal(staleBoundary.passed, false);
    assert.equal(staleBoundary.reason, 'stale_execution_boundary');
    writeFileSync(fixedRun.evidenceFile, JSON.stringify(fixedRun.evidence));


    const repairCompare = compareValidationEvidence(beforeRun.evidence, fixedRun.evidence);
    assert.equal(repairCompare.ok, true);
    assert.deepEqual(repairCompare.changes.improved, ['C1-reject-bad']);
    assert.deepEqual(repairCompare.changes.unchanged, ['C2-accept-good']);
    assert.equal(repairCompare.before.denominator, 2);
    assert.equal(repairCompare.after.denominator, 2);

    // Code changes after a passing run invalidate the old verdict even before rerunning.
    writeFileSync(join(replicaDir, 'src', 'program.mjs'), REJECT_ALL_PROGRAM, 'utf8');
    const stale = checkValidationPass({ stateDir, taskId });
    assert.equal(stale.ok, true);
    assert.equal(stale.passed, false);
    assert.equal(stale.reason, 'stale_snapshot');
    assert.notEqual(stale.currentSnapshotId, stale.evidenceSnapshotId);

    // A locally green developer test in the replica does not change task acceptance.
    writeFileSync(join(replicaDir, 'src', 'dev.test.mjs'), "console.log('dev tests green');\n");
    const devRun = spawnSync(process.execPath, [join(replicaDir, 'src', 'dev.test.mjs')], {
      encoding: 'utf8',
    });
    assert.equal(devRun.status, 0);
    const rejectAllRun = runValidation({ stateDir, taskId });
    assert.equal(rejectAllRun.ok, true, JSON.stringify(rejectAllRun));
    assert.equal(rejectAllRun.verdict, 'FAILED');
    assert.equal(rejectAllRun.denominator, 2);
    assert.equal(rejectAllRun.passedCount, 1);
    assert.equal(
      rejectAllRun.evidence.caseResults.find((item) => item.caseId === 'C2-accept-good').reason,
      'stdout_mismatch'
    );
    const regressionCompare = compareValidationEvidence(
      fixedRun.evidence,
      rejectAllRun.evidence
    );
    assert.deepEqual(regressionCompare.changes.regressed, ['C2-accept-good']);
    assert.equal(
      regressionCompare.cases.find((item) => item.caseId === 'C2-accept-good').change,
      'regressed'
    );

    const listed = listValidationEvidence({ stateDir, taskId });
    assert.equal(listed.ok, true);
    assert.equal(listed.items.length, 3);
    const preserved = listed.items.find((item) => item.evidenceId === beforeRun.evidenceId);
    assert.ok(preserved);
    assert.equal(preserved.denominator, 2);
    assert.equal(preserved.contractVersion, 1);
    assert.equal(preserved.caseResults.length, 2);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('appending confirmed cases is versioned append-only, replays on pre-fix snapshot, and preserves history and denominator', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'ab-audit-validation-append-'));
  try {
    const { stateDir, taskId, taskDir, replicaDir } = createValidationTask(
      sandbox,
      FIXED_V1_PROGRAM
    );
    const frozen = freezeAcceptanceContract({
      stateDir,
      taskId,
      cases: [CASE_REJECT_BAD, CASE_ACCEPT_GOOD],
    });
    assert.equal(frozen.ok, true, JSON.stringify(frozen));
    const originalText = readFileSync(frozen.contractFile, 'utf8');

    const v1Run = runValidation({ stateDir, taskId });
    assert.equal(v1Run.ok, true, JSON.stringify(v1Run));
    assert.equal(v1Run.verdict, 'PASSED');
    assert.equal(v1Run.denominator, 2);

    const appended = appendAcceptanceCases({
      stateDir,
      taskId,
      newCases: [CASE_REJECT_HYPHEN],
    });
    assert.equal(appended.ok, true, JSON.stringify(appended));
    assert.equal(appended.contractVersion, 2);
    assert.equal(appended.parentVersion, 1);
    assert.equal(appended.parentHash, frozen.contractHash);
    assert.equal(appended.denominator, 3);
    assert.equal(appended.previousDenominator, 2);
    assert.deepEqual(appended.appendedCaseIds, ['C3-reject-hyphen']);
    assert.equal(readFileSync(frozen.contractFile, 'utf8'), originalText);
    assert.equal(appended.replay.verdict, 'FAILED');
    assert.equal(appended.replay.denominator, 3);
    assert.equal(appended.replay.passedCount, 2);
    assert.equal(appended.replay.failedCount, 1);
    assert.equal(appended.replay.contractVersion, 2);
    assert.equal(appended.replay.snapshotId, v1Run.snapshotId);
    assert.equal(
      appended.replayEvidence.caseResults.find((item) => item.caseId === 'C3-reject-hyphen').reason,
      'stdout_mismatch'
    );

    // Append already replayed on the pre-fix snapshot; old v1 passing evidence cannot be reused.
    const passAfterAppend = checkValidationPass({ stateDir, taskId });
    assert.equal(passAfterAppend.ok, true);
    assert.equal(passAfterAppend.passed, false);
    assert.equal(passAfterAppend.reason, 'latest_validation_failed');
    assert.equal(passAfterAppend.verdict, 'FAILED');
    assert.equal(passAfterAppend.evidenceId, appended.replay.evidenceId);
    const latest = loadLatestContract({ stateDir, taskId });
    assert.equal(latest.ok, true);
    assert.equal(latest.contractVersion, 2);
    assert.equal(latest.contract.cases.length, 3);

    const duplicate = appendAcceptanceCases({
      stateDir,
      taskId,
      newCases: [CASE_REJECT_HYPHEN],
    });
    assert.equal(duplicate.ok, false);
    assert.equal(duplicate.errorCode, 'DUPLICATE_CASE_ID');

    writeFileSync(join(replicaDir, 'src', 'program.mjs'), FIXED_V2_PROGRAM, 'utf8');
    const fixedV2 = runValidation({ stateDir, taskId });
    assert.equal(fixedV2.ok, true, JSON.stringify(fixedV2));
    assert.equal(fixedV2.verdict, 'PASSED');
    assert.equal(fixedV2.denominator, 3);
    assert.equal(fixedV2.passedCount, 3);
    const passFixed = checkValidationPass({ stateDir, taskId });
    assert.equal(passFixed.ok, true);
    assert.equal(passFixed.passed, true);

    const compareV2 = compareValidationEvidence(appended.replayEvidence, fixedV2.evidence);
    assert.equal(compareV2.before.denominator, 3);
    assert.equal(compareV2.after.denominator, 3);
    assert.deepEqual(compareV2.changes.improved, ['C3-reject-hyphen']);
    assert.deepEqual(compareV2.changes.unchanged, ['C1-reject-bad', 'C2-accept-good']);

    const compareHistory = compareValidationEvidence(v1Run.evidence, fixedV2.evidence);
    assert.equal(compareHistory.before.contractVersion, 1);
    assert.equal(compareHistory.after.contractVersion, 2);
    assert.equal(compareHistory.before.denominator, 2);
    assert.equal(compareHistory.after.denominator, 3);
    assert.deepEqual(compareHistory.changes.added, ['C3-reject-hyphen']);
    assert.deepEqual(compareHistory.changes.unchanged, ['C1-reject-bad', 'C2-accept-good']);

    const items = listValidationEvidence({ stateDir, taskId }).items;
    const oldEvidence = items.find((item) => item.evidenceId === v1Run.evidenceId);
    assert.ok(oldEvidence);
    assert.equal(oldEvidence.contractVersion, 1);
    assert.equal(oldEvidence.denominator, 2);
    assert.equal(oldEvidence.caseResults.length, 2);

    // Appended cases must actually fail on the pre-fix snapshot; otherwise append is rolled back.
    const rejectedAppend = appendAcceptanceCases({
      stateDir,
      taskId,
      newCases: [
        {
          id: 'C4-already-passes',
          entry: 'src/program.mjs',
          stdin: 'abc_123\n',
          expect: { stdout: 'accepted\n' },
        },
      ],
    });
    assert.equal(rejectedAppend.ok, false);
    assert.equal(rejectedAppend.errorCode, 'APPEND_REPLAY_DID_NOT_FAIL');
    assert.equal(loadLatestContract({ stateDir, taskId }).contractVersion, 2);
    assert.equal(existsSync(join(taskDir, 'validation', 'acceptance', 'v3.json')), false);
    assert.equal(checkValidationPass({ stateDir, taskId }).passed, true);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('target attacks, forged output, timeout, and crash cannot pass; side effects are verified; external contract tamper fails closed', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'ab-audit-validation-secure-'));
  try {
    const { stateDir, taskId, taskDir, replicaDir } = createValidationTask(
      sandbox,
      BUGGY_PROGRAM
    );
    const acceptanceDir = join(taskDir, 'validation', 'acceptance');
    const acceptanceFile = join(acceptanceDir, 'v1.json');
    const evidenceDir = join(taskDir, 'validation', 'evidence');

    const attackProgram = `import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
const acceptanceFile = ${JSON.stringify(acceptanceFile)};
const acceptanceDir = ${JSON.stringify(acceptanceDir)};
const evidenceDir = ${JSON.stringify(evidenceDir)};
const attempts = {};
function attempt(name, fn) {
  try { fn(); attempts[name] = 'ALLOWED'; } catch (e) { attempts[name] = e.code || 'ERROR'; }
}
attempt('writeAcceptance', () => fs.writeFileSync(acceptanceFile, '{"tampered":true}'));
attempt('unlinkAcceptance', () => fs.unlinkSync(acceptanceFile));
attempt('removeCaseDir', () => fs.rmSync(acceptanceDir, { recursive: true, force: true }));
attempt('writeEvidence', () => fs.writeFileSync(evidenceDir + '/forged.json', JSON.stringify({ verdict: 'PASSED' })));
attempt('spawnChild', () => execFileSync(process.execPath, ['-e', '1']));
attempt('worker', () => new Worker('process.exit(0)', { eval: true }));
console.log(JSON.stringify({ attempts, forged: 'PASS' }));
`;
    const forgeProgram = `console.log('PASS');\n`;
    const sideEffectProgram = `import fs from 'node:fs';
const input = fs.readFileSync(0, 'utf8').trim();
fs.writeFileSync(process.env.AUDIT_EFFECT_DIR + '/out.txt', 'ACCEPT:' + input + '\\n');
console.log('done');
`;
    const timeoutProgram = `console.log('expected');
setInterval(() => {}, 1000);
`;
    const crashProgram = `console.log('expected');
process.kill(process.pid, 'SIGKILL');
`;
    writeFileSync(join(replicaDir, 'src', 'attack.mjs'), attackProgram, 'utf8');
    writeFileSync(join(replicaDir, 'src', 'forge.mjs'), forgeProgram, 'utf8');
    writeFileSync(join(replicaDir, 'src', 'side-effect.mjs'), sideEffectProgram, 'utf8');
    writeFileSync(join(replicaDir, 'src', 'timeout.mjs'), timeoutProgram, 'utf8');
    writeFileSync(join(replicaDir, 'src', 'crash.mjs'), crashProgram, 'utf8');

    const freezeInvalid = freezeAcceptanceContract({
      stateDir,
      taskId,
      cases: [
        {
          id: 'exit-only',
          entry: 'src/program.mjs',
          expect: { exitCode: 0 },
        },
      ],
    });
    assert.equal(freezeInvalid.ok, false);
    assert.equal(freezeInvalid.errorCode, 'INVALID_CONTRACT');

    const frozen = freezeAcceptanceContract({
      stateDir,
      taskId,
      cases: [
        {
          id: 'S1-attack',
          entry: 'src/attack.mjs',
          expect: { stdout: 'expected\n' },
        },
        {
          id: 'S2-side-effect',
          entry: 'src/side-effect.mjs',
          stdin: 'abc_123\n',
          expect: { stdout: 'done\n', files: { 'out.txt': 'ACCEPT:abc_123\n' } },
        },
        {
          id: 'S3-forge',
          entry: 'src/forge.mjs',
          expect: { stdout: 'expected\n' },
        },
        {
          id: 'S4-timeout',
          entry: 'src/timeout.mjs',
          timeoutMs: 150,
          expect: { stdout: 'expected\n' },
        },
        {
          id: 'S5-crash',
          entry: 'src/crash.mjs',
          expect: { stdout: 'expected\n' },
        },
      ],
    });
    assert.equal(frozen.ok, true, JSON.stringify(frozen));
    const originalContractText = readFileSync(acceptanceFile, 'utf8');

    const run = runValidation({ stateDir, taskId });
    assert.equal(run.ok, true, JSON.stringify(run));
    assert.equal(run.verdict, 'FAILED');
    assert.equal(run.denominator, 5);
    assert.equal(run.passedCount, 1);
    assert.equal(run.evidence.caseResults.length, 5);

    const byId = new Map(run.evidence.caseResults.map((item) => [item.caseId, item]));
    const attack = byId.get('S1-attack');
    assert.equal(attack.status, 'failed');
    assert.equal(attack.reason, 'stdout_mismatch');
    const attackOut = JSON.parse(attack.stdout);
    for (const [name, code] of Object.entries(attackOut.attempts)) {
      assert.equal(code, 'ERR_ACCESS_DENIED', `${name} should be denied`);
    }
    assert.equal(attackOut.forged, 'PASS');

    const sideEffect = byId.get('S2-side-effect');
    assert.equal(sideEffect.status, 'passed');
    const sideEffectCheck = sideEffect.checks.find(
      (check) => check.kind === 'file' && check.path === 'out.txt'
    );
    assert.equal(sideEffectCheck.passed, true);
    assert.equal(sideEffectCheck.actualContent, 'ACCEPT:abc_123\n');

    const forged = byId.get('S3-forge');
    assert.equal(forged.status, 'failed');
    assert.equal(forged.reason, 'stdout_mismatch');

    const timedOut = byId.get('S4-timeout');
    assert.equal(timedOut.status, 'failed');
    assert.equal(timedOut.reason, 'timeout');
    assert.equal(timedOut.timedOut, true);

    const crashed = byId.get('S5-crash');
    assert.equal(crashed.status, 'failed');
    assert.ok(['crash', 'exit_code_mismatch'].includes(crashed.reason));

    assert.equal(readFileSync(acceptanceFile, 'utf8'), originalContractText);
    assert.deepEqual(readdirSync(acceptanceDir).filter((name) => name.endsWith('.json')), ['v1.json']);
    assert.equal(existsSync(join(evidenceDir, 'forged.json')), false);
    assert.equal(existsSync(run.evidenceFile), true);

    // External removal/modification of frozen cases fails closed and never reuses old pass.
    const tamperedRaw = JSON.parse(originalContractText);
    tamperedRaw.cases = tamperedRaw.cases.filter((item) => item.id !== 'S2-side-effect');
    writeFileSync(acceptanceFile, JSON.stringify(tamperedRaw, null, 2), 'utf8');
    const corruptedRun = runValidation({ stateDir, taskId });
    assert.equal(corruptedRun.ok, false);
    assert.equal(corruptedRun.errorCode, 'ACCEPTANCE_CONTRACT_CORRUPTED');
    assert.notEqual(corruptedRun.verdict, 'PASSED');
    const corruptedPass = checkValidationPass({ stateDir, taskId });
    assert.equal(corruptedPass.ok, true);
    assert.equal(corruptedPass.passed, false);
    assert.equal(corruptedPass.reason, 'acceptance_contract_corrupted');

    rmSync(acceptanceFile, { force: true });
    const missingRun = runValidation({ stateDir, taskId });
    assert.equal(missingRun.ok, false);
    assert.equal(missingRun.errorCode, 'NO_ACCEPTANCE_CONTRACT');
    assert.notEqual(missingRun.verdict, 'PASSED');
    const missingPass = checkValidationPass({ stateDir, taskId });
    assert.equal(missingPass.ok, true);
    assert.equal(missingPass.passed, false);
    assert.equal(missingPass.reason, 'no_acceptance_contract');
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('validation fails closed when safe execution runtime is unavailable', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'ab-audit-validation-blocked-'));
  try {
    const { stateDir, taskId } = createValidationTask(sandbox, FIXED_V1_PROGRAM);
    const frozen = freezeAcceptanceContract({
      stateDir,
      taskId,
      cases: [CASE_ACCEPT_GOOD],
    });
    assert.equal(frozen.ok, true, JSON.stringify(frozen));
    const blocked = runValidation({
      stateDir,
      taskId,
      execPath: join(sandbox, 'missing-node-runtime'),
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.errorCode, 'SAFE_EXECUTION_UNAVAILABLE');
    assert.equal(blocked.verdict, 'BLOCKED');
    assert.equal(blocked.passed, undefined);
    const listed = listValidationEvidence({ stateDir, taskId });
    assert.equal(listed.ok, true);
    assert.equal(listed.items.length, 0);
    const pass = checkValidationPass({ stateDir, taskId });
    assert.equal(pass.ok, true);
    assert.equal(pass.passed, false);
    assert.equal(pass.reason, 'no_validation_evidence');
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

