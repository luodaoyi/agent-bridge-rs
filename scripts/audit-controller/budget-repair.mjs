import {
  clone,
  loadRecordState,
  nowIso,
  resultError,
  saveRecordState,
  uniqStrings,
  withTaskLock,
} from './record-store.mjs';
import {
  TERMINAL_REQUEST_STATUSES,
  alternateEvidenceFor,
  classifyGain,
  createBudgetState,
  ensureRoot,
  getBudgetFile,
  hasContent,
  isBudgetState,
  resolveRootId,
  validateAlternateEvidence,
} from './budget-state.mjs';

export async function dispatchRepair({
  stateDir,
  taskId,
  batchId,
  rootIds = [],
  description = '',
  alternateEvidence = null,
  dispatch = null,
  now = null,
}) {
  if (!hasContent(batchId)) return resultError('BATCH_ID_REQUIRED');
  const rawRootIds = uniqStrings(rootIds);
  if (rawRootIds.length === 0) return resultError('ROOT_IDS_REQUIRED');
  const reservation = withTaskLock(stateDir, taskId, () => {
    const filePath = getBudgetFile(stateDir, taskId);
    const read = loadRecordState(filePath, {
      validator: isBudgetState,
      create: () => createBudgetState(taskId),
    });
    if (!read.ok) return read;
    const state = read.state;
    const at = nowIso(now);
    const existing = state.batches[batchId];
    if (existing) {
      if (existing.dispatchedAt) {
        return { ok: true, reused: true, shouldDispatch: false, batch: clone(existing) };
      }
      existing.dispatchedAt = at;
      existing.updatedAt = at;
      state.updatedAt = at;
      saveRecordState(filePath, state, isBudgetState);
      return { ok: true, reused: true, shouldDispatch: true, batch: clone(existing) };
    }
    const rootIdsResolved = uniqStrings(rawRootIds.map((id) => resolveRootId(state, id)));
    const pending = Object.values(state.batches).filter(
      (b) =>
        b.status === 'pending_validation' &&
        b.rootIds.some((id) => rootIdsResolved.includes(resolveRootId(state, id)))
    );
    if (pending.length > 0) {
      return resultError('PENDING_VALIDATION', {
        blockingBatches: pending.map((b) => b.batchId),
      });
    }
    if (state.audits.usedTotal >= state.limits.maxTotalAudits) {
      return resultError('NO_AUDIT_BUDGET', {
        usedTotal: state.audits.usedTotal,
        maxTotalAudits: state.limits.maxTotalAudits,
      });
    }
    const review = state.audits.designReview;
    const reviewResult = state.audits.requests[review.requestId];
    const reviewCompleted = reviewResult?.status === 'completed' && reviewResult.result?.valid === true;
    const alternateByRoot = {};
    for (const rootId of rootIdsResolved) {
      const account = ensureRoot(state, rootId, at);
      const needsAlternate = account.localAttempts >= state.limits.maxFixAttemptsPerRootCause;
      if (account.locked) {
        return resultError('ROOT_LOCKED', { rootId, reason: account.lockReason });
      }
      if (needsAlternate) {
        if (!reviewCompleted) {
          return review.required
            ? resultError('DESIGN_REVIEW_REQUIRED', { rootId })
            : resultError('FIX_ATTEMPT_LIMIT', { rootId, localAttempts: account.localAttempts });
        }
        if (account.alternate.used || account.alternate.failed) {
          return resultError('ALTERNATE_ALREADY_USED', { rootId });
        }
        const evidence = alternateEvidenceFor(alternateEvidence, rootId);
        const validated = validateAlternateEvidence(evidence);
        if (!validated.ok) {
          return resultError('ALTERNATE_EVIDENCE_REQUIRED', {
            rootId,
            missing: validated.missing,
          });
        }
        alternateByRoot[rootId] = evidence;
      } else if (review.required && !reviewCompleted) {
        return resultError('DESIGN_REVIEW_REQUIRED', { rootId });
      }
    }
    const alternateRoots = Object.keys(alternateByRoot);
    for (const rootId of alternateRoots) {
      const account = ensureRoot(state, rootId, at);
      account.alternate.used = true;
      account.alternate.batchId = batchId;
      account.alternate.evidence = clone(alternateByRoot[rootId]);
      account.updatedAt = at;
    }
    const batch = {
      batchId,
      rootIds: rootIdsResolved,
      alternateRoots,
      description: hasContent(description) ? String(description).trim() : '',
      status: 'pending_validation',
      interrupted: false,
      interruptedReason: null,
      createdAt: at,
      dispatchedAt: at,
      validatedAt: null,
      validation: null,
      updatedAt: at,
    };
    state.batches[batchId] = batch;
    state.updatedAt = at;
    saveRecordState(filePath, state, isBudgetState);
    return { ok: true, reused: false, shouldDispatch: true, batch: clone(batch) };
  });

  if (!reservation.ok) return reservation;
  if (!reservation.shouldDispatch) {
    return {
      ok: true,
      dispatched: false,
      reused: true,
      batch: reservation.batch,
    };
  }

  const markInterrupted = (reason) =>
    withTaskLock(stateDir, taskId, () => {
      const filePath = getBudgetFile(stateDir, taskId);
      const read = loadRecordState(filePath, {
        validator: isBudgetState,
        create: () => createBudgetState(taskId),
      });
      if (!read.ok) return read;
      const state = read.state;
      const batch = state.batches[batchId];
      if (!batch || batch.status === 'validated') return { ok: true, batch: clone(batch) };
      const at = nowIso(now);
      batch.interrupted = true;
      batch.interruptedReason = reason || 'interrupted';
      batch.updatedAt = at;
      state.updatedAt = at;
      saveRecordState(filePath, state, isBudgetState);
      return { ok: true, batch: clone(batch) };
    });

  let dispatchResult = null;
  try {
    if (typeof dispatch === 'function') {
      dispatchResult = await dispatch(clone(reservation.batch));
    }
  } catch (error) {
    const marked = markInterrupted(`dispatch_error: ${error.message}`);
    return {
      ok: false,
      errorCode: 'DISPATCH_INTERRUPTED',
      dispatched: true,
      batch: marked.batch || reservation.batch,
      error: error.message,
    };
  }
  if (dispatchResult && dispatchResult.interrupted === true) {
    const marked = markInterrupted(dispatchResult.reason || 'callback_interrupted');
    return {
      ok: false,
      errorCode: 'DISPATCH_INTERRUPTED',
      dispatched: true,
      batch: marked.batch || reservation.batch,
    };
  }
  return {
    ok: true,
    dispatched: true,
    reused: reservation.reused,
    batch: reservation.batch,
    dispatchResult,
  };
}

export function completeRepairValidation({
  stateDir,
  taskId,
  batchId,
  outcomes = [],
  validationRef = null,
  now = null,
}) {
  return withTaskLock(stateDir, taskId, () => {
    const filePath = getBudgetFile(stateDir, taskId);
    const read = loadRecordState(filePath, {
      validator: isBudgetState,
      create: () => createBudgetState(taskId),
    });
    if (!read.ok) return read;
    const state = read.state;
    const batch = state.batches[batchId];
    if (!batch) return resultError('BATCH_NOT_FOUND', { batchId });
    if (batch.status === 'validated') {
      return { ok: true, adopted: false, reused: true, batch: clone(batch) };
    }
    const byRoot = new Map();
    for (const raw of Array.isArray(outcomes) ? outcomes : []) {
      const rootId = resolveRootId(state, raw.rootId);
      if (!byRoot.has(rootId)) byRoot.set(rootId, raw);
    }
    for (const rootId of batch.rootIds) {
      if (!byRoot.has(rootId)) {
        return resultError('MISSING_ROOT_OUTCOME', { rootId, batchId });
      }
    }
    const at = nowIso(now);
    const normalizedOutcomes = [];
    for (const rootId of batch.rootIds) {
      const outcome = byRoot.get(rootId);
      const account = ensureRoot(state, rootId, at);
      if (!account.validatedBatchIds.includes(batchId)) {
        account.validatedBatchIds.push(batchId);
      }
      account.localAttempts = account.validatedBatchIds.length;
      const classified = classifyGain(outcome.gain);
      const regression = outcome.regression === true;
      const effectiveGain = classified.gain && !regression;
      if (effectiveGain) {
        account.consecutiveNoGain = 0;
        account.gains.push({
          batchId,
          type: classified.type,
          evidence: classified.evidence,
          at,
        });
      } else {
        account.consecutiveNoGain += 1;
        account.noGainHistory.push({
          batchId,
          reason: regression ? 'confirmed_regression' : classified.reason,
          at,
        });
      }
      if (regression) {
        account.regressions.push({
          batchId,
          reason: String(outcome.regressionReason || 'confirmed_regression'),
          evidence: outcome.regressionEvidence ? clone(outcome.regressionEvidence) : null,
          at,
        });
      }
      const isAlternate = (batch.alternateRoots || []).includes(rootId);
      if (
        isAlternate &&
        (regression || !effectiveGain || outcome.resolved === false)
      ) {
        account.locked = true;
        account.lockReason = `alternate_design_failed:${batchId}`;
        account.alternate.failed = true;
      }
      account.updatedAt = at;
      normalizedOutcomes.push({
        rootId,
        gain: effectiveGain,
        gainType: classified.type,
        gainReason: classified.reason,
        regression,
        resolved: outcome.resolved === true,
      });
    }
    const netGain = normalizedOutcomes.some(({ gain }) => gain) &&
      !normalizedOutcomes.some(({ regression }) => regression);
    state.consecutiveNoGainBatches = netGain ? 0 : (state.consecutiveNoGainBatches ?? 0) + 1;
    const review = state.audits.designReview;
    if (state.consecutiveNoGainBatches >= state.limits.maxNoGainBatches &&
        !review.used && !review.required) {
      review.required = true;
      review.triggerReason = 'consecutive_no_gain_batches';
      review.triggeredAt = at;
    }
    batch.status = 'validated';
    batch.validatedAt = at;
    batch.validation = {
      validationRef: validationRef || null,
      outcomes: normalizedOutcomes,
    };
    batch.updatedAt = at;
    state.updatedAt = at;
    saveRecordState(filePath, state, isBudgetState);
    return {
      ok: true,
      adopted: true,
      reused: false,
      batch: clone(batch),
      roots: Object.fromEntries(
        batch.rootIds.map((id) => [id, clone(state.roots[id])])
      ),
    };
  });
}

export function mergeRootAccounts({
  stateDir,
  taskId,
  sourceRootId,
  targetRootId,
  now = null,
}) {
  return withTaskLock(stateDir, taskId, () => {
    const filePath = getBudgetFile(stateDir, taskId);
    const read = loadRecordState(filePath, {
      validator: isBudgetState,
      create: () => createBudgetState(taskId),
    });
    if (!read.ok) return read;
    const state = read.state;
    const at = nowIso(now);
    const targetId = resolveRootId(state, targetRootId);
    const sourceResolved = resolveRootId(state, sourceRootId);
    const target = state.roots[targetId];
    const source = state.roots[sourceResolved];
    if (!target) return resultError('ROOT_NOT_FOUND', { rootId: targetRootId });
    if (!source) return resultError('ROOT_NOT_FOUND', { rootId: sourceRootId });
    if (targetId === sourceResolved) return resultError('SAME_ROOT');
    const batchIds = uniqStrings([
      ...target.validatedBatchIds,
      ...source.validatedBatchIds,
    ]);
    target.validatedBatchIds = batchIds;
    target.localAttempts = batchIds.length;
    target.consecutiveNoGain = Math.max(target.consecutiveNoGain, source.consecutiveNoGain);
    target.locked = target.locked || source.locked;
    if (!target.lockReason) target.lockReason = source.lockReason || null;
    for (const key of ['gains', 'noGainHistory', 'regressions']) {
      const seen = new Set(target[key].map((entry) => entry.batchId));
      target[key].push(...source[key].filter((entry) => !seen.has(entry.batchId)));
    }
    target.alternate = {
      used: target.alternate.used || source.alternate.used,
      failed: target.alternate.failed || source.alternate.failed,
      batchId: target.alternate.batchId || source.alternate.batchId,
      evidence: target.alternate.evidence || source.alternate.evidence,
    };
    for (const batch of Object.values(state.batches)) {
      if (batch.rootIds.includes(sourceResolved)) {
        batch.rootIds = uniqStrings(
          batch.rootIds.map((id) => (id === sourceResolved ? targetId : id))
        );
        batch.updatedAt = at;
      }
      if ((batch.alternateRoots || []).includes(sourceResolved)) {
        batch.alternateRoots = uniqStrings(
          batch.alternateRoots.map((id) => (id === sourceResolved ? targetId : id))
        );
      }
    }
    target.updatedAt = at;
    state.mergedRoots[sourceResolved] = targetId;
    delete state.roots[sourceResolved];
    state.updatedAt = at;
    saveRecordState(filePath, state, isBudgetState);
    return {
      ok: true,
      targetRootId: targetId,
      sourceRootId: sourceResolved,
      target: clone(target),
      dedupedBatchIds: clone(batchIds),
    };
  });
}

export function deriveTerminalStatus({
  confirmedDefects = [],
  openUnresolved = [],
  verificationGaps = [],
  userConflict = null,
} = {}) {
  if (userConflict) {
    return {
      status: 'NEEDS_DECISION',
      reason: String(userConflict),
      blockers: [...confirmedDefects, ...openUnresolved, ...verificationGaps],
    };
  }
  if (confirmedDefects.length > 0 || openUnresolved.length > 0) {
    return {
      status: 'UNRESOLVED',
      reason: 'confirmed defects or unresolved items remain',
      blockers: [...confirmedDefects, ...openUnresolved],
    };
  }
  if (verificationGaps.length > 0) {
    return {
      status: 'INCOMPLETE',
      reason: 'required verification is incomplete',
      blockers: [...verificationGaps],
    };
  }
  return { status: 'PASSED', reason: 'all required checks passed', blockers: [] };
}
