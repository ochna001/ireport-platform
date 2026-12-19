"""Focused recovery checks for the local durable coordinator snapshot store."""

from datetime import datetime, timezone

from fastapi.testclient import TestClient

from agent_k_api import create_app
from agent_k_api.runner import CoordinatorSession
from agent_k_core.models import CoordinatorState, Operation, WorkflowStatus
from agent_k_tools import FakeIncidentRepo


API_KEY = "session-test-key"


def test_coordinator_snapshot_survives_api_recreation(tmp_path):
    repo = FakeIncidentRepo()
    owner = lambda request: "resident-persistence-test"
    app = create_app(
        api_key=API_KEY,
        repo=repo,
        owner_provider=owner,
        session_store_path=tmp_path,
    )
    first = TestClient(app)
    headers = {"X-API-Key": API_KEY}
    conversation_id = first.post("/v1/conversations", headers=headers).json()["conversation_id"]

    first.post(
        f"/v1/conversations/{conversation_id}/events",
        headers=headers,
        json={
            "event_id": "start-persisted",
            "conversation_id": conversation_id,
            "created_at": datetime.now(timezone.utc).isoformat(),
            "kind": "start_report",
            "report_scope_id": "scope-persisted",
            "idempotency_key": "key-persisted",
            "operation_id": "operation-persisted",
            "initial_facts": [],
        },
    )

    restarted = TestClient(
        create_app(
            api_key=API_KEY,
            repo=repo,
            owner_provider=owner,
            session_store_path=tmp_path,
        )
    )
    response = restarted.get(
        f"/v1/conversations/{conversation_id}", headers=headers
    )
    assert response.status_code == 200
    assert response.json()["state"]["report_scope_id"] == "scope-persisted"


def test_interrupted_operation_recovers_without_resuming_provider_call():
    state = CoordinatorState(
        conversation_id="conversation-recovery",
        status=WorkflowStatus.ANALYZING,
        report_scope_id="scope-recovery",
        idempotency_key="key-recovery",
        active_operation=Operation(
            operation_id="operation-recovery",
            expected_state=WorkflowStatus.ANALYZING,
        ),
    )
    session = CoordinatorSession(
        conversation_id=state.conversation_id,
        repo=FakeIncidentRepo(),
        owner_id="resident-recovery",
        restored_state=state,
    )
    assert session.state.status == WorkflowStatus.RECOVERABLE_ERROR
    assert session.state.active_operation is None
    assert "interrupted" in (session.state.error_message or "")


def test_resumed_draft_retains_public_incident_media_urls_and_strips_signed_urls_across_restart(tmp_path):
    from agent_k_api.workers_adapter import EvidenceRegistry

    public_url = "https://project.supabase.co/storage/v1/object/public/incident-media/photo-1.jpg"
    signed_url = "https://project.supabase.co/storage/v1/object/sign/reports/secret.jpg?token=short-lived"
    unapproved_url = "http://127.0.0.1/admin"
    repo = FakeIncidentRepo()
    owner = lambda request: "resident-media-restart"
    headers = {"X-API-Key": API_KEY}

    first_registry = EvidenceRegistry()
    first = TestClient(
        create_app(
            api_key=API_KEY,
            repo=repo,
            owner_provider=owner,
            evidence_registry=first_registry,
            session_store_path=tmp_path,
        )
    )
    conversation_id = first.post("/v1/conversations", headers=headers).json()["conversation_id"]
    now_iso = datetime.now(timezone.utc).isoformat()
    start_resp = first.post(
        f"/v1/conversations/{conversation_id}/events",
        headers=headers,
        json={
            "event_id": "start-media-restart",
            "conversation_id": conversation_id,
            "created_at": now_iso,
            "kind": "start_report",
            "report_scope_id": "scope-media-restart",
            "idempotency_key": "key-media-restart",
            "operation_id": "op-start",
            "defer_analysis": True,
            "media_ids": ["photo-1"],
            "initial_facts": [
                {
                    "key": "description",
                    "value": "Kitchen fire near the market entrance",
                    "source_type": "resident",
                    "source_id": "r1",
                    "confirmation_state": "resident_reported",
                },
                {
                    "key": "latitude",
                    "value": "14.1122",
                    "source_type": "resident",
                    "source_id": "r1",
                    "confirmation_state": "resident_confirmed",
                },
                {
                    "key": "longitude",
                    "value": "122.9553",
                    "source_type": "resident",
                    "source_id": "r1",
                    "confirmation_state": "resident_confirmed",
                },
                {
                    "key": "location_address",
                    "value": "Daet Public Market",
                    "source_type": "resident",
                    "source_id": "r1",
                    "confirmation_state": "resident_confirmed",
                },
                {
                    "key": "media_url:photo-1",
                    "value": public_url,
                    "source_type": "resident_media",
                    "source_id": "m1",
                    "confirmation_state": "resident_reported",
                },
                {
                    "key": "media_url:signed-1",
                    "value": signed_url,
                    "source_type": "resident_media",
                    "source_id": "m2",
                    "confirmation_state": "resident_reported",
                },
                {
                    "key": "media_url:evil-1",
                    "value": unapproved_url,
                    "source_type": "resident_media",
                    "source_id": "m3",
                    "confirmation_state": "resident_reported",
                },
                {
                    "key": "media_urls",
                    "value": f"{public_url},{signed_url},{unapproved_url}",
                    "source_type": "resident_media",
                    "source_id": "m4",
                    "confirmation_state": "resident_reported",
                },
            ],
        },
    )
    assert start_resp.status_code == 200

    # Snapshot on disk preserves validated public incident-media URLs while
    # stripping short-lived signed tokens and unapproved hosts.
    saved_text = (tmp_path / f"{conversation_id}.json").read_text(encoding="utf-8")
    assert public_url in saved_text
    assert "short-lived" not in saved_text
    assert unapproved_url not in saved_text

    # Simulate backend restart with a fresh EvidenceRegistry.
    restarted_registry = EvidenceRegistry()
    restarted = TestClient(
        create_app(
            api_key=API_KEY,
            repo=repo,
            owner_provider=owner,
            evidence_registry=restarted_registry,
            session_store_path=tmp_path,
        )
    )
    assert restarted_registry.context(
        conversation_id=conversation_id, report_scope_id="scope-media-restart"
    ).media_urls == {"photo-1": public_url}

    review_resp = restarted.post(
        f"/v1/conversations/{conversation_id}/events",
        headers=headers,
        json={
            "event_id": "review-after-restart",
            "conversation_id": conversation_id,
            "created_at": now_iso,
            "kind": "request_final_confirmation",
            "report_scope_id": "scope-media-restart",
        },
    )
    assert review_resp.status_code == 200
    assert review_resp.json()["state"]["status"] == "final_confirmation"

    submit_resp = restarted.post(
        f"/v1/conversations/{conversation_id}/events",
        headers=headers,
        json={
            "event_id": "confirm-after-restart",
            "conversation_id": conversation_id,
            "created_at": now_iso,
            "kind": "confirm_submission",
            "report_scope_id": "scope-media-restart",
            "operation_id": "op-submit-after-restart",
            "online": True,
            "accept_media_warning": True,
        },
    )
    assert submit_resp.status_code == 200
    body = submit_resp.json()
    assert body["state"]["status"] == "submitted"
    incident_id = body["state"]["receipt"]["incident_id"]
    stored = repo.get_incident_content(incident_id)
    assert stored is not None
    assert tuple(stored["media_urls"]) == (public_url,)
