"""Smoke check for the configured real Gemini reasoning and vision workers."""

from __future__ import annotations

import argparse
import os
from pathlib import Path

from agent_k_workers import (
    GeminiVisionWorker,
    MediaReference,
    GeminiReasoningWorker,
    ReasoningWorkerRequest,
    VisionWorkerRequest,
    WorkerSettings,
)


ROOT = Path(__file__).resolve().parents[1]


def load_env(path: Path) -> None:
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        name = name.strip()
        value = value.strip().strip('"')
        if name and name not in os.environ:
            os.environ[name] = value


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--image", type=Path, required=True)
    args = parser.parse_args()
    if not args.image.is_file():
        raise FileNotFoundError(args.image)

    load_env(ROOT / ".env")
    local_profile = ROOT / "config" / "providers.local.json"
    if not os.environ.get("AGENT_K_PROVIDER_CONFIG") and local_profile.is_file():
        os.environ["AGENT_K_PROVIDER_CONFIG"] = str(local_profile)
    settings = WorkerSettings.from_env().model_copy(
        update={
            "reasoning_timeout_seconds": 90,
            "reasoning_max_retries": 0,
            "gemini_timeout_seconds": 60,
            "gemini_max_retries": 0,
        }
    )

    reasoning = GeminiReasoningWorker(settings).analyze(
        ReasoningWorkerRequest(
            conversation_id="local-provider-smoke",
            report_scope_id="local-provider-smoke",
            operation_id="gemini-reasoning-smoke",
            text="May usok at apoy sa tabi ng palengke. Ano ang kulang sa report?",
        )
    )
    print("Gemini reasoning provider responded")
    print(f"  accepted: {reasoning.accepted}")
    print(f"  turn intent: {reasoning.turn_intent or reasoning.intent or 'none'}")
    print(
        "  uncertainty: "
        + (", ".join(f"{item.code}: {item.reason}" for item in reasoning.uncertainty_reasons) or "none")
    )
    print(f"  validation errors: {', '.join(reasoning.provider.validation_errors) or 'none'}")

    vision = GeminiVisionWorker(settings).analyze(
        VisionWorkerRequest(
            conversation_id="local-provider-smoke",
            report_scope_id="local-provider-smoke",
            operation_id="gemini-smoke",
            media=(MediaReference(media_id="smoke-image", media_path=str(args.image)),),
            text="Describe this image as evidence. Do not assume it is an emergency.",
        )
    )
    print("Gemini provider responded")
    print(f"  accepted: {vision.accepted}")
    print(f"  image quality: {vision.image_quality}")
    print(f"  candidate facts: {len(vision.candidate_facts)}")
    print(
        "  uncertainty: "
        + (", ".join(f"{item.code}: {item.reason}" for item in vision.uncertainty_reasons) or "none")
    )
    print(f"  validation errors: {', '.join(vision.provider.validation_errors) or 'none'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
