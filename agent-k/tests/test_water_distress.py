from datetime import datetime, timezone
import json

import pytest

from agent_k_api.workers_adapter import EvidenceContext, EvidenceRegistry, RealVisionPort
from agent_k_core.models import AnalyzeEvidence, WorkflowStatus
from agent_k_core.response_requirements import evaluate_response_requirements
from agent_k_tools.repo import SupabaseIncidentRepo
from agent_k_workers.contracts import IncidentAssessment, IncidentTypeSignal, PhotoObservation, ProviderMetadata, RelatedReport, VisionWorkerResult
from agent_k_workers.normalize import to_phase1_vision_result
from agent_k_workers.response_requirements import extract_response_facts

NOW = datetime(2026, 10, 24, tzinfo=timezone.utc)
DESCRIPTION = "An outdoor daylight view of a greenish body of water or pool surrounded by concrete edging and lush trees in the background. A person's head and a raised hand are visible above the water surface with visible ripples/splashing around them."


def run_scene(description=DESCRIPTION, text="Photo report with 1 photo and no written description.", related=(), questions=()):
    class Reasoning:
        request = None

        def assess(self, request):
            self.request = request
            return IncidentAssessment(accepted=True, overview="Water was categorized as flood.",
                likely_incident_type="flood", emergency_state="unclear_evidence", severity=0,
                urgency="unknown", confidence="low", questions_to_improve_confidence=questions,
                provider=ProviderMetadata(provider="test", model="test"))
    reasoning = Reasoning()
    normal = IncidentTypeSignal(incident_type="normal_or_non_emergency", confidence=0.736217, source="siglip2_frozen_mlp_5th", uncertain=False)
    evidence = VisionWorkerResult(accepted=True, image_quality="clear", incident_type_signals=(normal,),
        provider=ProviderMetadata(provider="test", model="test"),
        photo_observations=(PhotoObservation(media_id="media-0", accepted=True, grounded_description=description,
            image_quality="clear", incident_type_signals=(normal,)),))
    context = EvidenceContext(text=text, fact_values={"related_reports": json.dumps([r.model_dump(mode="json") for r in related])})
    effect = AnalyzeEvidence(effect_id="e", conversation_id="c", report_scope_id="s", operation_id="o",
        expected_state=WorkflowStatus.ANALYZING, created_at=NOW, media_ids=("media-0",))
    result = RealVisionPort(gemini=None, siglip=None, reasoning=reasoning, registry=EvidenceRegistry())._attach_contextual_assessment(evidence, effect=effect, context=context)
    return result, reasoning.request, effect


def test_inc_00234_scene_is_water_rescue_review_despite_normal_image_score():
    result, _, effect = run_scene()
    assessment = result.incident_assessment
    assert assessment.likely_incident_type == "water_rescue"
    assert assessment.recommended_agency == "mdrrmo"
    response = assessment.response_requirements
    assert response.priority == "review_needed"
    assert response.capabilities[0].capability == "water_rescue"
    assert response.capabilities[0].quantity is None
    assert all(f.provenance == "candidate_observation" for f in response.facts)
    assert all(f.field == "water_distress" for f in response.facts)
    assert response.matched_rules[0].fact_ids == (response.facts[0].fact_id,)
    assert "need help now" in assessment.questions_to_improve_confidence[0]
    assert "does not confirm drowning" in assessment.overview
    # New contextual types survive both the strict coordinator contract and persistence.
    core = to_phase1_vision_result(result, event_id="ev", conversation_id="c", created_at=NOW,
        report_scope_id="s", operation_id="o", expected_state=WorkflowStatus.ANALYZING)
    assert core.incident_assessment.likely_incident_type == "water_rescue"
    assert core.classification == "water_rescue"
    assert SupabaseIncidentRepo._normalize_classification(core.incident_assessment.likely_incident_type) == "water_rescue"


@pytest.mark.parametrize("text,category", [("Someone is drowning in the pool.", "drowning"), ("May nalulunod sa ilog.", "drowning"), ("He cannot stay afloat.", "water_rescue")])
def test_current_resident_drowning_report_is_not_dismissed_by_normal_photo(text, category):
    result, _, _ = run_scene("A swimmer is swimming normally in a pool.", text=text)
    response = result.incident_assessment.response_requirements
    assert result.incident_assessment.likely_incident_type == category
    assert response.priority == "immediate_review"
    assert {cap.capability for cap in response.capabilities} == {"ems", "water_rescue"}
    assert all(f.provenance == "resident_reported" for f in response.facts)
    assert "need help now" not in " ".join(result.incident_assessment.questions_to_improve_confidence)


@pytest.mark.parametrize("description", [
    "People are swimming normally in a pool, splashing and waving with no visible distress.",
    "A plastic cup of water with a raised hand next to it.",
    "A person walks beside a pool.",
    "A swimming lesson shows a person in water with a raised hand.",
])
def test_ordinary_water_photos_do_not_generate_distress_facts(description):
    result, _, _ = run_scene(description)
    assert result.incident_assessment.response_requirements.priority == "undetermined"
    assert not result.incident_assessment.response_requirements.facts


@pytest.mark.parametrize("text", ["Is someone drowning?", "Yesterday someone was drowning.", "Nobody is drowning.", "Nakaahon na siya."])
def test_questions_history_and_negative_answers_do_not_confirm_current_drowning(text):
    facts = extract_response_facts((("description", text),))
    response = evaluate_response_requirements(facts=facts, incident_type="water_rescue", media_ids=(),
        input_sources=(("description", text),), created_at=NOW)
    assert response.priority == "undetermined"
    assert not any(f.value == "yes" for f in facts)


def test_normal_photo_does_not_cancel_reported_breathing_warning_in_water():
    result, _, _ = run_scene(text="Someone is drowning. He is not breathing.")
    assert result.incident_assessment.response_requirements.priority == "immediate_review"
    assert "breathing normally" not in " ".join(result.incident_assessment.questions_to_improve_confidence)


def test_photo_only_boilerplate_and_nearby_different_incidents_are_not_same_event_context():
    nearby = RelatedReport(reference="INC-2026-00233", incident_type="fire", relationship_category="potentially_unrelated_nearby_report", distance_meters=0.0)
    duplicate = RelatedReport(reference="INC-2026-00228", incident_type="road_crash", relationship_category="possible_duplicate", description_similarity=1.0)
    result, request, _ = run_scene(related=(nearby, duplicate))
    assert request.report_context.related_reports == ()
    assert not any(flag.code == "reports_may_be_duplicates" for flag in result.incident_assessment.verification_flags)


def test_water_distress_question_is_not_repeated_with_different_wording():
    result, _, _ = run_scene(questions=("Is someone currently in danger or needing immediate help in the water?",))
    questions = result.incident_assessment.questions_to_improve_confidence
    assert "need help now" in questions[0]
    assert "Is someone currently in danger or needing immediate help in the water?" not in questions
