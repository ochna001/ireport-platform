"""Phase 4 tests for the transport-side worker adapter.

The adapter is the only place that resolves coordinator ``media_ids`` back to
resident-submitted URLs and merges two independent vision opinions. It must:

- scope evidence per (conversation, report scope) so a new report can never see
  the previous report's media,
- keep every image (not only the first) in the worker request,
- ask a clarification instead of guessing when confident sources disagree,
- never map an unknown/uncertain classification to an agency,
- treat a text-only report as a valid report.
"""

from datetime import datetime, timezone
from threading import Event

import pytest
from fastapi.testclient import TestClient

from agent_k_api import create_app
from agent_k_api.workers_adapter import (
    EvidenceContext,
    EvidenceRegistry,
    RealReasoningPort,
    RealVisionPort,
    _merge_vision,
    _remove_satisfied_missing_facts,
    _is_clearly_displayed_media,
    _with_provider_diagnostics,
)
from agent_k_core.models import (
    AnalyzeEvidence,
    AnswerGeneralQuestion,
    Fact,
    FactProvenance,
    WorkflowStatus,
)
from agent_k_workers.contracts import (
    IncidentTypeSignal,
    MediaReference,
    PhotoObservation,
    ProviderMetadata,
    ReportContext,
    ReportPhoto,
    ReasoningWorkerResult,
    SafetyFlag,
    SigLIPEvidence,
    VisionWorkerRequest,
    VisionWorkerResult,
    WorkerFact,
)

NOW = datetime(2026, 8, 1, tzinfo=timezone.utc)
PROVIDER = ProviderMetadata(provider="test-provider", model="test-model")


def _resident_fact(key: str, value: str) -> Fact:
    return Fact(
        key=key,
        value=value,
        source_type="resident",
        source_id="resident_text",
        confirmation_state=FactProvenance.RESIDENT_REPORTED,
    )


def _analyze(media_ids=(), *, scope="scope-1", conversation="conv-1"):
    return AnalyzeEvidence(
        effect_id="effect-1",
        conversation_id=conversation,
        report_scope_id=scope,
        operation_id="op-1",
        expected_state=WorkflowStatus.ANALYZING,
        created_at=NOW,
        media_ids=media_ids,
    )


def _vision_result(label=None, *, accepted=True, agency=None, uncertain=False):
    signals = ()
    if label is not None:
        signals = (
            IncidentTypeSignal(
                incident_type=label, confidence=0.9, source="test", uncertain=uncertain
            ),
        )
    return VisionWorkerResult(
        accepted=accepted,
        incident_type_signals=signals,
        recommended_agency=agency,
        provider=PROVIDER,
    )


class RecordingVision:
    def __init__(self, result):
        self.result = result
        self.requests = []

    def analyze(self, request):
        self.requests.append(request)
        return self.result


class RecordingReasoning:
    def __init__(self, result):
        self.result = result
        self.requests = []

    def analyze(self, request):
        self.requests.append(request)
        return self.result


class RecordingVisionAppPort:
    def __init__(self, result):
        self.result = result
        self.effects = []

    def analyze(self, effect):
        self.effects.append(effect)
        return self.result


class RecordingSigLIP:
    def __init__(self, *, started: Event | None = None, error: Exception | None = None):
        self.started = started
        self.error = error

    def analyze(self, request):
        if self.started:
            self.started.set()
        if self.error:
            raise self.error
        return SigLIPEvidence(
            accepted=True,
            label="fire",
            top_label="fire",
            confidence=0.9,
            margin=0.3,
            source="siglip2_mlp",
            artifact_version="test-head",
        )


# ---------------------------------------------------------------------------
# Evidence registry scoping
# ---------------------------------------------------------------------------


def test_registry_records_media_description_and_location_values_from_resident_facts():
    registry = EvidenceRegistry()
    registry.record_facts(
        conversation_id="conv-1",
        report_scope_id="scope-1",
        facts=(
            _resident_fact("media_url:m1", "https://project.supabase.co/storage/v1/object/sign/reports/m1.jpg?token=signed"),
            _resident_fact("description", "Tree fell on the road"),
            _resident_fact("latitude", "14.1122"),
            _resident_fact("longitude", "122.9550"),
            _resident_fact("location_address", "Daet, Camarines Norte"),
        ),
    )
    context = registry.context(conversation_id="conv-1", report_scope_id="scope-1")
    assert context.media_urls == {"m1": "https://project.supabase.co/storage/v1/object/sign/reports/m1.jpg?token=signed"}
    assert context.text == "Tree fell on the road"
    assert context.has_complete_location


def test_registry_is_scoped_per_report_scope():
    registry = EvidenceRegistry()
    registry.record_facts(
        conversation_id="conv-1",
        report_scope_id="scope-1",
        facts=(_resident_fact("media_url:m1", "https://project.supabase.co/storage/v1/object/sign/reports/m1.jpg?token=signed"),),
    )
    fresh = registry.context(conversation_id="conv-1", report_scope_id="scope-2")
    assert fresh.media_urls == {}
    assert fresh.text is None


def test_registry_treats_a_later_description_fact_as_correction_history():
    registry = EvidenceRegistry()
    registry.record_facts(
        conversation_id="conv-1",
        report_scope_id="scope-1",
        facts=(_resident_fact("description", "Smoke near the market"),),
    )
    registry.record_facts(
        conversation_id="conv-1",
        report_scope_id="scope-1",
        facts=(_resident_fact("description", "Correction: smoke is at the barangay hall"),),
    )

    context = registry.context(conversation_id="conv-1", report_scope_id="scope-1")
    report_context = context.to_report_context()

    assert report_context.description == "Correction: smoke is at the barangay hall"
    assert [item.text for item in report_context.corrections] == [
        "Correction: smoke is at the barangay hall"
    ]


def test_registry_rejects_unapproved_resident_media_url():
    registry = EvidenceRegistry()
    registry.record_facts(
        conversation_id="conv-1",
        report_scope_id="scope-1",
        facts=(_resident_fact("media_url:m1", "http://127.0.0.1/admin"),),
    )
    assert registry.context(conversation_id="conv-1", report_scope_id="scope-1").media_urls == {}


def test_registry_ignores_non_evidence_facts():
    registry = EvidenceRegistry()
    registry.record_facts(
        conversation_id="conv-1",
        report_scope_id="scope-1",
        facts=(
            _resident_fact("status", "resolved"),
            _resident_fact("agency_type", "bfp"),
        ),
    )
    context = registry.context(conversation_id="conv-1", report_scope_id="scope-1")
    assert context.media_urls == {}
    assert context.text is None


# ---------------------------------------------------------------------------
# Vision port
# ---------------------------------------------------------------------------


def test_all_selected_images_reach_the_vision_worker():
    registry = EvidenceRegistry()
    registry.record_facts(
        conversation_id="conv-1",
        report_scope_id="scope-1",
        facts=(
            _resident_fact("media_url:m1", "https://project.supabase.co/storage/v1/object/sign/reports/m1.jpg?token=signed"),
            _resident_fact("media_url:m2", "https://project.supabase.co/storage/v1/object/sign/reports/m2.jpg?token=signed"),
        ),
    )
    gemini = RecordingVision(_vision_result("fire", agency="bfp"))
    port = RealVisionPort(gemini=gemini, registry=registry)

    event = port.analyze(_analyze(("m1", "m2")))

    assert len(gemini.requests) == 1
    submitted = gemini.requests[0]
    assert [media.media_id for media in submitted.media] == ["m1", "m2"]
    assert [media.media_url for media in submitted.media] == [
        "https://project.supabase.co/storage/v1/object/sign/reports/m1.jpg?token=signed",
        "https://project.supabase.co/storage/v1/object/sign/reports/m2.jpg?token=signed",
    ]
    assert event.classification == "fire"
    assert event.recommended_agency == "bfp"


def test_complete_report_context_crosses_the_vision_boundary_without_inference():
    registry = EvidenceRegistry()
    correction = Fact(
        key="correction:description",
        value="There are two fallen trees, not one.",
        source_type="resident_message",
        source_id="correction-1",
        confirmation_state=FactProvenance.RESIDENT_REPORTED,
    )
    registry.record_facts(
        conversation_id="conv-1",
        report_scope_id="scope-1",
        facts=(
            _resident_fact("media_url:m1", "https://project.supabase.co/storage/v1/object/sign/reports/m1.jpg?token=signed"),
            _resident_fact("media_url:m2", "https://project.supabase.co/storage/v1/object/sign/reports/m2.jpg?token=signed"),
            _resident_fact("photo_captured_at:m2", "2026-08-01T09:01:00+08:00"),
            _resident_fact("description", "A fallen tree is blocking the road."),
            correction,
            _resident_fact("latitude", "14.1122"),
            _resident_fact("longitude", "122.9550"),
            _resident_fact("location_address", "Old reverse-geocoded address"),
            _resident_fact("location_address_override", "Near the Daet marker"),
            _resident_fact("report_time", "2026-08-01T09:03:00+08:00"),
            _resident_fact("reporter_to_incident_distance_meters", "42.5"),
            _resident_fact("reporter_age", "34"),
            _resident_fact("reporter_name", "excluded contact identity"),
            _resident_fact("related_reports", '[{"reference":"IR-002","relationship":"nearby","distance_meters":80}]'),
            _resident_fact("report_history", '[{"event":"report_started","occurred_at":"2026-08-01T09:03:00+08:00"}]'),
        ),
    )
    gemini = RecordingVision(_vision_result("geohazard_or_structural_damage"))
    RealVisionPort(gemini=gemini, registry=registry).analyze(_analyze(("m2", "m1")))

    context = gemini.requests[0].report_context
    assert [photo.media_id for photo in context.ordered_photos] == ["m2", "m1"]
    assert context.ordered_photos[0].captured_at.isoformat() == "2026-08-01T09:01:00+08:00"
    assert context.ordered_photos[1].captured_at is None
    assert context.description == "A fallen tree is blocking the road."
    assert context.corrections[0].source_id == "correction-1"
    assert context.location.model_dump() == {
        "latitude": 14.1122, "longitude": 122.955, "address": "Near the Daet marker"
    }
    assert context.reporter_to_incident_distance_meters == 42.5
    assert [(fact.key, fact.value) for fact in context.reporter_facts] == [("reporter_age", "34")]
    assert context.related_reports[0].reference == "IR-002"
    assert context.history[0].event == "report_started"
    assert context.current_state == "analyzing"


def test_report_context_keeps_unavailable_values_unknown_and_legacy_request_works():
    context = EvidenceContext().to_report_context(
        media_ids=("missing",), current_state=WorkflowStatus.ANALYZING
    )
    assert context == ReportContext(
        ordered_photos=(ReportPhoto(media_id="missing", position=0),),
        current_state="analyzing",
    )
    request = VisionWorkerRequest(
        conversation_id="conv-legacy",
        media=(MediaReference(media_id="m1", media_path="C:/tmp/m1.jpg"),),
    )
    assert request.report_context is None


def test_gemini_and_siglip_provider_paths_start_concurrently():
    registry = EvidenceRegistry()
    registry.record_facts(
        conversation_id="conv-1",
        report_scope_id="scope-1",
        facts=(_resident_fact("media_url:m1", "https://project.supabase.co/storage/v1/object/sign/reports/m1.jpg?token=signed"),),
    )
    siglip_started = Event()

    class GeminiWaitingForSigLIP:
        saw_peer_start = False

        def analyze(self, request):
            self.saw_peer_start = siglip_started.wait(timeout=1)
            return _vision_result("fire", agency="bfp")

    gemini = GeminiWaitingForSigLIP()
    port = RealVisionPort(
        gemini=gemini,
        siglip=RecordingSigLIP(started=siglip_started),
        registry=registry,
    )

    event = port.analyze(_analyze(("m1",)))

    assert gemini.saw_peer_start is True
    assert event.classification == "fire"


def test_provider_failure_and_fallback_are_preserved_in_metadata_notes():
    registry = EvidenceRegistry()
    registry.record_facts(
        conversation_id="conv-1",
        report_scope_id="scope-1",
        facts=(_resident_fact("media_url:m1", "https://project.supabase.co/storage/v1/object/sign/reports/m1.jpg?token=signed"),),
    )

    class FailingGemini:
        def analyze(self, request):
            raise RuntimeError("provider unavailable")

    port = RealVisionPort(
        gemini=FailingGemini(),
        siglip=RecordingSigLIP(),
        registry=registry,
    )

    outcome = port._run_media_providers(
        VisionWorkerRequest(
            conversation_id="conv-1",
            media=(
                MediaReference(media_id="m1", media_path=__file__),
            ),
        )
    )
    primary, secondary = outcome
    result = secondary.result
    result = _with_provider_diagnostics(result, primary, secondary, fallback="siglip")
    assert "gemini_outcome=failed:RuntimeError" in result.provider.notes
    assert "siglip_outcome=accepted" in result.provider.notes
    assert "fallback=siglip" in result.provider.notes
    assert any(note.startswith("gemini_latency_ms=") for note in result.provider.notes)


@pytest.mark.parametrize(
    "question",
    (
        "Exact location",
        "precise location",
        "exact street address",
        "GPS coordinates",
        "nearest landmark",
        "where this happened",
        "real-world location",
    ),
)
def test_complete_structured_location_suppresses_stale_provider_questions(question):
    context = EvidenceContext(
        fact_values={
            "latitude": "14.1122",
            "longitude": "122.9550",
            "location_address": "Daet, Camarines Norte",
        }
    )
    result = VisionWorkerResult(
        accepted=True,
        missing_facts=(question,),
        provider=PROVIDER,
    )

    filtered = _remove_satisfied_missing_facts(result, context)

    assert filtered.missing_facts == ()
    assert result.missing_facts == (question,)


def test_incomplete_structured_location_does_not_suppress_location_question():
    context = EvidenceContext(
        fact_values={
            "latitude": "14.1122",
            "longitude": "122.9550",
        }
    )
    result = VisionWorkerResult(
        accepted=True,
        missing_facts=("Exact location",),
        provider=PROVIDER,
    )

    assert _remove_satisfied_missing_facts(result, context).missing_facts == (
        "Exact location",
    )


def test_non_location_missing_fact_is_preserved_when_location_exists():
    context = EvidenceContext(
        fact_values={
            "latitude": "14.1122",
            "longitude": "122.9550",
            "location_address": "Daet, Camarines Norte",
        }
    )
    result = VisionWorkerResult(
        accepted=True,
        missing_facts=("Exact location", "whether anyone is injured"),
        provider=PROVIDER,
    )

    assert _remove_satisfied_missing_facts(result, context).missing_facts == (
        "whether anyone is injured",
    )


def test_real_vision_port_suppresses_address_question_from_recorded_start_facts():
    """Exercise the same registry -> provider -> normalization path as StartReport."""
    registry = EvidenceRegistry()
    registry.record_facts(
        conversation_id="conv-1",
        report_scope_id="scope-1",
        facts=(
            _resident_fact("description", "A fallen tree is blocking the road"),
            _resident_fact("latitude", "14.1122"),
            _resident_fact("longitude", "122.9550"),
            _resident_fact("location_address", "Daet, Camarines Norte"),
            _resident_fact("media_url:m1", "https://project.supabase.co/storage/v1/object/sign/reports/m1.jpg?token=signed"),
        ),
    )
    gemini = RecordingVision(
        VisionWorkerResult(
            accepted=True,
            missing_facts=("Exact location",),
            provider=PROVIDER,
        )
    )
    port = RealVisionPort(gemini=gemini, registry=registry)

    event = port.analyze(_analyze(("m1",)))

    assert event.missing_information is None
    assert gemini.requests[0].text == "A fallen tree is blocking the road"


def test_http_start_report_records_complete_location_in_the_analyzed_scope():
    """Close the route-level gap between StartReport facts and AnalyzeEvidence."""
    registry = EvidenceRegistry()
    provider = RecordingVision(
        VisionWorkerResult(
            accepted=True,
            missing_facts=("Exact location",),
            provider=PROVIDER,
        )
    )
    real_port = RealVisionPort(gemini=provider, registry=registry)
    app_port = RecordingVisionAppPort(None)

    def analyze(effect):
        app_port.effects.append(effect)
        return real_port.analyze(effect)

    app_port.analyze = analyze
    client = TestClient(
        create_app(
            api_key="test-key",
            vision=app_port,
            owner_provider=lambda request: "resident-1",
            evidence_registry=registry,
        )
    )
    headers = {"X-API-Key": "test-key"}
    conversation_id = client.post("/v1/conversations", headers=headers).json()[
        "conversation_id"
    ]
    scope = "scope-http-location"
    response = client.post(
        f"/v1/conversations/{conversation_id}/events",
        headers=headers,
        json={
            "event_id": "start-http-location",
            "conversation_id": conversation_id,
            "created_at": NOW.isoformat(),
            "kind": "start_report",
            "report_scope_id": scope,
            "idempotency_key": "key-http-location",
            "operation_id": "op-http-location",
            "media_ids": ["m1"],
            "initial_facts": [
                {
                    "key": "description",
                    "value": "A fallen tree is blocking the road",
                    "source_type": "resident",
                    "source_id": "resident_text",
                    "confirmation_state": "resident_reported",
                },
                {
                    "key": "latitude",
                    "value": "14.1122",
                    "source_type": "device_location",
                    "source_id": scope,
                    "confirmation_state": "resident_confirmed",
                },
                {
                    "key": "longitude",
                    "value": "122.9550",
                    "source_type": "device_location",
                    "source_id": scope,
                    "confirmation_state": "resident_confirmed",
                },
                {
                    "key": "location_address",
                    "value": "Daet, Camarines Norte",
                    "source_type": "device_location",
                    "source_id": scope,
                    "confirmation_state": "resident_confirmed",
                },
                {
                    "key": "media_url:m1",
                    "value": "https://project.supabase.co/storage/v1/object/sign/reports/m1.jpg?token=signed",
                    "source_type": "resident_media",
                    "source_id": "m1",
                    "confirmation_state": "resident_reported",
                },
            ],
        },
    )

    assert response.status_code == 200
    assert response.json()["state"]["status"] == "ready_for_review"
    assert response.json()["state"]["clarification_question"] is None
    assert app_port.effects[0].report_scope_id == scope
    assert registry.context(
        conversation_id=conversation_id,
        report_scope_id=scope,
    ).has_complete_location


def test_unresolvable_media_asks_for_a_description_instead_of_guessing():
    registry = EvidenceRegistry()
    gemini = RecordingVision(_vision_result("fire", agency="bfp"))
    port = RealVisionPort(gemini=gemini, registry=registry)

    event = port.analyze(_analyze(("missing-media",)))

    assert gemini.requests == []
    assert event.classification == "unknown"
    assert event.recommended_agency is None
    assert event.missing_information


def test_text_only_report_is_analyzed_without_media():
    registry = EvidenceRegistry()
    registry.record_facts(
        conversation_id="conv-1",
        report_scope_id="scope-1",
        facts=(_resident_fact("description", "There is a person under the tree"),),
    )
    reasoning = RecordingReasoning(
        ReasoningWorkerResult(
            accepted=True,
            intent="geohazard_or_structural_damage",
            candidate_facts=(
                WorkerFact(key="observed_hazard", value="person trapped under a tree"),
            ),
            provider=PROVIDER,
        )
    )
    port = RealVisionPort(
        gemini=RecordingVision(_vision_result()),
        reasoning=reasoning,
        registry=registry,
    )

    event = port.analyze(_analyze())

    assert len(reasoning.requests) == 1
    assert reasoning.requests[0].text == "There is a person under the tree"
    assert event.classification == "geohazard_or_structural_damage"
    # A text-only classification never carries an agency from the model.
    assert event.recommended_agency is None
    assert event.candidate_facts[0].confirmation_state == (
        FactProvenance.CANDIDATE_OBSERVATION
    )


def test_text_only_turn_without_a_description_does_not_force_clarification():
    port = RealVisionPort(
        gemini=RecordingVision(_vision_result()),
        reasoning=RecordingReasoning(
            ReasoningWorkerResult(accepted=True, provider=PROVIDER)
        ),
        registry=EvidenceRegistry(),
    )
    event = port.analyze(_analyze())
    assert event.classification == "unknown"
    assert event.missing_information is None


# ---------------------------------------------------------------------------
# Merging independent opinions
# ---------------------------------------------------------------------------


def test_conflicting_confident_sources_ask_for_clarification():
    merged = _merge_vision(_vision_result("fire"), _vision_result("flood"))
    assert merged.accepted is False
    assert merged.recommended_agency is None
    assert [signal.incident_type for signal in merged.incident_type_signals] == [
        "fire", "flood"
    ]
    assert all(signal.uncertain for signal in merged.incident_type_signals)
    assert merged.missing_facts
    assert merged.contradictions


def test_agreeing_sources_keep_the_classification():
    primary = _vision_result("fire", agency="bfp").model_copy(update={
        "candidate_facts": (WorkerFact(key="gemini_scene", value="visible smoke"),)
    })
    secondary = _vision_result("fire").model_copy(update={
        "candidate_facts": (WorkerFact(key="siglip_photo", value="fire:0.91"),)
    })
    merged = _merge_vision(
        primary, secondary
    )
    assert merged.accepted is True
    assert merged.recommended_agency == "bfp"
    assert [fact.key for fact in merged.candidate_facts] == [
        "gemini_scene", "siglip_photo"
    ]
    assert len(merged.incident_type_signals) == 2


def test_local_signal_is_used_when_the_primary_is_uncertain():
    merged = _merge_vision(
        _vision_result(None, accepted=False),
        _vision_result("road_crash", agency="pnp"),
    )
    assert merged.recommended_agency == "pnp"


def test_explicit_video_playback_context_overrides_pixel_level_fire():
    primary = VisionWorkerResult(
        accepted=True,
        candidate_facts=(
            WorkerFact(
                key="media_source",
                value="photograph of a video playback screen",
                source_type="image",
                source_id="media-1",
                confidence_band="medium",
            ),
        ),
        incident_type_signals=(
            IncidentTypeSignal(
                incident_type=None,
                confidence=0.7,
                source="gemini",
                uncertain=True,
            ),
        ),
        provider=PROVIDER,
    )
    merged = _merge_vision(primary, _vision_result("fire", agency="bfp"))

    assert merged.accepted is True
    assert merged.incident_type_signals[0].incident_type == "normal_or_non_emergency"
    assert merged.incident_type_signals[0].uncertain is False
    assert merged.recommended_agency is None


def test_report_00160_style_displayed_media_phrases_are_detected_in_photo_observation():
    result = VisionWorkerResult(
        accepted=True,
        photo_observations=(
            PhotoObservation(
                media_id="00160",
                accepted=True,
                grounded_description=(
                    "A cinematic scene is visible through a video player interface "
                    "on a screen displaying flames."
                ),
                provider=PROVIDER,
            ),
        ),
        provider=PROVIDER,
    )

    assert _is_clearly_displayed_media(result) is True


def test_two_uncertain_sources_never_invent_an_agency():
    merged = _merge_vision(
        _vision_result(None, accepted=False), _vision_result(None, accepted=False)
    )
    assert merged.recommended_agency is None
    assert merged.accepted is False


def test_merge_preserves_safety_flags_from_the_local_source():
    secondary = VisionWorkerResult(
        accepted=True,
        incident_type_signals=(
            IncidentTypeSignal(
                incident_type="fire", confidence=0.9, source="siglip", uncertain=False
            ),
        ),
        safety_flags=(SafetyFlag(flag="smoke", guidance="Move to fresh air."),),
        recommended_agency="bfp",
        provider=PROVIDER,
    )
    merged = _merge_vision(_vision_result(None, accepted=False), secondary)
    assert merged.safety_flags[0].guidance == "Move to fresh air."


def test_missing_secondary_leaves_the_primary_untouched():
    primary = _vision_result("fire", agency="bfp")
    assert _merge_vision(primary, None) is primary


# ---------------------------------------------------------------------------
# Reasoning port
# ---------------------------------------------------------------------------


def test_general_question_answer_is_normalized_for_the_core():
    reasoning = RecordingReasoning(
        ReasoningWorkerResult(
            accepted=True,
            resident_reply="Call 911 if anyone is hurt.",
            provider=PROVIDER,
        )
    )
    port = RealReasoningPort(worker=reasoning, registry=EvidenceRegistry())
    effect = AnswerGeneralQuestion(
        effect_id="effect-2",
        conversation_id="conv-1",
        report_scope_id="scope-1",
        operation_id="op-2",
        expected_state=WorkflowStatus.READY_FOR_REVIEW,
        created_at=NOW,
        question="What number do I call?",
    )

    event = port.answer(effect)

    assert event.response == "Call 911 if anyone is hurt."
    assert event.operation_id == "op-2"
    assert event.expected_state == WorkflowStatus.READY_FOR_REVIEW


def test_rejected_reasoning_result_uses_the_safe_fallback():
    from agent_k_workers.normalize import FALLBACK_REASONING_RESPONSE

    reasoning = RecordingReasoning(
        ReasoningWorkerResult(
            accepted=False, resident_reply="raw provider text", provider=PROVIDER
        )
    )
    port = RealReasoningPort(worker=reasoning, registry=EvidenceRegistry())
    effect = AnswerGeneralQuestion(
        effect_id="effect-3",
        conversation_id="conv-1",
        report_scope_id="scope-1",
        operation_id="op-3",
        expected_state=WorkflowStatus.IDLE,
        created_at=NOW,
        question="hello",
    )
    event = port.answer(effect)
    assert event.response == FALLBACK_REASONING_RESPONSE
    assert "provider" not in event.response.lower()
