import assert from 'node:assert/strict';
import test from 'node:test';
import { createArmBudget } from '../scripts/audit-experiment/preflight.mjs';
import { createPiUsageReconciler } from '../scripts/audit-experiment/pi-usage.mjs';

function fixture() {
  const budget = createArmBudget({ wallMs: 1000, maxAudits: 5, tokenLimit: 400 }, { now: () => 0 });
  const reconcile = createPiUsageReconciler(budget);
  const selection = { role: 'auditor', provider: 'fixture-router', model: 'fixture-alias',
    responseModel: 'fixture-release' };
  const messageEnd = { type: 'message_end', message: {
    role: 'assistant', api: 'openai-completions', stopReason: 'stop',
    provider: selection.provider, model: selection.model,
    responseId: 'fixture-response', responseModel: selection.responseModel,
    usage: { input: 75, cacheRead: 20, cacheWrite: 5, output: 30, totalTokens: 130 },
    content: [{ type: 'text', text: 'not a usage receipt' }],
  } };
  const providerChunk = { id: 'fixture-response', model: 'fixture-release', usage: {
    prompt_tokens: 100, completion_tokens: 30, total_tokens: 130,
    prompt_tokens_details: { cached_tokens: 20, cache_write_tokens: 5 },
    completion_tokens_details: { reasoning_tokens: 12 },
  } };
  const use = (attemptId, upperBoundTokens = 200) => {
    assert.ok(budget.reserve({ id: attemptId, audit: true, upperBoundTokens }).ok);
    return reconcile({ attemptId, selection, messageEnd, providerChunk });
  };
  return { budget, use, providerChunk, messageEnd };
}

test('reconciles evaluator-captured Pi and raw provider usage without double-counting subsets', () => {
  const { budget, use } = fixture();
  assert.deepEqual(use('once'), { ok: true, role: 'auditor', tokens: {
    input: { total: 100, uncached: 75, cachedRead: 20, cachedWrite: 5 },
    output: { total: 30, reasoning: 12 },
    total: 130,
  } });
  assert.equal(budget.status().chargedTokens, 130);
  assert.equal(budget.status().observedTokens, 130);
  assert.equal(use('replay').reason, 'provider_response_replayed');
  assert.equal(budget.status().chargedTokens, 330);
});

test('missing, differently routed and inconsistent provider receipts do not refund a reservation', () => {
  const cases = [
    [({ providerChunk }) => delete providerChunk.usage, 'provider_usage_unverified'],
    [({ providerChunk }) => { providerChunk.model = 'other-release'; }, 'pi_response_unverified'],
    [({ providerChunk }) => { providerChunk.id = 'other-response'; }, 'pi_response_unverified'],
    [({ providerChunk }) => { providerChunk.usage.total_tokens = 131; }, 'provider_usage_unverified'],
    [({ providerChunk }) => { providerChunk.usage.prompt_cache_hit_tokens = 21; }, 'provider_usage_unverified'],
    [({ providerChunk }) => {
      providerChunk.usage.completion_tokens_details.reasoning_tokens = 31;
    }, 'provider_usage_unverified'],
    [({ messageEnd }) => { messageEnd.message.usage.cacheWrite = 0; }, 'pi_usage_mismatch'],
    [({ messageEnd }) => { messageEnd.message.stopReason = 'error'; }, 'pi_response_unverified'],
  ];
  for (const [alter, reason] of cases) {
    const scenario = fixture();
    alter(scenario);
    assert.equal(scenario.use('unverified').reason, reason);
    assert.equal(scenario.budget.status().chargedTokens, 200);
    assert.equal(scenario.budget.status().unverifiedUsage, 1);
  }
});

test('omitted breakdowns are unknown and an exact usage breach stops the arm', () => {
  const { use, providerChunk, messageEnd, budget } = fixture();
  delete providerChunk.usage.prompt_tokens_details.cache_write_tokens;
  delete providerChunk.usage.completion_tokens_details;
  messageEnd.message.usage.input = 80;
  messageEnd.message.usage.cacheWrite = 0;
  const result = use('partial-breakdown');
  assert.equal(result.tokens.input.uncached, null);
  assert.equal(result.tokens.input.cachedWrite, null);
  assert.equal(result.tokens.output.reasoning, null);
  providerChunk.id = messageEnd.message.responseId = 'second-response';
  assert.equal(use('breach', 129).reason, 'token_bound_breached');
  assert.equal(budget.status().exceededBound, true);
  assert.equal(budget.status().observedTokens, 260);
});
