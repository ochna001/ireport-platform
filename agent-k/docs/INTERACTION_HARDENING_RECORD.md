# Agent K interaction hardening record

Date: 2026-08-04  
Scope: close the deterministic interaction caveats identified after Phase 6

## Implemented

- Added an advisory `TurnTarget` to the core and reasoning-worker contracts:
  `active_draft`, `previous_report`, `selected_reference`, `new_incident`,
  `ambiguous`, or `none`.
- Added coordinator policy checks so status, evidence, correction, and new
  incident interpretations cannot silently cross report boundaries.
- Added deterministic whole-command cancellation. Exact commands such as
  `Cancel` are handled without a model/provider call and cannot become a
  clarification fact. Submitted originals remain immutable.
- Expanded fixed emergency matching for breathing emergencies, active
  attackers, spreading fire, electrocution/electric shock, and trapped people.
- Kept active v2 phases on coordinator-first interpretation instead of the
  resident app's old status shortcut.
- Made photo-only starts immediately reviewable/sendable with a neutral
  resident-reported description; delayed text updates the draft without a
  second vision pass.
- Applied model-identified natural-language corrections only to a bounded set
  of resident-editable fields, preserving append-only history and keeping
  candidate observations below resident-owned values.
- Cleared stale advisory fire classification/agency when resident text
  explicitly contradicts it, while retaining the original observation in
  append-only history.
- Held follow-up media outside the active scope until the typed target is
  `active_draft`; ambiguous/new-incident turns cannot attach it to the current
  report.
- Routed photo-only follow-up turns in review, confirmation, and recovery
  phases through coordinator interpretation instead of rejecting them in the
  client before Agent K can decide the report boundary.
- Refused ambiguous targets before applying facts or moving review state, with
  an explicit current-report/new-incident boundary question.
- Persisted scope-bound resident steering turns in the draft and replayed them
  only when the original coordinator view is available.
- Routed submitted-report turns through the coordinator's advisory intent:
  status lookups use the authoritative lookup path, while evidence/correction
  recommendations require an explicit resident confirmation before the
  append-only tool runs.
- Prepared and persisted append operation keys before confirmation and after a
  failed side effect. Restored drafts rebuild the pending append so retry uses
  the same key and report reference across an app restart.
- Added a local file-backed v2 session snapshot store. On restart, interrupted
  operations become `recoverable_error` and require an explicit retry instead
  of resuming a provider call blindly.
- Regenerated the contract schemas after the typed target was added.

## Verification

- Agent K v2 tests excluding the live Supabase test: **all passed**.
- Session persistence and interaction policy tests: **all passed**.
- Resident Jest suite: **361 passed** across 29 suites.
- Resident TypeScript compilation: **passed**.
- Resident ESLint: **0 errors** (existing warnings only).
- Python `compileall`: **passed**.
- Generated schema currentness: **passed**.

The live Supabase test remains intentionally blocked by its required operator
environment (`AGENT_K_QUEUE_OWNER` is not the expected local owner); no live
write was attempted.

## Deliberately remaining boundaries

- Steering is queued until a safe boundary; an in-flight provider call is not
  hard-interrupted.
- Additional-photo media is uploaded before visual interpretation so the
  coordinator can inspect it; ambiguous/new targets are not attached to the
  active report. Cleanup/retention of intentionally unassociated storage
  objects is deployment storage policy.
- The snapshot store is local and single-process for this capstone. Shared
  multi-instance event storage, queue ownership, and cloud deployment remain
  operator work.
- Full device/manual journeys (multi-image, restart, offline, duplicate replay,
  status, append confirmation/retry, and cross-app lifecycle) still require
  runtime verification.

See `AGENT_K_INTERACTION_CAVEATS.md` for the current caveat matrix and
`PHASE6_IMPLEMENTATION_RECORD.md` for the original operator-gated promotion
record. No VPS/cloud deployment, worker restart, queue ownership change,
database mutation, or release packaging was performed.
