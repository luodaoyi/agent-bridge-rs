import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  BridgeProtocolError,
  collectTurnReport,
  parseStructuredReport,
  validateReadyAck,
} from './bridge-protocol.mjs';
import { failure, isBeneath, sanitizeError, TransportError } from './bridge-support.mjs';

function assertRecord(state, requestId) {
  const rec = state.requests[requestId];
  if (!rec) {
    const error = new Error('request state is missing');
    error.code = 'request_state_missing';
    throw error;
  }
  return rec;
}

export function createSessionOps({ call, limits, now, sleep, readState, updateState }) {
  function recoveryFailure(record, error) {
    return failure('incomplete', 'communication_error', 'recovery_exhausted', {
      recoveries: record.recoveries,
      detail: sanitizeError(error),
    });
  }

  async function consumeRecovery(record, reason, error) {
    if (record.recoveries >= limits.maxRecoveries) {
      return null;
    }
    await updateState((state) => {
      const rec = assertRecord(state, record.requestId);
      rec.recoveries += 1;
      rec.lastError = { phase: rec.phase, code: reason, detail: sanitizeError(error) };
      rec.updatedAt = now();
    });
    return record.recoveries + 1;
  }

  async function recover(record, reason, error) {
    const count = await consumeRecovery(record, reason, error);
    return count === null ? recoveryFailure(record, error) : null;
  }

  async function ensurePolicyFile(record) {
    const policyDir = resolve(dirname(record.policyPath));
    if (isBeneath(record.cwd, policyDir) || policyDir === record.cwd) {
      throw new BridgeProtocolError('policy_inside_replica', 'policy directory must be outside replica');
    }
    mkdirSync(policyDir, { recursive: true, mode: 0o700 });
    const canonicalPolicyDir = realpathSync(policyDir);
    if (isBeneath(record.cwd, canonicalPolicyDir) || canonicalPolicyDir === record.cwd) {
      throw new BridgeProtocolError('policy_inside_replica', 'policy directory resolves inside replica');
    }
    const expected = JSON.stringify(record.policySpec);
    if (existsSync(record.policyPath)) {
      const stat = lstatSync(record.policyPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new BridgeProtocolError('invalid_policy_file', 'policy path is not a regular file');
      }
      let actual;
      try {
        actual = JSON.stringify(JSON.parse(readFileSync(record.policyPath, 'utf8')));
      } catch (error) {
        throw new BridgeProtocolError('invalid_policy_file', `policy file is invalid: ${error.message}`);
      }
      if (actual !== expected) {
        throw new BridgeProtocolError('policy_file_mismatch', 'existing policy file does not match request');
      }
      return;
    }
    if (existsSync(`${record.policyPath}.ready`)) {
      throw new BridgeProtocolError('stale_ready_ack', 'ready ack exists before policy creation');
    }
    writeFileSync(record.policyPath, `${JSON.stringify(record.policySpec, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
  }

  async function bindSession(record, sessionId) {
    const bound = await updateState((state) => {
      const rec = assertRecord(state, record.requestId);
      if (rec.sessionId && rec.sessionId !== sessionId) {
        return { conflict: true };
      }
      rec.sessionId = sessionId;
      rec.owned = true;
      rec.phase = 'awaiting_ready';
      rec.updatedAt = now();
      return { rec: structuredClone(rec) };
    });
    if (bound.conflict) {
      throw new BridgeProtocolError('session_conflict', 'logical request is bound to another session');
    }
    return bound.rec;
  }

  async function findOwnedSession(record) {
    const env = await call(['list']);
    if (!env.ok) {
      throw new Error(env.error?.message || 'list failed');
    }
    const value = env.result.type === 'sessions' ? env.result.value : null;
    if (!value || !Array.isArray(value.sessions)) {
      throw new Error('list response is missing sessions');
    }
    const matches = value.sessions.filter((session) => session && session.owner === record.owner);
    if (matches.length > 1) {
      throw new BridgeProtocolError('ambiguous_owned_session', 'multiple sessions match request owner');
    }
    if (matches.length === 0) return null;
    const session = matches[0];
    if (
      typeof session.session !== 'string' ||
      session.worker !== 'pi' ||
      session.model !== record.model ||
      session.cwd !== record.cwd
    ) {
      throw new BridgeProtocolError('session_binding_mismatch', 'owned session does not match request');
    }
    return session.session;
  }

  async function waitForReady(record) {
    const deadline = now() + limits.readyTimeoutMs;
    const readyPath = `${record.policyPath}.ready`;
    while (true) {
      if (existsSync(readyPath)) {
        const stat = lstatSync(readyPath);
        if (stat.isSymbolicLink() || !stat.isFile()) {
          throw new BridgeProtocolError('invalid_ready_ack', 'ready ack is not a regular file');
        }
        let ackJson;
        try {
          ackJson = JSON.parse(readFileSync(readyPath, 'utf8'));
        } catch (error) {
          throw new BridgeProtocolError('invalid_ready_ack', `ready ack JSON is invalid: ${error.message}`);
        }
        const ack = validateReadyAck(ackJson, { role: record.role, root: record.cwd });
        const result = await updateState((state) => {
          const rec = assertRecord(state, record.requestId);
          const duplicate = Object.values(state.requests).some(
            (other) =>
              other.requestId !== record.requestId &&
              other.readyAck &&
              String(other.readyAck.session).toLowerCase() === ack.session.toLowerCase()
          );
          if (duplicate) return { duplicate: true };
          rec.readyAck = ack;
          rec.phase = 'ready';
          rec.updatedAt = now();
          return { rec: structuredClone(rec) };
        });
        if (result.duplicate) {
          throw new BridgeProtocolError('duplicate_ready_session', 'ready ack session is not unique');
        }
        return result.rec;
      }
      const current = now();
      if (current >= deadline) {
        throw new BridgeProtocolError(
          'ready_ack_timeout',
          `restricted Pi session did not produce a ready ack within ${limits.readyTimeoutMs}ms`
        );
      }
      await sleep(Math.max(1, Math.min(limits.readyPollMs, deadline - current)));
    }
  }

  async function closeOwnedSessionRecord(record) {
    if (!record.sessionId || record.closed) {
      return { closed: false, alreadyClosed: Boolean(record.closed) };
    }
    if (!record.owned) return { closed: false, reason: 'not_owned' };
    let showEnv;
    try {
      showEnv = await call(['show', '--session', record.sessionId]);
    } catch (error) {
      return { closed: false, reason: error.code || 'show_failed' };
    }
    if (!showEnv.ok) return { closed: false, reason: showEnv.error?.code || 'session_unavailable' };
    const state = showEnv.result.type === 'session' ? showEnv.result.value : null;
    if (!state || state.session !== record.sessionId) {
      return { closed: false, reason: 'session_mismatch' };
    }
    if (state.owner !== record.owner) return { closed: false, reason: 'owner_mismatch' };
    let closeEnv;
    try {
      closeEnv = await call(['close', '--session', record.sessionId]);
    } catch (error) {
      return { closed: false, reason: error.code || 'close_failed' };
    }
    if (!closeEnv.ok) return { closed: false, reason: closeEnv.error?.code || 'close_failed' };
    const accepted = closeEnv.result.type === 'accepted' ? closeEnv.result.value?.accepted : undefined;
    if (accepted === false) return { closed: false, reason: 'close_rejected' };
    await updateState((persistState) => {
      const rec = persistState.requests[record.requestId];
      if (rec) {
        rec.closed = true;
        rec.closedAt = now();
        rec.updatedAt = now();
      }
    });
    return { closed: true };
  }

  async function runWait(record) {
    const requestId = record.requestId;
    while (true) {
      let rec = assertRecord(await readState(), requestId);
      const current = now();
      const absoluteElapsed = current - rec.waitBudget.startedAtMs;
      const stallElapsed = current - rec.waitBudget.lastProgressAtMs;
      if (absoluteElapsed >= limits.absoluteLimitMs) {
        return {
          terminal: failure('incomplete', 'communication_error', 'absolute_timeout', {
            recoveries: rec.recoveries,
            absoluteLimitMs: limits.absoluteLimitMs,
          }),
        };
      }
      if (stallElapsed >= limits.stallLimitMs) {
        return {
          terminal: failure('incomplete', 'communication_error', 'stalled', {
            recoveries: rec.recoveries,
            stallLimitMs: limits.stallLimitMs,
            lastProgressRevision: rec.waitBudget.lastProgressRevision,
          }),
        };
      }
      const slice = Math.max(
        1,
        Math.min(
          limits.waitSliceMs,
          limits.absoluteLimitMs - absoluteElapsed,
          limits.stallLimitMs - stallElapsed
        )
      );
      let envelope;
      try {
        envelope = await call([
          'wait',
          '--session',
          rec.sessionId,
          '--for',
          'tui-idle',
          '--timeout-ms',
          String(slice),
        ]);
      } catch (error) {
        const failed = await recover(rec, 'wait_transport_error', error);
        if (failed) return { terminal: failed };
        continue;
      }
      if (!envelope.ok) {
        const failed = await recover(rec, 'wait_runtime_error', envelope.error);
        if (failed) return { terminal: failed };
        continue;
      }
      const wait = envelope.result.type === 'wait' ? envelope.result.value : null;
      if (!wait || wait.session !== rec.sessionId) {
        const failed = await recover(rec, 'invalid_wait_response', {
          code: 'invalid_wait_response',
          message: 'wait session did not match request',
        });
        if (failed) return { terminal: failed };
        continue;
      }
      if (wait.runtime_restarted === true || wait.wait_reason === 'runtime_restarted') {
        const failed = await recover(rec, 'runtime_restarted', {
          code: 'runtime_restarted',
          message: 'Runtime restarted during wait',
        });
        if (failed) return { terminal: failed };
        continue;
      }
      rec = await updateState((state) => {
        const currentRec = assertRecord(state, requestId);
        const revision = wait.progress_revision;
        if (
          Number.isInteger(revision) &&
          revision >= 0 &&
          (currentRec.waitBudget.lastProgressRevision === null ||
            revision > currentRec.waitBudget.lastProgressRevision)
        ) {
          currentRec.waitBudget.lastProgressRevision = revision;
          currentRec.waitBudget.lastProgressAtMs = current;
        }
        currentRec.updatedAt = now();
        return structuredClone(currentRec);
      });
      if (wait.satisfied === true || ['exited', 'failed', 'stopped'].includes(wait.phase)) {
        const workerExited = wait.satisfied !== true;
        return {
          record: await updateState((state) => {
            const currentRec = assertRecord(state, requestId);
            currentRec.phase = 'collecting';
            if (workerExited) currentRec.workerExited = true;
            currentRec.collection = {
              turn: currentRec.turn,
              offset: 0,
              text: '',
              totalBytes: null,
              pages: 0,
            };
            currentRec.updatedAt = now();
            return structuredClone(currentRec);
          }),
        };
      }
      if (wait.blocked_reason) {
        return {
          terminal: failure('incomplete', 'communication_error', 'worker_blocked', {
            detail: { blockedReason: wait.blocked_reason, phase: wait.phase },
            recoveries: rec.recoveries,
          }),
        };
      }
    }
  }

  async function runCollect(record) {
    const requestId = record.requestId;
    while (true) {
      let rec = assertRecord(await readState(), requestId);
      try {
        const collected = await collectTurnReport({
          sessionId: rec.sessionId,
          turn: rec.turn,
          pageLimit: limits.pageLimit,
          maxBytes: limits.maxReportBytes,
          initial: rec.collection || {},
          requestPage: async ({ sessionId, turn, offset, limit }) => {
            const envelope = await call([
              'output',
              '--session',
              sessionId,
              '--turn',
              String(turn),
              '--offset',
              String(offset),
              '--limit',
              String(limit),
            ]);
            if (!envelope.ok) {
              const error = new Error(envelope.error?.message || 'output request failed');
              error.code = envelope.error?.code || 'output_runtime_error';
              error.communication = true;
              throw error;
            }
            if (envelope.result.type !== 'turn_output') {
              const error = new Error('runtime returned a non-turn_output result');
              error.code = 'invalid_output_result';
              error.communication = true;
              throw error;
            }
            return envelope.result.value;
          },
          onPage: async ({ offset, text, totalBytes, pages }) => {
            await updateState((state) => {
              const currentRec = assertRecord(state, requestId);
              currentRec.collection = { turn: currentRec.turn, offset, text, totalBytes, pages };
              currentRec.updatedAt = now();
            });
          },
        });
        return {
          record: await updateState((state) => {
            const currentRec = assertRecord(state, requestId);
            currentRec.phase = 'report_ready';
            currentRec.reportRaw = collected.text;
            currentRec.reportMeta = {
              sessionId: collected.sessionId,
              turn: collected.turn,
              source: collected.source,
              totalBytes: collected.totalBytes,
              pages: collected.pages,
            };
            currentRec.updatedAt = now();
            return structuredClone(currentRec);
          }),
        };
      } catch (error) {
        if (error instanceof BridgeProtocolError) {
          const isState = error.code === 'invalid_collection_checkpoint';
          return {
            terminal: failure(
              isState ? 'state_error' : 'invalid_report',
              isState ? 'state_error' : 'report_validation',
              isState ? 'invalid_collection_state' : error.code,
              { detail: sanitizeError(error), sessionId: rec.sessionId, turn: rec.turn }
            ),
          };
        }
        if (error?.communication || error instanceof TransportError) {
          const failed = await recover(rec, error.code || 'output_communication_error', error);
          if (failed) return { terminal: failed };
          continue;
        }
        throw error;
      }
    }
  }

  async function adoptReport(record, { keepSession = false } = {}) {
    const parsed = parseStructuredReport(record.reportRaw, {
      requestId: record.requestId,
      snapshotId: record.snapshotId,
      role: record.role,
    });
    const adopted = await updateState((state) => {
      const currentRec = assertRecord(state, record.requestId);
      if (currentRec.adopted) return { already: true, rec: structuredClone(currentRec) };
      if (currentRec.phase !== 'report_ready' || currentRec.reportRaw !== record.reportRaw) {
        return { changed: true };
      }
      currentRec.report = {
        raw: currentRec.reportRaw,
        parsed,
        meta: currentRec.reportMeta,
        requestId: currentRec.requestId,
        snapshotId: currentRec.snapshotId,
        role: currentRec.role,
      };
      currentRec.adopted = true;
      currentRec.adoptedAt = now();
      currentRec.phase = 'adopted';
      currentRec.updatedAt = now();
      return { already: false, rec: structuredClone(currentRec) };
    });
    if (adopted.already) {
      return { record: adopted.rec, reused: true, adoptedNow: false };
    }
    let latest = adopted.rec;
    if (adopted.changed) {
      latest = assertRecord(await readState(), record.requestId);
    }
    let closeInfo = {};
    if (limits.closeOnFinish && !keepSession) {
      closeInfo = await closeOwnedSessionRecord(latest);
      if (closeInfo.closed) {
        latest = assertRecord(await readState(), record.requestId);
      }
    }
    return { record: latest, reused: false, adoptedNow: true, closeInfo };
  }

  return {
    ensurePolicyFile,
    consumeRecovery,
    recover,
    bindSession,
    findOwnedSession,
    waitForReady,
    closeOwnedSessionRecord,
    runWait,
    runCollect,
    adoptReport,
  };
}
