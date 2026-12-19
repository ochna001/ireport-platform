"""Normalize worker results into the Phase 1 coordinator boundary.

These helpers translate the typed, untrusted worker results into the exact
Phase 1 event shapes that ``agent_k_core.transition`` accepts, without changing
coordinator semantics. Candidate facts keep ``candidate_observation``
provenance; unknown classifications carry no agency.
"""

from __future__ import annotations

from datetime import datetime

from agent_k_core.models import (
    ConfidenceBand,
    AssessmentReason as CoreAssessmentReason,
    Fact,
    FactProvenance,
    IncidentTypeSignal as CoreIncidentTypeSignal,
    IncidentAssessment as CoreIncidentAssessment,
    ProviderProvenance,
    ReasoningWorkerResult as Phase1ReasoningResult,
    VisionContradiction,
    VisionImageQuality,
    VisionPhotoObservation,
    VisionWorkerResult as Phase1VisionResult,
    VisionUncertaintyReason,
    VerificationFlag as CoreVerificationFlag,
    WorkflowStatus,
)
from .contracts import (
    ReasoningWorkerResult as WorkerReasoningResult,
    VisionWorkerResult as WorkerVisionResult,
)

FALLBACK_REASONING_RESPONSE = (
    "I could not process that request just now. Please try again or rephrase it."
)
def to_phase1_facts(worker_facts, *, default_source_id: str = "resident_text") -> tuple[Fact, ...]:
    """Convert candidate worker facts into Phase 1 candidate observations."""
    facts: list[Fact] = []
    for fact in worker_facts:
        source_id = fact.source_id or default_source_id
        facts.append(
            Fact(
                key=fact.key,
                value=fact.value,
                source_type=fact.source_type,
                source_id=source_id,
                confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
                confidence_band=ConfidenceBand(fact.confidence_band),
            )
        )
    return tuple(facts)


def _provider_provenance(worker_provider) -> ProviderProvenance | None:
    """Copy worker provenance into the pure-core, data-only mirror."""
    if worker_provider is None:
        return None
    return ProviderProvenance(
        provider=worker_provider.provider,
        model=worker_provider.model,
        source_version=worker_provider.source_version,
        latency_ms=worker_provider.latency_ms,
        retry_count=worker_provider.retry_count,
        validation_errors=worker_provider.validation_errors,
        notes=worker_provider.notes,
    )


def _signals(worker_signals) -> tuple[CoreIncidentTypeSignal, ...]:
    return tuple(
        CoreIncidentTypeSignal(
            incident_type=signal.incident_type,
            confidence=signal.confidence,
            source=signal.source,
            uncertain=signal.uncertain,
        )
        for signal in worker_signals
    )


def _contradictions(worker_contradictions) -> tuple[VisionContradiction, ...]:
    return tuple(
        VisionContradiction(description=item.description, items=item.items)
        for item in worker_contradictions
    )


def _uncertainty_reasons(worker_reasons) -> tuple[VisionUncertaintyReason, ...]:
    return tuple(
        VisionUncertaintyReason(code=item.code, reason=item.reason)
        for item in worker_reasons
    )


def _photo_observations(worker_result: WorkerVisionResult) -> tuple[VisionPhotoObservation, ...]:
    """Preserve per-photo evidence rather than flattening it into facts.

    The core mirror intentionally carries no executable provider object.  It
    only receives schema-validated advisory data tied to the opaque media ID.
    """
    raw = tuple(
        VisionPhotoObservation(
            media_id=observation.media_id,
            accepted=observation.accepted,
            grounded_description=observation.grounded_description,
            candidate_facts=to_phase1_facts(
                observation.candidate_facts,
                default_source_id=observation.media_id,
            ),
            incident_type_signals=_signals(observation.incident_type_signals),
            image_quality=VisionImageQuality(observation.image_quality),
            contradictions=_contradictions(observation.contradictions),
            uncertainty_reasons=_uncertainty_reasons(observation.uncertainty_reasons),
            provider_provenance=_photo_provider_provenance(observation),
            provider=_provider_provenance(observation.provider),
        )
        for observation in worker_result.photo_observations
    )
    return _consolidate_photo_observations(raw)


def _photo_provider_provenance(observation) -> tuple[ProviderProvenance, ...]:
    """Preserve legacy singular and new multi-provider photo provenance."""
    candidates = [
        _provider_provenance(provider)
        for provider in observation.provider_provenance
    ]
    candidates.append(_provider_provenance(observation.provider))
    return _unique(candidates)


def _unique(items) -> tuple:
    """Deduplicate serializable models while preserving their first-seen order."""
    unique: list = []
    seen: set[str] = set()
    for item in items:
        if item is None:
            continue
        key = item.model_dump_json() if hasattr(item, "model_dump_json") else str(item)
        if key not in seen:
            seen.add(key)
            unique.append(item)
    return tuple(unique)


def _merged_quality(
    first: VisionImageQuality, second: VisionImageQuality
) -> VisionImageQuality:
    """Choose the most usable quality without treating unknown as clear."""
    order = {
        VisionImageQuality.UNSUPPORTED: 0,
        VisionImageQuality.UNKNOWN: 1,
        VisionImageQuality.UNCLEAR: 2,
        VisionImageQuality.CLEAR: 3,
    }
    return first if order[first] >= order[second] else second


def _consolidate_photo_observations(
    observations: tuple[VisionPhotoObservation, ...],
) -> tuple[VisionPhotoObservation, ...]:
    """Merge provider contributions into one evidence record per media ID.

    Adapter failures should not double the resident's photo count merely because
    Gemini and SigLIP each supplied an observation.  The first request-order
    record anchors the result; all candidate evidence and provenance is unioned
    into that one record.
    """
    by_media: dict[str, VisionPhotoObservation] = {}
    for observation in observations:
        existing = by_media.get(observation.media_id)
        if existing is None:
            by_media[observation.media_id] = observation
            continue
        descriptions = _unique(
            description
            for description in (
                existing.grounded_description,
                observation.grounded_description,
            )
            if description
        )
        provenance = _unique(
            (*existing.provider_provenance, existing.provider,
             *observation.provider_provenance, observation.provider)
        )
        by_media[observation.media_id] = existing.model_copy(
            update={
                "accepted": existing.accepted or observation.accepted,
                "grounded_description": "\n".join(descriptions) or None,
                "candidate_facts": _unique(
                    (*existing.candidate_facts, *observation.candidate_facts)
                ),
                "incident_type_signals": _unique(
                    (*existing.incident_type_signals, *observation.incident_type_signals)
                ),
                "image_quality": _merged_quality(
                    existing.image_quality, observation.image_quality
                ),
                "contradictions": _unique(
                    (*existing.contradictions, *observation.contradictions)
                ),
                "uncertainty_reasons": _unique(
                    (*existing.uncertainty_reasons, *observation.uncertainty_reasons)
                ),
                "provider_provenance": provenance,
                "provider": existing.provider or observation.provider,
            }
        )
    return tuple(by_media.values())


def _provider_provenance_for_result(
    worker_result: WorkerVisionResult,
    observations: tuple[VisionPhotoObservation, ...],
) -> tuple[ProviderProvenance, ...]:
    """Keep aggregate and per-photo provenance once, in stable input order."""
    candidates = [_provider_provenance(worker_result.provider)]
    for observation in observations:
        candidates.extend(observation.provider_provenance)
        candidates.append(observation.provider)
    if worker_result.incident_assessment is not None:
        candidates.append(_provider_provenance(worker_result.incident_assessment.provider))
    return _unique(candidates)


def _incident_assessment(worker_assessment) -> CoreIncidentAssessment | None:
    if worker_assessment is None:
        return None
    return CoreIncidentAssessment(
        response_requirements=worker_assessment.response_requirements,
        accepted=worker_assessment.accepted,
        overview=worker_assessment.overview,
        likely_incident_type=worker_assessment.likely_incident_type,
        recommended_agency=worker_assessment.recommended_agency,
        required_capabilities=worker_assessment.required_capabilities,
        alternative_interpretations=worker_assessment.alternative_interpretations,
        emergency_state=worker_assessment.emergency_state,
        severity=worker_assessment.severity,
        urgency=worker_assessment.urgency,
        confidence=worker_assessment.confidence,
        people_potentially_affected=worker_assessment.people_potentially_affected,
        visible_hazards=worker_assessment.visible_hazards,
        supporting_context=worker_assessment.supporting_context,
        contradictions=_contradictions(worker_assessment.contradictions),
        missing_information=worker_assessment.missing_information,
        questions_to_improve_confidence=worker_assessment.questions_to_improve_confidence,
        recommended_admin_actions=worker_assessment.recommended_admin_actions,
        responder_considerations=worker_assessment.responder_considerations,
        verification_flags=tuple(
            CoreVerificationFlag(
                code=item.code,
                message=item.message,
                evidence=item.evidence,
                confidence=item.confidence,
            )
            for item in worker_assessment.verification_flags
        ),
        reasoning=tuple(
            CoreAssessmentReason(
                conclusion=item.conclusion,
                evidence=item.evidence,
                explanation=item.explanation,
            )
            for item in worker_assessment.reasoning
        ),
        uncertainty_reasons=_uncertainty_reasons(worker_assessment.uncertainty_reasons),
        provider=_provider_provenance(worker_assessment.provider),
    )


def to_phase1_reasoning_result(
    worker_result: WorkerReasoningResult,
    *,
    event_id: str,
    conversation_id: str,
    created_at: datetime,
    report_scope_id: str,
    operation_id: str,
    expected_state: WorkflowStatus,
) -> Phase1ReasoningResult:
    """Map a reasoning worker result to the Phase 1 reasoning result event."""
    if worker_result.accepted:
        response = (
            worker_result.resident_reply
            or worker_result.clarification_suggestion
            or worker_result.summary
            or FALLBACK_REASONING_RESPONSE
        )
    else:
        response = FALLBACK_REASONING_RESPONSE
    return Phase1ReasoningResult(
        event_id=event_id,
        conversation_id=conversation_id,
        created_at=created_at,
        report_scope_id=report_scope_id,
        operation_id=operation_id,
        expected_state=expected_state,
        response=response,
    )


def to_phase1_turn_interpretation(
    worker_result: WorkerReasoningResult,
    *,
    event_id: str,
    conversation_id: str,
    created_at: datetime,
    report_scope_id: str,
    operation_id: str,
    expected_state: WorkflowStatus,
) -> Phase1TurnInterpretation:
    """Map a reasoning worker result to the turn-interpretation event.

    The coordinator's policy is the authority. When the worker was not accepted
    or returned no usable ``turn_intent``, the turn is interpreted as ``unsure``
    so the resident receives a stable, generic reply instead of a dropped turn.
    Candidate facts keep ``candidate_observation`` provenance; the coordinator
    decides what to apply.
    """
    from agent_k_core.models import TurnInterpreted as Phase1TurnInterpretation

    accepted = worker_result.accepted and worker_result.turn_intent is not None
    needs_clarification = accepted and worker_result.turn_intent == "unsure"
    clarification = (
        worker_result.clarification_suggestion or worker_result.resident_reply
        if needs_clarification
        else None
    )
    return Phase1TurnInterpretation(
        event_id=event_id,
        conversation_id=conversation_id,
        created_at=created_at,
        report_scope_id=report_scope_id,
        operation_id=operation_id,
        expected_state=expected_state,
        intent=worker_result.turn_intent if accepted else "unsure",
        target=worker_result.target if accepted else "ambiguous",
        fact_patches=to_phase1_facts(worker_result.candidate_facts) if accepted else (),
        answer=(
            worker_result.resident_reply
            or worker_result.clarification_suggestion
            or FALLBACK_REASONING_RESPONSE
            if accepted
            else FALLBACK_REASONING_RESPONSE
        ),
        clarification_question=clarification,
        safety_guidance=_safety_guidance(worker_result) or worker_result.safety_guidance,
        # Preserve a private failure marker so the coordinator can expose a
        # retryable error state instead of treating a provider failure as a
        # resident answer. This value is never presented to the resident.
        missing_facts=(
            worker_result.missing_facts
            if accepted and needs_clarification
            else ("provider_response_unavailable",)
            if not accepted
            else ()
        ),
    )


def to_phase1_vision_result(
    worker_result: WorkerVisionResult,
    *,
    event_id: str,
    conversation_id: str,
    created_at: datetime,
    report_scope_id: str,
    operation_id: str,
    expected_state: WorkflowStatus,
) -> Phase1VisionResult:
    """Map a vision worker result to the Phase 1 vision result event."""
    signal = _top_signal(worker_result)
    classification = signal if signal is not None else "unknown"
    from agent_k_core.incident_types import contextual_assessment_is_usable
    assessment = worker_result.incident_assessment
    if contextual_assessment_is_usable(assessment):
        classification = assessment.likely_incident_type
    observations = _photo_observations(worker_result)
    return Phase1VisionResult(
        event_id=event_id,
        conversation_id=conversation_id,
        created_at=created_at,
        report_scope_id=report_scope_id,
        operation_id=operation_id,
        expected_state=expected_state,
        candidate_facts=to_phase1_facts(worker_result.candidate_facts),
        classification=classification,
        recommended_agency=worker_result.recommended_agency,
        missing_information=_missing_information(worker_result),
        safety_guidance=_safety_guidance(worker_result),
        photo_observations=observations,
        incident_type_signals=_signals(worker_result.incident_type_signals),
        image_quality=VisionImageQuality(worker_result.image_quality),
        contradictions=_contradictions(worker_result.contradictions),
        uncertainty_reasons=_uncertainty_reasons(worker_result.uncertainty_reasons),
        resident_reply=worker_result.resident_reply,
        provider_provenance=_provider_provenance_for_result(worker_result, observations),
        incident_assessment=_incident_assessment(worker_result.incident_assessment),
    )


def _top_signal(worker_result: WorkerVisionResult) -> str | None:
    for signal in worker_result.incident_type_signals:
        if signal.incident_type is not None and not signal.uncertain:
            return signal.incident_type
    return None


def _missing_information(worker_result: WorkerVisionResult) -> str | None:
    """Use only an explicit question from a successful model result.

    Provider errors, image-quality labels, confidence margins, contradictions,
    and verification flags are advisory metadata for Admin. They never create a
    resident question by coordinator policy.
    """
    assessment = worker_result.incident_assessment
    if assessment is not None:
        if assessment.response_requirements is not None:
            # Rule questions are advisory follow-ups in the report/chat view.
            # They must not hold submission in NEEDS_CLARIFICATION, especially
            # while an immediate warning sign already needs dispatcher review.
            if (assessment.response_requirements.priority == "undetermined"
                    and not assessment.response_requirements.facts
                    and worker_result.missing_facts
                    and any(reason.code == "unsupported_media" for reason in worker_result.uncertainty_reasons)):
                # Preserve the existing basic-description prompt when there is
                # neither readable media nor a usable resident statement.
                return worker_result.missing_facts[0]
            return None
        if not assessment.accepted:
            return None
        if assessment.questions_to_improve_confidence:
            return assessment.questions_to_improve_confidence[0]
        return None
    if worker_result.accepted and worker_result.missing_facts:
        return (worker_result.resident_reply or "").strip() or None
    if (
        not worker_result.accepted
        and worker_result.missing_facts
        and any(
            reason.code == "unsupported_media"
            for reason in worker_result.uncertainty_reasons
        )
    ):
        # A missing media reference is a report gap the resident can resolve;
        # provider failures remain advisory and never create a question.
        return worker_result.missing_facts[0]
    return None


def _safety_guidance(worker_result: WorkerVisionResult) -> str | None:
    for flag in worker_result.safety_flags:
        if flag.guidance:
            return flag.guidance
    return None
