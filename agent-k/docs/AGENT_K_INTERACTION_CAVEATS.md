# Agent K interaction caveats — current status

This note tracks the interaction-runtime gaps identified before Phase 6. The
interaction hardening changes now close the deterministic safety and recovery
gaps that can be verified in code and tests. They do not claim that Agent K
has the unrestricted reasoning quality or production-scale runtime of Codex or
Claude Code.

## Resolved in the current interaction hardening

- `TurnInterpreted` and the reasoning-worker contract now carry a typed,
  advisory target: `active_draft`, `previous_report`, `selected_reference`,
  `new_incident`, `ambiguous`, or `none`.
- The coordinator validates intent/target combinations before mutating state.
  Cross-report evidence, correction, status, and new-report requests receive
  a boundary clarification instead of being applied to the wrong scope.
- Explicit whole-command cancellation (`Cancel`, `cancel this report`, etc.)
  is deterministic and cannot become a clarification fact. Submitted reports
  remain immutable and receive a safe explanatory response.
- Active v2 phases no longer use the local status shortcut before coordinator
  interpretation. Fixed emergency matching covers variants including
  `the fire is spreading`, electrocution/electric shock, active attackers,
  trapped people, and breathing emergencies.
- Photo-only starts are immediately reviewable/sendable with a neutral,
  resident-reported description. Later resident text can replace that draft
  description before final confirmation without rerunning vision analysis.
- Resident-owned draft corrections identified by the model (including a
  corrected address) are kept in append-only fact history, promoted only for
  editable resident fields, and become the effective value after review;
  candidate model observations cannot override them.
- A resident contradiction such as “That’s cooking smoke, not a fire” clears
  the stale advisory fire classification and agency so review cannot present
  the model label as resident-confirmed fact.
- Follow-up media is held out of the active scope until the interpreted target
  is `active_draft`; ambiguous or `new_incident` interpretations do not attach
  those media IDs to the current report.
- An `ambiguous` target cannot mutate draft facts or advance review; the
  coordinator asks for the current-report/new-incident boundary first.
- Steering turns are scope-bound and persisted with the resident draft. They
  replay only after a current coordinator view is restored; a lost session is
  not silently replaced with a new report.
- After submission, a model-interpreted `status_lookup` routes to the
  authoritative status operation, while `append_evidence` and
  `append_correction` become explicit resident-confirmed append actions. The
  submitted original is never reopened or rewritten.
- Append intents carry a durable operation key before confirmation and persist
  through a failed append/app restart, so `Try again` replays the same scoped
  side effect instead of creating a second update.
- The v2 API can restore local conversation snapshots after an app/API restart.
  An interrupted provider operation is recovered as `recoverable_error` and
  requires an explicit retry; it is never resumed blindly.

## Remaining caveats

- This is still a safe-boundary queue, not a hard interrupt of a provider call
  already in flight. A turn arriving during work waits for that operation to
  finish or fail before it is processed.
- Additional-photo turns in v2 now reach coordinator interpretation even in
  review/confirmation phases, including photo-only turns. Media is attached
  only when the typed target authorizes `active_draft`; temporary uploaded
  objects that are intentionally not attached remain a storage-retention
  policy for deployment.
- Unscoped status/history and new-incident questions still require a boundary
  clarification. The coordinator will not guess a previous report or create a
  new scope from ambiguous wording.
- The server snapshot store is intentionally local and single-process for this
  capstone. Multi-instance/shared durable event storage, worker ownership, and
  cloud queue operation are not enabled by this change.
- Full v1/v2 resident journeys, restart recovery, offline replay, duplicate
  replay, append retry, and cross-app lifecycle behavior still need
  manual/device verification in addition to the automated tests.
- Fixed emergency guidance remains authoritative; model output may supplement
  it but cannot suppress it. New emergency wording should continue to be added
  as fixed patterns when discovered in field testing.

## Authority boundaries that remain hardcoded

Authentication and ownership, geofence validation, explicit final submission
confirmation, idempotency and duplicate prevention, canonical receipts before
claiming delivery, stale/wrong-scope rejection, append-only evidence and
corrections, immutable submitted originals, bounded side-effect retries, and
the prohibition on model-driven agency assignment or database mutation remain
coordinator/server responsibilities.

## Phase 6 / promotion status

Phase 6 remains operator-gated as documented in
`PHASE6_IMPLEMENTATION_RECORD.md`. The interaction hardening is code-complete
for the automated scope described above, but no VPS/cloud deployment or
production promotion is implied. Perform manual runtime/device verification
before enabling v2 for residents.
