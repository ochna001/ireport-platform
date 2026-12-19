import base64
from datetime import datetime, timezone

from fastapi.testclient import TestClient

from agent_k_api import create_app
from agent_k_api.admin_boundary import FakeAdminIncidentStore
from agent_k_api.transcripts import SupabaseConversationTranscriptStore
from agent_k_tools import FakeIncidentRepo
from agent_k_tools.contracts import SubmitReportInput

API_KEY = "transcript-test-key"
NOW = datetime(2026, 9, 1, tzinfo=timezone.utc)


class FakeTranscriptStore:
    def __init__(self):
        self.sessions = {}
        self.messages = []
        self.accesses = []
        self.fail_append = False

    def purge_expired(self):
        return None

    def create(self, *, conversation_id, resident_id, consented_at, expires_at, incident_id=None):
        self.sessions[conversation_id] = {
            "conversation_id": conversation_id,
            "resident_id": resident_id,
            "incident_id": incident_id,
            "consented_at": consented_at.isoformat(),
            "expires_at": expires_at.isoformat() if expires_at else None,
            "messages": [],
        }

    def append(self, **message):
        if self.fail_append:
            raise RuntimeError("storage unavailable")
        self.messages.append(message)
        self.sessions[message["conversation_id"]]["messages"].append(message)

    def link_incident(self, *, conversation_id, incident_id):
        self.sessions[conversation_id]["incident_id"] = incident_id
        self.sessions[conversation_id]["expires_at"] = None

    def get_for_incident(self, *, incident_id):
        return next(
            (
                session
                for session in self.sessions.values()
                if session["incident_id"] == incident_id
            ),
            None,
        )

    def record_admin_access(self, **access):
        self.accesses.append(access)


def _event(kind, conversation_id, **extra):
    return {
        "event_id": f"{kind}-{conversation_id}",
        "conversation_id": conversation_id,
        "created_at": NOW.isoformat(),
        "kind": kind,
        **extra,
    }


def _client(transcript_store=None, *, repo=None, admin_store=None, owner_id="resident-1"):
    admin_store = admin_store or FakeAdminIncidentStore({"incident-1": {"id": "incident-1"}})
    app = create_app(
        api_key=API_KEY,
        repo=repo or FakeIncidentRepo(),
        owner_provider=lambda _request: owner_id,
        admin_store=admin_store,
        transcript_store=transcript_store,
        now_fn=lambda: NOW,
    )
    return TestClient(app)


class FakeHttpResponse:
    def __init__(self, body=None):
        self.body = body

    def raise_for_status(self):
        return None

    def json(self):
        return self.body


class FakeHttpClient:
    def __init__(self):
        self.posts = []
        self.get_bodies = []

    def post(self, _url, **kwargs):
        self.posts.append(kwargs["json"])
        return FakeHttpResponse()

    def get(self, _url, **_kwargs):
        return FakeHttpResponse(self.get_bodies.pop(0))


def test_supabase_adapter_encrypts_message_content_and_decrypts_for_admin():
    http = FakeHttpClient()
    key = base64.urlsafe_b64encode(b"k" * 32).decode("ascii")
    store = SupabaseConversationTranscriptStore(
        url="https://example.invalid",
        service_role_key="not-a-real-key",
        encryption_key=key,
        httpx_client=http,
    )
    store.append(
        event_id="event-1",
        conversation_id="conv-1",
        resident_id="resident-1",
        role="resident",
        content="Sensitive resident text",
        created_at=NOW,
    )
    encrypted_row = http.posts[0]
    assert "Sensitive resident text" not in str(encrypted_row)
    assert "content" not in encrypted_row
    assert "ciphertext" in encrypted_row and "nonce" in encrypted_row

    http.get_bodies = [
        [{
            "conversation_id": "conv-1",
            "incident_id": "incident-1",
            "created_at": NOW.isoformat(),
            "consented_at": NOW.isoformat(),
            "expires_at": None,
        }],
        [{**encrypted_row, "created_at": NOW.isoformat()}],
    ]
    transcript = store.get_for_incident(incident_id="incident-1")
    assert transcript["messages"] == [{
        "event_id": "event-1",
        "role": "resident",
        "content": "Sensitive resident text",
        "created_at": NOW.isoformat(),
    }]


def test_transcript_is_not_recorded_without_explicit_consent():
    store = FakeTranscriptStore()
    client = _client(store)
    headers = {"X-API-Key": API_KEY}
    created = client.post("/v1/conversations", headers=headers).json()

    response = client.post(
        f"/v1/conversations/{created['conversation_id']}/events",
        headers=headers,
        json=_event(
            "start_report",
            created["conversation_id"],
            report_scope_id="scope-1",
            idempotency_key="key-1",
            operation_id="operation-1",
            initial_facts=[
                {
                    "key": "description",
                    "value": "Smoke beside the road",
                    "source_type": "resident",
                    "source_id": "resident-1",
                    "confirmation_state": "resident_reported",
                }
            ],
        ),
    )

    assert response.status_code == 200
    assert response.json()["transcript_status"] == "not_consented"
    assert store.sessions == {}
    assert store.messages == []


def test_consented_transcript_is_captured_and_admin_access_is_audited():
    store = FakeTranscriptStore()
    client = _client(store)
    headers = {"X-API-Key": API_KEY}
    created = client.post(
        "/v1/conversations",
        headers=headers,
        json={"transcript_consent": True},
    )
    assert created.status_code == 201
    conversation_id = created.json()["conversation_id"]
    assert created.json()["transcript_status"] == "saved"
    assert store.sessions[conversation_id]["expires_at"] == "2026-11-30T00:00:00+00:00"

    response = client.post(
        f"/v1/conversations/{conversation_id}/events",
        headers=headers,
        json=_event(
            "start_report",
            conversation_id,
            report_scope_id="scope-1",
            idempotency_key="key-1",
            operation_id="operation-1",
            initial_facts=[
                {
                    "key": "description",
                    "value": "Smoke beside the road",
                    "source_type": "resident",
                    "source_id": "resident-1",
                    "confirmation_state": "resident_reported",
                }
            ],
        ),
    )
    assert response.status_code == 200
    assert response.json()["transcript_status"] == "saved"
    assert any(item["role"] == "resident" and item["content"] == "Smoke beside the road" for item in store.messages)

    store.link_incident(conversation_id=conversation_id, incident_id="incident-1")
    admin_response = client.get(
        "/v1/admin/incidents/incident-1/conversation", headers=headers
    )
    assert admin_response.status_code == 200
    assert admin_response.json()["transcript"]["conversation_id"] == conversation_id
    assert len(store.accesses) == 1
    assert store.accesses[0]["incident_id"] == "incident-1"


def test_legacy_transcript_upload_is_owner_bound_and_incident_linked():
    store = FakeTranscriptStore()
    repo = FakeIncidentRepo()
    submitted = repo.submit_incident(
        SubmitReportInput(
            idempotency_key="upload-key",
            conversation_id="legacy-conversation",
            report_scope_id="legacy-scope",
            reporter_id="resident-1",
            reporter_name="Resident One",
            reporter_age=18,
            reporter_phone=None,
            description="Roadside smoke",
            latitude=14.1,
            longitude=122.9,
            location_address="Daet",
            media_urls=(),
            classification=None,
            created_at=NOW,
        )
    )
    admin_store = FakeAdminIncidentStore({submitted.incident_id: {"id": submitted.incident_id}})
    client = _client(store, repo=repo, admin_store=admin_store)
    headers = {"X-API-Key": API_KEY}
    response = client.post(
        f"/v1/resident/incidents/{submitted.incident_id}/conversation",
        headers=headers,
        json={
            "consent": True,
            "messages": [
                {
                    "message_id": "turn-1",
                    "role": "resident",
                    "content": "Smoke is near the road.",
                    "created_at": NOW.isoformat(),
                },
                {
                    "message_id": "turn-2",
                    "role": "assistant",
                    "content": "Is anyone in immediate danger?",
                    "created_at": NOW.isoformat(),
                },
            ],
        },
    )

    assert response.status_code == 201
    record = store.sessions[f"incident-{submitted.incident_id}"]
    assert record["incident_id"] == submitted.incident_id
    assert record["expires_at"] is None
    assert [message["role"] for message in record["messages"]] == ["resident", "assistant"]

    other_resident = _client(store, repo=repo, owner_id="resident-2")
    forbidden = other_resident.post(
        f"/v1/resident/incidents/{submitted.incident_id}/conversation",
        headers=headers,
        json={"consent": True, "messages": [{
            "message_id": "turn-3",
            "role": "resident",
            "content": "Not the reporter.",
            "created_at": NOW.isoformat(),
        }]},
    )
    assert forbidden.status_code == 404
    assert len(record["messages"]) == 2


def test_consent_when_transcript_store_is_unconfigured_does_not_block_chat():
    client = _client()
    headers = {"X-API-Key": API_KEY}
    created = client.post(
        "/v1/conversations",
        headers=headers,
        json={"transcript_consent": True},
    )
    assert created.status_code == 201
    assert created.json()["transcript_status"] == "unavailable"

    response = client.post(
        f"/v1/conversations/{created.json()['conversation_id']}/events",
        headers=headers,
        json=_event(
            "start_report",
            created.json()["conversation_id"],
            report_scope_id="scope-1",
            idempotency_key="key-1",
            operation_id="operation-1",
            initial_facts=[],
        ),
    )
    assert response.status_code == 200
    assert response.json()["transcript_status"] == "unavailable"


def test_transcript_storage_failure_does_not_block_report_flow():
    store = FakeTranscriptStore()
    store.fail_append = True
    client = _client(store)
    headers = {"X-API-Key": API_KEY}
    created = client.post(
        "/v1/conversations",
        headers=headers,
        json={"transcript_consent": True},
    ).json()

    response = client.post(
        f"/v1/conversations/{created['conversation_id']}/events",
        headers=headers,
        json=_event(
            "start_report",
            created["conversation_id"],
            report_scope_id="scope-1",
            idempotency_key="key-1",
            operation_id="operation-1",
            initial_facts=[],
        ),
    )

    assert response.status_code == 200
    assert response.json()["state"]["conversation_id"] == created["conversation_id"]
    assert response.json()["transcript_status"] == "unavailable"
