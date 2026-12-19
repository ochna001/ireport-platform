"""Pure deterministic state transitions. No I/O is performed here."""

from __future__ import annotations

import re
from .media_provenance import MEDIA_FACT_PREFIXES
from .submission_validation import submission_validation_error
from .media_review import media_review_warning

from .models import (
    AnalyzeEvidence,
    AnswerGeneralQuestion,
    ApplyCorrection,
    EditDraft,
    CancelDraft,
    CancelOperation,
    ClarificationAnswered,
    ConfirmSubmission,
    ConnectivityRestored,
    CoordinatorState,
    Event,
    Fact,
    FactProvenance,
    GeneralQuestion,
    InterpretTurn,
    Operation,
    ReasoningWorkerResult,
    RequestFinalConfirmation,
    ResidentTurn,
    StartReport,
    SubmissionAccepted,
    SubmissionFailed,
    SubmitReport,
    TransitionResult,
    TurnInterpreted,
    VisionAdvisory,
    VisionWorkerResult,
    WorkflowStatus,
)


def _ignored(state: CoordinatorState, reason: str) -> TransitionResult:
    return TransitionResult(state=state, ignored=True, reason=reason)


def _effect_id(event_id: str, action: str) -> str:
    return f"{event_id}:{action}"


def _request_reassessment(
    state: CoordinatorState,
    *,
    event_id: str,
    created_at,
    media_ids: tuple[str, ...] | None = None,
    review_for_submission: bool = False,
) -> TransitionResult:
    """Re-run vision plus contextual reasoning after material new evidence."""
    operation_id = _effect_id(event_id, "reassess")
    scope = state.report_scope_id or ""
    expected_state = state.status
    operation = Operation(operation_id=operation_id, expected_state=expected_state,
                          review_for_submission=review_for_submission)
    next_state = state.model_copy(
        update={
            "active_operation": operation,
        }
    )
    effect = AnalyzeEvidence(
        effect_id=_effect_id(event_id, "reassess-analyze"),
        conversation_id=state.conversation_id,
        report_scope_id=scope,
        operation_id=operation_id,
        expected_state=expected_state,
        created_at=created_at,
        media_ids=tuple(media_ids if media_ids is not None else state.media_ids),
    )
    return TransitionResult(state=next_state, effects=(effect,))


def _replace_fact(facts: tuple[Fact, ...], replacement: Fact) -> tuple[Fact, ...]:
    return facts + (replacement,)


_DANGER_PATTERNS = (
    r"\bnot\s+breathing\b",
    r"\b(?:can'?t|cannot)\s+breathe\b",
    r"\bactive\s+attacker\b",
    r"\b(?:spreading\s+fire|fire\s+is\s+spreading|fire\s+spreading|flames?\s+(?:are\s+)?spreading)\b",
    r"\b(?:electrocution|electrocuted|electric(?:al)?\s+shock)\b",
    r"\b(?:trapped\s+(?:person|people|persons)|someone\s+is\s+trapped|person\s+is\s+trapped)\b",
)

_MODEL_CONTRADICTION_PATTERNS = (
    r"\b(?:cooking|kitchen)\s+smoke\b",
    r"\b(?:not|no)\s+(?:a\s+)?fire\b",
    r"\bjust\s+smoke\b",
)

_CANCEL_PATTERN = re.compile(
    r"^(?:cancel|never\s*mind|start\s+over|restart|stop|quit|back|reset|baliwala|wag\s+na|huwag\s+na|kanselahin)(?:\s+(?:this|the)\s+report)?[.!?]*$",
    re.IGNORECASE,
)


def _danger_guidance(text: str) -> str | None:
    if not any(re.search(pattern, text, re.IGNORECASE) for pattern in _DANGER_PATTERNS):
        return None
    return (
        "Immediate danger: move to a safe location if you can, avoid approaching the hazard, "
        "and call your local emergency number now. Tell responders that someone may be in immediate danger."
    )


def _contradicts_fire_classification(text: str) -> bool:
    return any(
        re.search(pattern, text, re.IGNORECASE)
        for pattern in _MODEL_CONTRADICTION_PATTERNS
    )


def is_explicit_cancel_request(text: str) -> bool:
    """Recognize only an unambiguous resident cancellation command.

    This is a deterministic authority boundary, not a substitute for model
    interpretation: ordinary messages containing words such as ``stop`` or
    ``back`` are not treated as cancellation unless the whole turn is the
    command.
    """

    return bool(_CANCEL_PATTERN.fullmatch(text.strip()))


def _is_location_confirmation(text: str) -> bool:
    value = re.sub(r"[^\w\s]", " ", text.casefold()).strip()
    value = " ".join(value.split())
    return bool(re.fullmatch(
        r"(?:(?:use |gamitin |sa |dito sa |yung |ang )?(?:my )?"
        r"cu?r+e+n+t (?:location|lokasyon)(?: ko)?(?: po)?|"
        r"(?:my location|location ko|lokasyon ko|kung nasaan ako|where i am)(?: po)?)", value,
    ))


def _description_with_detail(facts, text: str) -> str:
    """Keep the resident's complete account; only explicit corrections replace it."""
    previous = next((fact.value.strip() for fact in reversed(facts)
        if fact.key == "description" and fact.confirmation_state in {
            FactProvenance.RESIDENT_REPORTED, FactProvenance.RESIDENT_CONFIRMED,
        }), "")
    if "no written description" in previous.casefold() or _is_location_confirmation(previous):
        previous = ""
    detail = text.strip()
    if not detail or _is_location_confirmation(detail):
        return previous
    if detail.casefold() in {line.strip().casefold() for line in previous.splitlines()} or detail == previous:
        return previous
    return "\n".join(part for part in (previous, detail) if part)


def _has_resident_description(state_or_facts) -> bool:
    facts = state_or_facts.facts if hasattr(state_or_facts, "facts") else state_or_facts
    return any(
        fact.key == "description"
        and fact.confirmation_state in {
            FactProvenance.RESIDENT_REPORTED,
            FactProvenance.RESIDENT_CONFIRMED,
        }
        and "no written description" not in fact.value.casefold()
        and not _is_location_confirmation(fact.value)
        for fact in facts
    )


def _has_photo_only_placeholder(state_or_facts) -> bool:
    """Recognize the neutral description used for an immediately sendable photo."""
    facts = state_or_facts.facts if hasattr(state_or_facts, "facts") else state_or_facts
    return any(
        fact.key == "description"
        and fact.confirmation_state == FactProvenance.RESIDENT_REPORTED
        and fact.value.casefold().startswith("photo report with ")
        and "no written description" in fact.value.casefold()
        for fact in facts
    )


def _has_resident_location(state_or_facts) -> bool:
    facts = state_or_facts.facts if hasattr(state_or_facts, "facts") else state_or_facts
    keys = {fact.key for fact in facts if fact.value.strip()}
    return (
        {"latitude", "longitude", "location_address"}.issubset(keys)
        or bool(keys & {"location", "address"})
    )


def _photo_placeholder_can_satisfy(question: str | None, state: CoordinatorState) -> bool:
    """Suppress only a redundant photo-description/location clarification."""
    if not question or not _has_photo_only_placeholder(state):
        return False
    lowered = question.casefold()
    asks_about_text_or_location = any(
        phrase in lowered
        for phrase in (
            "describe",
            "description",
            "what happened",
            "where it",
            "location",
            "address",
        )
    )
    return asks_about_text_or_location and _has_resident_location(state)


def _structured_fact_satisfies_missing_information(
    question: str | None,
    state: CoordinatorState,
) -> bool:
    """Ignore a provider's stale location-only question after resident input.

    Reassessment deliberately sends the same photos back through the vision
    worker. A provider may repeat ``exact location`` even though the resident
    just answered that question. Suppress only an unambiguous location-only
    request; mixed requests (for example, description *and* location) remain
    visible so the resident can supply the unresolved part.
    """
    if not question or not _has_resident_location(state):
        return False
    lowered = question.casefold()
    asks_about_location = any(
        phrase in lowered
        for phrase in ("location", "address", "where", "gps", "coordinates")
    )
    asks_about_description = any(
        phrase in lowered
        for phrase in ("describe", "description", "what happened", "what is happening")
    )
    return asks_about_location and not asks_about_description


def _assessment_requires_resident_input(state: CoordinatorState) -> bool:
    """Return whether the latest contextual assessment rejected the evidence.

    An unaccepted assessment is advisory, but it is not sufficient evidence for
    the resident to reach the send boundary.  A later text description or direct
    photo can trigger reassessment and clear this gate.
    """
    assessment = (
        state.vision_advisory.incident_assessment
        if state.vision_advisory is not None
        else None
    )
    return (assessment is not None and not assessment.accepted
            and not (state.media_ids and state.media_ids == state.submission_reviewed_media_ids))


_RESIDENT_EDITABLE_FACT_KEYS = frozenset(
    {
        "description",
        "occurred_at_text",
        "location_address",
        "address",
        "latitude",
        "longitude",
        "clarification",
        "reporter_name",
        "reporter_age",
        "reporter_phone",
    }
)

# Profile fields and the written-address override do not alter the incident pin
# or evidence. Keeping them out of reassessment avoids another provider pass for
# edits that change only resident/contact or display information.
_NON_MATERIAL_REASSESSMENT_KEYS = frozenset(
    {"reporter_name", "reporter_age", "reporter_phone", "location_address_override"}
)
_MATERIAL_REASSESSMENT_KEYS = frozenset(
    {
        "description",
        "location",
        "address",
        "location_address",
        "latitude",
        "longitude",
        "report_time",
        "reported_at",
        "incident_time",
        "safety_status",
        "reporter_safety_status",
        "reporter_is_witness",
        "injury",
        "injuries",
        "casualties",
        "people_affected",
        "hazard",
        "observed_hazard",
        "related_reports",
        "report_history",
    }
)
_SAFETY_CLARIFICATION_TERMS = (
    "hurt",
    "injur",
    "bleed",
    "breath",
    "trapped",
    "danger",
    "safe",
    "fire",
    "smoke",
    "spread",
    "worsen",
    "hazard",
    "emergency",
    "location",
    "address",
    "where",
    "describe",
    "what happened",
    "what is happening",
)


def _requires_reassessment(fact: Fact, *, clarification_question: str | None = None) -> bool:
    """Return whether a resident fact can change incident intelligence."""
    key = fact.key.casefold().strip()
    if key in _NON_MATERIAL_REASSESSMENT_KEYS:
        return False
    if key.startswith(MEDIA_FACT_PREFIXES):
        return True
    if key.startswith("correction:") or key in {"correction", "description_correction"}:
        return True
    if key in _MATERIAL_REASSESSMENT_KEYS:
        return True
    if key in {"clarification", "answer"}:
        text = f"{clarification_question or ''} {fact.value}".casefold()
        return any(term in text for term in _SAFETY_CLARIFICATION_TERMS)
    return False


def _validate_async_result(
    state: CoordinatorState,
    *,
    conversation_id: str,
    report_scope_id: str,
    operation_id: str,
    expected_state: WorkflowStatus,
) -> str | None:
    if conversation_id != state.conversation_id:
        return "wrong conversation"
    if report_scope_id != state.report_scope_id:
        return "wrong report scope"
    if operation_id in state.cancelled_operation_ids:
        return "cancelled operation"
    operation = state.active_operation
    if operation is None or operation.operation_id != operation_id:
        return "stale or superseded operation"
    if operation.cancelled:
        return "cancelled operation"
    if expected_state != state.status or operation.expected_state != state.status:
        return "unexpected state"
    return None


def transition(state: CoordinatorState, event: Event) -> TransitionResult:
    """Apply one event and return a new immutable state plus permitted effects."""

    if event.conversation_id != state.conversation_id:
        return _ignored(state, "wrong conversation")

    if isinstance(event, StartReport):
        if state.status not in {
            WorkflowStatus.IDLE,
            WorkflowStatus.SUBMITTED,
            WorkflowStatus.CANCELLED,
            WorkflowStatus.RECOVERABLE_ERROR,
        }:
            return _ignored(state, "a report is already active")
        if not event.report_scope_id or not event.idempotency_key:
            return _ignored(state, "report identifiers are required")
        if event.report_scope_id == state.report_scope_id:
            return _ignored(state, "new report requires a fresh report scope")
        if event.idempotency_key == state.idempotency_key:
            return _ignored(state, "new report requires a fresh idempotency key")
        operation = (
            None
            if event.defer_analysis
            else Operation(
                operation_id=event.operation_id,
                expected_state=WorkflowStatus.ANALYZING,
            )
        )
        next_status = (
            WorkflowStatus.READY_FOR_REVIEW
            if event.defer_analysis
            else WorkflowStatus.ANALYZING
        )
        next_state = CoordinatorState(
            conversation_id=state.conversation_id,
            status=next_status,
            report_scope_id=event.report_scope_id,
            idempotency_key=event.idempotency_key,
            media_ids=event.media_ids,
            facts=event.initial_facts,
            active_operation=operation,
            pending_help_operation_ids=frozenset(),
            requires_resident_description=event.requires_resident_description,
            vision_advisory=None,
            safety_guidance=_danger_guidance(
                " ".join(fact.value for fact in event.initial_facts if fact.key == "description")
            ),
        )
        if event.defer_analysis:
            return TransitionResult(state=next_state)

        effect = AnalyzeEvidence(
            effect_id=_effect_id(event.event_id, "analyze"),
            conversation_id=state.conversation_id,
            report_scope_id=event.report_scope_id,
            operation_id=event.operation_id,
            expected_state=WorkflowStatus.ANALYZING,
            created_at=event.created_at,
            media_ids=event.media_ids,
        )
        return TransitionResult(state=next_state, effects=(effect,))

    if isinstance(event, VisionWorkerResult):
        invalid = _validate_async_result(
            state,
            conversation_id=event.conversation_id,
            report_scope_id=event.report_scope_id,
            operation_id=event.operation_id,
            expected_state=event.expected_state,
        )
        if invalid:
            return _ignored(state, invalid)
        if any(item.media_id not in state.media_ids for item in event.photo_observations):
            return _ignored(state, "unknown media")
        classification = event.classification
        agency = event.recommended_agency if classification not in {None, "unknown"} else None
        reasoning_failed = (
            event.missing_information == "__reasoning_provider_unavailable__"
        )
        missing_information = (
            None
            if reasoning_failed or (
                _photo_placeholder_can_satisfy(event.missing_information, state)
                or _structured_fact_satisfies_missing_information(
                    event.missing_information,
                    state,
                )
            )
            else event.missing_information
        )
        # A provider outage is not resident-provided missing information. Keep
        # the report usable with its resident facts and whatever media evidence
        # was accepted; a later review/retry can add the advisory analysis.
        # Only actual ambiguity/contradiction should enter clarification.
        reviewing_submission = state.active_operation is not None and state.active_operation.review_for_submission
        if reviewing_submission:
            next_status = WorkflowStatus.FINAL_CONFIRMATION
            missing_information = None
        else:
            next_status = (
                WorkflowStatus.NEEDS_CLARIFICATION if missing_information else WorkflowStatus.READY_FOR_REVIEW
            )
        next_state = state.model_copy(
            update={
                "status": next_status,
                "submission_reviewed_media_ids": (
                    state.media_ids if reviewing_submission else state.submission_reviewed_media_ids
                ),
                "facts": state.facts + event.candidate_facts,
                "classification": classification,
                "recommended_agency": agency,
                "clarification_question": missing_information,
                "error_message": None,
                "safety_guidance": state.safety_guidance or event.safety_guidance,
                # Preserve accepted structured evidence only after the normal
                # conversation/scope/operation/state guards above.  It remains
                # advisory and is intentionally separate from report facts.
                "vision_advisory": VisionAdvisory(
                    photo_observations=event.photo_observations,
                    incident_type_signals=event.incident_type_signals,
                    image_quality=event.image_quality,
                    contradictions=event.contradictions,
                    uncertainty_reasons=event.uncertainty_reasons,
                    resident_reply=event.resident_reply,
                    provider_provenance=event.provider_provenance,
                    incident_assessment=event.incident_assessment,
                ),
                "active_operation": None,
                # The provider owns conversational wording. Workflow phase
                # templates remain UI status copy only when no model reply was
                # supplied.
                "help_response": event.resident_reply,
            }
        )
        return TransitionResult(state=next_state)

    if isinstance(event, ClarificationAnswered):
        if event.report_scope_id != state.report_scope_id:
            return _ignored(state, "wrong report scope")
        if state.status != WorkflowStatus.NEEDS_CLARIFICATION:
            return _ignored(state, "clarification is not expected")
        updated = state.model_copy(
            update={
                "status": WorkflowStatus.READY_FOR_REVIEW,
                "facts": _replace_fact(state.facts, event.fact),
                "clarification_question": None,
            }
        )
        if _requires_reassessment(
            event.fact,
            clarification_question=state.clarification_question,
        ):
            return _request_reassessment(
                updated,
                event_id=event.event_id,
                created_at=event.created_at,
            )
        return TransitionResult(state=updated)

    if isinstance(event, EditDraft):
        if event.report_scope_id != state.report_scope_id:
            return _ignored(state, "wrong report scope")
        validation_failure = (state.status == WorkflowStatus.RECOVERABLE_ERROR
            and state.receipt is None and submission_validation_error(state.facts) is not None)
        if state.status not in {WorkflowStatus.READY_FOR_REVIEW, WorkflowStatus.FINAL_CONFIRMATION} and not validation_failure:
            return _ignored(state, "draft editing requires review state")
        values = {"description": event.description.strip(),
            "location_address": event.location_address.strip(),
            "location_address_override": event.location_address.strip(),
            "latitude": str(event.latitude), "longitude": str(event.longitude),
            "incident_location_status": "confirmed", "occurred_at_text": event.occurred_at_text.strip()}
        if any(not value for value in values.values()):
            return _ignored(state, "draft fields must not be blank")
        facts = tuple(Fact(key=key, value=value, source_type="resident_editor",
            source_id=event.event_id, confirmation_state=FactProvenance.RESIDENT_CONFIRMED)
            for key, value in values.items())
        retained = tuple(f for f in state.facts if not (f.key == "media_urls"
            or f.key.startswith(MEDIA_FACT_PREFIXES)))
        media = tuple(f for f in event.evidence_facts if f.key == "media_urls"
            or f.key.startswith(MEDIA_FACT_PREFIXES))
        return TransitionResult(state=state.model_copy(update={
            "facts": retained + facts + media, "media_ids": tuple(dict.fromkeys(event.media_ids)),
            "status": WorkflowStatus.READY_FOR_REVIEW, "active_operation": None,
            "vision_advisory": None, "submission_reviewed_media_ids": (),
            "classification": None, "recommended_agency": None,
            "requires_resident_description": False, "resident_confirmed": False,
            "error_message": None,
            "help_response": "Draft updated. Review the details before sending.", "clarification_question": None,
        }))

    if isinstance(event, ApplyCorrection):
        if event.report_scope_id != state.report_scope_id:
            return _ignored(state, "wrong report scope")
        if state.status not in {
            WorkflowStatus.READY_FOR_REVIEW,
            WorkflowStatus.FINAL_CONFIRMATION,
        }:
            return _ignored(state, "corrections require review state")
        updated = state.model_copy(
            update={
                "facts": state.facts + (event.fact,),
                "clarification_question": None,
                "help_response": None,
                "status": (
                    WorkflowStatus.READY_FOR_REVIEW
                    if state.status == WorkflowStatus.FINAL_CONFIRMATION
                    else state.status
                ),
            }
        )
        if _requires_reassessment(event.fact):
            return _request_reassessment(
                updated,
                event_id=event.event_id,
                created_at=event.created_at,
            )
        return TransitionResult(state=updated)

    if isinstance(event, RequestFinalConfirmation):
        if event.report_scope_id != state.report_scope_id:
            return _ignored(state, "wrong report scope")
        if state.receipt is not None or (
            state.status not in {WorkflowStatus.READY_FOR_REVIEW, WorkflowStatus.RECOVERABLE_ERROR}
            and not (state.media_ids and state.status == WorkflowStatus.FINAL_CONFIRMATION)
        ):
            return _ignored(state, "report is not ready for confirmation")
        validation_error = submission_validation_error(state.facts)
        if validation_error:
            return TransitionResult(state=state.model_copy(update={
                "status": WorkflowStatus.READY_FOR_REVIEW,
                "help_response": validation_error,
                "resident_confirmed": False,
                "error_message": None,
            }))
        if next((f.value for f in reversed(state.facts) if f.key == "incident_location_status"), None) == "unconfirmed":
            return _ignored(state, "Confirm the incident pin in Edit details before sending.")
        if (
            state.requires_resident_description
            and not _has_resident_description(state)
            and not _has_photo_only_placeholder(state)
        ):
            return _ignored(state, "a resident description is required before confirmation")
        if state.media_ids and state.media_ids != state.submission_reviewed_media_ids:
            return _request_reassessment(
                state.model_copy(update={"status": WorkflowStatus.ANALYZING, "error_message": None}),
                event_id=event.event_id,
                created_at=event.created_at,
                review_for_submission=True,
            )
        if _assessment_requires_resident_input(state):
            return _ignored(state, "the latest assessment requires resident input")
        return TransitionResult(
            state=state.model_copy(
                update={
                    "status": WorkflowStatus.FINAL_CONFIRMATION,
                    "help_response": None,
                    "error_message": None,
                }
            )
        )

    if isinstance(event, ConfirmSubmission):
        if event.report_scope_id != state.report_scope_id:
            return _ignored(state, "wrong report scope")
        if state.status in {WorkflowStatus.FINAL_CONFIRMATION, WorkflowStatus.RECOVERABLE_ERROR} and state.receipt is None:
            validation_error = submission_validation_error(state.facts)
            if validation_error:
                return TransitionResult(state=state.model_copy(update={
                    "status": WorkflowStatus.READY_FOR_REVIEW, "help_response": validation_error,
                    "resident_confirmed": False, "active_operation": None, "error_message": None,
                }))
        if (
            state.status not in {WorkflowStatus.FINAL_CONFIRMATION, WorkflowStatus.RECOVERABLE_ERROR}
            or state.receipt is not None
        ):
            return _ignored(state, "explicit final confirmation is required")
        if next((f.value for f in reversed(state.facts) if f.key == "incident_location_status"), None) == "unconfirmed":
            return _ignored(state, "Confirm the incident pin before sending.")
        if (
            state.requires_resident_description
            and not _has_resident_description(state)
            and not _has_photo_only_placeholder(state)
        ):
            return _ignored(state, "a resident description is required before confirmation")
        if state.media_ids and state.media_ids != state.submission_reviewed_media_ids:
            return TransitionResult(state=state.model_copy(update={
                "status": WorkflowStatus.READY_FOR_REVIEW,
                "help_response": "Review the attached photos and videos before sending.",
                "error_message": None,
            }))
        if not event.accept_media_warning and media_review_warning(
            state.media_ids, state.vision_advisory, state.classification
        ):
            return _ignored(state, "the resident must acknowledge the media warning")
        if _assessment_requires_resident_input(state):
            return _ignored(state, "the latest assessment requires resident input")
        next_status = WorkflowStatus.SUBMITTING if event.online else WorkflowStatus.QUEUED_LOCALLY
        operation = Operation(operation_id=event.operation_id, expected_state=next_status)
        next_state = state.model_copy(
            update={
                "status": next_status,
                "resident_confirmed": True,
                "active_operation": operation,
                "help_response": None,
                "error_message": None,
            }
        )
        if not event.online:
            return TransitionResult(state=next_state)
        effect = SubmitReport(
            effect_id=_effect_id(event.event_id, "submit"),
            conversation_id=state.conversation_id,
            report_scope_id=event.report_scope_id,
            operation_id=event.operation_id,
            expected_state=WorkflowStatus.SUBMITTING,
            created_at=event.created_at,
            idempotency_key=state.idempotency_key or "",
            facts=state.facts,
            classification=state.classification,
        )
        return TransitionResult(state=next_state, effects=(effect,))

    if isinstance(event, ConnectivityRestored):
        if event.report_scope_id != state.report_scope_id:
            return _ignored(state, "wrong report scope")
        if state.status != WorkflowStatus.QUEUED_LOCALLY or not state.resident_confirmed:
            return _ignored(state, "no confirmed local report is queued")
        operation = Operation(
            operation_id=event.operation_id,
            expected_state=WorkflowStatus.SYNCING,
        )
        next_state = state.model_copy(
            update={"status": WorkflowStatus.SYNCING, "active_operation": operation}
        )
        effect = SubmitReport(
            effect_id=_effect_id(event.event_id, "sync"),
            conversation_id=state.conversation_id,
            report_scope_id=event.report_scope_id,
            operation_id=event.operation_id,
            expected_state=WorkflowStatus.SYNCING,
            created_at=event.created_at,
            idempotency_key=state.idempotency_key or "",
            facts=state.facts,
            classification=state.classification,
        )
        return TransitionResult(state=next_state, effects=(effect,))

    if isinstance(event, SubmissionAccepted):
        invalid = _validate_async_result(
            state,
            conversation_id=event.conversation_id,
            report_scope_id=event.report_scope_id,
            operation_id=event.operation_id,
            expected_state=event.expected_state,
        )
        if invalid:
            return _ignored(state, invalid)
        if event.idempotency_key != state.idempotency_key:
            return _ignored(state, "wrong idempotency key")
        return TransitionResult(
            state=state.model_copy(
                update={
                    "status": WorkflowStatus.SUBMITTED,
                    "receipt": event.receipt,
                    "active_operation": None,
                    "error_message": None,
                    "help_response": None,
                }
            )
        )

    if isinstance(event, SubmissionFailed):
        invalid = _validate_async_result(
            state,
            conversation_id=event.conversation_id,
            report_scope_id=event.report_scope_id,
            operation_id=event.operation_id,
            expected_state=event.expected_state,
        )
        if invalid:
            return _ignored(state, invalid)
        return TransitionResult(
            state=state.model_copy(
                update={
                    "status": WorkflowStatus.RECOVERABLE_ERROR,
                    "error_message": event.message,
                    "active_operation": None,
                }
            )
        )

    if isinstance(event, CancelOperation):
        if event.report_scope_id != state.report_scope_id:
            return _ignored(state, "wrong report scope")
        operation = state.active_operation
        if operation is None or operation.operation_id != event.operation_id:
            return _ignored(state, "operation is not active")
        return TransitionResult(
            state=state.model_copy(
                update={
                    "status": WorkflowStatus.CANCELLED,
                    "active_operation": None,
                    "cancelled_operation_ids": state.cancelled_operation_ids
                    | {event.operation_id},
                }
            )
        )

    if isinstance(event, CancelDraft):
        if event.report_scope_id != state.report_scope_id:
            return _ignored(state, "wrong report scope")
        if state.status not in {
            WorkflowStatus.NEEDS_CLARIFICATION,
            WorkflowStatus.READY_FOR_REVIEW,
            WorkflowStatus.FINAL_CONFIRMATION,
            WorkflowStatus.RECOVERABLE_ERROR,
        }:
            return _ignored(state, "draft is not cancellable")
        return TransitionResult(
            state=state.model_copy(
                update={"status": WorkflowStatus.CANCELLED, "active_operation": None}
            )
        )

    if isinstance(event, GeneralQuestion):
        if event.report_scope_id != state.report_scope_id:
            return _ignored(state, "wrong report scope")
        effect = AnswerGeneralQuestion(
            effect_id=_effect_id(event.event_id, "answer"),
            conversation_id=state.conversation_id,
            report_scope_id=event.report_scope_id,
            operation_id=event.operation_id,
            expected_state=state.status,
            created_at=event.created_at,
            question=event.question,
        )
        return TransitionResult(
            state=state.model_copy(
                update={
                    "pending_help_operation_ids": state.pending_help_operation_ids
                    | {event.operation_id}
                }
            ),
            effects=(effect,),
        )

    if isinstance(event, ReasoningWorkerResult):
        if event.report_scope_id != state.report_scope_id:
            return _ignored(state, "wrong report scope")
        if event.operation_id not in state.pending_help_operation_ids:
            return _ignored(state, "stale or superseded operation")
        if event.expected_state != state.status:
            return _ignored(state, "unexpected state")
        return TransitionResult(
            state=state.model_copy(
                update={
                    "help_response": event.response,
                    "pending_help_operation_ids": state.pending_help_operation_ids
                    - {event.operation_id},
                }
            )
        )

    if isinstance(event, ResidentTurn):
        if state.report_scope_id is None or event.report_scope_id != state.report_scope_id:
            return _ignored(state, "wrong report scope")
        if state.status not in {
            WorkflowStatus.NEEDS_CLARIFICATION,
            WorkflowStatus.READY_FOR_REVIEW,
            WorkflowStatus.FINAL_CONFIRMATION,
            WorkflowStatus.RECOVERABLE_ERROR,
            WorkflowStatus.SUBMITTED,
        }:
            return _ignored(state, "no active draft awaiting interpretation")

        # An explicit cancellation is an authority-boundary command. It must
        # not be mistaken for an answer to a pending clarification question or
        # depend on a provider being available. Submitted originals remain
        # immutable and are handled by the normal post-submission policy.
        if is_explicit_cancel_request(event.text):
            if state.status == WorkflowStatus.SUBMITTED:
                return TransitionResult(
                    state=state.model_copy(
                        update={
                            "help_response": (
                                "This report has already been sent and cannot be cancelled. "
                                "You can add a correction or check its status."
                            )
                        }
                    )
                )
            return TransitionResult(
                state=state.model_copy(
                    update={"status": WorkflowStatus.CANCELLED, "active_operation": None}
                )
            )

        if (
            state.status in {WorkflowStatus.READY_FOR_REVIEW, WorkflowStatus.FINAL_CONFIRMATION}
            and _is_location_confirmation(event.text)
            and not event.media_ids and not event.evidence_facts
            and _has_resident_location(state)
        ):
            return TransitionResult(state=state.model_copy(update={
                "help_response": "Using the location shown in your draft. If the barangay or street is missing, tap Edit address to add it.",
                "last_turn_intent": "answer_clarification",
                "last_turn_target": "active_draft",
            }))

        # A chat draft created with deferred analysis is a form-like editing
        # surface until the resident sends it. Store new resident text/media
        # directly and keep the draft ready; do not spend another model turn or
        # let an advisory result gate the explicit submission action.
        if (
            state.status
            in {WorkflowStatus.READY_FOR_REVIEW, WorkflowStatus.FINAL_CONFIRMATION}
            and state.vision_advisory is None
            and (not event.conversational_editing or not event.text.strip())
        ):
            incoming_facts = list(event.evidence_facts)
            has_incident_detail = bool(event.text.strip()) and not _is_location_confirmation(event.text)
            if has_incident_detail:
                incoming_facts.append(
                    Fact(
                        key="description",
                        value=_description_with_detail(state.facts, event.text),
                        source_type="resident_message",
                        source_id=event.operation_id,
                        confirmation_state=FactProvenance.RESIDENT_REPORTED,
                    )
                )

            if not incoming_facts and not event.media_ids:
                return _ignored(state, "draft update is empty")

            replace_description = has_incident_detail
            existing_facts = [
                fact
                for fact in state.facts
                if fact.key != "media_urls"
                and (fact.key != "description" or not replace_description)
            ]
            existing_media_urls: list[str] = []
            for fact in state.facts + tuple(incoming_facts):
                if fact.key == "media_urls" or fact.key.startswith("media_url:"):
                    for url in fact.value.split(","):
                        cleaned = url.strip()
                        if cleaned and cleaned not in existing_media_urls:
                            existing_media_urls.append(cleaned)
            merged_facts = existing_facts + [
                fact for fact in incoming_facts if fact.key != "media_urls"
            ]
            if existing_media_urls:
                merged_facts.append(
                    Fact(
                        key="media_urls",
                        value=",".join(existing_media_urls),
                        source_type="resident_media",
                        source_id=event.operation_id,
                        confirmation_state=FactProvenance.RESIDENT_REPORTED,
                    )
                )
            danger = _danger_guidance(event.text)
            return TransitionResult(
                state=state.model_copy(
                    update={
                        "facts": tuple(merged_facts),
                        "media_ids": tuple(dict.fromkeys((*state.media_ids, *event.media_ids))),
                        "status": WorkflowStatus.READY_FOR_REVIEW,
                        "help_response": "Added to your report draft. Review it before sending.",
                        "last_turn_intent": "report_detail",
                        "last_turn_target": "active_draft",
                        "safety_guidance": state.safety_guidance or danger,
                        "requires_resident_description": False
                        if has_incident_detail
                        else state.requires_resident_description,
                    }
                )
            )

        interpretation_operation = Operation(
            operation_id=event.operation_id,
            expected_state=state.status,
        )
        # A follow-up photo must reach the interpretation boundary.  Keep it on
        # an active draft only after the interpretation authorizes that target;
        # an ambiguous/new-incident result must not attach it to this scope.
        media_ids = tuple(dict.fromkeys((*state.media_ids, *event.media_ids)))
        effect = InterpretTurn(
            effect_id=_effect_id(event.event_id, "interpret"),
            conversation_id=state.conversation_id,
            report_scope_id=event.report_scope_id,
            operation_id=event.operation_id,
            expected_state=state.status,
            created_at=event.created_at,
            text=event.text,
            evidence_facts=event.evidence_facts,
            facts=state.facts,
            media_ids=media_ids,
            clarification_question=state.clarification_question,
        )
        updates = {"active_operation": interpretation_operation}
        danger = _danger_guidance(event.text)
        if danger:
            updates["safety_guidance"] = danger
        return TransitionResult(
            state=state.model_copy(update=updates),
            effects=(effect,),
        )

    if isinstance(event, TurnInterpreted):
        invalid = _validate_async_result(
            state,
            conversation_id=event.conversation_id,
            report_scope_id=event.report_scope_id,
            operation_id=event.operation_id,
            expected_state=event.expected_state,
        )
        if invalid:
            return _ignored(state, invalid)
        intent = event.intent
        status = state.status

        # Every branch clears the interpretation operation. Only the deterministic
        # policy below may change status or facts; the model never does directly.
        base = {
            "active_operation": None,
            "help_response": event.answer,
            "last_turn_intent": event.intent,
            "last_turn_target": event.target,
        }
        if (
            event.media_ids
            and event.target == "active_draft"
            and intent in {"report_detail", "answer_clarification", "request_review", "decline_review"}
        ):
            base["media_ids"] = tuple(dict.fromkeys((*state.media_ids, *event.media_ids)))
        if event.safety_guidance and not state.safety_guidance:
            base["safety_guidance"] = event.safety_guidance
        if event.resident_text and _contradicts_fire_classification(event.resident_text):
            # Resident-confirmed context cannot be overwritten by a stale vision
            # label. Clear the advisory classification/agency so review shows an
            # unresolved context rather than presenting "fire" as fact; the
            # original candidate and all resident text remain in fact history.
            base["classification"] = None
            base["recommended_agency"] = None

        if intent == "status_lookup" and event.target not in {
            "previous_report",
            "selected_reference",
        }:
            # Mimo already supplied the conversational response. The
            # coordinator only withholds a status tool action without a target.
            return TransitionResult(state=state.model_copy(update=base))

        if intent in {"general_question", "status_lookup"}:
            # A question never mutates the report. The answer is advisory only.
            return TransitionResult(state=state.model_copy(update=base))

        if intent == "unsure":
            if event.missing_facts and not event.clarification_question:
                base["status"] = WorkflowStatus.RECOVERABLE_ERROR
                base["error_message"] = "reasoning response unavailable"
                base["clarification_question"] = None
                return TransitionResult(state=state.model_copy(update=base))
            if status == WorkflowStatus.NEEDS_CLARIFICATION:
                base["clarification_question"] = (
                    event.clarification_question
                    or state.clarification_question
                )
            return TransitionResult(state=state.model_copy(update=base))

        if intent == "confirm_send":
            # Hard invariant: the model can never confirm submission on the
            # resident's behalf. The coordinator holds the report in place and
            # tells the resident to use the explicit Send control. The model's
            # own wording is never echoed here because a model that claims "I
            # will submit this now" must not be repeated as if it happened.
            base["help_response"] = (
                "I cannot send this on my own. Tap Send on the report card to confirm."
            )
            return TransitionResult(state=state.model_copy(update=base))

        if intent in {"append_evidence", "append_correction"} and event.target not in {
            "previous_report",
            "selected_reference",
        }:
            base["help_response"] = (
                event.answer
                or "That can only be added to an earlier submitted report."
            )
            return TransitionResult(state=state.model_copy(update=base))

        if status == WorkflowStatus.SUBMITTED and intent in {
            "append_evidence", "append_correction", "report_detail", "answer_clarification",
        }:
            # A submitted original is immutable. The post-submission append
            # boundary is explicit and append-only; the client may now present
            # the coordinator-approved evidence/correction action without
            # reopening or rewriting the submitted draft.
            if intent in {"append_evidence", "append_correction"}:
                base["help_response"] = (
                    event.answer
                    or "Add evidence to your submitted report, or check its status."
                )
            return TransitionResult(state=state.model_copy(update=base))

        if intent in {"new_report", "cancel"}:
            if intent == "new_report" and event.target != "new_incident":
                return TransitionResult(state=state.model_copy(update=base))
            # No scope is created and no live operation is cancelled from the
            # model's word alone. The resident uses the explicit new-report and
            # cancel controls, which keep ownership and idempotency server-side.
            return TransitionResult(state=state.model_copy(update=base))

        if intent in {"report_detail", "answer_clarification", "request_review", "decline_review"} and event.target != "active_draft":
            base["help_response"] = (
                event.answer or "That update can only apply to the current report."
            )
            return TransitionResult(state=state.model_copy(update=base))

        # The remaining intents may apply resident-facing fact patches. They are
        # appended with their candidate provenance so the runner's projection
        # keeps the latest resident value, never a model-invented authority.
        patches = event.fact_patches
        # Interpreted locations need resident map confirmation. Never promote
        # model-generated GPS into a dispatch destination.
        location_patch = next((f for f in reversed(patches) if f.key in {"location_address", "location_address_override", "address"}), None)
        patches = tuple(f for f in patches if f.key not in {"latitude", "longitude"})
        if location_patch and event.target == "active_draft":
            patches += tuple(location_patch.model_copy(update={"key": key, "value": value})
                for key, value in {"location_address_override": location_patch.value,
                    "incident_location_status": "unconfirmed"}.items())
        if (
            intent == "report_detail" and event.resident_text
            and _has_resident_description(state)
            and not state.requires_resident_description
            and not _is_location_confirmation(event.resident_text)
            and not any(fact.key in {"location_address", "location_address_override", "latitude", "longitude", "occurred_at_text", "description_correction", "reporter_name", "reporter_age", "reporter_phone"} for fact in patches)
        ):
            # Preserve the original account while recording this accepted detail.
            detail_fact = Fact(
                key="description", value=_description_with_detail(state.facts, event.resident_text),
                source_type="resident_message", source_id=event.operation_id,
                confirmation_state=FactProvenance.RESIDENT_REPORTED,
            )
        else:
            detail_fact = None
        if (
            intent in {"report_detail", "answer_clarification", "decline_review"}
            and _has_resident_description(state)
            and not state.requires_resident_description
        ):
            # A conversational follow-up is not, by itself, a correction to an
            # already supplied incident description. Keep the old description;
            # explicitly keyed corrections use ApplyCorrection instead.
            patches = tuple(fact for fact in patches if fact.key != "description")
        if event.resident_text and event.resident_text.strip() and intent in {
            "report_detail",
            "answer_clarification",
            "decline_review",
        }:
            # The model may identify which resident-owned field the message
            # updates, but it cannot promote arbitrary keys or authority. Only
            # the small editable fact set receives resident provenance; agency,
            # classification, assignment, and status remain advisory/candidate.
            patches = tuple(
                fact.model_copy(
                    update={
                        "source_type": "resident_message",
                        "source_id": event.operation_id,
                        "confirmation_state": FactProvenance.RESIDENT_REPORTED,
                    }
                )
                if fact.key in _RESIDENT_EDITABLE_FACT_KEYS or fact.key in {"location_address_override", "incident_location_status"} else fact
                for fact in patches
            )
        if event.resident_text and event.resident_text.strip() and intent == "report_detail":
            patches = tuple(
                fact.model_copy(update={"value": event.resident_text.strip()})
                if fact.key == "description" else fact
                for fact in patches
            )
        if state.requires_resident_description and intent == "report_detail":
            # The model only identifies that the resident supplied a description;
            # the coordinator records that accepted resident message as the
            # replacement for the neutral photo placeholder. The value comes
            # from the raw resident turn carried by the runner, never from a
            # model-generated rewrite.
            patches = tuple(
                fact.model_copy(
                    update={
                        "value": (event.resident_text or fact.value).strip(),
                        "source_type": "resident_message",
                        "source_id": event.operation_id,
                        "confirmation_state": FactProvenance.RESIDENT_REPORTED,
                    }
                )
                if fact.key == "description" else fact
                for fact in patches
            )
        correction = next((f for f in patches if f.key == "description_correction"), None)
        if correction and event.resident_text:
            patches = tuple(f for f in patches if f.key not in {"description", "description_correction"}) + (
                Fact(key="description", value=event.resident_text.strip(), source_type="resident_message",
                    source_id=event.operation_id, confirmation_state=FactProvenance.RESIDENT_REPORTED),)
        if detail_fact is not None:
            patches = tuple(fact for fact in patches if fact.key != "description") + (detail_fact,)
        media_facts = tuple(f for f in event.evidence_facts if f.key != "media_urls")
        facts = state.facts + media_facts + patches
        urls = tuple(dict.fromkeys(f.value for f in facts if f.key.startswith("media_url:")))
        if urls:
            facts += (Fact(key="media_urls", value=",".join(urls), source_type="resident_media",
                source_id=event.operation_id, confirmation_state=FactProvenance.RESIDENT_REPORTED),)
        accepted_description = any(
            fact.key == "description"
            and fact.confirmation_state == FactProvenance.RESIDENT_REPORTED
            for fact in patches
        )
        if accepted_description:
            base["requires_resident_description"] = False

        if intent in {"answer_clarification", "report_detail"}:
            if status == WorkflowStatus.NEEDS_CLARIFICATION:
                base["clarification_question"] = None
                if event.missing_facts:
                    if event.clarification_question:
                        base["status"] = WorkflowStatus.NEEDS_CLARIFICATION
                        base["clarification_question"] = event.clarification_question
                    else:
                        base["status"] = WorkflowStatus.RECOVERABLE_ERROR
                        base["error_message"] = "reasoning response unavailable"
                elif not state.requires_resident_description or _has_resident_description(facts):
                    base["status"] = WorkflowStatus.READY_FOR_REVIEW
            base["facts"] = facts
            if intent == "report_detail" and status == WorkflowStatus.FINAL_CONFIRMATION:
                base["status"] = WorkflowStatus.READY_FOR_REVIEW
            updated = state.model_copy(update=base)
            if state.vision_advisory is None:
                return TransitionResult(state=updated)
            return _request_reassessment(
                updated,
                event_id=event.event_id,
                created_at=event.created_at,
                media_ids=updated.media_ids,
            )

        if intent == "request_review":
            base["facts"] = facts
            if status == WorkflowStatus.READY_FOR_REVIEW:
                if state.requires_resident_description and not _has_resident_description(facts):
                    base["help_response"] = event.answer
                else:
                    base["status"] = WorkflowStatus.FINAL_CONFIRMATION
            return TransitionResult(state=state.model_copy(update=base))

        if intent == "decline_review":
            base["facts"] = facts
            if status == WorkflowStatus.FINAL_CONFIRMATION:
                base["status"] = WorkflowStatus.READY_FOR_REVIEW
            updated = state.model_copy(update=base)
            return _request_reassessment(
                updated,
                event_id=event.event_id,
                created_at=event.created_at,
                media_ids=updated.media_ids,
            )

        return TransitionResult(state=state.model_copy(update=base))

    return _ignored(state, "unsupported event")
