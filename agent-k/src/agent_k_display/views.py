"""Stage 8 display projections for Agent K assessments.

These are pure functions that turn one authoritative persisted assessment plus
its photo evidence into audience-shaped, safe views for the admin/dispatcher,
responder, and resident surfaces. They are the single place where the plan's
"display it properly across the apps" boundary is enforced:

- The **admin** view keeps the full reasoning: conclusion, severity, urgency,
  confidence, photo-by-photo findings, verification flags, contradictions,
  suggested actions, and remaining questions.
- The **responder** view is operational: short summary, likely type, hazards,
  people potentially affected, the most important uncertainties, and the
  relevant photo evidence. It deliberately omits admin-only steering such as
  recommended admin actions and provider provenance details.
- The **resident** view is the narrowest: a concise plain-language assessment,
  what Agent K could and could not determine, and focused clarification
  questions. It must never contain internal routing, agency guidance, raw
  feature booleans, or operational recommendations.

The projections are data-only and deterministic: they contain no I/O, no
mutations, and no dependency on the coordinator or repository.
"""

from __future__ import annotations

from dataclasses import dataclass

from agent_k_core.models import VisionPhotoObservation
from agent_k_tools.contracts import PersistedAssessment

_ADVISORY_DISCLAIMER = (
    "Automatically generated and may be inaccurate. A dispatcher and the "
    "responding agency confirm the report."
)

_INCIDENT_LABELS = {
    "fire": "a possible fire",
    "flood": "possible flooding",
    "geohazard_or_structural_damage": "a possible landslide or damaged structure",
    "medical_emergency": "a possible medical emergency",
    "obstruction_or_utility_hazard": "a possible obstruction or utility hazard",
    "road_crash": "a possible road incident",
    "normal_or_non_emergency": "no clear emergency in the image",
    "water_rescue": "a person who may need help in water",
    "drowning": "a reported drowning incident",
    "maritime_incident": "a possible boat or vessel emergency",
    "emergency_transport": "a request for emergency patient transport",
    "special_emergency": "another reported emergency needing review",
    "public_safety": "a possible crime or conflict needing review",
}


@dataclass(frozen=True)
class PhotoFinding:
    """One photo's advisory finding for admin/responder display."""

    media_id: str
    order: int
    accepted: bool
    grounded_description: str | None = None
    image_quality: str | None = None
    incident_signals: tuple[tuple[str, float], ...] = ()
    headline: str | None = None
    analysis_unavailable: bool = False


@dataclass(frozen=True)
class AdminAssessmentView:
    """Full reasoning the dispatcher reviews before acting."""

    version: int
    is_current: bool
    created_at: str | None = None
    accepted: bool | None = None
    overview: str | None = None
    likely_incident_type: str | None = None
    recommended_agency: str | None = None
    required_capabilities: tuple[str, ...] = ()
    alternative_interpretations: tuple[str, ...] = ()
    emergency_state: str | None = None
    response_requirements: dict | None = None
    severity: int | None = None
    urgency: str | None = None
    confidence: str | None = None
    people_potentially_affected: tuple[str, ...] = ()
    visible_hazards: tuple[str, ...] = ()
    supporting_context: tuple[str, ...] = ()
    contradictions: tuple[str, ...] = ()
    missing_information: tuple[str, ...] = ()
    questions_to_improve_confidence: tuple[str, ...] = ()
    recommended_admin_actions: tuple[str, ...] = ()
    responder_considerations: tuple[str, ...] = ()
    verification_flags: tuple[dict, ...] = ()
    reasoning: tuple[dict, ...] = ()
    photo_findings: tuple[PhotoFinding, ...] = ()
    related_reports: tuple[dict, ...] = ()
    source: str = "agent-k-v2"
    analysis_unavailable: bool = False


@dataclass(frozen=True)
class ResponderAssessmentView:
    """Operational summary for a field responder dispatched to the scene.

    Location and reported time are incident-record fields, not assessment
    fields, so the caller enriches the projection with them when available.
    """

    version: int
    overview: str | None = None
    likely_incident_type: str | None = None
    recommended_agency: str | None = None
    required_capabilities: tuple[str, ...] = ()
    emergency_state: str | None = None
    response_requirements: dict | None = None
    severity: int | None = None
    urgency: str | None = None
    confidence: str | None = None
    location: str | None = None
    reported_at: str | None = None
    visible_hazards: tuple[str, ...] = ()
    people_potentially_affected: tuple[str, ...] = ()
    important_uncertainties: tuple[str, ...] = ()
    photo_evidence: tuple[PhotoFinding, ...] = ()


@dataclass(frozen=True)
class ResidentAssessmentView:
    """Narrow, plain-language assessment shown inside the resident app.

    The redaction is enforced here, not in the client: operational guidance,
    provider provenance, verification flags, contradictions, and raw routing
    values never reach the resident projection.
    """

    version: int
    overview: str | None = None
    determined: tuple[str, ...] = ()
    contextual_findings: tuple[str, ...] = ()
    not_determined: tuple[str, ...] = ()
    uncertainty_explanations: tuple[str, ...] = ()
    clarification_questions: tuple[str, ...] = ()
    photo_quality: str | None = None
    advisory_disclaimer: str = _ADVISORY_DISCLAIMER


def _photo_findings(
    observations: tuple[VisionPhotoObservation, ...],
) -> tuple[PhotoFinding, ...]:
    findings: list[PhotoFinding] = []
    for index, observation in enumerate(observations):
        candidate = observation.candidate_facts[0] if observation.candidate_facts else None
        signals = tuple(
            (str(signal.incident_type), float(signal.confidence))
            for signal in observation.incident_type_signals
            if signal.incident_type is not None and signal.confidence is not None
        )
        findings.append(
            PhotoFinding(
                media_id=observation.media_id,
                order=index,
                accepted=observation.accepted,
                analysis_unavailable=not observation.grounded_description and not observation.candidate_facts and any(reason.code == 'provider_error' for reason in observation.uncertainty_reasons),
                grounded_description=observation.grounded_description,
                image_quality=(
                    observation.image_quality.value
                    if observation.image_quality is not None
                    else None
                ),
                incident_signals=signals,
                headline=(
                    observation.grounded_description or (f"{candidate.key}: {candidate.value}" if candidate else None)
                ),
            )
        )
    return tuple(findings)


def _as_plain(item) -> str:
    if isinstance(item, str):
        return item
    desc = getattr(item, "description", None)
    if isinstance(desc, str) and desc.strip():
        items = tuple(
            str(entry).strip()
            for entry in (getattr(item, "items", None) or ())
            if str(entry).strip()
        )
        return f"{desc.strip()} ({'; '.join(items)})" if items else desc.strip()
    if isinstance(item, dict) and isinstance(item.get("description"), str) and item["description"].strip():
        items = [str(entry).strip() for entry in (item.get("items") or ()) if str(entry).strip()]
        return f"{item['description'].strip()} ({'; '.join(items)})" if items else item["description"].strip()
    return str(item)


def to_admin_view(
    assessment: PersistedAssessment,
    *,
    related_reports: tuple[dict, ...] = (),
) -> AdminAssessmentView:
    """Project one persisted assessment for the admin/dispatcher surface.

    ``related_reports`` are RAG/similar-report findings produced by the
    repository, passed in by the caller because they are not part of the
    persisted assessment record. They support the assessment but never
    determine incident status or duplication.
    """
    core = assessment.assessment
    observations = assessment.photo_observations or ()
    if core is None:
        return AdminAssessmentView(
            version=assessment.assessment_version,
            is_current=assessment.is_current,
            created_at=(
                assessment.created_at.isoformat()
                if assessment.created_at
                else None
            ),
            photo_findings=_photo_findings(observations),
            analysis_unavailable=any(photo.analysis_unavailable for photo in _photo_findings(observations)),
            related_reports=related_reports,
        )
    return AdminAssessmentView(
        version=assessment.assessment_version,
        is_current=assessment.is_current,
        created_at=(
            assessment.created_at.isoformat() if assessment.created_at else None
        ),
        accepted=core.accepted,
        analysis_unavailable=any(reason.code == 'provider_error' for reason in core.uncertainty_reasons) or any(photo.analysis_unavailable for photo in _photo_findings(observations)),
        overview=core.overview,
        likely_incident_type=core.likely_incident_type,
        recommended_agency=core.recommended_agency,
        required_capabilities=core.required_capabilities,
        alternative_interpretations=core.alternative_interpretations,
        emergency_state=core.emergency_state,
        response_requirements=core.response_requirements.model_dump(mode="json") if core.response_requirements else None,
        severity=None if core.response_requirements else (core.severity or None),
        urgency=core.urgency,
        confidence=core.confidence,
        people_potentially_affected=core.people_potentially_affected,
        visible_hazards=core.visible_hazards,
        supporting_context=core.supporting_context,
        contradictions=tuple(_as_plain(c) for c in core.contradictions),
        missing_information=core.missing_information,
        questions_to_improve_confidence=core.questions_to_improve_confidence,
        recommended_admin_actions=core.recommended_admin_actions,
        responder_considerations=core.responder_considerations,
        verification_flags=tuple(
            {
                "code": flag.code,
                "message": flag.message,
                "confidence": flag.confidence,
                "evidence": list(flag.evidence),
            }
            for flag in core.verification_flags
        ),
        reasoning=tuple(
            {
                "conclusion": reason.conclusion,
                "evidence": list(reason.evidence),
                "explanation": reason.explanation,
            }
            for reason in core.reasoning
        ),
        photo_findings=_photo_findings(observations),
        related_reports=related_reports,
    )


def to_responder_view(
    assessment: PersistedAssessment,
    *,
    location: str | None = None,
    reported_at: str | None = None,
) -> ResponderAssessmentView:
    """Project one assessment for the responder surface (operational).

    ``location`` and ``reported_at`` are incident-record fields supplied by
    the caller; they are shown because a responder needs the scene location
    and reported time alongside the assessment.
    """
    core = assessment.assessment
    observations = assessment.photo_observations or ()
    if core is None:
        return ResponderAssessmentView(
            version=assessment.assessment_version,
            location=location,
            reported_at=reported_at,
            photo_evidence=_photo_findings(observations),
        )
    uncertainties = list(core.missing_information)
    uncertainties.extend(
        reason.reason for reason in core.uncertainty_reasons if reason.reason
    )
    return ResponderAssessmentView(
        version=assessment.assessment_version,
        overview=core.overview,
        likely_incident_type=core.likely_incident_type,
        recommended_agency=core.recommended_agency,
        required_capabilities=core.required_capabilities,
        emergency_state=core.emergency_state,
        response_requirements=core.response_requirements.model_dump(mode="json") if core.response_requirements else None,
        severity=None if core.response_requirements else (core.severity or None),
        urgency=core.urgency,
        confidence=core.confidence,
        location=location,
        reported_at=reported_at,
        visible_hazards=core.visible_hazards,
        people_potentially_affected=core.people_potentially_affected,
        important_uncertainties=tuple(uncertainties),
        photo_evidence=_photo_findings(observations),
    )


def to_resident_view(
    assessment: PersistedAssessment,
) -> ResidentAssessmentView:
    """Project one assessment for the resident surface (narrow)."""
    core = assessment.assessment
    observations = assessment.photo_observations or ()
    determined: list[str] = []
    contextual_findings: tuple[str, ...] = ()
    not_determined: list[str] = []
    uncertainty_explanations: tuple[str, ...] = ()
    if core is not None:
        label = _INCIDENT_LABELS.get(core.likely_incident_type)
        if core.response_requirements and core.likely_incident_type == "normal_or_non_emergency":
            # A normal-looking image must not become a resident-facing claim
            # that no emergency exists, particularly with reported hidden injury.
            label = None
        if label:
            determined.append(f"Agent K identifies {label}.")
        if core.people_potentially_affected:
            determined.append(
                f"People that may be affected: "
                f"{', '.join(core.people_potentially_affected)}"
            )
        if label and core.visible_hazards:
            determined.append(
                f"Visible hazards noted: {', '.join(core.visible_hazards)}"
            )
        # Residents need the scene detail, not only the generic review-priority
        # sentence. These are already validated photo observations; no operator
        # actions, verification verdicts or related-report identifiers are added.
        contextual_findings = tuple(dict.fromkeys((
            *(item for item in core.supporting_context if item.startswith("Resident report:")),
            *(f"Photo {index + 1}: {obs.grounded_description}" for index, obs in enumerate(observations)
              if obs.accepted and obs.grounded_description),
            *(item for item in core.supporting_context if not item.startswith("Resident report:")),
        )))
        not_determined.extend(core.missing_information)
        uncertainty_explanations = tuple(
            reason.reason for reason in core.uncertainty_reasons if reason.reason
        )
    quality = sorted(
        {obs.image_quality.value for obs in observations if obs.image_quality}
    )
    return ResidentAssessmentView(
        version=assessment.assessment_version,
        overview=core.overview if core else None,
        determined=tuple(determined),
        contextual_findings=contextual_findings,
        not_determined=tuple(not_determined),
        uncertainty_explanations=uncertainty_explanations,
        clarification_questions=(
            core.questions_to_improve_confidence if core else ()
        ),
        photo_quality=", ".join(quality) if quality else None,
    )


def project(
    assessment: PersistedAssessment,
    *,
    audience: str,
):
    """Dispatch a persisted assessment to one audience's projection."""
    if audience == "admin":
        return to_admin_view(assessment)
    if audience == "responder":
        return to_responder_view(assessment)
    if audience == "resident":
        return to_resident_view(assessment)
    raise ValueError(f"unknown audience: {audience}")
