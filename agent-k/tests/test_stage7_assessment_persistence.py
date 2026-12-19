"""Stage 7 — persist the canonical, versioned Agent K assessment with an incident.

The full advisory output (conclusion, reasoning, per-photo evidence,
verification flags, provider provenance) must survive the coordinator session so
admin and responder surfaces can render why Agent K reached a conclusion.
"""

from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from agent_k_core.models import (
    AssessmentReason,
    ConfidenceBand,
    Fact,
    FactProvenance,
    IncidentAssessment,
    IncidentTypeSignal,
    ProviderProvenance,
    VisionImageQuality,
    VisionPhotoObservation,
)
from agent_k_api import create_app
from agent_k_api.admin_boundary import FakeAdminIncidentStore
from agent_k_api.runner import VisionPort
from agent_k_api.supabase_auth import AdminIdentity
from agent_k_tools.contracts import SubmitReportInput
from agent_k_tools.repo import FakeIncidentRepo

NOW = datetime(2026, 8, 4, 12, 0, tzinfo=timezone.utc)


def _assessment() -> IncidentAssessment:
    return IncidentAssessment(
        accepted=True,
        overview="The photo shows a visible column of smoke near the market.",
        likely_incident_type="fire",
        emergency_state="visible_emergency",
        severity=3,
        urgency="urgent",
        confidence="medium",
        people_potentially_affected=("market vendors and nearby homes",),
        visible_hazards=("thick smoke", "open flame"),
        supporting_context=("Image and description agree on a fire.",),
        missing_information=("exact fire origin",),
        questions_to_improve_confidence=("Has the fire reached the roof yet?",),
        recommended_admin_actions=("Confirm the exact address with the resident.",),
        responder_considerations=("Approach from the upwind side.",),
        verification_flags=(),
        reasoning=(
            AssessmentReason(
                conclusion="fire",
                evidence=("candidate fire signal",),
                explanation="Both providers returned a confident fire signal.",
            ),
        ),
        provider=ProviderProvenance(provider="assessment", model="mimo-v2.5-free"),
    )


def _photo_observation() -> VisionPhotoObservation:
    return VisionPhotoObservation(
        media_id="media-1",
        accepted=True,
        grounded_description="Market stall with a visible smoke column.",
        candidate_facts=(
            Fact(
                key="visible_smoke",
                value="thick dark smoke",
                source_type="vision_worker",
                source_id="media-1",
                confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
                confidence_band=ConfidenceBand.MEDIUM,
            ),
        ),
        incident_type_signals=(
            IncidentTypeSignal(incident_type="fire", confidence=0.87, source="siglip"),
        ),
        image_quality=VisionImageQuality.CLEAR,
        provider=ProviderProvenance(provider="gemini", model="gemini-3-flash-preview"),
    )


def _submit(repo, *, key="key-stage7", with_assessment=True):
    return repo.submit_incident(
        SubmitReportInput(
            idempotency_key=key,
            conversation_id="conversation-1",
            report_scope_id="scope-1",
            reporter_id="resident-1",
            reporter_name="Juan Dela Cruz",
            reporter_age=34,
            reporter_phone="09171234567",
            description="Smoke visible near the market.",
            latitude=14.5995,
            longitude=120.9842,
            location_address="Quezon City",
            media_urls=("https://img.supabase.co/media-1.jpg",),
            classification="fire",
            created_at=NOW,
            assessment=_assessment() if with_assessment else None,
            photo_observations=(_photo_observation(),) if with_assessment else (),
        )
    )


def test_submit_persists_full_incident_assessment():
    repo = FakeIncidentRepo()
    result = _submit(repo)
    assessments = repo.get_incident_assessments(result.incident_id)
    assert len(assessments) == 1
    record = assessments[0]
    assert record.assessment_version == 1
    assert record.is_current is True
    assert record.assessment is not None
    assert record.assessment.likely_incident_type == "fire"
    assert record.assessment.emergency_state == "visible_emergency"
    assert record.assessment.severity == 3
    assert len(record.assessment.reasoning) == 1
    assert record.assessment.reasoning[0].conclusion == "fire"
    assert record.assessment.provider is not None
    assert len(record.photo_observations) == 1
    assert record.photo_observations[0].media_id == "media-1"


def test_assessment_round_trips_provider_and_per_photo_evidence():
    repo = FakeIncidentRepo()
    result = _submit(repo)
    record = repo.get_incident_assessments(result.incident_id)[0]
    observation = record.photo_observations[0]
    assert observation.grounded_description == "Market stall with a visible smoke column."
    assert observation.incident_type_signals[0].incident_type == "fire"
    assert observation.candidate_facts[0].confirmation_state == FactProvenance.CANDIDATE_OBSERVATION


def test_submit_without_assessment_records_empty_version_gracefully():
    repo = FakeIncidentRepo()
    result = _submit(repo, with_assessment=False)
    assessments = repo.get_incident_assessments(result.incident_id)
    assert len(assessments) == 1
    assert assessments[0].assessment_version == 1
    assert assessments[0].assessment is None
    assert assessments[0].photo_observations == ()


def test_replay_does_not_duplicate_the_assessment_version():
    repo = FakeIncidentRepo()
    first = _submit(repo, key="key-replay")
    second = _submit(repo, key="key-replay")
    assert second.created is False
    assert repo.get_incident_assessments(first.incident_id) == repo.get_incident_assessments(
        second.incident_id
    )
    assert len(repo.get_incident_assessments(first.incident_id)) == 1


def test_new_assessment_supersedes_prior_version():
    repo = FakeIncidentRepo()
    first = _submit(repo, key="key-supersede")
    record = repo.get_incident_assessments(first.incident_id)[0]
    # A later re-analysis of the same incident writes version 2 and marks v1 done.
    repo._persist_assessment(
        first.incident_id,
        SubmitReportInput(
            idempotency_key="key-supersede-2",
            conversation_id="conversation-1",
            report_scope_id="scope-1",
            reporter_id="resident-1",
            reporter_name="Juan Dela Cruz",
            reporter_age=34,
            description="Smoke visible near the market.",
            classification="fire",
            created_at=NOW,
            assessment=_assessment().model_copy(
                update={"overview": "Re-assessed after the resident clarified the location."}
            ),
        ),
    )
    versions = repo.get_incident_assessments(first.incident_id)
    assert [item.assessment_version for item in versions] == [1, 2]
    assert versions[0].is_current is False
    assert versions[1].is_current is True
    assert "Re-assessed" in versions[1].assessment.overview


def test_admin_assessment_endpoint_returns_versioned_history():
    repo = FakeIncidentRepo()
    result = _submit(repo)
    store = FakeAdminIncidentStore(
        {result.incident_id: {"id": result.incident_id, "description": "Market fire", "agency_id": 7, "station_id": 9}}
    )
    app = create_app(
        api_key="service-secret",
        repo=repo,
        admin_store=store,
        admin_auth=type(
            "Auth",
            (),
            {
                "identity_for_token": lambda self, token: (
                    AdminIdentity(user_id="admin-1", role="Chief", agency_id=7, station_id=9)
                    if token == "admin-session"
                    else None
                )
            },
        )(),
        now_fn=lambda: NOW,
    )
    api = TestClient(app)
    response = api.get(
        f"/v1/admin/incidents/{result.incident_id}/assessment",
        headers={"X-API-Key": "service-secret", "Authorization": "Bearer admin-session"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["incident_id"] == result.incident_id
    assert len(body["assessments"]) == 1
    record = body["assessments"][0]
    assert record["assessment_version"] == 1
    assert record["is_current"] is True
    assert record["assessment"]["likely_incident_type"] == "fire"
    assert record["assessment"]["severity"] == 3
    assert len(record["photo_observations"]) == 1
    views = body["views"]
    assert set(views) == {"admin", "responder", "resident"}
    assert views["admin"]["likely_incident_type"] == "fire"
    assert views["admin"]["related_reports"] == []
    assert views["responder"]["likely_incident_type"] == "fire"
    assert views["responder"]["important_uncertainties"] == ["exact fire origin"]
    assert views["resident"]["determined"]
    assert views["resident"]["clarification_questions"] == [
        "Has the fire reached the roof yet?"
    ]
    # internal routing and provider provenance never reach the resident view
    assert views["resident"]["advisory_disclaimer"]


def test_resident_assessment_endpoint_returns_only_safe_current_projection():
    repo = FakeIncidentRepo()
    result = _submit(repo)
    app = create_app(
        api_key="service-secret",
        repo=repo,
        owner_provider=lambda request: "resident-1",
        now_fn=lambda: NOW,
    )
    api = TestClient(app)
    response = api.get(
        f"/v1/incidents/{result.incident_id}/assessment",
        headers={"X-API-Key": "service-secret"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["incident_id"] == result.incident_id
    assert body["advisory_only"] is True
    assessment = body["assessment"]
    assert assessment["version"] == 1
    assert assessment["overview"] == _assessment().overview
    assert assessment["determined"]
    assert assessment["contextual_findings"] == [
        "Photo 1: Market stall with a visible smoke column.",
        "Image and description agree on a fire."
    ]
    assert assessment["not_determined"] == ["exact fire origin"]
    assert assessment["clarification_questions"] == [
        "Has the fire reached the roof yet?"
    ]
    assert "likely_incident_type" not in assessment
    assert "recommended_admin_actions" not in assessment
    assert "provider" not in response.text


def test_resident_assessment_endpoint_is_owner_bound_and_indistinguishable_from_missing():
    repo = FakeIncidentRepo()
    result = _submit(repo, key="key-resident-owner")
    app = create_app(
        api_key="service-secret",
        repo=repo,
        owner_provider=lambda request: "other-resident",
    )
    api = TestClient(app)
    wrong_owner = api.get(
        f"/v1/incidents/{result.incident_id}/assessment",
        headers={"X-API-Key": "service-secret"},
    )
    missing = api.get(
        "/v1/incidents/00000000-0000-0000-0000-000000000000/assessment",
        headers={"X-API-Key": "service-secret"},
    )
    assert wrong_owner.status_code == missing.status_code == 404
    assert wrong_owner.json() == missing.json() == {"detail": "incident not found"}


def test_admin_assessment_endpoint_requires_authorization():
    repo = FakeIncidentRepo()
    result = _submit(repo)
    store = FakeAdminIncidentStore({result.incident_id: {"id": result.incident_id, "agency_id": 7}})
    app = create_app(
        api_key="service-secret",
        repo=repo,
        admin_store=store,
        admin_auth=type(
            "Auth",
            (),
            {"identity_for_token": lambda self, token: None},
        )(),
    )
    api = TestClient(app)
    assert (
        api.get(
            f"/v1/admin/incidents/{result.incident_id}/assessment",
            headers={"Authorization": "Bearer admin-session"},
        ).status_code
        == 401
    )


def test_admin_assessment_endpoint_404_for_unrelated_incident():
    repo = FakeIncidentRepo()
    result = _submit(repo)
    store = FakeAdminIncidentStore({result.incident_id: {"id": result.incident_id, "agency_id": 7}})
    app = create_app(
        api_key="service-secret",
        repo=repo,
        admin_store=store,
        admin_auth=type(
            "Auth",
            (),
            {
                "identity_for_token": lambda self, token: (
                    AdminIdentity(user_id="admin-2", role="Chief", agency_id=99, station_id=1)
                    if token == "admin-session"
                    else None
                )
            },
        )(),
    )
    api = TestClient(app)
    response = api.get(
        f"/v1/admin/incidents/{result.incident_id}/assessment",
        headers={"X-API-Key": "service-secret", "Authorization": "Bearer admin-session"},
    )
    assert response.status_code == 404


def test_unknown_incident_has_no_assessment_history():
    repo = FakeIncidentRepo()
    assert repo.get_incident_assessments("missing-id") == ()


# ---------------------------------------------------------------------------
# Stage 7 follow-up — resident append re-analysis (issue #4)
# ---------------------------------------------------------------------------


class _FixedVision(VisionPort):
    """Deterministic vision port returning a stale-but-typed classify signal."""

    def __init__(self, *, classification="fire", assessment=None):
        self._classification = classification
        self._assessment = assessment

    def analyze(self, effect):
        from agent_k_core.models import VisionWorkerResult

        return VisionWorkerResult(
            kind="vision_worker_result",
            event_id=f"{effect.effect_id}:result",
            conversation_id=effect.conversation_id,
            created_at=effect.created_at,
            report_scope_id=effect.report_scope_id,
            operation_id=effect.operation_id,
            expected_state=effect.expected_state,
            classification=self._classification,
            incident_assessment=self._assessment,
            provider_provenance=(),
        )


class _BoomVision(VisionPort):
    def analyze(self, effect):
        raise RuntimeError("provider down")


class _ContextCapturingVision(_FixedVision):
    def __init__(self, registry):
        super().__init__()
        self._registry = registry
        self.context = None

    def analyze(self, effect):
        self.context = self._registry.context(
            conversation_id=effect.conversation_id,
            report_scope_id=effect.report_scope_id,
        )
        return super().analyze(effect)


def _remote_headers():
    return {"X-API-Key": "service-secret"}


def test_deferred_submission_reassesses_after_receipt():
    from agent_k_api.workers_adapter import EvidenceRegistry

    repo = FakeIncidentRepo()
    app = create_app(
        api_key="service-secret",
        repo=repo,
        vision=_FixedVision(assessment=_assessment()),
        evidence_registry=EvidenceRegistry(),
        owner_provider=lambda _request: "resident-1",
        now_fn=lambda: NOW,
    )
    with TestClient(app) as client:
        headers = _remote_headers()
        conversation_id = client.post(
            "/v1/conversations", headers=headers
        ).json()["conversation_id"]
        scope = "scope-deferred-submit"
        start = client.post(
            f"/v1/conversations/{conversation_id}/events",
            headers=headers,
            json={
                "event_id": "start-deferred-submit",
                "conversation_id": conversation_id,
                "created_at": NOW.isoformat(),
                "kind": "start_report",
                "report_scope_id": scope,
                "idempotency_key": "key-deferred-submit",
                "operation_id": "operation-deferred-submit",
                "initial_facts": [
                    {
                        "key": "description",
                        "value": "Smoke visible near the market.",
                        "source_type": "resident",
                        "source_id": "resident-1",
                        "confirmation_state": "resident_reported",
                    },
                    {
                        "key": "latitude",
                        "value": "14.5995",
                        "source_type": "resident_device",
                        "source_id": scope,
                        "confirmation_state": "resident_confirmed",
                    },
                    {
                        "key": "longitude",
                        "value": "120.9842",
                        "source_type": "resident_device",
                        "source_id": scope,
                        "confirmation_state": "resident_confirmed",
                    },
                    {
                        "key": "location_address",
                        "value": "Quezon City",
                        "source_type": "resident_device",
                        "source_id": scope,
                        "confirmation_state": "resident_confirmed",
                    },
                ],
                "defer_analysis": True,
            },
        )
        assert start.json()["state"]["status"] == "ready_for_review"
        reviewed = client.post(
            f"/v1/conversations/{conversation_id}/events",
            headers=headers,
            json={
                "event_id": "review-deferred-submit",
                "conversation_id": conversation_id,
                "created_at": NOW.isoformat(),
                "kind": "request_final_confirmation",
                "report_scope_id": scope,
            },
        )
        assert reviewed.json()["state"]["status"] == "final_confirmation"
        sent = client.post(
            f"/v1/conversations/{conversation_id}/events",
            headers=headers,
            json={
                "event_id": "confirm-deferred-submit",
                "conversation_id": conversation_id,
                "created_at": NOW.isoformat(),
                "kind": "confirm_submission",
                "report_scope_id": scope,
                "operation_id": "operation-send-deferred",
                "online": True,
            },
        )
        assert sent.json()["state"]["status"] == "submitted"
        incident_id = sent.json()["state"]["receipt"]["incident_id"]

    versions = repo.get_incident_assessments(incident_id)
    assert [item.assessment_version for item in versions] == [1, 2]
    assert versions[0].assessment is None
    assert versions[1].is_current is True
    assert versions[1].assessment is not None
    assert versions[1].assessment.likely_incident_type == "fire"


def test_append_evidence_writes_a_superseding_assessment_version():
    from agent_k_api.workers_adapter import EvidenceRegistry

    repo = FakeIncidentRepo()
    incident = _submit(repo)
    app = create_app(
        api_key="service-secret",
        repo=repo,
        vision=_FixedVision(),
        evidence_registry=EvidenceRegistry(),
        owner_provider=lambda _request: "resident-1",
        now_fn=lambda: NOW,
    )
    with TestClient(app) as client:
        reference = repo.get_incident(incident.incident_id)["incident_reference"]
        response = client.post(
            f"/v1/incidents/{reference}/evidence",
            headers=_remote_headers(),
            json={"operation_key": "evidence-1", "update_text": "The smoke is thicker now."},
        )
        assert response.status_code == 201
        assert response.json()["created"] is True
    versions = repo.get_incident_assessments(incident.incident_id)
    assert [item.assessment_version for item in versions] == [1, 2]
    assert versions[0].is_current is False
    assert versions[1].is_current is True
    # carry-forward: a vision pass without a fresh full assessment keeps the
    # original reasoning in the current row instead of stranding it in history.
    assert versions[1].assessment is not None
    assert versions[1].assessment.overview == versions[0].assessment.overview


def test_post_submission_reassessment_includes_stored_location():
    from agent_k_api.workers_adapter import EvidenceRegistry

    repo = FakeIncidentRepo()
    incident = _submit(repo)
    registry = EvidenceRegistry()
    vision = _ContextCapturingVision(registry)
    app = create_app(
        api_key="service-secret",
        repo=repo,
        vision=vision,
        evidence_registry=registry,
        owner_provider=lambda _request: "resident-1",
        now_fn=lambda: NOW,
    )
    with TestClient(app) as client:
        reference = repo.get_incident(incident.incident_id)["incident_reference"]
        response = client.post(
            f"/v1/incidents/{reference}/evidence",
            headers=_remote_headers(),
            json={"operation_key": "location-context", "update_text": "Smoke is still visible."},
        )

    assert response.status_code == 201
    assert vision.context is not None
    assert vision.context.has_complete_location
    assert vision.context.fact_values["latitude"] == "14.5995"
    assert vision.context.fact_values["longitude"] == "120.9842"
    assert vision.context.fact_values["location_address"] == "Quezon City"


def test_append_correction_writes_a_superseded_assessment_version():
    from agent_k_api.workers_adapter import EvidenceRegistry

    repo = FakeIncidentRepo()
    incident = _submit(repo)
    app = create_app(
        api_key="service-secret",
        repo=repo,
        vision=_FixedVision(classification="flood"),
        evidence_registry=EvidenceRegistry(),
        owner_provider=lambda _identity: "resident-1",
        now_fn=lambda: NOW,
    )
    with TestClient(app) as client:
        reference = repo.get_incident(incident.incident_id)["incident_reference"]
        response = client.post(
            f"/v1/incidents/{reference}/corrections",
            headers=_remote_headers(),
            json={"operation_key": "correct-1", "update_text": "It is a flood, not a fire."},
        )
        assert response.status_code == 201
        assert response.json()["created"] is True
    versions = repo.get_incident_assessments(incident.incident_id)
    assert [item.assessment_version for item in versions] == [1, 2]
    assert versions[1].is_current is True


def test_append_replay_does_not_add_an_assessment_version():
    from agent_k_api.workers_adapter import EvidenceRegistry

    repo = FakeIncidentRepo()
    incident = _submit(repo)
    app = create_app(
        api_key="service-secret",
        repo=repo,
        vision=_FixedVision(),
        evidence_registry=EvidenceRegistry(),
        owner_provider=lambda _identity: "resident-1",
        now_fn=lambda: NOW,
    )
    with TestClient(app) as client:
        reference = repo.get_incident(incident.incident_id)["incident_reference"]
        payload = {"operation_key": "op-1", "update_text": "detail"}
        first = client.post(
            f"/v1/incidents/{reference}/evidence", headers=_remote_headers(), json=payload
        )
        second = client.post(
            f"/v1/incidents/{reference}/evidence", headers=_remote_headers(), json=payload
        )
        assert first.json()["created"] is True
        assert second.json()["created"] is False
    # Only the first (created) append triggers a re-analysis; the idempotent
    # replay must not fabricate a third version.
    assert [item.assessment_version for item in repo.get_incident_assessments(incident.incident_id)] == [1, 2]


def test_append_reassessment_failure_never_fails_the_append():
    from agent_k_api.workers_adapter import EvidenceRegistry

    repo = FakeIncidentRepo()
    incident = _submit(repo)
    app = create_app(
        api_key="service-secret",
        repo=repo,
        vision=_BoomVision(),
        evidence_registry=EvidenceRegistry(),
        owner_provider=lambda _id: "resident-1",
        now_fn=lambda: NOW,
    )
    with TestClient(app) as client:
        reference = repo.get_incident(incident.incident_id)["incident_reference"]
        response = client.post(
            f"/v1/incidents/{reference}/evidence",
            headers=_remote_headers(),
            json={"operation_key": "op-1", "update_text": "detail"},
        )
        assert response.status_code == 201
        assert response.json()["created"] is True
    assert [item.assessment_version for item in repo.get_incident_assessments(incident.incident_id)] == [1]
