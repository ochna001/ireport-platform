# Agent K Clean Rebuild — Lean Final Implementation Plan

Status: **Approved implementation plan**  
Canonical implementation root: `C:\Projects\ireportAi-agentK-v1`

Scope: **School capstone implementation. Avoid production-scale infrastructure and speculative abstractions.** The goal is to demonstrate a correct, understandable agent architecture and reliable application flows, not to build a commercial orchestration platform.

## 1. Target architecture

```text
Resident/Admin/Responder apps
             │
             ▼
      Agent K coordinator
      ├── pure state machine
      ├── effect runner
      ├── schema validation
      ├── report-scope ownership
      ├── authoritative tools
      └── provider routing
             │
       ┌─────┴─────┐
       ▼           ▼
  Vision worker  Reasoning worker
  Gemini         Gemini
  SigLIP2/MLP    conversation/synthesis
```

Agent K is a deterministic coordinator with model-assisted reasoning. It is not a free-running model that controls the database.

## 2. Responsibilities

### Coordinator

- Own conversation and report state.
- Create and isolate report scopes.
- Validate events, effects, and worker responses.
- Select the required worker.
- Reject cancelled, stale, superseded, or wrong-scope responses.
- Ask useful clarification questions.
- Prepare review data.
- Execute explicit authoritative tools.
- Persist confirmed submission results.

### Vision worker

- Analyze all attached images.
- Use SigLIP2 and the trained MLP head for fast local classification evidence.
- Use Gemini for grounded visual descriptions and richer/multi-image reasoning.
- Return candidate facts, type signals, uncertainty, and safety flags.
- Never write incidents or assignments.

### Reasoning worker

- Use Gemini directly for conversation, intent interpretation, fact synthesis, summarization, clarification, and English/Filipino wording.
- Return typed recommendations.
- Never execute submission or database actions.

## 3. Existing vision assets to reuse

Reuse from the current Agent K project through configuration or deliberate versioned import during the vision phase:

- Base model: `google/siglip2-base-patch16-384`
- LoRA adapter: `version1.1/models/siglip2_7class/lora_adapter`
- Calibration artifact: `version1.1/config/calibration/siglip2_7class.json`
- Trained head: `version1.1/models/siglip2_supervised_head_5th/mlp_head.pt`

Do not overwrite these files. A newly trained balanced-normal head must receive a new versioned directory and pass the locked benchmark before selection.

## 4. Core state model

Initial workflow states:

```text
idle
collecting_evidence
analyzing
needs_clarification
ready_for_review
collecting_reporter_info
final_confirmation
submitting
queued_locally
syncing
submitted
adding_evidence
adding_correction
status_lookup
recoverable_error
cancelled
```

The state-machine interface is conceptually:

```python
result = transition(current_state, event)

result.state
result.effects
```

The core cannot import networking, databases, provider SDKs, FastAPI, or application code.

## 5. Required identifiers

Every asynchronous event/effect carries:

- `conversation_id`
- `report_scope_id`
- `operation_id`
- `event_id` or `effect_id`
- `idempotency_key` for mutations
- `expected_state`
- `created_at`

A returned result is ignored if its operation is cancelled/superseded, its scope differs, or the coordinator is no longer in the expected state.

## 6. Fact provenance

Initial provenance states:

- `candidate_observation`
- `resident_reported`
- `resident_confirmed`
- `deterministically_verified`
- `authoritative`

Example:

```json
{
  "fact": "person appears to be lying on the roadway",
  "source_type": "vision_worker",
  "source_id": "media-1",
  "confirmation_state": "candidate_observation",
  "confidence_band": "medium"
}
```

Model observations may be included with provenance. They must never silently become resident-confirmed or authoritative facts.

## 7. Executable invariants

These must be tests before connecting real providers:

1. A model cannot submit, assign, reject, resolve, or close an incident.
2. Every new report has a unique scope and idempotency key.
3. General questions never modify report facts.
4. Submission requires explicit resident confirmation and duplicate attempts create one incident.
5. Cancelled, stale, or superseded worker results cannot update state.
6. Unknown classifications never default to or display an agency.

Fact provenance, effect permissions, offline-state accuracy, correction behavior, and wrong-scope rejection remain design rules, but they do not each require a separate full Phase 1 scenario.

## 8. Minimal skills

Only implement these model-facing skills initially:

```text
skills/
  core_identity/SKILL.md
  evidence_and_fact_extraction/SKILL.md
  vision_evidence/SKILL.md
  clarification/SKILL.md
  safety_guidance/SKILL.md
  status_explanation/SKILL.md
```

Submission, authentication, authorization, assignment, idempotency, notification creation, and database access are coordinator/system capabilities—not model skills.

## 9. Lean phases

### Phase 0 — Workspace and rollback baseline

- Keep `C:\Projects\ireportAI-v1` unchanged and runnable.
- Record v1 endpoints, container image names, worker IDs, and queue ownership.
- Define unique v2/local worker IDs and ownership tags.
- Add ignored environment templates only; copy no secrets into Git.

Exit gate: v1 remains recoverable and the new project cannot claim v1/cloud jobs.

### Phase 1 — Pure deterministic coordinator

Implement:

- Framework-independent `agent_k_core` Python package.
- State, report-scope, fact, event, effect, and transition-result models.
- Explicit transition table.
- Cancellation, supersession, scope validation, and idempotency behavior.
- In-memory effect runner.
- Deterministic stub vision/reasoning workers.
- JSON Schema export for app/client contracts.

Do not add FastAPI, Supabase, Mimo, Gemini, Docker Compose, or app integration.

Required model-free scenarios:

1. Complete report flow: create, analyze, clarify missing information, show safety guidance when applicable, review/correct, explicitly confirm, and receive a fake authoritative receipt.
2. New-report isolation after submission with a fresh scope and idempotency key.
3. Cancellation during analysis followed by rejection of the late stub-worker result.
4. General question during an active report without modifying report facts.
5. Duplicate submit/replay producing exactly one simulated incident and receipt.
6. Offline confirmation, `queued_locally`, restart/restore, sync, and authoritative acceptance.

Exit gate: the six focused scenarios and six core invariants pass without network/database/model dependencies. Do not expand Phase 1 merely to anticipate future production needs.

### Phase 2 — Real model workers

Implement fixed initial routing:

```text
Text-only turn → Gemini reasoning worker
Photo turn → SigLIP2/MLP evidence + Gemini vision worker
Provider failure → supported fallback
Evidence disagreement → clarification or verification
```

Add:

- Gemini text adapter.
- Gemini multimodal adapter.
- SigLIP2/MLP/calibration adapter.
- Typed output validation.
- One bounded structured-output repair.
- Timeout and one or two transient retries.
- Fallback only when the secondary provider supports the requested capability.

Exit gate: locked text/photo fixtures return valid grounded results without authoritative mutations.

### Phase 3 — API and Supabase tools

Add:

- FastAPI transport around the tested core.
- Authentication/API-key middleware.
- Draft persistence only if required beyond the client’s current draft behavior.
- Authoritative `submit_report` tool.
- Status lookup tool.
- Append-evidence tool.
- Append-correction tool.
- Structured JSON logs.

Reuse existing Supabase structures wherever possible. Do not create a new database subsystem unless a required invariant cannot be implemented otherwise.

Exit gate: exactly one incident and canonical receipt result for one confirmed submission.

### Phase 4 — Resident app integration

Add an endpoint/environment feature flag for new conversations. Existing v1 drafts stay in v1.

Verify:

- Text report.
- Camera/gallery photo.
- Clarification question and recorded answer.
- Review before send.
- Explicit submission.
- Canonical receipt.
- New-report isolation.
- Add evidence to an existing report.
- Append-only correction.
- Status lookup.
- Local offline queue wording and replay.
- No resident-visible `UNKNOWN`, provider, confidence, or routing internals.

Exit gate: locked resident scenarios pass locally.

### Phase 5 — Admin, responder, and notifications

- Verify each submitted incident appears once in admin.
- Keep model recommendation separate from authoritative assignment.
- Verify responder visibility follows authoritative assignment.
- Verify status vocabulary is consistent across all apps.
- Verify notifications exist for every intended recipient and are deduplicated.

Exit gate: one coherent incident lifecycle is visible across all three apps.

### Phase 6 — Comparison and deployment

- Replay the same locked fixtures through v1 and v2.
- Maintain a v1/v2 parity matrix for critical journeys.
- Run malformed-output, forbidden-tool, prompt-injection, stale-response, wrong-scope, and duplicate-submit cases.
- Verify local/cloud ownership isolation.
- Rehearse endpoint rollback to v1.
- Promote only after all hard gates pass.

## 10. Deferred work

Do not implement initially:

- Redis or another separate state service.
- New conversation/operation/evaluation database suite.
- Dynamic skill registry or skill marketplace.
- Skill hot-reload daemon.
- Support for providers other than Gemini.
- A third independent coordinator-model process.
- Calling both workers on every turn.
- Complex provider scoring or distributed circuit breakers.
- Distributed event bus.
- Full tracing platform or trace-viewer UI.
- Kubernetes, autoscaling, or high availability.
- Real-traffic shadow deployment.
- Complex automatic multi-image conflict resolution.
- Draft migration from v1 to v2.
- Model retraining as part of the architecture rebuild.

Add deferred infrastructure only after a measured need appears.

## 11. Hard promotion gates

- Six-scenario state-machine and core-invariant suite passes.
- Every worker-response path is schema validated.
- No unauthorized model-triggered mutation succeeds.
- Stale, cancelled, superseded, and wrong-scope results are rejected.
- Duplicate submission produces exactly one incident.
- No premature “sent” response.
- No resident-visible `UNKNOWN` or provider internals.
- Critical v1 resident journeys have v2 parity.
- Online and offline reports reach the same authoritative initial lifecycle after server acceptance.
- Admin, responder, status, and notification integration is coherent.
- Shared queue ownership has no v1/v2/cloud conflict.
- Endpoint rollback to v1 works without incident loss.

A failed gate blocks promotion.

## 12. First implementation task

Implement Phase 1 only:

1. Create package/test/tooling skeleton.
2. Define typed core models.
3. Implement the explicit transition table.
4. Implement effect permission checks.
5. Implement cancellation/supersession/scope validation.
6. Implement in-memory effects and stub workers.
7. Implement the six capstone-sized model-free scenarios.
8. Export the contracts as JSON Schema.

Do not connect real models, Supabase, Docker, or apps until the Phase 1 exit gate passes.

Keep Phase 1 intentionally small. It does not require Redis, a database, distributed tracing, a plugin/skill framework, a web dashboard, provider routing, property-based testing, or production deployment features.


## Station intake update — 17 October 2026

Agent K now suggests an intake agency from sourced response capabilities or an
accepted contextual category. Incident category may remain unknown while explicit
reported warning signs support a PNP/MDRRMO/BFP desk. The server routes only an
unclaimed Pending intake to the nearest enabled, geographically valid station
with a configured active desk account and matching agency capability catalog.
Unit availability and actual crew/vehicle selection remain dispatch decisions.
When the agency is unclear, the server selects the nearest eligible participating
BFP, PNP, or MDRRMO intake desk for initial review. This does not establish an
incident category, priority, or responder assignment. Only a lack of an eligible
desk or valid location leaves the report with the main dispatcher.

`incident_intake_routes` and append-only `incident_intake_history` separate desk
review responsibility from canonical responder assignments. Receiving desks accept
intake; requested transfers retain the original owner until acceptance. A declined
transfer returns to that owner. Revision guards reject stale changes. Existing
explicit operational lead handovers synchronize the intake owner after dispatch.
Admin station inboxes, dashboard scope, chat access, and AI assessment access
include incoming and responsible intake desks. The main dispatcher retains overall
visibility. Resident views show desk progress while the canonical status remains
Pending. The existing `assigned` storage value is displayed as **Responder assigned**;
new assignments require a named responder. No release artifact or bulk backfill is
part of this change. Migration: citizen `20261017210000_station_intake_routing.sql`.
