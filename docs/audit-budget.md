# Audit and repair budgets

Implements Issue #96, parent #90. Host integration is #97. Uses the existing task mutex and atomic storage for budget.json, separate from the finding evidence ledger. Model dispatch is passed as a callback; default tests call no actual model.

## Budget API

Gain classification requires explicit `observed: true` plus executable evidence; `verified_simplification` also requires explicit `noRegression: true`. Generated unresolved IDs skip existing explicit IDs without dropping evidence. Merging root accounts deduplicates shared batch IDs in gain, no-gain, and regression histories as well as attempt counts.

## Integration and verification

Preserve taskId and root IDs across sessions and renamed findings. The host must reconcile findings and budget merge intents before further dispatch, require confirmed roots, register batches in both records and complete independent validation before further repair. A dispatch claim alone does not prove the external effect completed; the Bridge request ledger owns recovery and prevents uncertain sends from repeating.

Run node --test test/audit-budget.test.js. Real child-process contention tests reserve audit slots, and controlled dispatch callbacks verify once-only claims, three normal plus one design-review plus one final limit, recovery caps, pending validation, per-root attempts, observed gain and regression accounting, alternate design failure lock and deduplicated root merges. Independent PR audit and required CI are necessary before merge.
