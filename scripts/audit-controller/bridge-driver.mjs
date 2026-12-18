import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { acquireLock } from './store.mjs';
import { failure } from './bridge-support.mjs';

export function createDriverOps({
  prepareRequest, driveRequest, readState, stateError, sessionOps, requestIdPattern,
}) {
  function acquireDriver(record) {
    // The lock helper otherwise creates this directory with the default mode.
    mkdirSync(dirname(record.policyPath), { recursive: true, mode: 0o700 });
    return acquireLock(`${record.policyPath}.driver.lock`, { timeoutMs: 0 });
  }

  async function executeRequest(params = {}) {
    const prepared = await prepareRequest(params);
    if (!prepared.ok) return prepared.result;
    const { requestId, role, snapshotId } = prepared.record;
    let release;
    try {
      release = acquireDriver(prepared.record);
    } catch (error) {
      if (error.code !== 'lock_timeout') return stateError(error);
      return failure('incomplete', 'communication_error', 'request_busy', {
        requestId, role, snapshotId, dispatched: false,
      });
    }
    try {
      return await driveRequest(params, (await readState()).requests[requestId]);
    } catch (error) {
      return stateError(error);
    } finally {
      release();
    }
  }

  async function closeOwnedSession(requestId) {
    if (typeof requestId !== 'string' || !requestIdPattern.test(requestId)) {
      return { ok: false, closed: false, reason: 'invalid_request_id' };
    }
    let state;
    try {
      state = await readState();
    } catch (error) {
      return { ok: false, closed: false, reason: error.code || 'state_error' };
    }
    const record = state.requests[requestId];
    if (!record) return { ok: true, closed: false, reason: 'request_not_found' };
    let release;
    try {
      release = acquireDriver(record);
    } catch (error) {
      return { ok: false, closed: false, reason: error.code === 'lock_timeout' ? 'request_busy' : 'state_error' };
    }
    try {
      return { ok: true, ...(await sessionOps.closeOwnedSessionRecord((await readState()).requests[requestId])) };
    } catch (error) {
      return { ok: false, closed: false, reason: error.code || 'state_error' };
    } finally {
      release();
    }
  }

  return { executeRequest, closeOwnedSession };
}
