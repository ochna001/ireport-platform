"""No-training scene checks: retain uncertainty without suppressing danger."""

from datetime import datetime, timezone

import pytest

from agent_k_api.workers_adapter import EvidenceRegistry, RealVisionPort
from agent_k_core.models import AnalyzeEvidence, Fact, FactProvenance, WorkflowStatus
from agent_k_core.response_requirements import compatibility_priority
from agent_k_workers._prompts import load_prompt
from agent_k_workers.contracts import (
    IncidentAssessment, IncidentTypeSignal, PhotoObservation, ProviderMetadata,
    VisionWorkerResult, WorkerFact,
)
from agent_k_workers.verification import build_verification_flags


PROVIDER = ProviderMetadata(provider="gemini", model="test")
KEYS = {
    "verification_staged_scene": ("photo_may_show_staged_scene", "Clapperboard and camera crew surround the people appearing to fight."),
    "verification_synthetic_media": ("photo_may_be_synthetic", "A hand merges into the weapon and the same face is repeated in the crowd."),
    "verification_limited_scene": ("photo_has_limited_scene_context", "Only flames fill the frame; the fuel and surrounding scene are not visible."),
}


def evidence(key=None, value=None, *, per_photo=True):
    fact = WorkerFact(key=key or "visible_hazard", value=value or "Flames are visible.", source_id="photo-1")
    return VisionWorkerResult(
        accepted=True, provider=PROVIDER, image_quality="clear",
        candidate_facts=() if per_photo else (fact,),
        photo_observations=(PhotoObservation(
            media_id="photo-1", accepted=True, provider=PROVIDER,
            grounded_description="Flames are visible.", candidate_facts=(fact,) if per_photo else (),
        ),),
        incident_type_signals=(IncidentTypeSignal(incident_type="fire", confidence=0.99, source="siglip"),),
    )


@pytest.mark.parametrize("key", KEYS)
@pytest.mark.parametrize("per_photo", [True, False])
def test_specific_cues_create_traceable_flags(key, per_photo):
    code, value = KEYS[key]
    result = evidence(key, value, per_photo=per_photo)
    flags = build_verification_flags(result, None)
    assert len(flags) == 1
    assert flags[0].code == code
    assert flags[0].evidence == (f"photo-1: {value}",)
    assert flags[0].confidence == "medium"  # not an authenticity verdict


@pytest.mark.parametrize("value", ["none", "unknown", "false", "No visible staging cues.", "Cannot establish staging."])
def test_absent_or_negated_cues_are_not_findings(value):
    assert build_verification_flags(evidence("verification_staged_scene", value), None) == ()


def test_ordinary_hazard_or_arbitrary_prose_does_not_prove_fakery():
    assert build_verification_flags(evidence(), None) == ()
    assert build_verification_flags(evidence("scene_description", "No movie or staged fighting is visible."), None) == ()


def test_auxiliary_head_alone_is_a_low_confidence_review_cue():
    fact = WorkerFact(
        key="verification_staged_scene",
        value="Experimental cue score 0.82; this is not proof that the report is false.",
        source_type="siglip2_auxiliary_head",
        source_id="photo-1",
        confidence_band="low",
    )
    photo = evidence().photo_observations[0].model_copy(update={"candidate_facts": (fact,)})
    result = evidence().model_copy(update={"photo_observations": (photo,)})
    flags = build_verification_flags(result, None)
    assert len(flags) == 1
    assert flags[0].code == "photo_may_show_staged_scene"
    assert flags[0].confidence == "low"


def test_independent_vision_cue_corroborates_but_does_not_raise_flag_to_high():
    learned = WorkerFact(
        key="verification_staged_scene", value="Experimental cue score 0.82.",
        source_type="siglip2_auxiliary_head", source_id="photo-1", confidence_band="low",
    )
    grounded = WorkerFact(
        key="verification_staged_scene", value="A camera crew is visible around the scene.",
        source_type="gemini", source_id="photo-1", confidence_band="medium",
    )
    photo = evidence().photo_observations[0].model_copy(update={"candidate_facts": (learned, grounded)})
    result = evidence().model_copy(update={"photo_observations": (photo,)})
    flags = build_verification_flags(result, None)
    assert len(flags) == 1
    assert flags[0].confidence == "medium"


def test_cues_from_unrelated_media_are_ignored_and_duplicates_coalesced():
    code, value = KEYS["verification_limited_scene"]
    result = evidence("verification_limited_scene", value)
    fact = result.photo_observations[0].candidate_facts[0]
    result = result.model_copy(update={"candidate_facts": (fact, fact.model_copy(update={"source_id": "other-photo"}))})
    flags = build_verification_flags(result, None)
    assert len(flags) == 1
    assert flags[0].code == code
    assert flags[0].evidence == (f"photo-1: {value}",)


def analyze(result, text, *, questions=(), created_at=None):
    registry = EvidenceRegistry()
    registry.record_facts(conversation_id="c", report_scope_id="s", facts=(
        Fact(key="media_url:photo-1", value="https://project.supabase.co/storage/v1/object/public/incident-media/photo.jpg", source_type="resident", source_id="r", confirmation_state=FactProvenance.RESIDENT_REPORTED),
        Fact(key="description", value=text, source_type="resident", source_id="r", confirmation_state=FactProvenance.RESIDENT_REPORTED),
    ))

    class Vision:
        def analyze(self, request):
            return result

    class Reasoning:
        def assess(self, request):
            return IncidentAssessment(
                accepted=True, provider=PROVIDER, overview="Possible fire.",
                likely_incident_type="fire", emergency_state="visible_emergency",
                severity=0, urgency="unknown", confidence="high",
                questions_to_improve_confidence=questions,
                missing_information=("Whether this is a controlled fire",),
                recommended_admin_actions=("Check the source of the photo.",),
            )

    return RealVisionPort(gemini=Vision(), reasoning=Reasoning(), registry=registry).analyze(
        AnalyzeEvidence(effect_id="e", conversation_id="c", report_scope_id="s", operation_id="o",
                        expected_state=WorkflowStatus.ANALYZING,
                        created_at=created_at or datetime(2026, 10, 21, 4, tzinfo=timezone.utc), media_ids=("photo-1",))
    )


@pytest.mark.parametrize("key", KEYS)
def test_cues_survive_core_boundary_and_do_not_lower_reported_danger(key):
    code, value = KEYS[key]
    result = analyze(evidence(key, value), "There is a fire. People in danger.")
    baseline = analyze(evidence(), "There is a fire. People in danger.")
    assessment = result.incident_assessment
    assert assessment.verification_flags[0].code == code
    assert assessment.response_requirements == baseline.incident_assessment.response_requirements
    assert assessment.response_requirements.priority == "immediate_review"
    assert assessment.accepted is True
    assert assessment.confidence == "medium"
    assert result.missing_information is None  # advisory follow-up cannot block submission
    assert "does not establish a false report" in result.resident_reply
    assert "Is anyone trapped" in result.resident_reply  # immediate safety screen leads


def test_siglip_context_advisory_cannot_downgrade_immediate_response_priority():
    fact = WorkerFact(
        key="verification_staged_scene",
        value="Experimental cue score 0.82; not proof that the report is false.",
        source_type="siglip2_auxiliary_head",
        source_id="photo-1",
        confidence_band="low",
    )
    photo = evidence().photo_observations[0].model_copy(update={"candidate_facts": (fact,)})
    vision = evidence().model_copy(update={"photo_observations": (photo,)})
    result = analyze(vision, "There is a fire. People in danger.")
    assessment = result.incident_assessment
    assert assessment.verification_flags[0].confidence == "low"
    assert assessment.response_requirements.priority == "immediate_review"
    assert "does not establish a false report" in result.resident_reply


def test_limited_fire_view_gets_specific_question_and_preserves_model_details():
    _, value = KEYS["verification_limited_scene"]
    result = analyze(evidence("verification_limited_scene", value), "Please review this image.", questions=("Is the fire spreading?",))
    assessment = result.incident_assessment
    assert assessment.response_requirements.priority == "undetermined"
    assert "What is producing the fire or smoke" in result.resident_reply
    assert "Is the fire spreading?" in assessment.questions_to_improve_confidence
    assert "Whether this is a controlled fire" in assessment.missing_information
    assert "Check the source of the photo." in assessment.recommended_admin_actions
    assert assessment.likely_incident_type == "fire"  # category is separate from credibility


@pytest.mark.parametrize("description,cue,priority", [
    ("Photo report with 1 photo and no written description.", "verification_limited_scene", "review_needed"),
    ("Need help right now..", "verification_limited_scene", "review_needed"),
    ("Kailangan namin ng tulong ngayon na.", "verification_limited_scene", "review_needed"),
    ("Please review this image.", "verification_limited_scene", "review_needed"),
    ("Need help right now..", "verification_staged_scene", "undetermined"),
    ("Need help right now. This is an old photo.", "verification_limited_scene", "undetermined"),
    ("The photo is from yesterday.", "verification_limited_scene", "undetermined"),
    ("Need help right now. The fire is already out.", "verification_limited_scene", "undetermined"),
    ("The fire is still burning.", "verification_limited_scene", "urgent_review"),
    ("The fire is still burning. People are in danger.", "verification_limited_scene", "immediate_review"),
])
def test_substantial_fire_media_prioritizes_verification_even_without_written_details(description, cue, priority):
    vision = evidence(cue, KEYS[cue][1])
    photo = vision.photo_observations[0].model_copy(update={
        "grounded_description": "Several houses are on fire. Thick dark smoke rises over the street.",
    })
    result = analyze(vision.model_copy(update={"photo_observations": (photo,)}), description)
    assessment = result.incident_assessment
    response = assessment.response_requirements
    assert response.priority == priority
    assert response.requires_prompt_review is (priority != "undetermined")
    if priority == "review_needed":
        assert response.assessment_state == "provisional"
        assert compatibility_priority(response) == (None, "U3", 3)
        assert response.facts[0].provenance == "candidate_observation"
        assert response.facts[0].value == "unknown"
        assert response.matched_rules[0].fact_ids == (response.facts[0].fact_id,)
        assert any("bfp.gov.ph" in url for url in response.matched_rules[0].references)
        assert not response.capabilities
        assert assessment.questions_to_improve_confidence[:2] == (
            "Is anyone trapped or unable to get away?",
            "Is the fire still burning at the reported location?",
        )

    if priority in {"urgent_review", "immediate_review"}:
        expected_code = "U1" if priority == "immediate_review" else "U2"
        assert compatibility_priority(response) == (None, expected_code, 5)


@pytest.mark.parametrize("photo_text,likely_type,expected_rule,expected_first_question", [
    (
        "Heavy flames and dark smoke coming from a residential building.",
        "fire",
        "AK-FIRE-04",
        "Is anyone trapped or unable to get away?",
    ),
    (
        "An overturned car lies on its roof across the highway.",
        "unknown",
        "AK-CRASH-02",
        "Is the person awake and responding?",
    ),
    (
        "A flooded street with submerged cars and water reaching the ground floor of homes.",
        "unknown",
        "AK-FLOOD-02",
        "Is anyone trapped or unable to get away?",
    ),
    (
        "A landslide has covered the hillside road with mud and boulders.",
        "unknown",
        "AK-GEO-02",
        "Is anyone trapped or unable to get away?",
    ),
    (
        "A downed power line is sparking across the street.",
        "unknown",
        "AK-UTILITY-02",
        "Are electrical wires or equipment involved?",
    ),
    (
        "An overturned boat is drifting in open water.",
        "unknown",
        "AK-VESSEL-02",
        "Is the boat still in danger, and is anyone on board or in the water?",
    ),
    (
        "A visibly injured person is lying motionless on the sidewalk bleeding heavily.",
        "unknown",
        "AK-MED-03",
        "Is the person awake and responding?",
    ),
])
def test_provisional_media_hazards_trigger_p2_verify_quickly_across_incident_types(
    photo_text, likely_type, expected_rule, expected_first_question
):
    from agent_k_workers.contracts import IncidentAssessment as WorkerAssessment, VisionWorkerResult as WorkerVision

    class TopicReasoning:
        def assess(self, request):
            return WorkerAssessment(
                accepted=True, provider=PROVIDER, overview="Attachment requires review.",
                likely_incident_type=likely_type, emergency_state="unclear_evidence",
                severity=0, urgency="unknown", confidence="medium",
                questions_to_improve_confidence=("What happened at this location?",),
            )

    vision = WorkerVision(
        accepted=True, provider=PROVIDER, image_quality="clear",
        photo_observations=(PhotoObservation(
            media_id="photo-1", accepted=True, provider=PROVIDER,
            grounded_description=photo_text,
        ),),
        incident_type_signals=(),
    )

    class Vision:
        def analyze(self, request):
            return vision

    registry = EvidenceRegistry()
    registry.record_facts(conversation_id="c", report_scope_id="s", facts=(
        Fact(key="media_url:photo-1", value="https://project.supabase.co/storage/v1/object/public/incident-media/photo.jpg", source_type="resident", source_id="r", confirmation_state=FactProvenance.RESIDENT_REPORTED),
        Fact(key="description", value="Photo report with 1 photo and no written description.", source_type="resident", source_id="r", confirmation_state=FactProvenance.RESIDENT_REPORTED),
    ))
    result = RealVisionPort(gemini=Vision(), siglip=None, reasoning=TopicReasoning(), registry=registry).analyze(
        AnalyzeEvidence(
            effect_id="e", conversation_id="c", report_scope_id="s", operation_id="o",
            expected_state=WorkflowStatus.ANALYZING,
            created_at=datetime(2026, 11, 22, 4, tzinfo=timezone.utc),
            media_ids=("photo-1",),
        )
    )
    assessment = result.incident_assessment
    response = assessment.response_requirements
    assert response.priority == "review_needed"
    assert response.requires_prompt_review is True
    assert compatibility_priority(response) == (None, "U3", 3)
    assert any(rule.rule_id == expected_rule for rule in response.matched_rules)
    assert not response.capabilities
    assert assessment.emergency_state == "possible_emergency"
    assert assessment.overview.startswith("P2 · Verify quickly.")
    assert assessment.questions_to_improve_confidence[0] == expected_first_question


@pytest.mark.parametrize("photo_text,resident_text", [
    ("A parked sedan on a quiet street with a minor scratch on the bumper.", "Photo report with 1 photo and no written description."),
    ("A wet road with shallow rain puddles after light rain.", "Photo report with 1 photo and no written description."),
    ("A person is sleeping on a park bench.", "Photo report with 1 photo and no written description."),
    ("An overturned car in a movie scene with camera equipment nearby.", "Photo report with 1 photo and no written description."),
    ("An overturned car lies on its roof across the highway.", "This is an old photo from last week."),
    ("A screenshot of a video game showing an overturned car.", "Photo report with 1 photo and no written description."),
])
def test_ordinary_or_non_live_photos_do_not_trigger_p2_verify_quickly(photo_text, resident_text):
    vision = evidence().model_copy(update={
        "incident_type_signals": (),
        "photo_observations": (PhotoObservation(
            media_id="photo-1", accepted=True, provider=PROVIDER, grounded_description=photo_text,
        ),),
    })
    result = analyze(vision, resident_text)
    assert result.incident_assessment.response_requirements.priority == "undetermined"
    assert compatibility_priority(result.incident_assessment.response_requirements) == (None, None, None)


def test_night_photo_at_3pm_reaches_resident_and_admin_without_lowering_danger():
    submitted = datetime(2026, 10, 22, 7, tzinfo=timezone.utc)  # 3 PM Philippine time
    result = analyze(evidence("scene_lighting", "outdoor_night"),
                     "There is a fire. People in danger.", created_at=submitted)
    baseline = analyze(evidence(), "There is a fire. People in danger.", created_at=submitted)
    assessment = result.incident_assessment
    assert assessment.verification_flags[0].code == "night_photo_during_day"
    assert assessment.response_requirements == baseline.incident_assessment.response_requirements
    assert assessment.response_requirements.priority == "immediate_review"
    assert assessment.accepted is True
    assert result.missing_information is None
    assert "Is anyone trapped" in result.resident_reply
    assert any("When was it taken" in question for question in assessment.questions_to_improve_confidence)
    assert any("3:00 PM" in action for action in assessment.recommended_admin_actions)
    assert "does not establish a false report" in result.resident_reply


def test_prompts_request_positive_cues_and_do_not_claim_verification():
    vision = load_prompt("gemini_vision_v1.txt")
    reasoning = load_prompt("mimo_assessment_v1.txt")
    for key in KEYS:
        assert key in vision
        assert key in reasoning
    assert "not proof" in vision
    assert "NOT authenticity" in reasoning
    assert "only if safe" in vision
