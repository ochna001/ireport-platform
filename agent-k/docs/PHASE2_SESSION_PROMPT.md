# Prompt for the Phase 2 Implementation Session

Copy everything below this line into the other implementation session.

---

Implement **Phase 2 only** of the clean Agent K rebuild.

Canonical workspace:

`C:\Projects\ireportAi-agentK-v1`

Before changing anything, read these files completely:

1. `C:\Projects\AGENTS.md`
2. `C:\Projects\ireportAi-agentK-v1\AGENTS.md`
3. `C:\Projects\ireportAi-agentK-v1\docs\LEAN_IMPLEMENTATION_PLAN.md`
4. `C:\Projects\ireportAi-agentK-v1\docs\PHASE1_IMPLEMENTATION_RECORD.md`
5. `C:\Projects\ireportAi-agentK-v1\docs\PHASE1_AUDIT_REPORT.md`

This is a school capstone. Keep Phase 2 small and understandable. Do not build commercial-scale infrastructure or redesign the Phase 1 core.

All new code must stay inside:

`C:\Projects\ireportAi-agentK-v1`

You may inspect `C:\Projects\ireportAI-v1` read-only to understand the already-working OpenCode/Mimo, Gemini, SigLIP2, calibration, and MLP behavior. Do not modify that project, restart its cloud workers, expose credentials, or copy `.env` files.

## Objective

Connect real model workers behind the already-approved Phase 1 contracts:

1. Mimo through the existing OpenCode-compatible provider path for text reasoning/conversation.
2. Gemini through a vision adapter for grounded image evidence and multi-image understanding.
3. SigLIP2 plus the existing trained MLP head and calibration artifact for fast local visual classification evidence.

The workers remain typed, untrusted advisors. The Phase 1 coordinator, state machine, effects, permissions, report scopes, idempotency, and invariants remain authoritative.

## Hard Phase 1 boundary

Do not modify the semantics of the pure transition core to make provider integration easier.

Do not edit or weaken the existing Phase 1 tests. They must remain unchanged and continue to pass exactly as before. Add new Phase 2 tests separately.

Do not add or connect:

- FastAPI
- Supabase
- Database mutations
- Docker or Docker Compose
- Resident/admin/responder application integration
- Queue consumers or cloud deployment
- Redis
- A dynamic skill registry
- A plugin framework
- An event bus
- Distributed tracing or dashboards
- Kubernetes/autoscaling
- Generic support for many future providers
- Production circuit-breaker infrastructure

Do not begin Phase 3.

## Keep the implementation capstone-sized

Use a small provider port and two concrete adapters. Do not build a generalized plugin architecture.

Prefer direct HTTP calls or already-available lightweight dependencies. Avoid broad dependency upgrades and heavyweight SDKs unless the existing provider format genuinely requires one.

Provider configuration must be injected into adapters or a small settings object. Do not read environment variables inside the pure transition core.

## Adapter boundaries

Add adapters outside the pure core, for example:

```text
src/agent_k_workers/
  __init__.py
  contracts.py
  errors.py
  reasoning_mimo.py
  vision_gemini.py
  vision_siglip_mlp.py
  prompts/
    mimo_reasoning_v1.txt
    gemini_vision_v1.txt
```

Adapt names to the existing Phase 1 layout if it is clearer. Do not move or rewrite the Phase 1 core unnecessarily.

Each adapter should expose a small typed operation such as:

```python
reasoning_worker.analyze(request) -> ReasoningWorkerResult
vision_worker.analyze(request) -> VisionWorkerResult
```

The adapter may perform network/model I/O. It must not execute coordinator effects or mutate incidents, assignments, notifications, report scopes, or authoritative status.

## Mimo reasoning adapter

Use the existing OpenCode-compatible request behavior from `C:\Projects\ireportAI-v1` as a read-only reference. The model name and endpoint must be configurable; do not hard-code provider credentials or assume one model forever.

The Mimo adapter should handle:

- Text intent interpretation
- Candidate fact extraction
- Report summarization
- Missing-fact/clarification suggestion
- Safety wording suggestion
- English/Filipino resident reply suggestion

It must return typed recommendations only. It must not return executable commands such as `submit_report`, arbitrary SQL, table names, status mutations, assignment commands, or notification commands.

If the model returns a command-like field, reject it or ignore it and record a validation error. Do not execute it.

## Gemini vision adapter

Use the existing Gemini image request behavior from `C:\Projects\ireportAI-v1` as a read-only reference. Keep the endpoint/model/API-key settings configurable and never print keys.

The Gemini adapter should:

- Accept one or more media references.
- Analyze all supplied images as one turn.
- Return grounded candidate observations with media/source IDs.
- Return incident-type signals, uncertainty, contradictions, image quality, and safety flags.
- Clearly separate what is visible from assumptions.
- Never claim authoritative injury, agency acceptance, assignment, or submission.

If an image is unclear or unsupported, return a typed uncertain result. Do not invent an incident type or agency.

## SigLIP2 + trained MLP adapter

Reuse the existing artifacts without overwriting or copying large model files into this project:

- Base model: `google/siglip2-base-patch16-384`
- Existing LoRA adapter: `version1.1/models/siglip2_7class/lora_adapter`
- Calibration: `version1.1/config/calibration/siglip2_7class.json`
- Trained MLP head: `version1.1/models/siglip2_supervised_head_5th/mlp_head.pt`

The artifact paths must be configurable through an injected settings/config object. Do not hard-code a developer-specific path in the core.

Load the heavy model lazily. Importing the adapter and running unit tests must not download models or require GPU memory.

The adapter must return fast local evidence, such as:

- normalized class/type signal
- accepted/uncertain/rejected result
- calibrated confidence/margin metadata kept internal
- source artifact/version
- candidate fact/provenance data

Use an explicit mapping for the existing classes, including the normal/non-emergency class. Do not map uncertain/unknown output to MDRRMO or any other agency. Agency recommendations are not authoritative assignments.

If the balanced-normal MLP head exists later, support selecting it by configuration/version. Do not replace the current rollback artifact automatically.

## Initial routing policy

Implement only this simple routing policy:

```text
Text-only turn  → Mimo reasoning adapter
Photo turn      → SigLIP2/MLP local evidence + Gemini vision adapter
Provider failure → bounded retry, then a typed uncertain/fallback result
Serious disagreement → typed contradiction/uncertainty for coordinator clarification
```

Do not call both text and vision workers for every request. Do not implement complex scoring or provider arbitration.

## Typed worker contracts

Use the Phase 1 contract types where possible. If an adapter-specific model is needed, keep it outside the core and normalize it into the existing Phase 1 worker result shape.

Worker results must support:

- schema version
- candidate facts
- fact provenance
- incident-type signals
- missing facts
- contradictions
- uncertainty reasons
- safety flags
- resident-reply candidate where relevant
- source/provider metadata safe for internal logs

They must not contain executable effects, arbitrary tool names, SQL, database IDs supplied by the model, authoritative statuses, or assignment commands.

Do not add fields to the Phase 1 state machine merely to expose provider internals. If a provider capability cannot fit the existing boundary, document it rather than weakening the boundary.

## Validation and failure handling

Implement small, explicit validation/error handling:

- Reject malformed JSON.
- Reject missing required fields.
- Reject invalid schema versions.
- Reject invalid enum values.
- Reject oversized text or unsupported media references.
- Reject command-like/permission-escalating output.
- Preserve candidate-fact provenance.

Retry policy:

- Retry only transient timeouts, connection failures, HTTP 408, 429, and 5xx responses.
- Use at most one or two bounded retries.
- Do not retry schema/validation failures indefinitely.
- After failure, return a typed uncertain result or safe fallback that keeps the draft usable.
- Never convert provider failure into a confident classification.

Do not implement a circuit-breaker service.

## Secrets and privacy

- Never print, commit, or write provider keys.
- Use ignored local environment/configuration only for optional live smoke tests.
- Redact authorization headers and personal data from errors/logs.
- Do not log full private media URLs or raw resident phone numbers.
- Live tests must be opt-in and clearly marked; never claim they passed if they were skipped.

## Tests to add

Keep every existing Phase 1 test unchanged. Add focused Phase 2 tests with fake transports/backends so the default suite requires no network, credentials, GPU, or downloaded model.

At minimum test:

1. Valid Mimo response normalizes to the typed reasoning result.
2. Mimo malformed JSON becomes a typed validation failure/uncertain result.
3. Mimo command-like output is rejected and never becomes an effect.
4. Mimo timeout/503 retries within the configured bound.
5. Mimo validation failure is not retried forever.
6. Valid Gemini response normalizes grounded observations with media provenance.
7. Gemini multi-image response preserves all media/source references.
8. Gemini unclear/error response becomes uncertain, never a fabricated agency.
9. SigLIP/MLP class mapping handles every existing seven-class label, including normal/non-emergency.
10. SigLIP rejected/low-margin output remains uncertain and does not default to an agency.
11. Artifact configuration is injected and lazy loading does not run during imports.
12. Provider metadata does not leak credentials.
13. Normalized worker results can be passed to the existing Phase 1 coordinator boundary without changing its state semantics.

Use fake HTTP/model responses. Do not make live provider calls part of the normal test suite.

Optional live smoke tests may be added behind an explicit marker/environment gate, for example:

```text
pytest -m live
```

They must be skipped cleanly when credentials or artifacts are unavailable.

## Verification

Run from:

`C:\Projects\ireportAi-agentK-v1`

Verify:

- Existing Phase 1 tests unchanged and passing.
- New Phase 2 adapter tests passing.
- Import/compile checks.
- Deterministic schema export/currentness.
- Lightweight lint/type check if configured.

Do not run commands from `C:\Projects` itself. Do not run deployment commands. Do not restart any cloud worker.

## Implementation record

Create:

`C:\Projects\ireportAi-agentK-v1\docs\PHASE2_IMPLEMENTATION_RECORD.md`

Record:

- Files added/changed.
- How each adapter works.
- Artifact/configuration paths used.
- Typed normalization and validation behavior.
- Retry/fallback behavior.
- Tests and exact commands/results.
- Optional live tests run or skipped, with reasons.
- Deferred Phase 3 work.
- Known limitations.

## Completion boundary

Phase 2 is complete only when:

- Mimo reasoning adapter exists and is tested.
- Gemini vision adapter exists and is tested.
- SigLIP2/MLP/calibration adapter exists and is tested.
- All outputs remain typed and untrusted.
- Existing Phase 1 tests remain unchanged and pass.
- New adapter tests pass without network/credentials/GPU.
- No Phase 3 code was added.
- The implementation record is complete.

Do not connect FastAPI, Supabase, Docker, or the applications. Do not begin Phase 3.

---
