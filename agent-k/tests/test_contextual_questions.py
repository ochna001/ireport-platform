from datetime import datetime, timezone

from agent_k_core.response_requirements import evaluate_response_requirements
from agent_k_workers.response_requirements import contextual_follow_up_questions, extract_response_facts

NOW = datetime(2026, 10, 23, tzinfo=timezone.utc)


def questions(category=None, description="", model=(), verification=(), hazards=()):
    sources = (("description", description),) if description else ()
    response = evaluate_response_requirements(facts=extract_response_facts(sources),
        incident_type=category, media_ids=("photo-1",), input_sources=sources, created_at=NOW)
    return response, contextual_follow_up_questions(response=response, incident_type=category,
        model_questions=model, sources=sources, verification_questions=verification, visible_hazards=hazards)


def test_ordinary_cup_needs_purpose_before_medical_screening():
    response, result = questions("normal_or_non_emergency",
        "Photo report with 1 photo and no written description.",
        model=("Is anyone currently in danger at the scene?", "Is anyone injured or experiencing pain?"))
    assert result == ("What happened, and what help do you need?",)
    assert response.priority == "undetermined"


def test_gemini_scene_question_survives_without_a_verification_flag():
    _, result = questions("fire", model=("Is the smoke coming from cooking or an uncontrolled fire?",))
    assert result[0] == "Is the smoke coming from cooking or an uncontrolled fire?"


def test_answered_medical_screen_is_not_repeated_but_new_detail_is_retained():
    response, result = questions("road_crash", "The rider is unconscious. The passenger is injured.",
        model=("Is the rider awake and responding?", "How many people are injured?", "Is the rider breathing normally?"))
    assert response.priority == "immediate_review"
    assert result[0] == "Is the person breathing normally?"
    assert "Is the rider awake and responding?" not in result
    assert "How many people are injured?" in result


def test_normal_image_does_not_hide_resident_warning_signs():
    response, result = questions("normal_or_non_emergency", "He is unconscious.",
        model=("What happened, and what help do you need?",))
    assert response.priority == "immediate_review"
    assert result[0] == "Is the person breathing normally?"


def test_conflicting_answers_still_need_clarification():
    _, result = questions("medical_emergency", "He is unconscious. He is not unconscious.",
        model=("Is the person awake and responding?",))
    assert "Is the person awake and responding?" in result


def test_siglip_category_supplies_fallback_questions_without_changing_priority():
    response, result = questions("flood")
    assert result[0] == "Is the water rising, and are homes or roads being affected?"
    assert response.priority == "undetermined"


def test_verification_is_relevant_but_does_not_replace_urgent_screens():
    _, result = questions("road_crash", "He is unconscious.",
        verification=("When was this photo taken?",))
    assert result[0] == "Is the person breathing normally?"
    assert "When was this photo taken?" in result


def test_answered_no_injuries_is_not_asked_again():
    _, result = questions("road_crash", "No one is injured.",
        model=("Is anyone injured or experiencing pain?", "What happened to the vehicle?"))
    assert "Is anyone injured or experiencing pain?" not in result
    assert "What happened to the vehicle?" in result


def test_sinking_vessel_question_does_not_assume_anyone_is_in_the_water():
    response, result = questions("maritime_incident", "The boat is sinking. Four people are aboard.")
    assert response.priority == "immediate_review"
    assert "Is anyone in the water or missing?" in result
    assert not any("the person in the water" in question for question in result)


def test_routine_transport_does_not_start_pickup_booking():
    _, result = questions("normal_or_non_emergency", "Routine transport for scheduled dialysis next Tuesday.",
        model=("What is your pickup location and destination hospital?",))
    assert result == ()


def test_unconscious_at_home_does_not_add_generic_entrapment_screen():
    response, result = questions("medical_emergency", "He is unconscious and breathing abnormally.",
        model=("What is the exact patient location?",))
    assert response.priority == "immediate_review"
    assert not any("trapped" in question for question in result)
    assert "What is the exact patient location?" in result


def test_people_reported_inside_active_fire_are_people_at_risk_not_confirmed_trapped():
    response, _ = questions("fire", "May sunog sa bodega ngayon. Malaki ang apoy at may tao pang nasa loob ng gusali.")
    assert response.priority == "immediate_review"
    assert any(f.field == "people_at_risk" and f.value == "yes" for f in response.facts)
    assert not any(f.field == "entrapment" and f.value == "yes" for f in response.facts)


def test_public_safety_keeps_specific_model_question_without_second_generic_repetition():
    _, result = questions("public_safety", model=("What is happening now, and do you need police assistance?",))
    assert "What is happening now, and do you need police assistance?" in result
    assert "What is happening now, and is anyone being threatened or hurt?" not in result
    assert any("weapon" in question for question in result)


def test_missing_context_is_not_reported_as_a_software_validation_failure():
    from agent_k_workers.reasoning_mimo import _normalize_uncertainty_reasons
    reasons = _normalize_uncertainty_reasons([
        "The exact address is not supplied.",
        {"code": "missing_location_details", "reason": "The building name needs confirmation."},
    ])
    assert {reason.code for reason in reasons} == {"insufficient_context"}


def test_adapter_preserves_gemini_questions_and_uses_siglip_when_gemini_fails():
    from agent_k_api.workers_adapter import EvidenceContext, EvidenceRegistry, RealVisionPort
    from agent_k_core.models import AnalyzeEvidence, WorkflowStatus
    from agent_k_workers.contracts import IncidentAssessment, IncidentTypeSignal, ProviderMetadata, VisionWorkerResult

    class Reasoning:
        def assess(self, request):
            return IncidentAssessment(accepted=True, provider=ProviderMetadata(provider="gemini",model="test"), overview="Smoke is visible near a stove.",
                likely_incident_type="fire", emergency_state="possible_emergency", severity=0,
                urgency="unknown", confidence="medium",
                questions_to_improve_confidence=("Is the smoke from cooking or an uncontrolled fire?",))

    effect = AnalyzeEvidence(effect_id="e", conversation_id="c", report_scope_id="s", operation_id="o",
        expected_state=WorkflowStatus.ANALYZING, created_at=NOW, media_ids=("photo-1",))
    vision = VisionWorkerResult(accepted=True, provider=ProviderMetadata(provider="siglip", model="test"),
        incident_type_signals=(IncidentTypeSignal(incident_type="flood", confidence=0.9, source="siglip"),))
    port = RealVisionPort(gemini=None, siglip=None, reasoning=Reasoning(), registry=EvidenceRegistry())
    result = port._attach_contextual_assessment(vision, effect=effect, context=EvidenceContext())
    assert result.incident_assessment.verification_flags == ()
    assert result.incident_assessment.questions_to_improve_confidence[0] == "Is the smoke from cooking or an uncontrolled fire?"

    class Unavailable:
        def assess(self, request):
            raise RuntimeError("unavailable")

    port = RealVisionPort(gemini=None, siglip=None, reasoning=Unavailable(), registry=EvidenceRegistry())
    result = port._attach_contextual_assessment(vision, effect=effect, context=EvidenceContext())
    assert result.incident_assessment.questions_to_improve_confidence[0].startswith("Is the water rising")
    assert result.incident_assessment.response_requirements.priority == "undetermined"
