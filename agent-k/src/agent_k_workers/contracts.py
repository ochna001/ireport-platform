"""Typed Phase 2 worker contracts, outside the pure Phase 1 core.

Worker results are typed, untrusted recommendations. They never contain
executable effects, SQL, database IDs supplied by the model, authoritative
statuses, or assignment commands.
"""

from __future__ import annotations

import os
import json
import re
from datetime import datetime
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator
from agent_k_core.media_provenance import GalleryUploadReason, PhotoSource
from agent_k_core.models import VerificationFlagCode


class WorkerContract(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)


NonEmptyStr = Annotated[str, Field(min_length=1)]


class WorkerSettings(WorkerContract):
    """Provider and artifact configuration injected into the adapters.

    The pure transition core never reads environment variables. This object is
    built once and passed into each adapter. ``from_env`` exists only for
    opt-in live smoke tests.
    """

    schema_version: Literal["1.0"] = "1.0"

    mimo_endpoint: NonEmptyStr = "https://opencode.ai/zen/v1/chat/completions"
    mimo_model: NonEmptyStr = "mimo-v2.5-free"
    mimo_api_key: str = ""
    mimo_api_key_backup: str = ""
    # The configured free Mimo endpoint commonly takes around 50 seconds for a
    # structured answer during local capstone testing. Give one call enough time
    # to finish, but do not automatically repeat another long request; the UI can
    # offer an explicit retry.
    reasoning_timeout_seconds: int = 90
    reasoning_max_retries: int = 0
    reasoning_retry_delay_seconds: float = 0.5
    reasoning_max_text_chars: int = 20000

    gemini_base_url: NonEmptyStr = "https://generativelanguage.googleapis.com"
    gemini_model: NonEmptyStr = "gemini-3.5-flash-lite"
    # Text interpretation uses a separate high-throughput GA model so a busy
    # vision/preview quota does not make resident chat unusable.
    gemini_reasoning_model: NonEmptyStr = "gemini-3.5-flash-lite"
    gemini_fallback_models: tuple[NonEmptyStr, ...] = ()
    gemini_api_key: str = ""
    gemini_api_key_backup: str = ""
    gemini_timeout_seconds: int = 60
    gemini_max_retries: int = 2
    gemini_retry_delay_seconds: float = 1.0
    gemini_max_media: int = 4
    media_max_download_bytes: int = 10 * 1024 * 1024
    media_allowed_hosts: tuple[NonEmptyStr, ...] = ("*.supabase.co",)

    siglip_model_name: NonEmptyStr = "google/siglip2-base-patch16-384"
    siglip_processor_path: NonEmptyStr | None = None
    siglip_lora_adapter_path: NonEmptyStr | None = None
    siglip_calibration_path: NonEmptyStr | None = None
    siglip_mlp_head_path: NonEmptyStr | None = None
    # Optional experimental auxiliary head. It only emits review cues; it is
    # never a report-authenticity or dispatch decision.
    siglip_context_head_path: NonEmptyStr | None = None
    siglip_context_cue_threshold: float = Field(default=0.6, ge=0.0, le=1.0)
    siglip_confidence_threshold: float = 0.55
    siglip_margin_threshold: float = 0.15
    siglip_device: str | None = None

    @classmethod
    def from_env(cls) -> "WorkerSettings":
        """Build settings from environment plus an optional JSON provider profile.

        ``AGENT_K_PROVIDER_CONFIG`` may point to a local JSON file.  The file
        uses the provider-shaped structure in ``config/providers.example.json``
        and may contain either literal values or ``${ENV_VAR}`` references.
        Environment variables override profile values, so secrets can remain
        exclusively in ``.env``.
        """
        profile = _load_provider_profile()
        values: dict[str, str] = {}
        for key, attr in (
            ("OPENCODE_API_KEY", "mimo_api_key"),
            ("OPENCODE_API_KEY_BACKUP", "mimo_api_key_backup"),
            ("MIMO_ENDPOINT", "mimo_endpoint"),
            ("MIMO_MODEL", "mimo_model"),
            ("GEMINI_API_KEY", "gemini_api_key"),
            ("GEMINI_API_KEY_BACKUP", "gemini_api_key_backup"),
            ("GEMINI_BASE_URL", "gemini_base_url"),
            ("GEMINI_MODEL", "gemini_model"),
            ("GEMINI_REASONING_MODEL", "gemini_reasoning_model"),
            ("AGENT_K_MEDIA_MAX_DOWNLOAD_BYTES", "media_max_download_bytes"),
            ("SIGLIP_MODEL_NAME", "siglip_model_name"),
            ("SIGLIP_PROCESSOR_PATH", "siglip_processor_path"),
            ("SIGLIP_LORA_ADAPTER_PATH", "siglip_lora_adapter_path"),
            ("SIGLIP_CALIBRATION_PATH", "siglip_calibration_path"),
            ("SIGLIP_MLP_HEAD_PATH", "siglip_mlp_head_path"),
            ("SIGLIP_CONTEXT_HEAD_PATH", "siglip_context_head_path"),
            ("SIGLIP_DEVICE", "siglip_device"),
        ):
            value = os.getenv(key, "").strip() or str(profile.get(attr, "")).strip()
            if value:
                values[attr] = value
        for key, attr in (
            ("AGENT_K_REAL_REASONING_TIMEOUT_SECONDS", "reasoning_timeout_seconds"),
            ("AGENT_K_REAL_REASONING_MAX_RETRIES", "reasoning_max_retries"),
            ("AGENT_K_GEMINI_TIMEOUT_SECONDS", "gemini_timeout_seconds"),
            ("AGENT_K_GEMINI_MAX_RETRIES", "gemini_max_retries"),
            ("AGENT_K_GEMINI_MAX_MEDIA", "gemini_max_media"),
            ("AGENT_K_MEDIA_MAX_DOWNLOAD_BYTES", "media_max_download_bytes"),
        ):
            value = os.getenv(key, "").strip() or str(profile.get(attr, "")).strip()
            if value:
                values[attr] = int(value)
        env_hosts = os.getenv("AGENT_K_MEDIA_ALLOWED_HOSTS", "").strip()
        model_fallbacks = os.getenv('GEMINI_FALLBACK_MODELS', profile.get('gemini_fallback_models', ()))
        values['gemini_fallback_models'] = (
            tuple(model.strip() for model in model_fallbacks.split(',') if model.strip())
            if isinstance(model_fallbacks, str) else tuple(model_fallbacks)
        )
        hosts = env_hosts or profile.get("media_allowed_hosts", ())
        if hosts:
            values["media_allowed_hosts"] = (
                tuple(host.strip() for host in hosts.split(",") if host.strip())
                if isinstance(hosts, str)
                else tuple(hosts)
            )
        for key, attr in (
            ("SIGLIP_CONFIDENCE_THRESHOLD", "siglip_confidence_threshold"),
            ("SIGLIP_MARGIN_THRESHOLD", "siglip_margin_threshold"),
            ("SIGLIP_CONTEXT_CUE_THRESHOLD", "siglip_context_cue_threshold"),
        ):
            value = os.getenv(key, "").strip() or str(profile.get(attr, "")).strip()
            if value:
                values[attr] = float(value)
        return cls(**values)


_PROFILE_ENV = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")


def _resolve_profile_value(value):
    if isinstance(value, str):
        return _PROFILE_ENV.sub(lambda match: os.getenv(match.group(1), ""), value)
    if isinstance(value, list):
        return [_resolve_profile_value(item) for item in value]
    if isinstance(value, dict):
        return {key: _resolve_profile_value(item) for key, item in value.items()}
    return value


def _load_provider_profile() -> dict:
    """Flatten the optional JSON profile into WorkerSettings field names."""
    configured = os.getenv("AGENT_K_PROVIDER_CONFIG", "").strip()
    if not configured:
        return {}
    path = Path(configured)
    if not path.is_file():
        raise RuntimeError(f"provider config file does not exist: {path}")
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"provider config file is not valid JSON: {path}") from exc
    if not isinstance(raw, dict):
        raise RuntimeError("provider config root must be a JSON object")
    raw = _resolve_profile_value(raw)
    flattened: dict = {}
    sections = {
        "mimo": {
            "endpoint": "mimo_endpoint", "model": "mimo_model",
            "api_key": "mimo_api_key", "api_key_backup": "mimo_api_key_backup",
            "timeout_seconds": "reasoning_timeout_seconds", "max_retries": "reasoning_max_retries",
        },
        "gemini": {
            "base_url": "gemini_base_url", "model": "gemini_model",
            "reasoning_model": "gemini_reasoning_model",
            "fallback_models": "gemini_fallback_models",
            "api_key": "gemini_api_key", "api_key_backup": "gemini_api_key_backup",
            "timeout_seconds": "gemini_timeout_seconds", "max_retries": "gemini_max_retries",
            "max_media": "gemini_max_media",
        },
        "siglip": {
            "model_name": "siglip_model_name", "processor_path": "siglip_processor_path",
            "lora_adapter_path": "siglip_lora_adapter_path", "calibration_path": "siglip_calibration_path",
            "mlp_head_path": "siglip_mlp_head_path", "confidence_threshold": "siglip_confidence_threshold",
            "margin_threshold": "siglip_margin_threshold", "device": "siglip_device",
            "context_head_path": "siglip_context_head_path",
            "context_cue_threshold": "siglip_context_cue_threshold",
        },
        "media": {
            "max_download_bytes": "media_max_download_bytes", "allowed_hosts": "media_allowed_hosts",
        },
    }
    for section, mapping in sections.items():
        source = raw.get(section) or {}
        if isinstance(source, dict):
            for key, attr in mapping.items():
                if key in source and source[key] not in (None, ""):
                    flattened[attr] = source[key]
    for attr in (
        "mimo_endpoint", "mimo_model", "mimo_api_key", "mimo_api_key_backup",
        "gemini_base_url", "gemini_model", "gemini_reasoning_model", "gemini_fallback_models",
        "gemini_api_key", "gemini_api_key_backup",
        "siglip_model_name", "siglip_processor_path", "siglip_lora_adapter_path",
        "siglip_calibration_path", "siglip_mlp_head_path", "siglip_context_head_path", "siglip_device",
    ):
        if attr in raw and raw[attr] not in (None, ""):
            flattened[attr] = raw[attr]
    return flattened


class MediaReference(WorkerContract):
    media_id: NonEmptyStr
    media_url: NonEmptyStr | None = None
    media_path: NonEmptyStr | None = None
    mime_type: NonEmptyStr = "image/jpeg"

    @model_validator(mode="after")
    def require_source(self) -> "MediaReference":
        if not self.media_url and not self.media_path:
            raise ValueError("media reference requires media_url or media_path")
        return self


class WorkerFact(WorkerContract):
    key: NonEmptyStr
    value: NonEmptyStr
    source_type: NonEmptyStr = "model_worker"
    source_id: NonEmptyStr | None = None
    provenance: Literal["candidate_observation"] = "candidate_observation"
    confidence_band: Literal["low", "medium", "high"] = "medium"


class ReportPhoto(WorkerContract):
    """One report photo in the coordinator-selected analysis order."""

    media_id: NonEmptyStr
    position: int = Field(ge=0)
    media_url: NonEmptyStr | None = None
    captured_at: datetime | None = None
    attached_at: datetime | None = None
    photo_source: PhotoSource | None = None
    gallery_upload_reason: GalleryUploadReason | None = None
    gallery_recent: bool | None = None


class ReportCorrection(WorkerContract):
    """Resident-supplied correction retained separately from the description."""

    text: NonEmptyStr
    corrected_at: datetime | None = None
    source_id: NonEmptyStr | None = None


class ReportLocation(WorkerContract):
    latitude: float | None = Field(default=None, ge=-90.0, le=90.0)
    longitude: float | None = Field(default=None, ge=-180.0, le=180.0)
    address: NonEmptyStr | None = None


class ReporterFact(WorkerContract):
    """A bounded incident-relevant reporter fact, excluding contact details."""

    key: NonEmptyStr
    value: NonEmptyStr


class RelatedReport(WorkerContract):
    reference: NonEmptyStr
    relationship: NonEmptyStr | None = None
    relationship_category: Literal[
        "corroborating_report",
        "possible_duplicate",
        "potentially_unrelated_nearby_report",
    ] = "potentially_unrelated_nearby_report"
    summary: NonEmptyStr | None = None
    incident_type: NonEmptyStr | None = None
    status: NonEmptyStr | None = None
    distance_meters: float | None = Field(default=None, ge=0.0)
    minutes_apart: float | None = Field(default=None, ge=0.0)
    description_similarity: float | None = Field(default=None, ge=0.0, le=1.0)
    visual_similarity: float | None = Field(default=None, ge=0.0, le=1.0)
    shared_landmarks: tuple[NonEmptyStr, ...] = ()
    matching_signals: tuple[NonEmptyStr, ...] = ()
    reported_at: datetime | None = None
    explanation: NonEmptyStr | None = None


class ReportHistoryEntry(WorkerContract):
    event: NonEmptyStr
    occurred_at: datetime | None = None
    detail: NonEmptyStr | None = None
    source: NonEmptyStr | None = None


class SituationalContext(WorkerContract):
    """Factual time, local environmental, and database snapshot for cross-checking."""

    local_report_time: NonEmptyStr | None = None
    local_weather: NonEmptyStr | None = None
    seismic_activity: NonEmptyStr | None = None
    database_area_summary: NonEmptyStr | None = None
    database_nearby_incidents: tuple[NonEmptyStr, ...] = ()
    reporter_db_summary: NonEmptyStr | None = None
    device_pin_distance_note: NonEmptyStr | None = None


class ReportContext(WorkerContract):
    """Complete typed context available to incident-analysis providers.

    Every field is optional/empty because the adapter must preserve unknowns as
    unknowns. In particular, it never substitutes device time for incident time
    and never estimates distance or coordinates.
    """

    ordered_photos: tuple[ReportPhoto, ...] = ()
    description: NonEmptyStr | None = None
    corrections: tuple[ReportCorrection, ...] = ()
    location: ReportLocation | None = None
    report_time: datetime | None = None
    occurred_at_text: str | None = None
    reporter_to_incident_distance_meters: float | None = Field(
        default=None, ge=0.0
    )
    reporter_facts: tuple[ReporterFact, ...] = ()
    related_reports: tuple[RelatedReport, ...] = ()
    history: tuple[ReportHistoryEntry, ...] = ()
    current_state: NonEmptyStr | None = None
    situational_context: SituationalContext | None = None


class Contradiction(WorkerContract):
    description: NonEmptyStr
    items: tuple[NonEmptyStr, ...] = ()


class UncertaintyReason(WorkerContract):
    code: Literal[
        "insufficient_context",
        "provider_error",
        "validation_error",
        "malformed_json",
        "missing_fields",
        "unsupported_schema",
        "command_like_output",
        "oversized_text",
        "media_limit_exceeded",
        "unsupported_media",
        "unclear_media",
        "low_margin",
        "credential_missing",
    ]
    reason: NonEmptyStr


class SafetyFlag(WorkerContract):
    flag: NonEmptyStr
    severity: Literal["info", "warning", "critical"] = "warning"
    guidance: NonEmptyStr | None = None


class VerificationFlag(WorkerContract):
    """Explainable inconsistency that needs human verification, not a verdict."""

    code: VerificationFlagCode
    message: NonEmptyStr
    evidence: tuple[NonEmptyStr, ...] = ()
    confidence: Literal["low", "medium", "high"] = "medium"


class IncidentTypeSignal(WorkerContract):
    incident_type: NonEmptyStr | None = None
    confidence: float = Field(ge=0.0, le=1.0)
    source: NonEmptyStr
    uncertain: bool = False


class ProviderMetadata(WorkerContract):
    provider: NonEmptyStr
    model: NonEmptyStr
    source_version: NonEmptyStr | None = None
    latency_ms: int | None = None
    retry_count: int = 0
    validation_errors: tuple[NonEmptyStr, ...] = ()
    notes: tuple[NonEmptyStr, ...] = ()


class ReasoningWorkerRequest(WorkerContract):
    conversation_id: NonEmptyStr
    report_scope_id: NonEmptyStr | None = None
    operation_id: NonEmptyStr | None = None
    text: NonEmptyStr
    facts: tuple[WorkerFact, ...] = ()
    media_ids: tuple[NonEmptyStr, ...] = ()
    clarification_question: str | None = None
    report_context: ReportContext | None = None


class ReasoningWorkerResult(WorkerContract):
    schema_version: Literal["1.0"] = "1.0"
    accepted: bool
    intent: NonEmptyStr | None = None
    turn_intent: NonEmptyStr | None = None
    # Advisory target for the coordinator policy. Ambiguity is explicit and
    # never authorizes a cross-report mutation.
    target: Literal[
        "active_draft",
        "previous_report",
        "selected_reference",
        "new_incident",
        "ambiguous",
        "none",
    ] = "ambiguous"
    candidate_facts: tuple[WorkerFact, ...] = ()
    missing_facts: tuple[NonEmptyStr, ...] = ()
    summary: str | None = None
    clarification_suggestion: str | None = None
    safety_guidance: str | None = None
    resident_reply: str | None = None
    contradictions: tuple[Contradiction, ...] = ()
    uncertainty_reasons: tuple[UncertaintyReason, ...] = ()
    safety_flags: tuple[SafetyFlag, ...] = ()
    provider: ProviderMetadata


class VisionWorkerRequest(WorkerContract):
    conversation_id: NonEmptyStr
    report_scope_id: NonEmptyStr | None = None
    operation_id: NonEmptyStr | None = None
    media: tuple[MediaReference, ...]
    text: str | None = None
    report_context: ReportContext | None = None

    @model_validator(mode="after")
    def require_media(self) -> "VisionWorkerRequest":
        if not self.media:
            raise ValueError("vision request requires at least one media reference")
        return self


class PhotoObservation(WorkerContract):
    """Candidate evidence tied to exactly one requested report photo.

    ``VisionWorkerResult`` remains the turn-level compatibility summary.  This
    contract is the durable, provider-neutral detail layer: it keeps a
    recognisable scene description and uncertainty evidence even when no
    provider can responsibly produce a final incident classification.

    ``provider`` is optional only for compatibility with historical SigLIP
    evidence objects.  New adapters must populate it whenever they create an
    observation.
    """

    media_id: NonEmptyStr
    accepted: bool
    grounded_description: str | None = None
    candidate_facts: tuple[WorkerFact, ...] = ()
    incident_type_signals: tuple[IncidentTypeSignal, ...] = ()
    image_quality: Literal["clear", "unclear", "unsupported", "unknown"] = "unknown"
    contradictions: tuple[Contradiction, ...] = ()
    uncertainty_reasons: tuple[UncertaintyReason, ...] = ()
    # Multiple providers can contribute evidence for the same photo after the
    # adapter merges their independent observations.  ``provider`` remains for
    # consumers of the earlier single-provider contract.
    provider_provenance: tuple[ProviderMetadata, ...] = ()
    provider: ProviderMetadata | None = None


class AssessmentReason(WorkerContract):
    """Explain one conclusion using explicit evidence or context references."""

    conclusion: NonEmptyStr
    evidence: tuple[NonEmptyStr, ...] = ()
    explanation: NonEmptyStr


from agent_k_core.response_requirements import Field as ResponseField, ResponseRequirementsAssessment


class ResponseFactProposal(WorkerContract):
    field: ResponseField
    value: Literal["yes", "no", "unknown"]
    source_id: NonEmptyStr
    quote: NonEmptyStr
    subject: NonEmptyStr = "reported_scene"


class IncidentAssessment(WorkerContract):
    """Contextual, non-authoritative Agent K incident assessment."""

    schema_version: Literal["1.0"] = "1.0"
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
    # Model-proposed agency family. This is advisory only; the Admin resolver
    # maps it to configured agencies/stations and a dispatcher must approve it.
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
    contradictions: tuple[Contradiction, ...] = ()
    missing_information: tuple[NonEmptyStr, ...] = ()
    questions_to_improve_confidence: tuple[NonEmptyStr, ...] = ()
    recommended_admin_actions: tuple[NonEmptyStr, ...] = ()
    responder_considerations: tuple[NonEmptyStr, ...] = ()
    verification_flags: tuple[VerificationFlag, ...] = ()
    reasoning: tuple[AssessmentReason, ...] = ()
    uncertainty_reasons: tuple[UncertaintyReason, ...] = ()
    provider: ProviderMetadata
    response_fact_proposals: tuple[ResponseFactProposal, ...] = ()
    response_requirements: ResponseRequirementsAssessment | None = None


class VisionWorkerResult(WorkerContract):
    schema_version: Literal["1.0"] = "1.0"
    accepted: bool
    candidate_facts: tuple[WorkerFact, ...] = ()
    incident_type_signals: tuple[IncidentTypeSignal, ...] = ()
    missing_facts: tuple[NonEmptyStr, ...] = ()
    contradictions: tuple[Contradiction, ...] = ()
    uncertainty_reasons: tuple[UncertaintyReason, ...] = ()
    safety_flags: tuple[SafetyFlag, ...] = ()
    image_quality: Literal["clear", "unclear", "unsupported", "unknown"] = "unknown"
    recommended_agency: NonEmptyStr | None = None
    resident_reply: str | None = None
    # One record per requested image, in request order.  The aggregate fields
    # above deliberately remain available for existing coordinator callers.
    photo_observations: tuple[PhotoObservation, ...] = ()
    provider: ProviderMetadata
    incident_assessment: IncidentAssessment | None = None


class IncidentAssessmentRequest(WorkerContract):
    """Input to the contextual reasoning pass after vision evidence exists."""

    conversation_id: NonEmptyStr
    report_scope_id: NonEmptyStr | None = None
    operation_id: NonEmptyStr | None = None
    text: str = ""
    evidence: VisionWorkerResult
    response_sources: tuple[tuple[str, str], ...] = ()
    report_context: ReportContext | None = None


class SigLIPObservation(PhotoObservation):
    """One local-classifier observation tied to one requested photo.

    This extends the provider-neutral :class:`PhotoObservation` rather than
    creating a parallel evidence representation.  The raw classifier fields
    remain for calibration/debug evidence and backward-compatible consumers.
    """

    media_id: NonEmptyStr
    accepted: bool
    label: NonEmptyStr | None = None
    top_label: NonEmptyStr | None = None
    confidence: float = Field(ge=0.0, le=1.0)
    margin: float = Field(ge=0.0, le=1.0)
    scores: dict[str, float] = {}
    source: NonEmptyStr
    artifact_version: NonEmptyStr
    requires_human_review: bool = True
    reason: str | None = None


class SigLIPEvidence(WorkerContract):
    """Compatibility aggregate plus the complete per-photo result set.

    The top-level fields retain the strongest observation for older callers;
    ``observations`` is authoritative when more than one photo was analyzed.
    """

    accepted: bool
    label: NonEmptyStr | None = None
    top_label: NonEmptyStr | None = None
    confidence: float = Field(ge=0.0, le=1.0)
    margin: float = Field(ge=0.0, le=1.0)
    scores: dict[str, float] = {}
    source: NonEmptyStr
    artifact_version: NonEmptyStr
    requires_human_review: bool = True
    reason: str | None = None
    observations: tuple[SigLIPObservation, ...] = ()
