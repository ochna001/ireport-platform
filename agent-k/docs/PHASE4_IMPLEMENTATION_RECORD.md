# Phase 4 Implementation Record

Date: 2026-08-01
Last updated: 2026-08-02
Scope: Agent K v2 backend and resident mobile app only

## Scope Implemented

Phase 4 connects new resident conversations to the Agent K v2 coordinator while
keeping Agent K v1 available as the default and rollback path. The implementation
does not modify the admin app, responder app, VPS, cloud workers, shared queue
ownership, or Phase 5 behavior.

The implementation remains capstone-sized: the resident app has a typed HTTP
client, a small session/controller adapter, a separate v2 offline operation store,
and deliberate presentation mapping. The server keeps the tested coordinator as
the workflow authority.

## Feature Flag And Rollback

Resident configuration is in `.env.example` and `.env.local.example`:

- `EXPO_PUBLIC_AGENT_K_VERSION=v1`
- `EXPO_PUBLIC_AGENT_K_V2_URL=http://10.0.2.2:8000`

Only the exact value `v2` selects Agent K v2. All other values resolve to v1.
The existing `EXPO_PUBLIC_AI_WORKER_URL` remains the v1 path. The selected
backend is persisted in each draft. Pre-Phase-4 drafts without a version remain
on v1. A v2 conversation never silently falls back to v1 after its scope starts.
Rollback is changing the flag to v1 for new conversations.

The Android emulator uses `10.0.2.2`; a physical device must use a reachable
development-computer LAN address. Cleartext HTTP is documented for local
development only.

## Resident JWT And Ownership

The resident client sends only:

`Authorization: Bearer <resident Supabase access token>`

It never sends the Agent K service API key or a Supabase service-role key. The
FastAPI middleware validates the token through the existing Supabase
`/auth/v1/user` endpoint with a bounded timeout and derives the resident UUID
from the validated response. The token is not logged, returned, or retained in
cleartext.

The service `X-API-Key` remains available for trusted service use, but it does
not establish resident ownership. Conversations, status lookup, evidence, and
corrections fail closed without a server-derived resident identity. Submit uses
the authenticated resident as `reporter_id`; append operations use that resident
as `author_id`. Caller body fields, query fields, and custom owner headers are
ignored. Wrong-owner and nonexistent references return the same safe 404.

Unauthenticated guest behavior remains on the existing v1 path. V2 reporting and
owner-bound v2 status/append operations require the existing signed-in resident
session.

## V2 Client API

`ireport_v1/lib/agentKV2Client.ts` provides typed methods for:

- conversation creation and state reads;
- allowlisted coordinator event dispatch;
- owner-bound status lookup;
- evidence and correction append routes.

Requests use bounded timeouts, `AbortController`, bearer authentication, strict
request/response types, and resident-safe error categories. Non-idempotent calls
are not blindly retried. Submission retries preserve the report idempotency key;
append retries preserve their operation key.

## Coordinator State To UI

The resident adapter maps coordinator state to safe copy and controls the chat
actions. Send is available only for `final_confirmation`; it is disabled while
submitting. Canonical receipt/reference data is required before submitted/sent
copy appears. Coordinator statuses are not inferred from chat text.

Model observations remain suggestions. General questions and safety guidance do
not become resident-confirmed facts. Internal enum names, `UNKNOWN`, agency
placeholders, provider names, confidence values, routing details, raw UUIDs, and
database/provider errors are filtered from resident-facing copy.

## Conversation And Report Isolation

Every new v2 report creates a fresh conversation, report scope, operation ID, and
submission idempotency key. Superseding a report aborts local work and sends a
best-effort cancellation event; scope checks discard late responses. A completed
report followed by another text/photo input requires an explicit new-report or
existing-report choice. New reports display the `New report started` divider and
do not reuse media, facts, receipt, or identifiers.

Evidence and correction modes require a selected canonical resident-owned
reference. They do not show the new-report Send card and never create a second
incident. Corrections are append-only.

History-card selection is also backend-aware: in a v2 conversation, a selected
history card is converted to its public canonical reference before status lookup
or correction dispatch. It never sends the internal incident UUID to a v2 route
and never falls through to the v1 direct correction path.

## Photo And Multi-Image Behavior

The existing upload/compression path is reused. Each selected image receives a
stable media ID, and every uploaded image contributes a media URL fact. One and
two-image payloads preserve all media IDs through the v2 start event and the
worker evidence registry. Local previews are retained in the chat; large base64
data is not written to drafts.

The v2 initial report also includes the resident's validated location facts:

- `latitude`
- `longitude`
- `location_address`

Location is required on the first v2 turn and must be inside Camarines Norte.
The client uses the existing geolocation, geofence, and reverse-geocoding path.

## Submission And Idempotency

The coordinator is the only submission authority. The resident must explicitly
use Send Report. A conversational affirmative is interpreted as submission only
when the coordinator is awaiting final confirmation. A canonical Supabase
receipt/reference is the only proof of submission. Successful drafts are cleared;
submitted reports are not left as resumable drafts.

The deployed incidents geofence constraint exposed a real integration defect
during the first local verification: the v2 client initially omitted location
facts, so confirmation returned a recoverable error and no receipt. The client
was repaired to attach the three location facts and to block clearly when
location is unavailable. The same valid in-province probe payload was accepted
by Supabase during isolation testing with no fabricated receipt.

## Evidence And Correction

The server routes resolve the canonical reference through the authenticated
resident owner filter before calling the authoritative append tool. Evidence and
correction requests require non-empty durable operation keys. The deployed
`incident_updates` primary key provides report-scoped replay uniqueness; exact
replay returns the original canonical update with `created=false`. Altered
payload reuse is rejected.

The resident preserves pending append operations and reuses their keys for
retries and replay.

## Offline And Replay

V2 uses a separate operation queue because the existing v1 queue writes complete
Supabase incident rows directly and cannot safely represent coordinator events.
Each v2 queue item stores backend version, authenticated-owner scope, report and
conversation identifiers, submission idempotency key, operation type, confirmed
facts, media references, append target/key, timestamps, and retry state.

Offline wording is:

- `Saved on this device and waiting to send`
- `Sending saved report`
- `Report sent` only after a canonical receipt

The queue now stores all confirmed resident facts from the coordinator state,
including latitude, longitude, and location address. If the in-memory server
conversation is gone, replay reconstructs the v2 conversation from those facts
with the original submission key. If reconstruction is unsafe, the item remains
queued and is not described as sent. Queue entries are filtered by authenticated
resident scope. Queue schema version 2 preserves fact provenance and media URLs
keyed by media ID. Version-1 entries are retained but marked for resident review;
they are never silently discarded or replayed with fabricated provenance. Replay
rebuilds media facts, requests review, then requests final confirmation before
submitting, and checks the returned coordinator phase after every step.

## Resident-Safe Status Mapping

Status lookup is owner-bound and returns the same safe not-found behavior for a
missing or foreign reference. The chat status response and report-details view
reuse the resident status vocabulary. Raw `ai_routing`, `unknown`, provider,
confidence, and internal identifiers are not shown.

## Files Changed

### Agent K v2 backend

- `src/agent_k_api/auth.py`
- `src/agent_k_api/supabase_auth.py`
- `src/agent_k_api/app.py`
- `src/agent_k_api/server.py`
- `src/agent_k_api/contracts.py`
- `src/agent_k_api/runner.py`
- `src/agent_k_api/logging.py`
- `src/agent_k_api/workers_adapter.py`
- `tests/test_phase4_auth.py`
- `tests/test_phase4_runner.py`
- `tests/test_phase4_workers_adapter.py`
- `.env.example`
- `docs/PHASE4_IMPLEMENTATION_RECORD.md`

The logging change keeps the local JSON handler and allows embedding/test
capture of the already-redacted structured record.

### Resident mobile app

- `lib/agentKConfig.ts`
- `lib/agentKV2Client.ts`
- `lib/agentKV2Controller.ts`
- `lib/agentKV2Session.ts`
- `lib/agentKV2Queue.ts`
- `lib/agentKV2Replay.ts`
- `lib/agentKV2Runtime.ts`
- `hooks/useAgentKV2Report.ts`
- `lib/chatDraft.ts`
- `app/(tabs)/chat-report.tsx`
- `.env.example`
- `.env.local.example`
- `src/__tests__/agentKV2Phase4.test.ts`

The resident redesign and existing v1 paths were preserved. No admin or
responder files were changed.

## Automated Verification

Commands were run from their respective project directories.

### Backend

- Phase 1 deterministic regression: **24 passed**.
- Phase 2 deterministic regression: **48 passed**.
- Phase 3 deterministic remediation suite: **passed**; current focused API/tool
  tests include the ownership and append-replay remediation coverage.
- Phase 4 auth, runner, and workers-adapter tests: **106 passed** (50 auth, 32 runner, 24 workers-adapter).
- Full backend non-live suite: **254 passed**.
- `compileall` for `src`, `tools`, and `tests`: **exit 0**.
- `export_schemas.py --check`: **Generated schemas are current**.
- Pure-core probe: `core leaked: []`.
- API lazy-import probe: torch, transformers, peft, PIL, numpy, and
  `agent_k_workers` were all absent from `sys.modules`.

### Resident

- Node Jest project: **29 suites, 344 tests passed**.
- Components Jest project: **8 suites, 44 tests passed**.
- `tsc --noEmit`: **passed**.
- ESLint on v2/chat/test changed files: **0 errors**.
- Full project lint: **0 errors**; 67 unrelated pre-existing warnings remain.
- Phase 4 resident suite: **130 tests passed**.
- Queue/draft/replay regression coverage includes stale queue retention, provenance
  loss rejection, media reconstruction, review sequencing, and v1-path routing.

## Local Boundary And Emulator Verification

The following local API boundary checks were exercised with a synthetic
resident/session and shared Supabase safety guards enabled:

- missing Authorization: 401;
- malformed bearer: 401;
- valid service API key without resident identity: 401 `resident identity required`;
- body-supplied `reporter_id` did not establish ownership;
- missing/foreign status reference: indistinguishable 404;
- Android emulator reached the host API through `10.0.2.2`.

The initial text journey reached `needs_clarification`, `ready_for_review`, and
`final_confirmation`. Its first submission attempt correctly returned
`recoverable_error` with no receipt because the v2 payload omitted location.
That client defect was fixed and covered by deterministic tests. The valid
in-province repository probe accepted the corresponding location-bearing
payload.

A post-fix text-only Journey A was then exercised on the Android emulator using
the edited local Agent K v2 API on port 8011. A provider error did not invent a
clarification after normalization was repaired. The resident reached a distinct
review boundary and then `final_confirmation`, where the summary showed only the
formatted location, resident description, and resident reporter details. Raw
coordinates, UUIDs, provider information, confidence, and internal states were
absent. Both Send report and Cancel were visible.

The resident tapped Send report once. The coordinator returned a canonical
receipt and the UI showed `Report sent`, `Report received`, assignment pending,
and sanitized canonical reference `INC-2026-00133`. The Send control disappeared
and was replaced by Start a new report and Check status. This validates the
text-report and first canonical-submission path; duplicate-submit replay still
requires its dedicated Journey D check.

During the first Journey B attempt, the vision provider asked for an `exact
street address` even though the trusted resident client had already supplied
validated coordinates and a formatted location. The transport adapter now
tracks submitted structured fact keys and removes only stale location-oriented
provider questions when trusted location is already present; unrelated missing
facts remain eligible for clarification. The resident photo turn was also made
responsive and widened, with the full description kept below the image and more
bottom scroll clearance above the reply controls. The resident confirmed that
the repaired photo/text presentation is acceptable.

A second Journey B screenshot still showed the address question. It also exposed
two independent presentation defects: a hard-coded row of `Vehicle fire`,
`Fallen tree`, and `Flood` suggestion chips, and a second list-header rendering
of the latest resident message even though that message was already present in
the transcript. The hard-coded suggestions and duplicate message echo were
removed without changing coordinator-driven Review, Send, Retry, or Cancel
actions. Component and source-level regressions now require those suggestions
to be absent and the resident report turn to render once.

The continuing address question was first traced to stale runtime state. Process
171224 on port 8011 had imported the pre-fix backend and was still serving it.
After that process was replaced, however, a fresh screenshot still showed the
provider wording `Exact location`. This proved that the direct registry test was
not enough to validate the actual HTTP `StartReport` boundary.

The transport adapter now retains structured fact values rather than only fact
keys and requires a non-empty `latitude`, `longitude`, and `location_address` in
the same `(conversation_id, report_scope_id)` before suppressing a stale
location question. Filtering now runs after every worker branch and provider
merge, immediately before Phase 1 normalization. Parameterized tests cover
`Exact location`, exact street address, GPS coordinates, nearest landmark, and
where-it-happened wording; an incomplete tuple still preserves the question,
and a mixed injury question remains eligible for clarification. A new HTTP-level
regression posts a real `start_report`, proves those facts are recorded before
dispatch under the exact `AnalyzeEvidence` scope, and expects
`ready_for_review` with no location clarification.

The same fresh screenshot exposed a missing processing affordance: the v2 turn
set a React `thinking` state but did not render Agent K while upload, reverse
geocoding, and coordinator analysis were pending. The resident app now renders a
transient Agent K vector avatar with animated typing dots and accessible
`Reviewing your report…` copy for that complete lifecycle. It is outside the
message array and draft/history payloads, is removed on success or failure, and
uses a supersession token so an older request cannot hide a newer indicator.
The accepted photo/text layout remains unchanged.

The edited backend was restarted on port 8011 as process 193656. Host health,
Metro status, emulator connectivity, disabled queue/scheduler guards, and the
reloaded resident app were verified. Metro was subsequently standardized on
port 8081 at the resident app's active development-client connection.

A clean post-restart Journey B rerun was then observed on the Android emulator.
The resident sent exactly one fallen-tree photo with the description `A fallen
tree is blocking part of the road. No one appears injured.` Agent K did not ask
for an address, exact location, GPS coordinates, landmark, or any other
clarification. The description appeared once in the accepted photo/text layout,
and the flow reached final confirmation with the formatted Daet location,
resident description and reporter details, `Photos: 1`, and visible Send report
and Cancel controls. No report was submitted during this verification. The
single-photo Journey B is therefore **PASS** through final confirmation.

Journeys C-H beyond the validated Journey A and Journey B paths remain pending
and are not claimed from deterministic tests alone.

One new shared test incident was created by the explicit Journey A submission.
Existing synthetic audit data was not deleted.

## Known Limitations

- Post-fix Journey A is verified through one canonical submission. Journey B is verified through single-photo final confirmation after repairing stale location clarification, unwanted static suggestions, a duplicate resident-message echo, photo layout, and the missing Agent K processing state. Journeys C-H and duplicate-submit replay remain unverified.
- Natural-language "check my earlier report" currently uses the existing
  owner-filtered resident report list to present selectable history cards; an
  exact selected canonical reference then uses the v2 owner-bound status route.
- Agent K sessions are in memory; a restart requires safe client reconstruction
  from a queued confirmed draft.
- Provider free-tier rate limits can produce typed recoverable uncertainty.
- Media analysis requires URLs accessible to the configured worker path.
- Admin/responder/status-notification lifecycle integration is Phase 5 and was
  not started.
- No VPS/cloud deployment, queue writes, scheduler changes, or cloud ownership
  changes were made.

## Final Verdicts

- Phase 1 regression: **PASS**
- Phase 2 regression: **PASS**
- Phase 3 regression/remediation: **PASS**
- Resident JWT authentication: **PASS**
- Server-derived ownership: **PASS**
- V1/v2 feature-flag isolation: **PASS**
- Text-report journey: **PASS**
- Single-photo journey: **PASS** through final confirmation; no report submitted during this check
- Multi-image journey: **UNVERIFIED**
- New-report isolation: **UNVERIFIED**
- Canonical submission: **PASS** for one explicit Journey A send; duplicate-submit idempotency **UNVERIFIED**
- Add-evidence replay: **UNVERIFIED**
- Correction replay: **UNVERIFIED**
- Owned status lookup: **PASS** for local boundary checks; full journey **UNVERIFIED**
- Offline wording/replay: **UNVERIFIED**
- Resident-safe presentation: **PASS**
- Local/cloud queue isolation: **PASS** for configured guards; full runtime **UNVERIFIED**
- Overall Phase 4 code readiness: **PASS**
- Overall Phase 4 resident-runtime readiness: **UNVERIFIED**

PHASE 4 EXIT GATE: NOT PASSED — Journeys A and B pass, including one canonical Journey A submission, but Journeys C-H and duplicate-submit replay remain unverified.
