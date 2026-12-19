# Phase 3 Independent Re-Audit Report

**Scope:** Skeptical, independent re-review of Phase 3 of the clean Agent K
implementation at `C:\Projects\ireportAi-agentK-v1`, conducted without assuming
the post-audit C2/C3 remediation is correct.

**Date:** 2026-08-01
**Auditor stance:** Adversarial. Every remediation claim was treated as unproven
until reproduced from source, generated contracts, deterministic tests, or live
runtime behavior.

**Constraints observed:**
- Phase 4 was not started.
- No file was modified in the resident app, legacy Agent K, VPS, cloud workers,
  queue ownership, deployment configuration, or `C:\Projects\ireportAI-v1`.
- No synthetic audit row was deleted. Every probe intentionally omits cleanup.
- No credentials, resident UUIDs, or service-role keys are reproduced here.
  Environment inspection printed variable *names* and derived booleans only.
- This document is additive. `PHASE3_AUDIT_REPORT.md` and
  `PHASE3_IMPLEMENTATION_RECORD.md` were left unchanged as the record of the
  prior audit and the remediation claim.

---

## 1. Files inspected

### Governing documents (read completely)

| File | Purpose in this audit |
|---|---|
| `AGENTS.md` | Architecture rules, report integrity rules, capstone scope limits |
| `docs/LEAN_IMPLEMENTATION_PLAN.md` | Phase 3 scope, exit gate, deferred work, promotion gates |
| `docs/PHASE1_AUDIT_REPORT.md` | Phase 1 pure-core baseline and test count |
| `docs/PHASE2_AUDIT_REPORT.md` | Phase 2 deterministic baseline and test count |
| `docs/PHASE3_IMPLEMENTATION_RECORD.md` | Claimed endpoint surface, test ownership, remediation addendum |
| `docs/PHASE3_AUDIT_REPORT.md` | Prior findings C1/C2/C3, M1–M5, m1–m3, remediation addendum |

### Phase 3 implementation (read completely)

| File | What was checked |
|---|---|
| `src/agent_k_tools/contracts.py` | Required identity/idempotency fields, strict model config, error types |
| `src/agent_k_tools/tools.py` | Owner and `operation_key` are required keyword arguments |
| `src/agent_k_tools/repo.py` | Owner filters, conflict preferences, ID derivation, payload equality |
| `src/agent_k_api/app.py` | Owner resolution, fail-closed branches, event allowlist, provenance limits |
| `src/agent_k_api/runner.py` | `reporter_id` sourcing, effect loop bounds, per-session locking |
| `src/agent_k_api/auth.py` | API-key transport auth, exemptions, generic 401 |
| `src/agent_k_api/logging.py` | Recursive redaction of nested structures |
| `tools/export_schemas.py` | Export set and byte-for-byte `--check` |
| `pyproject.toml` | Dependency pins, packaging, pytest markers |

### Phase 3 tests (read completely)

| File | Tests | What was checked |
|---|---|---|
| `tests/test_tools.py` | 25 | Submit/replay/owner rules, append replay, indistinguishability assertions |
| `tests/test_api.py` | 26 | Fail-closed owner branches, owner-override attempts, forged events, concurrency |
| `tests/test_live_tools.py` | 1 | Environment guards, restart replay, marker row accounting, no deletion |

### Generated contracts (verified programmatically)

All 16 files under `contracts/generated/`. Required-field assertions were read out
of the JSON rather than trusted from the record:

- `submit_report_input.schema.json` — `required` includes `reporter_id`;
  `reporter_age` carries `{minimum: 13, maximum: 120}`; `additionalProperties: false`
- `status_lookup_input.schema.json` — `required` includes `owner_id`
- `append_update.schema.json` — `required` is
  `['created_at','incident_id','operation_key','owner_id','update_text','update_type']`
- `append_result.schema.json`, `submit_report_result.schema.json` — `created`
  present with `default: true`, correctly absent from `required` for a defaulted
  Pydantic field

### Read-only external references (inspected, never modified)

| File | Why |
|---|---|
| `C:\Projects\ireport_v1\supabase\INCIDENTS_TABLE.sql` | Deployed `incident_updates` DDL and constraints |
| `C:\Projects\ireport_v1\reference\schema.sql` | Confirms `id bigint DEFAULT nextval(...)` and PK |
| `C:\Projects\ireport_v1\supabase\migrations\20260603_idempotency_key.sql` | Partial unique index on `incidents.idempotency_key` |

### Temporary adversarial probes (outside the project tree, since removed)

| File | Purpose |
|---|---|
| `%TEMP%\reaudit_probe.py` | Live append conflict/immutability/replay/range probe |
| `%TEMP%\reaudit_probe2.py` | Raw conflicting POST on `incidents.idempotency_key` |
| `%TEMP%\reaudit_probe3.py` | Lost-pre-read-race simulation through the production submit path |

---

## 2. Exact commands and results

Interpreter used for all runs:
`<USER_HOME>/.workbuddy/binaries/python/envs/default/Scripts/python.exe`
Working directory: `C:\Projects\ireportAi-agentK-v1`

### 2.1 Focused Phase 3 deterministic tests

```
python -m pytest -c pyproject.toml tests/test_tools.py tests/test_api.py -m "not live"
```
Result: **51 passed**

### 2.2 Full non-live suite

```
python -m pytest -c pyproject.toml -m "not live"
```
Result: **123 passed, 5 deselected**

### 2.3 Collect-only

```
python -m pytest -c pyproject.toml --collect-only
```
Result: **128 tests collected**, distributed as:

| File | Collected |
|---|---|
| `tests/test_api.py` | 26 |
| `tests/test_invariants.py` | 13 |
| `tests/test_live_tools.py` | 1 |
| `tests/test_live_workers.py` | 4 |
| `tests/test_models.py` | 5 |
| `tests/test_scenarios.py` | 6 |
| `tests/test_tools.py` | 25 |
| `tests/test_workers.py` | 48 |
| **Total** | **128** |

### 2.4 Byte-compile

```
python -m compileall -q src tools tests
```
Result: exit code **0**, no output.

### 2.5 Schema currentness

```
python tools/export_schemas.py --check
```
Result: `Generated schemas are current.` exit code **0**

### 2.6 Gated live Phase 3 test

Guard preconditions were checked before running. All passed:
`IREPORT_ENV=capstone_shared`, `AGENT_K_QUEUE_OWNER=local_capstone`,
`AGENT_K_QUEUE_WRITES_ENABLED=0`, `AGENT_K_SCHEDULER_ENABLED=0`,
`AI_WORKER_ID` carrying the required `agent-k-capstone-local-` prefix.

```
python -m pytest -c pyproject.toml tests/test_live_tools.py -m live
```
Result: **1 passed in 4.38s**

### 2.7 Regression baselines (run separately for attribution)

```
python -m pytest -c pyproject.toml tests/test_scenarios.py tests/test_invariants.py tests/test_models.py
```
Result: **24 passed**

```
python -m pytest -c pyproject.toml tests/test_workers.py -m "not live"
```
Result: **48 passed**

### 2.8 Architecture boundary probes (runtime import inspection)

Importing `agent_k_core` plus `models`, `transition`, `stubs` and then inspecting
`sys.modules` for `fastapi`, `httpx`, `starlette`, `torch`, `transformers`,
`supabase`, `agent_k_api`, `agent_k_tools`, `agent_k_workers`, `requests`,
`google`:

```
core leaked: []
```

Importing `agent_k_api` plus `app`, `runner`:

```
torch loaded: False
transformers loaded: False
peft loaded: False
PIL loaded: False
numpy loaded: False
agent_k_workers loaded: False
```

Cross-import grep of `src/agent_k_core` and `src/agent_k_workers` for
`agent_k_tools|agent_k_api`:

```
NO CROSS IMPORT
```

---

## 3. Test-count reconciliation

The implementation record claims Phase 1 24, Phase 2 deterministic 48, Phase 3
deterministic 51 (`test_api.py` 26 + `test_tools.py` 25), full non-live 123, total
collected 128. Independently reproduced:

| Bucket | Claimed | Measured | Verdict |
|---|---|---|---|
| Phase 1 pure core (`test_scenarios`, `test_invariants`, `test_models`) | 24 | 24 | Reconciles |
| Phase 2 deterministic (`test_workers`) | 48 | 48 | Reconciles |
| Phase 3 deterministic (`test_tools` 25 + `test_api` 26) | 51 | 51 | Reconciles |
| Phase 2 live (`test_live_workers`) | 4 | 4 | Reconciles |
| Phase 3 live (`test_live_tools`) | 1 | 1 | Reconciles |
| Full non-live | 123 | 123 passed, 5 deselected | Reconciles |
| Total collected | 128 | 128 | Reconciles |

Arithmetic closes: 24 + 48 + 51 = 123 non-live; 123 + 4 + 1 = 128 collected. The
5 deselected under `-m "not live"` are exactly the 4 Phase 2 live plus 1 Phase 3
live tests. **No unaccounted or double-counted tests.**

The project is not a git repository (`fatal: not a git repository`), so "tests
remain unchanged" could not be established from version history. It was instead
established by reading `test_scenarios.py`, `test_invariants.py`, `test_models.py`,
and `test_workers.py` and confirming they contain no Phase 3 imports
(`agent_k_api`, `agent_k_tools`) and no ownership or operation-key assertions —
i.e. the Phase 1/2 suites were not edited to accommodate Phase 3 behavior.

---

## 4. C2 — Resident ownership verdict

### 4.1 Claim-by-claim result

| # | Remediation claim | Independent result |
|---|---|---|
| 1 | Resident identity supplied only through an injected trusted request owner resolver | **VERIFIED.** `create_app(..., owner_provider=None)`; `_resolve_owner` (app.py:68) is the sole owner source |
| 2 | Conversations bound to the resolved owner | **VERIFIED.** app.py:93 rejects when `session.owner_id != owner_id`; owner switch after creation → 404 |
| 3 | Conversation creation fails closed without an owner | **VERIFIED FOR `None`; GAP FOR FALSY-NON-`None`** (see G3) |
| 4 | Submit persists `reporter_id` | **VERIFIED.** runner.py:98 `reporter_id=owner_id`; repo.py:312 writes it; live row carried the trusted owner |
| 5 | Status lookup filters by identifier plus `reporter_id` | **VERIFIED.** repo.py:360 unconditionally appends `reporter_id=eq.<owner>` |
| 6 | Append verifies the same owner and writes `author_id` | **VERIFIED.** repo.py:387–391 owner-filtered verify; repo.py:413 `author_id = owner_id` |
| 7 | Wrong-owner and missing status produce identical 404 | **VERIFIED.** Identical status code *and* identical body `{'detail': 'incident not found'}` |
| 8 | Wrong-owner and missing append produce the same repository error | **VERIFIED.** Both raise `IncidentNotFoundError`; `type(e1) is type(e2)` → `True`, live and offline |
| 9 | Caller-selected query params, event fields, or identity headers cannot choose the owner | **VERIFIED.** See 4.2 |

### 4.2 Owner-override attack surface (adversarial)

Every attempt below was driven through the real HTTP surface with a fixed
`owner_provider` returning `resident-A`, and the persisted `reporter_id` was read
back from the repository:

| Attack vector | Outcome |
|---|---|
| `?owner_id=resident-B` on the status endpoint | **404** — query param ignored, no owner change |
| `X-Resident-ID: resident-B` header | **404** — header is not an identity source |
| `Authorization: Bearer attacker` | No effect; API-key middleware is separate and the owner still resolved to `resident-A` |
| Injected fact literally named `reporter_id` | Persisted `reporter_id` remained `'resident-A'`; `_facts_to_submit_input` never reads owner from facts |
| Extra `owner_id` field in the event body | **422** `{'detail': 'invalid event payload'}` — strict `extra="forbid"` |
| Conversation created as owner A, then read as owner B | **404** `{'detail': 'conversation not found'}` |

Full-flow confirmation: after driving `start_report → clarification_answered →
request_final_confirmation → confirm_submission` to `submitted`, the persisted
incident carried `reporter_id == 'resident-A'` with no client influence.

### 4.3 Service-role, RLS, and auth-representation checks

- **Service-role never relies on RLS alone: VERIFIED.** `_headers()` sends the
  service-role key as both `apikey` and `Bearer`, which bypasses RLS. Every
  read/verify path therefore applies an explicit `reporter_id` filter in
  application code (repo.py:360), and append derives `author_id` from the trusted
  owner rather than the payload. The owner rule is enforced above the database.
- **API-key auth is not misrepresented as resident auth: VERIFIED.**
  `auth.py` authenticates one trusted transport client via
  `hmac.compare_digest`, exempts only `/health`, and returns a generic 401 with
  `WWW-Authenticate: ApiKey`. It never sets an owner. Resident identity comes
  exclusively from `owner_provider`.
- **Supabase JWT validation still identified as Phase 4: VERIFIED.**
  `PHASE3_IMPLEMENTATION_RECORD.md:271` states the seam requires a real Supabase
  JWT validator in Phase 4, and `PHASE3_AUDIT_REPORT.md:299/477/511` repeat the
  deferral. The documentation does not overstate Phase 3's identity guarantee.

### 4.4 The submit conflict path (new finding, decisive)

The claims above cover status and append. The **submit** path was examined with
the same skepticism and does **not** hold.

`submit_incident` (repo.py:284–330) enforces ownership only through a *pre-read*
(`_find_by_idempotency_key`, line 288) and then posts with:

```python
params={"on_conflict": "idempotency_key"},
headers={..., "Prefer": "return=representation,resolution=merge-duplicates"},
```

`resolution=merge-duplicates` is PostgREST's `ON CONFLICT ... DO UPDATE`. If the
pre-read misses — the exact race the in-code comment acknowledges — the insert
does not fail and does not no-op; it **overwrites the existing row**.

Reproduced through the production `submit_report` path with only
`_find_by_idempotency_key` stubbed to return `None` (i.e. simulating the lost
pre-read race, changing nothing else):

```
A owner-A submit created: True
B sequential cross-owner submit rejected: True
C raced submit returned created: True
C raced submit returned the SAME incident id: True
D rows for this key: 1
D owner reassigned from A to B by the raced submit: True
D description overwritten: True
D reporter_name overwritten: True
D original owner retained: False
```

Independently corroborated by a raw conflicting POST on the same
`idempotency_key` with an altered payload and `resolution=merge-duplicates`:
returned **200 with 1 row**, and read-back showed `description`, `reporter_name`,
`reporter_age`, **and `reporter_id`** all replaced.

This is an ownership-takeover primitive: a second submit that reaches the
conflict path can silently reassign an existing incident to a different
`reporter_id` and rewrite its resident-facing content, while reporting
`created=True` for a row it did not create. It directly disproves remediation
claim 13 for the submit path.

### 4.5 C2 verdict

**C2 verdict: PARTIALLY REMEDIATED — NOT PASSED.**

The transport, conversation-binding, status-lookup, and append-ownership seams are
genuinely fixed and adversarially confirmed. The submit conflict path is not: it
remains a destructive `DO UPDATE` guarded only by a race-defeatable pre-read, and
it can overwrite `reporter_id`. Ownership is therefore not durably enforced across
all authoritative operations.

---

## 5. C3 — Append replay idempotency verdict

### 5.1 Claim-by-claim result

| # | Remediation claim | Independent result |
|---|---|---|
| 10 | Append requires `operation_key` | **VERIFIED.** `AppendUpdate.operation_key: NonEmptyStr`; required in `append_update.schema.json`; required kwarg in `tools.py` |
| 11 | Deterministic high-range bigint ID derived from `incident_id` + `operation_key` | **VERIFIED.** repo.py `_update_id` = SHA-256, masked to 62 bits, bit 62 set |
| 12 | Deployed `incident_updates.id` PK is the durable uniqueness rule | **VERIFIED.** `id BIGSERIAL PRIMARY KEY` is the only uniqueness constraint on the table; `on_conflict=id` targets it |
| 13 | Insert conflicts do not overwrite the original row | **VERIFIED FOR APPEND; DISPROVEN FOR SUBMIT** (see 4.4) |
| 14 | Exact replay returns the canonical existing row with `created=False` | **VERIFIED**, including across a fresh repository instance |
| 15 | Same operation key with changed payload is rejected | **VERIFIED.** `RuntimeError("append operation key conflicts...")`; original row unchanged |
| 16 | Same operation key on different incidents cannot alias | **VERIFIED.** Distinct derived IDs offline and live |

### 5.2 Adversarial append behavior (live, against the shared capstone Supabase)

| Check | Result |
|---|---|
| First append | `created=True`; returned ID equals `_update_id(incident_id, operation_key)` |
| **Raw duplicate POST with tampered payload** (`update_type=correction`, `source=agency`, `visible_to_reporter=False`, altered text) under `resolution=ignore-duplicates` | **201 with 0 rows returned**; read-back showed the original row completely unchanged (`attachment` / `citizen` / `True` / original text) |
| Same-process exact replay | `created=False`, same `update_id`, same `appended_at` |
| **Fresh `SupabaseIncidentRepo` instance** exact replay | `created=False`, same `update_id`, same `appended_at` — no in-process state involved |
| Row count after replays | Exactly **1** row created by the probe; no `TAMPERED` row exists |
| Different operation keys | Distinct rows, distinct IDs |
| Same key on two different incidents | Distinct IDs (derivation includes `incident_id`) |
| Key reuse with changed text / type / source / visibility / owner | Rejected; original row never modified |
| Lost-race simulation through the production `append_update` path | Changed payload → `RuntimeError("append operation conflict did not resolve safely")`; exact payload → `created=False` with identical ID and timestamp |
| `created_at` provenance | Database-derived on both creation and replay; the value did not match the probe clock and was identical across replays |

The read-back validation is genuinely complete rather than cosmetic: `_same_update`
compares `incident_id`, `update_type`, `update_text`, `source`,
`visible_to_reporter`, **and** `author_id`, so a replay is only accepted when the
persisted row is the same command by the same owner.

### 5.3 Derivation analysis

```python
def _update_id(incident_id: str, operation_key: str) -> int:
    digest = hashlib.sha256(f"{incident_id}\0{operation_key}".encode("utf-8")).digest()
    return (int.from_bytes(digest[:8], "big") & ((1 << 62) - 1)) | (1 << 62)
```

- **Signed-bigint range: SAFE.** Output is confined to `[2^62, 2^63)`. All sampled
  IDs were verified inside that interval and below `2^63 - 1`, so no value can
  overflow a PostgreSQL signed `bigint`.
- **BIGSERIAL interaction: SAFE.** `nextval` starts at 1 and would need ~4.6
  quintillion rows to reach `2^62`. The derived domain and the sequence domain
  cannot realistically intersect, so client-assigned IDs never collide with
  server-assigned ones.
- **Collision domain: ACCEPTABLE.** 62 bits of SHA-256 prefix. At capstone
  volumes the birthday probability is negligible.
- **Cross-incident isolation: CORRECT.** `incident_id` participates in the digest,
  so the same operation key on two incidents yields unrelated IDs.
- **Minor: null-separator ambiguity.** `_update_id('a', 'b\0c')` equals
  `_update_id('a\0b', 'c')` → `True`. This is theoretical only, because
  `incident_id` is a UUID and cannot contain `\0`. Recorded as a robustness note
  (G4), not a blocker. A length-prefixed encoding would remove it.

### 5.4 C3 verdict

**C3 verdict: REMEDIATED — PASSED.**

Every C3 requirement was independently reproduced, including the two hardest ones:
that `resolution=ignore-duplicates` really maps to an immutable `DO NOTHING`
(proven by a tampered duplicate POST returning zero rows and leaving the original
untouched), and that idempotency survives process restart because uniqueness is
enforced by the database primary key rather than by any in-memory cache.

---

## 6. Database uniqueness and conflict verdict

| Table | Uniqueness rule | Conflict preference in use | Semantics | Verdict |
|---|---|---|---|---|
| `incident_updates` | `id BIGSERIAL PRIMARY KEY` (only uniqueness constraint on the table; no triggers) | `on_conflict=id` + `resolution=ignore-duplicates` | `ON CONFLICT DO NOTHING` — **immutable** | **CORRECT** |
| `incidents` | `idx_incidents_idempotency_key_unique ON (idempotency_key) WHERE idempotency_key IS NOT NULL` | `on_conflict=idempotency_key` + `resolution=merge-duplicates` | `ON CONFLICT DO UPDATE` — **destructive** | **INCORRECT for an idempotent submit** |

Both rules were confirmed against deployed DDL, not inferred:
`INCIDENTS_TABLE.sql:207–216` and `reference/schema.sql:69–77` for the
`incident_updates` primary key and CHECK constraints, and
`20260603_idempotency_key.sql` for the partial unique index.

Both semantics were confirmed empirically rather than from documentation. A
tampered duplicate POST to `incident_updates` returned 201 with zero rows and
changed nothing. A tampered duplicate POST to `incidents` on the same
`idempotency_key` returned 200 with one row and replaced the row's contents,
including `reporter_id`.

**Verdict: the append-path uniqueness guarantee is sound and authoritative at the
database layer. The submit-path conflict rule is unsound — it is configured for a
merge, not for idempotent deduplication, and the only thing preventing a
destructive merge is a non-atomic application pre-read.**

---

## 7. Live restart-replay result

Command: `python -m pytest -c pyproject.toml tests/test_live_tools.py -m live`
Result: **1 passed in 4.38s**

Guards satisfied before execution: `IREPORT_ENV=capstone_shared`,
`AGENT_K_QUEUE_OWNER=local_capstone`, `AI_WORKER_ID` prefix
`agent-k-capstone-local-`, `AGENT_K_QUEUE_WRITES_ENABLED=0`,
`AGENT_K_SCHEDULER_ENABLED=0`. The test's own `_ownership_isolation_ok` assertions
were read and confirmed to check exactly these, so the gate is not decorative.

Observed live behavior:

- One owner-bound synthetic incident submitted with a server-derived `reporter_id`.
- Owned status lookup **found** the incident.
- Wrong-owner status lookup **absent**; missing-reference status lookup **absent**;
  both indistinguishable.
- Submit replay returned `created=False` with the same incident ID.
- One evidence append and one correction append, each `created=True`.
- Both replayed through a **newly constructed `SupabaseIncidentRepo`** — a genuine
  process-state-free restart simulation — returning `created=False` with
  **identical `update_id` and identical `appended_at`**.
- Exactly **2** marker `incident_updates` rows remained, with correct `author_id`,
  `source`, and `visible_to_reporter`.
- The test's `finally` block deletes nothing, as required.

Beyond the suite, independent probes created three clearly marked synthetic
incidents plus a small number of marker `incident_updates` rows in the shared
capstone Supabase. **All were intentionally left in place.** No row was deleted at
any point in this audit.

**Live restart-replay verdict: PASSED.** Durable, database-backed append
idempotency across process boundaries is confirmed empirically, not just by unit
test.

---

## 8. Security and correctness gaps

### G1 — BLOCKER: submit conflict path performs a destructive merge that can reassign incident ownership

**Location:** `src/agent_k_tools/repo.py:313–319` (`resolution=merge-duplicates`,
`on_conflict=idempotency_key`).

**Nature:** The submit idempotency guard is an application-level pre-read
(`_find_by_idempotency_key`, line 288) followed by a non-atomic insert configured
as `ON CONFLICT DO UPDATE`. The pre-read and the insert are not one transaction.
Whenever the pre-read misses — concurrent submits, a retry after a lost response,
a restarted process racing itself — the conflict path silently overwrites the
existing incident.

**Confirmed impact,** reproduced through the production `submit_report` path with
only the pre-read window stubbed:

- `reporter_id` reassigned from owner A to owner B on an existing incident.
- `description`, `reporter_name`, and `reporter_age` overwritten.
- Returned `created=True` for a row it did not create.
- Only 1 row exists, so there is no audit trace of the original content.

**Why this is a blocker rather than a note:** it defeats the C2 ownership
guarantee for the one operation that establishes ownership, it defeats claim 13,
and it violates the `AGENTS.md` report-integrity rule that a submitted report is
never overwritten. It is also a cross-resident data-integrity issue, not merely a
race-condition inefficiency.

**Direction for remediation (not applied — this is an audit):** use
`resolution=ignore-duplicates` on `incidents` as well, then read back by
`idempotency_key` and validate the full original command and owner before
returning `created=False` — i.e. the pattern `append_update` already implements
correctly. The `reporter_id` of an existing incident must never be writable by a
submit.

### G2 — MAJOR: no deterministic unit coverage for `SupabaseIncidentRepo`

`grep` confirms `SupabaseIncidentRepo` appears only in `tests/test_live_tools.py`
(lines 21, 86, 196). The entire conflict-resolution, replay, read-back-validation,
and timestamp-parsing surface of the production repository is exercised **only** by
the single gated live test. The 51 deterministic Phase 3 tests all run against
`FakeIncidentRepo`, which mirrors the intended rules — which is precisely why they
did not catch G1: the fake implements the *correct* immutable semantics that the
real Supabase submit path does not.

This is a structural gap in the verification strategy, not just missing tests. A
transport-stubbed unit test of `SupabaseIncidentRepo` (asserting the exact
`Prefer` header, `on_conflict` target, and conflict-response handling for both
tables) would have surfaced G1 without live credentials.

### G3 — MINOR: falsy-but-not-`None` owner causes fail-open creation and an uncontrolled 500

The fail-closed branches test `if owner_id is None` (app.py:93, 116, 187). An
`owner_provider` returning `''` therefore bypasses them:

| Request | Observed |
|---|---|
| `POST /v1/conversations` | **201** — conversation created without a real resident identity |
| `GET /v1/conversations/{id}` | **200** — reachable |
| `GET /v1/incidents/{ref}/status` | **500 "Internal Server Error"** — `''` passes the `None` check, then `StatusLookupInput.owner_id: NonEmptyStr` raises an unhandled `ValidationError` |
| Owner `'   '` (whitespace) | 404 / 404 — validates, then simply matches nothing |

**Data integrity is not breached:** the empty-owner submit flow terminates in
`recoverable_error` with `incident count: 0`, so no incident is written under an
empty owner. The impact is a fail-open conversation surface and an uncontrolled
500 that leaks an internal failure mode. Remediation is a truthiness check plus
normalization at the seam (`if not owner_id`), and rejecting whitespace-only
owners.

### G4 — MINOR: null-separator ambiguity in `_update_id`

`_update_id('a', 'b\0c') == _update_id('a\0b', 'c')` → `True`. Unreachable in
practice because `incident_id` is a UUID. A length-prefixed digest input would
eliminate the ambiguity.

### G5 — TRIVIAL: dead constant

`_SUBMIT_FACT_KEYS` (`src/agent_k_api/runner.py:50`) is defined and never
referenced anywhere in `src` or `tests`. Harmless, but in a security-sensitive
file a dead allowlist-shaped constant invites the false impression that fact-key
filtering is enforced there. Delete it or use it.

---

## 9. Phase 1 and Phase 2 regression verdicts

### Phase 1 (pure deterministic core)

- `tests/test_scenarios.py` (6) + `tests/test_invariants.py` (13) +
  `tests/test_models.py` (5) = **24 passed**, matching the Phase 1 audit baseline
  exactly.
- Purity re-verified at runtime, not assumed: importing `agent_k_core` and its
  submodules leaked **no** `fastapi`, `httpx`, `starlette`, `torch`,
  `transformers`, `supabase`, `agent_k_api`, `agent_k_tools`, `agent_k_workers`,
  `requests`, or `google` modules (`core leaked: []`).
- No Phase 3 imports or ownership assertions were introduced into the Phase 1
  tests.

**Phase 1 regression verdict: PASSED.**

### Phase 2 (deterministic worker adapters)

- `tests/test_workers.py` = **48 passed**, matching the Phase 2 audit baseline
  (documented growth 36 → 44 → 48).
- `grep` of `src/agent_k_core` and `src/agent_k_workers` for
  `agent_k_tools|agent_k_api` → `NO CROSS IMPORT`. Workers still cannot reach
  authoritative tools, so the untrusted-worker boundary is intact.
- Importing `agent_k_api` does not eagerly load `torch`, `transformers`, `peft`,
  `PIL`, or `numpy`, and does not load `agent_k_workers` at all.

**Phase 2 regression verdict: PASSED.**

### Architecture and scope boundaries (group C)

| Requirement | Verdict |
|---|---|
| Core imports no FastAPI / Supabase / httpx / worker adapters / provider SDKs / application code | **PASSED** (runtime `sys.modules` inspection) |
| API import does not eagerly load torch or transformers | **PASSED** |
| Models/workers cannot invoke authoritative tools | **PASSED** (no cross-import; forged submit effect raises `PermissionError`) |
| Submission requires coordinator permission and explicit resident confirmation | **PASSED** (`_execute` re-checks conversation, scope, expected state, active operation, cancellation, pending help, `resident_confirmed`, and idempotency-key match) |
| Evidence/correction remain append-only; never create, overwrite, reroute, assign, reject, resolve, or close | **PASSED** for the append path — only `post`/`get` verbs exist in `repo.py`; no PATCH/DELETE; no `status_history`, assignment, or notification writes. Note the **submit** path can effectively overwrite via merge (G1), but that is the submit operation, not the append operation |
| No new infrastructure or speculative database subsystem introduced | **PASSED** — reuses deployed `incidents` / `incident_updates`, the existing partial unique index, and the existing PK; no new tables, migrations, queues, or services |
| Generated schemas current and accurately require `reporter_id`, `owner_id`, `operation_key`, `created` where applicable | **PASSED** — `--check` clean; required-field sets read directly from the JSON |

---

## 10. Overall Phase 3 code-readiness verdict

**NOT READY.**

The Phase 3 code is in substantially better shape than the prior audit found. C1
(forged internal events) is fixed. C3 (append replay idempotency) is fully and
durably fixed, and the ownership seam for transport, conversation binding, status
lookup, and append is fixed and adversarially confirmed — including the harder
indistinguishability requirements that the prior audit specifically failed.

It is nevertheless not ready, for one reason that is not a matter of degree: the
authoritative submit operation is configured so that a conflicting insert performs
a destructive merge, and that merge can rewrite `reporter_id`. The single
operation that establishes resident ownership is the one operation where ownership
is not durably enforced. G1 is a correctness and cross-resident data-integrity
defect in the authoritative mutation path, and G2 explains why the existing 51
deterministic tests cannot be relied on to catch it — they all run against a fake
that implements the correct semantics.

## 11. Overall Phase 3 live-runtime-readiness verdict

**NOT READY.**

Live runtime behavior was verified against the shared capstone Supabase and much
of it is correct: guards hold, owner-filtered status works, wrong-owner and
missing outcomes are indistinguishable, appends are immutable under conflict,
restart replay returns identical canonical IDs and database-derived timestamps,
and row accounting is exact.

The blocker is live-specific and was reproduced live. Against the real deployed
`incidents` table, a conflicting submit returned **200 with one row** and replaced
`description`, `reporter_name`, `reporter_age`, and `reporter_id`. The same
outcome was reproduced through the production `submit_report` path with only the
pre-read race window simulated. Because the exposure grows with concurrency and
retry — precisely the conditions of real resident traffic and offline queue flush
— live deployment is where this defect is most likely to fire, not least.

The Phase 3 exit gate in `LEAN_IMPLEMENTATION_PLAN.md` requires "exactly one
incident and canonical receipt result for one confirmed submission." The happy
path satisfies it. The conflict path satisfies the row count while silently
violating the identity of that row, which is not the guarantee the gate intends.

## 12. Summary of verdicts

| Item | Verdict |
|---|---|
| Test-count reconciliation | Reconciles exactly (24 / 48 / 51 / 123 / 128) |
| C1 forged internal events (prior blocker) | FIXED |
| C2 resident ownership | **PARTIALLY REMEDIATED — NOT PASSED** (submit conflict path) |
| C3 append replay idempotency | REMEDIATED — PASSED |
| Database uniqueness/conflict — `incident_updates` | CORRECT (immutable DO NOTHING) |
| Database uniqueness/conflict — `incidents` | **INCORRECT** (destructive DO UPDATE) |
| Live restart-replay | PASSED |
| Phase 1 regression | PASSED |
| Phase 2 regression | PASSED |
| Architecture boundaries | PASSED |
| Schema currentness | PASSED |
| Phase 3 code readiness | **NOT READY** |
| Phase 3 live-runtime readiness | **NOT READY** |

Remediation claims 1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16 verified.
Claim 3 verified only for `None`. **Claim 13 disproven for the submit path.**

Blockers to clear before Phase 4 may be planned:

1. **G1** — replace `resolution=merge-duplicates` on `incidents` with immutable
   conflict handling plus full read-back validation, and make `reporter_id`
   non-overwritable by any submit. Prove it with a lost-pre-read-race test.
2. **G2** — add deterministic transport-stubbed unit coverage for
   `SupabaseIncidentRepo` so both tables' conflict semantics are asserted without
   live credentials.
3. **G3** — make the ownership seam fail closed on any falsy or whitespace-only
   owner, and return a controlled 404 instead of a 500.

PHASE 3 EXIT GATE: NOT PASSED — submit conflict path uses `resolution=merge-duplicates` and can overwrite an existing incident's `reporter_id`, `description`, `reporter_name`, and `reporter_age` (reproduced through the production submit path under a lost-pre-read race), disproving remediation claim 13 and leaving resident ownership unenforced on the operation that establishes it; `SupabaseIncidentRepo` conflict/replay semantics have no deterministic test coverage (live-only); and the ownership seam fails open for a falsy-but-not-`None` owner, returning 201 on conversation creation and an uncontrolled 500 on status lookup.

---

# Post-re-audit remediation (G1 / G2 / G3)

The three blockers named above were fixed after the re-audit. The verdicts and the
gate line above are preserved unchanged as the record of the state at audit time.

## Changes applied

**G1 — submit conflict path is now immutable.** `SupabaseIncidentRepo.submit_incident`
posts with `Prefer: return=representation,resolution=ignore-duplicates` instead of
`merge-duplicates`, on the same `on_conflict=idempotency_key` target. The
pre-read is now explicitly documented as a fast path rather than the guarantee.
When the insert returns zero rows — meaning it lost the race against a concurrent
or restarted submission — the winning row is read back and passed through a new
`_same_incident()` validator before any receipt is issued. A different owner, or
the same key carrying different resident content, raises
`RuntimeError("submission operation conflicts with an existing report")` instead of
merging. `reporter_id` can no longer be reassigned by any submit.

`_same_incident()` compares `reporter_id`, `idempotency_key`, `reporter_name`,
`reporter_age`, and `description`. It deliberately excludes `created_at`, because a
legitimate offline sync replays the same confirmed report with a later effect
timestamp, and excludes latitude/longitude, because PostgREST returns them as its
own numeric types rather than the submitted floats.

`_find_by_idempotency_key` now selects the columns that validation needs
(`reporter_name`, `reporter_age`, `description`) in addition to the identity
columns. `FakeIncidentRepo.submit_incident` was switched to the same
`_same_incident()` rule so the fake and the real adapter cannot diverge again.

**G2 — deterministic coverage for the real repository.** New file
`tests/test_supabase_repo.py` (20 tests) exercises `SupabaseIncidentRepo` through
an in-memory PostgREST simulator (`FakePostgrest`) with no network and no
credentials. The simulator enforces both deployed uniqueness rules and, critically,
honors the `Prefer: resolution=...` header the way PostgREST actually does:
`ignore-duplicates` returns zero rows and leaves the stored row untouched, while
`merge-duplicates` overwrites it. Coverage includes the exact `Prefer` header and
`on_conflict` target for both tables, submit replay, fresh-instance replay,
offline-sync replay with a later timestamp, cross-owner and changed-content
rejection, both lost-race branches, owner-filtered status, append immutability,
distinct/cross-incident operation keys, wrong-owner vs missing indistinguishability,
HTTP-verb restriction, and the bigint range.

The harness was verified to actually detect the original defect rather than merely
pass: forcing the transport back to `merge-duplicates` reproduces the exact G1
failure (`owner overwritten under merge: True`, `description overwritten under
merge: True`). A regression that reintroduces a merge on an authoritative write now
fails without live credentials.

**G3 — ownership seam fails closed on blank owners.** `_resolve_owner` in
`app.py` now rejects non-string values, strips whitespace, and normalizes any
falsy result to `None`, so every downstream `owner_id is None` check fails closed.
`POST /v1/conversations` with a blank owner returns 401 `resident identity required`
instead of 201, and the status endpoint returns a controlled 404 instead of the
previous uncontrolled 500. A trimmed non-blank owner still resolves normally.

**G4 / G5 — cleared as well.** `_update_id` now length-prefixes the incident id
(`f"{len(incident_id)}:{incident_id}\0{operation_key}"`), removing the
null-separator ambiguity; the previously dead `_SUBMIT_FACT_KEYS` constant was
deleted from `runner.py`.

## New and changed tests

| File | Change |
|---|---|
| `tests/test_supabase_repo.py` | **New**, 20 tests (see G2 above) |
| `tests/test_api.py` | +4: blank-owner fail-closed parametrized over `""`, `"   "`, `"\t\n"`, plus owner trimming (26 → 30) |
| `tests/test_tools.py` | +1: submit replay with changed content is rejected and the fake's row stays byte-identical (25 → 26) |
| `tests/test_live_tools.py` | +1 assertion block: live lost-pre-read race against the real deployed unique index, proving the row keeps its owner and content and that no second row appears |

## Post-fix verification

| Command | Result |
|---|---|
| `pytest -c pyproject.toml tests/test_tools.py tests/test_api.py tests/test_supabase_repo.py` | **76 passed** |
| `pytest -c pyproject.toml -m "not live"` | **148 passed, 5 deselected** |
| `pytest -c pyproject.toml --collect-only` | **153 collected** |
| `pytest -c pyproject.toml tests/test_scenarios.py tests/test_invariants.py tests/test_models.py` | **24 passed** (Phase 1 baseline unchanged) |
| `pytest -c pyproject.toml tests/test_workers.py -m "not live"` | **48 passed** (Phase 2 baseline unchanged) |
| `python -m compileall -q src tools tests` | exit **0** |
| `python tools/export_schemas.py --check` | `Generated schemas are current.` exit **0** (16 schemas regenerated after the docstring changes) |
| `pytest -c pyproject.toml tests/test_live_tools.py -m live` | **1 passed in 3.44s** |

Post-fix test-count reconciliation:

| Bucket | Before | After |
|---|---|---|
| Phase 1 pure core | 24 | 24 |
| Phase 2 deterministic | 48 | 48 |
| Phase 3 deterministic (`test_tools` + `test_api` + `test_supabase_repo`) | 51 | 26 + 30 + 20 = **76** |
| Non-live total | 123 | **148** |
| Live (Phase 2 4 + Phase 3 1) | 5 | 5 |
| Total collected | 128 | **153** |

Arithmetic closes: 24 + 48 + 76 = 148 non-live; 148 + 5 = 153 collected.

## Post-fix re-verification of the failed items

- `grep` for `merge-duplicates` across `src/` returns **no matches**. Both
  authoritative writes now use `ignore-duplicates`.
- Only `post` and `get` verbs remain in `repo.py`; no PATCH/DELETE was introduced.
- Generated schemas confirm the required-field sets are unchanged:
  `submit_report_input` still requires `reporter_id`, `status_lookup_input`
  requires `owner_id`, `append_update` requires `operation_key` and `owner_id`,
  `reporter_age` bounds remain 13–120, `additionalProperties: false` throughout.
- Architecture boundaries re-verified at runtime after the edits: `core leaked: []`;
  API import loads no `torch` / `transformers` / `peft` / `PIL` / `numpy` and does
  not load `agent_k_workers`.
- The live test's new race block ran against the real deployed
  `idx_incidents_idempotency_key_unique` index and confirmed the winning row kept
  its `reporter_id` and `reporter_name`, that the tampering description is absent,
  and that exactly one row exists for the key. No rows were deleted.

## Post-remediation verdicts

| Item | Verdict |
|---|---|
| C2 resident ownership | **PASSED** — ownership now enforced on submit, status, and append |
| C3 append replay idempotency | **PASSED** (unchanged) |
| Database uniqueness/conflict — `incidents` | **CORRECT** — immutable DO NOTHING with full read-back validation |
| Database uniqueness/conflict — `incident_updates` | **CORRECT** (unchanged) |
| G1 submit merge overwrite | **FIXED** |
| G2 live-only repository coverage | **FIXED** (20 deterministic tests) |
| G3 blank-owner fail-open / 500 | **FIXED** |
| G4 null-separator ambiguity | **FIXED** |
| G5 dead constant | **FIXED** |
| Phase 1 / Phase 2 regression | **PASSED** (24 / 48, unchanged) |
| Phase 3 code readiness | **READY** |
| Phase 3 live-runtime readiness | **READY** |

Remediation claim 13 now holds for both authoritative writes: a conflicting insert
never overwrites the original row on `incidents` or on `incident_updates`.

PHASE 3 EXIT GATE (POST-REMEDIATION): PASSED — Phase 4 may be planned.










