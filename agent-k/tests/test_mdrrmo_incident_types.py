"""Synthetic emergency-topic coverage, not a measured image-accuracy claim.

These checks exercise validated context and quoted resident evidence. They do
not retrain the seven-class image head or call providers, databases, or devices.
"""
from datetime import datetime, timezone

import pytest

from agent_k_core.intake_routing import suggest_intake
from agent_k_core.models import AnalyzeEvidence, IncidentAssessment as CoreAssessment, WorkflowStatus
from agent_k_core.response_requirements import evaluate_response_requirements
from agent_k_api.workers_adapter import EvidenceContext, EvidenceRegistry, RealVisionPort
from agent_k_tools.repo import SupabaseIncidentRepo
from agent_k_tools.contracts import PersistedAssessment
from agent_k_display.views import to_resident_view
from agent_k_workers._class_map import VALID_CLASSES
from agent_k_workers.contracts import (
    IncidentAssessment,
    IncidentTypeSignal,
    PhotoObservation,
    ProviderMetadata,
    VisionWorkerResult,
)
from agent_k_workers.normalize import to_phase1_vision_result
from agent_k_workers.response_requirements import (
    contextual_follow_up_questions,
    extract_response_facts,
)

NOW = datetime(2026, 10, 25, tzinfo=timezone.utc)
REPORTING_TYPES = (
    "road_crash", "medical_emergency", "emergency_transport", "water_rescue",
    "drowning", "maritime_incident", "fire", "special_emergency",
)


def response_for(text, category):
    sources = (("description", text),) if text else ()
    response = evaluate_response_requirements(
        facts=extract_response_facts(sources), incident_type=category,
        media_ids=(), input_sources=sources, created_at=NOW,
    )
    return response, sources


def normalize_assessment(category, response=None, *, accepted=True, signal=None):
    assessment = IncidentAssessment(
        accepted=accepted, overview="Possible emergency topic needs review.",
        likely_incident_type=category, emergency_state="unclear_evidence",
        severity=0, urgency="unknown", confidence="low",
        response_requirements=response,
        provider=ProviderMetadata(provider="synthetic", model="test"),
    )
    signals = () if signal is None else (IncidentTypeSignal(
        incident_type=signal, confidence=0.8, source="siglip-test", uncertain=False,
    ),)
    worker = VisionWorkerResult(
        accepted=True, incident_assessment=assessment,
        incident_type_signals=signals,
        provider=ProviderMetadata(provider="synthetic", model="test"),
    )
    return to_phase1_vision_result(
        worker, event_id="ev", conversation_id="conversation", created_at=NOW,
        report_scope_id="scope", operation_id="operation",
        expected_state=WorkflowStatus.ANALYZING,
    )


@pytest.mark.parametrize("category", REPORTING_TYPES)
def test_reporting_topics_survive_worker_core_and_persistence_normalization(category):
    response, _ = response_for("", category)
    result = normalize_assessment(category, response)
    core = result.incident_assessment
    assert core.likely_incident_type == category
    # JSON round-trips preserve contextual categories and advisory evidence.
    restored = CoreAssessment.model_validate(core.model_dump(mode="json"), strict=False)
    assert restored.likely_incident_type == category
    assert SupabaseIncidentRepo._normalize_classification(category) == category
    assert restored.response_requirements.priority == "undetermined"
    assert SupabaseIncidentRepo._assessment_triage_columns(restored) == (
        None, None, None, "insufficient_information",
    )


@pytest.mark.parametrize("category", (
    "water_rescue", "drowning", "maritime_incident", "emergency_transport",
    "special_emergency",
))
def test_accepted_contextual_topic_is_not_discarded_by_normal_image_signal(category):
    result = normalize_assessment(category, signal="normal_or_non_emergency")
    assert result.classification == category
    assert result.incident_assessment.likely_incident_type == category


@pytest.mark.parametrize("category", (
    "drowning", "maritime_incident", "emergency_transport", "special_emergency",
))
def test_rejected_contextual_topic_without_sourced_evidence_cannot_replace_classifier(category):
    result = normalize_assessment(category, accepted=False, signal="fire")
    assert result.classification == "fire"


@pytest.mark.parametrize("category,agency", (
    ("road_crash", "mdrrmo"), ("medical_emergency", "mdrrmo"),
    ("emergency_transport", "mdrrmo"), ("water_rescue", "mdrrmo"),
    ("drowning", "mdrrmo"), ("maritime_incident", "mdrrmo"), ("fire", "bfp"),
))
def test_supported_context_selects_reviewing_desk_without_inventing_priority(category, agency):
    response, _ = response_for("", category)
    result = normalize_assessment(category, response)
    suggestion = suggest_intake(result.incident_assessment, result.classification)
    assert suggestion.agency == agency
    assert suggestion.required_capabilities == ()
    assert result.incident_assessment.response_requirements.priority == "undetermined"


@pytest.mark.parametrize("text,category,field,capability", (
    ("The boat is sinking.", "maritime_incident", "vessel_distress", "water_rescue"),
    ("A boat capsized.", "maritime_incident", "vessel_distress", "water_rescue"),
    ("Lumulubog ang bangka.", "maritime_incident", "vessel_distress", "water_rescue"),
    ("Tumaob ang bangka.", "maritime_incident", "vessel_distress", "water_rescue"),
    ("The patient needs emergency transport to hospital.", "emergency_transport", "emergency_transport", "medical_transport"),
    ("Kailangan ng agarang transportasyon ang pasyente.", "emergency_transport", "emergency_transport", "medical_transport"),
    ("There is a chemical spill.", "special_emergency", "hazardous_exposure", "hazmat"),
    ("May tumagas na kemikal.", "special_emergency", "hazardous_exposure", "hazmat"),
))
def test_current_reported_emergency_evidence_produces_sourced_response_review(text, category, field, capability):
    response, _ = response_for(text, category)
    matching = [fact for fact in response.facts if fact.field == field and fact.value == "yes"]
    assert matching
    assert all(f.provenance == "resident_reported" and f.source_id == "description"
               and f.quote in text for f in matching)
    assert response.priority != "undetermined"
    assert capability in {item.capability for item in response.capabilities}
    assert all(item.quantity is None and item.rule_ids for item in response.capabilities)
    assert any(f.fact_id in rule.fact_ids for f in matching for rule in response.matched_rules)
    assert response.advisory_only


@pytest.mark.parametrize("text,category", (
    ("People are swimming normally in a pool.", "water_rescue"),
    ("No one is drowning.", "drowning"),
    ("Hindi nalulunod ang bata.", "drowning"),
    ("A boat is moored at the dock.", "maritime_incident"),
    ("The boat is not sinking.", "maritime_incident"),
    ("Hindi lumulubog ang bangka.", "maritime_incident"),
    ("I need patient transport to my scheduled dialysis.", "emergency_transport"),
    ("This is a routine patient transfer for an appointment.", "emergency_transport"),
    ("This is not an emergency transport request.", "emergency_transport"),
    ("There is no chemical spill.", "special_emergency"),
    ("If a boat is sinking, what should I do?", "maritime_incident"),
    ("Yesterday a boat capsized.", "maritime_incident"),
    ("Kahapon tumaob ang bangka.", "maritime_incident"),
    ("Is someone drowning?", "drowning"),
    ("Someone was drowning yesterday.", "drowning"),
    ("What if the patient needs emergency transport?", "emergency_transport"),
    ("Yesterday there was a chemical spill.", "special_emergency"),
))
def test_ordinary_negated_historical_or_hypothetical_inputs_do_not_invent_current_danger(text, category):
    response, _ = response_for(text, category)
    assert not any(f.value == "yes" for f in response.facts)
    assert response.priority == "undetermined"
    assert response.capabilities == ()


def test_special_emergency_agency_depends_on_sourced_hazard_not_generic_category():
    response, _ = response_for("There is a chemical spill.", "special_emergency")
    core = normalize_assessment("special_emergency", response).incident_assessment
    assert suggest_intake(core).agency == "bfp"
    assert "hazmat" in suggest_intake(core).required_capabilities
    plain_response, _ = response_for("", "special_emergency")
    plain = normalize_assessment("special_emergency", plain_response).incident_assessment
    assert suggest_intake(plain).agency is None


@pytest.mark.parametrize("category", REPORTING_TYPES)
def test_topic_specific_questions_are_readable_and_advisory(category):
    response, sources = response_for("", category)
    questions = contextual_follow_up_questions(
        response=response, incident_type=category, model_questions=(), sources=sources,
    )
    assert questions
    assert all("_" not in question for question in questions)
    assert all(question.endswith("?") for question in questions)
    assert len(questions) == len(set(questions))
    assert response.priority == "undetermined"


def test_contextual_coverage_does_not_change_trained_image_class_vocabulary():
    assert VALID_CLASSES == frozenset({
        "fire", "flood", "geohazard_or_structural_damage", "medical_emergency",
        "obstruction_or_utility_hazard", "road_crash", "normal_or_non_emergency",
    })


def run_contextual_recovery(text, *, provider_fails=False, rejected_category=None):
    class Reasoning:
        def assess(self, request):
            if provider_fails:
                raise RuntimeError("Synthetic provider failure")
            return IncidentAssessment(
                accepted=rejected_category is None,
                overview="Context could not determine the emergency topic.",
                likely_incident_type=rejected_category or "unknown",
                emergency_state="unclear_evidence", severity=0,
                urgency="unknown", confidence="low",
                provider=ProviderMetadata(provider="synthetic", model="test"),
            )

    normal = IncidentTypeSignal(
        incident_type="normal_or_non_emergency", confidence=0.8,
        source="siglip-test", uncertain=False,
    )
    evidence = VisionWorkerResult(
        accepted=True, incident_type_signals=(normal,),
        photo_observations=(PhotoObservation(
            media_id="photo-1", accepted=True,
            grounded_description="A cup on a table, with no people visible.",
            incident_type_signals=(normal,),
        ),),
        provider=ProviderMetadata(provider="synthetic", model="test"),
    )
    effect = AnalyzeEvidence(
        effect_id="effect", conversation_id="conversation", report_scope_id="scope",
        operation_id="operation", expected_state=WorkflowStatus.ANALYZING,
        created_at=NOW, media_ids=("photo-1",),
    )
    worker = RealVisionPort(
        gemini=None, siglip=None, reasoning=Reasoning(), registry=EvidenceRegistry(),
    )._attach_contextual_assessment(evidence, effect=effect, context=EvidenceContext(text=text))
    return to_phase1_vision_result(
        worker, event_id="event", conversation_id="conversation", created_at=NOW,
        report_scope_id="scope", operation_id="operation",
        expected_state=WorkflowStatus.ANALYZING,
    )


@pytest.mark.parametrize("provider_fails", (False, True))
@pytest.mark.parametrize("text,category,agency", (
    ("Someone is drowning in the pool.", "drowning", "mdrrmo"),
    ("May nalulunod sa ilog.", "drowning", "mdrrmo"),
    ("He cannot stay afloat.", "water_rescue", "mdrrmo"),
    ("The boat is sinking.", "maritime_incident", "mdrrmo"),
    ("Tumaob ang bangka.", "maritime_incident", "mdrrmo"),
    ("The patient needs emergency transport to hospital.", "emergency_transport", "mdrrmo"),
    ("Kailangan ng agarang transportasyon ang pasyente.", "emergency_transport", "mdrrmo"),
    ("There is a chemical spill.", "special_emergency", "bfp"),
    ("May tumagas na kemikal.", "special_emergency", "bfp"),
))
def test_sourced_current_report_recovers_contextual_topic_even_when_image_is_normal_or_provider_fails(
    text, category, agency, provider_fails,
):
    core = run_contextual_recovery(text, provider_fails=provider_fails)
    assessment = core.incident_assessment
    assert core.classification == category
    assert assessment.likely_incident_type == category
    response = assessment.response_requirements
    assert response.priority != "undetermined"
    assert response.capabilities
    assert all(f.provenance == "resident_reported" and f.quote in text for f in response.facts)
    assert suggest_intake(assessment, core.classification).agency == agency


@pytest.mark.parametrize("text", (
    "A boat is moored at the dock.",
    "The boat is not sinking.",
    "Yesterday the boat capsized.",
    "What if a boat is sinking?",
))
def test_rejected_maritime_label_cannot_promote_ordinary_or_noncurrent_report(text):
    core = run_contextual_recovery(text, rejected_category="maritime_incident")
    assert core.classification == "normal_or_non_emergency"
    response = core.incident_assessment.response_requirements
    assert response.priority == "undetermined"
    assert not any(f.value == "yes" for f in response.facts)
    assert response.capabilities == ()


@pytest.mark.parametrize("text", (
    "We need urgent transport for scheduled dialysis tomorrow.",
    "Emergency transport for a routine scheduled transfer.",
    "We need urgent patient transport tomorrow.",
))
def test_routine_or_future_transport_wording_does_not_establish_current_emergency_transport(text):
    response, _ = response_for(text, "emergency_transport")
    assert not any(f.field == "emergency_transport" and f.value == "yes" for f in response.facts)
    assert response.priority == "undetermined"
    assert response.capabilities == ()


def test_current_deterioration_during_routine_visit_keeps_warning_and_transport_capabilities():
    text = "Scheduled dialysis today. He is not breathing. We need an ambulance now."
    response, _ = response_for(text, "emergency_transport")
    assert any(f.field == "abnormal_breathing" and f.value == "yes" for f in response.facts)
    assert any(f.field == "emergency_transport" and f.value == "yes" for f in response.facts)
    assert response.priority == "immediate_review"
    assert {"ems", "medical_transport"} <= {item.capability for item in response.capabilities}
    assert all(f.quote in text and f.provenance == "resident_reported" for f in response.facts)


@pytest.mark.parametrize("category,readable_phrase", (
    ("water_rescue", "help in water"),
    ("drowning", "reported drowning"),
    ("maritime_incident", "boat or vessel emergency"),
    ("emergency_transport", "emergency patient transport"),
    ("special_emergency", "other reported emergency"),
))
def test_resident_projection_describes_new_topics_in_readable_language(category, readable_phrase):
    response, _ = response_for("", category)
    core = normalize_assessment(category, response).incident_assessment
    view = to_resident_view(PersistedAssessment(
        incident_id="synthetic-incident", assessment_version=1, is_current=True,
        created_at=NOW, assessment=core,
    ))
    assert readable_phrase in " ".join(view.determined).lower()
    assert all("_" not in text for text in (view.overview, *view.determined))
    assert all(code not in " ".join(view.determined) for code in (
        "water_rescue", "maritime_incident", "emergency_transport", "special_emergency",
    ))
