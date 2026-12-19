"""FastAPI transport around the tested Phase 1/2/3 stack.

Endpoints:
- ``GET /health``                       -> open health check (no auth).
- ``POST /v1/conversations``            -> create a conversation session (transcript opt-in).
- ``GET  /v1/conversations/{id}``       -> current coordinator state.
- ``POST /v1/conversations/{id}/events``-> dispatch one strict Phase 1 event.
- ``POST /v1/resident/incidents/{id}/conversation`` -> upload consented legacy transcript.
- ``GET  /v1/admin/incidents/{id}/conversation`` -> scoped, audited transcript read.
- ``GET  /v1/incidents/{reference}/status`` -> authoritative status lookup.
- ``GET  /v1/incidents/{incident_id}/assessment`` -> resident-safe assessment.
- ``POST /v1/incidents/{reference}/evidence``    -> append-only evidence.
- ``POST /v1/incidents/{reference}/corrections`` -> append-only correction.

There is deliberately no public raw-submit route: submission only happens when
the coordinator emits its ``submit_report`` effect after explicit resident
confirmation, executed against the injected repository. The append routes are
equally constrained: they call the same owner-bound authoritative tools, require
a durable operation key, and can never create an incident or change a status.
"""

from __future__ import annotations

import uuid
import json
import os
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit
from threading import RLock

from fastapi import BackgroundTasks, Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from agent_k_core.media_review import media_review_warning, video_needs_context
from agent_k_core.models import (
    EVENT_ADAPTER,
    AnswerGeneralQuestion,
    AnalyzeEvidence,
    ApplyCorrection,
    EditDraft,
    CoordinatorState,
    CancelDraft,
    Fact,
    FactProvenance,
    CancelOperation,
    ClarificationAnswered,
    ConfirmSubmission,
    ConnectivityRestored,
    GeneralQuestion,
    InterpretTurn,
    RequestFinalConfirmation,
    ResidentTurn,
    StartReport,
    VisionAdvisory,
    WorkflowStatus,
)

from agent_k_tools.repo import FakeIncidentRepo, IncidentRepository
from agent_k_tools.tools import (
    IncidentNotFoundError,
    append_correction,
    append_evidence,
    lookup_status,
)
from agent_k_display.views import to_admin_view, to_responder_view, to_resident_view

from .auth import ApiKeyMiddleware, resolved_resident_id, service_authenticated
from .admin_boundary import (
    AdminAnalyzer,
    AdminIncidentStore,
    AdminReanalysisRequest,
    CallSummarizeRequest,
    make_triage,
)
from .supabase_auth import AdminIdentity, bearer_token
from .contracts import (
    AppendCorrectionRequest,
    AppendEvidenceRequest,
    IncidentTranscriptUploadRequest,
    IncidentMediaReviewRequest,
    ResidentHelpRequest,
)
from .logging import configure_logging
from .runner import CoordinatorSession, ReasoningPort, VisionPort
from .shared_drafts import DraftStoreUnavailable, SharedDraftStore
from .transcripts import ConversationTranscriptStore

MAX_BODY_BYTES = 64 * 1024
EXTERNAL_EVENT_TYPES = (
    StartReport,
    ClarificationAnswered,
    ApplyCorrection,
    EditDraft,
    RequestFinalConfirmation,
    ConfirmSubmission,
    ConnectivityRestored,
    CancelOperation,
    CancelDraft,
    GeneralQuestion,
    ResidentTurn,
)


def _resident_state(state: CoordinatorState) -> dict:
    """Return the resident-safe coordinator projection.

    ``vision_advisory`` is retained on the coordinator/session for the later
    assessment and audit boundaries. It deliberately includes provider
    provenance, confidence, and per-photo diagnostic evidence, none of which
    is part of the resident-facing workflow contract.
    """
    projection = state.model_dump(mode="json")
    projection.pop("vision_advisory", None)
    projection.pop("submission_reviewed_media_ids", None)
    if projection.get("active_operation"):
        projection["active_operation"].pop("review_for_submission", None)
    reviewed = bool(state.media_ids and state.media_ids == state.submission_reviewed_media_ids)
    if state.media_ids:
        projection["submission_media_reviewed"] = reviewed
    advisory = state.vision_advisory
    if reviewed or advisory is not None:
        warning = media_review_warning(state.media_ids, advisory, state.classification)
        if warning:
            projection["media_review_warning"] = warning
        elif state.status in {WorkflowStatus.READY_FOR_REVIEW, WorkflowStatus.FINAL_CONFIRMATION,
                              WorkflowStatus.RECOVERABLE_ERROR} and video_needs_context(state):
            projection["media_needs_context"] = True
    if not reviewed and advisory and advisory.incident_assessment and not advisory.incident_assessment.accepted:
        projection["assessment_requires_resident_input"] = True
    # Candidate observations are the model/audit layer rather than resident
    # report facts.  Excluding them also prevents a provider-selected
    # ``source_type`` or confidence band from becoming accidental UI copy.
    projection["facts"] = [
        fact
        for fact in projection.get("facts", [])
        if fact.get("confirmation_state") != FactProvenance.CANDIDATE_OBSERVATION.value
    ]
    # The coordinator's internal unknown sentinel is not resident wording.
    # Preserve a JSON-safe absence instead of exposing it as a category.
    if projection.get("classification") == "unknown":
        projection["classification"] = None
    return projection


def _transcript_resident_text(event) -> str | None:
    if isinstance(event, ResidentTurn):
        return event.text.strip() or None
    if isinstance(event, (ClarificationAnswered, ApplyCorrection)):
        return event.fact.value.strip() or None
    if isinstance(event, GeneralQuestion):
        return event.question.strip() or None
    if isinstance(event, StartReport):
        description = next(
            (fact.value.strip() for fact in event.initial_facts if fact.key == "description" and fact.value.strip()),
            None,
        )
        return description
    if isinstance(event, ConfirmSubmission):
        return "Confirmed report submission."
    return None


def _transcript_assistant_text(event, before: CoordinatorState, after: CoordinatorState) -> str | None:
    if isinstance(event, (ResidentTurn, GeneralQuestion)) and after.help_response:
        return after.help_response
    for field in ("help_response", "clarification_question", "safety_guidance"):
        value = getattr(after, field)
        if value and value != getattr(before, field):
            return value
    return None


def _is_persistable_media_url(url: str) -> bool:
    """Allow durable public incident-media URLs; drop signed or unapproved URLs."""
    from agent_k_workers._transport import validate_media_url

    project_host = urlsplit(os.environ.get("SUPABASE_URL", "")).hostname
    allowed_hosts = (project_host,) if project_host else ("*.supabase.co",)
    try:
        parsed = validate_media_url(url.strip(), allowed_hosts=allowed_hosts)
    except Exception:  # noqa: BLE001 - unapproved or malformed URLs are stripped
        return False
    return (
        parsed.path.startswith("/storage/v1/object/public/incident-media/")
        and not parsed.query
        and not parsed.fragment
    )


def _filter_persisted_facts(facts: list[dict]) -> list[dict]:
    """Keep durable public incident-media URLs while stripping signed/unapproved ones."""
    kept: list[dict] = []
    for fact in facts:
        key = str(fact.get("key", ""))
        value = str(fact.get("value", ""))
        if key == "media_urls":
            urls = [part.strip() for part in value.split(",") if _is_persistable_media_url(part)]
            if urls:
                kept.append({**fact, "value": ",".join(urls)})
            continue
        if key.startswith("media_url:"):
            if _is_persistable_media_url(value):
                kept.append(fact)
            continue
        if key.startswith("media_url"):
            continue
        kept.append(fact)
    return kept


class _SessionStateStore:
    """Small local durable store for single-process capstone deployments.

    It is deliberately file-backed rather than a new service or queue. The
    store contains coordinator state and ownership metadata only; secrets are
    never written. Multi-instance production deployment still requires an
    operator-selected shared store before scaling beyond one API process.
    """

    def __init__(self, path: str | Path) -> None:
        self.root = Path(path)
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        # Best-effort on Windows; on POSIX this prevents other local users from
        # reading resident snapshots. Operators may provide a protected path.
        try:
            self.root.chmod(0o700)
        except OSError:
            pass
        self._lock = RLock()

    def _file(self, conversation_id: str) -> Path:
        safe = "".join(char for char in conversation_id if char.isalnum() or char in "-_ ")
        return self.root / f"{safe}.json"

    def load(self) -> list[dict]:
        records: list[dict] = []
        with self._lock:
            for path in self.root.glob("conv-*.json"):
                try:
                    payload = json.loads(path.read_text(encoding="utf-8"))
                    if isinstance(payload, dict):
                        records.append(payload)
                except (OSError, ValueError):
                    # A partial/corrupt record is ignored; the resident still
                    # retains its local draft and can enter the recoverable path.
                    continue
        return records

    def save(self, payload: dict) -> None:
        target = self._file(payload["conversation_id"])
        temporary = target.with_suffix(".tmp")
        with self._lock:
            temporary.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
            os.replace(temporary, target)


def _draft_snapshot(session: CoordinatorSession, transcript_enabled: bool, transcript_status: str) -> dict:
    state = session.state.model_dump(mode="json")
    state["facts"] = _filter_persisted_facts(state.get("facts", []))
    return {
        "conversation_id": session.conversation_id,
        "owner_id": session.owner_id,
        "state": state,
        "dispatched_events": session.dispatched_events,
        "effect_results": session.effect_results,
        "transcript_enabled": transcript_enabled,
        "transcript_status": transcript_status,
    }


def create_app(
    *,
    api_key: str,
    repo: IncidentRepository | None = None,
    vision: VisionPort | None = None,
    reasoning: ReasoningPort | None = None,
    max_body_bytes: int = MAX_BODY_BYTES,
    owner_provider=None,
    resident_auth=None,
    admin_auth=None,
    admin_store: AdminIncidentStore | None = None,
    admin_analyzer: AdminAnalyzer | None = None,
    evidence_registry=None,
    now_fn=None,
    session_store_path: str | Path | None = None,
    transcript_store: ConversationTranscriptStore | None = None,
    shared_draft_store: SharedDraftStore | None = None,
    host_name: str | None = None,
) -> FastAPI:
    logger = configure_logging()
    sessions: dict[str, CoordinatorSession] = {}
    repository = repo or FakeIncidentRepo()
    analysis_vision = vision or VisionPort()
    now = now_fn or (lambda: datetime.now(timezone.utc))
    session_store = _SessionStateStore(session_store_path) if session_store_path else None
    transcript_enabled_by_conversation: dict[str, bool] = {}
    transcript_status_by_conversation: dict[str, str] = {}

    def _restore(record: dict) -> tuple[CoordinatorSession, bool, str]:
        conversation_id = record["conversation_id"]
        owner_id = record["owner_id"]
        if not isinstance(conversation_id, str) or not isinstance(owner_id, str):
            raise ValueError("invalid saved conversation identity")
        session = CoordinatorSession(
            conversation_id=conversation_id,
            repo=repository,
            vision=analysis_vision,
            reasoning=reasoning or ReasoningPort(),
            owner_id=owner_id,
            restored_state=CoordinatorState.model_validate_json(json.dumps(record["state"])),
            dispatched_events=record.get("dispatched_events") or [],
            effect_results=record.get("effect_results") or [],
        )
        enabled = record.get("transcript_enabled") is True
        status = record.get("transcript_status")
        if status not in {"saved", "unavailable", "not_consented"}:
            status = "saved" if enabled else "not_consented"
        return session, enabled, status

    def _restore_evidence(session: CoordinatorSession) -> None:
        if evidence_registry is not None and session.state.report_scope_id:
            evidence_registry.record_facts(
                conversation_id=session.conversation_id,
                report_scope_id=session.state.report_scope_id,
                facts=tuple(f for f in session.state.facts if f.confirmation_state in {
                    FactProvenance.RESIDENT_REPORTED, FactProvenance.RESIDENT_CONFIRMED,
                }),
            )

    if session_store is not None:
        snapshots = []
        for record in session_store.load():
            try:
                session, enabled, status = _restore(record)
                if shared_draft_store is None:
                    _restore_evidence(session)
                    sessions[session.conversation_id] = session
                    transcript_enabled_by_conversation[session.conversation_id] = enabled
                    transcript_status_by_conversation[session.conversation_id] = status
            except (KeyError, TypeError, ValueError):
                continue
            if shared_draft_store is not None:
                snapshots.append(_draft_snapshot(session, enabled, status))
        if shared_draft_store is not None:
            for start in range(0, len(snapshots), 10):
                shared_draft_store.insert(snapshots[start:start + 10])

    def _resolve_owner(request: Request) -> str | None:
        """Server-derived resident owner for a request.

        The owner is never taken from a caller-selected query parameter, custom
        owner header, or untrusted client body. It comes from the authenticated
        request identity: either the injected provider (tests / trusted
        embedding) or, by default, the resident UUID that the auth middleware
        derived from a Supabase-validated resident access token.

        Any falsy or whitespace-only value is normalized to ``None`` so every
        ownership check fails closed instead of forwarding a blank identity into
        an authoritative contract.
        """
        if owner_provider is not None:
            owner_id = owner_provider(request)
        else:
            owner_id = resolved_resident_id(request)
        if not isinstance(owner_id, str):
            return None
        owner_id = owner_id.strip()
        return owner_id or None

    app = FastAPI(
        title="iReport Agent K API",
        version="0.1.0",
        docs_url=None,
        redoc_url=None,
    )
    app.add_middleware(
        ApiKeyMiddleware,
        api_key=api_key,
        exempt_paths=("/health",),
        resident_auth=resident_auth,
    )

    @app.exception_handler(DraftStoreUnavailable)
    async def shared_draft_unavailable(_request: Request, _error: DraftStoreUnavailable):
        return JSONResponse(status_code=503, content={"detail": "shared draft storage is unavailable"})

    def _session(conversation_id: str, request: Request) -> CoordinatorSession:
        owner_id = _resolve_owner(request)
        if shared_draft_store is not None and owner_id is not None:
            record = shared_draft_store.read(conversation_id, owner_id)
            if record is not None:
                return _restore(record)[0]
            raise HTTPException(status_code=404, detail="conversation not found")
        session = sessions.get(conversation_id)
        if session is None or owner_id is None or session.owner_id != owner_id:
            raise HTTPException(status_code=404, detail="conversation not found")
        return session

    async def _writable_draft(conversation_id: str, request: Request):
        if shared_draft_store is None:
            session = _session(conversation_id, request)
            yield (
                session,
                transcript_enabled_by_conversation.get(conversation_id, False),
                transcript_status_by_conversation.get(conversation_id, "not_consented"),
                None,
            )
            return
        owner_id = _resolve_owner(request)
        if owner_id is None:
            raise HTTPException(status_code=404, detail="conversation not found")
        lease_id, record = await run_in_threadpool(shared_draft_store.claim, conversation_id, owner_id)
        if record is None:
            if await run_in_threadpool(shared_draft_store.read, conversation_id, owner_id) is None:
                raise HTTPException(status_code=404, detail="conversation not found")
            raise HTTPException(status_code=409, detail="conversation update already in progress")
        try:
            session, enabled, status = _restore(record)
            _restore_evidence(session)
            yield session, enabled, status, lease_id
        finally:
            try:
                await run_in_threadpool(shared_draft_store.release, conversation_id, owner_id, lease_id)
            except DraftStoreUnavailable:
                logger.warning("draft lease release failed", extra={"conversation_id": conversation_id})

    def _admin_identity(request: Request):
        # Chief and Desk Officer sessions remain derived from Supabase and
        # retain their agency/station scope.
        token = bearer_token(request.headers.get("Authorization"))
        identity = admin_auth.identity_for_token(token) if admin_auth is not None else None
        if identity is not None:
            return identity

        # The local desktop System Admin uses a PIN rather than a Supabase
        # session. The API key has already passed constant-time transport
        # authentication in ApiKeyMiddleware, so it can establish the local
        # Admin identity for this trusted desktop boundary.
        if service_authenticated(request):
            return AdminIdentity(user_id="local-service-admin", role="Admin")

        raise HTTPException(status_code=403, detail="authorized admin session or service credential required")

    @app.middleware("http")
    async def enforce_body_size(request: Request, call_next):
        if request.method in {"POST", "PUT", "PATCH"}:
            length = request.headers.get("content-length")
            if length and length.isdigit() and int(length) > max_body_bytes:
                return JSONResponse(
                    status_code=413,
                    content={"detail": "request body too large"},
                )
        return await call_next(request)

    @app.get("/health")
    def health():
        result = {"status": "ok", "service": "agent-k", "version": "0.1.0"}
        return JSONResponse(result, headers={"X-Agent-K-Origin": host_name}) if host_name else result

    @app.post("/v1/resident/help")
    def resident_help(payload: ResidentHelpRequest, request: Request):
        """Interpret an idle resident message without opening a report.

        The resident app uses this scope-free entry point before it creates a
        report. The reasoning worker classifies the message; the app starts a
        report only for an incident-like interpretation. No report state is
        created by this endpoint.
        """
        if _resolve_owner(request) is None:
            raise HTTPException(status_code=401, detail="resident identity required")
        operation_id = f"help-op-{uuid.uuid4()}"
        result = (reasoning or ReasoningPort()).interpret(
            InterpretTurn(
                effect_id=f"help-effect-{uuid.uuid4()}",
                conversation_id=f"help-conv-{uuid.uuid4()}",
                report_scope_id=f"help-scope-{uuid.uuid4()}",
                operation_id=operation_id,
                expected_state=WorkflowStatus.IDLE,
                created_at=now(),
                text=payload.text.strip(),
                facts=tuple(
                    Fact(
                        key=f"reporter_{key}", value=str(value),
                        source_type="resident_device", source_id=operation_id,
                        confirmation_state=FactProvenance.RESIDENT_REPORTED,
                    )
                    for key, value in (
                        payload.resident_location.model_dump().items()
                        if payload.resident_location is not None else ()
                    )
                    if value is not None
                ),
            )
        )
        return {
            "chat_response": result.answer or result.clarification_question or "How can I help?",
            "is_emergency": False,
            "incident_type": "normal",
            "recommended_agency": "unknown",
            "severity": None,
            "turn_intent": result.intent,
            "target": result.target,
        }

    @app.post("/v1/conversations", status_code=201)
    async def create_conversation(request: Request):
        conversation_id = f"conv-{uuid.uuid4()}"
        owner_id = _resolve_owner(request)
        if owner_id is None:
            raise HTTPException(status_code=401, detail="resident identity required")
        body = await request.body()
        if len(body) > max_body_bytes:
            raise HTTPException(status_code=413, detail="request body too large")
        consent = False
        if body.strip():
            try:
                payload = json.loads(body)
            except ValueError as exc:
                raise HTTPException(status_code=422, detail="invalid conversation options") from exc
            if not isinstance(payload, dict) or set(payload) - {"transcript_consent"}:
                raise HTTPException(status_code=422, detail="invalid conversation options")
            consent = payload.get("transcript_consent", False)
            if type(consent) is not bool:
                raise HTTPException(status_code=422, detail="invalid transcript consent")

        transcript_enabled = False
        transcript_status = "not_consented"
        if consent:
            if transcript_store is None:
                transcript_status = "unavailable"
            else:
                consented_at = now()
                try:
                    transcript_store.purge_expired()
                except Exception:  # noqa: BLE001 - cleanup cannot interrupt chat creation
                    logger.warning("expired transcript cleanup unavailable")
                try:
                    transcript_store.create(
                        conversation_id=conversation_id,
                        resident_id=owner_id,
                        consented_at=consented_at,
                        expires_at=consented_at + timedelta(days=90),
                    )
                    transcript_enabled = True
                    transcript_status = "saved"
                except Exception:  # noqa: BLE001 - transcript storage never blocks chat
                    transcript_status = "unavailable"
                    logger.warning(
                        "consented transcript storage unavailable",
                        extra={"conversation_id": conversation_id},
                    )
        session = CoordinatorSession(
            conversation_id=conversation_id,
            repo=repository,
            vision=analysis_vision,
            reasoning=reasoning or ReasoningPort(),
            owner_id=owner_id,
        )
        snapshot = _draft_snapshot(session, transcript_enabled, transcript_status)
        if shared_draft_store is not None:
            await run_in_threadpool(shared_draft_store.insert, [snapshot])
        else:
            transcript_enabled_by_conversation[conversation_id] = transcript_enabled
            transcript_status_by_conversation[conversation_id] = transcript_status
            sessions[conversation_id] = session
            if session_store is not None:
                session_store.save(snapshot)
        logger.info("conversation created", extra={"conversation_id": conversation_id})
        return {
            "conversation_id": conversation_id,
            "status": "idle",
            "transcript_status": transcript_status,
        }

    @app.post("/v1/resident/incidents/{incident_id}/conversation", status_code=201)
    async def upload_incident_conversation(incident_id: str, request: Request):
        payload = await _append_body(request, IncidentTranscriptUploadRequest)
        owner_id = _resolve_owner(request)
        if owner_id is None:
            raise HTTPException(status_code=401, detail="resident identity required")
        if payload.consent is not True:
            raise HTTPException(status_code=422, detail="transcript consent is required")
        if transcript_store is None:
            raise HTTPException(status_code=503, detail="conversation transcripts are not configured")
        status = lookup_status(repository, incident_id=incident_id, owner_id=owner_id)
        if status is None:
            raise HTTPException(status_code=404, detail="incident not found")
        if any(message.created_at.tzinfo is None for message in payload.messages):
            raise HTTPException(status_code=422, detail="transcript timestamps must include a timezone")

        conversation_id = f"incident-{incident_id}"
        consented_at = now()
        try:
            try:
                transcript_store.purge_expired()
            except Exception:  # noqa: BLE001 - cleanup cannot block transcript acceptance
                logger.warning("expired transcript cleanup unavailable")
            transcript_store.create(
                conversation_id=conversation_id,
                resident_id=owner_id,
                incident_id=incident_id,
                consented_at=consented_at,
                expires_at=None,
            )
            for message in payload.messages:
                transcript_store.append(
                    event_id=f"resident-upload:{incident_id}:{message.message_id}",
                    conversation_id=conversation_id,
                    resident_id=owner_id,
                    role=message.role,
                    content=message.content,
                    created_at=message.created_at,
                )
        except Exception as exc:  # noqa: BLE001 - caller treats transcript upload as best effort
            logger.warning(
                "resident transcript upload unavailable",
                extra={"incident_id": incident_id},
            )
            raise HTTPException(status_code=503, detail="conversation transcript is unavailable") from exc
        return {"incident_id": incident_id, "transcript_status": "saved"}

    @app.get("/v1/conversations/{conversation_id}")
    def get_conversation(conversation_id: str, request: Request):
        session = _session(conversation_id, request)
        return {
            "conversation_id": conversation_id,
            "state": _resident_state(session.state),
            "dispatched_events": session.dispatched_events,
        }

    @app.post("/v1/conversations/{conversation_id}/events")
    async def dispatch_event(
        conversation_id: str,
        request: Request,
        background_tasks: BackgroundTasks,
        draft=Depends(_writable_draft),
    ):
        session, transcript_enabled, transcript_status, lease_id = draft
        body = await request.body()
        if len(body) > max_body_bytes:
            raise HTTPException(status_code=413, detail="request body too large")
        try:
            event = EVENT_ADAPTER.validate_json(body)
        except Exception as exc:  # noqa: BLE001 - surface as a 422 for the client
            raise HTTPException(
                status_code=422,
                detail="invalid event payload",
            ) from exc
        if not isinstance(event, EXTERNAL_EVENT_TYPES):
            raise HTTPException(status_code=422, detail="event type is not accepted")
        if isinstance(event, ResidentTurn) and session.state.status == WorkflowStatus.SUBMITTED and session.state.receipt:
            # Interpret a continued conversation against saved updates from both
            # resident entry points. The accepted incident itself stays immutable.
            content = await run_in_threadpool(repository.get_incident_content, session.state.receipt.incident_id)
            if content is not None:
                followups = tuple(Fact(key=f"resident_evidence:{entry['source_id']}",
                    value=entry["text"], source_type="resident_message", source_id=entry["source_id"],
                    confirmation_state=FactProvenance.RESIDENT_REPORTED)
                    for entry in content.get("_response_evidence", ()) if entry.get("text"))
                session.state = session.state.model_copy(update={"facts": tuple(
                    f for f in session.state.facts if not f.key.startswith("resident_evidence:")) + followups})
                if evidence_registry is not None:
                    evidence_registry.record_facts(conversation_id=conversation_id,
                        report_scope_id=session.state.report_scope_id or "", facts=followups)
        external_facts = []
        if isinstance(event, StartReport):
            external_facts.extend(event.initial_facts)
        elif isinstance(event, (ClarificationAnswered, ApplyCorrection)):
            external_facts.append(event.fact)
        elif isinstance(event, (ResidentTurn, EditDraft)):
            external_facts.extend(event.evidence_facts)
        if any(
            fact.confirmation_state not in {
                FactProvenance.RESIDENT_REPORTED,
                FactProvenance.RESIDENT_CONFIRMED,
            }
            for fact in external_facts
        ):
            raise HTTPException(status_code=422, detail="fact provenance is not accepted")
        if evidence_registry is not None and external_facts:
            # Record only resident-submitted evidence, scoped to this conversation
            # and this report scope, so the vision adapter can resolve media ids
            # without the pure core ever carrying URLs.
            evidence_registry.record_facts(
                conversation_id=conversation_id,
                report_scope_id=(
                    event.report_scope_id
                    if isinstance(event, StartReport)
                    else session.state.report_scope_id or ""
                ),
                facts=external_facts,
            )
        previous_state = session.state
        result = await run_in_threadpool(session.dispatch, event)
        if evidence_registry is not None and not result.ignored:
            evidence_registry.forget(conversation_id=conversation_id, report_scope_id=session.state.report_scope_id or "")
            evidence_registry.record_facts(conversation_id=conversation_id,
                report_scope_id=session.state.report_scope_id or "",
                facts=tuple(f for f in session.state.facts if f.confirmation_state in {
                    FactProvenance.RESIDENT_REPORTED, FactProvenance.RESIDENT_CONFIRMED}))
        if transcript_enabled and transcript_store is not None and not result.ignored:
            transcript_status = "saved"
            created_at = event.created_at
            resident_text = _transcript_resident_text(event)
            assistant_text = _transcript_assistant_text(event, previous_state, session.state)
            try:
                if resident_text:
                    transcript_store.append(
                        event_id=event.event_id,
                        conversation_id=conversation_id,
                        resident_id=session.owner_id,
                        role="resident",
                        content=resident_text[:12000],
                        created_at=created_at,
                    )
                if assistant_text:
                    transcript_store.append(
                        event_id=f"{event.event_id}:assistant",
                        conversation_id=conversation_id,
                        resident_id=session.owner_id,
                        role="assistant",
                        content=assistant_text[:12000],
                        created_at=created_at,
                    )
            except Exception:  # noqa: BLE001 - transcript storage never blocks workflow
                transcript_status = "unavailable"
                logger.warning(
                    "consented transcript append unavailable",
                    extra={"conversation_id": conversation_id, "event_id": event.event_id},
                )
            if (
                isinstance(event, ConfirmSubmission)
                and session.state.status == WorkflowStatus.SUBMITTED
                and session.state.receipt is not None
            ):
                try:
                    transcript_store.link_incident(
                        conversation_id=conversation_id,
                        incident_id=session.state.receipt.incident_id,
                    )
                except Exception:  # noqa: BLE001 - report acceptance is authoritative
                    transcript_status = "unavailable"
                    logger.warning(
                        "consented transcript incident link unavailable",
                        extra={"conversation_id": conversation_id},
                    )
        snapshot = _draft_snapshot(session, transcript_enabled, transcript_status)
        if shared_draft_store is not None:
            await run_in_threadpool(shared_draft_store.save, snapshot, lease_id)
        else:
            transcript_status_by_conversation[conversation_id] = transcript_status
            if session_store is not None:
                session_store.save(snapshot)
        if (
            isinstance(event, ConfirmSubmission)
            and not result.ignored
            and session.state.status == WorkflowStatus.SUBMITTED
            and session.state.receipt is not None
        ):
            # The incident receipt is authoritative and returned first. Vision
            # is advisory work and must never hold the resident's submission
            # response open or be able to undo the accepted incident.
            background_tasks.add_task(
                _reassess_submitted_incident,
                session.state.receipt.incident_id,
                session.state.receipt.reference,
                update_text="",
            )
        logger.info(
            "event dispatched",
            extra={
                "conversation_id": conversation_id,
                "event_id": event.event_id,
                "kind": event.kind,
            },
        )
        return {
            "conversation_id": conversation_id,
            "state": _resident_state(session.state),
            "transition": result.model_dump(mode="json", exclude={"state"}),
            "effect_results": session.effect_results,
            "transcript_status": transcript_status,
        }

    @app.get("/v1/incidents/{reference}/status")
    def incident_status(reference: str, request: Request):
        owner_id = _resolve_owner(request)
        # Fail closed: without a server-derived resident owner the endpoint cannot
        # establish ownership, so it is indistinguishable from not-found rather
        # than exposing any incident to a holder of the shared API key alone.
        if owner_id is None:
            raise HTTPException(status_code=404, detail="incident not found")
        status = lookup_status(
            repository, incident_reference=reference, owner_id=owner_id
        )
        if status is None:
            raise HTTPException(status_code=404, detail="incident not found")
        return status.model_dump(mode="json")

    @app.get("/v1/incidents/{incident_id}/assessment")
    def resident_incident_assessment(incident_id: str, request: Request):
        """Return the current, resident-safe Agent K assessment.

        Ownership is checked against the same server-derived resident identity
        used by the status and append routes. The full versioned assessment
        remains an admin/responder concern; residents receive only the
        audience-shaped projection, which includes the contextual overview,
        determined findings, uncertainties, and focused questions.
        """
        owner_id = _resolve_owner(request)
        if owner_id is None:
            raise HTTPException(status_code=404, detail="incident not found")
        status = lookup_status(
            repository, incident_id=incident_id, owner_id=owner_id
        )
        if status is None:
            raise HTTPException(status_code=404, detail="incident not found")

        try:
            records = repository.get_incident_assessments(incident_id)
        except Exception:  # noqa: BLE001 - advisory evidence is optional
            records = ()
        current = next(
            (record for record in records if record.is_current),
            records[-1] if records else None,
        )
        return {
            "incident_id": status.incident_id,
            "assessment": asdict(to_resident_view(current)) if current else None,
            "advisory_only": True,
            "source": "agent-k-v2",
        }

    def _owned_incident_id(reference: str, request: Request) -> tuple[str, str]:
        """Resolve ``reference`` to an owned incident id, or 404.

        A missing incident and an incident owned by somebody else produce the
        identical 404 body, so the route cannot be used to probe for the
        existence of another resident's report.
        """
        owner_id = _resolve_owner(request)
        if owner_id is None:
            raise HTTPException(status_code=404, detail="incident not found")
        try:
            uuid.UUID(reference)
        except ValueError:
            status = lookup_status(
                repository, incident_reference=reference, owner_id=owner_id
            )
        else:
            status = lookup_status(
                repository, incident_id=reference, owner_id=owner_id
            )
        if status is None:
            raise HTTPException(status_code=404, detail="incident not found")
        return status.incident_id, owner_id

    async def _append_body(request: Request, model):
        body = await request.body()
        if len(body) > max_body_bytes:
            raise HTTPException(status_code=413, detail="request body too large")
        try:
            return model.model_validate_json(body)
        except Exception as exc:  # noqa: BLE001 - surface as a 422 for the client
            raise HTTPException(
                status_code=422, detail="invalid append payload"
            ) from exc

    reassessment_locks: dict[str, RLock] = {}

    def _reassess_submitted_incident(incident_id: str, reference: str, *, update_text: str) -> None:
        # Read evidence inside the lock: queued updates always assess the newest
        # stored content and cannot publish an older snapshot after a newer one.
        with reassessment_locks.setdefault(incident_id, RLock()):
            _reassess_submitted_incident_locked(incident_id, reference, update_text=update_text)

    def _reassess_submitted_incident_locked(
        incident_id: str, reference: str, *, update_text: str
    ) -> None:
        """Best-effort re-analysis of a submitted incident after a resident append.

        The corpus for the re-analysis is the *stored* incident content (the
        accepted description plus its retained media URLs) with the appended
        resident update text folded in as an additional resident fact. This
        deliberately does not require a fresh conversational session: the
        coordinator already accepted the report, so the analysis runs directly
        over the canonical incident record and persists a newer versioned
        advisory. Any failure is logged and swallowed — the append itself, which
        is the authoritative operation, is never blocked by an advisory refresh.
        """
        conversation_id = f"incident-reassess-{incident_id}"
        scope_id = f"scope-{uuid.uuid4()}"
        try:
            content = repository.get_incident_content(incident_id)
            if content is None:
                logger.warning(
                    "incident reassessment skipped (content unavailable)",
                    extra={"incident_reference": reference},
                )
                return
            description = str(content.get("description") or "").strip()
            media_urls = tuple(
                str(url) for url in (content.get("media_urls") or ()) if url
            )
            media_urls = tuple(dict.fromkeys((*media_urls, *(str(url) for entry in content.get("_response_evidence", ()) for url in entry.get("media_urls", ()) if url))))
            media_ids = tuple(
                f"media-{index}" for index, _ in enumerate(media_urls)
            )
            facts: list[Fact] = [
                Fact(
                    key="description",
                    value=description or "No description supplied",
                    source_type="incident_reassessment",
                    source_id=incident_id,
                    confirmation_state=FactProvenance.RESIDENT_REPORTED,
                )
            ]
            from agent_k_tools.resident_evidence import analysis_context_facts
            facts.extend(analysis_context_facts(content))
            for key in ("latitude", "longitude", "location_address"):
                stored_value = content.get(key)
                if stored_value is None or not str(stored_value).strip():
                    continue
                facts.append(
                    Fact(
                        key=key,
                        value=str(stored_value),
                        source_type="incident_reassessment",
                        source_id=incident_id,
                        confirmation_state=FactProvenance.RESIDENT_CONFIRMED,
                    )
                )
            facts.extend(
                Fact(
                    key=f"media_url:{media_id}",
                    value=url,
                    source_type="incident_reassessment",
                    source_id=incident_id,
                    confirmation_state=FactProvenance.RESIDENT_REPORTED,
                )
                for media_id, url in zip(media_ids, media_urls)
            )
            facts.extend(Fact(key=f"resident_evidence:{entry['source_id']}", value=entry["text"],
                source_type="resident_message", source_id=entry["source_id"],
                confirmation_state=FactProvenance.RESIDENT_REPORTED)
                for entry in content.get("_response_evidence", ()) if entry.get("text"))
            if update_text and update_text.strip():
                facts.append(
                    Fact(
                        key="appended_update_text",
                        value=update_text.strip(),
                        source_type="incident",
                        source_id=incident_id,
                        confirmation_state=FactProvenance.RESIDENT_REPORTED,
                    )
                )
            if evidence_registry is not None:
                evidence_registry.record_facts(
                    conversation_id=conversation_id,
                    report_scope_id=scope_id,
                    facts=facts,
                )
            result = analysis_vision.analyze(
                AnalyzeEvidence(
                    effect_id=f"effect-{uuid.uuid4()}",
                    conversation_id=conversation_id,
                    report_scope_id=scope_id,
                    operation_id=f"operation-{uuid.uuid4()}",
                    expected_state=WorkflowStatus.ANALYZING,
                    created_at=now(),
                    media_ids=media_ids,
                )
            )
            repository.persist_reassessment(
                incident_id,
                classification=getattr(result, "classification", None),
                assessment=getattr(result, "incident_assessment", None),
                photo_observations=getattr(result, "photo_observations", None) or (),
                created_at=now(),
            )
            logger.info(
                "incident re-assessed after resident append",
                extra={"incident_reference": reference},
            )
        except Exception:  # noqa: BLE001 - advisory refresh must never fail the append
            logger.warning(
                "incident re-assessment skipped",
                extra={"incident_reference": reference},
            )
        finally:
            if evidence_registry is not None:
                evidence_registry.forget(
                    conversation_id=conversation_id, report_scope_id=scope_id
                )

    @app.post("/v1/incidents/{reference}/media-review")
    async def review_incident_media(reference: str, request: Request):
        try:
            uuid.UUID(reference)
        except ValueError:
            incident_id, owner_id = _owned_incident_id(reference, request)
        else:
            owner_id = _resolve_owner(request)
            if owner_id is None or lookup_status(repository, incident_id=reference, owner_id=owner_id) is None:
                raise HTTPException(status_code=404, detail="incident not found")
            incident_id = reference
        payload = await _append_body(request, IncidentMediaReviewRequest)
        urls = tuple(dict.fromkeys(payload.media_urls))
        provenance = payload.model_dump(mode="json", exclude_none=True)["photo_provenance_by_url"]
        project_host = urlsplit(os.environ.get("SUPABASE_URL", "")).hostname
        from agent_k_workers._transport import validate_media_url
        from agent_k_workers.vision_video import media_mime_type
        try:
            for url in urls:
                parsed = validate_media_url(url, allowed_hosts=(project_host,) if project_host else ())
                if not parsed.path.startswith("/storage/v1/object/public/incident-media/") or parsed.query or parsed.fragment:
                    raise ValueError("invalid attachment")
                if url in provenance and media_mime_type(url).startswith("video/"):
                    raise ValueError("photo provenance cannot label a video")
        except Exception as exc:
            raise HTTPException(status_code=422, detail="upload the media to iReport first") from exc
        record = getattr(repository, "record_incident_media_review", None)
        if record is None:
            raise HTTPException(status_code=503, detail="attachment review storage unavailable")
        warning = None
        if not payload.acknowledge:
            from agent_k_tools.resident_evidence import photo_provenance_values
            scope = str(uuid.uuid4())
            ids = tuple(f"attachment-{index}" for index in range(len(urls)))
            if evidence_registry is not None:
                values = {f"media_url:{media_id}": url for media_id, url in zip(ids, urls)}
                for media_id, url in zip(ids, urls):
                    values.update(photo_provenance_values(media_id, provenance.get(url, {})))
                evidence_registry.record_facts(conversation_id=scope, report_scope_id=scope, facts=tuple(
                    Fact(key=key, value=value, source_type="resident_media",
                         source_id=scope, confirmation_state=FactProvenance.RESIDENT_REPORTED)
                    for key, value in values.items()
                ))
            try:
                result = await run_in_threadpool(analysis_vision.analyze, AnalyzeEvidence(
                    effect_id=scope, conversation_id=scope, report_scope_id=scope,
                    operation_id=scope, expected_state=WorkflowStatus.ANALYZING, created_at=now(), media_ids=ids,
                ))
                warning = media_review_warning(ids, VisionAdvisory(
                    photo_observations=result.photo_observations, incident_type_signals=result.incident_type_signals,
                    incident_assessment=result.incident_assessment,
                ), result.classification)
            except Exception:
                warning = "unavailable"
            finally:
                if evidence_registry is not None:
                    evidence_registry.forget(conversation_id=scope, report_scope_id=scope)
        try:
            await run_in_threadpool(record, incident_id, owner_id, urls, warning, payload.acknowledge,
                **({"photo_provenance_by_url": provenance} if provenance else {}))
        except Exception as exc:
            raise HTTPException(status_code=503, detail="could not record attachment review") from exc
        return {"warning": warning}

    @app.post("/v1/incidents/{reference}/refresh", status_code=202)
    async def refresh_resident_incident(reference: str, request: Request, background_tasks: BackgroundTasks):
        """Refresh already-saved conversation evidence; this never appends a duplicate."""
        incident_id, _ = _owned_incident_id(reference, request)
        background_tasks.add_task(_reassess_submitted_incident, incident_id, reference, update_text="")
        return {"incident_reference": reference, "queued": True}

    @app.post("/v1/incidents/{reference}/evidence", status_code=201)
    async def append_incident_evidence(reference: str, request: Request, background_tasks: BackgroundTasks):
        """Append resident evidence to an owned incident. Never creates one."""
        payload = await _append_body(request, AppendEvidenceRequest)
        incident_id, owner_id = _owned_incident_id(reference, request)
        try:
            result = append_evidence(
                repository,
                incident_id=incident_id,
                update_text=payload.update_text,
                operation_key=payload.operation_key,
                owner_id=owner_id,
                created_at=now(),
            )
        except IncidentNotFoundError as exc:
            raise HTTPException(status_code=404, detail="incident not found") from exc
        logger.info(
            "evidence appended",
            extra={"incident_reference": reference, "was_created": result.created},
        )
        if result.created:
            background_tasks.add_task(_reassess_submitted_incident,
                incident_id, reference, update_text=payload.update_text
            )
        # Deliberately no internal update id / incident uuid in the response: the
        # resident-facing contract speaks only in canonical references.
        return {
            "incident_reference": reference,
            "update_type": "attachment",
            "appended_at": result.appended_at.isoformat(),
            "created": result.created,
        }

    @app.post("/v1/incidents/{reference}/corrections", status_code=201)
    async def append_incident_correction(reference: str, request: Request, background_tasks: BackgroundTasks):
        """Append a resident correction to an owned incident. Append-only."""
        payload = await _append_body(request, AppendCorrectionRequest)
        incident_id, owner_id = _owned_incident_id(reference, request)
        try:
            result = append_correction(
                repository,
                incident_id=incident_id,
                update_text=payload.update_text,
                operation_key=payload.operation_key,
                owner_id=owner_id,
                created_at=now(),
            )
        except IncidentNotFoundError as exc:
            raise HTTPException(status_code=404, detail="incident not found") from exc
        logger.info(
            "correction appended",
            extra={"incident_reference": reference, "was_created": result.created},
        )
        if result.created:
            background_tasks.add_task(_reassess_submitted_incident,
                incident_id, reference, update_text=payload.update_text
            )
        return {
            "incident_reference": reference,
            "update_type": "correction",
            "appended_at": result.appended_at.isoformat(),
            "created": result.created,
        }

    @app.post("/v1/admin/incidents/{incident_id}/reanalyze")
    def admin_reanalyze_incident(
        incident_id: str, payload: AdminReanalysisRequest, request: Request
    ):
        identity = _admin_identity(request)
        if admin_store is None or admin_analyzer is None:
            raise HTTPException(status_code=503, detail="admin analysis is not configured")
        incident = admin_store.get_incident(incident_id, identity)
        if incident is None:
            raise HTTPException(status_code=404, detail="incident not found")
        # The analyzer receives evidence only. Its typed result contains no
        # assignment, station, responder, status, or notification command.
        evidence_reader = getattr(admin_store, "get_response_evidence", None)
        if callable(evidence_reader):
            incident = {**incident, "_response_evidence": evidence_reader(incident_id)}
        analysis = admin_analyzer.reanalyze(incident)
        fresh_assessment = analysis.pop("_assessment", None)
        fresh_photo_observations = analysis.pop("_photo_observations", None)
        triage = make_triage(incident_id, analysis, now=now())
        saved = admin_store.save_triage(
            triage,
            assessment=fresh_assessment,
            photo_observations=fresh_photo_observations,
        )
        intake_router = getattr(repository, "_route_intake", None)
        if callable(intake_router) and fresh_assessment is not None:
            intake_router(incident_id, fresh_assessment, analysis.get("incident_type"),
                photo_observations=tuple(fresh_photo_observations or ()))
        logger.info("admin advisory triage refreshed", extra={"incident_id": incident_id})
        payload = saved.model_dump(mode="json")
        try:
            payload["related_reports"] = [
                item.model_dump(mode="json")
                for item in repository.find_related_reports_for_incident(incident_id)
            ]
        except Exception:  # noqa: BLE001 - RAG evidence is optional support
            payload["related_reports"] = []
        return {
            "triage": payload,
            "advisory_only": True,
            "rag_disclaimer": "Related reports support assessment and do not determine incident status or duplication.",
        }

    @app.get("/v1/admin/incidents/{incident_id}/triage")
    def admin_incident_triage(incident_id: str, request: Request):
        identity = _admin_identity(request)
        if admin_store is None:
            raise HTTPException(status_code=503, detail="admin triage is not configured")
        if admin_store.get_incident(incident_id, identity) is None:
            raise HTTPException(status_code=404, detail="incident not found")
        triage = admin_store.get_triage(incident_id)
        if triage is None:
            raise HTTPException(status_code=404, detail="triage not found")
        payload = triage.model_dump(mode="json")
        try:
            payload["related_reports"] = [
                item.model_dump(mode="json")
                for item in repository.find_related_reports_for_incident(incident_id)
            ]
        except Exception:  # noqa: BLE001 - core triage remains available
            payload["related_reports"] = []
        return {
            "triage": payload,
            "advisory_only": True,
            "rag_disclaimer": "Related reports support assessment and do not determine incident status or duplication.",
        }

    @app.get("/v1/admin/incidents/{incident_id}/assessment")
    def admin_incident_assessment(incident_id: str, request: Request):
        """Return Agent K's canonical, versioned assessments for an incident.

        Each version keeps the conclusion, reasoning, per-photo evidence,
        verification flags, and provider provenance that produced it; older
        versions are superseded (``is_current`` false) but retained for review.

        The response also carries the three audience-shaped Stage 8 projections
        (``views``) for the current version: admin keeps the full reasoning,
        responder gets the operational essentials, and resident never receives
        internal routing or sensitive recommendations. Related reports support
        the assessment and never determine status or duplication.
        """
        identity = _admin_identity(request)
        if admin_store is None:
            raise HTTPException(status_code=503, detail="admin triage is not configured")
        incident = admin_store.get_incident(incident_id, identity)
        if incident is None:
            raise HTTPException(status_code=404, detail="incident not found")
        try:
            assessments = [
                record.model_dump(mode="json")
                for record in repository.get_incident_assessments(incident_id)
            ]
        except Exception:  # noqa: BLE001 - advisory evidence is optional support
            assessments = []
        related_reports: list[dict] = []
        try:
            related_reports = [
                item.model_dump(mode="json")
                for item in repository.find_related_reports_for_incident(incident_id)
            ]
        except Exception:  # noqa: BLE001 - RAG evidence is optional support
            related_reports = []
        views = {}
        try:
            records = repository.get_incident_assessments(incident_id)
            current = next(
                (record for record in records if record.is_current),
                records[-1] if records else None,
            )
            if current is not None:
                views = {
                    "admin": asdict(
                        to_admin_view(
                            current, related_reports=tuple(related_reports)
                        )
                    ),
                    "responder": asdict(
                        to_responder_view(
                            current,
                            location=incident.get("location_address"),
                            reported_at=incident.get("created_at"),
                        )
                    ),
                    "resident": asdict(to_resident_view(current)),
                }
        except Exception:  # noqa: BLE001 - advisory projections are optional
            views = {}
        return {
            "incident_id": incident_id,
            "assessments": assessments,
            "views": views,
            "related_reports": related_reports,
            "advisory_only": True,
            "source": "agent-k-v2",
        }

    @app.get("/v1/admin/incidents/{incident_id}/conversation")
    def admin_incident_conversation(incident_id: str, request: Request):
        identity = _admin_identity(request)
        if admin_store is None:
            raise HTTPException(status_code=503, detail="admin incident store is not configured")
        incident = admin_store.get_incident(incident_id, identity)
        if incident is None:
            raise HTTPException(status_code=404, detail="incident not found")
        if transcript_store is None:
            raise HTTPException(status_code=503, detail="conversation transcripts are not configured")
        try:
            transcript_store.purge_expired()
        except Exception:  # noqa: BLE001 - expired rows are still excluded by transcript lookup
            logger.warning("expired transcript cleanup unavailable")
        try:
            transcript = transcript_store.get_for_incident(incident_id=incident_id)
        except Exception as exc:  # noqa: BLE001 - admin read failure is visible, never changes incident workflow
            logger.warning(
                "admin transcript read unavailable",
                extra={"incident_id": incident_id, "admin_id": identity.user_id},
            )
            raise HTTPException(status_code=503, detail="conversation transcript is unavailable") from exc
        if transcript is not None:
            try:
                transcript_store.record_admin_access(
                    incident_id=incident_id,
                    conversation_id=transcript["conversation_id"],
                    admin_id=identity.user_id,
                    accessed_at=now(),
                )
            except Exception as exc:  # noqa: BLE001 - do not expose transcript without an audit record
                logger.warning(
                    "admin transcript audit unavailable",
                    extra={"incident_id": incident_id, "admin_id": identity.user_id},
                )
                raise HTTPException(status_code=503, detail="conversation transcript is unavailable") from exc
        return {"incident_id": incident_id, "transcript": transcript}

    @app.post("/v1/admin/calls/summarize")
    def admin_summarize_call(payload: CallSummarizeRequest, request: Request):
        _admin_identity(request)
        if admin_analyzer is None:
            raise HTTPException(status_code=503, detail="admin analysis is not configured")
        draft = admin_analyzer.summarize_call(payload)
        return {"summary": draft.model_dump(mode="json"), "requires_review": True}

    return app
