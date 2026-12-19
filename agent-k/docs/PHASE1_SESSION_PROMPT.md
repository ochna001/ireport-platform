# Prompt for the Phase 1 Implementation Session

Copy everything below this line into the other session.

---

Implement the capstone-sized Phase 1 of the clean Agent K rebuild.

Canonical workspace:

`C:\Projects\ireportAi-agentK-v1`

Before implementing anything, read these completely:

1. `C:\Projects\AGENTS.md`
2. `C:\Projects\ireportAi-agentK-v1\AGENTS.md`
3. `C:\Projects\ireportAi-agentK-v1\docs\LEAN_IMPLEMENTATION_PLAN.md`

This is a school capstone project. Keep the implementation small, understandable, and demonstrable. Do not turn it into a commercial orchestration platform. Avoid speculative abstractions and implement only what the Phase 1 scenarios need.

Do not modify other projects in `C:\Projects`. You may inspect `C:\Projects\ireportAI-v1` as a read-only reference, but put all new code in `C:\Projects\ireportAi-agentK-v1`.

## Goal

Build a pure deterministic Python coordinator core with stub workers. Prove the basic report workflow independently of Mimo, Gemini, SigLIP, Supabase, FastAPI, Docker, and the applications.

The core API should be conceptually:

```python
result = transition(current_state, event)
result.state
result.effects
```

The transition function must not perform I/O, call a model, read the current time, generate random IDs, access a database, or execute effects. Supply IDs and timestamps through events.

## Implement only

- Typed workflow and report models.
- A small explicit transition function or transition table.
- Typed events and effects.
- Report-scope and operation identifiers.
- Basic fact provenance.
- Cancellation and stale-result protection.
- Idempotent fake submission.
- A simple in-memory effect runner.
- Deterministic stub vision and reasoning workers.
- Focused pytest tests.
- Deterministic JSON Schema export for the public contracts.

Use Python 3.11+ and Pydantic v2 if helpful. Prefer direct readable modules. Split code only when it improves clarity.

## Do not implement

- FastAPI
- Supabase or another database
- Mimo, Gemini, OpenAI, or provider SDKs
- SigLIP/MLP integration yet
- Docker
- Redis
- Resident/admin/responder integration
- A dynamic skill registry
- An event bus
- A plugin framework
- A trace dashboard
- Distributed tracing
- Kubernetes or autoscaling
- Generic future-provider support
- Production circuit-breaker infrastructure
- Property-based testing unless genuinely necessary

## Minimum states

Use only the states required by the scenarios. At minimum:

- `idle`
- `analyzing`
- `needs_clarification`
- `ready_for_review`
- `final_confirmation`
- `submitting`
- `queued_locally`
- `syncing`
- `submitted`
- `cancelled`
- `recoverable_error`

Add another state only when a required scenario genuinely needs it.

## Six core invariants

Test these:

1. A worker/model cannot directly submit, assign, reject, resolve, or close an incident.
2. Every new report receives a unique supplied scope and idempotency key.
3. General questions never modify report facts.
4. Submission requires explicit resident confirmation; duplicate attempts produce one incident.
5. Cancelled, stale, or superseded worker results cannot update state.
6. Unknown classification never defaults to or displays an agency.

## Six required stub-worker scenarios

### 1. Complete report flow

- Start a report.
- Run stub analysis.
- Ask for missing information.
- Include safety guidance when applicable.
- Reach review.
- Apply a resident correction.
- Require explicit confirmation.
- Return a fake authoritative receipt.

### 2. New-report isolation

- Start another report after submission.
- Prove it has a fresh scope and idempotency key.
- Prove it inherited no facts or media.

### 3. Cancellation during analysis

- Cancel the operation.
- Deliver its stub result afterward.
- Prove the late result is ignored.

### 4. General question during an active report

- Return a help response.
- Prove the report facts remain unchanged.

### 5. Duplicate submission

- Process two submit/replay attempts.
- Produce one simulated incident and one receipt.

### 6. Offline submission

- Explicitly confirm.
- Enter `queued_locally`.
- Serialize and restore the state using plain in-memory/test data.
- Enter `syncing` when connectivity returns.
- Enter `submitted` only after a fake authoritative result supplies a canonical incident ID/reference.

## Suggested small structure

```text
pyproject.toml
src/agent_k_core/
  __init__.py
  models.py
  transition.py
  runner.py
  stubs.py
tests/
  test_invariants.py
  test_scenarios.py
contracts/generated/
tools/export_schemas.py
docs/PHASE1_IMPLEMENTATION_RECORD.md
```

Adjust this only when a simpler or clearer layout is justified.

## Verification

Run relevant checks from `C:\Projects\ireportAi-agentK-v1`:

- Phase 1 pytest suite
- Python import/compile check
- JSON Schema export/currentness check
- Lint/type check only if you configure one

Do not run install, build, or test commands from `C:\Projects` itself.

## Implementation record

Create:

`C:\Projects\ireportAi-agentK-v1\docs\PHASE1_IMPLEMENTATION_RECORD.md`

Record:

- Implemented files and behavior
- Important decisions
- Results for the six scenarios and invariants
- Exact verification commands and results
- Deferred work
- Known limitations

Do not stop after scaffolding. Finish and verify this small Phase 1 implementation. Do not begin Phase 2 or connect real models, databases, Docker, or apps.

---
