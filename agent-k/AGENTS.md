# AGENTS.md — Clean Agent K Implementation

Read `docs/LEAN_IMPLEMENTATION_PLAN.md` before making implementation changes.
Read `docs/PROJECT_SCOPE_MEMORY.md` before planning work. This is a local school
capstone: build and test Agent K first; deployment and production-hardening
gates are out of scope unless the user explicitly requests them.

## Architecture rules

- The coordinator owns workflow state.
- The core state machine is a pure Python package with no FastAPI, Supabase, provider SDK, Docker, or UI imports.
- State transitions emit typed effects; an outer effect runner performs external work and returns typed events.
- Models and model workers are untrusted. Their output must pass schema and semantic validation.
- Workers return candidate facts, uncertainty, and response suggestions. They cannot directly mutate authoritative data.
- Only coordinator tools may submit reports, append evidence/corrections, or read authoritative status.
- No tool/effect runs unless the current state explicitly permits it.
- Every asynchronous operation carries a conversation ID, report-scope ID, operation ID, and idempotency key when relevant.
- Cancelled, superseded, stale, or wrong-scope results are discarded.

## Report integrity rules

- Every new report receives a fresh scope and idempotency key.
- A submitted report cannot return to draft/review state.
- Additional evidence explicitly targets either the active draft or an existing incident ID.
- Corrections are append-only and never create or overwrite an incident.
- General questions never become report facts.
- Candidate, resident-reported, resident-confirmed, verified, and authoritative facts retain distinct provenance.
- Unknown classifications never default to an agency and never appear as `UNKNOWN` in resident-facing text.
- “Sent” is allowed only after the server returns a canonical incident ID/reference.
- Offline reports are `queued_locally`, not `submitted`, until server acceptance.

## Development rules

- This is a school capstone, not a commercial production rebuild. Choose the smallest clear implementation that proves the architecture and required demo flows.
- The current absolute goal is simply to create Agent K and exercise it locally.
  Do not turn ordinary development/testing requests into deployment-readiness
  programs. Work directly on the requested local capability.
- Real provider testing (Mimo/Gemini) is valid during development. Use local
  credentials and a clearly identified dev/test data path when the user asks
  for real behavior; do not force a deterministic-only simulation.
- Do not treat VPS/cloud promotion, TLS/hostname approval, queue-freeze
  evidence, service-manager setup, rollback rehearsal, production monitoring,
  or deferred manual-journey coverage as blockers unless explicitly requested.
- Do not add infrastructure, abstraction layers, services, or generalized extensibility without an immediate Phase 1 requirement.
- Prefer readable direct code over speculative patterns. A small transition function, typed models, stub workers, and focused tests are sufficient.
- Define contracts and invariants before provider prompts.
- Begin with deterministic stub workers.
- Add one focused fixture whenever a real bug is fixed.
- Reuse the existing SigLIP2, LoRA, calibration, and trained MLP artifacts; do not overwrite them.
- Keep Mimo/Gemini assignments configurable.
- Do not copy or commit `.env` files or credentials.
- Do not let this project and the existing Agent K claim the same shared jobs.
- Preserve `C:\Projects\ireportAI-v1` as the rollback implementation.
