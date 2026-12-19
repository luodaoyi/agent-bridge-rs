# Audit finding evidence and adjudication

Implements Issue #95, parent #90. Host integration is #97; this module alone does not accept tasks. The public API is scripts/audit-controller/findings.mjs, transitions use findings-state.mjs and shared atomic storage uses record-store.mjs. It reuses the existing task mutex and atomic JSON helpers for findings.json under the task directory; corrupt records fail without clearing history.

## Findings API
Recording an explicit finding ID replays the existing finding when repeated; a new explicit `finding-<n>` ID advances the auto-ID counter so later generated IDs cannot overwrite prior evidence. Merging reconciles target state monotonically: a confirmed source promotes a non-confirmed target to confirmed, a significant pending source preserves blocking significance/severity and reopens terminal targets to pending, and status history records each source's pre-merge status.

## Integration and verification

Use existing task IDs and retain stable root IDs across renamed findings, merges, reopening and resumed sessions. The later budget module must reconcile the same root merge before further dispatch. Findings and budget are separate records sharing the task mutex. Only confirmed roots may enter repair; interrupted batches block subsequent repair until independently validated. Host acceptance also requires independent validation, report integrity and budget gates.

Run node --test test/audit-findings.test.js. Tests execute transitions and assert evidence completeness, status reasons, significant pending risk, alias history, duplicate links, root merge/reopening, batch deduplication and interrupted-validation blocking. Default tests call no external model. Independent PR audit and required CI are necessary before merge.
