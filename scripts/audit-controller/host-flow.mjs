import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { acquireLock, newId, readManagedHost, writeJsonAtomic } from './store.mjs';
import { exportTaskDiff, showTask, resolveDefaultStateDir } from './tasks.mjs';
import { createBridgeController, createCliTransport, createTaskBridgePersistence, parseStructuredReport } from './bridge.mjs';
import { normalizeCases } from './validation-contracts.mjs';
import { dispatchProvenance } from './bridge-support.mjs';
import * as budget from './budget.mjs';
import * as findings from './findings.mjs';
import { appendAcceptanceCases, freezeAcceptanceContract, loadLatestContract, observedValidationCase, runValidation } from './validation.mjs';
import { actions, canExempt, checked, checkConflict, checkSource, createManaged, initLedger, ledgers, outcome,
  pendingItems, reconcileMerge, requireThat, resolveBridgeBin, rootValidationCases, text, validateDecision, validationPassed,
  workerReplayBlocker, workerSelection } from './host-gates.mjs';

function freeze(ctx) {
  const { key, task, h } = ctx;
  requireThat(ctx.diff.snapshotId === task.baseline.baselineSnapshotId, 'Baseline changed before freeze');
  const result = freezeAcceptanceContract({ ...key, cases: h.plan.cases });
  if (result.errorCode !== 'CONTRACT_EXISTS') checked(result);
  const { contract } = checked(loadLatestContract(key));
  requireThat(isDeepStrictEqual(contract.cases, normalizeCases(h.plan.cases)), 'Frozen cases differ');
  initLedger(key, task);
  h.contractHash = contract.contractHash;
  h.phase = 'validation';
  ctx.save();
  validate(ctx);
}

function summarize({ evidenceId, contractHash, snapshotId, caseResults, verdict, denominator }) {
  return { evidenceId, contractHash, snapshotId, verdict, denominator,
    cases: caseResults.map(({ caseId, status, reason }) => ({ caseId, status, reason })) };
}

function settle(ctx, after) {
  const { h, key, records } = ctx;
  const { batchId, rootIds } = h.batch;
  const before = h.validation;
  const changed = before.snapshotId !== after.snapshotId;
  const passed = id => after.cases.some(c => c.caseId === id && c.status === 'passed');
  const regression = before.cases.some(c => c.status === 'passed' && !passed(c.caseId));
  const outcomes = rootIds.map(rootId => {
    const ids = rootValidationCases(h, records, rootId);
    const improved = changed && before.cases.some(c => ids.includes(c.caseId) && c.status === 'failed' && passed(c.caseId));
    return { rootId, regression, resolved: ids.every(passed), gain: improved ? {
      type: 'fixed_confirmed_error', observed: true, evidence: [before.evidenceId, after.evidenceId] } : null };
  });
  checked(budget.completeRepairValidation({ ...key, batchId, outcomes, validationRef: after.evidenceId }));
  checked(findings.completeRepairBatchValidation({ ...key, batchId, validation: { evidenceId: after.evidenceId } }));
  h.batch = null;
}

function validate(ctx) {
  const { h, key } = ctx;
  const result = runValidation(key);
  if (!result.ok || result.snapshotId !== h.snapshotId || result.contractHash !== h.contractHash ||
    !result.evidence.caseResults.every(observedValidationCase)) {
    h.failure = result.errorCode || 'Incomplete or stale validation';
    if (h.batch) checked(findings.markRepairBatchInterrupted({ ...key, batchId: h.batch.batchId, reason: h.failure }));
    return;
  }
  const after = summarize(result.evidence);
  if (h.batch) {
    h.settling = after;
    ctx.save();
  }
  adoptValidation(ctx, after);
}

function adoptValidation(ctx, after) {
  const { h } = ctx;
  if (h.batch) settle(ctx, after);
  delete h.settling;
  h.failure = null;
  h.validation = after;
  h.phase = h.reports.length ? 'verified' : 'baseline';
  h.history.push({ type: 'validation', ...after });
}

function append(ctx) {
  const { h, key } = ctx;
  const { cases, rootId } = h.intent;
  const additions = normalizeCases(cases.map(({ requirementId, ...c }) => c));
  const { contract } = checked(loadLatestContract(key));
  let replay;
  if (contract.contractHash === h.contractHash) {
    const result = appendAcceptanceCases({ ...key, newCases: additions });
    if (!result.ok) {
      h.intent = null;
      ctx.save();
      checked(result);
    }
    replay = result.replayEvidence;
  } else {
    requireThat(contract.parentHash === h.contractHash &&
      isDeepStrictEqual(contract.cases, normalizeCases([...h.plan.cases, ...additions])),
      'Unexpected contract during append recovery');
    replay = checked(runValidation(key)).evidence;
  }
  requireThat(replay.snapshotId === h.snapshotId && additions.every(c => replay.caseResults.some(r =>
    r.caseId === c.id && r.status === 'failed' && observedValidationCase(r))), 'Missing before-fix evidence');
  h.plan.cases.push(...additions);
  h.plan.coverage.push(...cases.map(c => c.requirementId));
  h.contractHash = replay.contractHash;
  h.history.push({ type: 'append', rootId, snapshotId: h.snapshotId, caseIds: additions.map(c => c.id) });
  h.intent = null;
  h.exemption = null;
  adoptValidation(ctx, summarize(replay));
}

function confirmed(records, ids) {
  return ids.map(id => {
    const root = records.roots[id];
    requireThat(root?.status === 'confirmed' && !root.mergedInto, 'Only confirmed active roots can be repaired');
    const item = root.findings.map(fid => records.findings[fid]).findLast(f => f?.status === 'confirmed');
    requireThat(item, 'Missing confirmed evidence');
    const { title, trigger, actual, expected, impact } = item;
    return { rootId: id, title, trigger, actual, expected, impact };
  });
}

function request(ctx, action) {
  const { task, h, diff, records, budget: ledger } = ctx;
  const { type, alternateEvidence } = action;
  const write = type === 'repair' || type === 'implement';
  const role = write ? 'implementer' : 'auditor';
  const selection = Object.hasOwn(action, 'selection') ? workerSelection(role, action.selection) : task.roles[role];
  const requestId = newId('req'), snapshotId = h.snapshotId;
  const kind = write ? type : type === 'review' ? 'design_review' : ledger.remaining.normalAudits ? 'normal' : 'final';
  const prompt = { requestId, snapshotId, kind, goal: task.goal, requirements: task.acceptance.items,
    instruction: write ? 'Implement only the assigned work within write scope. Do not delegate or start other workers.' :
      'Independently inspect all requirements, cumulative changes and affected paths. Read only; do not delegate or start other workers. For design_review reassess assumptions and propose simplification.',
    reportTemplate: { schemaVersion: 1, kind: 'bridge_report', requestId, snapshotId, role,
      status: 'completed', summary: 'describe results', findings: [] },
    output: 'Return <<<AGENT_BRIDGE_REPORT_BEGIN>>>, then one JSON object using reportTemplate, then <<<AGENT_BRIDGE_REPORT_END>>>. Keep requestId, snapshotId and role unchanged. Use blocked or failed if incomplete. Each finding needs unique id, severity, summary, expected behavior, basis, trigger, actual result, impact and evidence.' };
  if (type === 'review' || kind === 'final') {
    requireThat(text(action.reason), 'Review objective required');
    prompt.objective = action.reason;
  }
  if (!write) {
    prompt.baseline = { snapshotId: task.baseline.baselineSnapshotId, head: task.repo.headCommit,
      reconstruction: 'Reverse cumulativeDiff against current files to recover the original scoped working copy. Compare previousDiff against cumulativeDiff for this round.' };
    prompt.cumulativeDiff = readFileSync(diff.patchPath, 'utf8');
    prompt.previousDiff = h.previousDiff ?? '';
    prompt.currentChanges = diff.changedFiles;
    prompt.verification = h.validation;
    if (type === 'review') prompt.defects = confirmed(records, Object.values(records.roots)
      .filter(r => !r.mergedInto && r.status === 'confirmed').map(r => r.rootId));
  } else prompt.write = task.scope.writePaths;
  let batch;
  if (type === 'repair') {
    requireThat(Array.isArray(action.rootIds) && action.rootIds.length, 'Missing repair roots');
    const rootIds = [...new Set(action.rootIds)];
    prompt.defects = confirmed(records, rootIds);
    batch = { batchId: requestId, rootIds, alternateEvidence };
    for (const id of rootIds) {
      const account = ledger.state.roots[id];
      requireThat(!account?.locked && !account?.alternate.used, 'Root locked');
      if (account?.localAttempts >= ledger.state.limits.maxFixAttemptsPerRootCause) {
        const proof = alternateEvidence?.[id] ?? alternateEvidence;
        requireThat(h.reports.some(r => r.kind === 'design_review' && r.valid) &&
          ['oldAssumption', 'replacement', 'deletedLogic', 'validation'].every(k => text(proof?.[k])), 'Alternate design required');
        (prompt.replacements ??= {})[id] = proof.replacement;
      }
    }
  }
  return { type, kind, batch, selection, reason: action.reason, params: { role, requestId, snapshotId, cwd: task.replicaDir,
    read: task.scope.readPaths, write: write ? task.scope.writePaths : [], prompt: JSON.stringify(prompt) } };
}

function reserveHostRecovery(ctx, { classification, reason }, audit) {
  if (classification !== 'communication_error' ||
      !['create_outcome_unknown', 'request_busy', 'owned_close_pending'].includes(reason)) return null;
  const { h, key } = ctx;
  if (audit) {
    const recovery = budget.recordAuditCommunicationFailure({
      ...key, requestId: h.intent.params.requestId, reason,
    });
    if (recovery.errorCode === 'COMMUNICATION_RECOVERY_EXHAUSTED') return 'exhausted';
    checked(recovery);
  } else {
    const used = h.intent.communicationRecoveries ?? 0;
    if (used >= ctx.budget.state.limits.maxCommunicationRecoveries) return 'exhausted';
    h.intent.communicationRecoveries = used + 1;
  }
  h.intent.recoveryReason = reason;
  return 'reserved';
}

async function dispatch(ctx) {
  const { h, key, task, persistence, transport } = ctx;
  const { params, batch, kind, reason } = h.intent;
  const { requestId, role, snapshotId } = params;
  const audit = role === 'auditor';
  const previous = persistence.read().requests[requestId];
  const blocker = workerReplayBlocker(ctx, previous);
  requireThat(!blocker, blocker);
  if (audit) {
    checked(budget.reserveAudit({ ...key, requestId, kind, reason }));
    checked(budget.claimAuditDispatch({ ...key, requestId }));
  } else if (batch) {
    // Claim the batch locally. Only Bridge owns external delivery and replay.
    checked(await budget.dispatchRepair({ ...key, ...batch }));
    checked(findings.beginRepairBatch({ ...key, ...batch, snapshotBefore: snapshotId }));
    h.batch = batch;
    ctx.save();
  }
  const bridgeBin = h.plan.bridgeBin ?? resolveBridgeBin();
  const cli = transport ?? createCliTransport({ bin: bridgeBin });
  const bridge = createBridgeController({ persistence,
    config: { roles: { ...task.roles, [role]: h.intent.selection ?? task.roles[role] } }, transport: async (...args) => {
    // Bridge has persisted its logical request before the first external command.
    if (!h.intent.started) { h.intent.started = true; ctx.save(); }
    const raw = await (typeof cli === 'function' ? cli(...args) : cli.run(...args));
    if (raw?.signal || (typeof raw?.status === 'number' && raw.status !== 0)) throw Error('Bridge CLI failed');
    return raw;
  } });
  const result = await bridge.executeRequest(params);
  let recovery = reserveHostRecovery(ctx, result, audit);
  if (recovery === 'reserved') return;
  if (!result.closed && (result.ok || result.sessionId)) {
    const close = await bridge.closeOwnedSession(requestId);
    result.closed = close.closed || close.alreadyClosed || false;
    if (!result.closed && !['not_owned', 'owner_mismatch', 'session_mismatch'].includes(close.reason)) {
      recovery = reserveHostRecovery(ctx, { classification: 'communication_error', reason: 'owned_close_pending' }, audit);
      if (recovery === 'reserved') return;
    }
  }
  const record = persistence.read().requests[requestId];
  const diff = checkSource(checked(exportTaskDiff(key)));
  const parsed = result.report?.parsed;
  const valid = Boolean(result.ok && result.closed && parsed?.status === 'completed' && diff.safeToApply &&
    (!audit || diff.snapshotId === snapshotId) && new Set(parsed.findings.map(f => f.id)).size === parsed.findings.length);
  if (audit) checked(budget.completeAudit({ ...key, requestId, valid, reportRef: requestId }));
  h.reports.push({ requestId, role, kind, snapshotId, after: diff.snapshotId, valid, contractHash: h.contractHash,
    verification: h.validation.evidenceId, verificationVerdict: h.validation.verdict, launch: dispatchProvenance(record),
    execution: { status: result.status ?? null, classification: result.classification ?? null,
      reason: result.reason ?? null, workerExited: record?.workerExited === true },
    reportStatus: parsed?.status ?? null,
    bridgeBin, failureDetail: result.detail, sessionId: record?.sessionId, closed: result.closed,
    items: valid && audit ? parsed.findings.map(({ id, severity, summary }) => ({ id, severity, summary })) : [] });
  h.intent = null;
  h.snapshotId = diff.snapshotId;
  h.exemption = null;
  if (!valid) {
    h.phase = 'blocked';
    h.failure = recovery === 'exhausted' ? 'communication_recovery_exhausted' :
      result.reason || result.classification || 'Worker incomplete or unsafe diff';
    if (batch) checked(findings.markRepairBatchInterrupted({ ...key, batchId: batch.batchId, reason: h.failure }));
  } else if (audit) h.phase = 'adjudication';
  else {
    h.phase = 'validation';
    ctx.save();
    validate(ctx);
  }
}

async function advance(ctx, action) {
  const { key, h, diff, records } = ctx;
  requireThat(action && action.phase === h.phase && action.snapshotId === diff.snapshotId && action.revision === h.revision,
    'Stale phase, revision or snapshot');
  requireThat(actions(ctx).includes(action.type), 'Action unavailable');
  requireThat(!Object.hasOwn(action, 'selection') || ['implement', 'audit', 'review', 'repair'].includes(action.type),
    'A worker selection is allowed only for a fresh dispatch');
  if (action.type === 'recover' && h.phase === 'freeze') return freeze(ctx);
  if (action.type === 'validate') return h.settling ? adoptValidation(ctx, h.settling) : validate(ctx);
  if (action.type === 'finish') {
    requireThat(text(action.reason), 'Final assessment required');
    checkConflict(action.conflict);
    const canValidate = h.phase !== 'blocked' && h.phase !== 'freeze' && !h.intent && !h.batch && !ctx.proofMissing &&
      diff.safeToApply && diff.snapshotId === h.snapshotId;
    if (canValidate) validate(ctx);
    h.finish = { ...action, validated: canValidate && !h.failure && h.validation?.verdict === 'PASSED' };
    h.phase = 'terminal';
    return;
  }
  if (action.type === 'exempt') {
    requireThat(action.behaviorUnchanged === true && text(action.reason), 'Explicit behavior judgment required');
    requireThat(Array.isArray(action.changes) && canExempt(diff, action.changes), 'Classify every changed file; behavioral changes require audit');
    requireThat(validationPassed(ctx), 'Current validation pass required for exemption');
    h.exemption = { behaviorUnchanged: true, reason: action.reason, changes: action.changes, snapshotId: diff.snapshotId };
    return;
  }
  if (!h.intent) {
    if (action.type === 'append') {
      const root = records.roots[action.rootId];
      requireThat(root?.status === 'confirmed' && !root.mergedInto && action.cases?.length &&
        action.cases.every(c => root.requirementIds.includes(c.requirementId)), 'Confirmed root and matching cases required');
      normalizeCases(action.cases.map(({ requirementId, ...c }) => c));
      h.intent = action;
    } else if (action.type === 'merge') {
      const { sourceRootId, targetRootId, reason } = action;
      requireThat(text(reason) && sourceRootId !== targetRootId && [sourceRootId, targetRootId].every(id =>
        records.roots[id]?.rootId && !records.roots[id].mergedInto), 'Invalid merge');
      requireThat(records.roots[sourceRootId].status !== 'confirmed' || records.roots[targetRootId].status !== 'pending',
        'Merge into the confirmed root');
      h.intent = action;
    } else if (action.type === 'decide') {
      h.intent = { ...action, finding: validateDecision(ctx, action) };
    } else {
      h.intent = request(ctx, action);
      if (h.intent.params.role === 'implementer') h.previousDiff = readFileSync(diff.patchPath, 'utf8');
    }
    ctx.save();
  }
  const intent = h.intent;
  if (intent.type === 'append') return append(ctx);
  if (intent.type === 'merge') reconcileMerge(key, intent);
  else if (intent.type === 'decide') checked(findings.recordFinding({ ...key, finding: intent.finding }));
  else return dispatch(ctx);
  h.history.push(intent);
  h.intent = null;
}

function missingReports(h, persistence, ledger) {
  const { requests } = persistence.read();
  return h.reports.some(report => {
    if (!report.valid) return false;
    const r = requests[report.requestId];
    const cli = report.launch?.cli;
    if (!r?.adopted || !r.closed || r.model !== (cli?.modelSelector ?? report.model) ||
      r.reasoning !== (cli ? cli.reasoningFromSelector : report.reasoning) ||
      (report.role === 'auditor' && ledger.state.audits.requests[report.requestId]?.status !== 'completed')) return true;
    try {
      const parsed = parseStructuredReport(r.reportRaw, report);
      return parsed.status !== 'completed' || !isDeepStrictEqual(parsed, r.report.parsed);
    } catch { return true; }
  });
}

function view(ctx, command) {
  const { key, h, diff, persistence, records, budget: ledger } = ctx;
  return { ok: true, command, taskId: key.taskId, goal: ctx.task.goal, phase: h.phase, revision: h.revision,
    bridgeBin: h.plan.bridgeBin, assessment: h.finish?.reason, changedFiles: diff.changedFiles,
    snapshotId: diff.snapshotId, baselineSnapshotId: diff.baselineSnapshotId, allowedActions: actions(ctx),
    evidenceRefs: { ...diff.evidenceRefs, host: ctx.file, reports: persistence.stateFile,
      validation: join(persistence.taskDir, 'validation', 'evidence'),
      findings: join(persistence.taskDir, 'findings.json'), budget: join(persistence.taskDir, 'budget.json') },
    activeRequestId: h.intent?.params?.requestId, validation: h.validation,
    failure: h.failure ?? h.intent?.recoveryReason, proofMissing: ctx.proofMissing,
    reports: h.reports, pendingItems: pendingItems(h), remaining: ledger.remaining, roots: Object.values(records.roots)
      .map(({ rootId, title, status, mergedInto }) => ({ rootId, title, status, mergedInto, caseIds: rootValidationCases(h, records, rootId) })),
    conflicts: diff.conflicts, outOfScopeChanges: diff.outOfScopeChanges, exemption: h.exemption,
    ...(command === 'report' || h.phase === 'terminal' ? outcome(ctx) : {}) };
}

export async function hostCommand(opts, transport) {
  const { command, stateDir = resolveDefaultStateDir() } = opts;
  const initial = command === 'create' ? createManaged({ ...opts, stateDir }) : showTask({ ...opts, stateDir });
  if (!initial.ok) return initial;
  if (!initial.task.managed) {
    requireThat(command === 'show', 'Unmanaged baseline task');
    return initial;
  }
  const { taskId, task } = initial;
  const key = { stateDir, taskId };
  const release = acquireLock(join(stateDir, 'locks', `host-${taskId}.lock`), { staleMs: 1000 });
  try {
    const persistence = createTaskBridgePersistence(key);
    const file = join(persistence.taskDir, 'host.json');
    const h = checked(readManagedHost(persistence.taskDir, taskId)).data;
    const save = () => { h.revision++; h.updatedAt = new Date().toISOString(); writeJsonAtomic(file, h); };
    const refresh = () => {
      const ledger = ledgers(key);
      const proofMissing = missingReports(h, persistence, ledger.budget);
      return { ...ledger, proofMissing, diff: checkSource(checked(exportTaskDiff(key))) };
    };
    const ctx = { h, key, task, file, persistence, save, transport, ...refresh() };
    if (h.phase !== 'freeze' && h.contractHash) {
      requireThat(existsSync(join(persistence.taskDir, 'budget.json')) &&
        (!h.history.some(a => a.type === 'decide') || existsSync(join(persistence.taskDir, 'findings.json'))), 'Missing ledger');
      if (command === 'continue' && opts.action?.type !== 'finish' && h.intent?.type !== 'append') {
        requireThat(checked(loadLatestContract(key)).contract.contractHash === h.contractHash, 'Contract changed');
      }
    }
    if (h.intent?.type === 'merge') {
      reconcileMerge(key, h.intent);
      h.history.push(h.intent);
      h.intent = null;
      save();
      Object.assign(ctx, ledgers(key));
      // Reconciliation consumed the old revision. Never dispatch a second action implicitly.
      return view(ctx, command);
    }
    if (command === 'create' && h.phase === 'freeze') freeze(ctx);
    else if (command === 'continue') await advance(ctx, opts.action);
    else return view(ctx, command);
    save();
    return view({ ...ctx, ...refresh() }, command);
  } finally { release(); }
}
