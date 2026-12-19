from datetime import datetime, timezone

import pytest

from fastapi.testclient import TestClient

from agent_k_api import create_app
from agent_k_api.admin_boundary import CallSummaryDraft, FakeAdminIncidentStore, SupabaseAdminIncidentStore
from agent_k_api.supabase_auth import AdminIdentity, SupabaseAdminAuth

API_KEY = "service-secret"
TOKEN = "admin-session"
INCIDENT_ID = "incident-1"


class FakeAdminAuth:
    def identity_for_token(self, token):
        if token != TOKEN:
            return None
        return AdminIdentity(user_id="admin-1", role="Chief", agency_id=7, station_id=9)


class FakeResidentAuth:
    def resident_id_for_token(self, token):
        return "admin-1" if token == TOKEN else None


class FakeAnalyzer:
    def reanalyze(self, incident):
        return {
            "incident_type": "fire",
            "emergency_state": "possible_emergency",
            "summary": "Visible fire reported.",
            "hazards": ("smoke",),
            "missing_information": (),
            "confidence": 0.8,
        }

    def summarize_call(self, request):
        return CallSummaryDraft(
            description="Caller reports smoke near the market.",
            hazards=("smoke",),
            missing_info=("exact building",),
        )


def client():
    store = FakeAdminIncidentStore({INCIDENT_ID: {"id": INCIDENT_ID, "description": "Market fire", "agency_id": 7, "station_id": 9}})
    app = create_app(
        api_key=API_KEY,
        resident_auth=FakeResidentAuth(),
        admin_auth=FakeAdminAuth(),
        admin_store=store,
        admin_analyzer=FakeAnalyzer(),
        now_fn=lambda: datetime(2026, 8, 4, tzinfo=timezone.utc),
    )
    return TestClient(app), store


def headers(**extra):
    return {"X-API-Key": API_KEY, "Authorization": f"Bearer {TOKEN}", **extra}


def test_admin_routes_accept_the_trusted_service_key_for_local_system_admin():
    api, _ = client()
    # A missing service key is still rejected by transport authentication.
    assert api.get(f"/v1/admin/incidents/{INCIDENT_ID}/triage").status_code == 401
    # No triage exists yet, so 404 proves the trusted service credential passed
    # both transport and Admin identity checks without a Supabase session.
    assert api.get(f"/v1/admin/incidents/{INCIDENT_ID}/triage", headers={"X-API-Key": API_KEY}).status_code == 404
    assert api.get(f"/v1/admin/incidents/{INCIDENT_ID}/triage", headers={"Authorization": f"Bearer {TOKEN}"}).status_code == 404

    response = api.post(
        f"/v1/admin/incidents/{INCIDENT_ID}/reanalyze",
        headers={"X-API-Key": API_KEY},
        json={},
    )
    assert response.status_code == 200, response.text
    assert response.json()["triage"]["incident_type"] == "fire"


def test_reanalysis_updates_advisory_triage_only_and_creates_no_incident():
    api, store = client()
    before = set(store.incidents)
    response = api.post(f"/v1/admin/incidents/{INCIDENT_ID}/reanalyze", headers=headers(), json={})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["advisory_only"] is True
    assert body["triage"]["incident_type"] == "fire"
    assert set(store.incidents) == before
    forbidden = {"agency_id", "agency_type", "station_id", "responder_id", "status", "notification"}
    assert forbidden.isdisjoint(body["triage"])

    readable = api.get(f"/v1/admin/incidents/{INCIDENT_ID}/triage", headers=headers())
    assert readable.status_code == 200
    assert readable.json()["triage"] == body["triage"]


def test_admin_cannot_read_or_reanalyze_another_agencys_incident():
    api, store = client()
    store.incidents["other-agency"] = {
        "id": "other-agency", "description": "Other incident", "agency_id": 8, "station_id": 9,
    }
    assert api.post("/v1/admin/incidents/other-agency/reanalyze", headers=headers(), json={}).status_code == 404
    assert api.get("/v1/admin/incidents/other-agency/triage", headers=headers()).status_code == 404


def test_global_admin_can_read_unassigned_intake_incident():
    store = FakeAdminIncidentStore({
        "unassigned": {
            "id": "unassigned",
            "description": "Photo report awaiting review",
            "agency_id": None,
            "station_id": None,
        }
    })

    incident = store.get_incident(
        "unassigned",
        AdminIdentity(user_id="admin-global", role="Admin"),
    )

    assert incident is not None
    assert incident["id"] == "unassigned"


def test_supabase_admin_store_uses_live_incident_assignment_columns():
    class Response:
        def __init__(self, rows):
            self.rows = rows

        def raise_for_status(self):
            return None

        def json(self):
            return self.rows

    class Http:
        def get(self, url, **kwargs):
            assert url.endswith("/rest/v1/incidents")
            select = kwargs["params"]["select"]
            assert "agency_id" not in select
            assert "assigned_station_id" in select
            return Response([{
                "id": INCIDENT_ID,
                "description": "Market fire",
                "location_address": "Market",
                "media_urls": [],
                "created_at": "2026-08-04T00:00:00Z",
                "assigned_station_id": None,
            }])

    store = SupabaseAdminIncidentStore(
        url="https://project.supabase.co",
        service_role_key="service-role",
        httpx_client=Http(),
    )
    incident = store.get_incident(
        INCIDENT_ID,
        AdminIdentity(user_id="admin-global", role="Admin"),
    )

    assert incident is not None
    assert incident["id"] == INCIDENT_ID


def test_reanalysis_preserves_prior_advisory_version():
    api, store = client()
    first = api.post(f"/v1/admin/incidents/{INCIDENT_ID}/reanalyze", headers=headers(), json={})
    second = api.post(f"/v1/admin/incidents/{INCIDENT_ID}/reanalyze", headers=headers(), json={})
    assert first.json()["triage"]["assessment_version"] == 1
    assert second.json()["triage"]["assessment_version"] == 2
    assert len(store.triage[INCIDENT_ID]) == 2
    assert store.triage[INCIDENT_ID][0].is_current is False


def test_call_summary_is_typed_review_required_draft_without_assignment():
    api, _ = client()
    response = api.post(
        "/v1/admin/calls/summarize",
        headers=headers(),
        json={"transcript": "Caller: There is smoke near the market."},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["requires_review"] is True
    assert body["summary"]["draft_status"] == "review_required"
    assert "recommended_agency" not in body["summary"]


def test_admin_contract_rejects_caller_supplied_identity_or_authority_fields():
    api, _ = client()
    response = api.post(
        "/v1/admin/calls/summarize",
        headers=headers(),
        json={"transcript": "Help", "admin_id": "forged", "agency_id": 999},
    )
    assert response.status_code == 422


def test_supabase_admin_identity_is_derived_from_validated_user_and_own_profile():
    class Response:
        status_code = 200
        def __init__(self, body): self.body = body
        def json(self): return self.body

    class Http:
        def get(self, url, **kwargs):
            if url.endswith('/auth/v1/user'):
                return Response({"id": "user-1"})
            assert kwargs["params"]["id"] == "eq.user-1"
            return Response([{"id": "user-1", "role": "Desk Officer", "agency_id": 3, "station_id": 4}])

    auth = SupabaseAdminAuth(url="https://project.supabase.co", anon_key="anon", httpx_client=Http())
    identity = auth.identity_for_token("valid-session")
    assert identity == AdminIdentity(user_id="user-1", role="Desk Officer", agency_id=3, station_id=4)


@pytest.mark.parametrize("email,marker,user_metadata,agency_id,disabled,expected_role", [
    ("pin-admin@system.ireport.local", True, {}, None, False, "Admin"),
    ("pin-admin@system.ireport.local", False, {"ireport_pin_admin": True}, None, False, "Chief"),
    ("someone@example.com", True, {}, None, False, "Chief"),
    ("pin-admin@system.ireport.local", True, {}, 3, False, "Chief"),
    ("pin-admin@system.ireport.local", True, {}, None, True, None),
])
def test_pin_admin_requires_both_dedicated_profile_and_privileged_auth_marker(
    email, marker, user_metadata, agency_id, disabled, expected_role,
):
    class Response:
        status_code = 200
        def __init__(self, body): self.body = body
        def json(self): return self.body

    class Http:
        def get(self, url, **kwargs):
            if url.endswith('/auth/v1/user'):
                return Response({"id": "pin-user", "email": email,
                                 "app_metadata": {"ireport_pin_admin": marker}, "user_metadata": user_metadata})
            return Response([{"id": "pin-user", "role": "Chief", "email": email,
                              "agency_id": agency_id, "station_id": None, "account_disabled": disabled}])

    auth = SupabaseAdminAuth(url="https://project.supabase.co", anon_key="anon", httpx_client=Http())
    identity = auth.identity_for_token("validated-session")
    assert (identity.role if identity else None) == expected_role
