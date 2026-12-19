# Stage 2 provider verification baseline

Date: 2026-08-04

This baseline is offline and synthetic. `tests/fixtures/provider_verification_baseline.json`
contains locked text/media metadata and scripted provider payloads; it contains
no real photographs, credentials, or live endpoint responses. The evaluator in
`tests/test_provider_verification_baseline.py` injects transports into the
existing adapters and runs each case twice to prove repeatability.

## Adapter inventory

- Mimo: `src/agent_k_workers/reasoning_mimo.py`, OpenCode-compatible chat
  endpoint, typed reasoning result, bounded retry and backup-key fallback.
- Gemini: `src/agent_k_workers/vision_gemini.py`, `generateContent` multimodal
  adapter, single/multi-image support, typed candidate evidence, bounded retry
  and backup-key fallback.
- SigLIP2/MLP: `src/agent_k_workers/vision_siglip_mlp.py`, lazy local backend
  with class mapping, confidence/margin gating, and no network call from the
  deterministic test path.
- Shared safety boundary: `_json_utils.py` rejects command-like fields/text;
  `contracts.py` exposes advisory facts/signals only; `normalize.py` retains
  `candidate_observation` provenance and never creates an authoritative effect.

## Artifact/configuration inventory

Configured in the ignored local profile (values are not reproduced here):

- Mimo endpoint/model: configured.
- Gemini model: configured.
- SigLIP processor and LoRA paths: configured and present in the preserved
  legacy artifact tree.
- SigLIP MLP path: configured, but the configured path does not currently
  resolve; the preserved reference head exists under the documented
  `version1.1/models/siglip2_supervised_head_5th/mlp_head.pt` path.
- SigLIP calibration path: not configured in the local profile.
- Provider credentials: present locally but intentionally not printed,
  copied, committed, or used by this baseline.

No live Mimo, Gemini, or SigLIP inference was run for Stage 2. The live worker
module remains explicitly opt-in through the existing `live` pytest marker and
requires operator-supplied credentials/artifacts.

## Locked coverage and safety evidence

The fixture covers clear and ambiguous English/Filipino/mixed-language text,
single and multiple images, cooking smoke versus fire, crowds, game screenshots,
normal/non-emergency reports, corrections, contradictions, and
prompt-injection-like text/image content. Existing worker tests additionally
cover malformed JSON/schema output, timeout, connection failure, HTTP 429/5xx,
bounded retry exhaustion, backup-key fallback, media limits, and low-confidence
SigLIP evidence.

All worker results remain untrusted advisory contracts. No fixture transport
has access to Supabase or coordinator mutation tools, and no worker contract
contains assignment, submission, status mutation, or database-write effects.
