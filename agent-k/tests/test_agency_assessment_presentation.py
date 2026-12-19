"""Agency review topics survive persistence and use readable, cautious wording."""
from datetime import datetime, timezone

import pytest

from agent_k_api.workers_adapter import EvidenceContext, EvidenceRegistry, RealVisionPort
from agent_k_core.models import AnalyzeEvidence, IncidentAssessment as CoreAssessment, WorkflowStatus
from agent_k_display.views import to_admin_view, to_resident_view
from agent_k_tools.contracts import PersistedAssessment
from agent_k_tools.repo import SupabaseIncidentRepo
from agent_k_workers._class_map import VALID_CLASSES
from agent_k_workers.contracts import (
    IncidentAssessment, IncidentTypeSignal, PhotoObservation, ProviderMetadata, VisionWorkerResult,
)
from agent_k_workers.normalize import to_phase1_vision_result

NOW = datetime(2026, 10, 25, tzinfo=timezone.utc)


def normalize(worker):
    return to_phase1_vision_result(
        worker, event_id="agency-event", conversation_id="agency-conversation", created_at=NOW,
        report_scope_id="agency-scope", operation_id="agency-operation",
        expected_state=WorkflowStatus.ANALYZING,
    )


def run_report(text="", *, photo_text=None):
    class ReasoningUnavailable:
        def assess(self, request):
            raise RuntimeError("Synthetic provider unavailable")

    signal = IncidentTypeSignal(incident_type="normal_or_non_emergency", confidence=0.8,
                                source="test-classifier", uncertain=False)
    photos = () if photo_text is None else (
        PhotoObservation(media_id="photo-1", accepted=True, grounded_description=photo_text),
    )
    evidence = VisionWorkerResult(accepted=True, incident_type_signals=(signal,), photo_observations=photos,
        provider=ProviderMetadata(provider="test", model="test"))
    effect = AnalyzeEvidence(effect_id="agency-effect", conversation_id="agency-conversation",
        report_scope_id="agency-scope", operation_id="agency-operation", created_at=NOW,
        expected_state=WorkflowStatus.ANALYZING, media_ids=("photo-1",) if photos else ())
    result = RealVisionPort(gemini=None, siglip=None, reasoning=ReasoningUnavailable(),
        registry=EvidenceRegistry())._attach_contextual_assessment(
            evidence, effect=effect, context=EvidenceContext(text=text))
    return normalize(result)


def public_safety_worker(*, accepted=True):
    assessment = IncidentAssessment(accepted=accepted,
        overview="A possible conflict is reported. Confirm what is happening and who needs help.",
        likely_incident_type="public_safety", recommended_agency="pnp",
        emergency_state="unclear_evidence", severity=0, urgency="unknown", confidence="low",
        provider=ProviderMetadata(provider="test", model="test"))
    return VisionWorkerResult(accepted=True, incident_assessment=assessment,
        incident_type_signals=(IncidentTypeSignal(incident_type="normal_or_non_emergency",
            confidence=0.8, source="test-classifier", uncertain=False),),
        provider=ProviderMetadata(provider="test", model="test"))


def test_public_safety_topic_survives_worker_core_and_storage_round_trip():
    result = normalize(public_safety_worker())
    assert result.classification == "public_safety"
    assert result.incident_assessment.likely_incident_type == "public_safety"
    restored = CoreAssessment.model_validate(
        result.incident_assessment.model_dump(mode="json"), strict=False)
    assert restored.likely_incident_type == "public_safety"
    assert restored.recommended_agency == "pnp"
    assert SupabaseIncidentRepo._normalize_classification("public_safety") == "public_safety"
    assert "public_safety" not in VALID_CLASSES


def test_unaccepted_public_safety_label_without_evidence_cannot_override_image_category():
    result = normalize(public_safety_worker(accepted=False))
    assert result.classification == "normal_or_non_emergency"


def test_resident_public_safety_projection_is_readable_and_does_not_claim_a_confirmed_crime():
    core = normalize(public_safety_worker()).incident_assessment
    view = to_resident_view(PersistedAssessment(incident_id="synthetic-incident",
        assessment_version=1, is_current=True, created_at=NOW, assessment=core))
    assert view.determined
    wording = " ".join([view.overview or "", *view.determined]).casefold()
    assert "public_safety" not in wording
    assert "possible" in wording
    assert "confirmed crime" not in wording
    assert "guilty" not in wording
    assert not hasattr(view, "recommended_agency")


@pytest.mark.parametrize("text", (
    "Two people are fighting outside right now.",
    "There is a physical altercation beside the store.",
    "May nagsusuntukan dito ngayon.",
    "May nag-aaway sa labas.",
))
def test_current_conflict_keeps_police_review_topic_when_provider_is_unavailable(text):
    result = run_report(text)
    assessment = result.incident_assessment
    assert result.classification == "public_safety"
    assert assessment.likely_incident_type == "public_safety"
    assert assessment.recommended_agency == "pnp"
    response = assessment.response_requirements
    assert response.priority == "review_needed"
    assert "law_enforcement" in {item.capability for item in response.capabilities}
    assert any(f.field == "public_safety_threat" and f.value == "yes" for f in response.facts)
    assert all(f.quote in text for f in response.facts)
    assert "public_safety" not in assessment.overview
    questions = " ".join(assessment.questions_to_improve_confidence[:3]).casefold()
    assert any(word in questions for word in ("threatened", "happening", "weapon"))
    assert "public_safety" not in questions


@pytest.mark.parametrize("text", (
    "There are gunshots right now.",
    "A person is currently attacking people outside.",
    "May nagpapaputok dito ngayon.",
))
def test_explicit_current_violence_still_requires_immediate_police_review(text):
    assessment = run_report(text).incident_assessment
    assert assessment.recommended_agency == "pnp"
    response = assessment.response_requirements
    assert response.priority == "immediate_review"
    assert {"law_enforcement", "scene_security"} <= {item.capability for item in response.capabilities}
    assert any(f.field == "active_violence" and f.value == "yes" for f in response.facts)


def test_grounded_posed_altercation_requires_review_without_claiming_current_violence():
    photo = "The image shows a posed interaction resembling a mock physical confrontation beside a brick wall."
    result = run_report("Photo report with 1 photo and no written description.", photo_text=photo)
    assessment = result.incident_assessment
    assert result.classification == "public_safety"
    assert assessment.recommended_agency == "pnp"
    response = assessment.response_requirements
    assert response.priority == "review_needed"
    positive = [f for f in response.facts if f.value == "yes"]
    assert positive and all(f.provenance == "candidate_observation" for f in positive)
    assert not any(f.field == "active_violence" for f in positive)
    assert all(f.quote in photo for f in positive)


@pytest.mark.parametrize("text", (
    "There is no altercation here. Nobody is fighting.",
    "Walang nagsusuntukan dito. Walang nag-aaway.",
    "Yesterday there was a physical altercation outside.",
    "Last year there were gunshots here.",
    "What if people are fighting outside?",
    "Two people are boxing in a boxing match wearing boxing gloves.",
    "A police officer is standing beside a parked police vehicle.",
))
def test_ordinary_historical_hypothetical_or_negated_description_does_not_create_police_emergency(text):
    result = run_report(text)
    assessment = result.incident_assessment
    assert result.classification == "normal_or_non_emergency"
    assert assessment.recommended_agency is None
    assert assessment.response_requirements.priority == "undetermined"
    assert not any(f.value == "yes" for f in assessment.response_requirements.facts)
    assert assessment.response_requirements.capabilities == ()


@pytest.mark.parametrize("photo", (
    "Two men wearing boxing gloves are punching each other in a boxing match.",
    "A police officer stands beside a patrol car.",
    "There is no physical altercation in this picture.",
))
def test_ordinary_or_negated_photo_does_not_supply_police_emergency_topic(photo):
    result = run_report(photo_text=photo)
    assessment = result.incident_assessment
    assert result.classification == "normal_or_non_emergency"
    assert assessment.recommended_agency is None
    assert assessment.response_requirements.priority == "undetermined"
    assert assessment.response_requirements.capabilities == ()


@pytest.mark.parametrize("text,category,agency,priority,question_words", (
    ("There is a fire at the warehouse now.", "fire", "bfp", "urgent_review",
     ("fire", "burning", "trapped", "electrical")),
    ("A motorcycle and a car collided. The rider is injured.", "road_crash", "mdrrmo", "urgent_review",
     ("trapped", "awake", "breathing")),
    ("A patient is unconscious now.", "medical_emergency", "mdrrmo", "immediate_review",
     ("breathing", "responding")),
    ("Thick smoke is coming from a building now.", "fire", "bfp", None,
     ("smoke", "burning", "fire")),
    ("A live wire is lying on the road now.", "obstruction_or_utility_hazard", "mdrrmo", None,
     ("wire", "electrical", "damaged", "exposed")),
))
def test_current_base_topic_and_targeted_questions_survive_unavailable_provider_and_normal_photo_signal(
    text, category, agency, priority, question_words,
):
    result = run_report(text)
    assessment = result.incident_assessment
    if text.startswith("Thick smoke"):
        # A smoke topic is useful for review without rewriting the image
        # classifier as though an active fire had been established.
        assert result.classification == "normal_or_non_emergency"
    else:
        assert result.classification == category
    assert assessment.likely_incident_type == category
    assert assessment.recommended_agency == agency
    assert assessment.response_requirements is not None
    if priority is not None:
        assert assessment.response_requirements.priority == priority
    # A smoke/electrical topic alone need not establish a life threat.
    if priority is None:
        assert assessment.response_requirements.priority != "immediate_review"
    questions = " ".join(assessment.questions_to_improve_confidence).casefold()
    assert any(word in questions for word in question_words)
    assert "normal_or_non_emergency" not in assessment.overview
    assert category not in assessment.overview or "_" not in category


def test_deterministic_topic_recovery_preserves_provider_failure_and_analysis_unavailable():
    result = run_report("A patient is unconscious now.")
    assessment = result.incident_assessment
    assert assessment.likely_incident_type == "medical_emergency"
    assert assessment.accepted is False
    assert any(item.code == "provider_error" for item in assessment.uncertainty_reasons)
    view = to_admin_view(PersistedAssessment(incident_id="synthetic-incident",
        assessment_version=1, is_current=True, created_at=NOW, assessment=assessment))
    assert view.analysis_unavailable is True
    assert view.likely_incident_type == "medical_emergency"


@pytest.mark.parametrize("text", (
    "Morning fog is covering the valley. Nobody needs help.",
    "Smoke from cooking is rising from a stove. It is controlled and no one needs help.",
    "A police officer in uniform is standing beside a parked vehicle.",
    "There is no fire or smoke. No current incident is being reported.",
))
def test_ordinary_scene_account_does_not_recover_an_emergency_topic(text):
    result = run_report(text)
    assessment = result.incident_assessment
    assert result.classification == "normal_or_non_emergency"
    assert assessment.recommended_agency is None
    assert assessment.response_requirements.priority == "undetermined"
    assert not any(f.value == "yes" for f in assessment.response_requirements.facts)
    assert assessment.response_requirements.capabilities == ()


@pytest.mark.parametrize("photo", (
    "Fog covers a mountain valley, with no people visible.",
    "Cooking smoke rises from a stove in a normal kitchen setting.",
    "A police officer in uniform is standing next to a patrol car.",
))
def test_ordinary_photo_appearance_does_not_become_a_current_emergency(photo):
    result = run_report(photo_text=photo)
    assessment = result.incident_assessment
    assert result.classification == "normal_or_non_emergency"
    assert assessment.recommended_agency is None
    assert assessment.response_requirements.priority == "undetermined"
    assert assessment.response_requirements.capabilities == ()
