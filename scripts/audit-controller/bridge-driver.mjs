import { mkdirSync, realpathSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { acquireLock } from './store.mjs';
import { BridgeProtocolError } from './bridge-protocol.mjs';
import { failure, isBeneath } from './bridge-support.mjs';

export function validatePolicyDirectory(cwd, path) {
  const requireOutside = (directory) => {
    if (!relative(cwd, directory) || isBeneath(cwd, directory)) {
      throw new BridgeProtocolError('policy_inside_replica', 'policy directory must be outside replica');
    }
  };
  requireOutside(path);
  // An existing parent can resolve differently even if the final directory is new.
  let ancestor = path;
  while (true) {
    let canonical;
    try {
      canonical = realpathSync(ancestor);
    } catch (error) {
      const parent = dirname(ancestor);
      if (error.code !== 'ENOENT' || parent === ancestor) throw error;
      ancestor = parent;
      continue;
    }
    requireOutside(canonical);
    break;
  }
}

export function createDriverOps({
  prepareRequest, driveRequest, readState, stateError, sessionOps, requestIdPattern,
}) {
  function acquireDriver(record) {
    const path = resolve(dirname(record.policyPath));
    validatePolicyDirectory(record.cwd, path);
    mkdirSync(path, { recursive: true, mode: 0o700 });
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
      if (error.code === 'policy_inside_replica') {
        return failure('configuration_error', 'configuration', error.code, {
          requestId, role, snapshotId, dispatched: false,
        });
      }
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
      const reason = error.code === 'lock_timeout' ? 'request_busy' : 'state_error';
      return { ok: false, closed: false, reason };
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
