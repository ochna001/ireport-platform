from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from agent_k_core.intake_routing import suggest_intake
from agent_k_core.response_requirements import evaluate_response_requirements
from agent_k_workers.response_requirements import extract_response_facts


def with_report(text, category="unknown", accepted=True):
    sources=(("description",text),)
    response=evaluate_response_requirements(facts=extract_response_facts(sources),incident_type=category,
        media_ids=(),input_sources=sources,created_at=datetime.now(timezone.utc))
    return SimpleNamespace(response_requirements=response,likely_incident_type=category,
                           recommended_agency=None,accepted=accepted)


@pytest.mark.parametrize("text,agency",[
    ("He is firing a gun.","pnp"),
    ("The rider is unconscious.","mdrrmo"),
    ("There is a fire. People in danger.","bfp"),
    ("Is the rider unconscious?",None),
    ("Wala.",None),
])
def test_uncategorized_report_can_have_supported_intake_agency(text,agency):
    assert suggest_intake(with_report(text)).agency == agency


def test_provider_failure_does_not_hide_explicit_life_threat():
    assert suggest_intake(with_report("The rider is unconscious.",accepted=False)).agency=="mdrrmo"


@pytest.mark.parametrize("category,agency", [
    ("fire","bfp"), ("flood","mdrrmo"), ("road_crash","mdrrmo"),
    ("medical_emergency","mdrrmo"), ("geohazard_or_structural_damage","mdrrmo"),
    ("obstruction_or_utility_hazard","mdrrmo"),
])
def test_validated_siglip_category_routes_review_when_gemini_fails(category,agency):
    assessment=with_report('',accepted=False)
    original=assessment.response_requirements
    result=suggest_intake(assessment,classification=category)
    assert result.agency == agency
    assert result.required_capabilities == ()
    assert 'validated image classification' in result.reason
    assert assessment.response_requirements is original
    assert original.priority == 'undetermined'


@pytest.mark.parametrize("category", [None, "unknown", "normal_or_non_emergency", "unsupported_category"])
def test_missing_or_unusable_classifier_still_routes_general_review(category):
    assert suggest_intake(with_report('',accepted=False),classification=category).agency is None


def test_siglip_fallback_does_not_replace_a_successful_unknown_gemini_assessment():
    assert suggest_intake(with_report('',accepted=True),classification='fire').agency is None


def test_reported_life_threat_keeps_its_agency_when_siglip_disagrees():
    result=suggest_intake(with_report('The rider is unconscious.',accepted=False),classification='fire')
    assert result.agency == 'mdrrmo'
    assert result.required_capabilities == ('ems',)


@pytest.mark.parametrize('uncertain,agency',[(False,'bfp'),(True,None)])
def test_worker_failure_and_normalization_preserve_siglip_routing_boundary(uncertain,agency):
    from agent_k_api.workers_adapter import EvidenceContext, EvidenceRegistry, RealVisionPort
    from agent_k_core.models import AnalyzeEvidence, WorkflowStatus
    from agent_k_workers.contracts import IncidentTypeSignal, ProviderMetadata, VisionWorkerResult
    from agent_k_workers.normalize import to_phase1_vision_result

    class Unavailable:
        def assess(self, request):
            raise RuntimeError('Gemini unavailable')

    now=datetime.now(timezone.utc)
    effect=AnalyzeEvidence(effect_id='e',conversation_id='c',report_scope_id='s',operation_id='o',
        expected_state=WorkflowStatus.ANALYZING,created_at=now,media_ids=('photo-1',))
    vision=VisionWorkerResult(accepted=True,provider=ProviderMetadata(provider='siglip',model='test'),
        incident_type_signals=(IncidentTypeSignal(incident_type='fire',confidence=0.85,source='siglip',uncertain=uncertain),))
    port=RealVisionPort(gemini=None,siglip=None,reasoning=Unavailable(),registry=EvidenceRegistry())
    worker=port._attach_contextual_assessment(vision,effect=effect,context=EvidenceContext())
    result=to_phase1_vision_result(worker,event_id='ev',conversation_id='c',created_at=now,
        report_scope_id='s',operation_id='o',expected_state=WorkflowStatus.ANALYZING)
    assert suggest_intake(result.incident_assessment,result.classification).agency == agency
    assert result.incident_assessment.response_requirements.priority == 'undetermined'


def test_unsupported_unknown_model_agency_is_not_a_routing_instruction():
    assessment=SimpleNamespace(response_requirements=None,likely_incident_type="unknown",recommended_agency="bfp",accepted=True)
    assert suggest_intake(assessment).agency is None


def test_mixed_fire_and_injury_keeps_medical_collaboration_visible():
    result=suggest_intake(with_report("There is a fire. The rider is injured."))
    assert result.agency=="bfp" and result.supporting_agencies==("mdrrmo",)
    assert result.required_capabilities==("fire_suppression",)


def test_conflict_with_injury_keeps_police_review_and_medical_support():
    result = suggest_intake(with_report("Two people are fighting outside. One person is injured.", "public_safety"))
    assert result.agency == "pnp"
    assert result.supporting_agencies == ("mdrrmo",)
    assert result.required_capabilities == ("law_enforcement",)


def test_vehicle_entrapment_routes_to_the_configured_extrication_agency():
    result=suggest_intake(with_report("Someone is trapped.",category="road_crash"))
    assert result.agency=="bfp"
    assert result.required_capabilities==("extrication",)


def test_screened_mechanical_request_uses_general_referral_review():
    result=suggest_intake(with_report("Need a mechanic. No one is injured. Nobody is trapped. No one is in danger.","road_crash"))
    assert result.agency is None
    assert 'referral review by the designated general review desk' in result.reason


def test_unclear_report_requests_general_review_without_changing_assessment():
    assessment=with_report('Wala.')
    response=assessment.response_requirements
    result=suggest_intake(assessment)
    assert result.agency is None and result.required_capabilities == ()
    assert 'designated general review desk' in result.reason
    assert assessment.likely_incident_type == 'unknown'
    assert assessment.response_requirements is response
    assert response.priority == 'undetermined'


def test_worker_retains_provisional_pnp_topic_without_confirming_current_violence():
    from agent_k_api.workers_adapter import EvidenceContext, EvidenceRegistry, RealVisionPort
    from agent_k_core.models import AnalyzeEvidence, WorkflowStatus
    from agent_k_workers.contracts import IncidentAssessment, PhotoObservation, ProviderMetadata, VisionWorkerResult
    from agent_k_workers.normalize import to_phase1_vision_result
    provider = ProviderMetadata(provider='gemini', model='test')
    class UnclearAssessment:
        def assess(self, request):
            return IncidentAssessment(accepted=True, overview='Possibly staged interaction.',
                likely_incident_type='unknown', emergency_state='unclear_evidence', severity=0, urgency='unknown',
                confidence='medium', provider=provider)
    now = datetime.now(timezone.utc)
    effect = AnalyzeEvidence(effect_id='e', conversation_id='c', report_scope_id='s', operation_id='o',
        expected_state=WorkflowStatus.ANALYZING, created_at=now, media_ids=('photo-1',))
    evidence = VisionWorkerResult(accepted=True, provider=provider, photo_observations=(
        PhotoObservation(media_id='photo-1', accepted=True, grounded_description='A mock physical confrontation is shown.'),))
    port = RealVisionPort(gemini=None, siglip=None, reasoning=UnclearAssessment(), registry=EvidenceRegistry())
    worker = port._attach_contextual_assessment(evidence, effect=effect, context=EvidenceContext())
    result = to_phase1_vision_result(worker, event_id='ev', conversation_id='c', created_at=now,
        report_scope_id='s', operation_id='o', expected_state=WorkflowStatus.ANALYZING)
    assert result.incident_assessment.recommended_agency == 'pnp'
    assert result.incident_assessment.likely_incident_type == 'public_safety'
    assert result.incident_assessment.response_requirements.priority == 'review_needed'
    assert all(f.provenance == 'candidate_observation' for f in result.incident_assessment.response_requirements.facts)
    assert not any(f.field == 'active_violence' for f in result.incident_assessment.response_requirements.facts)
