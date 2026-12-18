import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { exportDeliverableDiff, sha256Buffer } from './git-baseline.mjs';
import { acquireLock, ensureDir, readJsonStrict, writeJsonAtomic } from './store.mjs';
import { resolveDefaultStateDir } from './tasks.mjs';
import {
  failure,
  loadContractsInternal,
  loadTaskContext,
  resolveNow,
  resolvePaths,
  verifyIsolation,
  writeAppendedAcceptanceContract,
} from './validation-contracts.mjs';
import {
  clipText,
  probeSafeExecution,
  runTargetCase,
  safeReadEffectFile,
  VALIDATION_RUNTIME_BOUNDARY,
} from './validation-runtime.mjs';

const MAX_CLIP = 4096;

function computeSnapshotId({ task, paths }) {
  const tempIndexPath = join(
    paths.validationDir,
    `tmp-index-${process.pid}-${randomBytes(4).toString('hex')}`
  );
  try {
    const diff = exportDeliverableDiff({
      sourceRoot: task.repo.canonicalRoot,
      replicaDir: task.replicaDir,
      baseline: task.baseline,
      scope: task.scope,
      tempIndexPath,
    });
    return { ok: true, snapshotId: diff.currentSnapshotId };
  } catch (error) {
    return { ok: false, reason: error.message };
  }
}

function failedCaseResult(caseDef, reason, detail = null, durationMs = 0) {
  return {
    caseId: caseDef.id,
    status: 'failed',
    reason,
    exitCode: null,
    signal: null,
    timedOut: false,
    durationMs,
    stdout: '',
    stderr: '',
    checks: [],
    detail,
  };
}

function evaluateCaseResult(caseDef, raw, effectDir) {
  if (!raw.spawned) {
    return failedCaseResult(caseDef, raw.failure || 'entry_failure', raw.detail || null, raw.durationMs || 0);
  }
  const checks = [];
  let reason = 'ok';
  const markFailure = (code) => {
    if (reason === 'ok') reason = code;
  };
  if (raw.timedOut) markFailure('timeout');
  if (raw.errorCode) markFailure(raw.errorCode === 'ENOBUFS' ? 'output_limit' : 'spawn_error');
  if (raw.signal || raw.exitCode === null) markFailure('crash');
  const exitMatches = raw.exitCode === caseDef.expect.exitCode;
  checks.push({
    kind: 'exit_code',
    passed: exitMatches,
    expected: caseDef.expect.exitCode,
    actual: raw.exitCode,
  });
  if (!exitMatches) markFailure('exit_code_mismatch');

  const expected = caseDef.expect;
  if (Object.prototype.hasOwnProperty.call(expected, 'stdout')) {
    const matches = raw.stdout === expected.stdout;
    const expClip = clipText(expected.stdout, MAX_CLIP);
    const actClip = clipText(raw.stdout, MAX_CLIP);
    checks.push({
      kind: 'stdout',
      passed: matches,
      expected: expClip.text,
      expectedTruncated: expClip.truncated,
      actual: actClip.text,
      actualTruncated: actClip.truncated,
    });
    if (!matches) markFailure('stdout_mismatch');
  }

  if (expected.files) {
    for (const [relPath, content] of Object.entries(expected.files)) {
      const expectedBuf = Buffer.from(content, 'utf8');
      let readResult;
      try {
        readResult = safeReadEffectFile(effectDir, relPath);
      } catch {
        readResult = { exists: false, regular: false, buffer: null };
      }
      const actualSha = readResult.buffer ? sha256Buffer(readResult.buffer) : null;
      const actualText = readResult.buffer ? readResult.buffer.toString('utf8') : '';
      const contentMatches = Boolean(
        readResult.exists &&
          readResult.regular &&
          readResult.buffer &&
          Buffer.compare(readResult.buffer, expectedBuf) === 0
      );
      const clipped = clipText(actualText, MAX_CLIP);
      checks.push({
        kind: 'file',
        path: relPath,
        passed: contentMatches,
        expectedSha256: sha256Buffer(expectedBuf),
        actualSha256: actualSha,
        exists: readResult.exists,
        regular: readResult.regular,
        actualContent: clipped.text,
        actualTruncated: clipped.truncated,
      });
      if (!readResult.exists) markFailure('file_missing');
      else if (!readResult.regular) markFailure('file_not_regular');
      else if (!contentMatches) markFailure('file_mismatch');
    }
  }

  return {
    caseId: caseDef.id,
    status: reason === 'ok' ? 'passed' : 'failed',
    reason,
    exitCode: raw.exitCode,
    signal: raw.signal,
    timedOut: raw.timedOut,
    durationMs: raw.durationMs,
    stdout: clipText(raw.stdout, MAX_CLIP).text,
    stderr: clipText(raw.stderr, MAX_CLIP).text,
    checks,
  };
}

function rollbackAppend({ stateDir, taskId, written, replay }) {
  rmSync(written.contractFile, { force: true });
  if (replay && replay.evidenceFile) {
    rmSync(replay.evidenceFile, { force: true });
    const paths = resolvePaths({ stateDir, taskId });
    if (paths.ok && replay.evidenceId) {
      rmSync(join(paths.effectsDir, replay.evidenceId), { recursive: true, force: true });
    }
  }
}

export function appendAcceptanceCases({
  stateDir = resolveDefaultStateDir(),
  taskId,
  newCases,
  now = new Date(),
  execPath = process.execPath,
} = {}) {
  const written = writeAppendedAcceptanceContract({ stateDir, taskId, newCases, now });
  if (!written.ok) return written;
  let replay;
  try {
    replay = runValidation({ stateDir, taskId, now, execPath });
  } catch (error) {
    rollbackAppend({ stateDir, taskId, written, replay: null });
    return failure('APPEND_REPLAY_FAILED', error.message);
  }
  if (!replay.ok) {
    rollbackAppend({ stateDir, taskId, written, replay });
    return failure(replay.errorCode || 'APPEND_REPLAY_BLOCKED', replay.message || 'Replay blocked', {
      replay,
    });
  }
  const replayById = new Map(replay.evidence.caseResults.map((item) => [item.caseId, item]));
  const allNewFailed = written.appendedCaseIds.every((id) => replayById.get(id)?.status === 'failed');
  if (!allNewFailed) {
    rollbackAppend({ stateDir, taskId, written, replay });
    return failure(
      'APPEND_REPLAY_DID_NOT_FAIL',
      'Appended confirmed-defect cases must fail on the pre-fix snapshot; contract rolled back',
      { replay }
    );
  }
  return {
    ...written,
    replay: {
      evidenceId: replay.evidenceId,
      verdict: replay.verdict,
      snapshotId: replay.snapshotId,
      evidenceFile: replay.evidenceFile,
      denominator: replay.denominator,
      passedCount: replay.passedCount,
      failedCount: replay.failedCount,
      contractVersion: replay.contractVersion,
      contractHash: replay.contractHash,
    },
    replayEvidence: replay.evidence,
  };
}

export function runValidation({
  stateDir = resolveDefaultStateDir(),
  taskId,
  execPath = process.execPath,
  now = new Date(),
} = {}) {
  try {
    const ctx = loadTaskContext({ stateDir, taskId });
    if (!ctx.ok) return ctx;
    const iso = verifyIsolation(ctx.paths, ctx.task);
    if (!iso.ok) return iso;
    const release = acquireLock(ctx.paths.lockFile);
    try {
      const loaded = loadContractsInternal(ctx.paths);
      if (!loaded.ok) {
        return failure(
          loaded.reason === 'missing' ? 'NO_ACCEPTANCE_CONTRACT' : 'ACCEPTANCE_CONTRACT_CORRUPTED',
          loaded.detail || 'No frozen acceptance contract found',
          { verdict: 'BLOCKED' }
        );
      }
      const contract = loaded.contract;
      const probe = probeSafeExecution({ execPath });
      if (!probe.ok) {
        return failure('SAFE_EXECUTION_UNAVAILABLE', probe.reason, {
          verdict: 'BLOCKED',
          detail: probe.detail || null,
          checks: probe.checks || null,
          nodeVersion: process.version,
        });
      }
      const beforeSnapshot = computeSnapshotId({ task: ctx.task, paths: ctx.paths });
      if (!beforeSnapshot.ok) {
        return failure('SNAPSHOT_UNAVAILABLE', beforeSnapshot.reason, { verdict: 'BLOCKED' });
      }
      const startedAt = resolveNow(now).toISOString();
      const evidenceId = `val-${String(Date.now()).padStart(13, '0')}-${randomBytes(4).toString('hex')}`;
      ensureDir(ctx.paths.effectsDir);
      ensureDir(ctx.paths.evidenceDir);
      const caseResults = [];
      for (let i = 0; i < contract.cases.length; i += 1) {
        const caseDef = contract.cases[i];
        const effectDir = join(ctx.paths.effectsDir, evidenceId, `case-${i + 1}`);
        ensureDir(effectDir);
        try {
          const raw = runTargetCase({
            entry: caseDef.entry,
            args: caseDef.args,
            stdin: caseDef.stdin,
            timeoutMs: caseDef.timeoutMs,
            replicaDir: ctx.task.replicaDir,
            effectDir,
            execPath,
          });
          caseResults.push(evaluateCaseResult(caseDef, raw, effectDir));
        } catch (error) {
          caseResults.push(failedCaseResult(caseDef, 'verifier_error', error.message));
        }
      }
      const afterContract = loadContractsInternal(ctx.paths);
      if (
        !afterContract.ok ||
        afterContract.version !== loaded.version ||
        afterContract.contract.contractHash !== contract.contractHash
      ) {
        return failure(
          'ACCEPTANCE_TAMPERED',
          'Acceptance contract changed while validation was running',
          { verdict: 'FAILED' }
        );
      }
      const afterSnapshot = computeSnapshotId({ task: ctx.task, paths: ctx.paths });
      if (!afterSnapshot.ok) {
        return failure('SNAPSHOT_UNAVAILABLE', afterSnapshot.reason, { verdict: 'FAILED' });
      }
      if (afterSnapshot.snapshotId !== beforeSnapshot.snapshotId) {
        return failure('SNAPSHOT_CHANGED_DURING_RUN', 'Replica snapshot changed during validation', {
          verdict: 'FAILED',
          beforeSnapshotId: beforeSnapshot.snapshotId,
          afterSnapshotId: afterSnapshot.snapshotId,
        });
      }
      const denominator = contract.cases.length;
      const passedCount = caseResults.filter((item) => item.status === 'passed').length;
      const failedCount = denominator - passedCount;
      const verdict =
        caseResults.length === denominator && passedCount === denominator ? 'PASSED' : 'FAILED';
      const completedAt = resolveNow(now).toISOString();
      const evidence = {
        schemaVersion: 1,
        evidenceId,
        kind: 'task-acceptance',
        taskId: ctx.paths.taskId,
        contractVersion: loaded.version,
        contractHash: contract.contractHash,
        snapshotId: beforeSnapshot.snapshotId,
        baselineSnapshotId: ctx.task.baseline.baselineSnapshotId,
        denominator,
        passedCount,
        failedCount,
        verdict,
        startedAt,
        completedAt,
        runtime: {
          nodeVersion: process.version,
          permissionModel: 'node-permission',
          safeExecutionProbe: probe,
          boundary: VALIDATION_RUNTIME_BOUNDARY,
        },
        caseResults,
      };
      const evidenceFile = join(ctx.paths.evidenceDir, `${evidenceId}.json`);
      writeJsonAtomic(evidenceFile, evidence);
      return {
        ok: true,
        evidenceId,
        verdict,
        passed: verdict === 'PASSED',
        denominator,
        passedCount,
        failedCount,
        contractVersion: loaded.version,
        contractHash: contract.contractHash,
        snapshotId: beforeSnapshot.snapshotId,
        evidenceFile,
        evidence,
      };
    } finally {
      release();
    }
  } catch (error) {
    return failure('VALIDATION_ERROR', error.message);
  }
}

export function listValidationEvidence({
  stateDir = resolveDefaultStateDir(),
  taskId,
} = {}) {
  try {
    const ctx = loadTaskContext({ stateDir, taskId });
    if (!ctx.ok) return ctx;
    if (!existsSync(ctx.paths.evidenceDir)) {
      return { ok: true, taskId: ctx.paths.taskId, items: [] };
    }
    const names = readdirSync(ctx.paths.evidenceDir)
      .filter((name) => name.endsWith('.json'))
      .sort();
    const items = [];
    for (const name of names) {
      const readRes = readJsonStrict(join(ctx.paths.evidenceDir, name));
      if (!readRes.ok) {
        items.push({ file: name, corrupted: true, reason: readRes.reason });
        continue;
      }
      const evidence = readRes.data;
      const schemaOk =
        evidence &&
        typeof evidence === 'object' &&
        evidence.evidenceId === name.slice(0, -5) &&
        evidence.taskId === ctx.paths.taskId &&
        typeof evidence.verdict === 'string' &&
        Number.isInteger(evidence.denominator) &&
        Array.isArray(evidence.caseResults);
      if (!schemaOk) {
        items.push({ file: name, corrupted: true, reason: 'invalid_evidence_schema' });
        continue;
      }
      items.push({ ...evidence, file: name });
    }
    return { ok: true, taskId: ctx.paths.taskId, items };
  } catch (error) {
    return failure('VALIDATION_ERROR', error.message);
  }
}

export function checkValidationPass({
  stateDir = resolveDefaultStateDir(),
  taskId,
} = {}) {
  try {
    const ctx = loadTaskContext({ stateDir, taskId });
    if (!ctx.ok) return ctx;
    const iso = verifyIsolation(ctx.paths, ctx.task);
    if (!iso.ok) return iso;
    const release = acquireLock(ctx.paths.lockFile);
    try {
      const loaded = loadContractsInternal(ctx.paths);
      if (!loaded.ok) {
        return {
          ok: true,
          passed: false,
          reason:
            loaded.reason === 'missing' ? 'no_acceptance_contract' : 'acceptance_contract_corrupted',
          detail: loaded.detail || null,
        };
      }
      const listed = listValidationEvidence({ stateDir, taskId });
      if (!listed.ok) return listed;
      const latest = listed.items[listed.items.length - 1];
      if (!latest) return { ok: true, passed: false, reason: 'no_validation_evidence' };
      if (latest.corrupted) {
        return { ok: true, passed: false, reason: 'evidence_corrupted', evidenceFile: latest.file };
      }
      if (latest.verdict !== 'PASSED') {
        return {
          ok: true,
          passed: false,
          reason: 'latest_validation_failed',
          verdict: latest.verdict,
          evidenceId: latest.evidenceId || null,
        };
      }
      if (
        latest.contractVersion !== loaded.version ||
        latest.contractHash !== loaded.contract.contractHash
      ) {
        return {
          ok: true,
          passed: false,
          reason: 'stale_contract',
          evidenceContractVersion: latest.contractVersion,
          currentContractVersion: loaded.version,
          evidenceId: latest.evidenceId || null,
        };
      }
      const expectedIds = loaded.contract.cases.map((item) => item.id);
      const resultIds = latest.caseResults.map((item) => item.caseId);
      const expectedSet = new Set(expectedIds);
      const resultSet = new Set(resultIds);
      const complete =
        latest.denominator === expectedIds.length &&
        latest.caseResults.length === expectedIds.length &&
        latest.passedCount === expectedIds.length &&
        expectedSet.size === resultSet.size &&
        [...expectedSet].every((id) => resultSet.has(id)) &&
        [...resultSet].every((id) => expectedSet.has(id)) &&
        latest.caseResults.every((item) => item.status === 'passed');
      if (!complete) {
        return {
          ok: true,
          passed: false,
          reason: 'evidence_incomplete',
          evidenceId: latest.evidenceId || null,
        };
      }
      const snapshot = computeSnapshotId({ task: ctx.task, paths: ctx.paths });
      if (!snapshot.ok) {
        return failure('SNAPSHOT_UNAVAILABLE', snapshot.reason, {
          passed: false,
          reason: 'snapshot_unavailable',
        });
      }
      if (snapshot.snapshotId !== latest.snapshotId) {
        return {
          ok: true,
          passed: false,
          reason: 'stale_snapshot',
          evidenceId: latest.evidenceId || null,
          evidenceSnapshotId: latest.snapshotId,
          currentSnapshotId: snapshot.snapshotId,
        };
      }
      return {
        ok: true,
        passed: true,
        reason: 'current_snapshot_passed',
        evidenceId: latest.evidenceId,
        contractVersion: loaded.version,
        contractHash: loaded.contract.contractHash,
        snapshotId: snapshot.snapshotId,
        denominator: latest.denominator,
      };
    } finally {
      release();
    }
  } catch (error) {
    return failure('VALIDATION_ERROR', error.message);
  }
}

function summarizeEvidence(evidence) {
  return {
    evidenceId: evidence?.evidenceId || null,
    contractVersion: Number.isInteger(evidence?.contractVersion) ? evidence.contractVersion : null,
    contractHash: evidence?.contractHash || null,
    snapshotId: evidence?.snapshotId || null,
    denominator: Number.isInteger(evidence?.denominator) ? evidence.denominator : null,
    passedCount: Number.isInteger(evidence?.passedCount) ? evidence.passedCount : null,
    failedCount: Number.isInteger(evidence?.failedCount) ? evidence.failedCount : null,
    verdict: evidence?.verdict || null,
  };
}

export function compareValidationEvidence(before, after) {
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object') {
    return failure('INVALID_EVIDENCE', 'Two evidence records are required');
  }
  const beforeMap = new Map(
    (Array.isArray(before.caseResults) ? before.caseResults : []).map((item) => [item.caseId, item])
  );
  const afterMap = new Map(
    (Array.isArray(after.caseResults) ? after.caseResults : []).map((item) => [item.caseId, item])
  );
  const order = [...afterMap.keys()];
  for (const id of beforeMap.keys()) {
    if (!afterMap.has(id)) order.push(id);
  }
  const cases = order.map((caseId) => {
    const beforeResult = beforeMap.get(caseId);
    const afterResult = afterMap.get(caseId);
    const beforeStatus = beforeResult ? beforeResult.status : 'absent';
    const afterStatus = afterResult ? afterResult.status : 'absent';
    let change = 'unchanged';
    if (!beforeResult && afterResult) change = 'added';
    else if (beforeResult && !afterResult) change = 'removed';
    else if (beforeResult && afterResult) {
      if (beforeResult.status === 'failed' && afterResult.status === 'passed') change = 'improved';
      else if (beforeResult.status === 'passed' && afterResult.status === 'failed') change = 'regressed';
      else if (beforeResult.status !== afterResult.status) change = 'other';
    }
    return {
      caseId,
      beforeStatus,
      afterStatus,
      beforeReason: beforeResult?.reason || null,
      afterReason: afterResult?.reason || null,
      change,
    };
  });
  const changes = { improved: [], regressed: [], added: [], removed: [], unchanged: [], other: [] };
  for (const row of cases) changes[row.change].push(row.caseId);
  return {
    ok: true,
    before: summarizeEvidence(before),
    after: summarizeEvidence(after),
    cases,
    changes,
  };
}

export { VALIDATION_RUNTIME_BOUNDARY };
export { probeSafeExecution };
