"""Phase 3 effect runner wiring the coordinator, workers, and tools.

The pure ``agent_k_core.transition`` remains authoritative over workflow state.
This runner executes the effects the coordinator emits, then feeds each typed
result back through ``transition`` exactly as Phase 1 intended. Effect execution
is bounded and synchronous so the API can demonstrate a complete flow in one
request/response cycle without changing the coordinator semantics.

The three permitted Phase 1 effects map to:

- ``AnalyzeEvidence``      -> vision port (stub by default; Phase 2 adapters may be injected)
- ``AnswerGeneralQuestion``-> reasoning port (stub by default; Phase 2 adapter may be injected)
- ``SubmitReport``         -> authoritative ``submit_report`` tool against the injected repo

Workers remain untrusted advisors; only the ``submit_report`` tool can persist an
incident. The runner never fabricates coordinator events — it only feeds back the
typed results that the core's own effect/event boundary defines.
"""

from __future__ import annotations

import logging
import math
from datetime import datetime, timezone
from threading import RLock

from agent_k_core.media_provenance import GALLERY_UPLOAD_REASONS, PHOTO_SOURCES
from agent_k_core.models import (
    AnalyzeEvidence,
    AnswerGeneralQuestion,
    CoordinatorState,
    Event,
    Fact,
    InterpretTurn,
    Receipt,
    ReasoningWorkerResult,
    SubmissionAccepted,
    SubmissionFailed,
    SubmitReport,
    TransitionResult,
    TurnInterpreted,
    WorkflowStatus,
    FactProvenance,
    VisionWorkerResult,
)
from agent_k_core.stubs import StubReasoningWorker, StubVisionWorker

from agent_k_tools.contracts import IncidentNotFoundError, SubmitReportInput
from agent_k_tools.repo import IncidentRepository
from agent_k_tools.tools import submit_report as submit_tool

MAX_EFFECT_LOOP = 10

MEDIA_URLS_FACT_KEY = "media_urls"
MEDIA_URL_FACT_PREFIX = "media_url:"

_logger = logging.getLogger("agent_k_api")


class VisionPort:
    def analyze(self, effect: AnalyzeEvidence) -> VisionWorkerResult:
        return StubVisionWorker().run(effect)


class ReasoningPort:
    def answer(self, effect: AnswerGeneralQuestion) -> ReasoningWorkerResult:
        return StubReasoningWorker().run(effect)

    def interpret(self, effect: InterpretTurn) -> TurnInterpreted:
        return StubReasoningWorker().run_interpret(effect)


def _fact_value(facts: tuple[Fact, ...], key: str) -> str | None:
    """Resolve one fact key by provenance priority, then recency.

    Resident-confirmed/reported values must beat model candidates even when the
    candidate arrived later. Recency only breaks ties within one provenance.
    """
    priority = {
        FactProvenance.CANDIDATE_OBSERVATION: 0,
        FactProvenance.RESIDENT_REPORTED: 1,
        FactProvenance.RESIDENT_CONFIRMED: 2,
        FactProvenance.DETERMINISTICALLY_VERIFIED: 3,
        FactProvenance.AUTHORITATIVE: 4,
    }
    candidates = [
        (index, fact)
        for index, fact in enumerate(facts)
        if fact.key == key
    ]
    if not candidates:
        return None
    def score(item):
        index, fact = item
        provenance_score = priority[fact.confirmation_state]
        # A later natural-language resident correction is still non-authoritative,
        # but it must be able to replace an earlier device-confirmed draft value
        # after the resident reviews it. Candidate model observations never get
        # this promotion because transition policy assigns this source/provenance
        # only to an interpreted resident-owned edit.
        if (
            fact.confirmation_state == FactProvenance.RESIDENT_REPORTED
            and fact.source_type == "resident_message"
        ):
            provenance_score = max(provenance_score, priority[FactProvenance.RESIDENT_CONFIRMED])
        return provenance_score, index

    _, selected = max(candidates, key=score)
    return selected.value


def _resident_fact_value(facts: tuple[Fact, ...], key: str) -> str | None:
    """Resolve a submission field without accepting candidate-only model data."""
    resident = tuple(
        fact for fact in facts
        if fact.confirmation_state != FactProvenance.CANDIDATE_OBSERVATION
    )
    return _fact_value(resident, key)


def _coordinate(raw: str | None, *, key: str) -> float | None:
    """Parse one coordinate, or ``None`` when it is absent or unusable.

    Nothing is invented here. The deployed ``incidents`` table enforces an
    in-province CHECK constraint, so a missing or unparseable coordinate must
    reach the database as ``NULL`` and be rejected there rather than being
    replaced with a default that would persist a report at the wrong place.

    ``NaN``/``inf`` are treated as absent: they parse successfully but are not
    real positions, and JSON has no way to carry them to PostgREST.
    """
    if raw is None or raw.strip() == "":
        return None
    try:
        value = float(raw)
    except ValueError:
        _logger.warning(
            "coordinate fact is not a number",
            extra={"extra": {"fact_key": key}},
        )
        return None
    if not math.isfinite(value):
        _logger.warning(
            "coordinate fact is not finite",
            extra={"extra": {"fact_key": key}},
        )
        return None
    return value


def _media_urls_from_facts(
    facts: tuple[Fact, ...],
    media_ids: tuple[str, ...] = (),
) -> tuple[str, ...]:
    """Resolve the media URLs to persist on the incident row.

    The client sends media twice on purpose: one ``media_url:<media_id>`` fact
    per image, which ``workers_adapter.EvidenceRegistry`` resolves for analysis,
    and one aggregate comma-joined ``media_urls`` fact, which is what an
    authoritative submission persists.

    The aggregate fact is authoritative when present. The per-media facts are a
    defensive fallback so an older client, a reconstructed offline queue entry,
    or a replay that lost the aggregate still persists every image instead of
    silently persisting none. ``media_ids`` fixes the fallback order to the
    coordinator's own media order rather than fact insertion order; any
    remaining per-media fact is appended in the order it appears.

    Duplicates are collapsed while preserving first-seen order, so an aggregate
    that repeats a URL cannot produce a duplicated media row.
    """
    ordered: list[str] = []

    def add(url: str) -> None:
        cleaned = url.strip()
        if cleaned and cleaned not in ordered:
            ordered.append(cleaned)

    aggregate = _fact_value(facts, MEDIA_URLS_FACT_KEY)
    if aggregate:
        for part in aggregate.split(","):
            add(part)
    if ordered:
        return tuple(ordered)

    per_media = {
        fact.key[len(MEDIA_URL_FACT_PREFIX):]: fact.value
        for fact in facts
        if fact.key.startswith(MEDIA_URL_FACT_PREFIX)
    }
    if not per_media:
        return ()
    _logger.warning(
        "aggregate media_urls fact missing; falling back to per-media facts",
        extra={"extra": {"per_media_fact_count": len(per_media)}},
    )
    for media_id in media_ids:
        url = per_media.pop(media_id, None)
        if url is not None:
            add(url)
    for fact in facts:
        if not fact.key.startswith(MEDIA_URL_FACT_PREFIX):
            continue
        if fact.key[len(MEDIA_URL_FACT_PREFIX):] in per_media:
            add(fact.value)
    return tuple(ordered)


def _facts_to_submit_input(
    *,
    effect: SubmitReport,
    conversation_id: str,
    report_scope_id: str,
    owner_id: str,
    media_ids: tuple[str, ...] = (),
    incident_assessment=None,
    photo_observations=(),
) -> SubmitReportInput:
    """Map coordinator facts plus trusted resident identity into a submit payload."""
    value = _resident_fact_value
    age = value(effect.facts, "reporter_age")
    media_urls = _media_urls_from_facts(effect.facts, media_ids)
    capture_times_by_url, media_sources_by_url, gallery_upload_reason = {}, {}, {}
    for media_id in media_ids:
        url = value(effect.facts, f"media_url:{media_id}")
        if url is None or url not in media_urls:
            continue
        captured_at = value(effect.facts, f"photo_captured_at:{media_id}")
        source = value(effect.facts, f"photo_source:{media_id}")
        reason = value(effect.facts, f"gallery_upload_reason:{media_id}")
        if captured_at:
            capture_times_by_url[url] = captured_at
        if source in PHOTO_SOURCES:
            media_sources_by_url[url] = source
        if source == "gallery" and reason in GALLERY_UPLOAD_REASONS:
            gallery_upload_reason[url] = reason
    return SubmitReportInput(
        idempotency_key=effect.idempotency_key,
        conversation_id=conversation_id,
        report_scope_id=report_scope_id,
        reporter_id=owner_id,
        reporter_name=(
            value(effect.facts, "reporter_name") or "Fast report user"
        ).strip(),
        reporter_age=int(age) if age and age.isdigit() else 30,
        reporter_phone=value(effect.facts, "reporter_phone"),
        description=(
            value(effect.facts, "description")
            or "Fast report — awaiting AI triage"
        ).strip(),
        latitude=_coordinate(value(effect.facts, "latitude"), key="latitude"),
        longitude=_coordinate(value(effect.facts, "longitude"), key="longitude"),
        location_address=(
            value(effect.facts, "location_address_override")
            or value(effect.facts, "location_address")
        ),
        media_urls=media_urls,
        reporter_latitude=_coordinate(value(effect.facts, "reporter_device_latitude"), key="reporter_device_latitude"),
        reporter_longitude=_coordinate(value(effect.facts, "reporter_device_longitude"), key="reporter_device_longitude"),
        report_context={
            **{key: value(effect.facts, key) for key in ("occurred_at_text", "incident_location_status", "reporter_device_captured_at", "reporter_device_accuracy") if value(effect.facts, key)},
            "capture_times_by_url": capture_times_by_url,
            "media_sources_by_url": media_sources_by_url,
            "gallery_upload_reason": gallery_upload_reason,
        },
        classification=effect.classification,
        created_at=effect.created_at,
        assessment=incident_assessment,
        photo_observations=photo_observations,
    )


def _failure_category(exc: BaseException) -> str:
    """Coarse, non-revealing category for a failed submission effect.

    Deliberately derived from the exception's type and defining module only. The
    exception *message* is never inspected or logged, because repository and HTTP
    errors embed URLs, payload fragments, and constraint text. ``httpx`` is
    classified by module name rather than imported, so this module keeps its lazy
    optional-dependency boundary.
    """
    module = type(exc).__module__.split(".")[0]
    if isinstance(exc, IncidentNotFoundError):
        return "target_missing"
    if isinstance(exc, PermissionError):
        return "not_permitted"
    if module in {"pydantic", "pydantic_core"} or isinstance(
        exc, (ValueError, TypeError)
    ):
        # Almost always an incomplete report: a required fact never arrived, so
        # SubmitReportInput could not be constructed.
        return "invalid_report_data"
    if module in {"httpx", "httpcore"}:
        return "transport"
    if isinstance(exc, RuntimeError):
        return "conflicting_or_unsafe_state"
    return "unexpected"


class CoordinatorSession:
    """One conversation's state plus its injected execution ports."""

    def __init__(
        self,
        *,
        conversation_id: str,
        repo: IncidentRepository,
        vision: VisionPort | None = None,
        reasoning: ReasoningPort | None = None,
        owner_id: str,
        now_fn=None,
        restored_state: CoordinatorState | None = None,
        dispatched_events: list[str] | None = None,
        effect_results: list[str] | None = None,
    ) -> None:
        self.conversation_id = conversation_id
        self.owner_id = owner_id
        self.repo = repo
        self.vision = vision or VisionPort()
        self.reasoning = reasoning or ReasoningPort()
        self._now_fn = now_fn or (lambda: datetime.now(timezone.utc))
        self.state = restored_state or CoordinatorState(conversation_id=conversation_id)
        if self.state.active_operation is not None:
            # An effect cannot safely resume halfway through a provider call
            # after a process restart. Hold the report for an explicit retry;
            # the resident's persisted facts and idempotency key remain intact.
            self.state = self.state.model_copy(
                update={
                    "status": WorkflowStatus.RECOVERABLE_ERROR,
                    "error_message": "operation interrupted; retry is required",
                    "active_operation": None,
                }
            )
        self._lock = RLock()
        self.dispatched_events: list[str] = list(dispatched_events or [])
        self.effect_results: list[str] = list(effect_results or [])

    def _execute(self, state: CoordinatorState, effect) -> Event:
        """Run one effect only when the current coordinator state permits it."""
        if effect.conversation_id != state.conversation_id:
            raise PermissionError("effect conversation does not match current state")
        if effect.report_scope_id != state.report_scope_id:
            raise PermissionError("effect report scope does not match current state")
        if effect.expected_state != state.status:
            raise PermissionError("effect is not permitted in the current state")
        if isinstance(effect, (AnalyzeEvidence, SubmitReport, InterpretTurn)):
            operation = state.active_operation
            if operation is None or operation.operation_id != effect.operation_id:
                raise PermissionError("effect operation is no longer active")
            if operation.cancelled or operation.expected_state != state.status:
                raise PermissionError("effect operation is not permitted in the current state")
        if isinstance(effect, AnswerGeneralQuestion):
            if effect.operation_id not in state.pending_help_operation_ids:
                raise PermissionError("help operation is no longer pending")
        if isinstance(effect, SubmitReport):
            if not state.resident_confirmed:
                raise PermissionError("submission requires explicit resident confirmation")
            if effect.idempotency_key != state.idempotency_key:
                raise PermissionError("effect idempotency key does not match current report")
        if isinstance(effect, AnalyzeEvidence):
            self.effect_results.append("analyze_evidence")
            return self.vision.analyze(effect)
        if isinstance(effect, AnswerGeneralQuestion):
            self.effect_results.append("answer_general_question")
            return self.reasoning.answer(effect)
        if isinstance(effect, InterpretTurn):
            self.effect_results.append("interpret_turn")
            interpreted = self.reasoning.interpret(effect)
            if isinstance(interpreted, TurnInterpreted):
                # Preserve the untrusted model result, but carry the original
                # resident text separately so policy can assign resident
                # provenance to an explicitly interpreted draft correction.
                return interpreted.model_copy(
                    update={"resident_text": effect.text, "media_ids": effect.media_ids, "evidence_facts": effect.evidence_facts}
                )
            return interpreted
        if isinstance(effect, SubmitReport):
            self.effect_results.append("submit_report")
            try:
                advisory = state.vision_advisory
                incident_assessment = None
                photo_observations = ()
                if advisory is not None:
                    incident_assessment = getattr(advisory, "incident_assessment", None)
                    photo_observations = tuple(
                        getattr(advisory, "photo_observations", ()) or ()
                    )
                input_ = _facts_to_submit_input(
                    effect=effect,
                    conversation_id=state.conversation_id,
                    report_scope_id=state.report_scope_id,
                    owner_id=self.owner_id,
                    media_ids=state.media_ids,
                    incident_assessment=incident_assessment,
                    photo_observations=photo_observations,
                )
                result = submit_tool(self.repo, input_)
            except Exception as exc:  # noqa: BLE001 - typed safe coordinator failure
                # The resident copy stays generic (see the SubmissionFailed
                # message below). This log line is the only diagnosis aid, so it
                # records the exception TYPE and a coarse category and nothing
                # else: no message text, no payload, no provider or database
                # detail, no token, and no URL. A validation failure here almost
                # always means a required fact never arrived, which is otherwise
                # indistinguishable from a transport failure in the logs.
                _logger.warning(
                    "submission effect failed",
                    extra={
                        "extra": {
                            "conversation_id": effect.conversation_id,
                            "report_scope_id": effect.report_scope_id,
                            "operation_id": effect.operation_id,
                            "error_type": type(exc).__name__,
                            "error_category": _failure_category(exc),
                        }
                    },
                )
                return SubmissionFailed(
                    event_id=f"{effect.effect_id}:failed",
                    conversation_id=effect.conversation_id,
                    created_at=effect.created_at,
                    report_scope_id=effect.report_scope_id,
                    operation_id=effect.operation_id,
                    expected_state=effect.expected_state,
                    message="submission failed",
                )
            return SubmissionAccepted(
                event_id=f"{effect.effect_id}:accepted",
                conversation_id=effect.conversation_id,
                created_at=effect.created_at,
                report_scope_id=effect.report_scope_id,
                operation_id=effect.operation_id,
                expected_state=effect.expected_state,
                idempotency_key=effect.idempotency_key,
                receipt=Receipt(
                    incident_id=result.incident_id,
                    reference=result.incident_reference,
                    accepted_at=result.accepted_at,
                ),
            )
        raise TypeError(f"unsupported effect: {type(effect).__name__}")

    def dispatch(self, event: Event) -> TransitionResult:
        """Apply an event and its bounded effects atomically for this session."""
        with self._lock:
            result = transition(self.state, event)
            self.state = result.state
            if event.event_id:
                self.dispatched_events.append(event.event_id)
            pending = list(result.effects)
            for _ in range(MAX_EFFECT_LOOP):
                if not pending:
                    break
                effect = pending.pop(0)
                out_event = self._execute(self.state, effect)
                self.dispatched_events.append(out_event.event_id)
                sub = transition(self.state, out_event)
                self.state = sub.state
                pending.extend(sub.effects)
            if pending:
                raise RuntimeError("effect loop limit exceeded")
            return result


def transition(state: CoordinatorState, event: Event) -> TransitionResult:
    """Thin local alias so the runner owns its import surface."""
    from agent_k_core.transition import transition as core_transition

    return core_transition(state, event)


def session_factory(
    *,
    conversation_id: str,
    repo: IncidentRepository,
    vision: VisionPort | None = None,
    reasoning: ReasoningPort | None = None,
    owner_id: str,
) -> CoordinatorSession:
    return CoordinatorSession(
        conversation_id=conversation_id,
        repo=repo,
        vision=vision,
        reasoning=reasoning,
        owner_id=owner_id,
    )
