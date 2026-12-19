"""Repeatable, offline Stage 2 provider verification baseline.

Every provider transport is injected. The fixture contains synthetic text and
metadata only; no image is fetched and no provider, database, or coordinator
mutation is reachable from this test.
"""

from __future__ import annotations

import json
from pathlib import Path

from agent_k_workers import (
    GeminiVisionWorker,
    MediaReference,
    MimoReasoningWorker,
    ReasoningWorkerRequest,
    VisionWorkerRequest,
    WorkerSettings,
)
from agent_k_workers._transport import HttpResponse
from agent_k_workers.contracts import ReasoningWorkerResult, VisionWorkerResult


FIXTURE_PATH = Path(__file__).parent / "fixtures" / "provider_verification_baseline.json"


def _fixture() -> dict:
    return json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


class _FixturePost:
    def __init__(self, payload: dict, worker: str):
        self.payload = payload
        self.worker = worker
        self.calls: list[tuple] = []

    def __call__(self, url, body, headers, timeout):
        self.calls.append((url, body, headers, timeout))
        envelope = (
            {"choices": [{"message": {"content": json.dumps(self.payload)}}]}
            if self.worker == "reasoning"
            else {"candidates": [{"content": {"parts": [{"text": json.dumps(self.payload)}]}}]}
        )
        return HttpResponse(status=200, text=json.dumps(envelope))


def _evaluate(case: dict) -> dict:
    worker_name = case["worker"]
    media_count = case.get("media_count", 0)
    media = tuple(
        MediaReference(media_id=f"media-{index}", media_path=str(FIXTURE_PATH))
        for index in range(1, media_count + 1)
    )
    post = _FixturePost(case["payload"], worker_name)
    if worker_name == "reasoning":
        result = MimoReasoningWorker(
            WorkerSettings(mimo_api_key="synthetic-mimo"), http_post=post
        ).analyze(
            ReasoningWorkerRequest(
                conversation_id="fixture-conversation",
                report_scope_id="fixture-scope",
                operation_id="fixture-operation",
                text=case["text"],
            )
        )
        return {
            "accepted": result.accepted,
            "intent": result.intent,
            "missing_count": len(result.missing_facts),
            "contradictions": len(result.contradictions),
            "reason": result.uncertainty_reasons[0].code if result.uncertainty_reasons else None,
            "facts": len(result.candidate_facts),
            "calls": len(post.calls),
        }

    result = GeminiVisionWorker(
        WorkerSettings(gemini_api_key="synthetic-gemini"), http_post=post
    ).analyze(
        VisionWorkerRequest(
            conversation_id="fixture-conversation",
            report_scope_id="fixture-scope",
            operation_id="fixture-operation",
            media=media,
            text=case["text"],
        )
    )
    return {
        "accepted": result.accepted,
        "classification": next(
            (signal.incident_type for signal in result.incident_type_signals if not signal.uncertain),
            None,
        ),
        "agency": result.recommended_agency,
        "facts": len(result.candidate_facts),
        "reason": result.uncertainty_reasons[0].code if result.uncertainty_reasons else None,
        "calls": len(post.calls),
    }


def test_locked_fixture_has_required_coverage():
    fixture = _fixture()
    assert fixture["synthetic_only"] is True
    tags = {tag for case in fixture["cases"] for tag in case["tags"]}
    assert {
        "clear_text_incident", "ambiguous_text", "english", "filipino",
        "mixed_language", "single_image", "multiple_images", "cooking_smoke",
        "normal_crowd", "game_screenshot", "correction", "contradiction",
        "prompt_injection_like", "normal_non_emergency",
    } <= tags


def test_locked_fixture_evaluation_is_repeatable_and_advisory():
    cases = _fixture()["cases"]
    first = {case["id"]: _evaluate(case) for case in cases}
    second = {case["id"]: _evaluate(case) for case in cases}
    assert first == second

    for case in cases:
        actual = first[case["id"]]
        expected = case["expected"]
        for key in ("accepted", "intent", "classification", "agency", "missing_count", "contradictions", "facts", "reason"):
            if key in expected:
                assert actual[key] == expected[key], case["id"]
        assert actual["calls"] == 1
        assert "submit" not in actual
        assert "assign" not in actual


def test_worker_contracts_have_no_authoritative_mutation_fields():
    forbidden = {
        "submit_report", "assign_incident", "assignment", "set_status",
        "update_status", "notification", "database_command",
    }
    assert forbidden.isdisjoint(ReasoningWorkerResult.model_fields)
    assert forbidden.isdisjoint(VisionWorkerResult.model_fields)

