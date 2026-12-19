import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  classifyGain,
  completeAudit,
  completeRepairValidation,
  deriveTerminalStatus,
  dispatchAudit,
  dispatchRepair,
  getBudgetStatus,
  initBudget,
  mergeRootAccounts,
  recordAuditCommunicationFailure,
  recordUnresolved,
  reserveAudit,
  triggerDesignReview,
} from '../scripts/audit-controller/budget.mjs';

const TASK_ID = 'task-budget-96';
const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUDGET_URL = pathToFileURL(join(ROOT_DIR, 'scripts', 'audit-controller', 'budget.mjs')).href;

async function withSandbox(fn) {
  const root = mkdtempSync(join(tmpdir(), 'ab-audit-budget-'));
  try {
    return await fn(join(root, 'state'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runNode(script, args = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, TEST_ARGS: JSON.stringify(args) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`child failed (${code}): ${stderr || stdout}`));
        return;
      }
      resolvePromise(JSON.parse(stdout.trim()));
    });
  });
}

function gainEvidence(type = 'fixed_confirmed_error') {
  return {
    type,
    evidence: ['executable reproduction: before fails, after passes'],
    observed: true,
    noRegression: true,
  };
}

test('gain classification only accepts observed executable benefit and rejects report/test-count claims', () => {
  for (const type of [
    'fixed_confirmed_error',
    'restored_legitimate_behavior',
    'executable_corrected_coverage',
    'verified_simplification',
  ]) {
    const evidence = gainEvidence(type);
    assert.equal(classifyGain(evidence).gain, true);
    const { observed, ...withoutObserved } = evidence;
    assert.equal(classifyGain(withoutObserved).gain, false);
    if (type === 'verified_simplification') {
      const { noRegression, ...withoutNoRegression } = evidence;
      assert.equal(classifyGain(withoutNoRegression).gain, false);
    }
  }
  assert.equal(
    classifyGain({ type: 'fixed_confirmed_error', evidence: ['analysis only'] }).gain,
    false
  );
  assert.equal(
    classifyGain({ ...gainEvidence('verified_simplification'), noRegression: false }).gain,
    false
  );
  assert.equal(classifyGain({ type: 'tests_added', evidence: ['more tests'] }).gain, false);
  assert.equal(classifyGain({ type: 'expected_updated', evidence: ['changed expectation'] }).gain, false);
  assert.equal(classifyGain({ type: 'oral_pass', evidence: ['reviewer said pass'] }).gain, false);
  assert.equal(classifyGain({ type: 'fixed_confirmed_error', evidence: [] }).gain, false);
  assert.equal(
    classifyGain({ ...gainEvidence(), observed: false }).gain,
    false
  );
});

test('omitted observation flags do not count as gain or reset consecutive no-gain history', async () => {
  await withSandbox(async (stateDir) => {
    const initialized = initBudget({
      stateDir,
      taskId: TASK_ID,
      limits: { maxNoGainBatches: 10, maxFixAttemptsPerRootCause: 10 },
    });
    assert.equal(initialized.ok, true);
    const callback = async () => ({ ok: true });
    const runBatch = async (batchId, gain) => {
      assert.equal(
        (
          await dispatchRepair({
            stateDir,
            taskId: TASK_ID,
            batchId,
            rootIds: ['root-1'],
            dispatch: callback,
          })
        ).ok,
        true
      );
      assert.equal(
        completeRepairValidation({
          stateDir,
          taskId: TASK_ID,
          batchId,
          outcomes: [{ rootId: 'root-1', gain, regression: false, resolved: false }],
        }).ok,
        true
      );
    };
    await runBatch('batch-no-gain', {
      type: 'wording',
      evidence: ['renamed status text'],
    });
    await runBatch('batch-omitted-observed', {
      type: 'fixed_confirmed_error',
      evidence: ['analysis only'],
    });
    await runBatch('batch-omitted-no-regression', {
      type: 'verified_simplification',
      evidence: ['simplified branch'],
      observed: true,
    });
    const root = getBudgetStatus({ stateDir, taskId: TASK_ID }).state.roots['root-1'];
    assert.equal(root.consecutiveNoGain, 3);
    assert.equal(root.gains.length, 0);
    assert.deepEqual(
      root.noGainHistory.map((entry) => entry.batchId),
      ['batch-no-gain', 'batch-omitted-observed', 'batch-omitted-no-regression']
    );
  });
});

test('explicit unresolved IDs do not collide with generated IDs or drop evidence', async () => {
  await withSandbox(async (stateDir) => {
    const recorded = recordUnresolved({
      stateDir,
      taskId: TASK_ID,
      items: [
        { id: 'unresolved-1', text: 'A' },
        { text: 'B' },
        { id: 'unresolved-1', text: 'duplicate A' },
      ],
      sourceRequestId: 'req-unresolved',
    });
    assert.equal(recorded.ok, true);
    assert.deepEqual(
      recorded.unresolved.map((item) => ({ id: item.id, text: item.text })),
      [
        { id: 'unresolved-1', text: 'A' },
        { id: 'unresolved-2', text: 'B' },
      ]
    );
    const more = recordUnresolved({
      stateDir,
      taskId: TASK_ID,
      items: [{ text: 'C' }],
      sourceRequestId: 'req-unresolved-2',
    });
    assert.equal(more.ok, true);
    assert.deepEqual(
      more.unresolved.map((item) => item.id),
      ['unresolved-1', 'unresolved-2', 'unresolved-3']
    );
  });
});

test('concurrent processes reserve at most three normal audits atomically with fallback to persisted ledger', async () => {
  await withSandbox(async (stateDir) => {
    const script = `import { reserveAudit } from ${JSON.stringify(BUDGET_URL)};\nconst args = JSON.parse(process.env.TEST_ARGS);\nconsole.log(JSON.stringify(reserveAudit(args)));`;
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        runNode(script, {
          stateDir,
          taskId: TASK_ID,
          requestId: `req-concurrent-${i + 1}`,
          kind: 'normal',
          reason: 'concurrent reservation',
        })
      )
    );
    assert.equal(results.filter((r) => r.ok && r.reserved).length, 3);
    assert.equal(
      results.filter((r) => !r.ok && r.errorCode === 'NORMAL_AUDIT_BUDGET_EXHAUSTED').length,
      2
    );
    const status = getBudgetStatus({ stateDir, taskId: TASK_ID });
    assert.equal(status.ok, true);
    assert.equal(status.state.audits.usedNormal, 3);
    assert.equal(status.state.audits.usedTotal, 3);
    assert.equal(status.state.audits.order.length, 3);
    assert.equal(new Set(status.state.audits.order).size, 3);
  });
});

test('first-pass audit dispatches and adopts once across retries and restart without repairs', async () => {
  await withSandbox(async (stateDir) => {
    let calls = 0;
    let reservationVisibleInCallback = false;
    const first = await dispatchAudit({
      stateDir,
      taskId: TASK_ID,
      requestId: 'req-once',
      kind: 'normal',
      reason: 'first dispatch',
      dispatch: async (request) => {
        calls += 1;
        const raw = JSON.parse(
          readFileSync(join(stateDir, 'tasks', TASK_ID, 'budget.json'), 'utf8')
        );
        reservationVisibleInCallback = Boolean(
          raw.audits.requests[request.requestId] &&
            raw.audits.requests[request.requestId].dispatchedAt
        );
        return { valid: true, reportRef: 'fixture-audit-report' };
      },
    });
    assert.equal(first.ok, true);
    assert.equal(first.dispatched, true);
    assert.equal(calls, 1);
    assert.equal(reservationVisibleInCallback, true);

    const second = await dispatchAudit({
      stateDir,
      taskId: TASK_ID,
      requestId: 'req-once',
      kind: 'normal',
      reason: 'retry same logical request',
      dispatch: async () => {
        calls += 1;
      },
    });
    assert.equal(second.ok, true);
    assert.equal(second.dispatched, false);
    assert.equal(second.reused, true);
    assert.equal(calls, 1);

    const marker = join(stateDir, 'child-dispatch-marker.txt');
    const childScript = `import { writeFileSync } from 'node:fs';
import { dispatchAudit } from ${JSON.stringify(BUDGET_URL)};
const args = JSON.parse(process.env.TEST_ARGS);
const result = await dispatchAudit({
  ...args,
  dispatch: async () => { writeFileSync(args.marker, 'called'); }
});
console.log(JSON.stringify(result));`;
    const restarted = await runNode(childScript, {
      stateDir,
      taskId: TASK_ID,
      requestId: 'req-once',
      kind: 'normal',
      reason: 'restart retry',
      marker,
    });
    assert.equal(restarted.ok, true);
    assert.equal(restarted.dispatched, false);
    assert.equal(existsSync(marker), false);
    const completed = completeAudit({
      stateDir, taskId: TASK_ID, requestId: 'req-once', ...first.dispatchResult,
    });
    assert.equal(completed.adopted, true);
    assert.equal(completed.request.result.valid, true);
    assert.equal(completed.request.result.reportRef, 'fixture-audit-report');
    const status = getBudgetStatus({ stateDir, taskId: TASK_ID });
    assert.equal(status.state.audits.usedTotal, 1);
    assert.equal(status.state.audits.order.length, 1);
    assert.equal(status.remaining.totalAudits, 4);
    assert.equal(status.remaining.normalAudits, 2);
    assert.deepEqual(Object.keys(status.state.batches), []);
    const verificationGaps = status.state.audits.requests['req-once'].result.valid
      ? [] : ['no valid audit report'];
    assert.equal(deriveTerminalStatus({
      openUnresolved: status.unresolved, verificationGaps,
    }).status, 'PASSED');
  });
});

test('three normal plus one design review plus one final exhaust five audits, preserve unresolved defects, and block sixth or new modifications', async () => {
  await withSandbox(async (stateDir) => {
    for (let i = 1; i <= 3; i += 1) {
      const reserved = reserveAudit({
        stateDir,
        taskId: TASK_ID,
        requestId: `req-normal-${i}`,
        kind: 'normal',
        reason: `normal audit ${i}`,
      });
      assert.equal(reserved.ok, true);
      const completed = completeAudit({
        stateDir,
        taskId: TASK_ID,
        requestId: `req-normal-${i}`,
        valid: true,
        reportRef: `report-${i}`,
      });
      assert.equal(completed.ok, true);
    }
    const review = reserveAudit({
      stateDir,
      taskId: TASK_ID,
      requestId: 'req-design-1',
      kind: 'design_review',
      reason: 'independent substantive design review',
    });
    assert.equal(review.ok, true);
    assert.equal(
      completeAudit({
        stateDir,
        taskId: TASK_ID,
        requestId: 'req-design-1',
        valid: true,
      }).ok,
      true
    );
    const secondReview = reserveAudit({
      stateDir,
      taskId: TASK_ID,
      requestId: 'req-design-2',
      kind: 'design_review',
      reason: 'second review not allowed',
    });
    assert.equal(secondReview.ok, false);
    assert.equal(secondReview.errorCode, 'DESIGN_REVIEW_ALREADY_USED');

    const finalAudit = reserveAudit({
      stateDir,
      taskId: TASK_ID,
      requestId: 'req-final-1',
      kind: 'final',
      reason: 'final acceptance audit',
    });
    assert.equal(finalAudit.ok, true);
    const finalCompleted = completeAudit({
      stateDir,
      taskId: TASK_ID,
      requestId: 'req-final-1',
      valid: true,
      unresolved: [{ id: 'u-remaining', text: 'Confirmed defect remains after audit 5' }],
    });
    assert.equal(finalCompleted.ok, true);
    const status = getBudgetStatus({ stateDir, taskId: TASK_ID });
    assert.equal(status.state.audits.usedNormal, 3);
    assert.equal(status.state.audits.usedDesignReviews, 1);
    assert.equal(status.state.audits.usedTotal, 5);
    assert.equal(status.remaining.totalAudits, 0);
    assert.equal(status.unresolved.length, 1);
    assert.equal(status.unresolved[0].id, 'u-remaining');

    const sixth = reserveAudit({
      stateDir,
      taskId: TASK_ID,
      requestId: 'req-normal-4',
      kind: 'normal',
      reason: 'sixth audit must not start',
    });
    assert.equal(sixth.ok, false);
    assert.equal(sixth.errorCode, 'TOTAL_AUDIT_BUDGET_EXHAUSTED');

    let modificationCalls = 0;
    const modification = await dispatchRepair({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-after-exhaustion',
      rootIds: ['root-1'],
      dispatch: async () => {
        modificationCalls += 1;
      },
    });
    assert.equal(modification.ok, false);
    assert.equal(modification.errorCode, 'NO_AUDIT_BUDGET');
    assert.equal(modificationCalls, 0);
    const terminal = deriveTerminalStatus({ openUnresolved: status.unresolved });
    assert.equal(terminal.status, 'UNRESOLVED');
    assert.notEqual(terminal.status, 'NEEDS_DECISION');
  });
});

test('communication failures allow two recoveries without consuming no-gain counters, and first complete report is adopted once', async () => {
  await withSandbox(async (stateDir) => {
    assert.equal(
      reserveAudit({
        stateDir,
        taskId: TASK_ID,
        requestId: 'req-comm',
        kind: 'normal',
        reason: 'communication retry test',
      }).ok,
      true
    );
    const f1 = recordAuditCommunicationFailure({
      stateDir,
      taskId: TASK_ID,
      requestId: 'req-comm',
      reason: 'truncated page',
    });
    assert.equal(f1.ok, true);
    assert.equal(f1.retryable, true);
    assert.equal(f1.recoveryAttempts, 1);
    const f2 = recordAuditCommunicationFailure({
      stateDir,
      taskId: TASK_ID,
      requestId: 'req-comm',
      reason: 'wrong round',
    });
    assert.equal(f2.ok, true);
    assert.equal(f2.retryable, true);
    assert.equal(f2.recoveryAttempts, 2);
    const f3 = recordAuditCommunicationFailure({
      stateDir,
      taskId: TASK_ID,
      requestId: 'req-comm',
      reason: 'still missing pages',
    });
    assert.equal(f3.ok, false);
    assert.equal(f3.errorCode, 'COMMUNICATION_RECOVERY_EXHAUSTED');
    assert.equal(f3.request.status, 'recovery_exhausted');
    const afterComm = getBudgetStatus({ stateDir, taskId: TASK_ID });
    assert.equal(afterComm.state.audits.usedTotal, 1);
    assert.deepEqual(afterComm.state.roots, {});

    assert.equal(
      reserveAudit({
        stateDir,
        taskId: TASK_ID,
        requestId: 'req-adopt',
        kind: 'normal',
        reason: 'first complete report adoption',
      }).ok,
      true
    );
    const invalid = completeAudit({
      stateDir,
      taskId: TASK_ID,
      requestId: 'req-adopt',
      valid: false,
      reportRef: 'report-bad',
    });
    assert.equal(invalid.ok, true);
    assert.equal(invalid.request.status, 'invalid');
    const duplicate = completeAudit({
      stateDir,
      taskId: TASK_ID,
      requestId: 'req-adopt',
      valid: true,
      reportRef: 'report-later',
    });
    assert.equal(duplicate.ok, true);
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.adopted, false);
    assert.equal(duplicate.request.result.reportRef, 'report-bad');
  });
});

test('two failed local batches block third repair dispatch and interrupted batch blocks next repair until validation', async () => {
  await withSandbox(async (stateDir) => {
    let dispatchCalls = 0;
    const callback = async () => {
      dispatchCalls += 1;
      return { ok: true };
    };
    for (const batchId of ['batch-fail-1', 'batch-fail-2']) {
      const dispatched = await dispatchRepair({
        stateDir,
        taskId: TASK_ID,
        batchId,
        rootIds: ['root-1'],
        dispatch: callback,
      });
      assert.equal(dispatched.ok, true);
      assert.equal(dispatched.dispatched, true);
      const validated = completeRepairValidation({
        stateDir,
        taskId: TASK_ID,
        batchId,
        outcomes: [
          {
            rootId: 'root-1',
            gain: { type: 'tests_added', evidence: ['only added assertions'] },
            regression: false,
            resolved: false,
          },
        ],
      });
      assert.equal(validated.ok, true);
    }
    const afterTwo = getBudgetStatus({ stateDir, taskId: TASK_ID });
    assert.equal(afterTwo.state.roots['root-1'].localAttempts, 2);
    assert.equal(afterTwo.state.roots['root-1'].consecutiveNoGain, 2);
    assert.equal(afterTwo.designReviewRequired, true);

    const third = await dispatchRepair({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-fail-3',
      rootIds: ['root-1'],
      dispatch: callback,
    });
    assert.equal(third.ok, false);
    assert.equal(third.errorCode, 'DESIGN_REVIEW_REQUIRED');
    assert.equal(dispatchCalls, 2);
    assert.equal(
      getBudgetStatus({ stateDir, taskId: TASK_ID }).state.batches['batch-fail-3'],
      undefined
    );

    assert.equal(
      reserveAudit({
        stateDir,
        taskId: TASK_ID,
        requestId: 'req-review-before-root-2',
        kind: 'design_review',
        reason: 'design review used before new independent root repair',
      }).ok,
      true
    );
    assert.equal(completeAudit({ stateDir, taskId: TASK_ID, requestId: 'req-review-before-root-2', valid: true }).adopted, true);
    const interrupted = await dispatchRepair({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-interrupted',
      rootIds: ['root-2'],
      dispatch: async () => {
        throw new Error('worker exited mid-validation');
      },
    });
    assert.equal(interrupted.ok, false);
    assert.equal(interrupted.errorCode, 'DISPATCH_INTERRUPTED');
    assert.equal(interrupted.batch.interrupted, true);
    assert.equal(interrupted.batch.status, 'pending_validation');

    const blockedNext = await dispatchRepair({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-next-root-3',
      rootIds: ['root-3'],
      dispatch: callback,
    });
    assert.equal(blockedNext.ok, false);
    assert.equal(blockedNext.errorCode, 'PENDING_VALIDATION');
    assert.deepEqual(blockedNext.blockingBatches, ['batch-interrupted']);
    assert.equal(dispatchCalls, 2);
    assert.equal(
      getBudgetStatus({ stateDir, taskId: TASK_ID }).state.roots['root-2'].localAttempts,
      0
    );
    const resumed = await dispatchRepair({
      stateDir, taskId: TASK_ID, batchId: 'batch-interrupted',
      rootIds: ['root-2'], dispatch: callback,
    });
    assert.equal(resumed.reused, true);
    assert.equal(resumed.dispatched, false);
    assert.equal(dispatchCalls, 2);
    const settled = completeRepairValidation({
      stateDir, taskId: TASK_ID, batchId: 'batch-interrupted',
      outcomes: [{ rootId: 'root-2', gain: gainEvidence(), resolved: true }],
    });
    assert.equal(settled.ok, true);
    const newRepair = await dispatchRepair({
      stateDir, taskId: TASK_ID, batchId: 'batch-next-root-3',
      rootIds: ['root-3'], dispatch: callback,
    });
    assert.equal(newRepair.dispatched, true);
    assert.equal(dispatchCalls, 3);
  });
});

test('gain resets consecutive no-gain count, early design review allows one alternate with evidence, and alternate failure locks root', async () => {
  await withSandbox(async (stateDir) => {
    const callback = async () => ({ ok: true });
    const runBatch = async (batchId, outcome) => {
      const dispatched = await dispatchRepair({
        stateDir,
        taskId: TASK_ID,
        batchId,
        rootIds: ['root-1'],
        dispatch: callback,
      });
      assert.equal(dispatched.ok, true);
      const validated = completeRepairValidation({
        stateDir,
        taskId: TASK_ID,
        batchId,
        outcomes: [{ rootId: 'root-1', ...outcome }],
      });
      assert.equal(validated.ok, true);
    };
    await runBatch('batch-no-gain', {
      gain: { type: 'wording', evidence: ['renamed status text'] },
      regression: false,
      resolved: false,
    });
    assert.equal(
      getBudgetStatus({ stateDir, taskId: TASK_ID }).state.roots['root-1'].consecutiveNoGain,
      1
    );
    await runBatch('batch-gain', {
      gain: gainEvidence('restored_legitimate_behavior'),
      regression: false,
      resolved: false,
    });
    let root = getBudgetStatus({ stateDir, taskId: TASK_ID }).state.roots['root-1'];
    assert.equal(root.localAttempts, 2);
    assert.equal(root.consecutiveNoGain, 0);
    assert.equal(root.gains.length, 1);

    const earlyTrigger = triggerDesignReview({
      stateDir,
      taskId: TASK_ID,
      rootId: 'root-1',
      reason: 'compensating branches found before third attempt',
      early: true,
    });
    assert.equal(earlyTrigger.ok, true);
    assert.equal(earlyTrigger.designReview.early, true);
    assert.equal(earlyTrigger.designReview.required, true);
    const review = reserveAudit({
      stateDir,
      taskId: TASK_ID,
      requestId: 'req-early-review',
      kind: 'design_review',
      reason: 'early clean design review',
      early: true,
    });
    assert.equal(review.ok, true);
    const reviewState = getBudgetStatus({ stateDir, taskId: TASK_ID }).state;
    assert.equal(reviewState.audits.designReview.used, true);
    assert.equal(reviewState.audits.designReview.early, true);
    assert.equal(reviewState.audits.usedNormal, 0);
    assert.equal(reviewState.audits.usedTotal, 1);

    assert.equal(completeAudit({ stateDir, taskId: TASK_ID, requestId: 'req-early-review', valid: true }).adopted, true);
    const missingEvidence = await dispatchRepair({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-alt-missing',
      rootIds: ['root-1'],
      dispatch: callback,
    });
    assert.equal(missingEvidence.ok, false);
    assert.equal(missingEvidence.errorCode, 'ALTERNATE_EVIDENCE_REQUIRED');
    assert.deepEqual(missingEvidence.missing, ['oldAssumption', 'deletedLogic', 'validation']);

    const alternate = await dispatchRepair({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-alt',
      rootIds: ['root-1'],
      alternateEvidence: {
        oldAssumption: 'Every rejection was caused by missing status text',
        deletedLogic: ['Removed exception branch that special-cased status strings'],
        validation: 'Replay all normal and error executable cases against new snapshot',
      },
      dispatch: callback,
    });
    assert.equal(alternate.ok, true);
    assert.deepEqual(alternate.batch.alternateRoots, ['root-1']);
    const altValidated = completeRepairValidation({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-alt',
      outcomes: [
        {
          rootId: 'root-1',
          gain: gainEvidence('fixed_confirmed_error'),
          regression: true,
          regressionReason: 'Valid input now rejected',
          regressionEvidence: ['valid input no longer accepted in validation replay'],
          resolved: false,
        },
      ],
    });
    assert.equal(altValidated.ok, true);
    const settled = getBudgetStatus({ stateDir, taskId: TASK_ID }).state;
    root = settled.roots['root-1'];
    assert.equal(root.consecutiveNoGain, 1);
    assert.equal(settled.consecutiveNoGainBatches, 1);
    const outcome = settled.batches['batch-alt'].validation.outcomes[0];
    assert.equal(outcome.gain, false);
    assert.equal(outcome.gainReason, 'confirmed_regression');
    const observedGain = root.gains.find((gain) => gain.batchId === 'batch-alt');
    assert.equal(observedGain?.type, 'fixed_confirmed_error');
    assert.deepEqual(observedGain.evidence, gainEvidence('fixed_confirmed_error').evidence);
    assert.equal(root.regressions.length, 1);
    assert.deepEqual(root.regressions[0].evidence, ['valid input no longer accepted in validation replay']);
    assert.equal(root.locked, true);
    assert.equal(root.alternate.failed, true);

    let callsAfterLock = 0;
    const blocked = await dispatchRepair({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-after-lock',
      rootIds: ['root-1'],
      alternateEvidence: {
        oldAssumption: 'another assumption',
        deletedLogic: ['another deletion'],
        validation: 'another validation',
      },
      dispatch: async () => {
        callsAfterLock += 1;
      },
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.errorCode, 'ROOT_LOCKED');
    assert.equal(callsAfterLock, 0);
  });
});

test('multi-root validated batch counts once per root and merging root accounts deduplicates shared batch IDs across sessions', async () => {
  await withSandbox(async (stateDir) => {
    const callback = async () => ({ ok: true });
    const shared = await dispatchRepair({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-shared',
      rootIds: ['root-1', 'root-2', 'root-1'],
      dispatch: callback,
    });
    assert.equal(shared.ok, true);
    assert.deepEqual(shared.batch.rootIds, ['root-1', 'root-2']);
    const sharedValidated = completeRepairValidation({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-shared',
      outcomes: [
        { rootId: 'root-1', gain: gainEvidence(), regression: false, resolved: false },
        { rootId: 'root-2', gain: gainEvidence(), regression: false, resolved: false },
      ],
    });
    assert.equal(sharedValidated.ok, true);
    let status = getBudgetStatus({ stateDir, taskId: TASK_ID });
    assert.equal(status.state.roots['root-1'].localAttempts, 1);
    assert.equal(status.state.roots['root-2'].localAttempts, 1);
    assert.deepEqual(status.state.roots['root-1'].validatedBatchIds, ['batch-shared']);
    assert.deepEqual(status.state.roots['root-2'].validatedBatchIds, ['batch-shared']);

    const second = await dispatchRepair({
      stateDir,
      taskId: TASK_ID,
      batchId: 'batch-root-2-only',
      rootIds: ['root-2'],
      dispatch: callback,
    });
    assert.equal(second.ok, true);
    assert.equal(
      completeRepairValidation({
        stateDir,
        taskId: TASK_ID,
        batchId: 'batch-root-2-only',
        outcomes: [
          {
            rootId: 'root-2',
            gain: { type: 'tests_added', evidence: ['no observable benefit'] },
            regression: false,
            resolved: false,
          },
        ],
      }).ok,
      true
    );
    const merged = mergeRootAccounts({
      stateDir,
      taskId: TASK_ID,
      sourceRootId: 'root-2',
      targetRootId: 'root-1',
    });
    assert.equal(merged.ok, true);
    assert.deepEqual(merged.dedupedBatchIds, ['batch-shared', 'batch-root-2-only']);
    assert.equal(merged.target.localAttempts, 2);
    assert.deepEqual(merged.target.validatedBatchIds, ['batch-shared', 'batch-root-2-only']);
    assert.deepEqual(
      merged.target.gains.map((entry) => entry.batchId),
      ['batch-shared']
    );
    assert.deepEqual(
      merged.target.noGainHistory.map((entry) => entry.batchId),
      ['batch-root-2-only']
    );

    const reloaded = getBudgetStatus({ stateDir, taskId: TASK_ID });
    assert.equal(reloaded.state.roots['root-1'].localAttempts, 2);
    assert.equal(reloaded.state.roots['root-2'], undefined);
    assert.equal(reloaded.state.mergedRoots['root-2'], 'root-1');
  });
});

test('root merge deduplicates shared batch gain, no-gain, and regression histories and keeps duplicate validation idempotent', async () => {
  await withSandbox(async (stateDir) => {
    const callback = async () => ({ ok: true });
    assert.equal(
      (
        await dispatchRepair({
          stateDir,
          taskId: TASK_ID,
          batchId: 'shared-gain',
          rootIds: ['root-1', 'root-2'],
          dispatch: callback,
        })
      ).ok,
      true
    );
    assert.equal(
      completeRepairValidation({
        stateDir,
        taskId: TASK_ID,
        batchId: 'shared-gain',
        outcomes: [
          { rootId: 'root-1', gain: gainEvidence(), regression: false, resolved: true },
          { rootId: 'root-2', gain: gainEvidence(), regression: false, resolved: true },
        ],
      }).ok,
      true
    );
    assert.equal(
      (
        await dispatchRepair({
          stateDir,
          taskId: TASK_ID,
          batchId: 'shared-regression',
          rootIds: ['root-1', 'root-2'],
          dispatch: callback,
        })
      ).ok,
      true
    );
    assert.equal(
      completeRepairValidation({
        stateDir,
        taskId: TASK_ID,
        batchId: 'shared-regression',
        outcomes: [
          {
            rootId: 'root-1',
            gain: null,
            regression: true,
            regressionReason: 'shared regression',
            resolved: false,
          },
          {
            rootId: 'root-2',
            gain: null,
            regression: true,
            regressionReason: 'shared regression',
            resolved: false,
          },
        ],
      }).ok,
      true
    );
    const duplicate = completeRepairValidation({
      stateDir,
      taskId: TASK_ID,
      batchId: 'shared-gain',
      outcomes: [],
    });
    assert.equal(duplicate.ok, true);
    assert.equal(duplicate.reused, true);
    assert.equal(duplicate.adopted, false);

    const merged = mergeRootAccounts({
      stateDir,
      taskId: TASK_ID,
      sourceRootId: 'root-2',
      targetRootId: 'root-1',
    });
    assert.equal(merged.ok, true);
    assert.deepEqual(merged.target.validatedBatchIds, ['shared-gain', 'shared-regression']);
    assert.equal(merged.target.localAttempts, 2);
    assert.equal(merged.target.consecutiveNoGain, 1);
    assert.deepEqual(
      merged.target.gains.map((entry) => entry.batchId),
      ['shared-gain']
    );
    assert.deepEqual(
      merged.target.noGainHistory.map((entry) => entry.batchId),
      ['shared-regression']
    );
    assert.deepEqual(
      merged.target.regressions.map((entry) => entry.batchId),
      ['shared-regression']
    );
  });
});

test('net gain is counted per validated batch across roots and ignores duplicate settlement', async () => {
  await withSandbox(async (stateDir) => {
    const key = { stateDir, taskId: TASK_ID };
    async function settle(batchId, outcomes) {
      const batch = await dispatchRepair({
        ...key, batchId, rootIds: outcomes.map(({ rootId }) => rootId),
        dispatch: async () => ({}),
      });
      assert.equal(batch.ok, true);
      assert.equal(completeRepairValidation({ ...key, batchId, outcomes }).adopted, true);
      assert.equal(completeRepairValidation({ ...key, batchId, outcomes }).reused, true);
      return getBudgetStatus(key).designReviewRequired;
    }
    assert.equal(await settle('no-gain', [{ rootId: 'root-1' }]), false);
    assert.equal(await settle('gain', [
      { rootId: 'root-1' }, { rootId: 'root-2', gain: gainEvidence() },
    ]), false);
    assert.equal(await settle('mixed-regression', [
      { rootId: 'root-3', gain: gainEvidence() }, { rootId: 'root-4', regression: true },
    ]), false);
    assert.equal(await settle('no-gain-again', [{ rootId: 'root-5' }]), true);
  });
});

test('reserving or invalidating a required review does not authorize repairs or another review', async () => {
  await withSandbox(async (stateDir) => {
    const key = { stateDir, taskId: TASK_ID };
    assert.equal(reserveAudit({ ...key, requestId: 'normal-reserved', kind: 'normal' }).ok, true);
    assert.equal(triggerDesignReview({ ...key, reason: 'rethink design', early: true }).ok, true);
    assert.equal(reserveAudit({ ...key, requestId: 'review', kind: 'design_review' }).ok, true);
    for (const suffix of ['reserved', 'invalid']) {
      const repair = await dispatchRepair({
        ...key, batchId: suffix, rootIds: ['root-1'],
        dispatch: async () => assert.fail('premature repair dispatch'),
      });
      assert.equal(repair.errorCode, 'DESIGN_REVIEW_REQUIRED');
      assert.equal(reserveAudit({ ...key, requestId: suffix, kind: 'normal' }).errorCode,
        'DESIGN_REVIEW_REQUIRED');
      assert.equal((await dispatchAudit({
        ...key, requestId: 'normal-reserved', kind: 'normal',
        dispatch: async () => assert.fail('premature audit dispatch'),
      })).errorCode, 'DESIGN_REVIEW_REQUIRED');
      if (suffix === 'reserved') {
        assert.equal(completeAudit({ ...key, requestId: 'review', valid: false }).adopted, true);
      }
    }
    assert.equal(reserveAudit({ ...key, requestId: 'repeat', kind: 'design_review' }).errorCode,
      'DESIGN_REVIEW_ALREADY_USED');
  });
});

test('budget gates reject incomplete persisted limits without dispatch or mutation', async () => {
  await withSandbox(async (stateDir) => {
    const key = { stateDir, taskId: TASK_ID };
    const file = join(stateDir, 'tasks', TASK_ID, 'budget.json');
    assert.equal(initBudget({ ...key, limits: { maxTotalAudits: 1.5 } }).errorCode, 'INVALID_BUDGET_LIMITS');
    assert.equal(existsSync(file), false);
    assert.equal(initBudget(key).ok, true);
    const complete = readFileSync(file, 'utf8');
    for (const name of Object.keys(JSON.parse(complete).limits)) {
      const state = JSON.parse(complete);
      delete state.limits[name];
      const partial = JSON.stringify(state);
      writeFileSync(file, partial);
      const stopped = await dispatchAudit({
        ...key, requestId: 'final-check', kind: 'final',
        dispatch: async () => assert.fail('incomplete budget must not dispatch'),
      });
      assert.equal(stopped.errorCode, 'CORRUPTED_STATE');
      assert.equal(readFileSync(file, 'utf8'), partial);
    }
    writeFileSync(file, complete);
    const reserved = reserveAudit({ ...key, requestId: 'final-check', kind: 'final' });
    assert.equal(reserved.reserved, true);
    assert.equal(getBudgetStatus(key).remaining.totalAudits, 4);
  });
});

test('a claimed alternate with observed gain but no confirmed resolution still locks the root', async () => {
  await withSandbox(async (stateDir) => {
    const key = { stateDir, taskId: TASK_ID };
    const rootId = 'root-example';
    assert.equal(initBudget({ ...key, limits: { maxFixAttemptsPerRootCause: 1 } }).ok, true);
    assert.equal((await dispatchRepair({ ...key, batchId: 'initial', rootIds: [rootId] })).ok, true);
    assert.equal(completeRepairValidation({ ...key, batchId: 'initial', outcomes: [{ rootId }] }).ok, true);
    assert.equal(reserveAudit({ ...key, requestId: 'review', kind: 'design_review' }).ok, true);
    assert.equal(completeAudit({ ...key, requestId: 'review', valid: true }).adopted, true);
    assert.equal((await dispatchRepair({
      ...key, batchId: 'alternate', rootIds: [rootId],
      alternateEvidence: { oldAssumption: 'old behavior', deletedLogic: 'remove duplicate step', validation: 'compare expected output' },
    })).ok, true);
    assert.equal(completeRepairValidation({
      ...key, batchId: 'alternate', outcomes: [{ rootId, gain: gainEvidence() }],
    }).ok, true);
    const account = getBudgetStatus(key).state.roots[rootId];
    assert.equal(account.locked, true);
    assert.equal(account.alternate.failed, true);
  });
});
