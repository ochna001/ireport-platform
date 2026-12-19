"""Export deterministic JSON Schemas for the public contracts."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from pydantic import TypeAdapter

from agent_k_api.contracts import AppendCorrectionRequest, AppendEvidenceRequest
from agent_k_core.models import CoordinatorState, Effect, Event, TransitionResult
from agent_k_tools.contracts import (
    AppendResult,
    AppendUpdate,
    StatusLookupInput,
    StatusLookupResult,
    SubmitReportInput,
    SubmitReportResult,
)
from agent_k_workers.contracts import (
    IncidentAssessment,
    IncidentAssessmentRequest,
    ReasoningWorkerRequest,
    ReasoningWorkerResult,
    PhotoObservation,
    SigLIPEvidence,
    VisionWorkerRequest,
    VisionWorkerResult,
    WorkerSettings,
)

ROOT = Path(__file__).resolve().parents[1]
OUTPUT_DIR = ROOT / "contracts" / "generated"
CONTRACTS = {
    "coordinator_state.schema.json": CoordinatorState,
    "event.schema.json": TypeAdapter(Event),
    "effect.schema.json": TypeAdapter(Effect),
    "transition_result.schema.json": TransitionResult,
    "worker_settings.schema.json": WorkerSettings,
    "reasoning_worker_request.schema.json": ReasoningWorkerRequest,
    "reasoning_worker_result.schema.json": ReasoningWorkerResult,
    "incident_assessment.schema.json": IncidentAssessment,
    "incident_assessment_request.schema.json": IncidentAssessmentRequest,
    "vision_worker_request.schema.json": VisionWorkerRequest,
    "vision_worker_result.schema.json": VisionWorkerResult,
    "photo_observation.schema.json": PhotoObservation,
    "siglip_evidence.schema.json": SigLIPEvidence,
    "submit_report_input.schema.json": SubmitReportInput,
    "submit_report_result.schema.json": SubmitReportResult,
    "status_lookup_input.schema.json": StatusLookupInput,
    "status_lookup_result.schema.json": StatusLookupResult,
    "append_update.schema.json": AppendUpdate,
    "append_result.schema.json": AppendResult,
    "append_evidence_request.schema.json": AppendEvidenceRequest,
    "append_correction_request.schema.json": AppendCorrectionRequest,
}


def rendered_contracts() -> dict[str, str]:
    rendered: dict[str, str] = {}
    for filename, contract in CONTRACTS.items():
        schema = contract.json_schema() if isinstance(contract, TypeAdapter) else contract.model_json_schema()
        rendered[filename] = json.dumps(schema, indent=2, sort_keys=True) + "\n"
    return rendered


def export() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    for filename, content in rendered_contracts().items():
        (OUTPUT_DIR / filename).write_text(content, encoding="utf-8", newline="\n")


def check() -> bool:
    expected = rendered_contracts()
    return all(
        (OUTPUT_DIR / filename).exists()
        and (OUTPUT_DIR / filename).read_text(encoding="utf-8") == content
        for filename, content in expected.items()
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if args.check:
        if check():
            print("Generated schemas are current.")
            return 0
        print("Generated schemas are missing or stale.")
        return 1
    export()
    print(f"Exported {len(CONTRACTS)} schemas to {OUTPUT_DIR}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
