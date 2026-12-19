from agent_k_core.models import (
    EditDraft, Fact, FactProvenance, ResidentTurn, StartReport,
    TurnInterpreted, RequestFinalConfirmation, WorkflowStatus, Receipt,
)
from agent_k_core.transition import transition
from agent_k_tools.resident_evidence import legacy_attachment_urls, analysis_context_facts


def fact(key, value, candidate=False):
    return Fact(key=key, value=value, source_type="resident", source_id="message",
        confirmation_state=FactProvenance.CANDIDATE_OBSERVATION if candidate else FactProvenance.RESIDENT_REPORTED)


def draft(idle_state, now):
    return transition(idle_state, StartReport(event_id="start", conversation_id=idle_state.conversation_id,
        report_scope_id="scope", operation_id="op", idempotency_key="key", created_at=now,
        defer_analysis=True, media_ids=("old",), initial_facts=(fact("description", "Smoke near home"),
        fact("latitude", "14.1"), fact("longitude", "122.95"),
        fact("reporter_device_latitude", "14.1"), fact("media_url:old", "https://example.org/old.jpg")))).state


def test_atomic_editor_changes_destination_without_moving_reporter(idle_state, now):
    state = draft(idle_state, now)
    result = transition(state, EditDraft(event_id="edit", conversation_id=state.conversation_id,
        report_scope_id="scope", created_at=now, description="Fire at market", location_address="Daet market",
        latitude=14.11, longitude=122.96, occurred_at_text="Yesterday", media_ids=()))
    values = {f.key: f.value for f in result.state.facts}
    assert values["latitude"] == "14.11"
    assert values["reporter_device_latitude"] == "14.1"
    assert values["occurred_at_text"] == "Yesterday"
    assert not result.effects and result.state.media_ids == ()
    assert "media_url:old" not in values
    assert transition(result.state.model_copy(update={"status": WorkflowStatus.SUBMITTED,
        "receipt": Receipt(incident_id="incident-1", reference="INC-2026-00001", accepted_at=now)}),
        EditDraft(event_id="late", conversation_id=state.conversation_id, report_scope_id="scope", created_at=now,
            description="Replacement", location_address="Elsewhere", latitude=14.1, longitude=122.95)).ignored


def test_old_client_keeps_fast_draft_path_new_client_interprets(idle_state, now):
    state = draft(idle_state, now)
    event = ResidentTurn(event_id="turn", conversation_id=state.conversation_id, report_scope_id="scope",
        operation_id="interpret", created_at=now, text="Actually at the market yesterday")
    assert not transition(state, event).effects
    assert transition(state, event.model_copy(update={"conversational_editing": True})).effects[0].kind == "interpret_turn"


def test_conversational_location_requires_pin_confirmation_and_preserves_media(idle_state, now):
    state = draft(idle_state, now)
    event = ResidentTurn(event_id="turn", conversation_id=state.conversation_id, report_scope_id="scope",
        operation_id="interpret", created_at=now, text="At the market yesterday", conversational_editing=True)
    waiting = transition(state, event).state
    result = transition(waiting, TurnInterpreted(event_id="result", conversation_id=state.conversation_id,
        report_scope_id="scope", operation_id="interpret", expected_state=waiting.status, created_at=now,
        intent="report_detail", target="active_draft", resident_text=event.text, media_ids=("new",),
        evidence_facts=(fact("media_url:new", "https://example.org/new.jpg"),),
        fact_patches=(fact("location_address", "Market", True), fact("latitude", "15.0", True),
            fact("occurred_at_text", "Yesterday", True))))
    values = {f.key: f.value for f in result.state.facts}
    assert values["latitude"] == "14.1"  # never accept model-generated GPS
    assert values["incident_location_status"] == "unconfirmed"
    assert values["occurred_at_text"] == "Yesterday"
    assert "new.jpg" in values["media_urls"] and "old.jpg" in values["media_urls"]
    assert not result.effects  # no full visual pass needed to edit text
    assert transition(result.state, RequestFinalConfirmation(event_id="review", conversation_id=state.conversation_id,
        report_scope_id="scope", created_at=now)).ignored


def test_legacy_attachment_lines_and_capture_context():
    assert legacy_attachment_urls("Look at https://example.org/not-evidence\nAttached photo evidence: https://example.org/a.jpg, https://example.org/b.jpg") == ["https://example.org/a.jpg", "https://example.org/b.jpg"]
    values = {f.key: f.value for f in analysis_context_facts({"id": "incident-1", "created_at": "2026-10-23T01:00:00Z",
        "media_urls": ["https://example.org/a.jpg"], "report_context": {"occurred_at_text": "Yesterday",
        "capture_times_by_url": {"https://example.org/a.jpg": "2026-10-22T08:00:00Z"}}})}
    assert values["report_time"] == "2026-10-23T01:00:00Z"
    assert values["incident_id"] == "incident-1"
    assert values["photo_captured_at:media-0"] == "2026-10-22T08:00:00Z"


def test_gallery_metadata_survives_edit_submission_and_reassessment(idle_state, now):
    from agent_k_api.runner import _facts_to_submit_input
    from agent_k_api.workers_adapter import EvidenceContext
    from agent_k_core.models import SubmitReport
    from agent_k_core.submission_validation import submission_validation_error
    from agent_k_workers.contracts import ProviderMetadata, VisionWorkerResult
    from agent_k_workers.reasoning_mimo import _safe_context_payload
    from agent_k_workers.verification import build_verification_flags

    state = draft(idle_state, now)
    url = "https://example.org/gallery.jpg"
    media = (
        fact("media_url:new", url), fact("photo_source:new", "gallery"),
        fact("gallery_upload_reason:new", "cctv_dashcam"),
        fact("photo_captured_at:new", "2026-11-28T02:00:00Z"),
    )
    assert submission_validation_error(tuple(f for f in media if f.key != "gallery_upload_reason:new"))
    edited = transition(state, EditDraft(
        event_id="gallery-edit", conversation_id=state.conversation_id, report_scope_id="scope",
        created_at=now, description="Fire at market", location_address="Daet market",
        latitude=14.11, longitude=122.96, occurred_at_text="Today",
        media_ids=("new",), evidence_facts=media,
    )).state
    assert submission_validation_error(edited.facts) is None
    report = _facts_to_submit_input(
        effect=SubmitReport(effect_id="submit-effect", conversation_id=state.conversation_id,
            report_scope_id="scope", operation_id="submit-op", expected_state=WorkflowStatus.SUBMITTING,
            created_at=now, idempotency_key="key", facts=edited.facts),
        conversation_id=state.conversation_id, report_scope_id="scope", owner_id="resident",
        media_ids=edited.media_ids,
    )
    assert report.report_context["media_sources_by_url"] == {url: "gallery"}
    assert report.report_context["gallery_upload_reason"] == {url: "cctv_dashcam"}
    rehydrated = analysis_context_facts({"id": "incident", "created_at": "2026-11-28T02:20:00Z",
        "media_urls": [url], "report_context": report.report_context})
    context = EvidenceContext(fact_values={f.key: f.value for f in rehydrated}).to_report_context(media_ids=("media-0",))
    photo, = context.ordered_photos
    assert (photo.photo_source, photo.gallery_upload_reason, photo.gallery_recent) == ("gallery", "cctv_dashcam", True)
    assert _safe_context_payload(context)["ordered_photos"][0]["photo_source"] == "gallery"
    vision = VisionWorkerResult(accepted=True, provider=ProviderMetadata(provider="fixture", model="test"))
    assert "gallery_photo_needs_verification" in {flag.code for flag in build_verification_flags(vision, context)}


def test_append_returns_receipt_before_starting_analysis(now):
    import asyncio
    import json
    from fastapi import BackgroundTasks
    from starlette.requests import Request
    from agent_k_api import create_app
    from agent_k_tools.repo import FakeIncidentRepo
    from agent_k_tools.contracts import SubmitReportInput

    repo = FakeIncidentRepo()
    receipt = repo.submit_incident(SubmitReportInput(idempotency_key="submit-key", conversation_id="conversation",
        report_scope_id="scope", reporter_id="resident", reporter_name="Resident Name", reporter_age=25,
        description="Original report", latitude=14.1, longitude=122.95, created_at=now))
    app = create_app(api_key="test", repo=repo, owner_provider=lambda request: "resident")
    endpoint = next(route.endpoint for route in app.routes if getattr(route, "path", "") == "/v1/incidents/{reference}/evidence")
    body = json.dumps({"operation_key": "append-key", "update_text": "The smoke has stopped"}).encode()
    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}
    request = Request({"type": "http", "method": "POST", "path": "/", "headers": []}, receive)
    tasks = BackgroundTasks()
    result = asyncio.run(endpoint(receipt.incident_reference, request, tasks))
    assert result["created"] is True
    assert result["incident_reference"] == receipt.incident_reference
    assert len(tasks.tasks) == 1  # queued, not awaited by the endpoint
    replay_tasks = BackgroundTasks()
    replay = asyncio.run(endpoint(receipt.incident_reference, Request(request.scope, receive), replay_tasks))
    assert replay["created"] is False
    assert not replay_tasks.tasks


def test_incident_attachment_review_checks_owner_and_records_acknowledgment(monkeypatch, now):
    from fastapi.testclient import TestClient
    from agent_k_api import create_app
    from agent_k_tools.contracts import SubmitReportInput
    from agent_k_tools.repo import FakeIncidentRepo

    class ReviewRepo(FakeIncidentRepo):
        recorded = []

        def record_incident_media_review(self, incident_id, owner_id, urls, warning, acknowledge, *, photo_provenance_by_url=None):
            self.recorded.append((incident_id, owner_id, urls, warning, acknowledge, photo_provenance_by_url))

    monkeypatch.setenv("SUPABASE_URL", "https://test-project.supabase.co")
    repo = ReviewRepo()
    receipt = repo.submit_incident(SubmitReportInput(
        idempotency_key="media-report", conversation_id="conversation", report_scope_id="scope",
        reporter_id="resident", reporter_name="Resident Name", reporter_age=25,
        description="An original incident report", latitude=14.1, longitude=122.95, created_at=now,
    ))
    app = create_app(api_key="test", repo=repo, owner_provider=lambda request: request.headers.get("X-Test-Owner"))
    client = TestClient(app)
    path = f"/v1/incidents/{receipt.incident_reference}/media-review"
    url = "https://test-project.supabase.co/storage/v1/object/public/incident-media/example.jpg"
    headers = {"X-API-Key": "test", "X-Test-Owner": "resident"}
    assert client.post(path, headers={**headers, "X-Test-Owner": "other"},
                       json={"media_urls": [url]}).status_code == 404
    assert client.post(path, headers=headers,
                       json={"media_urls": [url.replace("test-project", "other-project")]}).status_code == 422
    provenance = {"photo_source": "gallery", "captured_at": "2026-11-28T02:00:00Z", "gallery_upload_reason": "witness"}
    assert client.post(path, headers=headers, json={"media_urls": [url],
        "photo_provenance_by_url": {url: {"photo_source": "gallery"}}}).status_code == 422
    assert client.post(path, headers=headers, json={"media_urls": [url],
        "photo_provenance_by_url": {f"{url}2": provenance}}).status_code == 422
    result = client.post(path, headers=headers, json={"media_urls": [url], "photo_provenance_by_url": {url: provenance}})
    assert result.status_code == 200
    assert result.json() == {"warning": "unavailable"}
    assert client.post(path, headers=headers, json={"media_urls": [url], "acknowledge": True}).status_code == 200
    assert repo.recorded == [
        (receipt.incident_id, "resident", (url,), "unavailable", False, {url: provenance}),
        (receipt.incident_id, "resident", (url,), None, True, None),
    ]


def test_reassessment_matches_followup_photo_provenance_to_actor_url_and_attachment_time():
    import httpx
    from agent_k_api.workers_adapter import EvidenceContext
    from agent_k_tools.resident_evidence import read_resident_evidence
    from agent_k_workers.contracts import ProviderMetadata, VisionWorkerResult
    from agent_k_workers.verification import build_verification_flags

    root = "https://project.supabase.co"
    chat_url, update_url, unmatched_url = (f"{root}/{name}.jpg" for name in ("chat", "update", "unmatched"))
    attached_at, captured_at = "2026-11-28T03:00:00Z", "2026-11-28T02:50:00Z"
    rows = {
        "incident_messages": [{"id": "message-1", "body": "", "sender_id": "resident",
            "media_urls": [chat_url, unmatched_url], "created_at": attached_at}],
        "incident_updates": [{"id": "update-1", "author_id": "resident",
            "update_text": f"Attached follow-up evidence: {update_url}", "created_at": attached_at}],
        "incident_media_reviews": [
            {"actor_id": actor, "media_url": url, "photo_provenance": {
                "photo_source": "gallery", "captured_at": captured_at, "gallery_upload_reason": reason,
            }} for actor, url, reason in (
                ("resident", chat_url, "witness"), ("resident", update_url, "cctv_dashcam"),
                ("different-resident", unmatched_url, "other"),
            )
        ],
    }
    with httpx.Client(transport=httpx.MockTransport(
        lambda request: httpx.Response(200, json=rows[request.url.path.split("/")[-1]])
    )) as client:
        evidence = read_resident_evidence(client, url=root, headers={}, timeout=1, incident_id="incident")
    facts = analysis_context_facts({"id": "incident", "created_at": "2026-11-26T02:00:00Z",
        "media_urls": [], "_response_evidence": evidence})
    context = EvidenceContext(fact_values={f.key: f.value for f in facts}).to_report_context(
        media_ids=("media-0", "media-1", "media-2"),
    )
    chat, unmatched, update = context.ordered_photos
    assert (chat.gallery_upload_reason, chat.gallery_recent) == ("witness", True)
    assert unmatched.photo_source is None
    assert (update.gallery_upload_reason, update.gallery_recent) == ("cctv_dashcam", True)
    vision = VisionWorkerResult(accepted=True, provider=ProviderMetadata(provider="fixture", model="test"))
    flags = {flag.code for flag in build_verification_flags(vision, context)}
    assert "gallery_photo_needs_verification" in flags
    assert "photo_timestamp_inconsistent" not in flags
