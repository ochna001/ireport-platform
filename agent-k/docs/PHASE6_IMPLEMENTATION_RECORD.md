# Phase 6 Implementation Record

Date: 2026-08-04  
Scope: controlled Agent K v1/v2 selection, isolation, rollback, packaging checks,
and deployment readiness only

## Outcome and boundaries

Phase 6 prepares a controlled promotion path while preserving
`C:\Projects\ireportAI-v1` as the v1 rollback reference. Agent K v2 remains a
separate service and is not a replacement-in-place.

No VPS command, cloud-worker stop/start, scheduler change, queue claim, shared
queue write, production endpoint change, database deletion, data rewrite, or
release build was performed. The existing artifacts in
`C:\Projects\ireportpackages` were not changed. Cloud freeze is an
operator-controlled fact and was not claimed from local inspection.

The code is ready for manual comparison and an operator-gated promotion. This
record does not claim full production readiness or claim the deferred resident
journeys passed.

The later interaction-runtime fixes are recorded separately in
`INTERACTION_HARDENING_RECORD.md`; they do not change Phase 6's deployment
scope or authorize promotion.

## Files changed

### Agent K v2 (`C:\Projects\ireportAi-agentK-v1`)

- `.env.example`
- `contracts/generated/coordinator_state.schema.json`
- `contracts/generated/effect.schema.json`
- `contracts/generated/event.schema.json`
- `contracts/generated/reasoning_worker_request.schema.json`
- `contracts/generated/reasoning_worker_result.schema.json`
- `contracts/generated/transition_result.schema.json`
- `scripts/start-local-api.ps1`
- `src/agent_k_api/server.py`
- `tests/test_live_tools.py`
- `tests/test_phase6_config.py`
- `docs/PHASE6_IMPLEMENTATION_RECORD.md`

### Resident app (`C:\Projects\ireport_v1`)

- `.env.example`
- `.env.local.example`
- `lib/agentKConfig.ts`
- `package.json`
- `scripts/check-agent-k-build-config.mjs`
- `src/__tests__/agentKV2Phase4.test.ts`

No Phase 6 code change was made to the admin app, responder app, legacy Agent K
v1, Supabase migrations, or distribution-artifact folder. Their Phase 5
authority and visibility paths were inspected and retained.

## V1/v2 feature control

The resident build-time selector is `EXPO_PUBLIC_AGENT_K_VERSION`.

- Only the exact string `v2` selects v2.
- Exact `v1`, unset, empty, case variants, whitespace-padded values, and typos
  all resolve to v1.
- The flag is read when a new conversation is bound. It is not re-read for an
  active conversation.
- `backendVersion` is stored in the resident draft. A legacy draft with no field
  is normalized to v1; a stored v1 or v2 draft retains that backend.
- A v2 request failure produces the existing resident-safe recoverable/offline
  behavior. It never invokes the v1 submission path.
- `EXPO_PUBLIC_AGENT_K_V2_URL` is separate from
  `EXPO_PUBLIC_AI_WORKER_URL`. A v2 URL equal to the configured v1 URL, the
  recorded legacy cloud-v1 host, an invalid URL, or insecure remote HTTP resolves
  to a loopback fail-closed sink instead of contacting v1/cloud.
- Local emulator/LAN HTTP remains allowed for development; remote v2 must be
  HTTPS.
- Console diagnostics show only version, endpoint/environment class, and a
  safety boolean. They are not rendered in resident-facing UI and include no
  token or key.

The v2 server has a second operator gate, `AGENT_K_VERSION`. Unset or invalid
values resolve to safe v1 semantics; because this process is the v2 server, it
refuses to start unless the value is exactly `v2`. This prevents a copied or
ambiguous profile from starting v2 unintentionally.

## Local/cloud ownership rules

Agent K v2 submits confirmed incidents directly through the owner-bound tool
boundary. It is not an `ai_jobs` pull worker. Its local profile must therefore
declare non-ownership and fails startup if any guard is weakened.

### Safe local v2 backend values

Set these in the ignored
`C:\Projects\ireportAi-agentK-v1\.env` (credentials omitted here):

```dotenv
AGENT_K_VERSION=v2
IREPORT_ENV=capstone_local
AGENT_K_QUEUE_OWNER=local_capstone_v2
AGENT_K_QUEUE_WRITES_ENABLED=0
AGENT_K_SCHEDULER_ENABLED=0
AI_WORKER_PULL_MODE=0
AI_WORKER_ID=agent-k-v2-capstone-local-1
AGENT_K_CLOUD_WORKER_IDS=agent-k-mimo-1,agent-k-gemini-1
AGENT_K_HOST=0.0.0.0
AGENT_K_PORT=8000
```

The server also requires local values for `AGENT_K_API_KEY`, `SUPABASE_URL`,
and `SUPABASE_ANON_KEY`; `SUPABASE_SERVICE_ROLE_KEY` is needed only for real
authoritative writes. None belongs in an `EXPO_PUBLIC_*` variable. Placeholder
credentials are rejected at startup.

Safe resident local values are:

```dotenv
EXPO_PUBLIC_AGENT_K_VERSION=v2
EXPO_PUBLIC_AGENT_K_V2_URL=http://10.0.2.2:8000
EXPO_PUBLIC_AI_WORKER_URL=<preserved-v1-endpoint>
```

Use `127.0.0.1` for web or a reachable private LAN address for a physical
device. The v2 and v1 URLs must differ.

### Frozen cloud/v1 values and evidence

The historical cloud worker IDs remain `agent-k-mimo-1` and
`agent-k-gemini-1`. During a local shared-capstone window, the operator must use
`C:\Projects\ireportAI-v1\docs\CAPSTONE_CLOUD_FREEZE_CHECKLIST.md` and record:

- both cloud pull workers stopped;
- cloud scheduler `AGENT_K_SCHEDULER_ENABLED=0`;
- no active cloud lease;
- queue depth and assigned-worker IDs;
- preserved release/config identifier and restoration commands.

Phase 6 did not inspect the VPS and therefore does not assert that this evidence
currently exists. The legacy runbook's `local_capstone` owner is for its legacy
v1 pull-worker profile only. It must not be copied into v2; v2 uses
`local_capstone_v2`, pull mode `0`, and queue writes `0`.

## V1/v2 parity matrix

“Deferred” means manual runtime comparison was not performed in this session.

| Journey | v1 path | v2 path | Authority / source of truth | Known difference | Manual status |
|---|---|---|---|---|---|
| Text report | Existing resident classifier/chat and v1 submit flow | Bound coordinator conversation, typed events, explicit tool submission | Coordinator controls v2 workflow; accepted Supabase incident is authoritative | v2 retains scope/provenance and owner-bound state | v2 Journey A previously passed once; direct v1/v2 replay deferred |
| Single-photo report | Existing upload/classifier path | Stable media ID, upload URL fact, vision worker candidate evidence | Resident facts plus coordinator; Supabase after send | v2 filters provider internals and stale location questions | v2 previously reached final confirmation; v1/v2 replay deferred |
| Explicit confirmation | Existing v1 confirmation UI | `final_confirmation` plus explicit `ConfirmSubmission` event | Resident action through coordinator | Model text cannot confirm v2 submission | Deferred comparison |
| Canonical receipt | Existing accepted incident/reference response | `SubmissionAccepted` with canonical ID/reference/timestamp | Supabase incident row and returned canonical receipt | v2 never calls a draft “sent” without receipt | One v2 receipt previously observed; replay comparison deferred |
| New report after submission | Existing v1 reset/new-report path | New conversation/scope/operation/submission key | Per-draft backend binding and coordinator scope | v2 requires explicit new/existing choice | Deferred (Phase 4 C–H limitation) |
| Status lookup | Existing resident Supabase/v1 presentation path | JWT-derived owner-bound reference lookup | Supabase incident status | v2 wrong-owner and missing are identical; raw internals hidden | Boundary checks passed previously; full journey deferred |
| Admin visibility | Shared incidents query | Same shared incidents query | Supabase `incidents` | Independent of Agent K version | User-reported v2 lifecycle passed; comparative replay deferred |
| Responder visibility | Assigned shared incident | Same assigned shared incident | Supabase authoritative agency and responder assignment | Independent of Agent K version | User-reported v2 filtering passed; comparative replay deferred |
| Assignment | Existing authenticated admin update/RPC path | Same path; v2 classification is advisory only | Admin action and Supabase assignment fields/history | Neither model assigns | User-reported v2 assignment passed; comparison deferred |
| Notifications | Existing status/assignment triggers and clients | Same triggers/clients | Supabase notification rows and deterministic event keys | Creation is version-independent | User-reported one v2 notification; delivery comparison deferred |
| Offline wording | Existing v1 offline queue | Separate v2 operation queue and reconstruction | Local queue until canonical Supabase acceptance | v2 says saved/waiting, never sent early | Deferred (Phase 4 C–H limitation) |
| Rollback behavior | v1 remains default and preserved endpoint | Stored v2 drafts remain v2; submitted rows remain shared | Draft `backendVersion`; Supabase after submission | Rollback changes only new conversations | Static/config check only; manual rehearsal deferred |

## Authority and lifecycle review

- Phase 3 owner-bound submit/status/append tools remain behind the coordinator.
- Evidence and corrections require durable operation keys; exact retries return
  the canonical existing update and altered-payload reuse is rejected.
- The resident sends a Supabase bearer JWT, never a service-role or internal
  worker key. Owner identity is derived server-side.
- Every new v2 report creates a fresh report scope, operation ID, and submission
  idempotency key. Existing scope/key reuse is rejected.
- Workers return typed candidate evidence/advice. Their contracts contain no
  assignment, submit, reject, resolve, close, notification, or status mutation.
  After a validated classification is persisted, the repository may only move
  the same untouched intake row from `ai_routing` to the dispatcher review
  state `pending`; it cannot assign an agency or overwrite a later operator
  decision.
- Unknown classification does not select an agency and is presentation-mapped
  away from resident UI.
- `submitted` requires a canonical receipt.
- Phase 5 admin refresh ordering and stable-ID normalization prevent duplicate
  visible incidents from realtime/refresh races.
- AI assignment remains a staged recommendation; authenticated admin/database
  paths remain authoritative.
- Responder reads and mutations require the authenticated responder assignment
  and authoritative agency.
- Database notification event keys, admin processed IDs, and responder stable
  notification IDs remain the deduplication boundaries.
- Status vocabulary remains `ai_routing/pending`, `assigned`,
  `in_progress/responding`, `resolved`, `closed`, `cancelled`, and `rejected`,
  with app-specific safe labels.

## Safety and integrity guards reviewed or fixed

| Failure | Guard / recovery | Phase 6 action |
|---|---|---|
| Malformed worker output | Strict schemas, one bounded repair, typed uncertainty | Reviewed; existing focused tests retained |
| Forbidden model commands / prompt-injection-like instructions | Extra command fields and command-like text are rejected; model cannot emit effects/tools | Reviewed; existing tests retained |
| Stale, superseded, cancelled, wrong-scope, or wrong-state result | Conversation/scope/operation/expected-state checks discard result | Reviewed |
| Duplicate submission | Stable per-report idempotency key plus database uniqueness/canonical replay | Reviewed |
| Evidence/correction replay | Report-scoped durable operation key, immutable replay comparison | Reviewed |
| Wrong-owner status/update | JWT-derived owner filters; wrong owner equals missing | Reviewed |
| Duplicate realtime incident/event | Stable incident ID normalization and request ordering | Reviewed |
| Duplicate notification | Deterministic database event keys and stable client IDs | Reviewed |
| Provider timeout/failure | Bounded timeout/retry and typed recoverable uncertainty; no fabricated success | Reviewed |
| API restart during draft | Stored v2 binding/IDs retained; lost active session becomes recoverable; confirmed queued work reconstructs with the original submission key | Reviewed; persistence limitation retained |
| Switch v1/v2 during active draft | Stored backend binding wins over environment flag | Reviewed |
| Unsafe/ambiguous feature flag | Exact v2 opt-in, otherwise v1 | Fixed in Phase 6 |
| Copied cloud/v1 local-server profile | v2 startup now validates version, environment, owner tag, disabled queue/scheduler/pull, and unique worker ID | Fixed in Phase 6 |
| v2 URL accidentally points to v1/cloud | Known/equal v1 target and insecure remote HTTP fail closed | Fixed in Phase 6 |
| Generated contract validation | Export check found six Phase 4-era schemas stale relative to their current models | Regenerated mechanically; no contract model was changed |

No separate evaluation platform or new infrastructure was added.

## Lossless rollback procedure

Rollback trigger: immediately select v1 for new conversations if v2 produces a
missing/incorrect canonical receipt, cross-scope data, duplicate incident,
incorrect ownership result, unauthorized lifecycle mutation, or any admin /
responder visibility inconsistency.

1. Do not delete, edit, or “repair” incidents, updates, status history,
   notifications, drafts, or queue rows.
2. Preserve the current v2 configuration and logs as redacted evidence.
3. In the resident build/runtime environment, set
   `EXPO_PUBLIC_AGENT_K_VERSION=v1` exactly. Keep
   `EXPO_PUBLIC_AI_WORKER_URL` set to the preserved operator-approved v1
   endpoint. Do not point `EXPO_PUBLIC_AGENT_K_V2_URL` at v1.
4. From `C:\Projects\ireport_v1`, verify the intended build selection:

   ```powershell
   $env:EXPO_PUBLIC_AGENT_K_VERSION = "v1"
   npm run check:agent-k-config -- --expect v1
   ```

5. Restart Metro for a development test or build/distribute a new versioned
   internal artifact for an installed build. Do not overwrite an older APK.
6. Confirm a newly created conversation reports v1 in developer console
   diagnostics. Do not expose that label in resident UI.
7. Existing stored v1 drafts continue on v1. Existing stored v2 drafts continue
   to use their stored v2 binding. Keep v2 reachable while those drafts are
   being recovered when practical; if unavailable, they show a recoverable
   state and retain local details/keys. They never submit through v1 silently.
8. Submitted incidents remain authoritative in Supabase. Admin/responder reads,
   assignment, history, and notifications continue against the same rows and do
   not depend on the creating Agent K version.
9. Leave cloud queue ownership/freeze unchanged. Endpoint rollback does not
   authorize worker unfreeze. Any ownership return must follow the separate
   signed v1 freeze/unfreeze checklist.
10. Record the rollback time, resident build version, selected v1 endpoint
    identifier (not keys), affected conversation IDs, and manual outcome.

Rollback changes no database row and creates no migration.

## Packaging and deployment readiness

The resident preflight rejects a mismatched expected version, missing v2 URL,
v2/v1 URL equality, the recorded legacy-v1 host, insecure remote v2 HTTP, and
dangerous public service/internal-key variable names. It prints no URL or key.

Run before a resident build:

```powershell
cd C:\Projects\ireport_v1
$env:EXPO_PUBLIC_AGENT_K_VERSION = "v1" # or exactly "v2" after approval
$env:EXPO_PUBLIC_AGENT_K_V2_URL = "https://<approved-v2-host>" # v2 only
npm run check:agent-k-config -- --expect v1 # change expectation to v2 when approved
```

For local v2, copy `.env.example` to ignored `.env`, replace placeholders, set
the exact safe values above, then run:

```powershell
cd C:\Projects\ireportAi-agentK-v1
.\scripts\start-local-api.ps1 -EnvFile .env -Port 8000
```

Admin and responder retain their existing Supabase/auth build configuration.
No service-role, Agent K service key, or internal worker key is added to either
client. Expo may contain the public Supabase anon key and public browser/mobile
configuration only.

If a release is built later, first bump its manifest version and use the
workspace canonical versioned filename. Copy it beside older files in
`C:\Projects\ireportpackages`; never overwrite or delete an older artifact.

### Operator-gated v2 deployment checklist (not executed)

1. Complete and sign the cloud freeze/ownership evidence; confirm scheduler off,
   workers stopped as intended, queue depth, leases, and recorded v1 release.
2. Preserve the current v1 configuration, image/release identifiers, endpoint,
   and local-only rollback validation. Do not change the v1 directory/service.
3. Stage v2 beside v1 under a new release directory and a distinct port/HTTPS
   host. Create an ignored server environment with `AGENT_K_VERSION=v2`,
   `IREPORT_ENV=capstone_local` for the capstone profile, queue/scheduler/pull
   values `0`, owner `local_capstone_v2`, and a unique v2 worker ID.
4. Install from the staged v2 `pyproject.toml` into its own virtual environment;
   start `python -m agent_k_api.server` under the operator-selected service
   manager with the v2 port. Do not replace or restart v1.
5. Verify `GET /health`, then use one operator-provided signed-in resident JWT
   to verify conversation authentication. Do not place the JWT or server keys in
   command history, logs, or this record.
6. Build an internal/test-audience resident artifact only after
   `npm run check:agent-k-config -- --expect v2` passes. Keep public/default
   builds on v1.
7. Manually monitor canonical receipt, one-row admin visibility, assignment,
   responder filtering, status history, and notification count.
8. Trigger the rollback procedure immediately for any critical lifecycle
   inconsistency.
9. Restore cloud queue ownership only through the signed freeze/unfreeze
   checklist and explicit operator approval, never as a side effect of endpoint
   rollback.

The exact v2 public hostname, TLS/reverse-proxy entry, service-manager unit, and
test-audience distribution choice remain operator inputs. Commands containing
those values must not be run until deployment is separately authorized.

## Lightweight checks

Run from the relevant project directory:

- Agent K v2 focused Phase 6 configuration plus existing API regressions:
  **49 passed**. Only a Starlette/httpx deprecation warning and an environment
  permission warning for pytest's cache were reported.
- Agent K v2 `compileall` for `src`, `tools`, and `tests`: **passed**.
- Generated contract check: initially found six Phase 4-era generated schemas
  stale; they were regenerated from the unchanged current models, then the
  currentness check **passed**.
- Resident focused Phase 4/feature-binding suite: **143 passed**.
- Resident `npx tsc --noEmit`: **passed**.
- Resident packaging preflight with expected v1: **passed**.
- Resident packaging preflight with an isolated HTTPS v2 endpoint and expected
  v2: **passed**.
- Focused lint for the changed resident TypeScript/config-test files: **passed**.

No live Supabase write, provider campaign, emulator campaign, cross-app
lifecycle run, VPS check, cloud health check, or production deployment is part
of this Phase 6 verification.

## Deferred manual journeys and known limitations

- Phase 4 Journeys C–H remain deferred, including multi-image runtime,
  new-report isolation runtime, duplicate-submit runtime replay,
  evidence/correction runtime replay, full status journey, and offline replay.
- A full locked-fixture v1/v2 runtime replay was not performed; this matrix is an
  inspected-path comparison with prior manual evidence clearly labeled.
- The user-reported Phase 5 synthetic lifecycle remains the only recorded
  complete v2 resident/admin/responder lifecycle; notification delivery itself
  was not independently exercised here.
- The original Phase 6 implementation used in-process coordinator sessions.
  The subsequent interaction hardening adds a local, single-process snapshot
  store and restores interrupted work as `recoverable_error`. Shared
  multi-instance event storage and cloud queue operation remain deferred.
- Provider free-tier failure/rate limits remain typed recoverable failures.
- Admin/responder multi-write transaction limitations and history-write ordering
  from Phase 5 remain unchanged.
- Test-audience rollout is by controlled internal build distribution, not a new
  remote per-user flag service.
- Cloud freeze/current VPS state is unverified locally and requires operator
  evidence.
- Static checks cannot establish production readiness.

## Preservation confirmations

- Legacy Agent K v1 remains present and unmodified by Phase 6.
- No old release artifact was deleted, moved, overwritten, or rebuilt.
- No Supabase incident, draft, notification, update, or history row was deleted
  or rewritten.
- No cloud worker/VPS deployment, restart, unfreeze, or queue-ownership change
  was performed.

PHASE 6 IMPLEMENTATION READY — MANUAL PROMOTION/DEPLOYMENT APPROVAL REQUIRED
