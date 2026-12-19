"""Phase 4 backend tests: resident JWT identity and owner-bound append routes.

These cover the transport boundary Phase 4 adds:

1. Resident bearer-token validation (``supabase_auth``) — every failure mode
   fails closed, no token or upstream detail escapes.
2. The combined auth middleware — a resident token authenticates without the
   internal API key; the internal API key alone never establishes a resident
   identity.
3. Server-derived ownership — the resident UUID comes only from the validated
   token, never from a body/query/custom header.
4. The append-evidence and append-correction routes — owner-bound, append-only,
   durable operation keys, wrong-owner indistinguishable from missing.
"""

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from agent_k_api import create_app
from agent_k_api.supabase_auth import SupabaseResidentAuth, bearer_token
from agent_k_tools import FakeIncidentRepo

API_KEY = "test-secret-key"
RESIDENT_TOKEN = "resident-access-token"
RESIDENT_ID = "11111111-1111-4111-8111-111111111111"
OTHER_TOKEN = "other-resident-token"
OTHER_ID = "22222222-2222-4222-8222-222222222222"


class FakeResponse:
    def __init__(self, status: int, payload=None, *, raises=False):
        self.status_code = status
        self._payload = payload
        self._raises = raises

    def json(self):
        if self._raises:
            raise ValueError("not json")
        return self._payload


class FakeHttpx:
    """Records calls so tests can assert the exact upstream request shape."""

    def __init__(self, responses: dict):
        self._responses = responses
        self.calls: list[dict] = []

    def get(self, url, *, headers=None, timeout=None):
        self.calls.append({"url": url, "headers": headers or {}, "timeout": timeout})
        token = (headers or {}).get("Authorization", "")
        return self._responses.get(token, FakeResponse(401, {"msg": "bad jwt"}))


class RaisingHttpx:
    def __init__(self, exc):
        self._exc = exc
        self.calls = 0

    def get(self, *args, **kwargs):
        self.calls += 1
        raise self._exc


def _auth(httpx_client, **kwargs):
    return SupabaseResidentAuth(
        url="https://project.supabase.co",
        anon_key="anon-public-key",
        httpx_client=httpx_client,
        **kwargs,
    )


def _default_httpx():
    return FakeHttpx(
        {
            f"Bearer {RESIDENT_TOKEN}": FakeResponse(200, {"id": RESIDENT_ID}),
            f"Bearer {OTHER_TOKEN}": FakeResponse(200, {"id": OTHER_ID}),
        }
    )


@pytest.fixture
def now():
    return datetime(2026, 8, 1, tzinfo=timezone.utc)


@pytest.fixture
def repo():
    return FakeIncidentRepo()


@pytest.fixture
def resident_client(repo, now):
    """App wired exactly like production: identity comes from the token only."""
    app = create_app(
        api_key=API_KEY,
        repo=repo,
        resident_auth=_auth(_default_httpx()),
        now_fn=lambda: now,
    )
    return TestClient(app), repo


def _resident_headers(token=RESIDENT_TOKEN):
    return {"Authorization": f"Bearer {token}"}


def _event(kind, conversation_id, now, **extra):
    return {
        "event_id": f"{kind}-{conversation_id}-{extra.get('operation_id', '0')}",
        "conversation_id": conversation_id,
        "created_at": now.isoformat(),
        "kind": kind,
        **extra,
    }


def _submit_report(app, headers, conversation_id, now, *, suffix="a") -> str:
    """Drive one full confirmed submission and return its canonical reference."""
    scope = f"scope-{conversation_id}-{suffix}"
    key = f"key-{conversation_id}-{suffix}"
    resp = app.post(
        f"/v1/conversations/{conversation_id}/events",
        headers=headers,
        json=_event(
            "start_report",
            conversation_id,
            now,
            report_scope_id=scope,
            idempotency_key=key,
            operation_id=f"op-start-{suffix}",
            media_ids=("fire-media-1.jpg",),
            initial_facts=[],
        ),
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["state"]["status"] == "needs_clarification"
    resp = app.post(
        f"/v1/conversations/{conversation_id}/events",
        headers=headers,
        json=_event(
            "clarification_answered",
            conversation_id,
            now,
            report_scope_id=scope,
            fact={
                "key": "location",
                "value": "Daet, Camarines Norte",
                "source_type": "resident",
                "source_id": "resident_text",
                "confirmation_state": "resident_reported",
                "confidence_band": None,
            },
        ),
    )
    assert resp.status_code == 200, resp.text
    resp = app.post(
        f"/v1/conversations/{conversation_id}/events",
        headers=headers,
        json=_event(
            "request_final_confirmation", conversation_id, now, report_scope_id=scope
        ),
    )
    assert resp.status_code == 200, resp.text
    resp = app.post(
        f"/v1/conversations/{conversation_id}/events",
        headers=headers,
        json=_event(
            "confirm_submission",
            conversation_id,
            now,
            report_scope_id=scope,
            operation_id=f"op-submit-{suffix}",
            online=True,
            accept_media_warning=True,
        ),
    )
    assert resp.status_code == 200, resp.text
    state = resp.json()["state"]
    assert state["status"] == "submitted"
    return state["receipt"]["reference"]


def _incident_by_reference(repo, reference):
    for incident_id in list(repo._incidents):
        row = repo.get_incident(incident_id)
        if row["incident_reference"] == reference:
            return row
    raise AssertionError(f"incident {reference} not found")


# ---------------------------------------------------------------------------
# 1. Bearer extraction
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "header",
    [
        None,
        "",
        "   ",
        "Basic abc",
        "Bearer",
        "Bearer    ",
        "token-without-scheme",
    ],
)
def test_bearer_token_rejects_unusable_headers(header):
    assert bearer_token(header) is None


def test_bearer_token_is_scheme_case_insensitive_and_trimmed():
    assert bearer_token("bearer   abc  ") == "abc"
    assert bearer_token("BEARER abc") == "abc"


def test_bearer_token_rejects_implausibly_long_value():
    assert bearer_token("Bearer " + "a" * 5000) is None


# ---------------------------------------------------------------------------
# 2. Supabase token validation fails closed
# ---------------------------------------------------------------------------


def test_valid_token_resolves_resident_id_with_bounded_timeout():
    httpx_client = _default_httpx()
    auth = _auth(httpx_client)
    assert auth.resident_id_for_token(RESIDENT_TOKEN) == RESIDENT_ID
    call = httpx_client.calls[0]
    assert call["url"] == "https://project.supabase.co/auth/v1/user"
    assert call["headers"]["apikey"] == "anon-public-key"
    assert call["timeout"] is not None and call["timeout"] > 0


@pytest.mark.parametrize(
    "response",
    [
        FakeResponse(401, {"msg": "invalid jwt"}),
        FakeResponse(403, {"msg": "forbidden"}),
        FakeResponse(500, {"msg": "boom"}),
        FakeResponse(200, None),
        FakeResponse(200, ["not", "a", "dict"]),
        FakeResponse(200, {}),
        FakeResponse(200, {"id": ""}),
        FakeResponse(200, {"id": 12345}),
        FakeResponse(200, None, raises=True),
    ],
)
def test_unusable_supabase_response_fails_closed(response):
    auth = _auth(FakeHttpx({f"Bearer {RESIDENT_TOKEN}": response}))
    assert auth.resident_id_for_token(RESIDENT_TOKEN) is None


def test_transport_failure_fails_closed_without_leaking():
    httpx_client = RaisingHttpx(RuntimeError("connect timeout to project.supabase.co"))
    auth = _auth(httpx_client)
    assert auth.resident_id_for_token(RESIDENT_TOKEN) is None
    assert httpx_client.calls == 1


def test_banned_or_deleted_user_is_not_a_valid_resident():
    auth = _auth(
        FakeHttpx(
            {
                f"Bearer {RESIDENT_TOKEN}": FakeResponse(
                    200, {"id": RESIDENT_ID, "banned_until": "2030-01-01T00:00:00Z"}
                )
            }
        )
    )
    assert auth.resident_id_for_token(RESIDENT_TOKEN) is None


def test_validation_result_is_cached_within_ttl_then_revalidated():
    clock = {"now": datetime(2026, 8, 1, tzinfo=timezone.utc)}
    httpx_client = _default_httpx()
    auth = _auth(
        httpx_client, cache_ttl_seconds=30.0, now_fn=lambda: clock["now"]
    )
    assert auth.resident_id_for_token(RESIDENT_TOKEN) == RESIDENT_ID
    assert auth.resident_id_for_token(RESIDENT_TOKEN) == RESIDENT_ID
    assert len(httpx_client.calls) == 1
    clock["now"] = clock["now"] + timedelta(seconds=31)
    assert auth.resident_id_for_token(RESIDENT_TOKEN) == RESIDENT_ID
    assert len(httpx_client.calls) == 2


def test_cache_never_stores_the_raw_token():
    auth = _auth(_default_httpx())
    auth.resident_id_for_token(RESIDENT_TOKEN)
    assert RESIDENT_TOKEN not in repr(auth._cache)


def test_missing_supabase_configuration_fails_closed():
    auth = SupabaseResidentAuth(
        url="", anon_key="", httpx_client=_default_httpx()
    )
    assert auth.resident_id_for_token(RESIDENT_TOKEN) is None


# ---------------------------------------------------------------------------
# 3. Transport: resident token authenticates without the internal API key
# ---------------------------------------------------------------------------


def test_resident_token_authenticates_without_internal_api_key(resident_client):
    app, _ = resident_client
    response = app.post("/v1/conversations", headers=_resident_headers())
    assert response.status_code == 201
    assert response.json()["conversation_id"].startswith("conv-")


def test_no_credential_at_all_is_rejected_generically(resident_client):
    app, _ = resident_client
    response = app.post("/v1/conversations")
    assert response.status_code == 401
    assert response.json() == {"detail": "Invalid or missing API key"}


@pytest.mark.parametrize(
    "header",
    [
        {"Authorization": "Bearer expired-or-unknown-token"},
        {"Authorization": "Basic abc"},
        {"Authorization": "Bearer "},
    ],
)
def test_invalid_resident_token_is_rejected_generically(resident_client, header):
    app, _ = resident_client
    response = app.post("/v1/conversations", headers=header)
    assert response.status_code == 401
    body = response.json()
    assert body == {"detail": "Invalid or missing API key"}
    # No token, JWT detail, or Supabase error text may appear anywhere.
    text = response.text.lower()
    for leak in ("jwt", "supabase", "token", "expired", "bearer"):
        assert leak not in text


def test_internal_api_key_alone_never_establishes_resident_identity(resident_client):
    """The trusted service key still opens the transport, but owns nothing."""
    app, _ = resident_client
    created = app.post("/v1/conversations", headers={"X-API-Key": API_KEY})
    assert created.status_code == 401
    assert created.json() == {"detail": "resident identity required"}

    status = app.get(
        "/v1/incidents/INC-2026-00001/status", headers={"X-API-Key": API_KEY}
    )
    assert status.status_code == 404
    assert status.json() == {"detail": "incident not found"}


def test_caller_cannot_select_owner_alongside_a_valid_token(resident_client, now):
    """A body/query/header owner field is ignored; the token owner wins."""
    app, repo = resident_client
    headers = {
        **_resident_headers(),
        "X-Resident-ID": OTHER_ID,
        "X-Owner-Id": OTHER_ID,
    }
    created = app.post(
        "/v1/conversations", headers=headers, params={"owner_id": OTHER_ID}
    ).json()
    reference = _submit_report(app, headers, created["conversation_id"], now)
    incident = _incident_by_reference(repo, reference)
    assert incident["reporter_id"] == RESIDENT_ID


# ---------------------------------------------------------------------------
# 4. Owner-bound status lookup
# ---------------------------------------------------------------------------


def test_owner_can_read_only_their_own_status(resident_client, now):
    app, _ = resident_client
    created = app.post("/v1/conversations", headers=_resident_headers()).json()
    reference = _submit_report(
        app, _resident_headers(), created["conversation_id"], now
    )

    mine = app.get(f"/v1/incidents/{reference}/status", headers=_resident_headers())
    assert mine.status_code == 200
    assert mine.json()["incident_reference"] == reference

    theirs = app.get(
        f"/v1/incidents/{reference}/status", headers=_resident_headers(OTHER_TOKEN)
    )
    missing = app.get(
        "/v1/incidents/INC-2026-99999/status", headers=_resident_headers(OTHER_TOKEN)
    )
    assert theirs.status_code == missing.status_code == 404
    assert theirs.json() == missing.json() == {"detail": "incident not found"}


# ---------------------------------------------------------------------------
# 5. Append-evidence route
# ---------------------------------------------------------------------------


@pytest.fixture
def submitted(resident_client, now):
    app, repo = resident_client
    created = app.post("/v1/conversations", headers=_resident_headers()).json()
    reference = _submit_report(
        app, _resident_headers(), created["conversation_id"], now
    )
    return app, repo, reference


def test_append_evidence_creates_an_update_not_an_incident(submitted):
    app, repo, reference = submitted
    before = repo.incident_count()
    response = app.post(
        f"/v1/incidents/{reference}/evidence",
        headers=_resident_headers(),
        json={"operation_key": "append-op-1", "update_text": "The fire has spread."},
    )
    assert response.status_code == 201
    body = response.json()
    assert body["incident_reference"] == reference
    assert body["update_type"] == "attachment"
    assert body["created"] is True
    assert repo.incident_count() == before

    incident = _incident_by_reference(repo, reference)
    updates = repo.updates_for(incident["id"])
    assert len(updates) == 1
    assert updates[0]["update_type"] == "attachment"
    assert updates[0]["author_id"] == RESIDENT_ID


def test_append_evidence_replay_with_same_operation_key_is_idempotent(submitted):
    app, repo, reference = submitted
    payload = {"operation_key": "append-op-1", "update_text": "Two cars involved."}
    first = app.post(
        f"/v1/incidents/{reference}/evidence",
        headers=_resident_headers(),
        json=payload,
    )
    second = app.post(
        f"/v1/incidents/{reference}/evidence",
        headers=_resident_headers(),
        json=payload,
    )
    assert first.status_code == second.status_code == 201
    assert first.json()["created"] is True
    assert second.json()["created"] is False
    assert first.json()["appended_at"] == second.json()["appended_at"]

    incident = _incident_by_reference(repo, reference)
    assert len(repo.updates_for(incident["id"])) == 1


def test_distinct_operation_keys_append_distinct_updates(submitted):
    app, repo, reference = submitted
    for index, key in enumerate(("append-op-1", "append-op-2")):
        response = app.post(
            f"/v1/incidents/{reference}/evidence",
            headers=_resident_headers(),
            json={"operation_key": key, "update_text": f"detail {index}"},
        )
        assert response.json()["created"] is True
    incident = _incident_by_reference(repo, reference)
    assert len(repo.updates_for(incident["id"])) == 2


def test_append_evidence_wrong_owner_matches_missing_incident(submitted):
    app, repo, reference = submitted
    payload = {"operation_key": "append-op-1", "update_text": "not mine"}
    wrong_owner = app.post(
        f"/v1/incidents/{reference}/evidence",
        headers=_resident_headers(OTHER_TOKEN),
        json=payload,
    )
    missing = app.post(
        "/v1/incidents/INC-2026-99999/evidence",
        headers=_resident_headers(OTHER_TOKEN),
        json=payload,
    )
    assert wrong_owner.status_code == missing.status_code == 404
    assert wrong_owner.json() == missing.json() == {"detail": "incident not found"}
    incident = _incident_by_reference(repo, reference)
    assert repo.updates_for(incident["id"]) == []


def test_append_evidence_requires_a_credential(submitted):
    app, _, reference = submitted
    response = app.post(
        f"/v1/incidents/{reference}/evidence",
        json={"operation_key": "append-op-1", "update_text": "anon"},
    )
    assert response.status_code == 401


def test_append_evidence_rejects_owner_and_status_fields_in_body(submitted):
    """No caller may smuggle an owner or an authoritative command into an append."""
    app, _, reference = submitted
    for extra in (
        {"owner_id": OTHER_ID},
        {"author_id": OTHER_ID},
        {"reporter_id": OTHER_ID},
        {"status": "resolved"},
        {"agency_type": "bfp"},
        {"incident_id": "00000000-0000-0000-0000-000000000000"},
        {"update_type": "correction"},
    ):
        response = app.post(
            f"/v1/incidents/{reference}/evidence",
            headers=_resident_headers(),
            json={
                "operation_key": "append-op-x",
                "update_text": "text",
                **extra,
            },
        )
        assert response.status_code == 422, extra
        assert response.json() == {"detail": "invalid append payload"}


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"update_text": "missing key"},
        {"operation_key": "k"},
        {"operation_key": "", "update_text": "blank key"},
        {"operation_key": "k", "update_text": ""},
        {"operation_key": "k", "update_text": "x" * 4001},
    ],
)
def test_append_evidence_rejects_malformed_payloads(submitted, payload):
    app, _, reference = submitted
    response = app.post(
        f"/v1/incidents/{reference}/evidence",
        headers=_resident_headers(),
        json=payload,
    )
    assert response.status_code == 422


def test_append_response_exposes_no_internal_identifiers(submitted):
    app, repo, reference = submitted
    response = app.post(
        f"/v1/incidents/{reference}/evidence",
        headers=_resident_headers(),
        json={"operation_key": "append-op-1", "update_text": "detail"},
    )
    incident = _incident_by_reference(repo, reference)
    body = response.json()
    assert "update_id" not in body
    assert "incident_id" not in body
    assert incident["id"] not in response.text
    assert RESIDENT_ID not in response.text


# ---------------------------------------------------------------------------
# 6. Append-correction route
# ---------------------------------------------------------------------------


def test_append_correction_is_append_only_and_preserves_original(submitted):
    app, repo, reference = submitted
    incident = _incident_by_reference(repo, reference)
    original_description = incident["description"]
    original_status = incident["status"]

    response = app.post(
        f"/v1/incidents/{reference}/corrections",
        headers=_resident_headers(),
        json={
            "operation_key": "correct-op-1",
            "update_text": "It was two vehicles, not one.",
        },
    )
    assert response.status_code == 201
    assert response.json()["update_type"] == "correction"

    incident_after = _incident_by_reference(repo, reference)
    assert incident_after["description"] == original_description
    assert incident_after["status"] == original_status
    assert repo.incident_count() == 1
    updates = repo.updates_for(incident["id"])
    assert [row["update_type"] for row in updates] == ["correction"]


def test_append_correction_replay_is_idempotent(submitted):
    app, repo, reference = submitted
    payload = {"operation_key": "correct-op-1", "update_text": "corrected detail"}
    first = app.post(
        f"/v1/incidents/{reference}/corrections",
        headers=_resident_headers(),
        json=payload,
    )
    second = app.post(
        f"/v1/incidents/{reference}/corrections",
        headers=_resident_headers(),
        json=payload,
    )
    assert first.json()["created"] is True
    assert second.json()["created"] is False
    incident = _incident_by_reference(repo, reference)
    assert len(repo.updates_for(incident["id"])) == 1


def test_correction_and_evidence_are_distinguishable(submitted):
    app, repo, reference = submitted
    app.post(
        f"/v1/incidents/{reference}/evidence",
        headers=_resident_headers(),
        json={"operation_key": "op-e", "update_text": "new photo detail"},
    )
    app.post(
        f"/v1/incidents/{reference}/corrections",
        headers=_resident_headers(),
        json={"operation_key": "op-c", "update_text": "fixing the count"},
    )
    incident = _incident_by_reference(repo, reference)
    kinds = sorted(row["update_type"] for row in repo.updates_for(incident["id"]))
    assert kinds == ["attachment", "correction"]


def test_append_correction_wrong_owner_matches_missing_incident(submitted):
    app, _, reference = submitted
    payload = {"operation_key": "correct-op-1", "update_text": "not mine"}
    wrong_owner = app.post(
        f"/v1/incidents/{reference}/corrections",
        headers=_resident_headers(OTHER_TOKEN),
        json=payload,
    )
    missing = app.post(
        "/v1/incidents/INC-2026-99999/corrections",
        headers=_resident_headers(OTHER_TOKEN),
        json=payload,
    )
    assert wrong_owner.status_code == missing.status_code == 404
    assert wrong_owner.json() == missing.json() == {"detail": "incident not found"}


def test_append_routes_enforce_the_body_size_limit(submitted):
    app, _, reference = submitted
    response = app.post(
        f"/v1/incidents/{reference}/evidence",
        headers=_resident_headers(),
        content=b"x" * (64 * 1024 + 1),
    )
    assert response.status_code == 413
