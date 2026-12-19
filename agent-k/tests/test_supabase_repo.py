"""Deterministic transport-level tests for ``SupabaseIncidentRepo``.

These tests close the gap that let a destructive submit-conflict preference ship
unnoticed: the rest of the Phase 3 suite exercises ``FakeIncidentRepo``, which
implements the *intended* rules, so it cannot detect the real adapter disagreeing
with them.

A minimal PostgREST simulator stands in for the network. It enforces the two
deployed uniqueness rules (the ``incidents`` partial unique index on
``idempotency_key`` and the ``incident_updates`` primary key) and, critically, it
honors the ``Prefer: resolution=...`` header exactly the way PostgREST does:

- ``ignore-duplicates`` -> ``ON CONFLICT DO NOTHING``: returns zero rows and
  leaves the stored row untouched.
- ``merge-duplicates``  -> ``ON CONFLICT DO UPDATE``: overwrites the stored row.

So a regression that reintroduces a merge on an authoritative write fails here
without needing live credentials.
"""

from datetime import datetime, timezone

import pytest

from agent_k_tools.contracts import (
    AppendUpdate,
    IncidentNotFoundError,
    SubmitReportInput,
)
from agent_k_tools.repo import SupabaseIncidentRepo

NOW = datetime(2026, 8, 1, tzinfo=timezone.utc)
DB_CREATED_AT = "2026-08-01T09:15:30.123456+00:00"
LATER_DB_CREATED_AT = "2026-08-01T11:45:00+00:00"
OWNER_A = "11111111-1111-4111-8111-111111111111"
OWNER_B = "22222222-2222-4222-8222-222222222222"


class _Response:
    def __init__(self, rows, status_code=200):
        self._rows = rows
        self.status_code = status_code

    def json(self):
        return self._rows

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"http {self.status_code}")


class FakePostgrest:
    """In-memory PostgREST stand-in that honors conflict-resolution preferences."""

    def __init__(self):
        self.incidents: list[dict] = []
        self.triage: list[dict] = []
        self.ai_reports: list[dict] = []
        self.updates: list[dict] = []
        self.calls: list[dict] = []
        self._reference = 0
        # When set, the next incidents GET reports "not found" so the production
        # code takes the lost-pre-read-race branch.
        self.hide_next_incident_read = False

    # -- helpers ------------------------------------------------------------

    @staticmethod
    def _resolution(headers):
        prefer = (headers or {}).get("Prefer", "")
        for part in prefer.split(","):
            part = part.strip()
            if part.startswith("resolution="):
                return part.split("=", 1)[1]
        return None

    @staticmethod
    def _eq(params, key):
        raw = (params or {}).get(key)
        if isinstance(raw, str) and raw.startswith("eq."):
            return raw[3:]
        return None

    @staticmethod
    def _lt(params, key):
        raw = (params or {}).get(key)
        if isinstance(raw, str) and raw.startswith("lt."):
            return raw[3:]
        return None

    def _next_reference(self):
        self._reference += 1
        return f"INC-2026-{self._reference:05d}"

    # -- transport ----------------------------------------------------------

    def get(self, url, *, params=None, headers=None, timeout=None):
        self.calls.append({"method": "GET", "url": url, "params": params})
        if url.endswith("/incidents"):
            if self.hide_next_incident_read:
                self.hide_next_incident_read = False
                return _Response([])
            rows = self.incidents
            for column in ("idempotency_key", "id", "incident_reference", "reporter_id"):
                wanted = self._eq(params, column)
                if wanted is not None:
                    rows = [r for r in rows if str(r.get(column)) == wanted]
            return _Response([dict(r) for r in rows[:1]])
        if url.endswith("/incident_updates"):
            rows = self.updates
            wanted = self._eq(params, "id")
            if wanted is not None:
                rows = [r for r in rows if str(r.get("id")) == wanted]
            return _Response([dict(r) for r in rows[:1]])
        if url.endswith("/incident_triage_assessments"):
            rows = self.triage
            wanted = self._eq(params, "incident_id")
            if wanted is not None:
                rows = [r for r in rows if str(r.get("incident_id")) == wanted]
            current = self._eq(params, "is_current")
            if current is not None:
                rows = [
                    r
                    for r in rows
                    if str(r.get("is_current")).casefold() == current.casefold()
                ]
            order = (params or {}).get("order", "")
            if "assessment_version.desc" in order:
                rows = sorted(
                    rows, key=lambda r: r.get("assessment_version", 0), reverse=True
                )
            elif "assessment_version.asc" in order:
                rows = sorted(rows, key=lambda r: r.get("assessment_version", 0))
            limit = (params or {}).get("limit")
            if limit is not None:
                rows = rows[: int(limit)]
            return _Response([dict(r) for r in rows])
        raise AssertionError(f"unexpected GET {url}")

    def post(self, url, *, params=None, headers=None, json=None, timeout=None):
        resolution = self._resolution(headers)
        self.calls.append(
            {
                "method": "POST",
                "url": url,
                "params": params,
                "resolution": resolution,
                "payload": dict(json or {}),
            }
        )
        if url.endswith("/incidents"):
            return self._insert_incident(params, resolution, dict(json or {}))
        if url.endswith("/incident_triage_assessments"):
            row = {
                **dict(json or {}),
                "id": f"triage-{len(self.triage) + 1}",
                "created_at": DB_CREATED_AT,
            }
            self.triage.append(row)
            return _Response([dict(row)], status_code=201)
        if url.endswith("/incident_ai_reports"):
            incident_id = (json or {}).get("incident_id")
            existing = next((row for row in self.ai_reports if row.get("incident_id") == incident_id), None)
            if existing is not None and resolution == "merge-duplicates":
                existing.update(json or {})
                return _Response([dict(existing)], status_code=200)
            row = {**dict(json or {}), "id": f"ai-report-{len(self.ai_reports) + 1}"}
            self.ai_reports.append(row)
            return _Response([dict(row)], status_code=201)
        if url.endswith("/incident_updates"):
            return self._insert_update(params, resolution, dict(json or {}))
        raise AssertionError(f"unexpected POST {url}")

    def patch(self, url, *, params=None, headers=None, json=None, timeout=None):
        self.calls.append(
            {
                "method": "PATCH",
                "url": url,
                "params": params,
                "payload": dict(json or {}),
            }
        )
        if url.endswith("/incidents"):
            incident_id = self._eq(params, "id")
            required_status = self._eq(params, "status")
            for row in self.incidents:
                if str(row.get("id")) == incident_id and row.get("status") == required_status:
                    row.update(json or {})
            return _Response([], status_code=204)
        if url.endswith("/incident_triage_assessments"):
            incident_id = self._eq(params, "incident_id")
            version_lt = self._lt(params, "assessment_version")
            version_eq = self._eq(params, "assessment_version")
            current = self._eq(params, "is_current")
            for row in self.triage:
                same_incident = incident_id is None or str(row.get("incident_id")) == incident_id
                older = version_lt is None or int(row.get("assessment_version", 0)) < int(version_lt)
                same_version = version_eq is None or int(row.get("assessment_version", 0)) == int(version_eq)
                is_current_state = (
                    current is None
                    or str(row.get("is_current")).casefold() == current.casefold()
                )
                if same_incident and older and same_version and is_current_state:
                    row.update(json or {})
            return _Response([], status_code=204)
        raise AssertionError(f"unexpected PATCH {url}")

    def _insert_incident(self, params, resolution, payload):
        assert (params or {}).get("on_conflict") == "idempotency_key"
        key = payload.get("idempotency_key")
        clash = next(
            (r for r in self.incidents if key and r.get("idempotency_key") == key),
            None,
        )
        if clash is not None:
            if resolution == "merge-duplicates":
                clash.update(payload)
                return _Response([dict(clash)], status_code=200)
            if resolution == "ignore-duplicates":
                return _Response([], status_code=201)
            raise RuntimeError("http 409")
        row = {
            **payload,
            "id": f"incident-{len(self.incidents) + 1}",
            "incident_reference": self._next_reference(),
            "created_at": DB_CREATED_AT,
            "updated_at": None,
            "ai_status": "pending",
        }
        self.incidents.append(row)
        return _Response([dict(row)], status_code=201)

    def _insert_update(self, params, resolution, payload):
        assert (params or {}).get("on_conflict") == "id"
        clash = next(
            (r for r in self.updates if str(r.get("id")) == str(payload.get("id"))),
            None,
        )
        if clash is not None:
            if resolution == "merge-duplicates":
                clash.update(payload)
                return _Response([dict(clash)], status_code=200)
            if resolution == "ignore-duplicates":
                return _Response([], status_code=201)
            raise RuntimeError("http 409")
        row = {**payload, "created_at": DB_CREATED_AT}
        self.updates.append(row)
        return _Response([dict(row)], status_code=201)


@pytest.fixture
def transport():
    return FakePostgrest()


@pytest.fixture
def repo(transport):
    return SupabaseIncidentRepo(
        url="https://example.invalid",
        service_role_key="test-key-not-a-real-secret",
        httpx_client=transport,
    )


def test_initial_advisory_priority_has_admin_display_fields():
    assert SupabaseIncidentRepo._advisory_priority("normal_or_non_emergency") == (None, None, None)
    assert SupabaseIncidentRepo._advisory_priority("fire") == (None, None, None)


def make_input(
    *,
    key="key-001",
    reporter_id=OWNER_A,
    name="Juan Dela Cruz",
    age=34,
    description="Smoke visible near the market.",
    classification="fire",
    created_at=NOW,
    assessment=None,
    photo_observations=(),
):
    return SubmitReportInput(
        idempotency_key=key,
        conversation_id="conversation-1",
        report_scope_id="scope-1",
        reporter_id=reporter_id,
        reporter_name=name,
        reporter_age=age,
        reporter_phone="09171234567",
        description=description,
        latitude=14.039893481454596,
        longitude=123.10515171372732,
        location_address="Daet, Camarines Norte",
        media_urls=("media-1.jpg",),
        classification=classification,
        created_at=created_at,
        assessment=assessment,
        photo_observations=photo_observations,
    )


def make_append(
    *,
    incident_id,
    operation_key="op-001",
    owner_id=OWNER_A,
    update_type="attachment",
    text="Additional photo attached.",
    source="citizen",
    visible=True,
):
    return AppendUpdate(
        incident_id=incident_id,
        update_type=update_type,
        update_text=text,
        source=source,
        visible_to_reporter=visible,
        owner_id=owner_id,
        operation_key=operation_key,
        created_at=NOW,
    )


# -- submit: conflict semantics ---------------------------------------------


def test_submit_uses_non_destructive_conflict_resolution(repo, transport):
    repo.submit_incident(make_input())
    post = next(c for c in transport.calls if c["method"] == "POST")
    assert post["resolution"] == "ignore-duplicates", (
        "an authoritative submit must never use merge-duplicates: a conflicting "
        "insert would overwrite the accepted report"
    )
    assert post["params"]["on_conflict"] == "idempotency_key"


def test_submit_creates_one_incident_with_database_timestamp(repo, transport):
    result = repo.submit_incident(make_input())
    assert result.created is True
    assert len(transport.incidents) == 1
    assert transport.incidents[0]["reporter_id"] == OWNER_A
    assert result.accepted_at.isoformat() == DB_CREATED_AT


def test_completed_classification_promotes_intake_to_dispatcher_review(repo, transport):
    result = repo.submit_incident(make_input())

    row = transport.incidents[0]
    assert row["status"] == "pending"
    assert row["ai_status"] == "completed"
    assert transport.triage[0]["incident_id"] == result.incident_id
    assert transport.ai_reports[0]["summary"] == "The submitted photo appears consistent with a fire-related incident."
    assert transport.ai_reports[0]["model_metadata"]["resident_safe"] is True
    promotion = next(call for call in transport.calls if call["method"] == "PATCH")
    assert promotion["params"] == {
        "id": f"eq.{result.incident_id}",
        "status": "eq.ai_routing",
    }


def test_uncertain_classification_still_promotes_to_review(repo, transport):
    repo.submit_incident(make_input(classification=None))

    row = transport.incidents[0]
    assert row["status"] == "pending"
    assert row["ai_status"] == "completed"
    assert transport.triage == []
    assert "not provide enough visual information" in transport.ai_reports[0]["summary"]
    routing = [call for call in transport.calls if call["url"].endswith("/rpc/route_incident_intake")]
    assert len(routing) == 1
    # The resident's smoke description supports a reviewing agency even when
    # there is no classifier result. It still supplies no urgency or field team.
    assert routing[0]["payload"]["p_agency"] == "bfp"
    assert routing[0]["payload"]["p_basis"]["provisional_review"] is True
    assert routing[0]["payload"]["p_assessment_version"] is None


def test_uncertain_classification_retains_full_assessment(repo, transport):
    from agent_k_core.models import IncidentAssessment, ProviderProvenance

    uncertain = make_input(
        classification=None,
        key="key-002",
        assessment=IncidentAssessment(
            accepted=True,
            overview="Smoke visible but no clear flame or.",
            likely_incident_type=None,
            emergency_state="unclear_evidence",
            severity=2,
            urgency="soon",
            confidence="low",
            missing_information=("unconfirmed fire origin",),
            recommended_admin_actions=(
                "Dispatch the unit to confirm before escalating.",
            ),
            provider=ProviderProvenance(
                provider="assessment", model="mimo-v2.5-free"
            ),
        ),
    )
    repo.submit_incident(uncertain)

    row = transport.incidents[0]
    assert row["status"] == "pending"
    assert row["ai_status"] == "completed"
    assert len(transport.triage) == 1
    stored = transport.triage[0]
    assert stored["incident_type"] is None
    assert stored["assessment_version"] == 1
    assert stored["evidence"]["classification"] == "unknown"
    assert stored["evidence"]["emergency_state"] == "insufficient_information"
    assert (
        stored["evidence"]["agent_k_assessment"]["emergency_state"]
        == "unclear_evidence"
    )
    assert stored["evidence"]["agent_k_assessment"]["confidence"] == "low"


def test_assessment_conclusion_drives_triage_columns_over_classification(repo, transport):
    from agent_k_core.models import IncidentAssessment

    # The meta-signal classification says "road_crash" but the contextual pass
    # concluded "fire". Category is retained, but model severity and urgency
    # cannot fill dispatch columns without a sourced response-rule result.
    assessment = IncidentAssessment(
        accepted=True,
        overview="Visible flames climbing the market roof.",
        likely_incident_type="fire",
        emergency_state="visible_emergency",
        severity=4,
        urgency="urgent",
        confidence="high",
    )
    repo.submit_incident(
        make_input(classification="road_crash", key="key-fire", assessment=assessment)
    )
    stored = transport.triage[0]
    assert stored["incident_type"] == "fire"
    assert stored["severity"] is None
    assert stored["urgency"] is None
    assert stored["dispatch_priority"] is None
    assert stored["emergency_state"] == "possible_emergency"
    assert stored["evidence"]["classification"] == "fire"


def test_sourced_response_priority_persists_and_round_trips_for_unknown_type(repo, transport):
    from agent_k_core.models import IncidentAssessment
    from agent_k_core.response_requirements import evaluate_response_requirements
    from agent_k_workers.response_requirements import extract_response_facts
    sources = (("resident_evidence:chat:m1", "The rider is unconscious."),)
    response = evaluate_response_requirements(facts=extract_response_facts(sources),
        incident_type=None, media_ids=(), input_sources=sources, created_at=datetime.now(timezone.utc))
    assessment = IncidentAssessment(accepted=False, overview="Reported warning sign.",
        emergency_state="possible_emergency", severity=0, urgency="immediate", confidence="low",
        response_requirements=response)
    repo.submit_incident(make_input(classification=None, key="sourced-warning", assessment=assessment))
    stored = transport.triage[0]
    assert stored["incident_type"] is None
    assert stored["severity"] is None
    assert stored["urgency"] == "U1"
    assert stored["dispatch_priority"] == 5
    loaded = repo.get_incident_assessments(transport.incidents[0]["id"])
    assert loaded[-1].assessment.response_requirements == response
    assert transport.incidents[0]["status"] == "pending"


def test_assessment_conclusion_overrides_unknown_vision_signal(repo, transport):
    from agent_k_core.models import IncidentAssessment

    # No confident vision signal at all (classification None): the accepted
    # assessment that names a type still produces a typed advisory row instead
    # of routing a fabricated unknown incident.
    assessment = IncidentAssessment(
        accepted=True,
        overview="Visible floodwater covering the barangay road.",
        likely_incident_type="flood",
        emergency_state="possible_emergency",
        severity=3,
        urgency="soon",
        confidence="medium",
    )
    repo.submit_incident(make_input(classification=None, key="key-flood", assessment=assessment))
    stored = transport.triage[0]
    assert stored["incident_type"] == "flood"
    assert stored["severity"] is None
    assert stored["urgency"] is None
    assert stored["emergency_state"] == "possible_emergency"


def test_accepted_unknown_assessment_overrides_coarse_classifier(repo, transport):
    from agent_k_core.models import IncidentAssessment

    assessment = IncidentAssessment(
        accepted=True,
        overview="The pictured substance and injury cannot be verified from the photo.",
        likely_incident_type="unknown",
        emergency_state="unclear_evidence",
        severity=0,
        urgency="unknown",
        confidence="low",
        missing_information=("confirmation of an injury",),
    )
    repo.submit_incident(
        make_input(
            classification="medical_emergency",
            key="key-unknown-assessment",
            assessment=assessment,
        )
    )

    stored = transport.triage[0]
    assert stored["incident_type"] is None
    assert stored["severity"] is None
    assert stored["urgency"] is None
    assert stored["evidence"]["classification"] == "unknown"
    assert stored["evidence"]["emergency_state"] == "insufficient_information"
    assert transport.ai_reports[0]["raw_vlm_output"]["incident_type"] == "unknown"


def test_rejected_assessment_does_not_drive_triage_columns(repo, transport):
    from agent_k_core.models import IncidentAssessment

    # A rejected (unaccepted) assessment is not a conclusion: the fallback
    # classification can survive, but its category supplies no priority.
    assessment = IncidentAssessment(
        accepted=False,
        overview="Rejected reasoning output.",
        emergency_state="unclear_evidence",
        severity=2,
        urgency="unknown",
        confidence="low",
    )
    repo.submit_incident(make_input(classification="fire", key="key-rejected", assessment=assessment))
    stored = transport.triage[0]
    assert stored["incident_type"] == "fire"
    assert stored["severity"] is None
    assert stored["urgency"] is None


def test_siglip_fire_routes_to_bfp_when_contextual_analysis_fails(repo, transport):
    from agent_k_core.models import IncidentAssessment
    assessment = IncidentAssessment(accepted=False, overview="Contextual analysis unavailable.",
        emergency_state="unclear_evidence", severity=0, urgency="unknown", confidence="low")
    repo.submit_incident(make_input(classification="fire", key="siglip-routing-fallback", assessment=assessment))
    routing = [call for call in transport.calls if call["url"].endswith("/rpc/route_incident_intake")]
    assert len(routing) == 1
    payload = routing[0]["payload"]
    assert payload["p_agency"] == "bfp"
    assert payload["p_required_capabilities"] == []
    assert payload["p_assessment_version"] == 1
    assert payload["p_basis"]["review_evidence"][0]["source_id"] == "description"
    assert transport.triage[0]["urgency"] is None
    assert transport.triage[0]["dispatch_priority"] is None
    assert not transport.incidents[0].get("assigned_officer_ids")


def test_unclear_staged_altercation_routes_pnp_review_without_field_assignment(repo, transport):
    from agent_k_core.models import IncidentAssessment, VerificationFlag, VisionPhotoObservation
    from test_intake_routing import with_report
    assessment = IncidentAssessment(accepted=True, overview="The occurrence needs verification.",
        likely_incident_type="unknown", emergency_state="unclear_evidence", severity=0,
        urgency="unknown", confidence="medium", response_requirements=with_report('').response_requirements,
        verification_flags=(VerificationFlag(code="photo_may_show_staged_scene", message="Verify current occurrence."),))
    observation = VisionPhotoObservation(media_id="media-0", accepted=True,
        grounded_description="A young woman is extending her fist toward a young man who is leaning back against a brick wall.")
    result = repo.submit_incident(make_input(classification=None, description="Photo report with 1 photo and no written description.",
        assessment=assessment, photo_observations=(observation,)))
    routing = [call for call in transport.calls if call['url'].endswith('/rpc/route_incident_intake')]
    assert len(routing) == 1 and routing[0]['payload']['p_agency'] == 'pnp'
    basis = routing[0]['payload']['p_basis']
    assert basis['provisional_review'] and basis['review_routing_version'] == 'agency-review-2'
    assert basis['review_evidence'][0]['source_id'] == 'photo:media-0'
    stored = transport.triage[0]['evidence']['agent_k_assessment']
    assert stored['response_requirements']['priority'] == 'undetermined'
    assert stored['verification_flags'][0]['code'] == 'photo_may_show_staged_scene'
    assert not transport.incidents[0].get('assigned_station_id')
    assert not transport.incidents[0].get('assigned_officer_ids')
    assert result.incident_id


def test_late_assessment_cannot_route_using_a_newer_assessment_version(repo, transport):
    from agent_k_core.models import IncidentAssessment
    old = IncidentAssessment(accepted=True, overview="Earlier fire interpretation.", likely_incident_type="fire",
        emergency_state="unclear_evidence", severity=0, urgency="unknown", confidence="low")
    new = old.model_copy(update={'overview': 'Newer normal scene.', 'likely_incident_type': 'normal_or_non_emergency'})
    receipt = repo.submit_incident(make_input(assessment=new))
    transport.calls.clear()
    repo._route_intake(receipt.incident_id, old, 'fire')
    assert not any(call['url'].endswith('/rpc/route_incident_intake') for call in transport.calls)


def test_resident_follow_up_can_restore_missing_review_domain(repo, transport, monkeypatch):
    monkeypatch.setattr(repo, 'get_incident_content', lambda _: {
        'description': 'Photo report with 1 photo and no written description.',
        '_response_evidence': [{'source_id':'update-1','text':'May nagsusuntukan dito.'}],
    })
    repo.submit_incident(make_input(classification=None, description='Photo report with 1 photo and no written description.'))
    payload = next(call['payload'] for call in transport.calls if call['url'].endswith('/rpc/route_incident_intake'))
    assert payload['p_agency'] == 'pnp'
    assert payload['p_basis']['review_evidence'][0]['source_id'] == 'resident_evidence:update-1'


def test_submit_replay_returns_canonical_receipt_without_inserting(repo, transport):
    first = repo.submit_incident(make_input())
    second = repo.submit_incident(make_input())
    assert second.created is False
    assert second.incident_id == first.incident_id
    assert second.incident_reference == first.incident_reference
    assert second.accepted_at == first.accepted_at
    assert len(transport.incidents) == 1


def test_submit_replay_from_fresh_instance_is_idempotent(transport):
    first_repo = SupabaseIncidentRepo(
        url="https://example.invalid",
        service_role_key="test-key-not-a-real-secret",
        httpx_client=transport,
    )
    first = first_repo.submit_incident(make_input())
    restarted = SupabaseIncidentRepo(
        url="https://example.invalid",
        service_role_key="test-key-not-a-real-secret",
        httpx_client=transport,
    )
    replay = restarted.submit_incident(make_input())
    assert replay.created is False
    assert replay.incident_id == first.incident_id
    assert replay.accepted_at == first.accepted_at
    assert len(transport.incidents) == 1


def test_submit_offline_sync_replay_with_later_timestamp_is_accepted(repo, transport):
    first = repo.submit_incident(make_input())
    later = repo.submit_incident(make_input(created_at=datetime(2026, 8, 2, tzinfo=timezone.utc)))
    assert later.created is False
    assert later.incident_id == first.incident_id
    assert later.accepted_at == first.accepted_at
    assert len(transport.incidents) == 1


def test_submit_cross_owner_reuse_of_key_is_rejected(repo, transport):
    repo.submit_incident(make_input(reporter_id=OWNER_A))
    with pytest.raises(RuntimeError, match="conflicts with an existing report"):
        repo.submit_incident(make_input(reporter_id=OWNER_B))
    assert transport.incidents[0]["reporter_id"] == OWNER_A
    assert len(transport.incidents) == 1


def test_submit_changed_content_reuse_of_key_is_rejected(repo, transport):
    repo.submit_incident(make_input())
    with pytest.raises(RuntimeError, match="conflicts with an existing report"):
        repo.submit_incident(make_input(description="A totally different report."))
    assert transport.incidents[0]["description"] == "Smoke visible near the market."


# -- submit: the lost pre-read race (the G1 regression) ----------------------


def test_lost_preread_race_cannot_reassign_owner_or_overwrite_content(repo, transport):
    """The decisive regression: the pre-read is a fast path, not the guarantee.

    With the pre-read forced to miss, the production insert must still refuse to
    overwrite. Under merge-duplicates this reassigned reporter_id and rewrote the
    resident's own description while reporting created=True.
    """
    repo.submit_incident(make_input(reporter_id=OWNER_A))
    transport.hide_next_incident_read = True
    with pytest.raises(RuntimeError, match="conflicts with an existing report"):
        repo.submit_incident(
            make_input(reporter_id=OWNER_B, name="Attacker", description="Tampered content.")
        )
    row = transport.incidents[0]
    assert row["reporter_id"] == OWNER_A
    assert row["reporter_name"] == "Juan Dela Cruz"
    assert row["description"] == "Smoke visible near the market."
    assert len(transport.incidents) == 1


def test_lost_preread_race_with_identical_report_returns_replay_receipt(repo, transport):
    """A genuine retry that loses the race still receives the canonical receipt."""
    first = repo.submit_incident(make_input())
    transport.hide_next_incident_read = True
    replay = repo.submit_incident(make_input())
    assert replay.created is False
    assert replay.incident_id == first.incident_id
    assert replay.accepted_at == first.accepted_at
    assert len(transport.incidents) == 1


# -- status lookup -----------------------------------------------------------


def test_status_lookup_always_filters_by_owner(repo, transport):
    created = repo.submit_incident(make_input())
    from agent_k_tools.contracts import StatusLookupInput

    found = repo.lookup_status(
        StatusLookupInput(incident_id=created.incident_id, owner_id=OWNER_A)
    )
    assert found is not None
    get_call = [c for c in transport.calls if c["method"] == "GET"][-1]
    assert get_call["params"]["reporter_id"] == f"eq.{OWNER_A}"

    missing = repo.lookup_status(
        StatusLookupInput(incident_id=created.incident_id, owner_id=OWNER_B)
    )
    assert missing is None


# -- append: conflict semantics ---------------------------------------------


def test_append_uses_non_destructive_conflict_resolution(repo, transport):
    created = repo.submit_incident(make_input())
    repo.append_update(make_append(incident_id=created.incident_id))
    post = [c for c in transport.calls if c["method"] == "POST"][-1]
    assert post["resolution"] == "ignore-duplicates"
    assert post["params"]["on_conflict"] == "id"


def test_append_creates_row_with_trusted_author_and_db_timestamp(repo, transport):
    created = repo.submit_incident(make_input())
    result = repo.append_update(make_append(incident_id=created.incident_id))
    assert result.created is True
    assert result.appended_at.isoformat() == DB_CREATED_AT
    assert transport.updates[0]["author_id"] == OWNER_A
    assert len(transport.updates) == 1


def test_append_replay_returns_same_id_and_timestamp(repo, transport):
    created = repo.submit_incident(make_input())
    first = repo.append_update(make_append(incident_id=created.incident_id))
    replay = repo.append_update(make_append(incident_id=created.incident_id))
    assert replay.created is False
    assert replay.update_id == first.update_id
    assert replay.appended_at == first.appended_at
    assert len(transport.updates) == 1


def test_append_distinct_operation_keys_create_distinct_rows(repo, transport):
    created = repo.submit_incident(make_input())
    first = repo.append_update(make_append(incident_id=created.incident_id, operation_key="op-1"))
    second = repo.append_update(make_append(incident_id=created.incident_id, operation_key="op-2"))
    assert first.update_id != second.update_id
    assert len(transport.updates) == 2


def test_append_same_key_on_different_incidents_does_not_alias(repo, transport):
    one = repo.submit_incident(make_input(key="key-a"))
    two = repo.submit_incident(make_input(key="key-b"))
    first = repo.append_update(make_append(incident_id=one.incident_id, operation_key="shared"))
    second = repo.append_update(make_append(incident_id=two.incident_id, operation_key="shared"))
    assert first.update_id != second.update_id
    assert len(transport.updates) == 2


def test_append_changed_payload_reuse_is_rejected_and_row_is_immutable(repo, transport):
    created = repo.submit_incident(make_input())
    repo.append_update(make_append(incident_id=created.incident_id))
    with pytest.raises(RuntimeError, match="operation key conflicts"):
        repo.append_update(
            make_append(
                incident_id=created.incident_id,
                update_type="correction",
                text="Tampered text.",
                source="agency",
                visible=False,
            )
        )
    row = transport.updates[0]
    assert row["update_type"] == "attachment"
    assert row["update_text"] == "Additional photo attached."
    assert row["source"] == "citizen"
    assert row["visible_to_reporter"] is True
    assert len(transport.updates) == 1


def test_append_wrong_owner_and_missing_incident_are_indistinguishable(repo):
    created = repo.submit_incident(make_input())
    with pytest.raises(IncidentNotFoundError) as wrong_owner:
        repo.append_update(make_append(incident_id=created.incident_id, owner_id=OWNER_B))
    with pytest.raises(IncidentNotFoundError) as missing:
        repo.append_update(make_append(incident_id="incident-does-not-exist"))
    assert type(wrong_owner.value) is type(missing.value)


def test_append_uses_append_only_post_after_intake_promotion(repo, transport):
    created = repo.submit_incident(make_input())
    repo.append_update(make_append(incident_id=created.incident_id))
    append_call = [call for call in transport.calls if call["url"].endswith("/incident_updates")][-1]
    assert append_call["method"] == "POST"


# -- derivation --------------------------------------------------------------


def test_derived_update_ids_stay_in_the_upper_positive_bigint_range(repo):
    created = repo.submit_incident(make_input())
    for index in range(8):
        result = repo.append_update(
            make_append(incident_id=created.incident_id, operation_key=f"op-{index}")
        )
        value = int(result.update_id)
        assert 1 << 62 <= value < (1 << 63) - 1


def test_update_id_hash_input_is_unambiguous():
    from agent_k_tools.repo import _update_id

    assert _update_id("a", "b\0c") != _update_id("a\0b", "c")


# -- admin re-analysis must not strand the coordinator's full assessment ------


def test_admin_reanalysis_preserves_full_assessment_as_current(repo, transport):
    """Stage 7 gap: the admin writer shares the versioned triage table.

    A coordinator full assessment is written as the current row. Admin
    re-analysis supersedes it with a thin advisory-only row; unless the new row
    carries the stored full assessment forward, the current retrieval returns
    ``assessment: null`` and the reasoning disappears from the UI.
    """
    from agent_k_api.admin_boundary import AdvisoryTriage, SupabaseAdminIncidentStore
    from agent_k_core.models import IncidentAssessment, ProviderProvenance

    repo.submit_incident(
        make_input(
            classification="fire",
            key="key-carried",
            assessment=IncidentAssessment(
                accepted=True,
                overview="Flames climbing the market roof.",
                likely_incident_type="fire",
                emergency_state="visible_emergency",
                severity=4,
                urgency="urgent",
                confidence="high",
                provider=ProviderProvenance(
                    provider="assessment", model="mimo-v2.5-free"
                ),
            ),
        )
    )
    assert transport.triage[0]["assessment_version"] == 1

    admin_store = SupabaseAdminIncidentStore(
        url="https://example.invalid",
        service_role_key="test-key-not-a-real-secret",
        httpx_client=transport,
    )
    created = admin_store.save_triage(
        AdvisoryTriage(
            incident_id="incident-1",
            assessment_version=1,
            incident_type="fire",
            emergency_state="confirmed_emergency",
            summary="Reanalysis summary.",
            created_at=NOW,
        )
    )
    assert created.assessment_version == 2

    current = admin_store.get_triage("incident-1")
    assert current.assessment_version == 2
    assert current.summary == "Reanalysis summary."

    assessments = repo.get_incident_assessments("incident-1")
    assert tuple(a.assessment_version for a in assessments) == (1, 2)
    current_row = next(a for a in assessments if a.is_current)
    assert current_row.assessment is not None, "admin re-analysis must not drop the full assessment"
    assert current_row.assessment.overview == "Flames climbing the market roof."
    assert current_row.assessment.likely_incident_type == "fire"


def test_admin_reanalysis_carries_photo_observations_forward(repo, transport):
    """Per-photo evidence follows the coordinator assessment through the admin thin write."""
    from agent_k_api.admin_boundary import AdvisoryTriage, SupabaseAdminIncidentStore
    from agent_k_core.models import (
        IncidentAssessment,
        VisionPhotoObservation,
    )

    repo.submit_incident(
        make_input(
            classification=None,
            key="key-photo-carry",
            assessment=IncidentAssessment(
                accepted=True,
                overview="A car pinned under a fallen tree.",
                likely_incident_type="geohazard_or_structural_damage",
                emergency_state="visible_emergency",
                severity=3,
                urgency="soon",
                confidence="medium",
            ),
            photo_observations=(
                VisionPhotoObservation(
                    media_id="photo-a", accepted=True, grounded_description="Tree on the car."
                ),
            ),
        )
    )
    admin_store = SupabaseAdminIncidentStore(
        url="https://example.invalid",
        service_role_key="test-key-not-a-real-secret",
        httpx_client=transport,
    )
    admin_store.save_triage(
        AdvisoryTriage(
            incident_id="incident-1",
            assessment_version=1,
            incident_type="geohazard_or_structural_damage",
            emergency_state="possible_emergency",
            summary="Re-led dispatch triage.",
            created_at=NOW,
        )
    )
    evergreen = repo.get_incident_assessments("incident-1")
    current_row = next(a for a in evergreen if a.is_current)
    assert current_row.photo_observations and current_row.photo_observations[0].media_id == "photo-a"


def test_admin_reanalysis_persists_fresh_fallback_assessment_as_current(repo, transport):
    """A fresh Gemini fallback must replace the old Mimo failure in the current row."""
    from agent_k_api.admin_boundary import AdvisoryTriage, SupabaseAdminIncidentStore
    from agent_k_core.models import IncidentAssessment, ProviderProvenance

    repo.submit_incident(
        make_input(
            classification=None,
            key="key-fresh-fallback",
            assessment=IncidentAssessment(
                accepted=False,
                overview="Old Mimo failure.",
                emergency_state="unclear_evidence",
                severity=0,
                urgency="unknown",
                confidence="low",
                provider=ProviderProvenance(provider="mimo", model="mimo-v2.5-free"),
            ),
        )
    )
    admin_store = SupabaseAdminIncidentStore(
        url="https://example.invalid",
        service_role_key="test-key-not-a-real-secret",
        httpx_client=transport,
    )
    fresh = IncidentAssessment(
        accepted=True,
        overview="Gemini confirms an active electrical fire.",
        likely_incident_type="fire",
        emergency_state="visible_emergency",
        severity=4,
        urgency="urgent",
        confidence="high",
        reasoning=(),
        provider=ProviderProvenance(provider="gemini", model="gemini-3.1-flash-lite"),
    )
    admin_store.save_triage(
        AdvisoryTriage(
            incident_id="incident-1",
            assessment_version=1,
            incident_type="fire",
            emergency_state="confirmed_emergency",
            summary="Fresh fallback triage.",
            created_at=NOW,
        ),
        assessment=fresh,
        photo_observations=(),
    )

    current = next(item for item in repo.get_incident_assessments("incident-1") if item.is_current)
    assert current.assessment is not None
    assert current.assessment.overview == "Gemini confirms an active electrical fire."
    assert current.assessment.provider.provider == "gemini"


def test_coordinator_reanalysis_duplicate_without_full_assessment_carries_forward(repo, transport):
    """A re-analysis without a fresh full assessment must not erase the stored one."""
    from agent_k_core.models import IncidentAssessment

    created = repo.submit_incident(
        make_input(
            classification="fire",
            key="key-dup",
            assessment=IncidentAssessment(
                accepted=True,
                overview="Overland water pooling in the barangay road.",
                likely_incident_type="flood",
                emergency_state="possible_emergency",
                severity=3,
                urgency="soon",
                confidence="medium",
            ),
        )
    )
    incident_id = created.incident_id
    repo._persist_triage_row(
        incident_id=incident_id,
        incident_type="flood",
        severity=3,
        urgency="U3",
        dispatch_priority=3,
        emergency_state="possible_emergency",
        classification="flood",
        assessment=None,
    )
    current_row = next(a for a in repo.get_incident_assessments(incident_id) if a.is_current)
    assert current_row.assessment is not None
    assert current_row.assessment.likely_incident_type == "flood"


def test_persist_reassessment_bumps_version_and_retires_prior(repo, transport):
    """A resident append triggers a new version via the shared advisory writer."""
    from agent_k_core.models import IncidentAssessment

    incident_id = repo.submit_incident(
        make_input(
            classification="fire",
            key="key-reassess-bump",
            assessment=IncidentAssessment(
                accepted=True,
                overview="Flames climbing the market roof.",
                likely_incident_type="fire",
                emergency_state="visible_emergency",
                severity=4,
                urgency="urgent",
                confidence="high",
            ),
        )
    ).incident_id
    repo.persist_reassessment(
        incident_id,
        classification="flood",
        assessment=IncidentAssessment(
            accepted=True,
            overview="Water pooling across the barangay road.",
            likely_incident_type="flood",
            emergency_state="possible_emergency",
            severity=3,
            urgency="soon",
            confidence="medium",
        ),
        created_at=NOW,
    )
    assessments = repo.get_incident_assessments(incident_id)
    assert tuple(a.assessment_version for a in assessments) == (1, 2)
    assert assessments[0].is_current is False
    assert assessments[1].is_current is True
    assert assessments[1].assessment.likely_incident_type == "flood"
