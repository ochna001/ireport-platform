"""Gemini vision adapter for grounded multi-image evidence.

Read-only reference: ``C:\\Projects\\ireportAI-v1`` GeminiProvider
(``version1.1/ireport_ai/models/vlm_adapter.py``). Endpoint, model, and API
key are configurable; keys are never printed or logged.
"""

from __future__ import annotations

import base64
import json
import time
from pathlib import Path
from typing import Any, Callable

from ._class_map import CLASS_TO_AGENCY, VALID_CLASSES
from ._json_utils import extract_json_object, reject_forbidden_output, require_schema_version
from ._prompts import (
    load_prompt,
    runtime_now,
    with_common_runtime_rules,
    with_runtime_context,
)
from ._transport import (
    HttpResponse,
    call_with_model_fallback,
    default_http_get,
    default_http_post,
    no_sleep,
)
from .contracts import (
    Contradiction,
    IncidentTypeSignal,
    MediaReference,
    PhotoObservation,
    ProviderMetadata,
    SafetyFlag,
    UncertaintyReason,
    VisionWorkerRequest,
    VisionWorkerResult,
    WorkerFact,
    WorkerSettings,
)
from .errors import (
    MalformedJSONError,
    MissingFieldsError,
    ProviderClientError,
    ProviderError,
    ProviderRateLimitError,
    ProviderServerError,
    ProviderTimeoutError,
    UnsupportedMediaError,
    WorkerValidationError,
    is_retryable,
)

HttpPost = Callable[[str, dict[str, Any], dict[str, str], int], HttpResponse]
HttpGet = Callable[[str, dict[str, str] | None, int], bytes]

ALLOWED_QUALITY = ("clear", "unclear", "unsupported", "unknown")
ALLOWED_BANDS = ("low", "medium", "high")


def _normalize_facts(
    raw: Any,
    media_ids: tuple[str, ...],
    *,
    source: str,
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
        source_id = item.get("source_id")
        if not isinstance(key, str) or not key.strip():
            raise MissingFieldsError(f"candidate_fact {index} is missing key")
        if not isinstance(value, str) or not value.strip():
            raise MissingFieldsError(f"candidate_fact {index} is missing value")
        if not isinstance(source_id, str) or source_id not in media_ids:
            raise MissingFieldsError(
                f"candidate_fact {index} has source_id not present in the request"
            )
        band = item.get("confidence_band", "medium")
        if band not in ALLOWED_BANDS:
            raise MissingFieldsError(f"candidate_fact {index} has invalid confidence_band {band!r}")
        facts.append(
            WorkerFact(
                key=key.strip(),
                value=value.strip(),
                source_type=str(item.get("source_type") or source),
                source_id=source_id,
                confidence_band=band,
            )
        )
    return tuple(facts)


def _normalize_signals(raw: Any, source: str) -> tuple[IncidentTypeSignal, ...]:
    if raw is None:
        return ()
    if not isinstance(raw, list):
        raise MissingFieldsError("incident_type_signals must be a list")
    result: list[IncidentTypeSignal] = []
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            raise MissingFieldsError(f"incident_type_signal {index} is not an object")
        incident_type = item.get("incident_type")
        if incident_type is not None:
            if not isinstance(incident_type, str) or incident_type not in VALID_CLASSES:
                raise MissingFieldsError(
                    f"incident_type_signal {index} has invalid incident_type {incident_type!r}"
                )
        confidence = item.get("confidence", 0.0)
        if not isinstance(confidence, (int, float)) or not (0.0 <= float(confidence) <= 1.0):
            # A malformed advisory signal must not discard the rest of a valid
            # vision response. Keep it explicitly uncertain and let the
            # coordinator continue without treating it as a classification.
            confidence = 0.0
            incident_type = None
            uncertain = True
        else:
            uncertain = bool(item.get("uncertain", False))
        if uncertain:
            incident_type = None
        result.append(
            IncidentTypeSignal(
                incident_type=incident_type,
                confidence=float(confidence),
                source=str(item.get("source") or source),
                uncertain=uncertain,
            )
        )
    return tuple(result)


def _derive_agency(signals: tuple[IncidentTypeSignal, ...]) -> str | None:
    for signal in signals:
        if signal.incident_type is not None and not signal.uncertain:
            return CLASS_TO_AGENCY.get(signal.incident_type)
    return None


def _explicit_non_emergency_context(
    facts: tuple[WorkerFact, ...],
) -> bool:
    """Recognize explicit context without equating a merely clear image to normal."""
    markers = (
        "normal_or_non_emergency",
        "normal scene",
        "non-emergency",
        "non emergency",
        "routine activity",
        "everyday activity",
        "video playback",
        "video game",
        "gameplay",
        "movie",
        "film scene",
        "television broadcast",
        "tv broadcast",
    )
    observations = " ".join(
        f"{fact.key} {fact.value}".casefold() for fact in facts
    )
    return any(marker in observations for marker in markers)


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
        result.append(SafetyFlag(flag=item["flag"], severity=severity, guidance=item.get("guidance")))
    return tuple(result)


def _normalize_uncertainty_reasons(raw: Any) -> tuple[UncertaintyReason, ...]:
    if raw is None:
        return ()
    if isinstance(raw, (str, dict)):
        raw = [raw]
    if not isinstance(raw, list):
        return ()
    reasons: list[UncertaintyReason] = []
    for item in raw:
        if isinstance(item, str):
            reason = item.strip()
            if reason:
                reasons.append(UncertaintyReason(code="validation_error", reason=reason))
            continue
        if not isinstance(item, dict):
            continue
        reason = next(
            (
                str(item.get(key)).strip()
                for key in ("reason", "message", "detail", "explanation")
                if item.get(key) is not None and str(item.get(key)).strip()
            ),
            "",
        )
        if not reason:
            continue
        code = str(item.get("code") or "validation_error").strip().lower()
        try:
            reasons.append(UncertaintyReason(code=code, reason=reason))
        except Exception:  # Invalid provider codes retain their useful explanation.
            reasons.append(UncertaintyReason(code="validation_error", reason=reason))
    return tuple(reasons)


def _normalize_photo_observations(
    raw: Any,
    request: VisionWorkerRequest,
    provider: ProviderMetadata,
    *,
    fallback_facts: tuple[WorkerFact, ...],
    fallback_signals: tuple[IncidentTypeSignal, ...],
    fallback_quality: str,
    fallback_contradictions: tuple[Contradiction, ...],
    fallback_uncertainty: tuple[UncertaintyReason, ...],
) -> tuple[PhotoObservation, ...]:
    """Validate provider evidence as one complete, request-ordered photo set.

    Older Gemini responses had only turn-level fields.  They remain readable by
    deterministically projecting grounded facts to their source photo.  New
    responses must provide every requested media id exactly once.
    """
    media_ids = tuple(media.media_id for media in request.media)
    if raw is None:
        only_media_id = media_ids[0] if len(media_ids) == 1 else None
        observations: list[PhotoObservation] = []
        for media_id in media_ids:
            facts = tuple(fact for fact in fallback_facts if fact.source_id == media_id)
            # Legacy turn-level signals are only honestly attributable when one
            # image was requested.  They remain on the aggregate otherwise.
            signals = fallback_signals if media_id == only_media_id else ()
            observations.append(
                PhotoObservation(
                    media_id=media_id,
                    # This is compatibility evidence, not a fabricated claim
                    # that the historical aggregate response assessed this
                    # specific photo.
                    accepted=False,
                    grounded_description=_description_from_facts(facts),
                    candidate_facts=facts,
                    incident_type_signals=signals,
                    image_quality=fallback_quality,
                    contradictions=fallback_contradictions if only_media_id else (),
                    uncertainty_reasons=(
                        fallback_uncertainty
                        if fallback_uncertainty
                        else (
                            UncertaintyReason(
                                code="validation_error",
                                reason="legacy aggregate response did not provide per-photo evidence",
                            ),
                        )
                    ),
                    provider_provenance=(provider,),
                    provider=provider,
                )
            )
        return tuple(observations)
    if isinstance(raw, dict):
        nested = next(
            (
                raw.get(key)
                for key in ("photo_observations", "observations", "photos", "items")
                if isinstance(raw.get(key), (list, dict))
            ),
            None,
        )
        if nested is not None:
            raw = nested
        if isinstance(raw, dict):
            if raw and all(isinstance(value, dict) for value in raw.values()) and set(raw).issubset(set(media_ids)):
                raw = [dict(value, media_id=key) for key, value in raw.items()]
            else:
                raw = [raw]
    if not isinstance(raw, list):
        raw = []
    by_media_id: dict[str, dict[str, Any]] = {}
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            continue
        media_id = item.get("media_id")
        if (not isinstance(media_id, str) or not media_id.strip()) and len(media_ids) == 1:
            media_id = media_ids[0]
            item = {**item, "media_id": media_id}
        if not isinstance(media_id, str) or media_id not in media_ids:
            continue
        if media_id in by_media_id:
            continue
        by_media_id[media_id] = item

    for media_id in media_ids:
        if media_id not in by_media_id:
            by_media_id[media_id] = {
                "media_id": media_id,
                "accepted": bool(fallback_facts or fallback_signals),
                "grounded_description": _description_from_facts(
                    tuple(fact for fact in fallback_facts if fact.source_id == media_id)
                ),
                "candidate_facts": [
                    fact.model_dump(mode="json")
                    for fact in fallback_facts
                    if fact.source_id == media_id
                ],
                "incident_type_signals": [
                    signal.model_dump(mode="json") for signal in fallback_signals
                ] if len(media_ids) == 1 else [],
                "image_quality": fallback_quality,
                "uncertainty_reasons": [
                    reason.model_dump(mode="json") for reason in fallback_uncertainty
                ],
            }

    observations: list[PhotoObservation] = []
    for media_id in media_ids:
        item = by_media_id[media_id]
        accepted = item.get("accepted")
        if not isinstance(accepted, bool):
            raise MissingFieldsError(f"photo_observation {media_id!r} is missing accepted")
        quality = item.get("image_quality", "unknown")
        if quality not in ALLOWED_QUALITY:
            raise MissingFieldsError(
                f"photo_observation {media_id!r} has invalid image_quality {quality!r}"
            )
        description = item.get("grounded_description")
        if description is not None and (not isinstance(description, str) or not description.strip()):
            raise MissingFieldsError(
                f"photo_observation {media_id!r} has invalid grounded_description"
            )
        facts = _normalize_facts(item.get("candidate_facts"), media_ids, source="gemini")
        if any(fact.source_id != media_id for fact in facts):
            raise MissingFieldsError(
                f"photo_observation {media_id!r} contains a fact from another photo"
            )
        uncertainty = _normalize_uncertainty_reasons(item.get("uncertainty_reasons"))
        if not accepted and not uncertainty:
            uncertainty = (
                UncertaintyReason(
                    code="unclear_media",
                    reason="provider could not produce reliable evidence for this photo",
                ),
            )
        observations.append(
            PhotoObservation(
                media_id=media_id,
                accepted=accepted,
                grounded_description=description.strip() if isinstance(description, str) else None,
                candidate_facts=facts,
                incident_type_signals=_normalize_signals(
                    item.get("incident_type_signals"), source="gemini"
                ),
                image_quality=quality,
                contradictions=_normalize_contradictions(item.get("contradictions")),
                uncertainty_reasons=uncertainty,
                provider_provenance=(provider,),
                provider=provider,
            )
        )
    return tuple(observations)


def _description_from_facts(facts: tuple[WorkerFact, ...]) -> str | None:
    """Best-effort compatibility bridge; never invent a description."""
    if not facts:
        return None
    return "; ".join(fact.value for fact in facts)


class GeminiVisionWorker:
    """Typed vision adapter backed by the Gemini generateContent API."""

    def __init__(
        self,
        settings: WorkerSettings | None = None,
        *,
        http_post: HttpPost | None = None,
        http_get: HttpGet | None = None,
        sleep: Callable[[float], None] | None = None,
    ) -> None:
        self.settings = settings or WorkerSettings()
        self.http_post = http_post or default_http_post
        self.http_get = http_get or default_http_get
        self.sleep = sleep if sleep is not None else (time.sleep if self.http_post is default_http_post else no_sleep)
        self._prompt = load_prompt("gemini_vision_v1.txt")

    def analyze(self, request: VisionWorkerRequest) -> VisionWorkerResult:
        result = self._analyze_once(request)
        if any(reason.code == "malformed_json" for reason in result.uncertainty_reasons):
            # One fresh generation for syntactically broken JSON only. Do not
            # retry transport failures, forbidden output or unsupported media.
            retry = self._analyze_once(request)
            return retry.model_copy(update={"provider": retry.provider.model_copy(update={
                "retry_count": result.provider.retry_count + retry.provider.retry_count + 1,
                "notes": (*retry.provider.notes, "malformed_json_retry=1"),
            })})
        return result

    def _analyze_once(self, request: VisionWorkerRequest) -> VisionWorkerResult:
        started = time.monotonic()
        if len(request.media) > self.settings.gemini_max_media:
            return self._uncertain(
                started,
                code="media_limit_exceeded",
                reason=f"request contains more than {self.settings.gemini_max_media} media references",
                request=request,
            )
        if not (self.settings.gemini_api_key or self.settings.gemini_api_key_backup) and self.http_post is default_http_post:
            return self._uncertain(
                started,
                code="credential_missing",
                reason="Gemini API key is not configured",
                request=request,
            )
        try:
            payload, retries, backup_key, model, notes = call_with_model_fallback(
                lambda model, key: self._call_once(request, api_key=key, model=model),
                (self.settings.gemini_model, *self.settings.gemini_fallback_models),
                self.settings.gemini_api_key or self.settings.gemini_api_key_backup,
                self.settings.gemini_api_key_backup if self.settings.gemini_api_key else "",
                max_retries=self.settings.gemini_max_retries,
                delay_seconds=self.settings.gemini_retry_delay_seconds,
                sleep=self.sleep,
                retryable=is_retryable,
            )
        except WorkerValidationError as exc:
            return self._uncertain_from_exception(started, exc, request)
        except ProviderError as exc:
            return self._uncertain_from_exception(started, exc, request)
        provider = ProviderMetadata(
            provider="gemini",
            model=model,
            latency_ms=_latency_ms(started),
            retry_count=retries,
            notes=notes + (("used_backup_key",) if backup_key else ()),
        )
        try:
            return self._normalize(payload, request, provider)
        except WorkerValidationError as exc:
            return self._uncertain_from_exception(started, exc, request, provider_metadata=provider)

    def _call_once(
        self, request: VisionWorkerRequest, *, api_key: str | None = None, model: str | None = None
    ) -> dict[str, Any]:
        now = runtime_now()
        key = api_key if api_key is not None else self.settings.gemini_api_key
        parts: list[dict[str, Any]] = [
            {"text": with_common_runtime_rules(self._prompt, now=now)},
            {"text": with_runtime_context(self._build_user_text(request), now=now)},
        ]
        for media in request.media:
            encoded = self._resolve_media(media)
            part = {"inline_data": {"mime_type": media.mime_type, "data": encoded}}
            if media.mime_type.startswith("video/"):
                part["video_metadata"] = {"fps": 2}
            parts.append(part)
        payload = {
            "contents": [{"parts": parts}],
            "generationConfig": {
                "temperature": 0.1,
                "response_mime_type": "application/json",
            },
        }
        url = (
            f"{self.settings.gemini_base_url}/v1beta/models/{model or self.settings.gemini_model}"
            f":generateContent?key={key}"
        )
        response = self.http_post(
            url, payload, {"Content-Type": "application/json"}, self.settings.gemini_timeout_seconds
        )
        return _parse_gemini(response)

    def _resolve_media(self, media: MediaReference) -> str:
        if media.media_path:
            try:
                data = Path(media.media_path).read_bytes()
            except OSError as exc:
                raise UnsupportedMediaError(f"cannot read media {media.media_id}: {exc}") from exc
            return base64.b64encode(data).decode("ascii")
        if media.media_url:
            if self.http_get is default_http_get:
                raw = self.http_get(
                    media.media_url, None, self.settings.gemini_timeout_seconds,
                    allowed_hosts=self.settings.media_allowed_hosts,
                    max_bytes=self.settings.media_max_download_bytes,
                )
            else:
                raw = self.http_get(media.media_url, None, self.settings.gemini_timeout_seconds)
            return base64.b64encode(raw).decode("ascii")
        raise UnsupportedMediaError(f"media {media.media_id} has no resolvable source")

    def _build_user_text(self, request: VisionWorkerRequest) -> str:
        lines = [f"Analyze these {len(request.media)} image(s) as one turn."]
        for media in request.media:
            lines.append(f"- media_id: {media.media_id}")
        if request.text:
            lines.append(f"Resident text: {request.text}")
        return "\n".join(lines)

    def _normalize(
        self,
        payload: dict[str, Any],
        request: VisionWorkerRequest,
        provider: ProviderMetadata,
    ) -> VisionWorkerResult:
        quality = payload.get("image_quality", "unknown")
        if quality not in ALLOWED_QUALITY:
            raise MissingFieldsError(f"invalid image_quality {quality!r}")
        media_ids = tuple(media.media_id for media in request.media)
        facts = _normalize_facts(payload.get("candidate_facts"), media_ids, source="gemini")
        signals = _normalize_signals(payload.get("incident_type_signals"), source="gemini")
        contradictions = _normalize_contradictions(payload.get("contradictions"))
        uncertainty = _normalize_uncertainty_reasons(payload.get("uncertainty_reasons"))
        # A recognizable ordinary scene or explicit screen/game/movie context is
        # positive non-emergency evidence, not missing evidence. This narrowly
        # repairs uncertain/absent signals only when Gemini supplied that context
        # in grounded candidate facts; image clarity alone is never sufficient.
        if quality == "clear" and _explicit_non_emergency_context(facts):
            signals = (
                IncidentTypeSignal(
                    incident_type="normal_or_non_emergency",
                    confidence=0.85,
                    source="gemini_scene_context",
                    uncertain=False,
                ),
            )
        photo_observations = _normalize_photo_observations(
            payload.get("photo_observations"),
            request,
            provider,
            fallback_facts=facts,
            fallback_signals=signals,
            fallback_quality=quality,
            fallback_contradictions=contradictions,
            fallback_uncertainty=uncertainty,
        )
        return VisionWorkerResult(
            schema_version="1.0",
            accepted=True,
            candidate_facts=facts,
            incident_type_signals=signals,
            missing_facts=tuple(str(item) for item in payload.get("missing_facts") or []),
            contradictions=contradictions,
            uncertainty_reasons=uncertainty,
            safety_flags=_normalize_safety_flags(payload.get("safety_flags")),
            image_quality=quality,
            recommended_agency=_derive_agency(signals),
            resident_reply=_optional_str(payload.get("resident_reply")),
            photo_observations=photo_observations,
            provider=provider,
        )

    def _uncertain(
        self,
        started: float,
        *,
        code: str,
        reason: str,
        retry_count: int = 0,
        request: VisionWorkerRequest | None = None,
        provider_metadata: ProviderMetadata | None = None,
    ) -> VisionWorkerResult:
        provider = provider_metadata or ProviderMetadata(
            provider="gemini",
            model=self.settings.gemini_model,
            latency_ms=_latency_ms(started),
            retry_count=retry_count,
        )
        uncertainty = UncertaintyReason(code=code, reason=reason)
        return VisionWorkerResult(
            schema_version="1.0",
            accepted=False,
            image_quality="unclear",
            uncertainty_reasons=(uncertainty,),
            photo_observations=tuple(
                PhotoObservation(
                    media_id=media.media_id,
                    accepted=False,
                    image_quality="unclear",
                    uncertainty_reasons=(uncertainty,),
                    provider_provenance=(provider,),
                    provider=provider,
                )
                for media in (request.media if request is not None else ())
            ),
            provider=provider,
        )

    def _uncertain_from_exception(
        self, started: float, exc: BaseException, request: VisionWorkerRequest, *, provider_metadata: ProviderMetadata | None = None
    ) -> VisionWorkerResult:
        return self._uncertain(
            started,
            code=_error_code(exc),
            reason=str(exc),
            retry_count=getattr(exc, "retry_count", 0),
            request=request,
            provider_metadata=provider_metadata or ProviderMetadata(
                provider='gemini', model=getattr(exc, 'provider_model', self.settings.gemini_model),
                latency_ms=_latency_ms(started), retry_count=getattr(exc, 'retry_count', 0),
                notes=getattr(exc, 'provider_notes', ()),
            ),
        )


def _parse_gemini(response: HttpResponse) -> dict[str, Any]:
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
        text = data["candidates"][0]["content"]["parts"][0]["text"]
    except (KeyError, IndexError, TypeError) as exc:
        raise MissingFieldsError("provider response missing candidates[0].content.parts[0].text") from exc
    payload = extract_json_object(str(text))
    reject_forbidden_output(payload)
    require_schema_version(payload)
    return payload


def _optional_str(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    return value.strip()


def _latency_ms(started: float) -> int:
    return max(0, int((time.monotonic() - started) * 1000))


def _error_code(exc: BaseException) -> str:
    from .errors import (
        CommandLikeOutputError,
        MalformedJSONError as _MalformedJSONError,
        MissingFieldsError as _MissingFieldsError,
        UnsupportedMediaError as _UnsupportedMediaError,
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
    if isinstance(exc, _UnsupportedMediaError):
        return "unsupported_media"
    return "provider_error"
