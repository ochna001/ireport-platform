"""Acceptance coverage for Stage 3 advisory vision evidence.

These tests exercise the complete untrusted-worker -> normalizer -> pure-core
boundary.  Provider evidence is retained internally, but it never becomes a
resident-confirmed report fact or part of the resident HTTP state projection.
"""

from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from agent_k_api import create_app
from agent_k_api.workers_adapter import _merge_vision
from agent_k_core.models import (
    CoordinatorState,
    IncidentAssessment,
    VerificationFlag,
    Fact,
    FactProvenance,
    ProviderProvenance,
    StartReport,
    VisionImageQuality,
    VisionPhotoObservation,
    VisionWorkerResult as CoreVisionWorkerResult,
    WorkflowStatus,
)
from agent_k_core.transition import transition
from agent_k_workers.contracts import (
    IncidentTypeSignal,
    PhotoObservation,
    ProviderMetadata,
    UncertaintyReason,
    VisionWorkerResult,
    WorkerFact,
)
from agent_k_workers.normalize import to_phase1_vision_result


NOW = datetime(2026, 8, 7, tzinfo=timezone.utc)
GEMINI = ProviderMetadata(provider="gemini", model="gemini-test", latency_ms=12)
SIGLIP = ProviderMetadata(provider="siglip2_mlp", model="siglip-test", latency_ms=3)


def _fact(key: str, value: str, *, source_id: str) -> WorkerFact:
    return WorkerFact(
        key=key,
        value=value,
        source_type="vision",
        source_id=source_id,
    )


def _photo(
    media_id: str,
    provider: ProviderMetadata,
    *,
    accepted: bool = True,
    label: str | None = None,
    uncertain: bool = False,
    description: str | None = None,
    uncertainty: tuple[UncertaintyReason, ...] = (),
) -> PhotoObservation:
    signals = () if label is None else (
        IncidentTypeSignal(
            incident_type=label,
            confidence=0.9,
            source=provider.provider,
            uncertain=uncertain,
        ),
    )
    return PhotoObservation(
        media_id=media_id,
        accepted=accepted,
        grounded_description=description,
        candidate_facts=(_fact("scene", description, source_id=media_id),)
        if description
        else (),
        incident_type_signals=signals,
        image_quality="clear" if accepted else "unclear",
        uncertainty_reasons=uncertainty,
        provider=provider,
        provider_provenance=(provider,),
    )


def _start(state: CoordinatorState, *, scope: str = "scope-1"):
    return transition(
        state,
        StartReport(
            event_id=f"start-{scope}",
            conversation_id="conv-1",
            created_at=NOW,
            report_scope_id=scope,
            idempotency_key=f"key-{scope}",
            operation_id=f"op-{scope}",
            media_ids=("m1", "m2", "m3"),
        ),
    ).state


def _normalize(worker_result: VisionWorkerResult, *, scope: str = "scope-1"):
    return to_phase1_vision_result(
        worker_result,
        event_id="vision-result",
        conversation_id="conv-1",
        created_at=NOW,
        report_scope_id=scope,
        operation_id=f"op-{scope}",
        expected_state=WorkflowStatus.ANALYZING,
    )


def test_three_ordered_photo_observations_survive_normalization_and_new_scope_reset():
    worker_result = VisionWorkerResult(
        accepted=True,
        incident_type_signals=(
            IncidentTypeSignal(incident_type="fire", confidence=0.88, source="gemini"),
        ),
        photo_observations=(
            _photo("m1", GEMINI, label="fire", description="flames by a shed"),
            _photo("m2", GEMINI, description="smoke above a roof"),
            _photo(
                "m3",
                GEMINI,
                accepted=False,
                description="blurred road scene",
                uncertainty=(
                    UncertaintyReason(code="unclear_media", reason="blurred image"),
                ),
            ),
        ),
        provider=GEMINI,
    )
    state = _start(CoordinatorState(conversation_id="conv-1"))
    state = transition(state, _normalize(worker_result)).state

    assert state.classification == "fire"
    assert state.vision_advisory is not None
    observations = state.vision_advisory.photo_observations
    assert [item.media_id for item in observations] == ["m1", "m2", "m3"]
    assert observations[2].accepted is False
    assert observations[2].uncertainty_reasons[0].code == "unclear_media"
    assert all(
        fact.confirmation_state == FactProvenance.CANDIDATE_OBSERVATION
        for item in observations
        for fact in item.candidate_facts
    )

    # A new report is isolated from both report facts and internal evidence.
    settled = state.model_copy(
        update={
            "status": WorkflowStatus.CANCELLED,
            "active_operation": None,
        }
    )
    new_state = _start(settled, scope="scope-2")
    assert new_state.report_scope_id == "scope-2"
    assert new_state.facts == ()
    assert new_state.vision_advisory is None


def test_gemini_and_siglip_coalesce_per_photo_and_keep_both_provenances():
    gemini = VisionWorkerResult(
        accepted=True,
        incident_type_signals=(
            IncidentTypeSignal(incident_type="fire", confidence=0.9, source="gemini"),
        ),
        photo_observations=tuple(
            _photo(media_id, GEMINI, label="fire", description=f"Gemini {media_id}")
            for media_id in ("m1", "m2", "m3")
        ),
        provider=GEMINI,
    )
    siglip = VisionWorkerResult(
        accepted=True,
        incident_type_signals=(
            IncidentTypeSignal(incident_type="fire", confidence=0.91, source="siglip2_mlp"),
        ),
        photo_observations=tuple(
            _photo(media_id, SIGLIP, label="fire", description=f"SigLIP {media_id}")
            for media_id in ("m1", "m2", "m3")
        ),
        provider=SIGLIP,
    )

    merged = _merge_vision(gemini, siglip)

    assert [item.media_id for item in merged.photo_observations] == ["m1", "m2", "m3"]
    for observation in merged.photo_observations:
        assert {item.provider for item in observation.provider_provenance} == {
            "gemini", "siglip2_mlp"
        }
        assert {fact.value for fact in observation.candidate_facts} == {
            f"Gemini {observation.media_id}",
            f"SigLIP {observation.media_id}",
        }


def test_playback_context_excludes_pixel_fire_from_resident_classification_but_retains_it():
    playback = VisionWorkerResult(
        accepted=True,
        candidate_facts=(_fact("media_source", "movie playback screen", source_id="m1"),),
        photo_observations=(
            _photo(
                "m1",
                GEMINI,
                description="photograph of a movie playback screen",
            ),
        ),
        provider=GEMINI,
    )
    pixel_fire = VisionWorkerResult(
        accepted=True,
        incident_type_signals=(
            IncidentTypeSignal(incident_type="fire", confidence=0.98, source="siglip2_mlp"),
        ),
        photo_observations=(
            _photo("m1", SIGLIP, label="fire", description="pixel fire signal"),
        ),
        provider=SIGLIP,
    )

    merged = _merge_vision(playback, pixel_fire)

    assert merged.recommended_agency is None
    assert merged.incident_type_signals[0].incident_type == "normal_or_non_emergency"
    pixel_signal = next(
        signal
        for signal in merged.photo_observations[0].incident_type_signals
        if signal.source == "siglip2_mlp"
    )
    assert pixel_signal.incident_type == "fire"
    assert pixel_signal.uncertain is True


def test_legacy_aggregate_worker_result_still_normalizes_without_photo_observations():
    event = _normalize(
        VisionWorkerResult(
            accepted=False,
            uncertainty_reasons=(
                UncertaintyReason(code="provider_error", reason="provider unavailable"),
            ),
            provider=GEMINI,
        )
    )
    assert event.classification == "unknown"
    assert event.photo_observations == ()
    assert event.provider_provenance[0].provider == "gemini"


@pytest.mark.parametrize(("emergency_state", "flags", "warning", "media_name", "description", "needs_context"), [
    ("normal_non_emergency", (), "non_emergency", "clip.mp4", "", False),
    ("possible_emergency", (VerificationFlag(
        code="photo_shows_media_playback", message="internal media finding",
    ),), "credibility", "clip.mp4", "", False),
    ("unclear_evidence", (), None, "photo.jpg", "", False),
    ("unclear_evidence", (), None, "clip.mp4", "Video report with one short clip and no written description.", True),
    ("unclear_evidence", (), None, "clip.mov", "testtesttest", True),
    ("unclear_evidence", (), None, "clip.webm", "A motorcycle hit someone near the market.", False),
])
def test_resident_http_state_exposes_only_resident_safe_media_screening(
    emergency_state, flags, warning, media_name, description, needs_context,
):
    class ProvenanceVision:
        def analyze(self, effect):
            return CoreVisionWorkerResult(
                event_id="internal-vision-result",
                conversation_id=effect.conversation_id,
                created_at=effect.created_at,
                report_scope_id=effect.report_scope_id,
                operation_id=effect.operation_id,
                expected_state=effect.expected_state,
                classification="unknown",
                incident_assessment=IncidentAssessment(
                    accepted=True, overview="Internal overview.",
                    emergency_state=emergency_state, severity=0, urgency="unknown",
                    confidence="medium", verification_flags=flags,
                ),
                candidate_facts=(
                    Fact(
                        key="scene",
                        value="internal provider evidence",
                        source_type="gemini-secret",
                        source_id="m1",
                        confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
                    ),
                ),
                photo_observations=(
                    VisionPhotoObservation(
                        media_id="m1",
                        accepted=True,
                        image_quality=VisionImageQuality.UNCLEAR,
                        provider=ProviderProvenance(
                            provider="gemini-secret",
                            model="internal-model",
                            latency_ms=17,
                        ),
                    ),
                ),
                provider_provenance=(
                    ProviderProvenance(
                        provider="gemini-secret",
                        model="internal-model",
                        latency_ms=17,
                    ),
                ),
            )

    app = create_app(
        api_key="test-key",
        vision=ProvenanceVision(),
        owner_provider=lambda request: "resident-1",
    )
    client = TestClient(app)
    headers = {"X-API-Key": "test-key"}
    conversation_id = client.post("/v1/conversations", headers=headers).json()[
        "conversation_id"
    ]
    initial_facts = [Fact(
        key=key, value=value, source_type="resident", source_id="input",
        confirmation_state=FactProvenance.RESIDENT_REPORTED,
    ).model_dump(mode="json") for key, value in (
        ("media_url:m1", f"https://example.test/{media_name}"), ("description", description),
    ) if value]
    response = client.post(
        f"/v1/conversations/{conversation_id}/events",
        headers=headers,
        json={
            "event_id": "start-api",
            "conversation_id": conversation_id,
            "created_at": NOW.isoformat(),
            "kind": "start_report",
            "defer_analysis": True,
            "report_scope_id": "api-scope",
            "idempotency_key": "api-key",
            "operation_id": "api-op",
            "media_ids": ["m1"],
            "initial_facts": initial_facts,
        },
    )

    assert response.status_code == 200
    assert response.json()["state"]["status"] == "ready_for_review"
    assert response.json()["state"]["submission_media_reviewed"] is False
    response = client.post(
        f"/v1/conversations/{conversation_id}/events",
        headers=headers,
        json={
            "event_id": "review-api",
            "conversation_id": conversation_id,
            "created_at": NOW.isoformat(),
            "kind": "request_final_confirmation",
            "report_scope_id": "api-scope",
            "review_media": True,
        },
    )
    assert response.status_code == 200
    resident_state = response.json()["state"]
    assert resident_state["status"] == "final_confirmation"
    assert resident_state["receipt"] is None
    assert resident_state["submission_media_reviewed"] is True
    assert resident_state["classification"] is None
    assert resident_state.get("media_review_warning") == warning
    assert resident_state.get("media_needs_context", False) is needs_context
    assert "internal media finding" not in str(resident_state)
    assert "vision_advisory" not in resident_state
    # The API projection cannot reveal provider/model/latency even if the
    # internal state later carries those values.
    assert "provider" not in str(resident_state).casefold()
    assert "gemini-secret" not in str(resident_state)
    assert "internal-model" not in str(resident_state)
    assert "internal provider evidence" not in str(resident_state)
