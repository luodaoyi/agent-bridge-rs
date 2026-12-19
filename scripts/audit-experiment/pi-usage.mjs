// Evaluator-side adapter for Pi v1.10.0's native openai-completions stream.
const ROLES = ['implementer', 'auditor'];
const FINISHED = ['stop', 'length', 'toolUse'];

const reject = reason => ({ ok: false, reason });
const identifier = value => typeof value === 'string' && value.trim().length > 0;
const count = value => Number.isSafeInteger(value) && value >= 0;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function optionalCounter(...sources) {
  const values = sources.filter(value => value !== undefined);
  if (!values.length) return null;
  return values.every(value => count(value) && value === values[0]) ? values[0] : undefined;
}

function inspectUsage(selection, messageEnd, providerChunk) {
  if (!ROLES.includes(selection?.role) || !identifier(selection.provider) ||
      !identifier(selection.model) || !identifier(selection.responseModel)) {
    return reject('pi_selection_unverified');
  }
  const message = messageEnd?.type === 'message_end' ? messageEnd.message : null;
  if (message?.role !== 'assistant' || message.api !== 'openai-completions' ||
      message.provider !== selection.provider || message.model !== selection.model ||
      !FINISHED.includes(message.stopReason) || !identifier(message.responseId) ||
      // Pi omits responseModel when the provider returns the configured ID.
      (message.responseModel ?? message.model) !== selection.responseModel ||
      message.responseModel === null ||
      providerChunk?.id !== message.responseId || providerChunk.model !== selection.responseModel) {
    return reject('pi_response_unverified');
  }

  const usage = providerChunk.usage;
  if (!object(usage) || !count(usage.prompt_tokens) || !count(usage.completion_tokens) ||
      !count(usage.total_tokens) || usage.total_tokens === 0 ||
      usage.prompt_tokens !== usage.total_tokens - usage.completion_tokens ||
      (usage.prompt_tokens_details !== undefined && !object(usage.prompt_tokens_details)) ||
      (usage.completion_tokens_details !== undefined && !object(usage.completion_tokens_details))) {
    return reject('provider_usage_unverified');
  }
  const cachedRead = optionalCounter(usage.prompt_tokens_details?.cached_tokens,
    usage.prompt_cache_hit_tokens, usage.cached_tokens);
  const cachedWrite = optionalCounter(usage.prompt_tokens_details?.cache_write_tokens);
  const nestedReasoning = usage.completion_tokens_details?.reasoning_tokens;
  const topReasoning = usage.reasoning_tokens;
  if ([nestedReasoning, topReasoning].some(value => value !== undefined && !count(value)) ||
      (nestedReasoning && topReasoning && nestedReasoning !== topReasoning)) {
    return reject('provider_usage_unverified');
  }
  // Pi uses a positive nested counter first, then the top-level counterpart.
  const reasoning = (nestedReasoning || topReasoning) ?? nestedReasoning ?? null;
  if ([cachedRead, cachedWrite].includes(undefined) ||
      (cachedRead ?? 0) > usage.prompt_tokens - (cachedWrite ?? 0) ||
      (reasoning ?? 0) > usage.completion_tokens) return reject('provider_usage_unverified');

  const uncached = usage.prompt_tokens - (cachedRead ?? 0) - (cachedWrite ?? 0);
  const pi = message.usage;
  if (pi?.input !== uncached || pi.cacheRead !== (cachedRead ?? 0) ||
      pi.cacheWrite !== (cachedWrite ?? 0) || pi.output !== usage.completion_tokens ||
      pi.totalTokens !== usage.total_tokens ||
      (reasoning === null ? (pi.reasoning ?? 0) !== 0 : pi.reasoning !== reasoning)) {
    return reject('pi_usage_mismatch');
  }

  return {
    ok: true,
    key: JSON.stringify([selection.provider, message.responseId]),
    tokens: {
      input: { total: usage.prompt_tokens, uncached: cachedRead === null || cachedWrite === null
        ? null : uncached, cachedRead, cachedWrite },
      output: { total: usage.completion_tokens, reasoning },
      total: usage.total_tokens,
    },
  };
}

// Caller holds the one arm ledger and binds each reserved attempt to its own
// evaluator-controlled structured output and observed provider transport.
export function createPiUsageReconciler(budget) {
  const consumed = new Set();
  return ({ attemptId, selection, messageEnd, providerChunk }) => {
    const receipt = inspectUsage(selection, messageEnd, providerChunk);
    const duplicate = receipt.ok && consumed.has(receipt.key);
    if (!receipt.ok || duplicate) {
      const settled = budget.settle(attemptId);
      if (settled.reason !== 'usage_unverified') return settled;
      return reject(duplicate ? 'provider_response_replayed' : receipt.reason);
    }
    const settled = budget.settle(attemptId, receipt.tokens.total);
    if (settled.ok || settled.reason === 'token_bound_breached') consumed.add(receipt.key);
    if (!settled.ok) return settled;
    return { ok: true, role: selection.role, tokens: receipt.tokens };
  };
}
