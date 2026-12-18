import { spawn } from 'node:child_process';
import { readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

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

export function extractLatestAssistantText(messages) {
  if (!Array.isArray(messages)) {
    return '';
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || msg.role !== 'assistant') {
      continue;
    }
    return extractAssistantText(msg);
  }
  return '';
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

export default function agentBridgePiExtension(pi) {
  const bridgeBin = (process.env.AGENT_BRIDGE_BIN || '').trim();
  const sessionId = (process.env.AGENT_BRIDGE_SESSION_ID || '').trim();
  const turnsDir = (process.env.AGENT_BRIDGE_TURNS_DIR || '').trim();
  if (!bridgeBin || !sessionId) {
    return;
  }

  let pendingText = '';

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
    } catch {
      // Strictly fail-open: never disrupt the Pi worker session.
    } finally {
      pendingText = '';
    }
  };

  const emit = (hookEventName, extra = {}) => {
    try {
      const payload = JSON.stringify({
        hook_event_name: hookEventName,
        session_id: sessionId,
        cwd: process.cwd(),
        ...extra,
      });
      const child = spawn(bridgeBin, ['__hook', '--worker', 'pi'], {
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
        detached: true,
      });
      child.on('error', () => {});
      child.stdin.on('error', () => {});
      child.stdin.end(payload);
      child.unref();
    } catch {
      // Strictly fail-open: never disrupt the Pi worker session.
    }
  };

  pi.on('session_start', () => emit('SessionStart'));
  pi.on('input', () => emit('UserPromptSubmit'));
  pi.on('agent_start', () => {
    pendingText = '';
  });
  pi.on('turn_end', (event) => {
    const text = extractAssistantText(event?.message);
    if (text.length > 0) {
      pendingText = text;
    }
  });
  pi.on('agent_end', (event) => {
    pendingText = extractLatestAssistantText(event?.messages);
  });
  pi.on('tool_execution_start', (event) =>
    emit('PreToolUse', event?.toolName ? { tool_name: event.toolName } : {})
  );
  pi.on('tool_execution_end', (event) =>
    emit('PostToolUse', event?.toolName ? { tool_name: event.toolName } : {})
  );
  pi.on('ui_prompt_start', (event) =>
    emit('PermissionRequest', {
      message: event?.title || event?.message || 'ui_prompt',
    })
  );
  pi.on('ui_prompt_end', () => emit('PostToolUse'));
  pi.on('agent_settled', (event) => {
    if (event?.aborted) {
      pendingText = '';
    } else {
      flushTurnOutput();
    }
    emit('Stop');
  });
  pi.on('session_before_compact', () => emit('PreCompact'));
  pi.on('session_compact', () => emit('PostCompact'));
  pi.on('session_shutdown', () => emit('SessionEnd'));
}
