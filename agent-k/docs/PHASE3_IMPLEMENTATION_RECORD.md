# Phase 3 Implementation Record

Date: 2026-08-01

## Scope completed

Phase 3 of the clean Agent K rebuild: the FastAPI transport and the three
authoritative tools (submit report, status lookup, append evidence/correction)
against the shared Supabase backend, behind the already-approved Phase 1/2
contracts. The pure `agent_k_core` coordinator, state machine, effects, and
permissions remain authoritative and unchanged. All Phase 1/2 tests still pass
unmodified.

Concretely added, outside the pure core:

1. **`agent_k_tools` package** — typed authoritative-tool contracts,
   repository boundary, a deterministic in-memory fake repo, and a live
   `SupabaseIncidentRepo` (raw httpx PostgREST; the `supabase` Python SDK is not
   installed in the default interpreter).
2. **`agent_k_api` package** — FastAPI transport (`create_app`), API-key
   middleware with constant-time compare, a body-size limit, redacting JSON
   logging, and a bounded effect runner that executes coordinator effects and
   feeds typed results back through the core transition function.
3. **Deterministic tests** (`test_tools.py`, `test_api.py`) and one gated
   synthetic **live shared-Supabase verification** (`test_live_tools.py`).

No infra was added: no Redis/Celery/Kafka/event bus, no Docker, no new tables
(both `public.incidents` and `public.incident_updates` already exist in the
deployed schema), no worker/agency/assignment/notification mutations, and no
public raw-submit route.

## Files added/changed

Added (all under `C:\Projects\ireportAi-agentK-v1`):

- `src/agent_k_tools/__init__.py` — public tool-package API.
- `src/agent_k_tools/contracts.py` — `SubmitReportInput/Result`,
  `StatusLookupInput/Result`, `AppendUpdate`, `AppendResult`,
  `IncidentNotFoundError`. Frozen, strict, `extra="forbid"` via `ContractModel`.
- `src/agent_k_tools/repo.py` — `IncidentRepository` ABC, deterministic
  `FakeIncidentRepo`, and `SupabaseIncidentRepo` (raw httpx PostgREST).
- `src/agent_k_tools/tools.py` — `submit_report`, `lookup_status`,
  `append_evidence`, `append_correction`.
- `src/agent_k_api/__init__.py` — public API-package export.
- `src/agent_k_api/app.py` — `create_app` and all routes.
- `src/agent_k_api/auth.py` — `ApiKeyMiddleware` (hmac.compare_digest).
- `src/agent_k_api/logging.py` — `configure_logging`, `JsonLogFormatter`,
  `redact_dict`/`redact_text`.
- `src/agent_k_api/runner.py` — `VisionPort`, `ReasoningPort`,
  `CoordinatorSession`, `session_factory`, `_facts_to_submit_input`.
- `tests/test_tools.py` — 11 initial focused tool tests (fake repo).
- `tests/test_api.py` — 13 initial focused API tests (TestClient + fake repo).
- `tests/test_live_tools.py` — one opt-in live test (`@pytest.mark.live`).
- `contracts/generated/*.schema.json` — six new tool-contract schemas (total 16).

Changed (minimal, additive):

- `pyproject.toml` — added `fastapi`, `uvicorn`, `httpx` dependencies; merged
  the duplicated `[tool.setuptools.packages.find]` blocks into one with
  `namespaces=false`.
- `tools/export_schemas.py` — also exports the six Phase 3 tool contracts.

No Phase 1 core file (`src/agent_k_core/*`) or Phase 1/2 test file was modified.

## Endpoint surface

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| GET | `/health` | none | open health check |
| POST | `/v1/conversations` | X-API-Key | create a session |
| GET | `/v1/conversations/{id}` | X-API-Key | current coordinator state |
| POST | `/v1/conversations/{id}/events` | X-API-Key | dispatch one strict Phase 1 event |
| GET | `/v1/incidents/{reference}/status` | X-API-Key | authoritative status lookup |

There is deliberately **no public raw-submit route**: an incident is persisted
only when the coordinator emits its `SubmitReport` effect after explicit
resident confirmation, executed by the injected repository through the
`submit_report` tool.

## How the transport works

`create_app(api_key=..., repo=..., vision=..., reasoning=...)` builds the app
with an `ApiKeyMiddleware` that compares the `X-API-Key` header with the
configured key via `hmac.compare_digest` and returns a generic 401 otherwise
(the middleware config key name mirrors the existing worker reference in
`ireportAI-v1/ai_worker.py`). Only `/health` is exempt.

A `CoordinatorSession` owns one conversation: it applies an inbound event via
the pure `agent_k_core.transition`, then runs any emitted effects in a bounded
loop (max 10). The three permitted Phase 1 effects map to:

- `AnalyzeEvidence` -> vision port (stub by default; Phase 2 adapters injectable)
- `AnswerGeneralQuestion` -> reasoning port (stub by default)
- `SubmitReport` -> authoritative `submit_report` tool against the injected repo

Worker/tool result events are fed back through `transition`, and the core's own
event/effect boundary guarantees result events emit no further effects, so the
loop terminates in one or two iterations. Worker and tool failures are converted
to typed `SubmissionFailed`/uncertain results, never fabricated confident
outcomes. Body size is limited (default 64 KiB, 413 response); the event
endpoint validates via `EVENT_ADAPTER.validate_json` and returns 422 on invalid
payloads.

Structured logs use a JSON formatter; `redact_dict`/`redact_text` scrub known
secret-bearing keys, long phone-like numbers, and signed URLs before anything is
logged. No key value is ever printed.

## Authoritative tools and the repository boundary

`IncidentRepository` is the seam that keeps tools deterministic in the default
suite and real against Supabase in the gated live path.

`FakeIncidentRepo` mirrors the deployed contract exactly:

- references assigned `INC-<year>-<number:05d>`,
- `status='ai_routing'`, `agency_type='unknown'`, `is_fast_report=true`,
- idempotency on `idempotency_key` (partial-unique-index rule: keyless rows are
  never deduped), a replay returns the same incident with `created=False`,
- evidence/corrections append to `incident_updates` only for an existing
  incident (`IncidentNotFoundError` otherwise) and are never overwritten,
- strict unknown-field rejection.

`SupabaseIncidentRepo` talks to the shared Supabase via raw httpx PostgREST
(the `supabase` SDK is not installed in the default interpreter; raw REST keeps
Phase 3 dependency-free of a new SDK). Submission mirrors the resident
fast-report contract (`app/fast-report-summary.tsx`): `agency_type='unknown'`,
`status='ai_routing'`, `is_fast_report=true`, and the row is upserted on
`on_conflict=idempotency_key` with
`Prefer: return=representation,resolution=merge-duplicates`. It first queries
by idempotency key to return `created=False` correctly on replay. Timestamp
strings returned by the REST API are normalized to tz-aware datetimes by a small
`_parse_dt` helper because the strict contracts reject string-to-datetime
coercion.

## Deployed schema notes (verified live)

- `public.incidents` accepts this submit shape: `idempotency_key`,
  `reporter_name`, `reporter_age`, `reporter_phone`, `description`, `latitude`,
  `longitude`, `location_address`, `media_urls`, `agency_type='unknown'`,
  `status='ai_routing'`, `is_fast_report=true`, `created_at`.
- A **server-side geofence trigger** enforces Camarines Norte (`code 23514`,
  message "Emergency reports can only be submitted from inside Camarines
  Norte."). Coordinates must be inside the province boundary (source of truth:
  `ireport_v1/lib/camarinesNorteBoundary.ts`, migration
  `ireport_v1/supabase/migrations/20260715_server_side_geofence.sql`). A polygon
  **vertex** of the extracted geometry was rejected, so the live test uses a
  ray-cast-verified **interior** point `(14.039893481454596, 123.10515171372732)`.
- Additional trigger constraints verified live: `reporter_name` must be at
  least 2 characters, and `reporter_age` must be between 13 and 120 (null
  rejected).
- `public.incident_updates` accepts `incident_id`, `update_type`
  (`attachment`/`correction`), `update_text`, `source` (`citizen`),
  `visible_to_reporter`, `created_at`. `incident_status_history` columns
  (`incident_id`, `status`, `notes`, `changed_by`, `changed_at`) were confirmed
  from admin/citizen read paths but are not written by Phase 3 (status
  mutations remain out of scope).

## Tests and exact commands/results

All commands run from `C:\Projects\ireportAi-agentK-v1` (never from
`C:\Projects`). The default suite uses the deterministic fake repo only.

```bash
PYTHONPATH="C:/Projects/ireportAi-agentK-v1/src" "<USER_HOME>/.workbuddy/binaries/python/envs/default/Scripts/python.exe" -m pytest -c "C:/Projects/ireportAi-agentK-v1/pyproject.toml" "C:/Projects/ireportAi-agentK-v1/tests" -m "not live"
```

Result: `96 passed, 5 deselected` (24 Phase 1 + 48 Phase 2 + 24 Phase 3: 13 API + 11 tool; the 5
deselected are the opt-in live tests).

Phase 1 tests only (unchanged):

```bash
PYTHONPATH="C:/Projects/ireportAi-agentK-v1/src" "<USER_HOME>/.workbuddy/binaries/python/envs/default/Scripts/python.exe" -m pytest -c "C:/Projects/ireportAi-agentK-v1/pyproject.toml" "C:/Projects/ireportAi-agentK-v1/tests/test_scenarios.py" "C:/Projects/ireportAi-agentK-v1/tests/test_invariants.py" "C:/Projects/ireportAi-agentK-v1/tests/test_models.py" "C:/Projects/ireportAi-agentK-v1/tests/conftest.py" -p no:cacheprovider
```

Result: `24 passed` — identical to the Phase 1 audit baseline.

Import and compile checks:

```bash
PYTHONPATH="C:/Projects/ireportAi-agentK-v1/src" "<USER_HOME>/.workbuddy/binaries/python/envs/default/Scripts/python.exe" -m compileall -q "C:/Projects/ireportAi-agentK-v1/src" "C:/Projects/ireportAi-agentK-v1/tools" "C:/Projects/ireportAi-agentK-v1/tests"
```

Result: no output, exit code 0.

Schema export/currentness:

```bash
PYTHONPATH="C:/Projects/ireportAi-agentK-v1/src" "<USER_HOME>/.workbuddy/binaries/python/envs/default/Scripts/python.exe" "C:/Projects/ireportAi-agentK-v1/tools/export_schemas.py"
PYTHONPATH="C:/Projects/ireportAi-agentK-v1/src" "<USER_HOME>/.workbuddy/binaries/python/envs/default/Scripts/python.exe" "C:/Projects/ireportAi-agentK-v1/tools/export_schemas.py" --check
```

Result: `Exported 16 schemas ...` then `Generated schemas are current.`

## Optional live verification (shared Supabase)

`tests/test_live_tools.py` holds one opt-in test behind `@pytest.mark.live`. It
runs only when the capstone-shared credentials are available, and it asserts
ownership isolation up front: `IREPORT_ENV=capstone_shared`,
`AGENT_K_QUEUE_OWNER=local_capstone`, `AGENT_K_QUEUE_WRITES_ENABLED` is falsy
(the clean Agent K never writes to the shared job queue), and `AI_WORKER_ID`
starts with `agent-k-capstone-local-`. It then, with a unique
`local-v2-<uuid>` marker:

1. submits a synthetic non-emergency report inside Camarines Norte,
2. asserts the returned reference starts with `INC-`,
3. looks the status back up (expects `ai_routing`),
4. replays the same idempotency key and asserts it returns the **same**
   incident with `created=False`.

```bash
PYTHONPATH="C:/Projects/ireportAi-agentK-v1/src" "<USER_HOME>/.workbuddy/binaries/python/envs/default/Scripts/python.exe" -m pytest -c "C:/Projects/ireportAi-agentK-v1/pyproject.toml" "C:/Projects/ireportAi-agentK-v1/tests/test_live_tools.py" -m "live" -v
```

Result this session: `1 passed`. The verification created a real row in the
shared (capstone) Supabase instance (`status=ai_routing`,
`agency_type=unknown`, `is_fast_report=true`) and confirmed idempotent replay.
The row is intentionally left in place (test incidents are never deleted).

Debug history worth keeping: the live path was first blocked by the server-side
geofence (Quezon City coords, then a polygon vertex), and then by the
`reporter_age` 13–120 trigger. The test now uses the verified interior point and
`reporter_age=30`. A strict-contract datetime issue surfaced only in the live
path (PostgREST returns ISO strings) and was fixed in `SupabaseIncidentRepo` via
`_parse_dt`; the deterministic fake repo already returned real datetimes, which
is why the default suite never caught it.

## Deferred Phase 4 work

- Docker and deployment of the FastAPI transport.
- Persistent session storage (the in-memory session dict is per-process).
- Resident/admin/responder application integration.
- Production resilience infra: tracing, dashboards, Redis/event buses, service
  discovery.

## Known limitations

- Sessions live in memory (`sessions` dict in `create_app`); a restart loses
  them, and multi-worker deployments would need shared storage.
- The effect runner is synchronous and in-process; no async workers or queues
  were added (kept capstone-sized).
- Live tests depend on real Supabase network/trigger behavior and are not part
  of the default suite.
- Status history, agency dispatch, assignment, and notifications remain out of
  scope (no mutations).
- The `supabase` Python SDK is not used; raw PostgREST keeps the dependency set
  to `fastapi`/`uvicorn`/`httpx`.
- FastAPI TestClient emits a cosmetic `StarletteDeprecationWarning` (httpx vs
  httpx2); it does not affect results.

## C2/C3 remediation addendum (2026-08-01)

The independent Phase 3 audit originally blocked the gate on resident ownership
(C2) and append replay idempotency (C3). The interrupted remediation was
completed and verified as follows.

### Resident ownership boundary

- `SubmitReportInput.reporter_id`, `StatusLookupInput.owner_id`, and
  `AppendUpdate.owner_id` are required non-empty trusted identities.
- `create_app(..., owner_provider=...)` resolves the owner from the authenticated
  request context. Owner values are not accepted from a query parameter, request
  body, or caller-selected header.
- Conversation creation fails closed when no owner can be resolved; every session
  is bound to its resolved owner for later reads/events.
- Submit persists `incidents.reporter_id`; status lookup filters by canonical
  reference/id plus `reporter_id`; append verifies the same owner and writes
  `incident_updates.author_id`.
- Missing and wrong-owner incident status return the same 404. Missing and
  wrong-owner appends raise the same repository not-found type.
- This is the Phase 3 authorization seam. A real Supabase JWT validator remains a
  Phase 4 transport integration and must supply this provider; the shared API key
  alone is never treated as resident identity.

### Durable append replay

- Every evidence/correction append requires a non-empty `operation_key`.
- The repository derives an incident-scoped deterministic positive bigint ID from
  SHA-256 of `(incident_id, operation_key)`, with the high-range bit set to keep it
  away from ordinary sequence values.
- The deployed `incident_updates.id` primary key is the authoritative uniqueness
  constraint. Inserts use `ON CONFLICT (id) DO NOTHING`; a replay reads the
  immutable existing row, validates the incident, owner, type, text, source, and
  visibility, and returns its canonical timestamp with `created=False`.
- The same operation key on different incidents derives different IDs. Reusing a
  key with altered payload is rejected rather than silently overwriting or
  claiming success.

### Final verification

Test ownership after remediation:

| Ownership | Count |
|---|---:|
| Phase 1 deterministic | 24 |
| Phase 2 deterministic | 48 |
| Phase 3 deterministic | 51 (`test_api.py` 26 + `test_tools.py` 25) |
| Full non-live | 123 |
| Live Phase 2 | 4 |
| Live Phase 3 | 1 |
| Total collected | 128 |

Results:

- focused Phase 3 deterministic: **51 passed**;
- full non-live: **123 passed, 5 deselected**;
- generated contract schemas: **16 current**;
- compile, pure-core import, and API lazy heavy-import checks: **passed**;
- gated shared-Supabase live verification: **1 passed**.

The live verification used an existing profile UUID only as the owner/FK target,
created one synthetic non-emergency incident, persisted `reporter_id` and
`author_id`, proved wrong-owner/missing status isolation, appended one evidence
and one correction row, then replayed both through a fresh repository instance.
Both replays returned the original update IDs and authoritative timestamps with
`created=False`; the marker query still returned exactly two rows. No row was
deleted, no queue/cloud ownership changed, and no legacy/app/VPS project was
modified.

PHASE 3 EXIT GATE: PASS AFTER C2/C3 REMEDIATION — ready for independent re-audit before Phase 4 implementation.
