import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

export function sleepSync(ms) {
  Atomics.wait(SLEEP_BUFFER, 0, 0, Math.max(1, ms));
}

export function ensureDir(dirPath) {
  mkdirSync(dirPath, { recursive: true });
}

export function newId(prefix) {
  const ts = Date.now().toString(36);
  const rand = randomBytes(4).toString('hex');
  return `${prefix}-${ts}-${rand}`;
}

export function writeFileSyncAtomicRaw(filePath, content) {
  ensureDir(dirname(filePath));
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  const fd = openSync(tmpPath, 'w', 0o600);
  try {
    let offset = 0;
    while (offset < buf.length) {
      const written = writeSync(fd, buf, offset, buf.length - offset);
      if (written <= 0) {
        throw new Error(`Short write to ${tmpPath}`);
      }
      offset += written;
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, filePath);
}

export function writeJsonAtomic(filePath, data, validator = null) {
  ensureDir(dirname(filePath));
  if (existsSync(filePath)) {
    try {
      const prevRaw = readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(prevRaw);
      if (!validator || validator(parsed)) {
        writeFileSyncAtomicRaw(`${filePath}.bak`, prevRaw);
      }
    } catch {
      // Previous file is already invalid; do not overwrite a potentially valid .bak.
    }
  }
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  writeFileSyncAtomicRaw(filePath, serialized);
}

export function readJsonStrict(filePath, validator = null) {
  if (!existsSync(filePath)) {
    return { ok: false, reason: 'missing', data: null };
  }
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (validator && !validator(parsed)) {
      return { ok: false, reason: 'invalid_schema', data: null };
    }
    return { ok: true, reason: null, data: parsed };
  } catch (error) {
    return { ok: false, reason: 'corrupted_json', error: error.message, data: null };
  }
}

export function readManagedHost(taskDir, taskId) {
  return readJsonStrict(join(taskDir, 'host.json'), host =>
    host?.taskId === taskId && Number.isInteger(host.revision) &&
    Array.isArray(host.history) && Array.isArray(host.reports) &&
    typeof host.phase === 'string' && Boolean(host.phase.trim()) &&
    (host.phase !== 'terminal' || typeof host.finish?.validated === 'boolean'));
}

export function isTaskActive(taskDir, task, terminalPhases) {
  if (!task.managed) return !terminalPhases.has(task.phase);
  // Unknown/corrupted managed state must not free the task's budget or scope.
  return readManagedHost(taskDir, task.taskId).data?.phase !== 'terminal';
}

export function inspectJsonWithBackup(filePath, validator = null) {
  const primary = readJsonStrict(filePath, validator);
  if (primary.ok) {
    return {
      ok: true,
      corrupted: false,
      recoverable: false,
      data: primary.data,
      backupPath: null,
    };
  }
  const backupPath = `${filePath}.bak`;
  const backup = readJsonStrict(backupPath, validator);
  return {
    ok: false,
    corrupted: primary.reason !== 'missing',
    recoverable: backup.ok,
    reason: primary.reason,
    data: backup.ok ? backup.data : null,
    backupPath: backup.ok ? backupPath : null,
  };
}

export function readJsonWithBackup(filePath, validator = null) {
  const primary = readJsonStrict(filePath, validator);
  if (primary.ok) {
    return {
      ok: true,
      corrupted: false,
      recoverable: false,
      data: primary.data,
      corruptedPath: null,
    };
  }

  const backupPath = `${filePath}.bak`;
  const backup = readJsonStrict(backupPath, validator);
  let corruptedPath = null;
  if (existsSync(filePath) && primary.reason !== 'missing') {
    corruptedPath = `${filePath}.corrupt.${Date.now()}`;
    try {
      renameSync(filePath, corruptedPath);
    } catch {
      corruptedPath = filePath;
    }
  }

  if (backup.ok) {
    return {
      ok: false,
      corrupted: true,
      recoverable: true,
      reason: primary.reason,
      data: backup.data,
      backupPath,
      corruptedPath,
    };
  }

  return {
    ok: false,
    corrupted: primary.reason !== 'missing',
    recoverable: false,
    reason: primary.reason,
    data: null,
    backupPath: null,
    corruptedPath,
  };
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export function acquireLock(lockPath, { timeoutMs = 15000, staleMs = 60000 } = {}) {
  ensureDir(dirname(lockPath));
  const deadline = Date.now() + timeoutMs;
  const lockToken = newId('lock');

  while (true) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        const buf = Buffer.from(
          JSON.stringify({ pid: process.pid, lockToken, acquiredAt: new Date().toISOString() }),
          'utf8'
        );
        let offset = 0;
        while (offset < buf.length) {
          const written = writeSync(fd, buf, offset, buf.length - offset);
          if (written <= 0) {
            throw new Error(`Short write to lockfile: ${lockPath}`);
          }
          offset += written;
        }
        fsyncSync(fd);
      } catch (writeErr) {
        try {
          closeSync(fd);
        } catch {
          // Ignore close failure.
        }
        try {
          unlinkSync(lockPath);
        } catch {
          // Ignore unlink failure.
        }
        throw writeErr;
      }
      closeSync(fd);
      return () => {
        try {
          const current = JSON.parse(readFileSync(lockPath, 'utf8'));
          if (current.lockToken === lockToken) {
            unlinkSync(lockPath);
          }
        } catch {
          // Lock already removed or replaced.
        }
      };
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error;
      }
      try {
        const stat = statSync(lockPath);
        const ageMs = Date.now() - stat.mtimeMs;
        if (ageMs > staleMs) {
          const guardPath = `${lockPath}.reclaim.guard`;
          const guardToken = newId('guard');
          let guardFd = null;
          try {
            guardFd = openSync(guardPath, 'wx', 0o600);
          } catch (guardErr) {
            if (guardErr.code === 'EEXIST') {
              try {
                const guardStat = statSync(guardPath);
                if (Date.now() - guardStat.mtimeMs > staleMs) {
                  let observedToken = 'empty';
                  let staleGuard = false;
                  try {
                    const guardInfo = JSON.parse(readFileSync(guardPath, 'utf8'));
                    observedToken = String(guardInfo.guardToken || 'unknown').replace(
                      /[^a-zA-Z0-9_-]/g,
                      ''
                    );
                    staleGuard = !isPidAlive(guardInfo.pid);
                  } catch {
                    staleGuard = true;
                  }
                  if (staleGuard) {
                    const oncePath = `${guardPath}.once.${observedToken}`;
                    try {
                      const onceFd = openSync(oncePath, 'wx', 0o600);
                      closeSync(onceFd);
                      try {
                        const recheckStat = statSync(guardPath);
                        const recheck = readFileSync(guardPath, 'utf8');
                        let stillSame = false;
                        if (observedToken === 'empty') {
                          stillSame =
                            recheck.trim() === '' &&
                            Date.now() - recheckStat.mtimeMs > staleMs;
                        } else {
                          try {
                            stillSame = JSON.parse(recheck).guardToken === observedToken;
                          } catch {
                            stillSame = false;
                          }
                        }
                        if (stillSame) {
                          unlinkSync(guardPath);
                        }
                      } finally {
                        try {
                          unlinkSync(oncePath);
                        } catch {
                          // Ignore once cleanup failure.
                        }
                      }
                    } catch {
                      // Another contender already claimed cleanup for observedToken.
                    }
                  }
                }
              } catch {
                // Guard already removed by another contender.
              }
            }
            guardFd = null;
          }
          if (guardFd !== null) {
            try {
              const guardBuf = Buffer.from(
                JSON.stringify({ pid: process.pid, guardToken, acquiredAt: new Date().toISOString() }),
                'utf8'
              );
              let gOffset = 0;
              while (gOffset < guardBuf.length) {
                const written = writeSync(guardFd, guardBuf, gOffset, guardBuf.length - gOffset);
                if (written <= 0) {
                  throw new Error(`Short write to reclaim guard: ${guardPath}`);
                }
                gOffset += written;
              }
              fsyncSync(guardFd);
              closeSync(guardFd);
              guardFd = null;
              const recheckStat = statSync(lockPath);
              if (Date.now() - recheckStat.mtimeMs > staleMs) {
                let shouldReclaim = false;
                try {
                  const info = JSON.parse(readFileSync(lockPath, 'utf8'));
                  shouldReclaim = !isPidAlive(info.pid);
                } catch {
                  shouldReclaim = true;
                }
                if (shouldReclaim) {
                  unlinkSync(lockPath);
                  continue;
                }
              }
            } catch {
              // Lock disappeared or became unreadable while under guard.
            } finally {
              if (guardFd !== null) {
                try {
                  closeSync(guardFd);
                } catch {
                  // Ignore close error.
                }
              }
              try {
                const curGuard = JSON.parse(readFileSync(guardPath, 'utf8'));
                if (curGuard.guardToken === guardToken) {
                  unlinkSync(guardPath);
                }
              } catch {
                // Guard already removed or replaced.
              }
            }
          }
        }
      } catch {
        // Lock might have just been released or is mid-write.
      }

      if (Date.now() >= deadline) {
        const error = new Error(`Timed out waiting for task lock: ${lockPath}`);
        error.code = 'lock_timeout';
        throw error;
      }
      sleepSync(25);
    }
  }
}

export function findLeftoverTempFiles(dirPath) {
  if (!existsSync(dirPath)) {
    return [];
  }
  return readdirSync(dirPath)
    .filter((name) => name.includes('.tmp.') || name.includes('.corrupt.'))
    .map((name) => join(dirPath, name));
}
