# Phase 2 Implementation Record

Date: 2026-08-01

## Scope completed

Phase 2 of the clean Agent K rebuild: real, typed, untrusted model worker
adapters behind the already-approved Phase 1 contracts. Three concrete adapters
were added outside the pure core:

1. **Mimo reasoning adapter** (`reasoning_mimo.py`) — text reasoning/conversation.
2. **Gemini vision adapter** (`vision_gemini.py`) — grounded multi-image evidence.
3. **SigLIP2 + trained MLP adapter** (`vision_siglip_mlp.py`) — fast local visual evidence.

The Phase 1 coordinator, state machine, effects, permissions, report scopes,
idempotency, and invariants remain authoritative and unchanged. All Phase 1
tests still pass unmodified. No Phase 3 code (FastAPI, Supabase, Docker,
applications) was added.

## Files added/changed

Added (all under `C:\Projects\ireportAi-agentK-v1`):

- `src/agent_k_workers/__init__.py` — public worker package API.
- `src/agent_k_workers/contracts.py` — typed worker contracts and `WorkerSettings`.
- `src/agent_k_workers/errors.py` — typed error hierarchy with explicit retryability.
- `src/agent_k_workers/_transport.py` — stdlib-only HTTP post/get and `bounded_retry`.
- `src/agent_k_workers/_json_utils.py` — JSON extraction and command-like output rejection.
- `src/agent_k_workers/_prompts.py` — packaged prompt loader.
- `src/agent_k_workers/_class_map.py` — seven-class to advisory-agency mapping.
- `src/agent_k_workers/reasoning_mimo.py` — Mimo adapter.
- `src/agent_k_workers/vision_gemini.py` — Gemini adapter.
- `src/agent_k_workers/vision_siglip_mlp.py` — SigLIP2/MLP adapter + class mapping.
- `src/agent_k_workers/normalize.py` — normalization to Phase 1 event shapes.
- `src/agent_k_workers/prompts/mimo_reasoning_v1.txt`
- `src/agent_k_workers/prompts/gemini_vision_v1.txt`
- `tests/test_workers.py` — focused Phase 2 adapter tests (fake transports/backends).
- `tests/test_live_workers.py` — opt-in live smoke tests (`@pytest.mark.live`).
- `contracts/generated/*.schema.json` — six new worker-contract schemas.

Changed (minimal, additive):

- `pyproject.toml` — package data for prompts, and a `live` pytest marker.
- `tools/export_schemas.py` — also exports the six worker-contract schemas.

No Phase 1 core file (`src/agent_k_core/*`) or Phase 1 test file was modified.

## How each adapter works

### Mimo reasoning adapter

Mirrors the existing OpenCode-compatible behavior in `ireportAI-v1`
(`OpenCodeProvider`): an OpenAI-style `chat/completions` POST. Endpoint and
model are configurable through `WorkerSettings` (`mimo_endpoint`,
`mimo_model`), defaulting to `https://opencode.ai/zen/v1/chat/completions` and
`mimo-v2.5-free`. The API key is injected, never hard-coded, and never printed.

`MimoReasoningWorker.analyze(request) -> ReasoningWorkerResult`:

1. Validates input size (`reasoning_max_text_chars`).
2. POSTs the system prompt + resident text/facts.
3. Parses `choices[0].message.content`, tolerates code fences, requires a JSON
   object, rejects command-like fields/wording, and requires schema version `1.0`.
4. Normalizes into a typed `ReasoningWorkerResult` (intent, candidate facts,
   missing facts, summary, clarification, safety wording, resident reply,
   contradictions, safety flags, provider metadata).

### Gemini vision adapter

Mirrors the existing `GeminiProvider` behavior (`generateContent`). Media
references are resolved from a local path or fetched via HTTP, base64-encoded
as `inline_data`, and all images are analyzed in a single turn. Endpoint, model,
and key are configurable (`gemini_base_url`, `gemini_model`, `gemini_api_key`).

`GeminiVisionWorker.analyze(request) -> VisionWorkerResult`:

1. Validates media count (`gemini_max_media`).
2. Builds one `contents` payload with every image as `inline_data`.
3. Parses `candidates[0].content.parts[0].text` as JSON.
4. Enforces that every candidate fact's `source_id` exists in the request media
   ids (grounded provenance), validates signals against the seven-class
   vocabulary, and derives only an advisory agency for confident signals.
5. Unclear/unsupported/error output becomes a typed uncertain result with no
   fabricated agency.

### SigLIP2 + trained MLP adapter

`SigLIPMLPVisionWorker.analyze(request) -> SigLIPEvidence` produces fast local
evidence. The heavy torch/transformers backend is created lazily on the first
call (`_TorchSigLIPBackend`); importing the module and running unit tests never
downloads a model or requires GPU memory. Tests inject a fake backend.

The real backend loads the plain `google/siglip2-base-patch16-384` backbone,
the processor, and the frozen trained MLP head, applies L2-normalized image
embeddings to the head, and returns `label`, `top_label`, `confidence`, `margin`,
`accepted`, and full score map. Low confidence or low margin keeps the result
uncertain. A pure function `siglip_to_vision_result` maps `SigLIPEvidence` into
a typed `VisionWorkerResult`, mapping the seven classes explicitly and never
mapping uncertain output or `normal_or_non_emergency` to an agency.

## Artifact/configuration paths used

Artifacts are referenced only through injected configuration; no files are
copied into this project and nothing is overwritten. Defaults in
`WorkerSettings`:

- Base model: `google/siglip2-base-patch16-384`
- LoRA adapter: reference `version1.1/models/siglip2_7class/lora_adapter`
- Calibration: reference `version1.1/config/calibration/siglip2_7class.json`
- Trained MLP head: reference `version1.1/models/siglip2_supervised_head_5th/mlp_head.pt`

A later balanced-normal head can be selected by changing
`siglip_mlp_head_path` (its directory name becomes `artifact_version`); the
current rollback artifact is never replaced automatically. The MLP head is
applied to plain backbone embeddings (the head's training contract), so the
LoRA adapter is not combined with it; a LoRA-only configuration is reported as
an explicitly unsupported uncertain result rather than a confident one.

## Typed normalization and validation behavior

All worker results are strict Pydantic contracts: frozen, `extra="forbid"`,
strict mode. Validation rejects:

- malformed JSON (`malformed_json`)
- missing required fields (`missing_fields`)
- unsupported schema versions (`unsupported_schema`)
- invalid enum values (intent, confidence band, severity, incident type, quality)
- oversized text (`oversized_text`)
- media limits (`media_limit_exceeded`) and unresolvable media (`unsupported_media`)
- command-like/permission-escalating output (`command_like_output`)

Command-like top-level keys (`submit_report`, `submit_incident`, `sql`,
`assign`, `incident_id`, …) and forbidden wording inside free text are rejected
and never executed. Candidate facts always carry `candidate_observation`
provenance. Provider metadata (`ProviderMetadata`) contains only provider,
model, source version, latency, retry count, and validation notes — never keys.

`normalize.py` maps worker results into the exact Phase 1 event shapes
(`ReasoningWorkerResult`, `VisionWorkerResult`), preserving candidate
provenance, leaving unknown classifications without an agency, and keeping
resident-facing text free of provider internals.

## Retry/fallback behavior

- Only transient failures retry: timeouts, connection failures, HTTP 408, 429,
  and 5xx.
- At most `reasoning_max_retries` / `gemini_max_retries` (default 1) bounded
  retries.
- Schema/validation failures and 4xx client errors are never retried.
- Backup API-key fallback: if the primary key fails with a key-relevant error
  (HTTP 429 rate limit or HTTP 401/403 auth), the adapter makes one bounded
  attempt using the configured backup key (`OPENCODE_API_KEY_BACKUP` /
  `GEMINI_API_KEY_BACKUP`). A successful fallback is recorded in
  `ProviderMetadata.notes` as `used_backup_key` and the attempt is counted in
  `retry_count`; without a backup key the error propagates unchanged. Non-key
  failures (5xx, validation, HTTP 404) never trigger the fallback, and an
  adapter with neither key configured returns a typed `credential_missing`
  uncertainty instead of calling the network.
- After exhausted retries or non-retryable failure the adapter returns a typed
  uncertain result; a provider failure is never converted into a confident
  classification.
- No circuit-breaker service was implemented (explicitly out of scope).

## Routing policy implemented

Fixed Phase 2 routing, implemented as documented policy rather than a service:

- Text-only turn → Mimo reasoning adapter.
- Photo turn → SigLIP2/MLP local evidence + Gemini vision adapter.
- Provider failure → bounded retry, then typed uncertain result.
- Serious disagreement → typed contradiction/uncertainty for the coordinator.

Both workers are not called for every request. No complex scoring or provider
arbitration was implemented.

## Tests and exact commands/results

All commands run from `C:\Projects\ireportAi-agentK-v1` (never from
`C:\Projects`). The default suite uses fake transports/backends only.

```bash
PYTHONPATH="C:/Projects/ireportAi-agentK-v1/src" "<USER_HOME>/.workbuddy/binaries/python/envs/default/Scripts/python.exe" -m pytest -c "C:/Projects/ireportAi-agentK-v1/pyproject.toml" "C:/Projects/ireportAi-agentK-v1/tests" -m "not live"
```

Result: `72 passed, 4 deselected` (24 Phase 1 + 48 Phase 2; the 4 deselected are
the opt-in live tests).

Phase 1 tests only (unchanged):

```bash
PYTHONPATH="C:/Projects/ireportAi-agentK-v1/src" "<USER_HOME>/.workbuddy/binaries/python/envs/default/Scripts/python.exe" -m pytest -c "C:/Projects/ireportAi-agentK-v1/pyproject.toml" "C:/Projects/ireportAi-agentK-v1/tests/test_scenarios.py" "C:/Projects/ireportAi-agentK-v1/tests/test_invariants.py" "C:/Projects/ireportAi-agentK-v1/tests/test_models.py" "C:/Projects/ireportAi-agentK-v1/tests/conftest.py" -p no:cacheprovider
```

Result: `24 passed` — identical to the Phase 1 audit baseline.

Import and compile checks:

```bash
PYTHONPATH="C:/Projects/ireportAi-agentK-v1/src" "<USER_HOME>/.workbuddy/binaries/python/envs/default/Scripts/python.exe" -c "from agent_k_workers import MimoReasoningWorker, GeminiVisionWorker, SigLIPMLPVisionWorker, WorkerSettings, siglip_to_vision_result; from agent_k_workers.normalize import to_phase1_reasoning_result, to_phase1_vision_result; print('Worker import check passed.')"
```

Result: `Worker import check passed.`

```bash
PYTHONPATH="C:/Projects/ireportAi-agentK-v1/src" "<USER_HOME>/.workbuddy/binaries/python/envs/default/Scripts/python.exe" -m compileall -q "C:/Projects/ireportAi-agentK-v1/src" "C:/Projects/ireportAi-agentK-v1/tools" "C:/Projects/ireportAi-agentK-v1/tests"
```

Result: no output, exit code 0.

Schema export/currentness:

```bash
PYTHONPATH="C:/Projects/ireportAi-agentK-v1/src" "<USER_HOME>/.workbuddy/binaries/python/envs/default/Scripts/python.exe" "C:/Projects/ireportAi-agentK-v1/tools/export_schemas.py"
PYTHONPATH="C:/Projects/ireportAi-agentK-v1/src" "<USER_HOME>/.workbuddy/binaries/python/envs/default/Scripts/python.exe" "C:/Projects/ireportAi-agentK-v1/tools/export_schemas.py" --check
```

Result: `Exported 10 schemas ...` then `Generated schemas are current.`

The 13 required Phase 2 test scenarios all pass (each listed in
`tests/test_workers.py`): valid Mimo normalization, malformed-JSON uncertainty,
command-like rejection (never an effect), timeout/503 bounded retries,
validation-failure non-retry, valid Gemini grounded normalization, multi-image
media preservation, Gemini unclear/error → no fabricated agency, seven-class
SigLIP mapping (incl. normal), SigLIP low-margin uncertainty without agency,
lazy loading/no heavy imports, no credential leakage, and Phase 1 coordinator
boundary normalization.

## Optional live tests

`tests/test_live_workers.py` holds opt-in smoke tests behind `@pytest.mark.live`
(Mimo, Gemini, SigLIP). They skip cleanly when credentials or artifacts are
unavailable and never claim to have passed when skipped.

Run: `pytest -m live` (requires `OPENCODE_API_KEY` / `GEMINI_API_KEY` in the
local environment, and for SigLIP a Python with torch/transformers plus the
reference artifacts).

Result this session: `3 passed, 1 deselected` — the Mimo and Gemini smokes ran
against real credentials/network and passed (the single-image Gemini smoke
occasionally degrades to typed uncertainty on a free-tier 429 and still
passes). A separate forced-backup live check proved that a simulated primary-key
429 falls back to the real backup key over the network for both Mimo and Gemini
(`accepted=True`, `notes=("used_backup_key",)`), with no key value appearing in
any worker result. The SigLIP smoke was run separately under the torch venv and
passed.

## Deferred Phase 3 work

- FastAPI transport, authentication/API-key middleware.
- Authoritative `submit_report`, status lookup, append-evidence, and
  append-correction tools against Supabase.
- Supabase persistence and any persistent storage.
- Docker and deployment.
- Resident/admin/responder application integration.
- Structured JSON logs, tracing, dashboards, Redis, event buses, and
  production resilience infrastructure.

## Known limitations

- The Mimo endpoint defaults to the `-free` OpenCode Zen path; paid-model users
  must set `mimo_endpoint` accordingly. No credentials are assumed.
- Gemini media resolution requires the media be a local path or a publicly
  fetchable URL. Private signed URLs are not supported by design.
- The SigLIP adapter classifies through the trained MLP head applied to plain
  backbone embeddings. LoRA zero-shot classification is intentionally not
  implemented; a LoRA-only configuration returns an explicit uncertain result.
- The retry policy uses a fixed configured delay; no exponential backoff or
  jitter was added (kept capstone-sized).
- Live provider tests depend on real network/model behavior and are not part of
  the default suite.
- The trained MLP head threshold defaults (0.55 confidence / 0.15 margin) are
  configurable through `WorkerSettings`; the calibration JSON is read as
  metadata and is not yet wired to override thresholds.
