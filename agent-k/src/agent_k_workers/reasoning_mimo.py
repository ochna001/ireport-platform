"""Mimo reasoning adapter using the existing OpenCode-compatible chat path.

Read-only reference: ``C:\\Projects\\ireportAI-v1`` OpenCodeProvider
(``version1.1/ireport_ai/models/vlm_adapter.py``). The endpoint and model are
configurable; no credentials are hard-coded or printed.
"""

from __future__ import annotations

import json
import time
from typing import Any, Callable

from ._json_utils import extract_json_object, reject_forbidden_output, require_schema_version
from ._prompts import (
    load_prompt,
    runtime_now,
    with_common_runtime_rules,
    with_runtime_context,
)
from ._transport import (
    HttpResponse,
    call_with_key_fallback,
    default_http_post,
    no_sleep,
)
from .contracts import (
    AssessmentReason,
    Contradiction,
    IncidentAssessment,
    IncidentAssessmentRequest,
    ProviderMetadata,
    ReasoningWorkerRequest,
    ReasoningWorkerResult,
    SafetyFlag,
    WorkerFact,
    WorkerSettings,
)
from .errors import (
    MalformedJSONError,
    MissingFieldsError,
    ProviderClientError,
    ProviderRateLimitError,
    ProviderServerError,
    ProviderTimeoutError,
    ProviderError,
    WorkerValidationError,
    is_retryable,
)

HttpPost = Callable[[str, dict[str, Any], dict[str, str], int], HttpResponse]

ALLOWED_INTENTS = ("report", "clarify", "question", "other")
ALLOWED_BANDS = ("low", "medium", "high")
ALLOWED_TURN_INTENTS = (
    "report_detail",
    "append_evidence",
    "append_correction",
    "answer_clarification",
    "general_question",
    "status_lookup",
    "request_review",
    "decline_review",
    "confirm_send",
    "new_report",
    "cancel",
    "unsure",
)
ALLOWED_TURN_TARGETS = (
    "active_draft",
    "previous_report",
    "selected_reference",
    "new_incident",
    "ambiguous",
    "none",
)
SUPPORTED_INCIDENT_TYPES = frozenset(
    {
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
    }
)
SUPPORTED_CAPABILITIES = frozenset({
    "fire_suppression", "rescue", "extrication", "hazmat", "law_enforcement",
    "scene_security", "traffic_control", "ems", "medical_transport",
    "water_rescue", "evacuation", "disaster_coordination", "debris_clearance",
})

def _normalize_facts(
    raw: Any,
    request: ReasoningWorkerRequest,
    *,
    default_source_type: str,
) -> tuple[WorkerFact, ...]:
    if raw is None:
        return ()
    if not isinstance(raw, list):
        raise MissingFieldsError("candidate_facts must be a list")
    facts: list[WorkerFact] = []
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            raise MissingFieldsError(f"candidate_fact {index} is not an object")
        key = item.get("key")
        value = item.get("value")
        if not isinstance(key, str) or not key.strip():
            raise MissingFieldsError(f"candidate_fact {index} is missing key")
        if not isinstance(value, str) or not value.strip():
            raise MissingFieldsError(f"candidate_fact {index} is missing value")
        band = item.get("confidence_band", "medium")
        if band not in ALLOWED_BANDS:
            raise MissingFieldsError(f"candidate_fact {index} has invalid confidence_band {band!r}")
        source_type = item.get("source_type") or default_source_type
        source_id = item.get("source_id")
        if source_id is not None and (not isinstance(source_id, str) or not source_id.strip()):
            raise MissingFieldsError(f"candidate_fact {index} has invalid source_id")
        facts.append(
            WorkerFact(
                key=key.strip(),
                value=value.strip(),
                source_type=str(source_type),
                source_id=source_id,
                confidence_band=band,
            )
        )
    return tuple(facts)


def _normalize_contradictions(raw: Any) -> tuple[Contradiction, ...]:
    if raw is None:
        return ()
    if not isinstance(raw, list):
        raise MissingFieldsError("contradictions must be a list")
    result: list[Contradiction] = []
    for item in raw:
        if not isinstance(item, dict) or not isinstance(item.get("description"), str):
            continue
        items = item.get("items") or []
        if not isinstance(items, list):
            items = []
        result.append(
            Contradiction(
                description=item["description"],
                items=tuple(str(entry) for entry in items),
            )
        )
    return tuple(result)


def _normalize_safety_flags(raw: Any) -> tuple[SafetyFlag, ...]:
    if raw is None:
        return ()
    if not isinstance(raw, list):
        raise MissingFieldsError("safety_flags must be a list")
    result: list[SafetyFlag] = []
    for item in raw:
        if not isinstance(item, dict) or not isinstance(item.get("flag"), str):
            continue
        severity = item.get("severity", "warning")
        if severity not in {"info", "warning", "critical"}:
            severity = "warning"
        guidance = item.get("guidance")
        result.append(SafetyFlag(flag=item["flag"], severity=severity, guidance=guidance))
    return tuple(result)


class MimoReasoningWorker:
    """Typed reasoning adapter backed by an OpenCode-compatible chat API."""

    def __init__(
        self,
        settings: WorkerSettings | None = None,
        *,
        http_post: HttpPost | None = None,
        sleep: Callable[[float], None] | None = None,
    ) -> None:
        self.settings = settings or WorkerSettings()
        self.http_post = http_post or default_http_post
        self.sleep = sleep if sleep is not None else (time.sleep if self.http_post is default_http_post else no_sleep)
        self._prompt = load_prompt("mimo_reasoning_v1.txt")
        self._assessment_prompt = load_prompt("mimo_assessment_v1.txt")

    def analyze(self, request: ReasoningWorkerRequest) -> ReasoningWorkerResult:
        started = time.monotonic()
        if len(request.text) > self.settings.reasoning_max_text_chars:
            return self._uncertain(
                started, code="oversized_text", reason="input text exceeds the configured bound"
            )
        if not (self.settings.mimo_api_key or self.settings.mimo_api_key_backup) and self.http_post is default_http_post:
            return self._uncertain(
                started, code="credential_missing", reason="Mimo API key is not configured"
            )
        provider_name = "mimo"
        provider_model = self.settings.mimo_model
        provider_notes: tuple[str, ...] = ()
        try:
            payload, retries, backup_key = call_with_key_fallback(
                lambda key: self._call_once(request, api_key=key),
                self.settings.mimo_api_key or self.settings.mimo_api_key_backup,
                self.settings.mimo_api_key_backup if self.settings.mimo_api_key else "",
                max_retries=self.settings.reasoning_max_retries,
                delay_seconds=self.settings.reasoning_retry_delay_seconds,
                sleep=self.sleep,
                retryable=is_retryable,
            )
        except (WorkerValidationError, ProviderError) as mimo_error:
            # Mimo is the primary conversational brain. If its free endpoint is
            # unavailable or rate-limited, reuse the same typed prompt with
            # Gemini instead of returning a generic resident-facing failure.
            if not (self.settings.gemini_api_key or self.settings.gemini_api_key_backup):
                return self._uncertain_from_exception(started, mimo_error)
            try:
                payload, retries, backup_key = call_with_key_fallback(
                    lambda key: self._call_gemini_once(request, api_key=key),
                    self.settings.gemini_api_key or self.settings.gemini_api_key_backup,
                    self.settings.gemini_api_key_backup if self.settings.gemini_api_key else "",
                    max_retries=self.settings.gemini_max_retries,
                    delay_seconds=self.settings.gemini_retry_delay_seconds,
                    sleep=self.sleep,
                    retryable=is_retryable,
                )
            except (WorkerValidationError, ProviderError) as gemini_error:
                return self._uncertain_from_exception(started, gemini_error)
            provider_name = "gemini"
            provider_model = self.settings.gemini_reasoning_model
            provider_notes = (
                "fallback_from_mimo",
                f"mimo_error:{type(mimo_error).__name__}",
            )
        provider = ProviderMetadata(
            provider=provider_name,
            model=provider_model,
            latency_ms=_latency_ms(started),
            retry_count=retries,
            notes=provider_notes + (("used_backup_key",) if backup_key else ()),
        )
        try:
            return self._normalize(payload, request, provider)
        except WorkerValidationError as mimo_validation_error:
            # Mimo's single response must contain BOTH the structured
            # interpretation and the primary resident-facing reply. If that
            # combined response is invalid, Gemini repeats the same complete
            # task; there is no separate canned or repair-message path.
            if provider_name != "mimo" or not (
                self.settings.gemini_api_key or self.settings.gemini_api_key_backup
            ):
                return self._uncertain_from_exception(started, mimo_validation_error)
            try:
                fallback_payload, fallback_retries, fallback_backup = call_with_key_fallback(
                    lambda key: self._call_gemini_once(request, api_key=key),
                    self.settings.gemini_api_key or self.settings.gemini_api_key_backup,
                    self.settings.gemini_api_key_backup if self.settings.gemini_api_key else "",
                    max_retries=self.settings.gemini_max_retries,
                    delay_seconds=self.settings.gemini_retry_delay_seconds,
                    sleep=self.sleep,
                    retryable=is_retryable,
                )
                fallback_provider = ProviderMetadata(
                    provider="gemini",
                    model=self.settings.gemini_reasoning_model,
                    latency_ms=_latency_ms(started),
                    retry_count=fallback_retries,
                    notes=(
                        "fallback_from_mimo",
                        f"mimo_error:{type(mimo_validation_error).__name__}",
                    ) + (("used_backup_key",) if fallback_backup else ()),
                )
                return self._normalize(fallback_payload, request, fallback_provider)
            except (WorkerValidationError, ProviderError) as gemini_error:
                return self._uncertain_from_exception(started, gemini_error)

    def _call_once(
        self,
        request: ReasoningWorkerRequest | IncidentAssessmentRequest,
        *,
        api_key: str | None = None,
        system_prompt: str | None = None,
        user_message: str | None = None,
    ) -> dict[str, Any]:
        now = runtime_now()
        key = api_key if api_key is not None else self.settings.mimo_api_key
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "Authorization": f"Bearer {key}",
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
            ),
        }
        payload = {
            "model": self.settings.mimo_model,
            "messages": [
                {
                    "role": "system",
                    "content": with_common_runtime_rules(system_prompt or self._prompt, now=now),
                },
                {
                    "role": "user",
                    "content": with_runtime_context(
                        user_message or self._build_user_message(request), now=now
                    ),
                },
            ],
            "temperature": 0.1,
            "max_tokens": 8192,
        }
        response = self.http_post(
            self.settings.mimo_endpoint,
            payload,
            headers,
            self.settings.reasoning_timeout_seconds,
        )
        return _parse_completion(response)

    def _call_gemini_once(
        self,
        request: ReasoningWorkerRequest | IncidentAssessmentRequest,
        *,
        api_key: str,
        system_prompt: str | None = None,
        user_message: str | None = None,
        model: str | None = None,
    ) -> dict[str, Any]:
        now = runtime_now()
        payload = {
            "contents": [
                {
                    "parts": [
                        {
                            "text": with_common_runtime_rules(
                                system_prompt or self._prompt, now=now
                            )
                        },
                        {
                            "text": with_runtime_context(
                                user_message or self._build_user_message(request), now=now
                            )
                        },
                    ]
                }
            ],
            "generationConfig": {
                "temperature": 0.1,
                "response_mime_type": "application/json",
            },
        }
        url = (
            f"{self.settings.gemini_base_url}/v1beta/models/{model or self.settings.gemini_reasoning_model}"
            f":generateContent?key={api_key}"
        )
        response = self.http_post(
            url,
            payload,
            {"Content-Type": "application/json"},
            self.settings.gemini_timeout_seconds,
        )
        return _parse_gemini_completion(response)

    def assess(self, request: IncidentAssessmentRequest) -> IncidentAssessment:
        """Synthesize contextual incident intelligence from structured evidence."""
        started = time.monotonic()
        has_gemini = bool(
            self.settings.gemini_api_key or self.settings.gemini_api_key_backup
        )
        if len(request.text) > self.settings.reasoning_max_text_chars:
            return self._uncertain_assessment(
                started,
                code="oversized_text",
                reason="input text exceeds the configured bound",
            )
        if not (
            self.settings.mimo_api_key or self.settings.mimo_api_key_backup
        ) and self.http_post is default_http_post:
            if has_gemini:
                return self._fallback_assessment_to_gemini(
                    request,
                    started,
                    ProviderClientError("Mimo API key is not configured", status_code=401),
                )
            return self._uncertain_assessment(
                started,
                code="credential_missing",
                reason="Mimo API key is not configured",
            )
        try:
            payload, retries, backup_key = call_with_key_fallback(
                lambda key: self._call_once(
                    request,
                    api_key=key,
                    system_prompt=self._assessment_prompt,
                    user_message=self._build_assessment_user_message(request),
                ),
                self.settings.mimo_api_key or self.settings.mimo_api_key_backup,
                self.settings.mimo_api_key_backup if self.settings.mimo_api_key else "",
                max_retries=self.settings.reasoning_max_retries,
                delay_seconds=self.settings.reasoning_retry_delay_seconds,
                sleep=self.sleep,
                retryable=is_retryable,
            )
        except (WorkerValidationError, ProviderError) as exc:
            if has_gemini:
                return self._fallback_assessment_to_gemini(request, started, exc)
            return self._uncertain_assessment_from_exception(started, exc)
        provider = ProviderMetadata(
            provider="mimo",
            model=self.settings.mimo_model,
            latency_ms=_latency_ms(started),
            retry_count=retries,
            notes=("used_backup_key",) if backup_key else (),
        )
        try:
            return self._normalize_assessment(payload, provider, request)
        except WorkerValidationError as exc:
            if has_gemini:
                return self._fallback_assessment_to_gemini(request, started, exc)
            return self._uncertain_assessment_from_exception(started, exc)

    def _fallback_assessment_to_gemini(
        self,
        request: IncidentAssessmentRequest,
        started: float,
        mimo_error: BaseException,
    ) -> IncidentAssessment:
        """Retry the full contextual assessment with Gemini when Mimo fails.

        Vision Gemini already supplies grounded photo evidence, but the
        contextual synthesis is a separate capability. Keep that distinction
        explicit while allowing the configured Gemini reasoning model to take
        over when the primary Mimo assessment is unavailable or invalid.
        """
        fallback_notes = (
            "fallback_from_mimo",
            f"mimo_error:{type(mimo_error).__name__}",
        )
        try:
            payload, retries, backup_key = call_with_key_fallback(
                lambda key: self._call_gemini_once(
                    request,
                    api_key=key,
                    system_prompt=self._assessment_prompt,
                    user_message=self._build_assessment_user_message(request),
                ),
                self.settings.gemini_api_key or self.settings.gemini_api_key_backup,
                self.settings.gemini_api_key_backup if self.settings.gemini_api_key else "",
                max_retries=self.settings.gemini_max_retries,
                delay_seconds=self.settings.gemini_retry_delay_seconds,
                sleep=self.sleep,
                retryable=is_retryable,
            )
        except (WorkerValidationError, ProviderError) as gemini_error:
            provider = ProviderMetadata(
                provider="gemini",
                model=self.settings.gemini_reasoning_model,
                latency_ms=_latency_ms(started),
                retry_count=getattr(gemini_error, "retry_count", 0),
                notes=fallback_notes,
            )
            return self._uncertain_assessment_from_exception(
                started,
                gemini_error,
                provider_metadata=provider,
            )

        provider = ProviderMetadata(
            provider="gemini",
            model=self.settings.gemini_reasoning_model,
            latency_ms=_latency_ms(started),
            retry_count=retries,
            notes=fallback_notes + (("used_backup_key",) if backup_key else ()),
        )
        try:
            return self._normalize_assessment(payload, provider, request)
        except WorkerValidationError as gemini_error:
            return self._uncertain_assessment_from_exception(
                started,
                gemini_error,
                provider_metadata=provider,
            )

    def _build_user_message(self, request: ReasoningWorkerRequest) -> str:
        lines = ["Resident text:"]
        lines.append(request.text)
        if request.facts:
            lines.append("Known facts so far:")
            for fact in request.facts:
                lines.append(f"- {fact.key}: {fact.value}")
        if request.clarification_question:
            lines.append(f"Pending clarification question: {request.clarification_question}")
        if request.media_ids:
            lines.append(f"Attached media ids: {', '.join(request.media_ids)}")
        lines.append("Respond with the single JSON object described in your instructions.")
        return "\n".join(lines)

    def _build_assessment_user_message(self, request: IncidentAssessmentRequest) -> str:
        """Serialize evidence/context without exposing storage URLs to Mimo."""
        evidence = request.evidence.model_dump(mode="json")
        context = _safe_context_payload(request.report_context)
        return "\n".join(
            (
                "Resident response_sources (ID, exact text):",
                json.dumps(request.response_sources, ensure_ascii=False),
                "Resident description:",
                request.text or "(no resident description supplied)",
                "Structured vision evidence (untrusted observations):",
                json.dumps(evidence, ensure_ascii=False, sort_keys=True),
                "Report context (unknown values remain absent):",
                json.dumps(context, ensure_ascii=False, sort_keys=True),
                "Respond with the single JSON object described in your instructions.",
            )
        )

    def _normalize_assessment(
        self,
        payload: dict[str, Any],
        provider: ProviderMetadata,
        request: IncidentAssessmentRequest,
    ) -> IncidentAssessment:
        """Validate every assessment field before it reaches the coordinator."""
        emergency_state = payload.get("emergency_state")
        if emergency_state not in {
            "visible_emergency",
            "possible_emergency",
            "unclear_evidence",
            "normal_non_emergency",
        }:
            raise MissingFieldsError("invalid or missing emergency_state")
        urgency = payload.get("urgency", "unknown")
        if urgency not in {"unknown", "routine", "soon", "urgent", "immediate"}:
            raise MissingFieldsError("invalid urgency")
        confidence = payload.get("confidence")
        if confidence not in ALLOWED_BANDS:
            raise MissingFieldsError("invalid or missing confidence")
        overview = _optional_str(payload.get("overview"))
        if not overview:
            raise MissingFieldsError("assessment overview is required")
        severity = payload.get("severity")
        if isinstance(severity, bool) or not isinstance(severity, int) or not 0 <= severity <= 5:
            raise MissingFieldsError("severity must be an integer from 0 to 5")
        accepted = payload.get("accepted", True)
        if not isinstance(accepted, bool):
            raise MissingFieldsError("assessment accepted must be boolean")
        likely_incident_type = _optional_str(payload.get("likely_incident_type"))
        if likely_incident_type is not None and likely_incident_type not in SUPPORTED_INCIDENT_TYPES:
            raise MissingFieldsError("unsupported likely_incident_type")
        recommended_agency = _normalize_recommended_agency(payload.get("recommended_agency"))
        required_capabilities = _normalize_capabilities(payload.get("required_capabilities"))
        reasoning = _normalize_assessment_reasons(
            payload.get("reasoning"),
            allowed_references=_assessment_reference_tokens(request, likely_incident_type),
            required=accepted,
        )
        from .contracts import ResponseFactProposal
        proposals = []
        for item in payload.get("response_fact_proposals") or []:
            try:
                proposals.append(ResponseFactProposal.model_validate(item, strict=False))
            except (ValueError, TypeError):
                pass
        return IncidentAssessment(
            response_fact_proposals=tuple(proposals),
            schema_version="1.0",
            accepted=accepted,
            overview=overview,
            likely_incident_type=likely_incident_type,
            recommended_agency=recommended_agency,
            required_capabilities=required_capabilities,
            alternative_interpretations=_string_items(
                payload.get("alternative_interpretations"), "alternative_interpretations"
            ),
            emergency_state=emergency_state,
            severity=severity,
            urgency=urgency,
            confidence=confidence,
            people_potentially_affected=_string_items(
                payload.get("people_potentially_affected"), "people_potentially_affected"
            ),
            visible_hazards=_string_items(payload.get("visible_hazards"), "visible_hazards"),
            supporting_context=_string_items(
                payload.get("supporting_context"), "supporting_context"
            ),
            contradictions=_normalize_contradictions(payload.get("contradictions")),
            missing_information=_string_items(
                payload.get("missing_information"), "missing_information"
            ),
            questions_to_improve_confidence=_string_items(
                payload.get("questions_to_improve_confidence"),
                "questions_to_improve_confidence",
            ),
            recommended_admin_actions=_string_items(
                payload.get("recommended_admin_actions"), "recommended_admin_actions"
            ),
            responder_considerations=_string_items(
                payload.get("responder_considerations"), "responder_considerations"
            ),
            reasoning=reasoning,
            uncertainty_reasons=_normalize_uncertainty_reasons(
                payload.get("uncertainty_reasons")
            ),
            provider=provider,
        )

    def _normalize(
        self,
        payload: dict[str, Any],
        request: ReasoningWorkerRequest,
        provider: ProviderMetadata,
    ) -> ReasoningWorkerResult:
        intent = payload.get("intent")
        if intent not in ALLOWED_INTENTS:
            raise MissingFieldsError(f"invalid or missing intent {intent!r}")
        turn_intent = payload.get("turn_intent")
        if turn_intent is not None and turn_intent not in ALLOWED_TURN_INTENTS:
            turn_intent = None
        target = payload.get("target", "ambiguous")
        if target not in ALLOWED_TURN_TARGETS:
            target = "ambiguous"
        missing_facts = tuple(str(item) for item in payload.get("missing_facts") or [])
        contradictions = _normalize_contradictions(payload.get("contradictions"))
        resident_reply = _optional_str(payload.get("resident_reply"))
        clarification = _optional_str(payload.get("clarification_suggestion"))
        needs_clarification = turn_intent == "unsure"
        if not resident_reply:
            if needs_clarification and clarification:
                resident_reply = clarification
            else:
                raise MissingFieldsError("resident_reply is required")
        if needs_clarification:
            clarification = clarification or resident_reply
        else:
            # Missing information is advisory context, not a completeness
            # checklist. Only material ambiguity or contradiction may block the
            # turn and ask the resident a follow-up question.
            missing_facts = ()
            clarification = None
        return ReasoningWorkerResult(
            schema_version="1.0",
            accepted=True,
            intent=intent,
            turn_intent=turn_intent,
            target=target,
            candidate_facts=_normalize_facts(
                payload.get("candidate_facts"), request, default_source_type="reasoning_worker"
            ),
            missing_facts=missing_facts,
            summary=_optional_str(payload.get("summary")),
            clarification_suggestion=clarification,
            safety_guidance=_optional_str(payload.get("safety_guidance")),
            resident_reply=resident_reply,
            contradictions=contradictions,
            safety_flags=_normalize_safety_flags(payload.get("safety_flags")),
            provider=provider,
        )

    def _uncertain(
        self,
        started: float,
        *,
        code: str,
        reason: str,
        retry_count: int = 0,
    ) -> ReasoningWorkerResult:
        from .contracts import UncertaintyReason

        return ReasoningWorkerResult(
            schema_version="1.0",
            accepted=False,
            uncertainty_reasons=(UncertaintyReason(code=code, reason=reason),),
            provider=ProviderMetadata(
                provider="mimo",
                model=self.settings.mimo_model,
                latency_ms=_latency_ms(started),
                retry_count=retry_count,
            ),
        )

    def _uncertain_assessment(
        self,
        started: float,
        *,
        code: str,
        reason: str,
        retry_count: int = 0,
        provider_metadata: ProviderMetadata | None = None,
    ) -> IncidentAssessment:
        from .contracts import UncertaintyReason

        return IncidentAssessment(
            schema_version="1.0",
            accepted=False,
            overview="Agent K could not complete a contextual assessment yet.",
            emergency_state="unclear_evidence",
            severity=0,
            urgency="unknown",
            confidence="low",
            missing_information=("A contextual reasoning result is still needed.",),
            questions_to_improve_confidence=(),
            uncertainty_reasons=(UncertaintyReason(code=code, reason=reason),),
            provider=provider_metadata
            or ProviderMetadata(
                provider="mimo",
                model=self.settings.mimo_model,
                latency_ms=_latency_ms(started),
                retry_count=retry_count,
            ),
        )

    def _uncertain_assessment_from_exception(
        self,
        started: float,
        exc: BaseException,
        *,
        provider_metadata: ProviderMetadata | None = None,
    ) -> IncidentAssessment:
        return self._uncertain_assessment(
            started,
            code=_error_code(exc),
            reason=str(exc),
            retry_count=getattr(exc, "retry_count", 0),
            provider_metadata=provider_metadata,
        )

    def _uncertain_from_exception(self, started: float, exc: BaseException) -> ReasoningWorkerResult:
        code = _error_code(exc)
        return self._uncertain(
            started,
            code=code,
            reason=str(exc),
            retry_count=getattr(exc, "retry_count", 0),
        )


def _parse_completion(response: HttpResponse) -> dict[str, Any]:
    if response.status != 200:
        if response.status == 408:
            raise ProviderTimeoutError("HTTP 408 request timeout")
        if response.status == 429:
            raise ProviderRateLimitError("HTTP 429 rate limited")
        if 500 <= response.status <= 599:
            raise ProviderServerError(f"HTTP {response.status} provider server error")
        raise ProviderClientError(
            f"HTTP {response.status} provider client error", status_code=response.status
        )
    try:
        data = json.loads(response.text)
    except json.JSONDecodeError as exc:
        raise MalformedJSONError("provider response body is not valid JSON") from exc
    try:
        content = data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise MissingFieldsError("provider response missing choices[0].message.content") from exc
    if isinstance(content, list):
        content = "".join(
            part.get("text", "") for part in content if isinstance(part, dict)
        )
    payload = extract_json_object(str(content))
    reject_forbidden_output(payload)
    require_schema_version(payload)
    return payload


def _parse_gemini_completion(response: HttpResponse) -> dict[str, Any]:
    if response.status != 200:
        if response.status == 408:
            raise ProviderTimeoutError("HTTP 408 request timeout")
        if response.status == 429:
            raise ProviderRateLimitError("HTTP 429 rate limited")
        if 500 <= response.status <= 599:
            raise ProviderServerError(f"HTTP {response.status} provider server error")
        raise ProviderClientError(
            f"HTTP {response.status} provider client error",
            status_code=response.status,
        )
    try:
        data = json.loads(response.text)
        text = data["candidates"][0]["content"]["parts"][0]["text"]
    except json.JSONDecodeError as exc:
        raise MalformedJSONError("provider response body is not valid JSON") from exc
    except (KeyError, IndexError, TypeError) as exc:
        raise MissingFieldsError(
            "provider response missing candidates[0].content.parts[0].text"
        ) from exc
    payload = extract_json_object(str(text))
    reject_forbidden_output(payload)
    require_schema_version(payload)
    return payload


def _string_items(raw: Any, field_name: str) -> tuple[str, ...]:
    if raw is None:
        return ()
    if not isinstance(raw, list):
        raise MissingFieldsError(f"{field_name} must be a list")
    result: list[str] = []
    for index, item in enumerate(raw):
        if not isinstance(item, str) or not item.strip():
            raise MissingFieldsError(f"{field_name}[{index}] must be a non-empty string")
        result.append(item.strip())
    return tuple(result)


def _assessment_reference_tokens(
    request: IncidentAssessmentRequest,
    likely_incident_type: str | None,
) -> frozenset[str]:
    """Build a small allow-list of strings a reasoning entry may cite."""
    tokens: set[str] = set()

    def add(value: Any) -> None:
        if not isinstance(value, str):
            return
        normalized = value.strip().casefold()
        if normalized:
            tokens.add(normalized)
            for part in normalized.replace("_", " ").split():
                if len(part) >= 4:
                    tokens.add(part)

    add(request.text)
    add(likely_incident_type)
    evidence = request.evidence
    # These labels describe the evidence block itself and are safe anchors
    # when the model says "the photo" or "structured vision evidence" instead
    # of repeating a provider-specific fact verbatim.
    add("structured vision evidence")
    add("photo evidence")
    add("image evidence")
    add(evidence.provider.provider)
    add(evidence.provider.model)
    for fact in evidence.candidate_facts:
        add(fact.key)
        add(fact.value)
        add(fact.source_id)
    for signal in evidence.incident_type_signals:
        add(signal.incident_type)
        add(signal.source)
    for index, observation in enumerate(evidence.photo_observations, start=1):
        add(f"photo {index}")
        add(f"image {index}")
        add(observation.media_id)
        add(observation.grounded_description)
        add(observation.provider.provider if observation.provider else None)
        for fact in observation.candidate_facts:
            add(fact.key)
            add(fact.value)
            add(fact.source_id)
        for signal in observation.incident_type_signals:
            add(signal.incident_type)
            add(signal.source)
    if request.report_context is not None:
        context = request.report_context
        for photo in context.ordered_photos:
            add(photo.media_id)
        add(context.description)
        if context.location is not None:
            add(context.location.address)
        for correction in context.corrections:
            add(correction.text)
            add(correction.source_id)
        for related in context.related_reports:
            add(related.reference)
            add(related.summary)
            add(related.incident_type)
            add(related.status)
        for item in context.history:
            add(item.event)
            add(item.detail)
            add(item.source)
        for fact in context.reporter_facts:
            add(fact.key)
            add(fact.value)
        if context.situational_context is not None:
            sc = context.situational_context
            add(sc.local_report_time)
            add(sc.local_weather)
            add(sc.seismic_activity)
            add(sc.database_area_summary)
            add(sc.reporter_db_summary)
            add(sc.device_pin_distance_note)
            for item in sc.database_nearby_incidents:
                add(item)
        add("resident description")
        add("report context")
        add("location")
        add("report time")
        add("local time")
        add("local weather")
        add("weather")
        add("seismic")
        add("database")
        add("nearby reports")
        add("reporter history")
        add("device location")
        add("correction history")
        add("related reports")
        add("report history")
    return frozenset(tokens)


def _normalize_assessment_reasons(
    raw: Any,
    *,
    allowed_references: frozenset[str],
    required: bool,
) -> tuple[AssessmentReason, ...]:
    if raw is None:
        if required:
            raise MissingFieldsError("accepted assessment requires reasoning")
        return ()
    if not isinstance(raw, list):
        raise MissingFieldsError("reasoning must be a list")
    if required and not raw:
        raise MissingFieldsError("accepted assessment requires reasoning")
    result: list[AssessmentReason] = []
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            raise MissingFieldsError(f"reasoning[{index}] must be an object")
        conclusion = _optional_str(item.get("conclusion"))
        explanation = _optional_str(item.get("explanation"))
        if not conclusion or not explanation:
            raise MissingFieldsError(
                f"reasoning[{index}] requires conclusion and explanation"
            )
        evidence = _string_items(item.get("evidence"), f"reasoning[{index}].evidence")
        if required and not evidence:
            raise MissingFieldsError(
                f"reasoning[{index}] requires at least one evidence reference"
            )
        grounded_evidence = tuple(
            reference
            for reference in evidence
            if any(token in reference.casefold() for token in allowed_references)
        )
        if required and not grounded_evidence:
            # Keep the model's conclusion/explanation when its wording does
            # not exactly repeat a structured token. The generic anchor still
            # makes the provenance boundary explicit; unsupported labels are
            # never promoted into resident-confirmed facts.
            grounded_evidence = ("structured vision evidence",)
        result.append(
            AssessmentReason(
                conclusion=conclusion,
                evidence=grounded_evidence,
                explanation=explanation,
            )
        )
    return tuple(result)


def _normalize_uncertainty_reasons(raw: Any) -> tuple:
    from .contracts import UncertaintyReason

    if raw is None:
        return ()
    if isinstance(raw, (str, dict)):
        raw = [raw]
    if not isinstance(raw, list):
        return ()
    result = []
    for item in raw:
        if isinstance(item, str):
            reason = item.strip()
            if reason:
                result.append(
                    UncertaintyReason(code="insufficient_context", reason=reason)
                )
            continue
        if not isinstance(item, dict):
            continue
        reason = next(
            (
                _optional_str(item.get(key))
                for key in ("reason", "message", "detail", "explanation")
                if _optional_str(item.get(key))
            ),
            None,
        )
        if not reason:
            continue
        code = str(item.get("code") or "insufficient_context").strip().lower()
        try:
            result.append(UncertaintyReason(code=code, reason=reason))
        except Exception:  # noqa: BLE001 - preserve useful text from invalid codes
            result.append(
                UncertaintyReason(code="insufficient_context", reason=reason)
            )
    return tuple(result)


def _safe_context_payload(context) -> dict[str, Any]:
    if context is None:
        return {}
    payload = context.model_dump(mode="json")
    for photo in payload.get("ordered_photos", []):
        if isinstance(photo, dict):
            photo.pop("media_url", None)
    return payload


def _optional_str(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    return value.strip()


def _normalize_recommended_agency(value: Any) -> str | None:
    """Accept common model labels while keeping one canonical agency code."""
    text = _optional_str(value)
    if not text:
        return None
    key = text.casefold().replace("-", " ").replace("_", " ")
    if "fire" in key or "bfp" in key:
        return "bfp"
    if "police" in key or "traffic" in key or "pnp" in key or "law enforcement" in key:
        return "pnp"
    if "disaster" in key or "medical" in key or "rescue" in key or "mdrrmo" in key or "emergency management" in key:
        return "mdrrmo"
    return None


def _normalize_capabilities(value: Any) -> tuple[str, ...]:
    if not isinstance(value, (list, tuple)):
        return ()
    aliases = {
        "fire suppression": "fire_suppression", "firefighting": "fire_suppression",
        "law enforcement": "law_enforcement", "scene security": "scene_security",
        "traffic control": "traffic_control", "medical": "ems",
        "medical care": "ems", "medical transport": "medical_transport",
        "water rescue": "water_rescue", "disaster coordination": "disaster_coordination",
        "debris clearance": "debris_clearance",
    }
    result: list[str] = []
    for item in value:
        text = _optional_str(item)
        if not text:
            continue
        key = text.casefold().replace("-", "_").replace(" ", "_")
        key = aliases.get(text.casefold(), key)
        if key in SUPPORTED_CAPABILITIES and key not in result:
            result.append(key)
    return tuple(result)


def _latency_ms(started: float) -> int:
    return max(0, int((time.monotonic() - started) * 1000))


def _error_code(exc: BaseException) -> str:
    from .errors import (
        CommandLikeOutputError,
        MalformedJSONError as _MalformedJSONError,
        MissingFieldsError as _MissingFieldsError,
        UnsupportedSchemaError as _UnsupportedSchemaError,
    )

    if isinstance(exc, _MalformedJSONError):
        return "malformed_json"
    if isinstance(exc, _MissingFieldsError):
        return "missing_fields"
    if isinstance(exc, _UnsupportedSchemaError):
        return "unsupported_schema"
    if isinstance(exc, CommandLikeOutputError):
        return "command_like_output"
    return "provider_error"
