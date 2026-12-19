"""Stage 8 display projection tests.

These prove the audience-shaped boundaries the plan requires: the admin keeps
full reasoning, the responder keeps operational essentials, and the resident
never receives internal routing, operational guidance, or provider provenance.
"""

from datetime import datetime, timezone

import pytest

from agent_k_core.models import (
    AssessmentReason,
    ConfidenceBand,
    Fact,
    FactProvenance,
    IncidentAssessment,
    IncidentTypeSignal,
    ProviderProvenance,
    VerificationFlag,
    VisionImageQuality,
    VisionPhotoObservation,
    VisionUncertaintyReason,
)
from agent_k_display.views import (
    project,
    to_admin_view,
    to_responder_view,
    to_resident_view,
)
from agent_k_tools.contracts import PersistedAssessment

NOW = datetime(2026, 8, 8, tzinfo=timezone.utc)


_DEFAULTS: dict = {
    "accepted": True,
    "overview": "Smoke and a developing flame beside the public market.",
    "likely_incident_type": "fire",
    "alternative_interpretations": ("A lit grill or trash fire.",),
    "emergency_state": "possible_emergency",
    "severity": 4,
    "urgency": "urgent",
    "confidence": "medium",
    "people_potentially_affected": ("market vendors", "nearby homes"),
    "visible_hazards": ("open flame", "thick smoke"),
    "supporting_context": (
        "Two reports of smoke were filed nearby in the last 20 minutes.",
    ),
    "contradictions": (),
    "missing_information": ("exact fire origin",),
    "uncertainty_reasons": (
        VisionUncertaintyReason(
            code="unclear_media",
            reason="The photo does not show the fire's exact origin.",
        ),
    ),
    "questions_to_improve_confidence": (
        "Has the fire reached the roof yet?",
    ),
    "recommended_admin_actions": (
        "Confirm the exact address with the resident.",
    ),
    "responder_considerations": ("Approach from the upwind side.",),
    "verification_flags": (
        VerificationFlag(
            code="description_may_conflict_with_photo",
            message="The description may conflict with what the photo shows.",
            evidence=("photo-1",),
            confidence="medium",
        ),
    ),
    "reasoning": (
        AssessmentReason(
            conclusion="fire",
            evidence=("candidate fire signal",),
            explanation="Both providers returned a confident fire signal.",
        ),
    ),
    "provider": ProviderProvenance(
        provider="assessment", model="mimo-v2.5-free"
    ),
}


def _assessment(**overrides) -> IncidentAssessment:
    payload = {key: value for key, value in _DEFAULTS.items() if key not in overrides}
    payload.update(overrides)
    return IncidentAssessment(**payload)


def _photo(media_id="photo-1") -> VisionPhotoObservation:
    return VisionPhotoObservation(
        media_id=media_id,
        accepted=True,
        grounded_description="Visible smoke column beside a stall.",
        candidate_facts=(
            Fact(
                key="visible_smoke",
                value="thick dark smoke",
                source_type="vision_worker",
                source_id=media_id,
                confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
                confidence_band=ConfidenceBand.MEDIUM,
            ),
        ),
        incident_type_signals=(
            IncidentTypeSignal(
                incident_type="fire",
                confidence=0.87,
                source="siglip",
                uncertain=False,
            ),
        ),
        image_quality=VisionImageQuality.CLEAR,
        provider=ProviderProvenance(provider="gemini", model="gemini-3-flash-preview"),
    )


def _persisted(**overrides) -> PersistedAssessment:
    base = PersistedAssessment(
        incident_id="incident-1",
        assessment_version=1,
        created_at=NOW,
        is_current=True,
        assessment=_assessment(),
        photo_observations=(_photo(),),
    )
    return base.model_copy(update=overrides)


def test_project_dispatches_to_audience_views():
    record = _persisted()
    assert isinstance(project(record, audience="admin"), type(to_admin_view(record)))
    assert isinstance(
        project(record, audience="responder"), type(to_responder_view(record))
    )
    assert isinstance(project(record, audience="resident"), type(to_resident_view(record)))
    with pytest.raises(ValueError):
        project(record, audience="agency")


def test_admin_view_keeps_full_reasoning():
    related = (
        {
            "reference": "INC-2026-00042",
            "relationship_category": "corroborating_report",
            "summary": "Smoke sighted 350m north.",
            "distance_meters": 356.0,
        },
    )
    view = to_admin_view(_persisted(), related_reports=related)
    assert view.version == 1
    assert view.is_current is True
    assert view.likely_incident_type == "fire"
    assert view.severity == 4
    assert view.urgency == "urgent"
    assert view.confidence == "medium"
    assert view.overview.startswith("Smoke")
    assert view.recommended_admin_actions == ("Confirm the exact address with the resident.",)
    assert view.responder_considerations == ("Approach from the upwind side.",)
    assert view.alternative_interpretations == ("A lit grill or trash fire.",)
    assert view.contradictions == ()
    assert view.verification_flags[0]["code"] == "description_may_conflict_with_photo"
    assert view.reasoning[0]["conclusion"] == "fire"
    assert view.photo_findings[0].media_id == "photo-1"
    assert view.photo_findings[0].incident_signals == (("fire", 0.87),)
    assert view.photo_findings[0].image_quality == "clear"
    assert view.related_reports[0]["relationship_category"] == "corroborating_report"


def test_responder_view_is_operational_and_omits_admin_steering():
    view = to_responder_view(
        _persisted(),
        location="Brgy. Poblacion, 12th St.",
        reported_at="2026-08-08T22:10:00Z",
    )
    assert view.overview is not None
    assert view.likely_incident_type == "fire"
    assert view.location == "Brgy. Poblacion, 12th St."
    assert view.reported_at == "2026-08-08T22:10:00Z"
    assert view.visible_hazards == ("open flame", "thick smoke")
    assert view.people_potentially_affected == ("market vendors", "nearby homes")
    assert "exact fire origin" in view.important_uncertainties
    assert view.photo_evidence[0].grounded_description == (
        "Visible smoke column beside a stall."
    )
    assert not hasattr(view, "recommended_admin_actions")
    assert not hasattr(view, "provider")
    assert not hasattr(view, "verification_flags")


def test_resident_view_never_leaks_internal_guidance():
    view = to_resident_view(_persisted())
    assert "possible fire" in view.determined[0]
    assert "market vendors" in view.determined[1]
    assert "Visible hazards noted: open flame, thick smoke" in view.determined[2]
    assert view.contextual_findings == (
        "Photo 1: Visible smoke column beside a stall.",
        "Two reports of smoke were filed nearby in the last 20 minutes.",
    )
    assert "exact fire origin" in view.not_determined
    assert view.uncertainty_explanations == (
        "The photo does not show the fire's exact origin.",
    )
    assert view.clarification_questions == (
        "Has the fire reached the roof yet?",
    )
    assert view.photo_quality == "clear"
    # Redaction: the narrow view carries no provider, no admin actions, no
    # responder considerations, no flags, no contradictions.
    assert not hasattr(view, "recommended_admin_actions")
    assert not hasattr(view, "responder_considerations")
    assert not hasattr(view, "verification_flags")
    assert not hasattr(view, "provider")
    blob = repr(view)
    assert "mimo-v2.5-free" not in blob
    assert "Approach from the upwind side" not in blob
    assert "agent-k" not in blob.lower().replace("agent k", "")


def test_assessment_less_record_projects_without_error():
    bare = _persisted(assessment=None)
    admin = to_admin_view(bare)
    assert admin.overview is None
    assert admin.photo_findings[0].media_id == "photo-1"
    responder = to_responder_view(bare)
    assert responder.overview is None
    resident = to_resident_view(bare)
    assert resident.determined == ()


def test_unknown_type_yields_no_determined_line():
    record = _persisted(
        assessment=_assessment(
            likely_incident_type="unknown",
            people_potentially_affected=(),
            missing_information=("unclear what the photo shows",),
        )
    )
    view = to_resident_view(record)
    assert view.determined == ()
    assert view.not_determined == ("unclear what the photo shows",)


def test_version_and_superseded_flag_flow_through():
    current = to_admin_view(_persisted())
    superseded = to_admin_view(
        _persisted(assessment_version=2, is_current=False)
    )
    assert current.is_current is True
    assert superseded.version == 2
    assert superseded.is_current is False
