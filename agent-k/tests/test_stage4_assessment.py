"""Stage 4 contextual reasoning tests using deterministic provider responses."""

from __future__ import annotations

import json
from datetime import datetime, timezone

from agent_k_core.models import (
    AnalyzeEvidence,
    ApplyCorrection,
    ClarificationAnswered,
    CoordinatorState,
    Fact,
    FactProvenance,
    IncidentAssessment as CoreIncidentAssessment,
    Operation,
    StartReport,
    TurnInterpreted,
    VisionWorkerResult as CoreVisionWorkerResult,
    WorkflowStatus,
)
from agent_k_core.transition import transition
from agent_k_api.workers_adapter import EvidenceRegistry, RealVisionPort
from agent_k_workers.contracts import (
    IncidentAssessment,
    IncidentAssessmentRequest,
    MediaReference,
    ProviderMetadata,
    ReportContext,
    ReportLocation,
    VisionWorkerResult,
    WorkerFact,
    WorkerSettings,
)
from agent_k_workers._transport import HttpResponse
from agent_k_workers.reasoning_mimo import MimoReasoningWorker


class RecordingPost:
    def __init__(self, payload: dict):
        self.payload = payload
        self.calls: list[dict] = []

    def __call__(self, url, payload, headers, timeout):
        self.calls.append(payload)
        return HttpResponse(
            status=200,
            text=json.dumps({
                "choices": [{"message": {"content": json.dumps(self.payload)}}]
            }),
        )


class RecordingGemini:
    def __init__(self):
        self.requests = []

    def analyze(self, request):
        self.requests.append(request)
        return VisionWorkerResult(
            accepted=True,
            candidate_facts=(
                WorkerFact(
                    key="visible_hazard",
                    value="flames beside a structure",
                    source_id="photo-1",
                ),
            ),
            provider=ProviderMetadata(provider="gemini", model="gemini-test"),
        )


class RecordingAssessment:
    def __init__(self):
        self.requests = []

    def assess(self, request):
        self.requests.append(request)
        return IncidentAssessment(
            accepted=True,
            overview="The photo and resident context suggest a possible fire.",
            likely_incident_type="fire",
            emergency_state="possible_emergency",
            severity=3,
            urgency="urgent",
            confidence="medium",
            reasoning=(
                {
                    "conclusion": "Possible fire",
                    "evidence": ("visible_hazard",),
                    "explanation": "The structured photo evidence describes flames.",
                },
            ),
            provider=ProviderMetadata(provider="mimo", model="mimo-test"),
        )


def _assessment_payload():
    return {
        "schema_version": "1.0",
        "accepted": True,
        "overview": "The evidence may show a roadside fire near a residential building.",
        "likely_incident_type": "fire",
        "alternative_interpretations": ["A video or movie scene may be shown on a screen."],
        "emergency_state": "possible_emergency",
        "severity": 4,
        "urgency": "urgent",
        "confidence": "medium",
        "people_potentially_affected": ["People near the roadside and nearby building"],
        "visible_hazards": ["Flames", "Smoke"],
        "supporting_context": ["The report was submitted at night."],
        "contradictions": [],
        "missing_information": ["Whether the fire is still spreading"],
        "questions_to_improve_confidence": ["Is the fire currently spreading?"],
        "recommended_admin_actions": ["Verify the current scene and check nearby reports."],
        "responder_considerations": ["Approach from a safe distance because smoke is visible."],
        "reasoning": [
            {
                "conclusion": "Possible fire",
                "evidence": ["photo-1", "Gemini described visible flames", "SigLIP fire signal"],
                "explanation": "Both independent photo observations support a possible fire.",
            }
        ],
        "uncertainty_reasons": [],
    }


def _request() -> IncidentAssessmentRequest:
    provider = ProviderMetadata(provider="gemini", model="gemini-test")
    evidence = VisionWorkerResult(
        accepted=True,
        candidate_facts=(
            WorkerFact(
                key="visible_hazard",
                value="flames beside a structure",
                source_id="photo-1",
            ),
        ),
        incident_type_signals=(),
        photo_observations=(),
        provider=provider,
    )
    return IncidentAssessmentRequest(
        conversation_id="conversation-1",
        report_scope_id="scope-1",
        operation_id="op-1",
        text="There may be a fire near the house.",
        evidence=evidence,
        report_context=ReportContext(
            description="There may be a fire near the house.",
            location=ReportLocation(address="Central Avenue"),
        ),
    )


def test_mimo_assessment_is_typed_and_receives_evidence_and_context():
    post = RecordingPost(_assessment_payload())
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key"), http_post=post
    )

    result = worker.assess(_request())

    assert isinstance(result, IncidentAssessment)
    assert result.likely_incident_type == "fire"
    assert result.emergency_state == "possible_emergency"
    assert result.severity == 4
    assert result.reasoning[0].evidence[0] == "photo-1"
    user_message = post.calls[0]["messages"][1]["content"]
    assert "Structured vision evidence" in user_message
    assert "Central Avenue" in user_message
    assert "media_url" not in user_message


def test_invalid_assessment_is_safe_uncertainty():
    post = RecordingPost({"schema_version": "1.0", "accepted": True})
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key"), http_post=post
    )

    result = worker.assess(_request())

    assert result.accepted is False
    assert result.emergency_state == "unclear_evidence"
    assert result.confidence == "low"
    assert result.provider.provider == "mimo"
    assert result.uncertainty_reasons


def test_accepted_assessment_requires_grounded_reasoning_and_supported_type():
    payload = _assessment_payload()
    payload["reasoning"] = []
    payload["likely_incident_type"] = "alien_event"
    post = RecordingPost(payload)
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key"), http_post=post
    )

    result = worker.assess(_request())

    assert result.accepted is False
    assert result.emergency_state == "unclear_evidence"
    assert result.uncertainty_reasons[0].code == "missing_fields"


def test_real_vision_port_attaches_contextual_assessment_to_each_analysis():
    registry = EvidenceRegistry()
    registry.record_facts(
        conversation_id="conversation-1",
        report_scope_id="scope-1",
        facts=(
            Fact(
                key="media_url:photo-1",
                value="https://project.supabase.co/storage/v1/object/sign/photo-1.jpg?token=signed",
                source_type="resident",
                source_id="resident-1",
                confirmation_state=FactProvenance.RESIDENT_REPORTED,
            ),
            Fact(
                key="photo_source:photo-1",
                value="gallery",
                source_type="resident",
                source_id="resident-1",
                confirmation_state=FactProvenance.RESIDENT_REPORTED,
            ),
            Fact(
                key="description",
                value="There may be a fire near the house.",
                source_type="resident",
                source_id="resident-1",
                confirmation_state=FactProvenance.RESIDENT_REPORTED,
            ),
            Fact(
                key="location_address",
                value="Central Avenue",
                source_type="resident",
                source_id="resident-1",
                confirmation_state=FactProvenance.RESIDENT_REPORTED,
            ),
        ),
    )
    gemini = RecordingGemini()
    reasoning = RecordingAssessment()
    port = RealVisionPort(
        gemini=gemini,
        reasoning=reasoning,
        registry=registry,
    )

    result = port.analyze(
        AnalyzeEvidence(
            effect_id="effect-1",
            conversation_id="conversation-1",
            report_scope_id="scope-1",
            operation_id="op-1",
            expected_state=WorkflowStatus.ANALYZING,
            created_at=datetime(2026, 8, 1, tzinfo=timezone.utc),
            media_ids=("photo-1",),
        )
    )

    assert result.incident_assessment is not None
    assert result.incident_assessment.likely_incident_type == "fire"
    assert reasoning.requests[0].evidence.candidate_facts[0].value == (
        "flames beside a structure"
    )
    assert reasoning.requests[0].report_context.location.address == "Central Avenue"
    assert reasoning.requests[0].report_context.ordered_photos[0].media_url is not None
    assert reasoning.requests[0].report_context.ordered_photos[0].photo_source == "gallery"
    assert "gallery_photo_needs_verification" in {flag.code for flag in result.incident_assessment.verification_flags}


def test_contextual_assessment_is_retained_only_after_valid_async_guards(now):
    assessment = CoreIncidentAssessment(
        accepted=True,
        overview="Possible roadside fire.",
        likely_incident_type="fire",
        emergency_state="possible_emergency",
        severity=3,
        urgency="urgent",
        confidence="medium",
    )
    state = transition(
        CoordinatorState(conversation_id="conversation-1"),
        StartReport(
            event_id="start",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-1",
            idempotency_key="key-1",
            operation_id="op-1",
            media_ids=("photo-1",),
        ),
    ).state
    event = CoreVisionWorkerResult(
        event_id="vision",
        conversation_id="conversation-1",
        created_at=now,
        report_scope_id="scope-1",
        operation_id="op-1",
        expected_state=WorkflowStatus.ANALYZING,
        classification="fire",
        incident_assessment=assessment,
    )

    accepted = transition(state, event)
    assert accepted.state.vision_advisory.incident_assessment.overview == (
        "Possible roadside fire."
    )
    stale = transition(accepted.state, event.model_copy(update={"operation_id": "old-op"}))
    assert stale.ignored is True
    assert stale.state.vision_advisory == accepted.state.vision_advisory


def test_clarification_and_correction_emit_reassessment_effects(now):
    state = transition(
        CoordinatorState(conversation_id="conversation-1"),
        StartReport(
            event_id="start",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-1",
            idempotency_key="key-1",
            operation_id="op-1",
            media_ids=("photo-1",),
        ),
    ).state
    vision = CoreVisionWorkerResult(
        event_id="vision",
        conversation_id="conversation-1",
        created_at=now,
        report_scope_id="scope-1",
        operation_id="op-1",
        expected_state=WorkflowStatus.ANALYZING,
        missing_information="What is happening now?",
    )
    needs_clarification = transition(state, vision).state
    answered = transition(
        needs_clarification,
        ClarificationAnswered(
            event_id="answer",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-1",
            fact=Fact(
                key="description",
                value="Smoke is spreading toward the houses.",
                source_type="resident",
                source_id="resident-1",
                confirmation_state=FactProvenance.RESIDENT_REPORTED,
            ),
        ),
    )
    # Reassessment is an in-place advisory refresh. The report remains in its
    # resident-facing review state while the bounded effect is running.
    assert answered.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert answered.effects[0].kind == "analyze_evidence"
    assert answered.effects[0].operation_id == "answer:reassess"
    assert answered.effects[0].expected_state == WorkflowStatus.READY_FOR_REVIEW

    review_state = answered.state.model_copy(update={"status": WorkflowStatus.READY_FOR_REVIEW, "active_operation": None})
    corrected = transition(
        review_state,
        ApplyCorrection(
            event_id="correction",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-1",
            fact=Fact(
                key="location_address",
                value="Central Avenue",
                source_type="resident",
                source_id="resident-1",
                confirmation_state=FactProvenance.RESIDENT_REPORTED,
            ),
        ),
    )
    assert corrected.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert corrected.effects[0].operation_id == "correction:reassess"
    assert corrected.effects[0].expected_state == WorkflowStatus.READY_FOR_REVIEW


def test_authorized_follow_up_photo_reassesses_with_the_new_media_id(now):
    from agent_k_core.models import VisionAdvisory
    state = CoordinatorState(
        conversation_id="conversation-1",
        status=WorkflowStatus.READY_FOR_REVIEW,
        report_scope_id="scope-1",
        idempotency_key="key-1",
        media_ids=("photo-1",),
        # This is a follow-up to an assessed report. An unassessed fast draft
        # deliberately defers its first visual pass until submission.
        vision_advisory=VisionAdvisory(),
        active_operation=Operation(
            operation_id="op-turn", expected_state=WorkflowStatus.READY_FOR_REVIEW
        ),
    )
    result = transition(
        state,
        TurnInterpreted(
            event_id="photo-update",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-1",
            operation_id="op-turn",
            expected_state=WorkflowStatus.READY_FOR_REVIEW,
            intent="report_detail",
            target="active_draft",
            resident_text="I have a second photo from the scene.",
            media_ids=("photo-2",),
        ),
    )

    assert result.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert result.state.media_ids == ("photo-1", "photo-2")
    assert result.effects[0].kind == "analyze_evidence"
    assert result.effects[0].media_ids == ("photo-1", "photo-2")
    assert result.effects[0].operation_id == "photo-update:reassess"


def test_reporter_profile_corrections_update_facts_without_reassessment(now):
    state = CoordinatorState(
        conversation_id="conversation-1",
        status=WorkflowStatus.READY_FOR_REVIEW,
        report_scope_id="scope-1",
        idempotency_key="key-1",
    )
    result = transition(
        state,
        ApplyCorrection(
            event_id="profile",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-1",
            fact=Fact(
                key="reporter_name",
                value="Ana Cruz",
                source_type="resident_profile",
                source_id="resident-1",
                confirmation_state=FactProvenance.RESIDENT_CONFIRMED,
            ),
        ),
    )

    assert result.effects == ()
    assert result.state.facts[-1].key == "reporter_name"
