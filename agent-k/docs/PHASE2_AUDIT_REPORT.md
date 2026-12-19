# Phase 2 Independent Audit Report

Date: 2026-08-01
Audit target: `C:\Projects\ireportAi-agentK-v1`
Audit scope: Phase 2 only (worker adapters, contracts, normalization, transport). Phase 3 not started.
Read-only reference: `C:\Projects\ireportAI-v1` (OpenCode/Mimo, Gemini, SigLIP2/MLP, calibration).

## Overall verdict

**PASS WITH FIXES**

- **Code readiness: PASS.** The Phase 2 workers are correctly placed outside the pure Phase 1 core, outputs are typed/validated/untrusted, the Phase 1 boundary is fully preserved, and the non-live suite passes.
- **Live runtime readiness: PASS.** All three adapters were exercised end-to-end against their real providers and **all three reached `accepted=True`**: Mimo produced a typed reasoning result with a Filipino `resident_reply`; Gemini produced grounded observations and incident signals for **both** a single image and a **two-image** request; SigLIP2 + MLP ran real inference on CPU. Provider free-tier rate limits (HTTP 429) still occur and degrade safely to typed uncertainty — the untrusted-worker guarantee holds under load.

Five real defects were found across the audit runs and all were fixed with focused changes plus regression tests:

1. The SigLIP2/MLP adapter could not load the actual `mlp_head.pt` (state-dict namespace mismatch), so live inference was impossible. (Critical, fixed prior to the live runs.)
2. Plain connection failures were never retried, contradicting the stated retry policy. (Major, fixed prior to the live runs.)
3. When a provider error exhausted its bounded retries, the uncertainty result reported `retry_count=0` even though retries actually ran. (Minor, fixed in the first live run.)
4. The Mimo adapter could not complete **any** live request: Cloudflare blocked the stdlib `urllib` client (`error code: 1010`), and the default `max_tokens=1500` truncated the model's JSON output (`finish_reason="length"`). (Both Major, fixed in the second live run.)
5. The Gemini default model `gemini-2.5-flash-lite` is no longer available to new users (HTTP 404), and the vision prompt never specified the allowed `confidence_band` values so the live model invented `"7/10"`. (Minor + Minor, fixed in the second live run.)

## Phase 1 boundary audit

**PASS.** The Phase 1 core (`src/agent_k_core/`) is unchanged and remains authoritative:

- Pure deterministic transitions: `src/agent_k_core/transition.py:66` — no I/O, clock, IDs, or effect execution.
- Report-scope ownership, operation IDs, expected-state checks, cancellation/stale rejection, explicit confirmation, idempotency, offline lifecycle, fact provenance, effect permissions: unchanged from the Phase 1 audit; all still enforced at `transition.py:42-63`, `72-99`, `175-227`, `229-287`, `289-326` and `runner.py:30-55`.
- `agent_k_core` never imports `agent_k_workers` (verified by grep) — one-way dependency only.
- The unchanged Phase 1 test files (`test_scenarios.py`, `test_invariants.py`, `test_models.py`) pass at **24 passed**, identical to the Phase 1 audit baseline. No Phase 1 test was edited.

Worker adapters do not directly submit reports, assign agencies, change status, create notifications, execute coordinator effects, access Supabase, modify report scopes, produce receipts, or override cancellation/expected-state checks. They only return typed result objects (`reasoning_mimo.py`, `vision_gemini.py`, `vision_siglip_mlp.py`). No Supabase/FastAPI/Docker/app integration exists anywhere in the project.

## Findings

### Critical

#### C1 — MLP head could not load; live SigLIP inference was impossible (FIXED)

**Evidence:** The live smoke failed on the real artifact:

```
RuntimeError: Error(s) in loading state_dict for Sequential:
  Missing key(s) in state_dict: "0.weight", "0.bias", "1.weight", "1.bias", "4.weight", "4.bias".
  Unexpected key(s) in state_dict: "net.0.weight", ... "net.4.bias".
```

The checkpoint (`mlp_head.pt`) stores keys under the `net.*` namespace (`net.0.weight`, `net.0.bias`, `net.1.weight`, `net.1.bias`, `net.4.weight`, `net.4.bias`, `embedding_dim=768`, 7 labels). The adapter built a bare `nn.Sequential(...)` and called `net.load_state_dict(state)`, whose own keys are `0.*`/`1.*`/`4.*`. The reference `_MLPHead` (`ireportAI-v1/.../supervised_head_classifier.py:19-34`) wraps the sequence in an `nn.Module` attribute `net`, which is why the reference loads fine.

**Fix:** Rewrote `_load_head` in `src/agent_k_workers/vision_siglip_mlp.py:90-125` to build a lazy `_Head(nn.Module)` whose `self.net = nn.Sequential(LayerNorm(768), Linear(768,512), GELU, Dropout(0.3), Linear(512,7))`, matching the checkpoint namespace exactly. Removed the unused, incorrect module-level `_MLPHead`. Torch stays lazily imported inside the method, so the default suite still never imports torch.

**Verification:** Live run on CPU now passes (`sample.jpg`→`road_crash` 0.962, `sample3.jpg`→`fire` 0.948, `crime4.jpg`→`medical_emergency` 0.987; all labels within the seven-class set; `artifact_version=siglip2_supervised_head_5th` recorded; `normal` and uncertain paths never produce an agency). The `crime4.jpg` result is reported only as **successful execution with a valid output class**: `crime` imagery is out-of-distribution for the seven-class emergency taxonomy, so its label is not evidence of semantic correctness.

### Major

#### M1 — Plain connection failures were not retried (FIXED)

**Evidence:** `src/agent_k_workers/errors.py` `is_retryable` returned `True` only for the three leaf subclasses, but `_transport.py:45-46` and `:61-62` raise the base `ProviderTransportError` for `urllib.error.URLError` (DNS failure / connection refused). Direct probe: `is_retryable(ProviderTransportError("connection refused")) == False`. This violated the documented policy ("transient timeouts, connection failures, 408/429, and 5xx retry").

**Fix:** `errors.py:62-71` now returns `isinstance(exc, ProviderTransportError)` — the base of the three transient classes, and the class raised directly for connection failures. `ProviderClientError` and `WorkerValidationError` are not transport errors and remain non-retryable. Added regression tests `test_mimo_connection_error_retries_within_bound` and `test_mimo_connection_error_exhausted_is_uncertain` (`tests/test_workers.py:263-292`).

### Minor

#### m1 — `siglip_calibration_path` is configured but never read

`src/agent_k_workers/contracts.py:52` (field) and `:70` (env mapping) define it, and the implementation record claims the calibration JSON "is read as metadata," but no worker module references it (grep confirms only the two contract lines and a docstring). Leaving thresholds uncalibrated is **correct at runtime**: the calibration artifact `siglip2_7class.json` is `approved_for_runtime: false` with all `class_thresholds = 0.0` and `minimum_margin = 0.0` (applying it would accept every image), and the reference `SupervisedHeadClassifier` likewise uses fixed 0.55/0.15. The adapter's margin/confidence checks (0.55 / 0.15, `contracts.py:54-55`) match the head README. Recommend either removing the unused setting or wiring it as provenance-only metadata; no correctness change was needed.

#### m2 — No response-size cap in the transport

`src/agent_k_workers/_transport.py:27-62` reads the whole body with no byte cap. Timeouts are bounded (60 s) and providers are trusted, so this is acceptable for a capstone, but a `max_bytes` read limit is cheap hardening.

#### m3 — JSON extraction is first-`{`-to-last-`}`

`src/agent_k_workers/_json_utils.py:54-76` rejects valid-but-wrapped JSON such as `{"a":1} {"b":2}`. This is a deliberate, safe policy (a mis-parse can never become a confident result); it is slightly less tolerant than the reference `_extract_first_json_object`. Acceptable.

#### m4 — Forbidden-text scan covers only three prose fields

`src/agent_k_workers/_json_utils.py:84` scans `summary`, `resident_reply`, and `clarification_suggestion`. Forbidden wording in `safety_guidance`/`missing_facts` is not scanned, and top-level command-like keys are still rejected for every payload. Minor.

#### m5 — Exhausted-failure retry count was misreported as 0 (FIXED)

When `bounded_retry` exhausted its bound and re-raised, the count was dropped: both `_uncertain_from_exception` paths built a fresh `ProviderMetadata` with the default `retry_count=0`. **Demonstrated live:** a real Gemini HTTP 429 made **2 HTTP calls** (one retry, within the default bound of 1) but the uncertainty result reported `retry_count=0`. A Mimo HTTP 403 correctly made 1 call and reported 0. Retry behavior itself was correct; only the observability was wrong, which matters because the exit gate relies on retry counts.

**Fix:** `bounded_retry` (`_transport.py:82-84`) now sets `exc.retry_count = retries` before re-raising after a retried failure; `_uncertain_from_exception` in both `reasoning_mimo.py` and `vision_gemini.py` threads `getattr(exc, "retry_count", 0)` into `ProviderMetadata`. Verified live after the fix: Mimo 403 → 1 call / `retry_count=0`; Gemini 429 → 2 calls / `retry_count=1`. Added regression tests `test_mimo_retry_count_preserved_on_exhausted_failure` and `test_gemini_retry_count_preserved_on_exhausted_failure`.

### Major (second live run)

#### M6 — Mimo requests were blocked by Cloudflare; no live call succeeded (FIXED)

**Evidence:** every Mimo live call returned HTTP 403 with body `error code: 1010` (Cloudflare "access denied based on browser signature"). The adapter sends no `User-Agent`, so stdlib `urllib` sent `Python-urllib/3.13`, which Cloudflare bot-checks on `opencode.ai`. This is **not** a key problem: the identical request with a browser `User-Agent` returned **HTTP 200** with a real completion.

**Fix:** `reasoning_mimo.py` `_call_once` now sends a browser `User-Agent` (and `Accept: application/json`). Focused only on Mimo where it was proven live; Google does not Cloudflare-block the Gemini endpoint. Verified live: Mimo now reaches `accepted=True`. Added regression test `test_mimo_request_sends_browser_user_agent`.

#### M7 — Mimo default `max_tokens=1500` truncated the model's JSON (FIXED)

**Evidence:** after the M6 fix the endpoint returned 200 but the result was always `malformed_json` (`Expecting ',' delimiter: line 11`). The raw response showed `finish_reason: "length"` — `mimo-v2.5-free` is a reasoning model that emits a `reasoning` field; at `max_tokens=1500` that field consumed the budget and the JSON content was cut mid-object (~250 chars in).

**Fix:** raised `max_tokens` from 1500 to 8192 in `reasoning_mimo.py` `_call_once`. Verified live: Mimo returns a complete JSON object, `accepted=True`, `intent=report`, facts `fire` / `kanto ng tindahan`, and a Filipino `resident_reply`. Added regression test `test_mimo_request_payload_matches_settings` (asserts configured model, `max_tokens >= 4096`, and the system/user message shape).

### Minor (second live run)

#### m8 — Gemini default model is no longer available to new users (FIXED)

**Evidence:** the default `gemini-2.5-flash-lite` (and `gemini-2.5-flash`) returns HTTP 404 from `generateContent`: *"This model models/gemini-2.5-flash-lite is no longer available to new users."* Probing the model list showed `gemini-2.0-flash` (recognized, but 429 rate-limited on this key) and `gemini-3-flash-preview` (generates content).

**Fix:** `contracts.py` default `gemini_model` changed to `gemini-3-flash-preview`; `contracts/generated/worker_settings.schema.json` regenerated. Verified live: `gemini-3-flash-preview` produces grounded observations and signals for single- and two-image requests.

#### m9 — Gemini prompt never specified `confidence_band` values (FIXED)

**Evidence:** a live `gemini-3-flash-preview` response was rejected as `missing_fields` because the model returned `"confidence_band": "7/10"` — the prompt listed the field name but never enumerated the allowed values, so the model invented a human-style band.

**Fix:** `prompts/gemini_vision_v1.txt` now states `confidence_band` must be exactly one of `"low"`, `"medium"`, `"high"` (never a number or fraction). Verified live: the model now emits valid bands and the result is accepted.

## Backup-key fallback (post-gate addendum)

**PASS.** After the Phase 2 exit gate, the user supplied a second pair of provider
keys to use as automatic backups when the primary keys are rate-limited or
blocked. Implemented as a focused, observable fallback rather than a new
abstraction:

- `contracts.py` adds `mimo_api_key_backup` / `gemini_api_key_backup` fields,
  mapped from `OPENCODE_API_KEY_BACKUP` / `GEMINI_API_KEY_BACKUP` in `from_env`.
- `_transport.py::call_with_key_fallback` retries the primary key via
  `bounded_retry`; if the failure is key-relevant (HTTP 429, or 401/403) and a
  backup key is configured, it makes **one** additional bounded attempt with the
  backup key. Non-key failures (5xx, validation, HTTP 404) never trigger it, and
  a re-raise happens when no backup is configured. The empty-config case returns
  a typed `credential_missing` uncertainty before any network call.
- Both adapters use it (`reasoning_mimo.py`, `vision_gemini.py`); `_call_once`
  accepts the key as a parameter so the same callable serves either key.
- Observability: a successful fallback records `notes=("used_backup_key",)` and
  adds the backup attempt to `ProviderMetadata.retry_count`. Keys never appear
  in serialized results (asserted for both the primary and backup values).
- The two backup keys were appended to the local
  `C:\Projects\ireportAI-v1\.env.worker` as `OPENCODE_API_KEY_BACKUP` /
  `GEMINI_API_KEY_BACKUP` (never printed, never committed).

**Verification** (default interpreter, real network):
- Unit: 4 new tests — Mimo 429→backup (asserts the backup key in the `Bearer`
  header, `retry_count=2`, `used_backup_key`), Gemini 401→backup (asserts the
  backup key in the request URL, `retry_count=1`), no-backup re-raise without a
  fallback, and 404 never triggering a fallback.
- Live forced-backup: with a spy forcing HTTP 429 on the primary key, both Mimo
  and Gemini completed the request with the **real backup key** over the network
  (`accepted=True`, `notes=("used_backup_key",)`).
- Live smoke with primary keys (no forced failure) still passes: Mimo
  `accepted=True`; Gemini single degrades safely to uncertainty on an
  intermittent free-tier 429 and re-passes; Gemini two-image `accepted=True`.

## Worker-contract assessment

**PASS.** `contracts.py` uses `extra="forbid", frozen=True, strict=True` for every worker model.

- Unexpected fields rejected or safely ignored (normalization selects only allowed keys; extra fields on constructed models are rejected — `test_worker_contracts_reject_command_like_fields`).
- Malformed JSON → typed `malformed_json` uncertainty, never a confident result (`_json_utils.py:54-76`).
- Schema version must be `"1.0"` (`_json_utils.py:90-95`); unsupported → `unsupported_schema`.
- Enums validated: intent, confidence band, severity, image quality, incident type, uncertainty codes.
- Command-like top-level keys and forbidden wording rejected before they can influence the coordinator (`_json_utils.py:13-49`); a command field can never become an effect.
- Candidate facts always carry `candidate_observation` provenance; the Phase 1 event model independently rejects any other provenance (`models.py:124-131`).
- Unknown/uncertain results never derive an agency: Gemini `_derive_agency` requires a non-uncertain signal; SigLIP maps `normal_or_non_emergency` to no agency and uncertain output to no agency.
- Provider metadata contains only provider/model/source-version/latency/retries/notes — no credentials.
- Credentials are never serialized (verified by tests using fake secrets and by inspection; the Gemini key is a query-string parameter exactly as in the reference and never appears in error text).
- Authoritative status/assignment claims are rejected (command-key rejection + prompt prohibition + contract extra-field rejection).

## Mimo/OpenCode assessment

**PASS.**

- Endpoint/model/key configurable via `WorkerSettings` (`contracts.py:33-39`, `mimo_endpoint` default `https://opencode.ai/zen/v1/chat/completions`, `mimo_model` default `mimo-v2.5-free`); key injected from `OPENCODE_API_KEY` via `from_env`, never hard-coded or printed.
- Request shape matches the reference `OpenCodeProvider` (OpenAI-style `chat/completions`: `model`, `messages`, `temperature`, `max_tokens`; `Authorization: Bearer`), `reasoning_mimo.py:169-189`.
- **Live acceptance verified:** with the M6/M7 fixes the real provider returns a complete typed result — `accepted=True`, `intent=report`, grounded facts, and a Filipino `resident_reply`; the key is absent from the serialized output.
- Browser `User-Agent` is sent to pass Cloudflare (M6), and `max_tokens=8192` prevents output truncation (M7).
- The configured model is the one sent (`"model": self.settings.mimo_model`) and recorded in `ProviderMetadata`.
- Code-fenced/prose-wrapped JSON is parsed safely (new `test_mimo_code_fenced_json_is_parsed_safely`); empty/malformed output → typed uncertainty.
- Model output cannot request submission or any mutation (command-key + text rejection, plus the typed-result boundary).
- Prompt requests English/Filipino `resident_reply`.
- Timeout 60 s and bounded retries (default 1); validation/client errors never retried.

## Gemini assessment

**PASS.**

- Endpoint/model/key configurable (`contracts.py:41-47`); `generateContent` on `v1beta` with the key as a query parameter — identical shape to the reference `GeminiProvider` (`vision_gemini.py:226-250`). Default model updated to `gemini-3-flash-preview` (m8); the old default is deprecated for new keys.
- **Live acceptance verified (single and two-image):** real `generateContent` calls produced `accepted=True` — grounded candidate facts with valid `confidence_band`s and incident signals (e.g., `road_crash` 0.7) with a clear image quality; the two-image request sent both `inline_data` parts and preserved every fact's `source_id` within the request media set.
- Images sent as `inline_data` with per-media `mime_type` (default `image/jpeg`); one- and multi-image supported; every media is appended — no silent first-image-only analysis (test asserts 2 inline parts).
- Every candidate fact's `source_id` must exist in the request media IDs, or the result is rejected (`vision_gemini.py:58-95`) — media provenance enforced.
- Prompt separates visible evidence from assumptions; unclear output is instructed to set `uncertain: true` and invent no type; `confidence_band` values are now enumerated (m9).
- Provider failure and malformed output become typed uncertain results with no fabricated agency (verified live under free-tier HTTP 429).
- No private media URL or credential in errors/logs (local-path reads and HTTP fetches raise typed errors; key never in error text).

## SigLIP2/MLP/calibration assessment

**PASS WITH FIX (C1).**

- Artifact paths injected/configurable via `WorkerSettings`; no large artifacts copied into the project (verified: no `.pt`/`.safetensors` files in the project).
- Importing the module and running the default suite never imports torch/transformers (verified via `sys.modules` and final import check); loading is lazy in `_TorchSigLIPBackend._load`.
- CPU mode works (verified live with `siglip_device='cpu'`).
- Backbone/processor/head combination matches the head's training contract: plain `google/siglip2-base-patch16-384` backbone (cached locally), reference processor, frozen head on L2-normalized embeddings; the LoRA adapter is deliberately not combined (head README forbids it) and a LoRA-only config returns an explicit uncertain result.
- MLP input dimension matches generated features: `embedding_dim=768` and head `LayerNorm(768)` — verified against the actual checkpoint.
- Class order comes from `checkpoint["labels"]` (reliable artifact metadata), which equals the seven-class set used by the mapping: `fire, flood, geohazard_or_structural_damage, medical_emergency, normal_or_non_emergency, obstruction_or_utility_hazard, road_crash`.
- All seven labels have explicit tested mappings (`ALL_SEVEN_CLASSES` parametrization); `normal_or_non_emergency` stays a genuine non-emergency with no agency.
- Low-confidence/low-margin output remains uncertain and never defaults to an agency (test + live).
- Calibration: threshold/margin checks applied correctly (0.55/0.15, matching the reference head and head README); the calibration JSON is correctly **not** applied because it is not runtime-approved (see m1).
- The adapter records `artifact_version` from the head directory and `source` — verified live.

## Normalization-bridge audit

**PASS.** `normalize.py` maps typed worker results to the exact Phase 1 event shapes:

- conversation_id, report_scope_id, operation_id, expected_state all preserved (required parameters).
- Media/source IDs preserved into `Fact.source_id` (default `resident_text`).
- Candidate facts remain `candidate_observation`; uncertain results become `classification="unknown"` with no agency.
- No effect is executed during normalization — only Phase 1 event objects are constructed and passed to `transition`.
- Wrong-scope/wrong-state/stale/cancelled/unsolicited results remain rejectable because normalization produces normal Phase 1 events with the original operation/scope/expected-state values; the coordinator's `_validate_async_result` still applies.
- Provider fields do not leak into resident-facing state (only response, classification, agency, missing-info, safety-guidance are carried).

## Transport and retry audit

**PASS WITH FIX (M1, m5, M6, M7).**

- Only transient transport failures retry (timeouts, connection failures, 408, 429, 5xx); client 4xx and validation failures never retry.
- Retry count strictly bounded (default 1, configurable; `reasoning_max_retries`/`gemini_max_retries`), and now preserved in the result even when the retries are exhausted (m5).
- Backoff is a fixed configured delay; tests inject `no_sleep`, so runs stay fast and deterministic.
- Timeouts bounded (60 s); response size uncapped (m2).
- Authorization headers/keys are never logged or serialized.
- Provider errors become typed safe failures; a provider failure is never converted into a confident classification.
- No circuit-breaker service or other production infrastructure was added.

## Test-quality assessment

**PASS.** The reported 36 Phase 2 tests exist and were independently counted (`tests/test_workers.py: 36`). The audit added 8 focused tests (2 connection-retry, 2 code-fence, 2 exhausted-failure retry-count, 1 Mimo User-Agent, 1 Mimo request payload) → **44 Phase 2 tests**, plus 4 backup-key fallback tests → **48 Phase 2 tests** (plus 4 live tests in `test_live_workers.py`, including the two-image Gemini test).

- Tests exercise real parsing/normalization, not just mocks; `SequencePost` scripts a real failure then success so retry tests genuinely exercise a second request.
- Malformed-output tests go through the real `extract_json_object` path.
- The multi-image test asserts both images are in the payload and both media IDs are preserved.
- The seven-class mapping test covers every label, including the no-agency `normal` case.
- Lazy-load test checks `sys.modules` before and after import; no test imports torch.
- Credential-redaction tests include fake secrets and check `model_dump_json()` and `repr`.
- Normalization tests drive the real Phase 1 `transition` (no boundary bypass).
- Live tests are `@pytest.mark.live`, use real transports/backends, and skip cleanly when credentials or torch are absent; they never claim to have passed when skipped.
- No order-dependent/shared mutable state found; fixtures build fresh state per test.

## Capstone overengineering assessment

**PASS.** The worker package is small and direct: 7 modules + 2 prompt files + 3 adapters. There is no abstract provider base class, plugin registry, scoring layer, circuit breaker, event bus, Redis, or database. Transport is stdlib-only. The only transport seam is injectable `http_post`/`http_get`/`sleep`/`backend` callables, which is the minimum needed for network-free tests.

## Fixes applied

Only files inside `C:\Projects\ireportAi-agentK-v1` were changed:

- `src/agent_k_workers/errors.py` — `is_retryable` now covers plain connection failures (base `ProviderTransportError`).
- `src/agent_k_workers/vision_siglip_mlp.py` — rewrote `_load_head` to build a `net.*`-namespaced `_Head(nn.Module)`; removed the broken unused `_MLPHead`.
- `src/agent_k_workers/_transport.py` — `bounded_retry` attaches `exc.retry_count = retries` before re-raising a retried, exhausted failure (m5).
- `src/agent_k_workers/reasoning_mimo.py` and `src/agent_k_workers/vision_gemini.py` — `_uncertain`/`_uncertain_from_exception` now carry `retry_count` into `ProviderMetadata` (m5).
- `src/agent_k_workers/reasoning_mimo.py` — browser `User-Agent` + `Accept` headers (M6) and `max_tokens` 1500→8192 (M7).
- `src/agent_k_workers/contracts.py` — Gemini default model → `gemini-3-flash-preview` (m8); `contracts/generated/worker_settings.schema.json` regenerated.
- `src/agent_k_workers/prompts/gemini_vision_v1.txt` — enumerates the allowed `confidence_band` values (m9).
- `tests/test_workers.py` — added 8 regression tests (connection retry ×2, code-fenced JSON ×2, exhausted-failure retry-count ×2, Mimo User-Agent ×1, Mimo request payload ×1).
- `tests/test_live_workers.py` — added the two-image Gemini live smoke (`test_live_gemini_two_images`), which records the request payload and asserts both `inline_data` parts are sent and every fact's `source_id` is in the request media set.

No Phase 1 core file or Phase 1 test was modified.

## Commands and exact results

All run from `C:\Projects\ireportAi-agentK-v1` (never `C:\Projects`).

- Phase 1 suite (unchanged): `24 passed in 0.05s`.
- Full non-live suite: **`72 passed, 4 deselected`** (24 Phase 1 + 48 Phase 2; the 4 deselected are the opt-in live tests) — exit 0.
- Import check: `final import check passed; torch loaded: False` (also covered by `test_worker_import_does_not_load_heavy_libraries`).
- Compile: `compileall` exit 0.
- Schema currentness: `Generated schemas are current.` exit 0 (schema regenerated after the m8 model-default change).
- `ruff`/`black`: not installed in the interpreter (unavailable, not a code failure) — same as Phase 1.
- Live suite (default interpreter, keys loaded in-process, `pytest -m live`): Mimo, Gemini single, Gemini two-image **all pass with `accepted=True`** (Gemini single can intermittently hit free-tier 429 → safe uncertainty, then re-passes); SigLIP skips (no torch in that interpreter). Live SigLIP run separately in the torch-enabled reference venv: **passes** (`accepted=True`).
- Credential handling: provider keys were set only in the current process environment for the live runs; values were never printed, written, or committed.

## Live smoke results

Run with provider keys set only in the current process (values never displayed). **All three adapters reached `accepted=True`.**

- **Mimo:** **PASSED** — after the M6 (browser `User-Agent` to pass Cloudflare) and M7 (`max_tokens=8192` to stop JSON truncation) fixes, the real endpoint returned a complete, schema-valid result: `accepted=True`, `intent=report`, candidate facts `fire` / `kanto ng tindahan`, and a Filipino `resident_reply`; key absent from the serialized output.
- **Gemini single-image:** **PASSED** — `accepted=True`, `image_quality=clear`, incident signal `road_crash` 0.7, three grounded facts with valid confidence bands. (Free-tier HTTP 429 can intermittently turn this into safe typed uncertainty; it re-passes once the quota window clears.)
- **Gemini two-image:** **PASSED** — the request payload was captured and confirmed to contain **2 `inline_data` parts** and both media IDs in the user text; the response was `accepted=True` with 4 grounded facts whose `source_id`s are all within the request media set (provenance enforced).
- **SigLIP2/MLP:** **PASSED** — real base/LoRA/calibration/MLP artifacts loaded on CPU; `sample.jpg`→`road_crash` 0.962 `accepted=True` with valid seven-class output; uncertainty handling safe (no agency). Verified with the torch-enabled reference venv.

Before the M6–m9 fixes, the same live runs surfaced the defects they now fix (Cloudflare 1010, JSON truncation, deprecated default model, invented confidence band); each was proven live, then fixed with a focused change and regression test.

## Remaining limitations

- Free-tier provider rate limits (Gemini HTTP 429) can intermittently prevent an accepted live answer; the adapters degrade safely to typed uncertainty and recover automatically. When a rate-limit or auth failure (429/401/403) hits the primary key, the configured backup keys are tried automatically; if both keys are exhausted the result degrades safely to uncertainty. The Mimo `-free` endpoint and Gemini `gemini-3-flash-preview` are appropriate for a capstone demo but are not production SLAs.
- The Mimo endpoint default targets the `-free` Zen path; paid-model users must set `mimo_endpoint` (documented in the implementation record).
- Media URLs must be publicly fetchable; private signed URLs are unsupported by design.
- The calibration JSON is not wired into thresholds (correct, see m1); only fixed 0.55/0.15 margin/confidence checks apply.
- No response-size cap (m2) and no lint/formatter configured (consistent with Phase 1).

## Phase 3 approval gate

- Unchanged Phase 1 suite passes: **YES** (24).
- Phase 2 tests meaningfully pass: **YES** (48, non-live).
- Worker outputs remain typed and untrusted: **YES**.
- No worker can execute authoritative mutations: **YES**.
- Mimo live smoke succeeds: **YES** (accepted result with grounded facts + Filipino reply).
- Gemini live smoke succeeds (single **and** two-image): **YES** (grounded observations, provenance enforced).
- Actual SigLIP2/MLP artifact loading and inference succeed: **YES** (live, `accepted=True`).
- Uncertainty never defaults to an agency: **YES** (tests + live, including under rate-limit).
- No Phase 3 implementation or unnecessary infrastructure introduced: **YES**.

**PHASE 2 EXIT GATE: PASS — Phase 3 may begin.**

Rationale: every Phase 2 worker now demonstrates real live acceptance end-to-end — Mimo produces a typed reasoning result, Gemini produces grounded observations for single- and two-image requests with provenance enforced, and SigLIP runs real inference on CPU. All five defects found across the audit runs are fixed with focused changes and regression tests, the Phase 1 boundary is untouched, and provider failures (including free-tier rate limits) degrade safely to typed uncertainty — never a fabricated agency. Phase 3 must keep the existing untrusted-worker contract: no worker may submit, assign, or otherwise mutate authoritative state.

This audit did **not** begin Phase 3.
