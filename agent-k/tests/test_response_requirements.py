"""Synthetic behavioral checks, not clinical accuracy measurements."""
from datetime import datetime, timezone

import pytest

from agent_k_core.response_requirements import evaluate_response_requirements, compatibility_priority
from agent_k_workers.response_requirements import extract_response_facts
from agent_k_workers.contracts import ResponseFactProposal

NOW = datetime(2026, 10, 17, tzinfo=timezone.utc)


def assess(text, category=None, media=(), extra=(), proposals=()):
    sources = (("description", text), *extra)
    return evaluate_response_requirements(facts=extract_response_facts(sources, proposals),
        incident_type=category, media_ids=media, input_sources=sources, created_at=NOW)


@pytest.mark.parametrize("text,category,expected", [
    ("A motorcycle fell over.", "road_crash", "undetermined"),
    ("The photo looks normal.", "normal_or_non_emergency", "undetermined"),
    ("The rider is unconscious.", "road_crash", "immediate_review"),
    ("The rider is not responding.", None, "immediate_review"),
    ("He is not breathing.", None, "immediate_review"),
    ("The patient is gasping.", None, "immediate_review"),
    ("Can't breathe.", None, "immediate_review"),
    ("He is not breathing normally.", None, "immediate_review"),
    ("The rider is hurt.", "normal_or_non_emergency", "urgent_review"),
    ("May sugat ang rider.", "road_crash", "urgent_review"),
    ("Walang malay ang rider.", "road_crash", "immediate_review"),
    ("Hindi humihinga ang pasyente.", None, "immediate_review"),
    ("May sunog sa bahay.", "fire", "urgent_review"),
    ("May sunog. May nanganganib.", "fire", "immediate_review"),
    ("Someone is trapped.", "flood", "immediate_review"),
    ("There is a fire at the transformer.", "fire", "urgent_review"),
    ("If the rider is unconscious, what do I do?", "road_crash", "undetermined"),
    ("Is the rider unconscious?", "road_crash", "undetermined"),
    ("Unconscious ba siya?", "road_crash", "undetermined"),
    ("Maybe the rider is unconscious.", "road_crash", "undetermined"),
    ("Yesterday the rider was unconscious.", "road_crash", "undetermined"),
    ("The rider is not unconscious.", "road_crash", "undetermined"),
    ("Walang nasaktan.", "road_crash", "undetermined"),
    ("Wala.", "road_crash", "undetermined"),
    ("Need a mechanic. No one is injured. Nobody is trapped. No one is in danger.", "road_crash", "routine_review"),
    ("Need a mechanic.", "road_crash", "undetermined"),
    ("He is firing a gun.", None, "immediate_review"),
])
def test_scenarios(text, category, expected):
    result = assess(text, category)
    assert result.priority == expected
    assert all(cap.quantity is None for cap in result.capabilities)
    assert result.advisory_only


def test_photo_does_not_cancel_reported_hidden_injury():
    result = assess("The rider is unconscious.", "normal_or_non_emergency", ("normal-photo",))
    assert result.priority == "immediate_review"
    assert compatibility_priority(result) == (None, "U1", 5)
    assert result.matched_rules[0].fact_ids
    assert result.matched_rules[0].references


def test_conflicting_correction_retains_alert_and_original_evidence():
    result = assess("The rider is unconscious.", "road_crash",
                    extra=(("correction:1", "The rider is not unconscious."),))
    assert result.priority == "immediate_review"
    assert any("Conflicting reports" in flag for flag in result.verification_flags)
    assert {fact.source_id for fact in result.facts} == {"description", "correction:1"}


def test_unspecific_negative_does_not_erase_specific_answer():
    result = assess("The rider is unconscious.", "road_crash", extra=(("chat:1", "Wala."),))
    assert result.priority == "immediate_review"
    assert "unresponsive" not in result.missing_information


def test_positive_new_message_changes_priority_and_snapshot():
    before = assess("A motorcycle fell over.", "road_crash")
    after = assess("A motorcycle fell over.", "road_crash", extra=(("chat:2", "He is unconscious."),))
    assert before.priority == "undetermined" and after.priority == "immediate_review"
    assert before.input_snapshot_hash != after.input_snapshot_hash
    assert before.input_snapshot_hash == assess("A motorcycle fell over.", "road_crash").input_snapshot_hash


def test_capabilities_are_supported_and_counts_unspecified():
    result = assess("There is a fire at the transformer. People in danger.", "fire")
    assert {cap.capability for cap in result.capabilities} == {"fire_suppression", "rescue", "utility_isolation"}
    assert all(cap.rule_ids and cap.quantity is None for cap in result.capabilities)


def test_unreadable_history_cannot_establish_routine_priority():
    result = assess("Need a mechanic. No one is injured. Nobody is trapped. No one is in danger.",
        extra=(("resident_evidence:evidence_unavailable:incident_messages", "Evidence history unavailable."),))
    assert result.priority == "undetermined"
    assert any("history is incomplete" in flag for flag in result.verification_flags)


def test_mechanical_request_cannot_lower_unresolved_fire_evidence_to_routine():
    result = assess("Need a mechanic. No one is injured. Nobody is trapped. No one is in danger.", "fire", ("photo-1",))
    assert result.priority == "undetermined"
    assert "current_fire" in result.missing_information


def test_model_quote_must_exist_and_not_be_a_question_or_negative():
    for text, source, quote in [
        ("The rider is awake.", "description", "The rider is unconscious."),
        ("Dai siya nagmamati.", "other-incident", "Dai siya nagmamati."),
        ("Is the rider unconscious?", "description", "the rider unconscious"),
        ("The rider is not unconscious.", "description", "The rider is not unconscious."),
    ]:
        proposal = ResponseFactProposal(field="unresponsive", value="yes", source_id=source, quote=quote)
        result = assess(text, proposals=(proposal,))
        assert result.priority == "undetermined"


def test_model_interpretation_remains_flagged_and_cannot_establish_routine():
    text = "Dai siya nagmamati."
    proposal = ResponseFactProposal(field="unresponsive", value="yes", source_id="description", quote=text)
    result = assess(text, proposals=(proposal,))
    assert result.priority == "immediate_review"
    assert result.facts[0].extraction == "model_candidate"
    assert any("interpreted by a model" in flag for flag in result.verification_flags)


def test_visual_candidate_cannot_confirm_breathing_or_safety():
    from agent_k_core.response_requirements import ResponseFact
    fact = ResponseFact(fact_id="photo-fact", field="unresponsive", value="yes", source_id="photo-1",
                        quote="Appears unconscious", provenance="candidate_observation")
    result = evaluate_response_requirements(facts=(fact,), incident_type="medical_emergency",
        media_ids=("photo-1",), input_sources=(), created_at=NOW)
    assert result.priority == "undetermined"


def test_adapter_runs_explicit_rules_even_if_assessment_provider_fails():
    from agent_k_api.workers_adapter import RealVisionPort, EvidenceRegistry, EvidenceContext
    from agent_k_core.models import AnalyzeEvidence, WorkflowStatus
    from agent_k_workers.contracts import VisionWorkerResult, ProviderMetadata
    class Unavailable:
        def assess(self, request):
            raise RuntimeError("provider unavailable")
    port = RealVisionPort(gemini=None, siglip=None, reasoning=Unavailable(), registry=EvidenceRegistry())
    effect = AnalyzeEvidence(effect_id="e", conversation_id="c", report_scope_id="s", operation_id="o",
        expected_state=WorkflowStatus.ANALYZING, created_at=NOW, media_ids=())
    context = EvidenceContext(text="The rider is unconscious.")
    result = port._attach_contextual_assessment(VisionWorkerResult(accepted=False,
        provider=ProviderMetadata(provider="test", model="none")), effect=effect, context=context)
    assert not result.incident_assessment.accepted
    assert result.incident_assessment.response_requirements.priority == "immediate_review"
    assert result.incident_assessment.urgency == "immediate"
    assert result.incident_assessment.severity == 0
    assert result.incident_assessment.recommended_agency == "mdrrmo"
    assert "Review now" in result.resident_reply


def test_unknown_type_does_not_discard_high_risk_priority_columns():
    from agent_k_core.models import IncidentAssessment
    from agent_k_tools.repo import SupabaseIncidentRepo
    assessment = IncidentAssessment(accepted=False, overview="Model unavailable", emergency_state="possible_emergency",
        severity=0, urgency="unknown", confidence="low", response_requirements=assess("The rider is unconscious."))
    assert SupabaseIncidentRepo._assessment_triage_columns(assessment) == (None, "U1", 5, "possible_emergency")
    assert SupabaseIncidentRepo._advisory_priority("fire") == (None, None, None)


def test_resident_view_does_not_dismiss_hidden_injury_based_on_normal_category():
    from agent_k_core.models import IncidentAssessment
    from agent_k_tools.contracts import PersistedAssessment
    from agent_k_display.views import to_resident_view
    assessment = IncidentAssessment(accepted=True, overview="Reported warning signs require immediate dispatcher review.",
        likely_incident_type="normal_or_non_emergency", emergency_state="possible_emergency",
        severity=0, urgency="immediate", confidence="low", response_requirements=assess("The rider is unconscious."))
    view = to_resident_view(PersistedAssessment(incident_id="incident-1", assessment_version=1,
        is_current=True, created_at=NOW, assessment=assessment))
    assert "immediate dispatcher review" in view.overview
    assert not any("not an active emergency" in finding for finding in view.determined)


def test_resident_chat_evidence_is_used_without_promoting_dispatcher_context():
    from agent_k_api.workers_adapter import EvidenceContext
    from agent_k_workers.response_requirements import response_sources
    context = EvidenceContext(text="A motorcycle fell over.", fact_entries=[
        ("description", "A motorcycle fell over.", "report-1"),
        ("resident_evidence:incident_messages:m1", "The rider is unconscious.", "m1"),
        ("dispatcher_question", "Is the rider breathing normally?", "m2"),
    ])
    sources = response_sources(context)
    assert len(sources) == 2
    assert sources[1][0] == "resident_evidence:incident_messages:m1"
    result = evaluate_response_requirements(facts=extract_response_facts(sources), incident_type="road_crash",
        media_ids=(), input_sources=sources, created_at=NOW)
    assert result.priority == "immediate_review"
    assert "abnormal_breathing" in result.missing_information


def test_text_provider_exception_does_not_prevent_rules_running():
    from agent_k_api.workers_adapter import RealVisionPort, EvidenceRegistry
    from agent_k_core.models import AnalyzeEvidence, WorkflowStatus, Fact, FactProvenance
    class Unavailable:
        def analyze(self, request):
            raise RuntimeError("provider unavailable")
    registry = EvidenceRegistry()
    registry.record_facts(conversation_id="c", report_scope_id="s", facts=(Fact(
        key="description", value="The rider is unconscious.", source_type="resident", source_id="m1",
        confirmation_state=FactProvenance.RESIDENT_REPORTED),))
    port = RealVisionPort(gemini=None, siglip=None, reasoning=Unavailable(), registry=registry)
    result = port.analyze(AnalyzeEvidence(effect_id="e", conversation_id="c", report_scope_id="s", operation_id="o",
        expected_state=WorkflowStatus.ANALYZING, created_at=NOW, media_ids=()))
    assert result.incident_assessment.response_requirements.priority == "immediate_review"
    assert result.incident_assessment.severity == 0
    assert result.missing_information is None
