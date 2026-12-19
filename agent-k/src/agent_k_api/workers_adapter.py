"""Real Phase 2 worker ports for the local Phase 4 runtime.

The pure core emits ``AnalyzeEvidence`` / ``AnswerGeneralQuestion`` effects that
carry only identifiers (``media_ids``), never URLs or resident prose. This module
is the transport-side adapter that resolves those identifiers against the
evidence context the resident client already submitted as facts, calls the real
untrusted workers, and normalizes their output back into the exact Phase 1 event
shapes the core accepts.

Nothing here is authoritative: worker output stays candidate/observational, an
unknown classification never becomes an agency, and no provider metadata,
confidence value, or provider name is ever placed in a coordinator field that a
resident can see.
"""

from __future__ import annotations

import json
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

from agent_k_core.media_provenance import GALLERY_RECENT_SECONDS, GALLERY_UPLOAD_REASONS, PHOTO_SOURCES
from agent_k_core.models import (
    AnalyzeEvidence,
    AnswerGeneralQuestion,
    ReasoningWorkerResult as Phase1ReasoningResult,
    TurnInterpreted as Phase1TurnInterpretation,
    VisionWorkerResult as Phase1VisionResult,
)

MEDIA_FACT_PREFIX = "media_url:"
DESCRIPTION_FACT_KEYS = ("description", "resident_description")
REPORT_TIME_FACT_KEYS = ("report_time", "reported_at", "incident_reported_at")
REPORTER_DISTANCE_FACT_KEYS = (
    "reporter_to_incident_distance_meters",
    "reporter_distance_meters",
)
CORRECTION_FACT_KEYS = ("correction", "description_correction")
RELEVANT_REPORTER_FACT_KEYS = frozenset(
    {
        "reporter_age",
        "reporter_role",
        "reporter_relationship_to_incident",
        "reporter_safety_status",
        "reporter_mobility",
        "reporter_accessibility_needs",
        "reporter_is_witness",
    }
)
logger = logging.getLogger("agent_k_api")
REQUIRED_LOCATION_FACT_KEYS = frozenset(
    {"latitude", "longitude", "location_address"}
)
LOCATION_MISSING_TERMS = (
    "address",
    "coordinates",
    "exact location",
    "precise location",
    "specific location",
    "current location",
    "real-world location",
    "real world location",
    "gps",
    "landmark",
    "street",
    "where",
)


def _nonempty(value) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    return value.strip()


def _float_value(value, minimum: float, maximum: float | None = None) -> float | None:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    if parsed < minimum or (maximum is not None and parsed > maximum):
        return None
    return parsed


def _first_float(values, keys, *, minimum=0, maximum=None) -> float | None:
    for key in keys:
        parsed = _float_value(values.get(key), minimum, maximum)
        if parsed is not None:
            return parsed
    return None


def _datetime_value(value) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    cleaned = value.strip()
    if cleaned.endswith("Z"):
        cleaned = f"{cleaned[:-1]}+00:00"
    try:
        return datetime.fromisoformat(cleaned)
    except ValueError:
        return None


def _first_datetime(values, keys) -> datetime | None:
    for key in keys:
        parsed = _datetime_value(values.get(key))
        if parsed is not None:
            return parsed
    return None


def _validated_json_items(raw, model_type) -> tuple:
    """Parse an optional coordinator JSON fact; malformed entries stay absent."""
    if not isinstance(raw, str) or not raw.strip():
        return ()
    try:
        items = json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return ()
    if not isinstance(items, list):
        return ()
    result = []
    for item in items:
        if not isinstance(item, dict):
            continue
        candidate = dict(item)
        for key in ("reported_at", "occurred_at"):
            if key in candidate:
                candidate[key] = _datetime_value(candidate[key])
        if "distance_meters" in candidate:
            candidate["distance_meters"] = _float_value(
                candidate["distance_meters"], 0
            )
        try:
            result.append(model_type.model_validate(candidate))
        except Exception:  # noqa: BLE001 - optional untrusted context is skipped
            continue
    return tuple(result)


@dataclass
class EvidenceContext:
    """Per-report evidence the transport learned from resident-submitted facts."""

    media_urls: dict[str, str] = field(default_factory=dict)
    text: str | None = None
    fact_values: dict[str, str] = field(default_factory=dict)
    fact_entries: list[tuple[str, str, str | None]] = field(default_factory=list)

    @property
    def has_complete_location(self) -> bool:
        """Whether trusted resident facts contain a complete location tuple."""
        return all(
            bool(self.fact_values.get(key, "").strip())
            for key in REQUIRED_LOCATION_FACT_KEYS
        )

    def to_report_context(
        self,
        *,
        media_ids=(),
        current_state=None,
        related_reports=None,
        report_time_fallback=None,
    ):
        """Build immutable analysis context using only values actually supplied."""
        from agent_k_workers.contracts import (
            RelatedReport,
            ReportContext,
            ReportCorrection,
            ReportHistoryEntry,
            ReportLocation,
            ReportPhoto,
            ReporterFact,
        )

        report_time = _first_datetime(self.fact_values, REPORT_TIME_FACT_KEYS) or report_time_fallback
        photos = []
        for position, media_id in enumerate(media_ids):
            captured_at = _first_datetime(self.fact_values, (
                f"photo_captured_at:{media_id}", f"media_captured_at:{media_id}", f"photo_time:{media_id}",
            ))
            source = self.fact_values.get(f"photo_source:{media_id}")
            reason = self.fact_values.get(f"gallery_upload_reason:{media_id}")
            attached_at = _datetime_value(self.fact_values.get(f"photo_attached_at:{media_id}"))
            reference_time = attached_at or report_time
            gallery_recent = None
            if source == "gallery" and captured_at and reference_time and captured_at.tzinfo and reference_time.tzinfo:
                gallery_recent = 0 <= (reference_time - captured_at).total_seconds() <= GALLERY_RECENT_SECONDS
            photos.append(ReportPhoto(
                media_id=media_id,
                position=position,
                media_url=self.media_urls.get(media_id),
                captured_at=captured_at,
                attached_at=attached_at,
                photo_source=source if source in PHOTO_SOURCES else None,
                gallery_upload_reason=reason if source == "gallery" and reason in GALLERY_UPLOAD_REASONS else None,
                gallery_recent=gallery_recent,
            ))
        corrections_list: list[ReportCorrection] = []
        description_seen = False
        for key, value, source_id in self.fact_entries:
            is_description_correction = key in DESCRIPTION_FACT_KEYS and description_seen
            if key in DESCRIPTION_FACT_KEYS:
                description_seen = True
            if not (key in CORRECTION_FACT_KEYS or key.startswith("correction:") or is_description_correction):
                continue
            corrections_list.append(
                ReportCorrection(
                    text=value,
                    corrected_at=_datetime_value(
                        self.fact_values.get(f"correction_time:{source_id}")
                        if source_id
                        else None
                    ) or _datetime_value(
                        self.fact_values.get(f"correction_time:{key.split(':', 1)[1]}")
                        if key.startswith("correction:") and ":" in key
                        else None
                    ),
                    source_id=source_id,
                )
            )
        corrections = tuple(corrections_list)
        latitude = _float_value(self.fact_values.get("latitude"), -90, 90)
        longitude = _float_value(self.fact_values.get("longitude"), -180, 180)
        address = (
            _nonempty(self.fact_values.get("location_address_override"))
            or _nonempty(self.fact_values.get("location_address"))
        )
        location = (
            ReportLocation(latitude=latitude, longitude=longitude, address=address)
            if latitude is not None or longitude is not None or address is not None
            else None
        )
        reporter_facts = tuple(
            ReporterFact(key=key, value=value)
            for key, value in self.fact_values.items()
            if key in RELEVANT_REPORTER_FACT_KEYS and _nonempty(value)
        )
        state_value = getattr(current_state, "value", current_state)
        return ReportContext(
            ordered_photos=tuple(photos),
            description=_nonempty(self.text),
            occurred_at_text=_nonempty(self.fact_values.get("occurred_at_text")),
            corrections=corrections,
            location=location,
            report_time=report_time,
            reporter_to_incident_distance_meters=_first_float(
                self.fact_values, REPORTER_DISTANCE_FACT_KEYS, minimum=0
            ),
            reporter_facts=reporter_facts,
            related_reports=(
                tuple(related_reports)
                if related_reports is not None
                else _validated_json_items(self.fact_values.get("related_reports"), RelatedReport)
            ),
            history=_validated_json_items(
                self.fact_values.get("report_history"), ReportHistoryEntry
            ),
            current_state=_nonempty(state_value),
        )


class EvidenceRegistry:
    """Maps ``(conversation_id, report_scope_id)`` to its resident evidence.

    Populated only from facts the resident actually submitted through the strict
    event contract. Scoped per report so a new report can never resolve the
    previous report's media.
    """

    def __init__(self) -> None:
        self._contexts: dict[tuple[str, str], EvidenceContext] = {}

    def record_facts(self, *, conversation_id: str, report_scope_id: str, facts) -> None:
        context = self._contexts.setdefault(
            (conversation_id, report_scope_id), EvidenceContext()
        )
        for fact in facts:
            if fact.value:
                context.fact_values[fact.key] = fact.value
                entry = (fact.key, fact.value, fact.source_id or None)
                if entry not in context.fact_entries:
                    context.fact_entries.append(entry)
            if fact.key.startswith(MEDIA_FACT_PREFIX):
                media_id = fact.key[len(MEDIA_FACT_PREFIX) :].strip()
                if media_id and fact.value:
                    # Only approved object-storage references enter the provider
                    # evidence context. This includes the resident app's public
                    # incident-media bucket and signed private-bucket URLs. The
                    # transport repeats validation after DNS resolution before
                    # fetching.
                    from agent_k_workers._transport import validate_media_url
                    try:
                        validate_media_url(fact.value)
                    except Exception:  # noqa: BLE001 - untrusted media is ignored
                        continue
                    context.media_urls[media_id] = fact.value
            elif fact.key in DESCRIPTION_FACT_KEYS and fact.value:
                context.text = fact.value

    def context(self, *, conversation_id: str, report_scope_id: str) -> EvidenceContext:
        return self._contexts.get(
            (conversation_id, report_scope_id), EvidenceContext()
        )

    def forget(self, *, conversation_id: str, report_scope_id: str) -> None:
        self._contexts.pop((conversation_id, report_scope_id), None)


class RealReasoningPort:
    """Answer a resident's general question with the real reasoning worker."""

    def __init__(self, *, worker, registry: EvidenceRegistry) -> None:
        self._worker = worker
        self._registry = registry

    def answer(self, effect: AnswerGeneralQuestion) -> Phase1ReasoningResult:
        from agent_k_workers.contracts import ReasoningWorkerRequest
        from agent_k_workers.normalize import to_phase1_reasoning_result

        request = ReasoningWorkerRequest(
            conversation_id=effect.conversation_id,
            report_scope_id=effect.report_scope_id,
            operation_id=effect.operation_id,
            text=effect.question,
            report_context=self._registry.context(
                conversation_id=effect.conversation_id,
                report_scope_id=effect.report_scope_id,
            ).to_report_context(current_state=effect.expected_state),
        )
        result = self._worker.analyze(request)
        return to_phase1_reasoning_result(
            result,
            event_id=f"{effect.effect_id}:reasoning",
            conversation_id=effect.conversation_id,
            created_at=effect.created_at,
            report_scope_id=effect.report_scope_id,
            operation_id=effect.operation_id,
            expected_state=effect.expected_state,
        )

    def assess(self, request):
        """Expose the structured contextual pass for direct adapter callers."""
        assessor = getattr(self._worker, "assess", None)
        if not callable(assessor):
            return None
        return assessor(request)

    def interpret(self, effect) -> Phase1TurnInterpretation:
        """Interpret a raw resident turn before any deterministic policy applies."""
        from agent_k_workers.contracts import ReasoningWorkerRequest, WorkerFact
        from agent_k_workers.normalize import to_phase1_turn_interpretation

        request = ReasoningWorkerRequest(
            conversation_id=effect.conversation_id,
            report_scope_id=effect.report_scope_id,
            operation_id=effect.operation_id,
            text=effect.text,
            facts=tuple(self._worker_facts(effect)),
            media_ids=tuple(effect.media_ids or ()),
            clarification_question=effect.clarification_question,
            report_context=self._registry.context(
                conversation_id=effect.conversation_id,
                report_scope_id=effect.report_scope_id,
            ).to_report_context(
                media_ids=tuple(effect.media_ids or ()),
                current_state=effect.expected_state,
            ),
        )
        result = self._worker.analyze(request)
        return to_phase1_turn_interpretation(
            result,
            event_id=f"{effect.effect_id}:interpretation",
            conversation_id=effect.conversation_id,
            created_at=effect.created_at,
            report_scope_id=effect.report_scope_id,
            operation_id=effect.operation_id,
            expected_state=effect.expected_state,
        )

    @staticmethod
    def _worker_facts(effect) -> tuple:
        """Carry the coordinator's effective facts into the reasoning request."""
        from agent_k_workers.contracts import WorkerFact

        result: list[WorkerFact] = []
        for fact in effect.facts or ():
            try:
                result.append(
                    WorkerFact(
                        key=fact.key,
                        value=fact.value,
                        source_type=fact.source_type,
                        source_id=fact.source_id or None,
                        confidence_band=(
                            fact.confidence_band.value if fact.confidence_band else "medium"
                        ),
                    )
                )
            except Exception:  # noqa: BLE001 - never let a malformed fact break interpretation
                continue
        return tuple(result)


class RealVisionPort:
    """Analyze resident evidence with the real vision (and text) workers.

    Media path: Gemini describes the scene and SigLIP2+MLP contributes a local
    classification signal. When both are confident and disagree, the merged
    result asks a clarification question instead of guessing an agency.

    Text-only path: the reasoning worker extracts candidate facts. A report with
    no media is still a valid report, and a scene that is simply normal is never
    forced into an agency.
    """

    def __init__(
        self,
        *,
        gemini,
        siglip=None,
        reasoning=None,
        settings=None,
        registry: EvidenceRegistry,
        related_report_retriever=None,
        video=None,
        environmental_checker=None,
    ) -> None:
        self._gemini = gemini
        self._siglip = siglip
        self._reasoning = reasoning
        self._settings = settings
        self._registry = registry
        self._related_report_retriever = related_report_retriever
        self._environmental_checker = environmental_checker
        from agent_k_workers.vision_video import GeminiVideoWorker
        self._video = video if video is not None else GeminiVideoWorker(settings)

    def analyze(self, effect: AnalyzeEvidence) -> Phase1VisionResult:
        from agent_k_workers.normalize import to_phase1_vision_result

        context = self._registry.context(
            conversation_id=effect.conversation_id,
            report_scope_id=effect.report_scope_id,
        )
        worker_result = (
            self._analyze_media(effect, context)
            if effect.media_ids
            else self._analyze_text(effect, context)
        )
        # This final boundary is authoritative for every worker branch and merge.
        # A provider may not reopen location when the trusted resident facts for
        # this exact report scope already contain the complete location tuple.
        worker_result = _remove_satisfied_missing_facts(worker_result, context)
        worker_result = self._attach_contextual_assessment(
            worker_result, effect=effect, context=context
        )
        return to_phase1_vision_result(
            worker_result,
            event_id=f"{effect.effect_id}:vision",
            conversation_id=effect.conversation_id,
            created_at=effect.created_at,
            report_scope_id=effect.report_scope_id,
            operation_id=effect.operation_id,
            expected_state=effect.expected_state,
        )

    def _attach_contextual_assessment(self, worker_result, *, effect, context):
        """Run Agent K's contextual pass over the complete evidence bundle."""
        from agent_k_workers.contracts import (
            IncidentAssessment,
            IncidentAssessmentRequest,
            ProviderMetadata,
            UncertaintyReason,
            RelatedReport,
        )

        assess = getattr(self._reasoning, "assess", None)
        related_reports = list(context.to_report_context().related_reports)
        if self._related_report_retriever is not None:
            from agent_k_tools.related import RelatedReportQuery

            likely_type = next((
                signal.incident_type for signal in worker_result.incident_type_signals
                if signal.incident_type and not signal.uncertain
            ), None)
            location = context.to_report_context().location
            try:
                matches = self._related_report_retriever.find_related_reports(RelatedReportQuery(
                    description=context.text or "",
                    latitude=location.latitude if location else None,
                    longitude=location.longitude if location else None,
                    location_address=location.address if location else None,
                    report_time=_first_datetime(context.fact_values, REPORT_TIME_FACT_KEYS) or effect.created_at,
                    incident_type=likely_type,
                    exclude_incident_id=context.fact_values.get("incident_id"),
                ))
                for match in matches:
                    related_reports.append(RelatedReport(
                        reference=match.reference,
                        relationship=match.relationship_category.replace("_", " "),
                        relationship_category=match.relationship_category,
                        summary=match.summary,
                        incident_type=match.incident_type,
                        status=match.status,
                        distance_meters=match.distance_meters,
                        minutes_apart=match.minutes_apart,
                        description_similarity=match.description_similarity,
                        visual_similarity=match.visual_similarity,
                        shared_landmarks=match.shared_landmarks,
                        matching_signals=match.matching_signals,
                        reported_at=match.reported_at,
                        explanation=match.explanation,
                    ))
            except Exception as exc:  # noqa: BLE001 - retrieval cannot block assessment
                logger.warning(
                    "related-report retrieval unavailable",
                    extra={"extra": {"error_type": type(exc).__name__}},
                )
        deduplicated = tuple({item.reference: item for item in related_reports}.values())
        # Nearby submissions are separate events until there is evidence of a
        # relationship. Repeated photo-only boilerplate is not such evidence.
        import re
        meaningful_account = bool(context.text and not re.fullmatch(r"Photo report with \d+ photos? and no written description\.?", context.text.strip(), re.I))
        assessment_related = tuple(item for item in deduplicated if
            item.relationship_category != "potentially_unrelated_nearby_report" and (
                item.relationship_category == "corroborating_report" or
                (item.visual_similarity or 0) >= 0.9 or
                (meaningful_account and (item.description_similarity or 0) >= 0.7)))
        from agent_k_workers.environmental_checks import (
            fetch_environmental_context,
            format_situational_context,
            should_fetch_seismic_context,
        )
        from agent_k_workers.response_requirements import response_sources
        from agent_k_workers.verification import build_verification_flags

        sources = response_sources(context)
        base_context = context.to_report_context(
            media_ids=effect.media_ids,
            current_state=effect.expected_state,
            related_reports=assessment_related,
            report_time_fallback=effect.created_at,
        )
        vision_type = _confident_label(worker_result)
        loc = base_context.location
        has_coords = loc is not None and loc.latitude is not None and loc.longitude is not None
        nearby_same_event_reports = sum(
            1 for item in deduplicated
            if item.relationship_category in {"corroborating_report", "possible_duplicate"}
            or (item.incident_type == "geohazard_or_structural_damage" and abs(item.minutes_apart) <= 120)
        )
        check_weather = has_coords
        check_seismic = should_fetch_seismic_context(worker_result, base_context, vision_type)
        env_ctx = None
        if check_weather or check_seismic:
            checker = self._environmental_checker or fetch_environmental_context
            try:
                env_ctx = checker(
                    latitude=loc.latitude if loc is not None else None,
                    longitude=loc.longitude if loc is not None else None,
                    report_time=base_context.report_time,
                    check_weather=check_weather,
                    check_seismic=check_seismic,
                    nearby_same_event_reports=nearby_same_event_reports,
                )
            except Exception as exc:  # noqa: BLE001 - fail-open external verification
                logger.warning(
                    "environmental consistency check unavailable",
                    extra={"extra": {"error_type": type(exc).__name__}},
                )
                env_ctx = None

        db_ctx = None
        db_context_reader = getattr(self._related_report_retriever, "get_situational_db_context", None)
        if callable(db_context_reader):
            try:
                db_ctx = db_context_reader(
                    latitude=loc.latitude if loc is not None else None,
                    longitude=loc.longitude if loc is not None else None,
                    location_address=loc.address if loc is not None else None,
                    report_time=base_context.report_time,
                    exclude_incident_id=context.fact_values.get("incident_id"),
                    reporter_id=context.fact_values.get("reporter_id"),
                )
            except Exception as exc:  # noqa: BLE001 - fail-open DB situational context
                logger.warning(
                    "database situational context unavailable",
                    extra={"extra": {"error_type": type(exc).__name__}},
                )
                db_ctx = None

        situational_ctx = format_situational_context(
            report_time=base_context.report_time,
            env_ctx=env_ctx,
            db_context=db_ctx,
            reporter_distance_meters=base_context.reporter_to_incident_distance_meters,
        )
        enriched_context = (
            base_context.model_copy(update={"situational_context": situational_ctx})
            if situational_ctx is not None
            else base_context
        )
        request = IncidentAssessmentRequest(
            response_sources=sources,
            conversation_id=effect.conversation_id,
            report_scope_id=effect.report_scope_id,
            operation_id=effect.operation_id,
            text=context.text or "",
            evidence=worker_result,
            report_context=enriched_context,
        )
        try:
            assessment = assess(request)
        except Exception as exc:  # noqa: BLE001 - assessment is an untrusted boundary
            assessment = IncidentAssessment(
                accepted=False,
                overview="Agent K could not complete a contextual assessment yet.",
                emergency_state="unclear_evidence",
                severity=0,
                urgency="unknown",
                confidence="low",
                missing_information=("A contextual reasoning result is still needed.",),
                questions_to_improve_confidence=(),
                uncertainty_reasons=(
                    UncertaintyReason(
                        code="provider_error",
                        reason=f"contextual assessment failed: {type(exc).__name__}",
                    ),
                ),
                provider=ProviderMetadata(
                    provider="assessment_fallback",
                    model="none",
                ),
            )
        if not isinstance(assessment, IncidentAssessment):
            assessment = IncidentAssessment(accepted=False, overview="Contextual interpretation unavailable.",
                emergency_state="unclear_evidence", severity=0, urgency="unknown", confidence="low",
                provider=ProviderMetadata(provider="assessment_fallback", model="none"))
        logger.info(
            "contextual assessment outcome",
            extra={"extra": {
                "provider": (
                    assessment.provider.provider
                    if assessment.provider is not None
                    else "unknown"
                ),
                "model": (
                    assessment.provider.model
                    if assessment.provider is not None
                    else "unknown"
                ),
                "accepted": assessment.accepted,
                "emergency_state": assessment.emergency_state,
                "likely_incident_type": assessment.likely_incident_type or "unknown",
                "uncertainty_codes": [
                    reason.code for reason in assessment.uncertainty_reasons
                ],
                "uncertainty_reasons": [
                    reason.reason[:300]
                    for reason in assessment.uncertainty_reasons
                ],
                "reasoning_count": len(assessment.reasoning),
                "clarification_count": len(
                    assessment.questions_to_improve_confidence
                ),
            }},
        )
        preliminary_type = assessment.likely_incident_type or vision_type
        if not check_seismic and should_fetch_seismic_context(worker_result, request.report_context, preliminary_type):
            checker = self._environmental_checker or fetch_environmental_context
            try:
                env_ctx = checker(
                    latitude=loc.latitude if loc is not None else None,
                    longitude=loc.longitude if loc is not None else None,
                    report_time=base_context.report_time,
                    check_weather=check_weather,
                    check_seismic=True,
                    nearby_same_event_reports=nearby_same_event_reports,
                )
            except Exception:
                pass

        verification_flags = build_verification_flags(
            worker_result,
            request.report_context,
            environmental_context=env_ctx,
            likely_incident_type=preliminary_type,
        )
        merged_contradictions = list(assessment.contradictions)
        seen_contra = {c.description.strip().casefold() for c in merged_contradictions}
        for c in worker_result.contradictions:
            key = c.description.strip().casefold()
            if key and key not in seen_contra:
                seen_contra.add(key)
                merged_contradictions.append(c)
        assessment = assessment.model_copy(
            update={
                "verification_flags": verification_flags,
                "contradictions": tuple(merged_contradictions),
            }
        )
        from agent_k_core.response_requirements import (
            PROVISIONAL_MEDIA_RULE_IDS,
            PROVISIONAL_MEDIA_RULES,
            PROVISIONAL_STRUCTURE_FIRE_RULE,
            compatibility_priority,
            evaluate_response_requirements,
        )
        from agent_k_workers.response_requirements import (
            contextual_follow_up_questions,
            extract_response_facts,
            possible_media_hazard_observations,
            routine_transport_only,
        )
        from agent_k_workers.water_review import photo_water_distress_facts
        from agent_k_workers.incident_topics import recover_contextual_topic, photo_public_safety_facts
        from agent_k_core.incident_types import incident_type_label

        response_facts = extract_response_facts(sources, assessment.response_fact_proposals)
        water_photo_facts = photo_water_distress_facts(worker_result)
        public_photo_facts = photo_public_safety_facts(assessment, worker_result, sources)
        photo_facts = (*water_photo_facts, *public_photo_facts)
        water_screen = {f.value for f in response_facts if f.field == "water_distress"}
        water_review = "yes" in water_screen or (bool(water_photo_facts) and water_screen != {"no"})
        assessment = recover_contextual_topic(assessment, worker_result, response_facts, photo_facts, sources=sources)
        question_category = assessment.likely_incident_type
        if water_review and assessment.likely_incident_type not in {"maritime_incident"}:
            question_category = "water_rescue"
        if question_category in {None, "unknown"}:
            question_category = _confident_label(worker_result)
        provisional_observations = possible_media_hazard_observations(worker_result, sources, verification_flags)
        if question_category in {None, "unknown"} and provisional_observations:
            question_category = PROVISIONAL_MEDIA_RULES[provisional_observations[0][0]][3]
        response = evaluate_response_requirements(
            facts=(*response_facts, *photo_facts),
            incident_type=question_category,
            media_ids=tuple(effect.media_ids), input_sources=sources, created_at=effect.created_at,
            provisional_media_observations=provisional_observations,
        )
        provisional_media_rules = [
            rule for rule in response.matched_rules if rule.rule_id in PROVISIONAL_MEDIA_RULE_IDS
        ]
        provisional_fire = response.priority == "review_needed" and any(
            rule.rule_id == PROVISIONAL_STRUCTURE_FIRE_RULE for rule in provisional_media_rules
        )
        _, urgency_code, _ = compatibility_priority(response)
        urgency = {"U1": "immediate", "U2": "urgent", "U3": "soon", "U4": "routine"}.get(urgency_code, "unknown")
        overview = {
            "immediate_review": "P1 · Review now. The resident reports a serious warning sign.",
            "urgent_review": "P1 · Review now. The resident reports a time-sensitive hazard or need for help.",
            "review_needed": "P2 · Verify quickly. Confirm the key details for the response.",
            "routine_review": "P3 · Routine review. The resident requests mechanical assistance and reports no current danger, injury, or entrapment.",
            "undetermined": "More details are needed to assess the response.",
        }[response.priority]
        if assessment.likely_incident_type not in {None, "unknown", "normal_or_non_emergency"}:
            overview = f"{incident_type_label(assessment.likely_incident_type).capitalize()}. {overview}"
        if response.priority == "review_needed" and provisional_media_rules:
            overview = f"P2 · Verify quickly. {provisional_media_rules[0].explanation}"
        if water_review:
            overview = ("The resident reports distress in water; immediate dispatcher review of water-rescue and medical needs is required."
                        if any(f.field == "water_distress" and f.value == "yes" for f in response_facts)
                        else "Possible person in distress in water; promptly confirm whether help is needed. The image does not confirm drowning.")
        positive_fields = {f.field for f in response_facts if f.value == "yes"}
        if "vessel_distress" in positive_fields:
            overview = "A boat or vessel is reported in distress. Review rescue needs now and confirm who is on board, in the water or missing."
        elif "emergency_transport" in positive_fields and response.priority != "immediate_review":
            overview = "Emergency patient transport is requested. Confirm the patient's current condition and destination, then review medical response needs."
        elif "hazardous_exposure" in positive_fields and response.priority != "immediate_review":
            overview = "A possible hazardous spill or exposure is reported. Identify the substance and people affected, and review specialist response needs."
        provider_unavailable = (
            any(reason.code == "provider_error" for reason in assessment.uncertainty_reasons)
        ) or any(
            not photo.grounded_description and not photo.candidate_facts
            and any(reason.code == "provider_error" for reason in photo.uncertainty_reasons)
            for photo in worker_result.photo_observations
        )
        if response.priority == "undetermined" and provider_unavailable:
            classifier_label = _confident_label(worker_result)
            overview = "Detailed AI analysis is temporarily unavailable. "
            review_label = assessment.likely_incident_type or classifier_label
            if review_label and review_label not in {"normal_or_non_emergency", "unknown"}:
                overview += f"Available evidence suggests {incident_type_label(review_label)}. "
            overview += "Current danger, people affected, and response priority still need verification."
        if response.priority == "undetermined" and routine_transport_only(sources, response.facts):
            overview = "This appears to be a scheduled transport request. Contact the hospital or local transport service to arrange it. iReport handles current emergencies; report any new symptoms or immediate danger."
        capabilities = tuple(item.capability for item in response.capabilities)
        scene_questions = {
            "photo_may_show_staged_scene": "Is this happening now at the reported location, or does the image show acting or a drill?",
            "photo_may_be_synthetic": "Did you witness this at the reported location, and where did this image come from?",
            "photo_has_limited_scene_context": (
                ("What is burning?" if provisional_fire else "What is producing the fire or smoke, and is it controlled?")
                if assessment.likely_incident_type == "fire"
                else "What is happening outside this tight view? Share a wider view only if safe."
            ),
            "photo_shows_media_playback": "Are you reporting something happening there now, or an event shown in a video or game?",
            "night_photo_during_day": "The photo appears to show an outdoor nighttime scene. When was it taken, and is the incident still happening at the reported location?",
            "daylight_photo_at_night": "The photo appears to show daylight. When was it taken, and is the incident still happening at the reported location?",
        }
        external_questions = {
            "weather_inconsistent_with_flood": "Local weather has been clear with little rain in the past 24 hours. Is this flooding happening there right now, or is it from a burst pipe/drainage or an earlier storm?",
            "uncorroborated_earthquake_report": "No recent earthquake or other local reports were recorded nearby. When did this damage happen, and is anyone trapped or in danger now?",
        }

        def _question_for_flag(flag):
            if flag.code == "night_photo_during_day" and "looks dark or possibly taken at night" in flag.message:
                return "This photo looks dark or possibly taken at night. When was it taken, and is it indoors or still happening at the location?"
            if flag.code in scene_questions:
                return scene_questions[flag.code]
            return external_questions.get(flag.code)

        scene_flags = tuple(flag for flag in verification_flags if flag.code in scene_questions)
        flagged_checks = tuple(flag for flag in verification_flags if _question_for_flag(flag))
        from agent_k_workers.vision_video import media_mime_type
        video_count = sum(media_mime_type(context.media_urls.get(mid, "")).startswith("video/") for mid in effect.media_ids)
        media_kind = "video" if video_count and video_count == len(effect.media_ids) else "mixed" if video_count else "image"
        from agent_k_workers.response_requirements import _question_intents

        has_rich_model_questions = len(assessment.questions_to_improve_confidence) >= 2
        model_intents: set[str] = set()
        for q in assessment.questions_to_improve_confidence:
            model_intents.update(_question_intents(q))

        def _uncovered_flag_question(flag):
            if has_rich_model_questions and flag.code == "photo_has_limited_scene_context":
                return None
            q = _question_for_flag(flag)
            if not q:
                return None
            if has_rich_model_questions:
                q_intents = _question_intents(q)
                if (q_intents & {"media_time", "weather_check", "seismic_check", "corroboration", "scene_authenticity"}) & model_intents:
                    return None
            return q

        questions = contextual_follow_up_questions(
            response=response, incident_type=question_category,
            model_questions=assessment.questions_to_improve_confidence, sources=sources,
            verification_questions=tuple(q for q in (_uncovered_flag_question(flag) for flag in flagged_checks) if q),
            visible_hazards=assessment.visible_hazards, media_kind=media_kind,
        )
        if scene_flags:
            overview += " Image context or credibility still needs verification; this does not establish a false report."
        seismic_note = (
            (f"Seismic context: {env_ctx.nearest_earthquake_summary}.",)
            if env_ctx is not None and env_ctx.nearest_earthquake_summary
            else ()
        )
        assessment = assessment.model_copy(update={
            "response_requirements": response, "severity": 0, "urgency": urgency,
            "overview": overview, "required_capabilities": capabilities,
            "confidence": "medium" if flagged_checks and assessment.confidence == "high" else assessment.confidence,
            "questions_to_improve_confidence": questions,
            "missing_information": tuple(dict.fromkeys((
                *(key.replace("_", " ") for key in response.missing_information),
                *assessment.missing_information,
                *(flag.message for flag in flagged_checks),
            ))),
            "recommended_admin_actions": tuple(dict.fromkeys((
                "Review the sourced facts and response requirements; confirm resources manually.",
                *(flag.message for flag in verification_flags if flag.code == "gallery_photo_needs_verification"),
                *assessment.recommended_admin_actions,
                *(flag.message for flag in flagged_checks),
            ))),
            "responder_considerations": tuple(dict.fromkeys((*response.verification_flags, *assessment.responder_considerations, *seismic_note))),
            "emergency_state": "possible_emergency" if provisional_media_rules or response.priority in {"immediate_review", "urgent_review"} else "unclear_evidence",
        })
        # A reviewing agency is a separate decision from response priority.
        # Preserve a grounded review topic even when the overall category is
        # unknown or image credibility/currentness needs verification.
        from agent_k_core.intake_routing import suggest_intake
        intake = suggest_intake(assessment, _confident_label(worker_result),
            photo_observations=worker_result.photo_observations, resident_sources=sources)
        assessment = assessment.model_copy(update={"recommended_agency": intake.agency})
        reply = overview + (" " + questions[0] if questions else "")
        return worker_result.model_copy(update={"incident_assessment": assessment, "resident_reply": reply})

    # -- media ---------------------------------------------------------------

    def _analyze_media(self, effect: AnalyzeEvidence, context: EvidenceContext):
        from agent_k_workers.contracts import (
            MediaReference,
            ProviderMetadata,
            UncertaintyReason,
            VisionWorkerRequest,
            VisionWorkerResult,
        )

        from agent_k_workers.vision_video import media_mime_type

        media = tuple(
            MediaReference(media_id=media_id, media_url=context.media_urls[media_id],
                           mime_type=media_mime_type(context.media_urls[media_id]))
            for media_id in effect.media_ids
            if context.media_urls.get(media_id)
        )
        videos = tuple(item for item in media if item.mime_type.startswith("video/"))
        if videos:
            images = tuple(item for item in media if not item.mime_type.startswith("video/"))
            # The native worker accepts one clip. Keep every clip isolated so
            # a failed attachment cannot discard its siblings.
            results = []
            for clip in videos:
                video_request = VisionWorkerRequest(
                    conversation_id=effect.conversation_id, report_scope_id=effect.report_scope_id,
                    operation_id=effect.operation_id, media=(clip,), text=None,
                )
                outcome = _call_provider("gemini_video", self._video.analyze, video_request)
                clip_result = outcome.result or VisionWorkerResult(
                    accepted=False, provider=ProviderMetadata(provider="gemini_video", model="none"),
                    uncertainty_reasons=(UncertaintyReason(code="provider_error", reason="Video analysis is unavailable; continue with photos or a description."),),
                )
                fallback = getattr(self._video, "analyze_frames", None)
                if (not clip_result.accepted and self._siglip is not None and fallback
                        and any(reason.code in {"provider_error", "credential_missing", "malformed_json", "missing_fields"}
                                for reason in clip_result.uncertainty_reasons)):
                    frames = fallback(video_request, self._siglip)
                    if frames is not None:
                        clip_result = frames.model_copy(update={
                            "uncertainty_reasons": (*clip_result.uncertainty_reasons, *frames.uncertainty_reasons),
                        })
                results.append(clip_result)
            base = next((r for r in results if r.accepted), results[0])
            video_result = base.model_copy(update={
                "accepted": any(r.accepted for r in results),
                **{key: tuple(item for r in results for item in getattr(r, key)) for key in (
                    "candidate_facts", "incident_type_signals", "photo_observations", "uncertainty_reasons",
                    "contradictions", "safety_flags")},
                "recommended_agency": None,
            })
            image_result = self._analyze_media(
                effect.model_copy(update={"media_ids": tuple(item.media_id for item in images)}), context
            ) if images else None
            if image_result is None and not video_result.accepted and context.text:
                # A failed optional video cannot suppress the resident's account.
                try:
                    image_result = self._analyze_text(effect, context)
                except Exception:
                    pass
            if image_result is None:
                return video_result
            # These are different media, not competing opinions about one photo.
            # Preserve photo results even when the video is rejected or times out.
            base_result = image_result if image_result.accepted else video_result
            return base_result.model_copy(update={
                "accepted": image_result.accepted or video_result.accepted,
                "candidate_facts": image_result.candidate_facts + video_result.candidate_facts,
                "incident_type_signals": image_result.incident_type_signals + video_result.incident_type_signals,
                "photo_observations": image_result.photo_observations + video_result.photo_observations,
                "uncertainty_reasons": image_result.uncertainty_reasons + video_result.uncertainty_reasons,
                "contradictions": image_result.contradictions + video_result.contradictions,
                "safety_flags": image_result.safety_flags + video_result.safety_flags,
                "recommended_agency": None,
            })
        if not media:
            return VisionWorkerResult(
                accepted=False,
                missing_facts=("Please describe what you see and where it happened.",),
                uncertainty_reasons=(
                    UncertaintyReason(
                        code="unsupported_media",
                        reason="submitted media could not be resolved",
                    ),
                ),
                image_quality="unsupported",
                provider=ProviderMetadata(provider="transport", model="none"),
            )
        request = VisionWorkerRequest(
            conversation_id=effect.conversation_id,
            report_scope_id=effect.report_scope_id,
            operation_id=effect.operation_id,
            media=media,
            text=context.text,
            report_context=context.to_report_context(
                media_ids=effect.media_ids,
                current_state=effect.expected_state,
            ),
        )
        # Each provider owns its own bounded retry behavior. Start both complete
        # paths together so Gemini backoff/network latency does not postpone the
        # local classifier. Results are still merged only after both paths end.
        primary_outcome, secondary_outcome = self._run_media_providers(request)
        primary = primary_outcome.result
        secondary = secondary_outcome.result if secondary_outcome else None

        if primary is None:
            if secondary is not None:
                secondary = _with_provider_diagnostics(
                    secondary,
                    primary_outcome,
                    secondary_outcome,
                    fallback="siglip",
                )
                _log_vision_outcome(secondary, fallback="siglip")
                return secondary
            if context.text:
                result = self._analyze_text(effect, context)
                result = _with_provider_diagnostics(
                    result,
                    primary_outcome,
                    secondary_outcome,
                    fallback="reasoning",
                )
                _log_vision_outcome(result, fallback="reasoning")
                return result
            from agent_k_workers.contracts import (
                ProviderMetadata,
                UncertaintyReason,
                VisionWorkerResult,
            )
            result = VisionWorkerResult(
                accepted=False,
                missing_facts=("Please describe what is happening in the photo.",),
                uncertainty_reasons=(
                    UncertaintyReason(
                        code="provider_error",
                        reason="vision providers were unavailable",
                    ),
                ),
                image_quality="unsupported",
                provider=ProviderMetadata(provider="fallback", model="none"),
            )
            result = _with_provider_diagnostics(
                result,
                primary_outcome,
                secondary_outcome,
                fallback=None,
            )
            _log_vision_outcome(result, fallback="none")
            return result
        result = _merge_vision(primary, secondary)
        fallback = (
            "siglip"
            if secondary is not None
            and _confident_label(primary) is None
            and _confident_label(secondary) is not None
            and not _is_clearly_displayed_media(primary)
            else None
        )
        result = _with_provider_diagnostics(
            result,
            primary_outcome,
            secondary_outcome,
            fallback=fallback,
        )
        _log_vision_outcome(result, fallback=fallback)
        return result

    def _run_media_providers(self, request):
        """Run independent provider paths concurrently and capture diagnostics."""
        if self._siglip is None:
            return _call_provider("gemini", self._gemini.analyze, request), None

        with ThreadPoolExecutor(max_workers=2, thread_name_prefix="agent-k-vision") as pool:
            primary_future = pool.submit(_call_provider, "gemini", self._gemini.analyze, request)
            secondary_future = pool.submit(_call_provider, "siglip", self._siglip_result, request)
            return primary_future.result(), secondary_future.result()

    def _siglip_result(self, request):
        if self._siglip is None:
            return None
        from agent_k_workers.vision_siglip_mlp import siglip_to_vision_result

        evidence = self._siglip.analyze(request)
        return siglip_to_vision_result(evidence, request, self._settings)

    # -- text ----------------------------------------------------------------

    def _analyze_text(self, effect: AnalyzeEvidence, context: EvidenceContext):
        from agent_k_workers.contracts import (
            ProviderMetadata,
            ReasoningWorkerRequest,
            UncertaintyReason,
            VisionWorkerResult,
        )

        text = (context.text or "").strip()
        if not text or self._reasoning is None:
            return VisionWorkerResult(
                accepted=False,
                missing_facts=("Please describe what happened and where it happened.",),
                uncertainty_reasons=(
                    UncertaintyReason(
                        code="missing_fields", reason="no resident description supplied"
                    ),
                ),
                provider=ProviderMetadata(provider="transport", model="none"),
            )
        try:
            result = self._reasoning.analyze(
                ReasoningWorkerRequest(
                    conversation_id=effect.conversation_id,
                    report_scope_id=effect.report_scope_id,
                    operation_id=effect.operation_id,
                    text=text,
                    report_context=context.to_report_context(
                        media_ids=effect.media_ids,
                        current_state=effect.expected_state,
                    ),
                )
            )
        except Exception:
            return VisionWorkerResult(accepted=False, provider=ProviderMetadata(provider="text_fallback", model="none"),
                uncertainty_reasons=(UncertaintyReason(code="provider_error", reason="Text interpretation unavailable; explicit response rules still apply."),))
        return _reasoning_to_vision(result)


def _reasoning_to_vision(result):
    """Present a text-only reasoning result through the vision result contract."""
    from agent_k_workers.contracts import IncidentTypeSignal, VisionWorkerResult

    signals: tuple[IncidentTypeSignal, ...] = ()
    if result.intent:
        signals = (
            IncidentTypeSignal(
                incident_type=result.intent,
                confidence=0.6,
                source="reasoning_text",
                uncertain=not result.accepted,
            ),
        )
    return VisionWorkerResult(
        accepted=result.accepted,
        candidate_facts=result.candidate_facts,
        incident_type_signals=signals,
        missing_facts=result.missing_facts,
        contradictions=result.contradictions,
        uncertainty_reasons=result.uncertainty_reasons,
        safety_flags=result.safety_flags,
        image_quality="unknown",
        recommended_agency=None,
        # Missing facts are structured coordinator data.  Resident-facing copy
        # comes from the reasoning model, never from a raw field label.
        resident_reply=result.resident_reply or result.clarification_suggestion,
        provider=result.provider,
    )


@dataclass(frozen=True)
class _ProviderOutcome:
    name: str
    result: object | None
    latency_ms: int
    error_type: str | None = None


def _call_provider(name: str, call, request) -> _ProviderOutcome:
    """Call one provider without allowing its failure to cancel its peer."""
    started = time.monotonic()
    try:
        result = call(request)
    except Exception as exc:  # noqa: BLE001 - providers are untrusted boundaries
        latency_ms = max(0, int((time.monotonic() - started) * 1000))
        logger.info(
            "vision provider unavailable",
            extra={"extra": {
                "provider": name,
                "error_type": type(exc).__name__,
                "latency_ms": latency_ms,
            }},
        )
        return _ProviderOutcome(
            name=name,
            result=None,
            latency_ms=latency_ms,
            error_type=type(exc).__name__,
        )
    return _ProviderOutcome(
        name=name,
        result=result,
        latency_ms=max(0, int((time.monotonic() - started) * 1000)),
    )


def _with_provider_diagnostics(
    result,
    primary: _ProviderOutcome,
    secondary: _ProviderOutcome | None,
    *,
    fallback: str | None,
):
    """Retain peer/fallback outcomes in the existing provider metadata contract."""
    outcomes = tuple(item for item in (primary, secondary) if item is not None)
    notes = list(result.provider.notes)
    for outcome in outcomes:
        status = (
            f"failed:{outcome.error_type}"
            if outcome.error_type
            else ("accepted" if outcome.result.accepted else "uncertain")
        )
        notes.append(f"{outcome.name}_outcome={status}")
        notes.append(f"{outcome.name}_latency_ms={outcome.latency_ms}")
        if outcome.result is not None and outcome.result.provider.retry_count:
            notes.append(
                f"{outcome.name}_retry_count={outcome.result.provider.retry_count}"
            )
    notes.append(f"fallback={fallback or 'none'}")
    provider = result.provider.model_copy(update={"notes": tuple(dict.fromkeys(notes))})
    return result.model_copy(update={"provider": provider})


def _log_vision_outcome(result, *, fallback: str | None) -> None:
    """Diagnostic metadata only: never resident text, URLs, or credentials."""
    logger.info(
        "vision outcome",
        extra={"extra": {
            "provider": result.provider.provider if result.provider else "unknown",
            "accepted": result.accepted,
            "classification": _confident_label(result) or "unknown",
            "fallback": fallback or "none",
            "uncertainty_codes": [reason.code for reason in result.uncertainty_reasons],
            "uncertainty_reasons": [reason.reason[:300] for reason in result.uncertainty_reasons],
        }},
    )


def _remove_satisfied_missing_facts(worker_result, context: EvidenceContext):
    """Drop advisory questions for facts the trusted client already supplied.

    Vision providers see the photo and resident description, but structured
    device facts such as validated coordinates are deliberately outside their
    prompt. A provider can therefore ask for an address that the coordinator
    already owns. Such a question is stale, not a genuine report gap.
    """
    if not worker_result.missing_facts:
        return worker_result
    if not context.has_complete_location:
        return worker_result
    remaining = tuple(
        item
        for item in worker_result.missing_facts
        if not any(term in item.casefold() for term in LOCATION_MISSING_TERMS)
    )
    if remaining == worker_result.missing_facts:
        return worker_result
    return worker_result.model_copy(update={"missing_facts": remaining})


def _confident_label(worker_result) -> str | None:
    if worker_result is None:
        return None
    for signal in worker_result.incident_type_signals:
        if signal.incident_type is not None and not signal.uncertain:
            return signal.incident_type
    return None


def _is_clearly_displayed_media(worker_result) -> bool:
    """Recognize strong context that the pictured hazard is media playback.

    A pixel classifier can confidently call flames on a game, movie, or video.
    Gemini supplies the surrounding context. Only explicit playback/broadcast
    wording qualifies here; a generic monitor or CCTV view is not enough.
    """
    if worker_result is None:
        return False
    strong_markers = (
        "video playback",
        "video player interface",
        "playback screen",
        "media player",
        "screen displaying",
        "screen showing",
        "displayed media",
        "movie",
        "movie scene",
        "film scene",
        "cinematic scene",
        "video game",
        "gameplay",
        "game screen",
        "television broadcast",
        "tv broadcast",
        "from a broadcast",
        "on-screen",
    )
    text_parts = [
        f"{fact.key} {fact.value}"
        for fact in worker_result.candidate_facts
    ]
    for observation in worker_result.photo_observations:
        if observation.grounded_description:
            text_parts.append(observation.grounded_description)
        text_parts.extend(
            f"{fact.key} {fact.value}"
            for fact in observation.candidate_facts
        )
    observations = " ".join(text_parts).casefold()
    return any(marker in observations for marker in strong_markers)


def _merge_photo_observations(primary, secondary):
    """Coalesce provider evidence without duplicating a requested photo.

    The provider adapters independently return one observation per media id.
    Once their results meet, the canonical shape remains one record per photo,
    with explicit provenance for both evidence sources.
    """
    from agent_k_workers.contracts import PhotoObservation

    ordered_ids: list[str] = []
    grouped: dict[str, list[PhotoObservation]] = {}
    for observation in tuple(primary.photo_observations) + tuple(secondary.photo_observations):
        if observation.media_id not in grouped:
            grouped[observation.media_id] = []
            ordered_ids.append(observation.media_id)
        grouped[observation.media_id].append(observation)

    merged: list[PhotoObservation] = []
    for media_id in ordered_ids:
        observations = grouped[media_id]
        first = observations[0]
        descriptions = tuple(
            dict.fromkeys(
                item.grounded_description.strip()
                for item in observations
                if item.grounded_description and item.grounded_description.strip()
            )
        )
        provenance = tuple(
            dict.fromkeys(
                provenance_item
                for item in observations
                for provenance_item in (
                    item.provider_provenance
                    or ((item.provider,) if item.provider is not None else ())
                )
            )
        )
        qualities = {item.image_quality for item in observations}
        quality = (
            "clear" if "clear" in qualities else
            "unclear" if "unclear" in qualities else
            "unsupported" if "unsupported" in qualities else "unknown"
        )
        merged.append(
            PhotoObservation(
                media_id=media_id,
                accepted=any(item.accepted for item in observations),
                grounded_description="; ".join(descriptions) or None,
                candidate_facts=tuple(
                    fact for item in observations for fact in item.candidate_facts
                ),
                incident_type_signals=tuple(
                    signal
                    for item in observations
                    for signal in item.incident_type_signals
                ),
                image_quality=quality,
                contradictions=tuple(
                    contradiction
                    for item in observations
                    for contradiction in item.contradictions
                ),
                uncertainty_reasons=tuple(
                    reason
                    for item in observations
                    for reason in item.uncertainty_reasons
                ),
                provider_provenance=provenance,
                provider=first.provider,
            )
        )
    return tuple(merged)


def _uncertain_photo_signals(observations):
    """Keep excluded classifier signals, marked advisory, for playback context."""
    return tuple(
        observation.model_copy(
            update={
                "incident_type_signals": tuple(
                    signal.model_copy(update={"uncertain": True})
                    for signal in observation.incident_type_signals
                )
            }
        )
        for observation in observations
    )


def _merge_vision(primary, secondary):
    """Merge two independent vision opinions without inventing certainty."""
    from agent_k_workers.contracts import (
        Contradiction,
        IncidentTypeSignal,
        VisionWorkerResult,
    )

    if secondary is None:
        return primary
    photo_observations = _merge_photo_observations(primary, secondary)
    if _is_clearly_displayed_media(primary):
        # Context outranks pixel content here: flames on explicit movie/game
        # playback are not evidence of a live fire at the resident's location.
        # Keep the pixel-classifier signals as explicitly uncertain evidence so
        # later assessment stages can explain why they were excluded.
        return primary.model_copy(update={
            "accepted": True,
            "incident_type_signals": (
                IncidentTypeSignal(
                    incident_type="normal_or_non_emergency",
                    confidence=0.85,
                    source="gemini_media_context",
                    uncertain=False,
                ),
            ) + tuple(
                signal.model_copy(update={"uncertain": True})
                for signal in secondary.incident_type_signals
            ),
            "candidate_facts": primary.candidate_facts + secondary.candidate_facts,
            "contradictions": primary.contradictions + secondary.contradictions,
            "uncertainty_reasons": (
                primary.uncertainty_reasons + secondary.uncertainty_reasons
            ),
            "safety_flags": primary.safety_flags + secondary.safety_flags,
            "missing_facts": (),
            "recommended_agency": None,
            "photo_observations": _merge_photo_observations(
                primary,
                secondary.model_copy(
                    update={
                        "photo_observations": _uncertain_photo_signals(
                            secondary.photo_observations
                        )
                    }
                ),
            ),
        })
    primary_label = _confident_label(primary)
    secondary_label = _confident_label(secondary)

    if primary_label and secondary_label and primary_label != secondary_label:
        # Two confident but conflicting opinions must not silently pick a winner.
        return VisionWorkerResult(
            accepted=False,
            candidate_facts=primary.candidate_facts + secondary.candidate_facts,
            incident_type_signals=tuple(
                signal.model_copy(update={"uncertain": True})
                for signal in (
                    primary.incident_type_signals + secondary.incident_type_signals
                )
            ),
            missing_facts=primary.missing_facts + secondary.missing_facts + (
                "The photo could show more than one kind of emergency. "
                "Can you describe what is happening?",
            ),
            contradictions=primary.contradictions + secondary.contradictions + (
                Contradiction(
                    description="independent evidence sources disagree",
                    items=(primary_label, secondary_label),
                ),
            ),
            uncertainty_reasons=primary.uncertainty_reasons
            + secondary.uncertainty_reasons,
            safety_flags=primary.safety_flags + secondary.safety_flags,
            image_quality=primary.image_quality,
            recommended_agency=None,
            photo_observations=photo_observations,
            provider=primary.provider,
        )

    if primary_label:
        return primary.model_copy(update={
            "candidate_facts": primary.candidate_facts + secondary.candidate_facts,
            "incident_type_signals": (
                primary.incident_type_signals + secondary.incident_type_signals
            ),
            "missing_facts": primary.missing_facts + secondary.missing_facts,
            "contradictions": primary.contradictions + secondary.contradictions,
            "uncertainty_reasons": (
                primary.uncertainty_reasons + secondary.uncertainty_reasons
            ),
            "safety_flags": primary.safety_flags + secondary.safety_flags,
            "photo_observations": photo_observations,
        })
    if secondary_label:
        return VisionWorkerResult(
            accepted=secondary.accepted,
            candidate_facts=primary.candidate_facts + secondary.candidate_facts,
            incident_type_signals=(
                secondary.incident_type_signals + primary.incident_type_signals
            ),
            missing_facts=primary.missing_facts + secondary.missing_facts,
            contradictions=primary.contradictions + secondary.contradictions,
            uncertainty_reasons=(
                primary.uncertainty_reasons + secondary.uncertainty_reasons
            ),
            safety_flags=primary.safety_flags + secondary.safety_flags,
            image_quality=primary.image_quality,
            recommended_agency=secondary.recommended_agency,
            photo_observations=photo_observations,
            provider=secondary.provider,
        )
    return primary.model_copy(update={
        "candidate_facts": primary.candidate_facts + secondary.candidate_facts,
        "incident_type_signals": (
            primary.incident_type_signals + secondary.incident_type_signals
        ),
        "missing_facts": primary.missing_facts + secondary.missing_facts,
        "contradictions": primary.contradictions + secondary.contradictions,
        "uncertainty_reasons": (
            primary.uncertainty_reasons + secondary.uncertainty_reasons
        ),
        "safety_flags": primary.safety_flags + secondary.safety_flags,
        "photo_observations": photo_observations,
    })


def build_real_ports(*, registry: EvidenceRegistry, settings=None, related_report_retriever=None, warm_siglip=False):
    """Construct the real worker ports from environment-provided settings."""
    from agent_k_workers.contracts import WorkerSettings
    from agent_k_workers.reasoning_gemini import GeminiReasoningWorker
    from agent_k_workers.vision_gemini import GeminiVisionWorker
    from agent_k_workers.vision_siglip_mlp import SigLIPMLPVisionWorker

    settings = settings or WorkerSettings.from_env()
    reasoning_worker = GeminiReasoningWorker(settings=settings)
    gemini = GeminiVisionWorker(settings=settings)
    siglip = SigLIPMLPVisionWorker(settings=settings) if (
        settings.siglip_mlp_head_path or settings.siglip_context_head_path
    ) else None
    if warm_siglip and siglip is not None:
        siglip.warm_up()
    vision = RealVisionPort(
        gemini=gemini,
        siglip=siglip,
        reasoning=reasoning_worker,
        settings=settings,
        registry=registry,
        related_report_retriever=related_report_retriever,
    )
    reasoning = RealReasoningPort(worker=reasoning_worker, registry=registry)
    return vision, reasoning


def validate_real_worker_settings(settings=None, *, verify_provider_readiness: bool = False):
    """Fail before serving when the explicitly selected real profile is unusable.

    The default is deliberately non-networking. An operator can opt into a
    readiness probe separately; this keeps startup deterministic and avoids a
    request-time surprise from missing credentials or local artifacts.
    """
    from agent_k_workers.contracts import WorkerSettings

    settings = settings or WorkerSettings.from_env()
    if not (settings.gemini_api_key or settings.gemini_api_key_backup):
        raise RuntimeError("GEMINI_API_KEY is required when AGENT_K_REAL_WORKERS is enabled")
    if settings.siglip_mlp_head_path and settings.siglip_lora_adapter_path:
        raise RuntimeError(
            "SIGLIP_LORA_ADAPTER_PATH cannot be combined with SIGLIP_MLP_HEAD_PATH"
        )
    if settings.siglip_context_head_path and settings.siglip_lora_adapter_path:
        raise RuntimeError(
            "SIGLIP_CONTEXT_HEAD_PATH requires frozen base embeddings without SIGLIP_LORA_ADAPTER_PATH"
        )
    for configured in (settings.siglip_processor_path, settings.siglip_lora_adapter_path, settings.siglip_calibration_path, settings.siglip_mlp_head_path, settings.siglip_context_head_path):
        if configured and not Path(configured).exists():
            raise RuntimeError("configured SigLIP artifact path does not exist")
    if verify_provider_readiness:
        # This intentionally performs no synthetic resident work or mutation.
        # Provider probes are opt-in because networks may be unavailable at boot.
        from agent_k_workers.reasoning_gemini import GeminiReasoningWorker
        from agent_k_workers.vision_gemini import GeminiVisionWorker
        if not GeminiReasoningWorker(settings=settings).settings.gemini_reasoning_model or not GeminiVisionWorker(settings=settings).settings.gemini_base_url:
            raise RuntimeError("provider readiness check failed")
    return settings


__all__ = [
    "EvidenceContext",
    "EvidenceRegistry",
    "RealReasoningPort",
    "RealVisionPort",
    "build_real_ports",
    "validate_real_worker_settings",
]
