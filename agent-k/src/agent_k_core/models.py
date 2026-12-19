"""Typed public contracts for the pure Agent K coordinator."""

from __future__ import annotations

from datetime import datetime
from enum import Enum
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator


class ContractModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)


NonEmptyStr = Annotated[str, Field(min_length=1)]


class WorkflowStatus(str, Enum):
    IDLE = "idle"
    ANALYZING = "analyzing"
    NEEDS_CLARIFICATION = "needs_clarification"
    READY_FOR_REVIEW = "ready_for_review"
    FINAL_CONFIRMATION = "final_confirmation"
    SUBMITTING = "submitting"
    QUEUED_LOCALLY = "queued_locally"
    SYNCING = "syncing"
    SUBMITTED = "submitted"
    CANCELLED = "cancelled"
    RECOVERABLE_ERROR = "recoverable_error"


class FactProvenance(str, Enum):
    CANDIDATE_OBSERVATION = "candidate_observation"
    RESIDENT_REPORTED = "resident_reported"
    RESIDENT_CONFIRMED = "resident_confirmed"
    DETERMINISTICALLY_VERIFIED = "deterministically_verified"
    AUTHORITATIVE = "authoritative"


class ConfidenceBand(str, Enum):
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"


class VisionImageQuality(str, Enum):
    """The worker's advisory assessment of whether an image is usable."""

    CLEAR = "clear"
    UNCLEAR = "unclear"
    UNSUPPORTED = "unsupported"
    UNKNOWN = "unknown"


class Fact(ContractModel):
    key: NonEmptyStr
    value: NonEmptyStr
    source_type: NonEmptyStr
    source_id: NonEmptyStr
    confirmation_state: FactProvenance
    confidence_band: ConfidenceBand | None = None


class IncidentTypeSignal(ContractModel):
    """One untrusted incident-type signal from a vision provider."""

    incident_type: str | None = None
    confidence: float = Field(ge=0.0, le=1.0)
    source: NonEmptyStr
    uncertain: bool = False


class VisionContradiction(ContractModel):
    """Evidence items the worker says do not agree; never a resolution."""

    description: NonEmptyStr
    items: tuple[NonEmptyStr, ...] = ()


class VisionUncertaintyReason(ContractModel):
    """A typed, advisory reason an observation could not be relied on."""

    code: NonEmptyStr
    reason: NonEmptyStr


class ProviderProvenance(ContractModel):
    """Provider execution metadata retained for audit, not resident copy."""

    provider: NonEmptyStr
    model: NonEmptyStr
    source_version: NonEmptyStr | None = None
    latency_ms: int | None = Field(default=None, ge=0)
    retry_count: int = Field(default=0, ge=0)
    validation_errors: tuple[NonEmptyStr, ...] = ()
    notes: tuple[NonEmptyStr, ...] = ()


class AssessmentReason(ContractModel):
    conclusion: NonEmptyStr
    evidence: tuple[NonEmptyStr, ...] = ()
    explanation: NonEmptyStr


VerificationFlagCode = Literal[
    "reported_location_far_from_device",
    "photo_timestamp_inconsistent",
    "gallery_photo_needs_verification",
    "daylight_photo_at_night",
    "night_photo_during_day",
    "photos_may_show_unrelated_locations",
    "description_may_conflict_with_photo",
    "description_may_conflict_with_reported_location",
    "photo_shows_media_playback",
    "photo_may_show_staged_scene",
    "photo_may_be_synthetic",
    "photo_has_limited_scene_context",
    "weather_inconsistent_with_flood",
    "uncorroborated_earthquake_report",
    "image_may_be_reused",
    "reports_may_be_duplicates",
    "resident_correction_supersedes_fact",
]


class VerificationFlag(ContractModel):
    """Advisory consistency concern; never an accusation or fraud finding."""

    code: VerificationFlagCode
    message: NonEmptyStr
    evidence: tuple[NonEmptyStr, ...] = ()
    confidence: Literal["low", "medium", "high"] = "medium"


from .response_requirements import ResponseRequirementsAssessment


class IncidentAssessment(ContractModel):
    """Non-authoritative contextual reasoning retained with vision evidence."""

    accepted: bool
    overview: NonEmptyStr
    likely_incident_type: Literal[
        "fire",
        "flood",
        "water_rescue",
        "drowning",
        "maritime_incident",
        "emergency_transport",
        "special_emergency",
        "public_safety",
        "geohazard_or_structural_damage",
        "medical_emergency",
        "obstruction_or_utility_hazard",
        "road_crash",
        "normal_or_non_emergency",
        "unknown",
    ] | None = None
    # Advisory model proposal; never an assignment or database mutation.
    recommended_agency: Literal["pnp", "bfp", "mdrrmo"] | None = None
    required_capabilities: tuple[NonEmptyStr, ...] = ()
    alternative_interpretations: tuple[NonEmptyStr, ...] = ()
    emergency_state: Literal[
        "visible_emergency",
        "possible_emergency",
        "unclear_evidence",
        "normal_non_emergency",
    ]
    severity: int = Field(ge=0, le=5)
    urgency: Literal["unknown", "routine", "soon", "urgent", "immediate"]
    confidence: Literal["low", "medium", "high"]
    people_potentially_affected: tuple[NonEmptyStr, ...] = ()
    visible_hazards: tuple[NonEmptyStr, ...] = ()
    supporting_context: tuple[NonEmptyStr, ...] = ()
    contradictions: tuple[VisionContradiction, ...] = ()
    missing_information: tuple[NonEmptyStr, ...] = ()
    questions_to_improve_confidence: tuple[NonEmptyStr, ...] = ()
    recommended_admin_actions: tuple[NonEmptyStr, ...] = ()
    responder_considerations: tuple[NonEmptyStr, ...] = ()
    verification_flags: tuple[VerificationFlag, ...] = ()
    reasoning: tuple[AssessmentReason, ...] = ()
    uncertainty_reasons: tuple[VisionUncertaintyReason, ...] = ()
    provider: ProviderProvenance | None = None
    response_requirements: ResponseRequirementsAssessment | None = None


class VisionPhotoObservation(ContractModel):
    """Advisory evidence for one requested photo, tied to its media ID.

    This is deliberately a data-only record. It cannot select an agency,
    mutate a report, or promote candidate observations to resident facts.
    """

    media_id: NonEmptyStr
    accepted: bool
    grounded_description: str | None = None
    candidate_facts: tuple[Fact, ...] = ()
    incident_type_signals: tuple[IncidentTypeSignal, ...] = ()
    image_quality: VisionImageQuality = VisionImageQuality.UNKNOWN
    contradictions: tuple[VisionContradiction, ...] = ()
    uncertainty_reasons: tuple[VisionUncertaintyReason, ...] = ()
    # Multiple providers may contribute to one consolidated photo record. The
    # singular field remains only for compatibility with earlier callers.
    provider_provenance: tuple[ProviderProvenance, ...] = ()
    provider: ProviderProvenance | None = None

    @model_validator(mode="after")
    def validate_candidate_provenance(self) -> "VisionPhotoObservation":
        if any(
            fact.confirmation_state != FactProvenance.CANDIDATE_OBSERVATION
            for fact in self.candidate_facts
        ):
            raise ValueError("vision photo observations may contain candidate observations only")
        return self


class VisionAdvisory(ContractModel):
    """Complete non-authoritative vision evidence retained by the coordinator.

    The boundary keeps evidence separate from workflow facts so clients can
    explain an assessment without treating it as resident-confirmed or
    authoritative data. Provider provenance is structured metadata and must
    not be copied into resident-facing text.
    """

    photo_observations: tuple[VisionPhotoObservation, ...] = ()
    incident_type_signals: tuple[IncidentTypeSignal, ...] = ()
    image_quality: VisionImageQuality = VisionImageQuality.UNKNOWN
    contradictions: tuple[VisionContradiction, ...] = ()
    uncertainty_reasons: tuple[VisionUncertaintyReason, ...] = ()
    resident_reply: str | None = None
    provider_provenance: tuple[ProviderProvenance, ...] = ()
    incident_assessment: IncidentAssessment | None = None

    @model_validator(mode="after")
    def validate_one_record_per_photo(self) -> "VisionAdvisory":
        if len({item.media_id for item in self.photo_observations}) != len(self.photo_observations):
            raise ValueError("vision advisory must contain one observation per media id")
        return self


class Operation(ContractModel):
    operation_id: NonEmptyStr
    expected_state: WorkflowStatus
    cancelled: bool = False
    review_for_submission: bool = False


class Receipt(ContractModel):
    incident_id: NonEmptyStr
    reference: NonEmptyStr
    accepted_at: datetime


class CoordinatorState(ContractModel):
    conversation_id: NonEmptyStr
    status: WorkflowStatus = WorkflowStatus.IDLE
    report_scope_id: NonEmptyStr | None = None
    idempotency_key: NonEmptyStr | None = None
    media_ids: tuple[NonEmptyStr, ...] = ()
    facts: tuple[Fact, ...] = ()
    classification: str | None = None
    recommended_agency: str | None = None
    clarification_question: str | None = None
    safety_guidance: str | None = None
    active_operation: Operation | None = None
    pending_help_operation_ids: frozenset[str] = frozenset()
    cancelled_operation_ids: frozenset[str] = frozenset()
    receipt: Receipt | None = None
    help_response: str | None = None
    resident_confirmed: bool = False
    error_message: str | None = None
    requires_resident_description: bool = False
    # The latest accepted vision-worker snapshot is untrusted advisory evidence.
    # It is reset with every new report and never changes fact provenance.
    vision_advisory: VisionAdvisory | None = None
    submission_reviewed_media_ids: tuple[NonEmptyStr, ...] = ()
    # Last model-first turn classification, retained as advisory metadata so
    # the resident client can route status/append follow-up UI without giving
    # the model direct mutation authority.
    last_turn_intent: str | None = None
    last_turn_target: str | None = None

    @model_validator(mode="after")
    def validate_report_identity(self) -> "CoordinatorState":
        has_scope = self.report_scope_id is not None
        has_key = self.idempotency_key is not None
        if has_scope != has_key:
            raise ValueError("report scope and idempotency key must be present together")
        if self.status == WorkflowStatus.SUBMITTED and self.receipt is None:
            raise ValueError("submitted state requires an authoritative receipt")
        return self


class EventBase(ContractModel):
    event_id: NonEmptyStr
    conversation_id: NonEmptyStr
    created_at: datetime


class StartReport(EventBase):
    kind: Literal["start_report"] = "start_report"
    report_scope_id: NonEmptyStr
    idempotency_key: NonEmptyStr
    operation_id: NonEmptyStr
    media_ids: tuple[NonEmptyStr, ...] = ()
    initial_facts: tuple[Fact, ...] = ()
    requires_resident_description: bool = False
    # Resident-app chat drafts can be submitted before advisory analysis. The
    # post-submission API job analyzes the canonical incident asynchronously.
    defer_analysis: bool = False


class VisionWorkerResult(EventBase):
    kind: Literal["vision_worker_result"] = "vision_worker_result"
    report_scope_id: NonEmptyStr
    operation_id: NonEmptyStr
    expected_state: WorkflowStatus
    candidate_facts: tuple[Fact, ...] = ()
    classification: str | None = None
    recommended_agency: str | None = None
    missing_information: str | None = None
    safety_guidance: str | None = None
    photo_observations: tuple[VisionPhotoObservation, ...] = ()
    incident_type_signals: tuple[IncidentTypeSignal, ...] = ()
    image_quality: VisionImageQuality = VisionImageQuality.UNKNOWN
    contradictions: tuple[VisionContradiction, ...] = ()
    uncertainty_reasons: tuple[VisionUncertaintyReason, ...] = ()
    resident_reply: str | None = None
    provider_provenance: tuple[ProviderProvenance, ...] = ()
    incident_assessment: IncidentAssessment | None = None

    @model_validator(mode="after")
    def validate_candidate_provenance(self) -> "VisionWorkerResult":
        if any(
            fact.confirmation_state != FactProvenance.CANDIDATE_OBSERVATION
            for fact in self.candidate_facts
        ):
            raise ValueError("vision workers may return candidate observations only")
        if any(
            fact.confirmation_state != FactProvenance.CANDIDATE_OBSERVATION
            for observation in self.photo_observations
            for fact in observation.candidate_facts
        ):
            raise ValueError("vision photo observations may contain candidate observations only")
        if len({item.media_id for item in self.photo_observations}) != len(self.photo_observations):
            raise ValueError("vision workers may return one observation per media id")
        return self


class ClarificationAnswered(EventBase):
    kind: Literal["clarification_answered"] = "clarification_answered"
    report_scope_id: NonEmptyStr
    fact: Fact


class ApplyCorrection(EventBase):
    kind: Literal["apply_correction"] = "apply_correction"
    report_scope_id: NonEmptyStr
    fact: Fact


class EditDraft(EventBase):
    kind: Literal["edit_draft"] = "edit_draft"
    report_scope_id: NonEmptyStr
    description: str = Field(min_length=1, max_length=4000)
    location_address: str = Field(min_length=1, max_length=500)
    latitude: float = Field(ge=-90, le=90, allow_inf_nan=False)
    longitude: float = Field(ge=-180, le=180, allow_inf_nan=False)
    occurred_at_text: str = Field(default="Not specified", min_length=1, max_length=300)
    media_ids: tuple[NonEmptyStr, ...] = ()
    evidence_facts: tuple[Fact, ...] = ()


class RequestFinalConfirmation(EventBase):
    kind: Literal["request_final_confirmation"] = "request_final_confirmation"
    report_scope_id: NonEmptyStr
    review_media: bool = False


class ConfirmSubmission(EventBase):
    kind: Literal["confirm_submission"] = "confirm_submission"
    report_scope_id: NonEmptyStr
    operation_id: NonEmptyStr
    online: bool
    accept_media_warning: bool = False


class ConnectivityRestored(EventBase):
    kind: Literal["connectivity_restored"] = "connectivity_restored"
    report_scope_id: NonEmptyStr
    operation_id: NonEmptyStr


class SubmissionAccepted(EventBase):
    kind: Literal["submission_accepted"] = "submission_accepted"
    report_scope_id: NonEmptyStr
    operation_id: NonEmptyStr
    expected_state: WorkflowStatus
    idempotency_key: NonEmptyStr
    receipt: Receipt


class SubmissionFailed(EventBase):
    kind: Literal["submission_failed"] = "submission_failed"
    report_scope_id: NonEmptyStr
    operation_id: NonEmptyStr
    expected_state: WorkflowStatus
    message: str


class CancelOperation(EventBase):
    kind: Literal["cancel_operation"] = "cancel_operation"
    report_scope_id: NonEmptyStr
    operation_id: NonEmptyStr


class CancelDraft(EventBase):
    """Explicitly abandon a settled draft, distinct from cancelling async work."""

    kind: Literal["cancel_draft"] = "cancel_draft"
    report_scope_id: NonEmptyStr


class GeneralQuestion(EventBase):
    kind: Literal["general_question"] = "general_question"
    question: str
    report_scope_id: NonEmptyStr
    operation_id: NonEmptyStr


class ReasoningWorkerResult(EventBase):
    kind: Literal["reasoning_worker_result"] = "reasoning_worker_result"
    report_scope_id: NonEmptyStr
    operation_id: NonEmptyStr
    expected_state: WorkflowStatus
    response: str


# ---------------------------------------------------------------------------
# Model-first resident turn interpretation
# ---------------------------------------------------------------------------
#
# The coordinator can no longer assume the client resolved a free-typed message
# into the exact typed event before it is sent. A ``ResidentTurn`` carries the
# resident's raw message to the coordinator, which asks the reasoning worker to
# interpret it FIRST and then applies deterministic policy on the result. This
# keeps a message in a phase the old client rejected from being silently dropped
# (``not_accepted``), while the hard invariants (explicit confirmation,
# ownership, idempotency, no post-submission mutation) stay in the coordinator.
#
# The model's ``turn_intent`` is a *recommendation*. The coordinator's policy
# (`transition.py`) never lets the model submit, create a scope, cancel a live
# operation, or mutate a submitted report on its own authority.

TurnIntent = Literal[
    "report_detail",        # resident supplies/updates a report detail
    "append_evidence",      # resident reports a post-submission development
    "append_correction",    # resident corrects a submitted report
    "answer_clarification",# resident answers a coordinator clarification
    "general_question",    # a question that does not modify the report
    "status_lookup",       # resident asks about an earlier report's status
    "request_review",      # resident wants to proceed to the review step
    "decline_review",      # resident wants to revisit the draft before sending
    "confirm_send",        # resident says "send it" (must stay explicit, not model-driven)
    "new_report",          # resident signals a different/new incident
    "cancel",              # resident wants to abandon this report
    "unsure",              # the model could not interpret the turn
]

# A model recommendation must identify the conversational object it refers to.
# ``ambiguous`` is intentionally a valid value: the coordinator can ask a
# boundary question instead of guessing which report a message belongs to.
TurnTarget = Literal[
    "active_draft",
    "previous_report",
    "selected_reference",
    "new_incident",
    "ambiguous",
    "none",
]


class ResidentTurn(EventBase):
    """A free-typed resident message sent for interpretation, not pre-typed.

    Accepted while a report scope is active. The coordinator interprets it with
    the reasoning worker before applying deterministic policy.
    """

    kind: Literal["resident_turn"] = "resident_turn"
    report_scope_id: NonEmptyStr
    operation_id: NonEmptyStr
    text: str = ""
    # Follow-up media is resident-supplied evidence, not model output.  The
    # transport records the accompanying URL facts outside the pure core; the
    # core retains only these opaque, scope-bound identifiers.
    media_ids: tuple[NonEmptyStr, ...] = ()
    evidence_facts: tuple[Fact, ...] = ()
    conversational_editing: bool = False


class TurnInterpreted(EventBase):
    """Worker feedback carrying the model's interpretation for policy dispatch.

    ``fact_patches`` are candidate observations (never resident-confirmed). The
    coordinator decides what to apply and keeps provenance distinct.
    """

    kind: Literal["turn_interpreted"] = "turn_interpreted"
    report_scope_id: NonEmptyStr
    operation_id: NonEmptyStr
    expected_state: WorkflowStatus
    intent: TurnIntent
    target: TurnTarget = "ambiguous"
    # The runner copies the raw resident text onto the advisory result. It is
    # never supplied by the model and lets policy preserve resident provenance
    # when a natural-language draft correction replaces a photo placeholder.
    resident_text: str | None = None
    # Follow-up media is held outside coordinator state until this interpretation
    # is authorized for the active draft target.
    media_ids: tuple[NonEmptyStr, ...] = ()
    evidence_facts: tuple[Fact, ...] = ()
    fact_patches: tuple[Fact, ...] = ()
    answer: str | None = None
    clarification_question: str | None = None
    safety_guidance: str | None = None
    missing_facts: tuple[str, ...] = ()

    @model_validator(mode="after")
    def validate_candidate_provenance(self) -> "TurnInterpreted":
        if any(
            fact.confirmation_state != FactProvenance.CANDIDATE_OBSERVATION
            for fact in self.fact_patches
        ):
            raise ValueError("interpretation fact patches may be candidate observations only")
        return self


Event = Annotated[
    StartReport
    | VisionWorkerResult
    | ClarificationAnswered
    | ApplyCorrection
    | EditDraft
    | RequestFinalConfirmation
    | ConfirmSubmission
    | ConnectivityRestored
    | SubmissionAccepted
    | SubmissionFailed
    | CancelOperation
    | CancelDraft
    | GeneralQuestion
    | ReasoningWorkerResult
    | ResidentTurn
    | TurnInterpreted,
    Field(discriminator="kind"),
]
EVENT_ADAPTER = TypeAdapter(Event)


class EffectBase(ContractModel):
    effect_id: NonEmptyStr
    conversation_id: NonEmptyStr
    report_scope_id: NonEmptyStr
    operation_id: NonEmptyStr
    expected_state: WorkflowStatus
    created_at: datetime


class AnalyzeEvidence(EffectBase):
    kind: Literal["analyze_evidence"] = "analyze_evidence"
    media_ids: tuple[str, ...]


class AnswerGeneralQuestion(EffectBase):
    kind: Literal["answer_general_question"] = "answer_general_question"
    question: str


class SubmitReport(EffectBase):
    kind: Literal["submit_report"] = "submit_report"
    idempotency_key: NonEmptyStr
    facts: tuple[Fact, ...]
    classification: str | None = None


class InterpretTurn(EffectBase):
    evidence_facts: tuple[Fact, ...] = ()
    kind: Literal["interpret_turn"] = "interpret_turn"
    text: str
    facts: tuple[Fact, ...] = ()
    media_ids: tuple[NonEmptyStr, ...] = ()
    clarification_question: str | None = None


Effect = Annotated[
    AnalyzeEvidence | AnswerGeneralQuestion | SubmitReport | InterpretTurn,
    Field(discriminator="kind"),
]
EFFECT_ADAPTER = TypeAdapter(Effect)


class TransitionResult(ContractModel):
    state: CoordinatorState
    effects: tuple[Effect, ...] = ()
    ignored: bool = False
    reason: str | None = None




