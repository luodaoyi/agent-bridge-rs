import { spawn } from 'node:child_process';
import { readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ORDERED_LIFECYCLE_HOOKS = new Set([
  'SessionStart',
  'UserPromptSubmit',
  'Stop',
  'StopFailure',
  'Interrupt',
  'SessionEnd',
]);

export function extractAssistantText(message) {
  if (!message || message.role !== 'assistant') {
    return '';
  }
  if (message.stopReason === 'error' || message.stopReason === 'aborted') {
    return '';
  }
  if (typeof message.content === 'string') {
    return message.content;
  }
  if (!Array.isArray(message.content)) {
    return '';
  }
  const parts = [];
  for (const part of message.content) {
    if (part && part.type === 'text' && typeof part.text === 'string') {
      parts.push(part.text);
    }
  }
  return parts.join('');
}

function latestAssistantMessage(messages) {
  return Array.isArray(messages)
    ? messages.findLast((message) => message?.role === 'assistant')
    : undefined;
}

export function extractLatestAssistantText(messages) {
  return extractAssistantText(latestAssistantMessage(messages));
}

function nextTurnNumber(turnsDir) {
  let maxTurn = 0;
  for (const name of readdirSync(turnsDir)) {
    const match = /^turn-(\d+)\.txt$/.exec(name);
    if (match) {
      const n = Number.parseInt(match[1], 10);
      if (Number.isInteger(n) && n > maxTurn) {
        maxTurn = n;
      }
    }
  }
  return maxTurn + 1;
}

const PROGRESS_THROTTLE_MS = 1000;

function hashText(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

function hasMeaningfulValue(value) {
  if (value == null) {
    return false;
  }
  if (typeof value === 'string') {
    return value.length > 0;
  }
  if (Array.isArray(value)) {
    return value.some(hasMeaningfulValue);
  }
  if (typeof value === 'object') {
    return Object.values(value).some(hasMeaningfulValue);
  }
  return true;
}

function partialResultSignature(partialResult) {
  if (!hasMeaningfulValue(partialResult)) {
    return null;
  }
  if (typeof partialResult === 'string') {
    return `str:${partialResult.length}:${hashText(partialResult)}`;
  }
  if (Array.isArray(partialResult)) {
    try {
      const serialized = JSON.stringify(partialResult);
      return `arr:${partialResult.length}:${hashText(serialized)}`;
    } catch {
      return `arr:${partialResult.length}`;
    }
  }
  if (typeof partialResult === 'object') {
    try {
      const serialized = JSON.stringify(partialResult);
      return serialized && serialized.length > 2
        ? `obj:${serialized.length}:${hashText(serialized)}`
        : null;
    } catch {
      return 'obj:nonempty';
    }
  }
  const str = String(partialResult);
  return `val:${str.length}:${hashText(str)}`;
}

function classifyAssistantMessageUpdate(event) {
  const ame = event?.assistantMessageEvent;
  if (!ame || typeof ame !== 'object') {
    return null;
  }
  switch (ame.type) {
    case 'text_delta':
      return typeof ame.delta === 'string' && ame.delta.length > 0
        ? { progressKind: 'text_delta' }
        : null;
    case 'thinking_delta':
      return typeof ame.delta === 'string' && ame.delta.length > 0
        ? { progressKind: 'thinking_delta' }
        : null;
    case 'toolcall_start':
    case 'toolcall_end': {
      const toolName =
        typeof ame.toolName === 'string' && ame.toolName.length > 0
          ? ame.toolName
          : undefined;
      return toolName
        ? { progressKind: 'tool_args_delta', toolName }
        : { progressKind: 'tool_args_delta' };
    }
    case 'toolcall_delta':
      return typeof ame.delta === 'string' && ame.delta.length > 0
        ? { progressKind: 'tool_args_delta' }
        : null;
    default:
      return null;
  }
}

export function createAgentBridgePiExtension(pi, deps = {}) {
  const bridgeBin = (deps.bridgeBin ?? process.env.AGENT_BRIDGE_BIN ?? '').trim();
  const sessionId = (deps.sessionId ?? process.env.AGENT_BRIDGE_SESSION_ID ?? '').trim();
  const turnsDir = (deps.turnsDir ?? process.env.AGENT_BRIDGE_TURNS_DIR ?? '').trim();
  const nowMs = deps.nowMs ?? (() => Date.now());
  const cwd = deps.cwd ?? (() => process.cwd());
  if (!bridgeBin || !sessionId) {
    return;
  }

  let pendingText = '';
  let assistantStopReason;
  let lastProgressKind = null;
  let lastProgressTool = null;
  let lastProgressAt = -PROGRESS_THROTTLE_MS;
  let lastTurnIndex = null;
  const activeToolCallIds = new Set();
  const lastToolSignatures = new Map();

  const flushTurnOutput = () => {
    if (!turnsDir || pendingText.length === 0) {
      pendingText = '';
      return;
    }
    try {
      const turnNumber = nextTurnNumber(turnsDir);
      const tmpPath = join(turnsDir, `.turn-${turnNumber}.${process.pid}.tmp`);
      const finalPath = join(turnsDir, `turn-${turnNumber}.txt`);
      writeFileSync(tmpPath, pendingText, 'utf8');
      renameSync(tmpPath, finalPath);
      return turnNumber;
    } catch {
      // Strictly fail-open: never disrupt the Pi worker session.
    } finally {
      pendingText = '';
    }
  };

  const spawnHelper = deps.spawnHelper ?? spawn;
  let lifecycleQueue = Promise.resolve();
  const sendHook = (payloadObj, onComplete) => {
    try {
      const payload = JSON.stringify(payloadObj);
      const child = spawnHelper(bridgeBin, ['__hook', '--worker', 'pi'], {
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
        detached: true,
      });
      child.on('error', () => {});
      if (onComplete) {
        child.once('close', onComplete);
      }
      child.stdin.on('error', () => {});
      child.stdin.end(payload);
      child.unref();
    } catch {
      // Strictly fail-open: never disrupt the Pi worker session.
      onComplete?.();
    }
  };

  const emit = (hookEventName, extra = {}) => {
    const payload = {
      hook_event_name: hookEventName,
      session_id: sessionId,
      cwd: cwd(),
      ...extra,
    };
    if (deps.emitPayload) {
      deps.emitPayload(payload);
    } else if (ORDERED_LIFECYCLE_HOOKS.has(hookEventName)) {
      // The helper handles one acknowledged local hook call. Allow it to
      // finish before launching the next lifecycle helper for this session.
      lifecycleQueue = lifecycleQueue.then(
        () => new Promise((resolve) => sendHook(payload, resolve)),
      );
    } else {
      sendHook(payload);
    }
  };

  const resetProgressThrottle = (clearTools = false) => {
    lastProgressKind = null;
    lastProgressTool = null;
    lastProgressAt = -PROGRESS_THROTTLE_MS;
    if (clearTools) {
      lastTurnIndex = null;
      activeToolCallIds.clear();
      lastToolSignatures.clear();
    }
  };

  const emitProgress = (progressKind, toolName, immediate = false) => {
    const now = nowMs();
    const normalizedTool = toolName ?? null;
    const changed = progressKind !== lastProgressKind || normalizedTool !== lastProgressTool;
    if (!immediate && !changed && now - lastProgressAt < PROGRESS_THROTTLE_MS) {
      return;
    }
    lastProgressKind = progressKind;
    lastProgressTool = normalizedTool;
    lastProgressAt = now;
    const extra = { progress_kind: progressKind };
    if (normalizedTool) {
      extra.tool_name = normalizedTool;
    }
    emit('Progress', extra);
  };

  pi.on('session_start', () => {
    resetProgressThrottle(true);
    emit('SessionStart');
  });
  pi.on('agent_start', () => {
    pendingText = '';
    assistantStopReason = undefined;
    resetProgressThrottle(true);
    // Startup prompts do not require an input event, and input alone may
    // be a UI command. A real agent start defines the turn boundary.
    emit('UserPromptSubmit');
  });
  pi.on('turn_start', (event) => {
    if (typeof event?.turnIndex === 'number') {
      if (event.turnIndex === lastTurnIndex) {
        return;
      }
      lastTurnIndex = event.turnIndex;
    }
    emitProgress('turn_started', undefined, true);
  });
  pi.on('message_update', (event) => {
    const classified = classifyAssistantMessageUpdate(event);
    if (!classified) {
      return;
    }
    emitProgress(classified.progressKind, classified.toolName);
  });
  pi.on('turn_end', (event) => {
    const text = extractAssistantText(event?.message);
    if (text.length > 0) {
      pendingText = text;
    }
  });
  pi.on('agent_end', (event) => {
    const message = latestAssistantMessage(event?.messages);
    pendingText = extractAssistantText(message);
    assistantStopReason = message?.stopReason;
  });
  pi.on('tool_execution_start', (event) => {
    resetProgressThrottle();
    const extra = {};
    if (event?.toolName) {
      extra.tool_name = event.toolName;
    }
    if (event?.toolCallId) {
      extra.tool_call_id = event.toolCallId;
      activeToolCallIds.add(event.toolCallId);
      lastToolSignatures.delete(event.toolCallId);
    }
    emit('PreToolUse', extra);
  });
  pi.on('tool_execution_update', (event) => {
    if (event?.toolCallId && !activeToolCallIds.has(event.toolCallId)) {
      return;
    }
    const sig = partialResultSignature(event?.partialResult);
    if (!sig) {
      return;
    }
    const key = event?.toolCallId || event?.toolName || '__default__';
    if (lastToolSignatures.get(key) === sig) {
      return;
    }
    lastToolSignatures.set(key, sig);
    emitProgress('tool_output', event?.toolName || undefined);
  });
  pi.on('tool_execution_end', (event) => {
    resetProgressThrottle();
    const extra = {};
    if (event?.toolName) {
      extra.tool_name = event.toolName;
    }
    if (event?.toolCallId) {
      extra.tool_call_id = event.toolCallId;
      activeToolCallIds.delete(event.toolCallId);
      lastToolSignatures.delete(event.toolCallId);
    }
    emit('PostToolUse', extra);
  });
  pi.on('ui_prompt_start', (event) => {
    resetProgressThrottle();
    emit('PermissionRequest', {
      message: event?.kind ? `ui_prompt:${event.kind}` : 'ui_prompt',
    });
  });
  pi.on('ui_prompt_end', () => {
    resetProgressThrottle();
    emit('PostToolUse', { tool_call_id: '__ui_prompt__' });
  });
  pi.on('agent_settled', (event) => {
    resetProgressThrottle(true);
    if (event?.aborted || assistantStopReason === 'aborted') {
      pendingText = '';
      emit('Interrupt');
      return;
    }
    if (assistantStopReason === 'error') {
      pendingText = '';
      emit('StopFailure');
      return;
    }
    const resultTurn = flushTurnOutput();
    emit('Stop', resultTurn === undefined ? {} : { result_turn: resultTurn });
  });
  pi.on('session_before_compact', () => emit('PreCompact'));
  pi.on('session_compact', () => emit('PostCompact'));
  pi.on('session_shutdown', () => {
    resetProgressThrottle(true);
    emit('SessionEnd');
  });
}

export default function agentBridgePiExtension(pi) {
  createAgentBridgePiExtension(pi);
}
