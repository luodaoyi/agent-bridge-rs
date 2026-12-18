import { randomBytes } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import {
  adoptedResult,
  callEnvelope,
  createCliTransport,
  createTaskBridgePersistence,
  failure,
  isPlainObject,
  normalizeLimits,
  normalizePolicySpec,
  OWNER_PREFIX,
  sanitizeError,
  TransportError,
  validateRoleConfig,
  verifyRuntimeVersion,
} from './bridge-support.mjs';
import {
  BridgeProtocolError,
  DEFAULT_MAX_REPORT_BYTES,
  DEFAULT_PAGE_LIMIT,
  parseStructuredReport,
  REPORT_END_MARKER,
  REPORT_SCHEMA_VERSION,
  collectTurnReport,
  validateOutputPage,
  validateReadyAck,
} from './bridge-protocol.mjs';
import { createSessionOps } from './bridge-session.mjs';

const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,80}$/;
const DEFAULT_LIMITS = {
  absoluteLimitMs: 120_000,
  stallLimitMs: 30_000,
  waitSliceMs: 5_000,
  readyTimeoutMs: 5_000,
  readyPollMs: 50,
  pageLimit: DEFAULT_PAGE_LIMIT,
  maxReportBytes: DEFAULT_MAX_REPORT_BYTES,
};

export function createBridgeController({
  transport,
  persistence,
  config = {},
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms)),
} = {}) {
  if (!transport || (typeof transport !== 'function' && typeof transport.run !== 'function')) {
    throw new Error('A CLI transport is required');
  }
  if (
    !persistence ||
    typeof persistence.read !== 'function' ||
    typeof persistence.update !== 'function'
  ) {
    throw new Error('A persistence adapter with read() and update() is required');
  }
  if (typeof now !== 'function' || typeof sleep !== 'function') {
    throw new Error('now and sleep must be functions');
  }
  const roles = isPlainObject(config.roles) ? config.roles : {};
  const limits = normalizeLimits(config.limits, DEFAULT_LIMITS);
  const policyDirOption = config.policyDir || persistence.policyDir || null;
  const call = (args) => callEnvelope(transport, args);
  const readState = () => persistence.read();
  const updateState = (mutator) => persistence.update(mutator);
  const stateError = (error) =>
    failure('state_error', 'state_error', error?.code || 'state_error', {
      detail: sanitizeError(error),
    });
  const sessionOps = createSessionOps({
    call,
    limits,
    now,
    sleep,
    readState,
    updateState,
  });

  async function prepareRequest(params = {}) {
    const { requestId, role, snapshotId, prompt, turn = 1 } = params;
    const bad = (status, reason, extra = {}) =>
      failure(status, 'configuration', reason, { requestId, role, dispatched: false, ...extra });
    if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) {
      return { ok: false, result: bad('request_error', 'invalid_request_id') };
    }
    const roleInfo = validateRoleConfig(roles, role);
    if (!roleInfo.ok) return { ok: false, result: bad('configuration_error', roleInfo.reason) };
    if (typeof snapshotId !== 'string' || !snapshotId.trim()) {
      return { ok: false, result: bad('request_error', 'missing_snapshot_id') };
    }
    if (typeof prompt !== 'string' || !prompt.trim()) {
      return { ok: false, result: bad('request_error', 'empty_prompt') };
    }
    if (!Number.isInteger(turn) || turn < 1) {
      return { ok: false, result: bad('request_error', 'invalid_turn') };
    }
    if (!policyDirOption) return { ok: false, result: bad('configuration_error', 'missing_policy_dir') };
    let cwd;
    try {
      cwd = realpathSync(params.cwd);
    } catch {
      return { ok: false, result: bad('request_error', 'invalid_cwd') };
    }
    let policySpec;
    try {
      policySpec = normalizePolicySpec({
        role,
        root: cwd,
        read: params.read ?? params.readPaths ?? params.scope?.readPaths ?? params.scope?.read,
        write: params.write ?? params.writePaths ?? params.scope?.writePaths ?? params.scope?.write,
      });
    } catch (error) {
      return {
        ok: false,
        result: bad('configuration_error', 'invalid_scope', { detail: sanitizeError(error) }),
      };
    }
    try {
      const init = await persistence.update((state) => {
        const existing = state.requests[requestId];
        if (existing) {
          const conflict =
            existing.role !== role ||
            existing.snapshotId !== snapshotId ||
            existing.model !== roleInfo.model ||
            existing.reasoning !== roleInfo.reasoning ||
            (existing.configuredModel ?? existing.model) !== roleInfo.configuredModel ||
            existing.cwd !== cwd ||
            existing.prompt !== prompt ||
            existing.turn !== turn ||
            JSON.stringify(existing.policySpec) !== JSON.stringify(policySpec);
          return conflict
            ? { kind: 'conflict' }
            : { kind: 'existing', record: structuredClone(existing) };
        }
        const safeId = requestId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 32);
        let policyPath;
        do {
          policyPath = join(
            resolve(policyDirOption),
            `policy-${safeId}-${randomBytes(9).toString('hex')}.json`
          );
        } while (
          existsSync(policyPath) ||
          existsSync(`${policyPath}.ready`) ||
          Object.values(state.requests).some((request) => request.policyPath === policyPath)
        );
        const record = {
          requestId,
          role,
          snapshotId,
          model: roleInfo.model,
          configuredModel: roleInfo.configuredModel,
          reasoning: roleInfo.reasoning,
          prompt,
          cwd,
          owner: `${OWNER_PREFIX}${basename(policyPath)}`,
          turn,
          policyPath,
          policySpec,
          phase: 'prepared',
          sessionId: null,
          owned: false,
          readyAck: null,
          createAttempts: 0,
          recoveries: 0,
          waitBudget: null,
          collection: null,
          workerExited: false,
          reportRaw: null,
          reportMeta: null,
          report: null,
          adopted: false,
          adoptedAt: null,
          closed: false,
          closedAt: null,
          closeReason: null,
          lastError: null,
          lastOutcome: null,
          createdAt: now(),
          updatedAt: now(),
        };
        state.requests[requestId] = record;
        return { kind: 'created', record: structuredClone(record) };
      });
      if (init.kind === 'conflict') {
        return { ok: false, result: bad('request_conflict', 'request_id_conflict') };
      }
      return { ok: true, record: init.record };
    } catch (error) {
      return { ok: false, result: stateError(error) };
    }
  }

  async function terminalFailure(record, result, { close = limits.closeOnFinish } = {}) {
    const { claimed, latest } = await updateState((state) => {
      const rec = state.requests[record.requestId];
      const claimed = Boolean(rec && !rec.adopted && rec.phase !== 'failed' &&
        rec.phase === record.phase && rec.sessionId === record.sessionId &&
        rec.createAttempts === record.createAttempts);
      if (claimed) {
        rec.phase = 'failed';
        rec.lastOutcome = result;
        rec.updatedAt = now();
      }
      return { claimed, latest: structuredClone(rec ?? record) };
    });
    if (!claimed) {
      if (latest.adopted) return adoptedResult(latest, { reused: true, adopted: false });
      if (latest.phase === 'failed' && latest.lastOutcome) return cachedFailure(latest);
      return failure('incomplete', 'communication_error', 'request_progressed', {
        requestId: record.requestId, role: record.role, snapshotId: record.snapshotId,
      });
    }
    let closeInfo = {};
    if (close && latest.sessionId) {
      closeInfo = await sessionOps.closeOwnedSessionRecord(latest);
    }
    if (closeInfo.reason) {
      await updateState((state) => {
        const rec = state.requests[record.requestId];
        if (rec && !rec.adopted) {
          rec.closeReason = closeInfo.reason;
          rec.updatedAt = now();
        }
      });
    }
    return {
      ...result,
      requestId: record.requestId,
      role: record.role,
      snapshotId: record.snapshotId,
      sessionId: latest.sessionId || null,
      closed: Boolean(closeInfo.closed || latest.closed),
      ...(closeInfo.reason ? { closeReason: closeInfo.reason } : {}),
    };
  }

  function cachedFailure(record) {
    return {
      ...record.lastOutcome,
      requestId: record.requestId,
      role: record.role,
      snapshotId: record.snapshotId,
      sessionId: record.sessionId || null,
      closed: Boolean(record.closed),
      ...(record.closeReason ? { closeReason: record.closeReason } : {}),
      reused: true,
    };
  }

  async function executeRequest(params = {}) {
    const { requestId, role, snapshotId, keepSession = false } = params;
    const prepared = await prepareRequest(params);
    if (!prepared.ok) return prepared.result;
    let record = prepared.record;
    if (record.adopted) return adoptedResult(record, { reused: true, adopted: false });
    if (record.phase === 'failed' && record.lastOutcome) {
      return cachedFailure(record);
    }
    let runtime;
    try {
      runtime = await verifyRuntimeVersion(transport);
    } catch (error) {
      return failure('incomplete', 'communication_error', error.code || 'runtime_check_failed', {
        requestId,
        role,
        snapshotId,
        detail: sanitizeError(error),
        dispatched: false,
      });
    }
    if (!runtime.ok) {
      return failure('runtime_incompatible', 'configuration', runtime.code, {
        requestId,
        role,
        snapshotId,
        detail: {
          message: runtime.message,
          cliVersion: runtime.cliVersion,
          serverVersion: runtime.serverVersion,
        },
        dispatched: false,
      });
    }

    try {
      while (true) {
        record = (await readState()).requests[requestId];
        if (!record) {
          return failure('state_error', 'state_error', 'request_state_missing');
        }
        if (record.adopted) return adoptedResult(record, { reused: true, adopted: false });
        if (record.phase === 'failed' && record.lastOutcome) {
          return cachedFailure(record);
        }
        const finish = (result) => {
          if (result.classification === 'state_error') {
            return {
              ...result,
              requestId: record.requestId,
              role: record.role,
              snapshotId: record.snapshotId,
              sessionId: record.sessionId || null,
              closed: Boolean(record.closed),
            };
          }
          return terminalFailure(record, result);
        };

        if (record.phase === 'prepared') {
          try {
            await updateState((state) => {
              const current = state.requests[requestId];
              if (current.phase === record.phase) sessionOps.ensurePolicyFile(current);
            });
          } catch (error) {
            return terminalFailure(
              record,
              failure('configuration_error', 'configuration', error.code || 'policy_setup_failed', {
                detail: sanitizeError(error),
                dispatched: false,
              }),
              { close: false }
            );
          }
          const claimed = await updateState((state) => {
            const rec = state.requests[requestId];
            if (rec.phase !== 'prepared') return null;
            rec.phase = 'creating';
            rec.updatedAt = now();
            return structuredClone(rec);
          });
          if (!claimed) continue;
          record = claimed;
          continue;
        }

        if (record.phase === 'creating') {
          try {
            await updateState((state) => {
              const current = state.requests[requestId];
              if (current.phase === record.phase) sessionOps.ensurePolicyFile(current);
            });
          } catch (error) {
            return terminalFailure(
              record,
              failure('configuration_error', 'configuration', error.code || 'policy_setup_failed', {
                detail: sanitizeError(error),
                dispatched: false,
              }),
              { close: false }
            );
          }
          if (!runtime.instanceId || (record.createAttempts > 0 &&
            runtime.instanceId !== record.createInstance)) {
            // A legacy intent or another generation has no matching receipt.
            return failure('incomplete', 'communication_error', 'create_outcome_unknown', {
              requestId, role, snapshotId,
            });
          }
          if (record.createAttempts >= 1 + limits.maxRecoveries) {
            return failure('incomplete', 'communication_error', 'recovery_exhausted', {
              requestId, role, snapshotId,
            });
          }
          const createClaim = await updateState((state) => {
            const rec = state.requests[requestId];
            if (rec.phase !== 'creating' || rec.createAttempts !== record.createAttempts) return null;
            if (rec.createAttempts === 0) {
              rec.owner = `${OWNER_PREFIX}${basename(rec.policyPath)}`;
              rec.createInstance = runtime.instanceId;
            }
            rec.createAttempts += 1;
            rec.updatedAt = now();
            return structuredClone(rec);
          });
          if (!createClaim) continue;
          record = createClaim;
          let createEnv;
          try {
            createEnv = await call([
              'create',
              '--worker',
              'pi',
              '--cwd',
              record.cwd,
              '--model',
              record.model,
              '--owner',
              record.owner,
              '--pi-policy',
              record.policyPath,
              '--pi-create-instance',
              record.createInstance,
            ]);
          } catch (error) {
            // Leave the same generation-fenced intent for the next resume.
            return failure('incomplete', 'communication_error', 'create_outcome_unknown', {
              requestId, role, snapshotId, detail: sanitizeError(error),
            });
          }
          if (!createEnv.ok) {
            return terminalFailure(
              record,
              failure('dispatch_error', 'runtime_error', createEnv.error?.code || 'create_failed', {
                detail: sanitizeError(createEnv.error),
              })
            );
          }
          const created = createEnv.result.type === 'session' ? createEnv.result.value : null;
          if (
            !created ||
            typeof created.session !== 'string' ||
            created.owner !== record.owner ||
            created.cwd !== record.cwd ||
            created.worker !== 'pi' ||
            created.model !== record.model
          ) {
            return terminalFailure(
              record,
              failure('dispatch_error', 'runtime_error', 'invalid_create_response')
            );
          }
          record = await sessionOps.bindSession(record, created.session);
          continue;
        }

        if (record.phase === 'awaiting_ready') {
          try {
            await updateState((state) => {
              const current = state.requests[requestId];
              if (current.phase === record.phase) sessionOps.ensurePolicyFile(current);
            });
            record = await sessionOps.waitForReady(record);
          } catch (error) {
            return terminalFailure(
              record,
              failure(
                'incomplete',
                error instanceof BridgeProtocolError && error.code === 'ready_ack_timeout'
                  ? 'readiness'
                  : 'communication_error',
                error.code || 'ready_failed',
                { detail: sanitizeError(error) }
              )
            );
          }
          continue;
        }

        if (record.phase === 'ready') {
          const claimed = await updateState((state) => {
            const rec = state.requests[requestId];
            if (rec.phase !== 'ready') return null;
            rec.phase = 'sending';
            rec.updatedAt = now();
            return structuredClone(rec);
          });
          if (!claimed) continue;
          record = claimed;
          let sendEnv;
          try {
            sendEnv = await call(['send', '--session', record.sessionId, '--text', record.prompt]);
          } catch (error) {
            const failed = await sessionOps.recover(record, 'send_transport_error', error);
            if (failed) return terminalFailure(record, failed);
            continue;
          }
          if (!sendEnv.ok) {
            const failed = await sessionOps.recover(record, 'send_runtime_error', sendEnv.error);
            if (failed) return terminalFailure(record, failed);
            continue;
          }
          await updateState((state) => {
            const rec = state.requests[requestId];
            if (rec.phase !== 'sending' || rec.sessionId !== record.sessionId) return;
            rec.phase = 'sent';
            rec.sentAt = now();
            rec.updatedAt = now();
          });
          continue;
        }

        if (record.phase === 'sending' || record.phase === 'sent') {
          // Send intent is durable before the external call; recovery must
          // reconnect the same request and never resend the prompt.
          await updateState((state) => {
            const rec = state.requests[requestId];
            if (!['sending', 'sent'].includes(rec.phase) || rec.sessionId !== record.sessionId) return;
            rec.phase = 'waiting';
            rec.waitBudget = {
              startedAtMs: now(),
              lastProgressAtMs: now(),
              lastProgressRevision: null,
            };
            rec.updatedAt = now();
          });
          continue;
        }

        if (record.phase === 'waiting') {
          const outcome = await sessionOps.runWait(record);
          if (outcome.terminal) return finish(outcome.terminal);
          record = outcome.record;
          continue;
        }

        if (record.phase === 'collecting') {
          const outcome = await sessionOps.runCollect(record);
          if (outcome.terminal) {
            const result = outcome.terminal;
            if (record.workerExited && result.classification === 'communication_error') {
              result.reason = 'worker_exit';
              result.workerExited = true;
            }
            return finish(result);
          }
          record = outcome.record;
          continue;
        }

        if (record.phase === 'report_ready') {
          let outcome;
          try {
            outcome = await sessionOps.adoptReport(record, { keepSession });
          } catch (error) {
            if (error instanceof BridgeProtocolError) {
              return finish(
                failure('invalid_report', 'report_validation', error.code, {
                  detail: sanitizeError(error),
                })
              );
            }
            return finish(stateError(error));
          }
          if (outcome.changed) continue;
          if (outcome.terminal) return finish(outcome.terminal);
          return adoptedResult(outcome.record, {
            reused: Boolean(outcome.reused),
            adopted: Boolean(outcome.adoptedNow),
            closeInfo: outcome.closeInfo || {},
          });
        }

        return terminalFailure(
          record,
          failure('state_error', 'state_error', `unexpected_phase_${record.phase}`)
        );
      }
    } catch (error) {
      return stateError(error);
    }
  }

  async function closeOwnedSession(requestId) {
    if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) {
      return { ok: false, closed: false, reason: 'invalid_request_id' };
    }
    let state;
    try {
      state = await persistence.read();
    } catch (error) {
      return { ok: false, closed: false, reason: error.code || 'state_error' };
    }
    const record = state.requests[requestId];
    if (!record) return { ok: true, closed: false, reason: 'request_not_found' };
    return { ok: true, ...(await sessionOps.closeOwnedSessionRecord(record)) };
  }

  return {
    limits,
    executeRequest,
    closeOwnedSession,
    verifyRuntime: () => verifyRuntimeVersion(transport),
  };
}

export {
  createCliTransport,
  createTaskBridgePersistence,
  BridgeProtocolError,
  TransportError,
  collectTurnReport,
  parseStructuredReport,
  REPORT_END_MARKER,
  REPORT_SCHEMA_VERSION,
  validateOutputPage,
  validateReadyAck,
  verifyRuntimeVersion,
};
