"""Focused Stage 3 worker evidence-contract tests (no live providers)."""

from __future__ import annotations

import json

from agent_k_api.workers_adapter import _merge_vision
from agent_k_workers import (
    GeminiVisionWorker,
    MediaReference,
    ProviderMetadata,
    SigLIPEvidence,
    SigLIPObservation,
    VisionWorkerRequest,
    VisionWorkerResult,
    WorkerSettings,
    siglip_to_vision_result,
)
from agent_k_workers._transport import HttpResponse
from agent_k_workers.contracts import (
    IncidentTypeSignal,
    PhotoObservation,
    UncertaintyReason,
    WorkerFact,
)


class _Post:
    def __init__(self, payload: dict) -> None:
        self.payload = payload

    def __call__(self, url, payload, headers, timeout):
        return HttpResponse(
            status=200,
            text=json.dumps(
                {"candidates": [{"content": {"parts": [{"text": json.dumps(self.payload)}]}}]}
            ),
        )


def _request(*media_ids: str) -> VisionWorkerRequest:
    return VisionWorkerRequest(
        conversation_id="conversation-1",
        media=tuple(
            MediaReference(media_id=media_id, media_path=__file__)
            for media_id in media_ids
        ),
    )


def test_gemini_keeps_every_photo_in_request_order_without_a_final_classification():
    payload = {
        "schema_version": "1.0",
        "image_quality": "clear",
        "candidate_facts": [],
        "incident_type_signals": [],
        # Deliberately reverse the model output: the contract normalizes to
        # coordinator request order, not an untrusted provider order.
        "photo_observations": [
            {
                "media_id": "photo-2",
                "accepted": False,
                "grounded_description": None,
                "candidate_facts": [],
                "incident_type_signals": [],
                "image_quality": "unclear",
                "contradictions": [],
                "uncertainty_reasons": [
                    {"code": "unclear_media", "reason": "image is too blurred"}
                ],
            },
            {
                "media_id": "photo-1",
                "accepted": True,
                "grounded_description": "A wet road and a fallen tree are visible.",
                "candidate_facts": [
                    {
                        "key": "scene",
                        "value": "wet road and fallen tree",
                        "source_id": "photo-1",
                        "confidence_band": "medium",
                    }
                ],
                "incident_type_signals": [],
                "image_quality": "clear",
                "contradictions": [],
                "uncertainty_reasons": [],
            },
        ],
        "missing_facts": [],
    }
    worker = GeminiVisionWorker(
        WorkerSettings(gemini_api_key="test-key"), http_post=_Post(payload)
    )

    result = worker.analyze(_request("photo-1", "photo-2"))

    assert result.incident_type_signals == ()
    assert [item.media_id for item in result.photo_observations] == ["photo-1", "photo-2"]
    assert result.photo_observations[0].grounded_description == (
        "A wet road and a fallen tree are visible."
    )
    assert result.photo_observations[1].uncertainty_reasons[0].code == "unclear_media"
    assert all(
        item.provider_provenance[0].provider == "gemini"
        for item in result.photo_observations
    )


def test_siglip_legacy_observation_is_upgraded_to_shared_photo_evidence():
    evidence = SigLIPEvidence(
        accepted=True,
        label="fire",
        top_label="fire",
        confidence=0.91,
        margin=0.71,
        scores={"fire": 0.91},
        source="siglip2_mlp",
        artifact_version="head-v1",
        observations=(
            SigLIPObservation(
                media_id="photo-1",
                accepted=True,
                label="fire",
                top_label="fire",
                confidence=0.91,
                margin=0.71,
                scores={"fire": 0.91},
                source="siglip2_mlp",
                artifact_version="head-v1",
            ),
        ),
    )

    result = siglip_to_vision_result(evidence, _request("photo-1"))

    observation = result.photo_observations[0]
    assert observation.media_id == "photo-1"
    assert observation.incident_type_signals[0].incident_type == "fire"
    assert observation.provider_provenance[0].provider == "siglip2_mlp"


def test_merge_coalesces_provider_evidence_by_media_id_and_keeps_provenance():
    gemini = ProviderMetadata(provider="gemini", model="gemini-test")
    siglip = ProviderMetadata(provider="siglip2_mlp", model="siglip-test")
    gemini_result = VisionWorkerResult(
        accepted=True,
        candidate_facts=(
            WorkerFact(key="scene", value="fallen tree", source_id="photo-1"),
        ),
        photo_observations=(
            PhotoObservation(
                media_id="photo-1",
                accepted=True,
                grounded_description="A fallen tree blocks part of the road.",
                candidate_facts=(
                    WorkerFact(key="scene", value="fallen tree", source_id="photo-1"),
                ),
                image_quality="clear",
                provider=gemini,
                provider_provenance=(gemini,),
            ),
            PhotoObservation(
                media_id="photo-2",
                accepted=False,
                image_quality="unclear",
                uncertainty_reasons=(
                    UncertaintyReason(code="unclear_media", reason="blurred"),
                ),
                provider=gemini,
                provider_provenance=(gemini,),
            ),
        ),
        provider=gemini,
    )
    siglip_result = VisionWorkerResult(
        accepted=True,
        incident_type_signals=(
            IncidentTypeSignal(incident_type="obstruction_or_utility_hazard", confidence=0.8, source="siglip2_mlp"),
        ),
        photo_observations=(
            PhotoObservation(
                media_id="photo-1",
                accepted=True,
                incident_type_signals=(
                    IncidentTypeSignal(incident_type="obstruction_or_utility_hazard", confidence=0.8, source="siglip2_mlp"),
                ),
                image_quality="clear",
                provider=siglip,
                provider_provenance=(siglip,),
            ),
            PhotoObservation(
                media_id="photo-2",
                accepted=False,
                image_quality="unclear",
                provider=siglip,
                provider_provenance=(siglip,),
            ),
        ),
        provider=siglip,
    )

    merged = _merge_vision(gemini_result, siglip_result)

    assert [item.media_id for item in merged.photo_observations] == ["photo-1", "photo-2"]
    assert [item.provider for item in merged.photo_observations[0].provider_provenance] == [
        "gemini",
        "siglip2_mlp",
    ]
    assert merged.photo_observations[0].grounded_description
    assert merged.photo_observations[1].uncertainty_reasons[0].code == "unclear_media"
