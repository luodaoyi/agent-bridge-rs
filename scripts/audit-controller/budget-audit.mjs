import {
  clone,
  loadRecordState,
  nowIso,
  resultError,
  saveRecordState,
  withTaskLock,
} from './record-store.mjs';
import {
  REQUEST_KINDS,
  TERMINAL_REQUEST_STATUSES,
  createBudgetState,
  getBudgetFile,
  hasContent,
  isBudgetState,
  normalizeUnresolved,
  readBudget,
  resolveRootId,
  requestedBudgetError,
} from './budget-state.mjs';

export function initBudget({ stateDir, taskId, limits = {}, now = null }) {
  return withTaskLock(stateDir, taskId, () => {
    const filePath = getBudgetFile(stateDir, taskId);
    const read = loadRecordState(filePath, {
      validator: isBudgetState,
      create: () => createBudgetState(taskId, limits),
    });
    if (!read.ok) return read;
    const state = read.state;
    if (!read.created) return { ok: true, reused: true, state: clone(state) };
    state.updatedAt = nowIso(now);
    saveRecordState(filePath, state, isBudgetState);
    return { ok: true, reused: false, state: clone(state) };
  });
}

export function getBudgetStatus({ stateDir, taskId }) {
  const read = readBudget(stateDir, taskId);
  if (!read.ok) return read;
  const state = read.state;
  return {
    ok: true,
    state: clone(state),
    remaining: {
      normalAudits: Math.max(0, state.limits.maxNormalAudits - state.audits.usedNormal),
      totalAudits: Math.max(0, state.limits.maxTotalAudits - state.audits.usedTotal),
      designReviews: Math.max(
        0,
        state.limits.maxDesignReviews - state.audits.usedDesignReviews
      ),
    },
    designReviewRequired: state.audits.designReview.required,
    unresolved: clone(state.unresolved),
  };
}

export function reserveAudit({
  stateDir,
  taskId,
  requestId,
  kind = 'normal',
  reason = '',
  early = false,
  now = null,
}) {
  if (!hasContent(requestId)) return resultError('REQUEST_ID_REQUIRED');
  if (!REQUEST_KINDS.has(kind)) return resultError('INVALID_AUDIT_KIND');
  return withTaskLock(stateDir, taskId, () => {
    const filePath = getBudgetFile(stateDir, taskId);
    const read = loadRecordState(filePath, {
      validator: isBudgetState,
      create: () => createBudgetState(taskId),
    });
    if (!read.ok) return read;
    const state = read.state;
    const existing = state.audits.requests[requestId];
    if (existing) {
      return { ok: true, reused: true, reserved: false, request: clone(existing) };
    }
    const budgetError = requestedBudgetError(state, kind);
    if (budgetError) return budgetError;
    const at = nowIso(now);
    const request = {
      requestId,
      kind,
      reason: String(reason || ''),
      status: 'reserved',
      reservedAt: at,
      dispatchedAt: null,
      completedAt: null,
      recoveryAttempts: 0,
      communicationErrors: [],
      result: null,
    };
    state.audits.requests[requestId] = request;
    state.audits.order.push(requestId);
    state.audits.usedTotal += 1;
    if (kind === 'normal') state.audits.usedNormal += 1;
    if (kind === 'design_review') {
      state.audits.usedDesignReviews += 1;
      state.audits.designReview.used = true;
      state.audits.designReview.required = true;
      state.audits.designReview.early = early === true || state.audits.designReview.early === true;
      state.audits.designReview.requestId = requestId;
      state.audits.designReview.triggerReason ??= String(reason || '');
      state.audits.designReview.triggeredAt ??= at;
    }
    state.updatedAt = at;
    saveRecordState(filePath, state, isBudgetState);
    return { ok: true, reused: false, reserved: true, request: clone(request) };
  });
}

export function claimAuditDispatch({ stateDir, taskId, requestId, now = null }) {
  return withTaskLock(stateDir, taskId, () => {
    const filePath = getBudgetFile(stateDir, taskId);
    const read = loadRecordState(filePath, {
      validator: isBudgetState,
      create: () => createBudgetState(taskId),
    });
    if (!read.ok) return read;
    const state = read.state;
    const request = state.audits.requests[requestId];
    if (!request) return resultError('REQUEST_NOT_FOUND', { requestId });
    if (TERMINAL_REQUEST_STATUSES.has(request.status)) {
      return { ok: true, shouldDispatch: false, request: clone(request) };
    }
    if (request.dispatchedAt) {
      return { ok: true, shouldDispatch: false, request: clone(request) };
    }
    if (request.kind === 'normal' && state.audits.designReview.required) {
      return resultError('DESIGN_REVIEW_REQUIRED');
    }
    const at = nowIso(now);
    request.dispatchedAt = at;
    state.updatedAt = at;
    saveRecordState(filePath, state, isBudgetState);
    return { ok: true, shouldDispatch: true, request: clone(request) };
  });
}

export async function dispatchAudit({
  stateDir,
  taskId,
  requestId,
  kind = 'normal',
  reason = '',
  early = false,
  dispatch = null,
  now = null,
}) {
  const reserved = reserveAudit({ stateDir, taskId, requestId, kind, reason, early, now });
  if (!reserved.ok) return reserved;
  const claim = claimAuditDispatch({ stateDir, taskId, requestId, now });
  if (!claim.ok) return claim;
  if (!claim.shouldDispatch) {
    return { ok: true, dispatched: false, reused: true, request: claim.request };
  }
  let dispatchResult = null;
  if (typeof dispatch === 'function') {
    try {
      dispatchResult = await dispatch(clone(claim.request));
    } catch (error) {
      const failed = recordAuditCommunicationFailure({
        stateDir,
        taskId,
        requestId,
        reason: `dispatch_error: ${error.message}`,
        now,
      });
      return {
        ok: false,
        errorCode: 'DISPATCH_ERROR',
        dispatched: true,
        request: failed.request || claim.request,
        error: error.message,
      };
    }
  }
  return { ok: true, dispatched: true, reused: false, request: claim.request, dispatchResult };
}

export function recordAuditCommunicationFailure({
  stateDir,
  taskId,
  requestId,
  reason = '',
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
    const request = state.audits.requests[requestId];
    if (!request) return resultError('REQUEST_NOT_FOUND', { requestId });
    if (TERMINAL_REQUEST_STATUSES.has(request.status)) {
      return resultError('REQUEST_ALREADY_TERMINAL', {
        requestId,
        status: request.status,
      });
    }
    const at = nowIso(now);
    request.communicationErrors.push({ reason: String(reason || 'communication_error'), at });
    if (request.recoveryAttempts < state.limits.maxCommunicationRecoveries) {
      request.recoveryAttempts += 1;
      state.updatedAt = at;
      saveRecordState(filePath, state, isBudgetState);
      return {
        ok: true,
        retryable: true,
        recoveryAttempts: request.recoveryAttempts,
        maxCommunicationRecoveries: state.limits.maxCommunicationRecoveries,
        request: clone(request),
      };
    }
    request.status = 'recovery_exhausted';
    request.completedAt = at;
    state.updatedAt = at;
    saveRecordState(filePath, state, isBudgetState);
    return {
      ok: false,
      errorCode: 'COMMUNICATION_RECOVERY_EXHAUSTED',
      retryable: false,
      recoveryAttempts: request.recoveryAttempts,
      request: clone(request),
    };
  });
}

export function completeAudit({
  stateDir,
  taskId,
  requestId,
  valid = true,
  reportRef = null,
  outcome = null,
  unresolved = [],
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
    const request = state.audits.requests[requestId];
    if (!request) return resultError('REQUEST_NOT_FOUND', { requestId });
    if (TERMINAL_REQUEST_STATUSES.has(request.status)) {
      return {
        ok: true,
        adopted: false,
        duplicate: true,
        request: clone(request),
      };
    }
    const at = nowIso(now);
    request.status = valid ? 'completed' : 'invalid';
    request.completedAt = at;
    request.result = {
      valid: valid === true,
      reportRef: reportRef || null,
      outcome: outcome ? clone(outcome) : null,
    };
    if (requestId === state.audits.designReview.requestId && request.result.valid) {
      state.audits.designReview.required = false;
    }
    normalizeUnresolved(state, unresolved, requestId, at);
    state.updatedAt = at;
    saveRecordState(filePath, state, isBudgetState);
    return { ok: true, adopted: true, duplicate: false, request: clone(request) };
  });
}

export function recordUnresolved({ stateDir, taskId, items, sourceRequestId = null, now = null }) {
  return withTaskLock(stateDir, taskId, () => {
    const filePath = getBudgetFile(stateDir, taskId);
    const read = loadRecordState(filePath, {
      validator: isBudgetState,
      create: () => createBudgetState(taskId),
    });
    if (!read.ok) return read;
    const state = read.state;
    const at = nowIso(now);
    normalizeUnresolved(state, items, sourceRequestId, at);
    state.updatedAt = at;
    saveRecordState(filePath, state, isBudgetState);
    return { ok: true, unresolved: clone(state.unresolved) };
  });
}

export function triggerDesignReview({
  stateDir,
  taskId,
  reason,
  rootId = null,
  early = false,
  now = null,
}) {
  if (!hasContent(reason)) return resultError('REASON_REQUIRED');
  return withTaskLock(stateDir, taskId, () => {
    const filePath = getBudgetFile(stateDir, taskId);
    const read = loadRecordState(filePath, {
      validator: isBudgetState,
      create: () => createBudgetState(taskId),
    });
    if (!read.ok) return read;
    const state = read.state;
    if (state.audits.designReview.used) {
      return resultError('DESIGN_REVIEW_ALREADY_USED');
    }
    const at = nowIso(now);
    const dr = state.audits.designReview;
    dr.required = true;
    dr.early = early === true;
    dr.triggerRootId = rootId ? resolveRootId(state, rootId) : null;
    dr.triggerReason = String(reason).trim();
    dr.triggeredAt = at;
    state.updatedAt = at;
    saveRecordState(filePath, state, isBudgetState);
    return { ok: true, designReview: clone(dr) };
  });
}
