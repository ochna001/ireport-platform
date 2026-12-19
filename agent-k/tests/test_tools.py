"""Phase 3 tests for the authoritative tools against the deterministic fake repo."""

from datetime import datetime, timezone

import pytest
from pydantic import ValidationError

from agent_k_core.models import Fact, FactProvenance, WorkflowStatus
from agent_k_tools import (
    FakeIncidentRepo,
    IncidentNotFoundError,
    append_correction,
    append_evidence,
    lookup_status,
    submit_report,
)
from agent_k_tools.contracts import SubmitReportInput
from agent_k_tools.repo import _parse_dt


@pytest.fixture
def now():
    return datetime(2026, 8, 1, tzinfo=timezone.utc)


@pytest.fixture
def repo():
    return FakeIncidentRepo()


def make_submit(repo, now, key="key-001", reporter_id="resident-1"):
    return submit_report(
        repo,
        SubmitReportInput(
            idempotency_key=key,
            conversation_id="conversation-1",
            report_scope_id="scope-1",
            reporter_id=reporter_id,
            reporter_name="Juan Dela Cruz",
            reporter_age=34,
            reporter_phone="09171234567",
            description="Smoke visible near the market.",
            latitude=14.5995,
            longitude=120.9842,
            location_address="Quezon City",
            media_urls=("media-1.jpg",),
            classification="fire",
            created_at=now,
        ),
    )


def test_submit_creates_exactly_one_incident_with_canonical_receipt(repo, now):
    result = make_submit(repo, now)
    assert result.created is True
    assert result.incident_id
    assert result.incident_reference == "INC-2026-00001"
    assert result.accepted_at == now
    assert repo.incident_count() == 1
    row = repo.get_incident(result.incident_id)
    assert row["status"] == "ai_routing"
    assert row["agency_type"] == "unknown"
    assert row["is_fast_report"] is True


def test_submit_replay_is_idempotent_and_returns_same_incident(repo, now):
    first = make_submit(repo, now, key="key-dup")
    second = make_submit(repo, now, key="key-dup")
    assert repo.incident_count() == 1
    assert second.created is False
    assert second.incident_id == first.incident_id
    assert second.incident_reference == first.incident_reference
    assert second.accepted_at == first.accepted_at


def test_submit_replay_with_same_key_but_wrong_owner_is_rejected(repo, now):
    make_submit(repo, now, key="key-owner-bound", reporter_id="resident-1")
    with pytest.raises(RuntimeError, match="submission operation conflicts"):
        make_submit(repo, now, key="key-owner-bound", reporter_id="resident-2")
    assert repo.incident_count() == 1


def test_submit_replay_with_changed_content_is_rejected_and_row_is_immutable(repo, now):
    first = make_submit(repo, now, key="key-content-bound")
    original = dict(repo.get_incident(first.incident_id))
    with pytest.raises(RuntimeError, match="submission operation conflicts"):
        submit_report(
            repo,
            SubmitReportInput(
                idempotency_key="key-content-bound",
                conversation_id="conversation-1",
                report_scope_id="scope-1",
                reporter_id="resident-1",
                reporter_name="Someone Else",
                reporter_age=41,
                description="A different report entirely.",
                created_at=now,
            ),
        )
    assert repo.incident_count() == 1
    assert repo.get_incident(first.incident_id) == original


def test_reference_number_increments_per_year(repo, now):
    first = make_submit(repo, now, key="key-2026")
    later = datetime(2027, 1, 1, tzinfo=timezone.utc)
    second = submit_report(
        repo,
        SubmitReportInput(
            idempotency_key="key-2027",
            conversation_id="conversation-1",
            report_scope_id="scope-2",
            reporter_id="resident-2",
            reporter_name="Maria Santos",
            reporter_age=28,
            description="Flooded street.",
            created_at=later,
        ),
    )
    assert first.incident_reference == "INC-2026-00001"
    assert second.incident_reference == "INC-2027-00001"


def test_lookup_status_returns_authoritative_status(repo, now):
    result = make_submit(repo, now)
    status = lookup_status(
        repo, incident_reference=result.incident_reference, owner_id="resident-1"
    )
    assert status is not None
    assert status.incident_id == result.incident_id
    assert status.status == "ai_routing"
    assert status.agency_type == "unknown"
    assert status.ai_status == "pending"


def test_lookup_status_unknown_reference_returns_none(repo, now):
    assert lookup_status(
        repo, incident_reference="INC-2099-99999", owner_id="resident-1"
    ) is None
    assert lookup_status(repo, incident_id="missing-id", owner_id="resident-1") is None


def test_lookup_status_requires_an_identifier(repo, now):
    with pytest.raises(ValidationError):
        lookup_status(repo, owner_id="resident-1")


def test_append_evidence_targets_existing_incident(repo, now):
    result = make_submit(repo, now)
    appended = append_evidence(
        repo,
        incident_id=result.incident_id,
        update_text="Added photo of the smoke column.",
        operation_key="op-evidence-1",
        owner_id="resident-1",
        created_at=now,
    )
    assert appended.incident_id == result.incident_id
    updates = repo.updates_for(result.incident_id)
    assert len(updates) == 1
    assert updates[0]["update_type"] == "attachment"
    assert updates[0]["visible_to_reporter"] is True
    assert repo.incident_count() == 1


def test_append_evidence_missing_incident_raises(repo, now):
    with pytest.raises(IncidentNotFoundError):
        append_evidence(
            repo,
            incident_id="missing-incident",
            update_text="should not persist",
            operation_key="op-evidence-missing",
            owner_id="resident-1",
            created_at=now,
        )
    assert repo.incident_count() == 0


def test_append_correction_is_append_only_and_never_creates(repo, now):
    result = make_submit(repo, now)
    appended = append_correction(
        repo,
        incident_id=result.incident_id,
        update_text="The location is actually Quezon City, not Manila.",
        operation_key="op-correction-1",
        owner_id="resident-1",
        created_at=now,
    )
    assert appended.incident_id == result.incident_id
    updates = repo.updates_for(result.incident_id)
    assert len(updates) == 1
    assert updates[0]["update_type"] == "correction"
    assert repo.incident_count() == 1


def test_submit_records_reporter_id(repo, now):
    result = make_submit(repo, now, reporter_id="resident-owner")
    assert repo.get_incident(result.incident_id)["reporter_id"] == "resident-owner"


def test_lookup_status_by_reference_filters_by_owner(repo, now):
    result = make_submit(repo, now, reporter_id="resident-owner")
    owned = lookup_status(
        repo,
        incident_reference=result.incident_reference,
        owner_id="resident-owner",
    )
    wrong_owner = lookup_status(
        repo,
        incident_reference=result.incident_reference,
        owner_id="different-resident",
    )
    missing = lookup_status(
        repo,
        incident_reference="INC-2099-99999",
        owner_id="different-resident",
    )
    assert owned is not None
    assert owned.incident_id == result.incident_id
    assert wrong_owner is None
    assert missing is None


def test_append_replay_with_same_operation_key_returns_same_update(repo, now):
    result = make_submit(repo, now)
    first = append_evidence(
        repo,
        incident_id=result.incident_id,
        update_text="Added photo of the smoke column.",
        operation_key="op-evidence-replay",
        owner_id="resident-1",
        created_at=now,
    )
    replay = append_evidence(
        repo,
        incident_id=result.incident_id,
        update_text="Added photo of the smoke column.",
        operation_key="op-evidence-replay",
        owner_id="resident-1",
        created_at=datetime(2026, 8, 2, tzinfo=timezone.utc),
    )
    assert first.created is True
    assert replay.created is False
    assert replay.update_id == first.update_id
    assert replay.appended_at == first.appended_at
    assert len(repo.updates_for(result.incident_id)) == 1


def test_append_different_operation_keys_append_distinct_rows(repo, now):
    result = make_submit(repo, now)
    first = append_correction(
        repo,
        incident_id=result.incident_id,
        update_text="First correction.",
        operation_key="op-correction-1",
        owner_id="resident-1",
        created_at=now,
    )
    second = append_correction(
        repo,
        incident_id=result.incident_id,
        update_text="Second correction.",
        operation_key="op-correction-2",
        owner_id="resident-1",
        created_at=now,
    )
    assert first.created is True
    assert second.created is True
    assert first.update_id != second.update_id
    assert len(repo.updates_for(result.incident_id)) == 2


def test_append_wrong_owner_is_indistinguishable_from_missing(repo, now):
    result = make_submit(repo, now, reporter_id="resident-owner")
    with pytest.raises(IncidentNotFoundError) as wrong_owner:
        append_correction(
            repo,
            incident_id=result.incident_id,
            update_text="Should not persist.",
            operation_key="op-wrong-owner",
            owner_id="different-resident",
            created_at=now,
        )
    with pytest.raises(IncidentNotFoundError) as missing:
        append_correction(
            repo,
            incident_id="missing-incident",
            update_text="Should not persist.",
            operation_key="op-missing",
            owner_id="different-resident",
            created_at=now,
        )
    assert type(wrong_owner.value) is type(missing.value)
    assert repo.updates_for(result.incident_id) == []


def test_same_operation_key_is_scoped_to_incident(repo, now):
    first_incident = make_submit(repo, now, key="key-first", reporter_id="resident-1")
    second_incident = make_submit(repo, now, key="key-second", reporter_id="resident-1")
    first = append_evidence(
        repo,
        incident_id=first_incident.incident_id,
        update_text="Evidence for the first incident.",
        operation_key="client-generated-operation",
        owner_id="resident-1",
        created_at=now,
    )
    second = append_evidence(
        repo,
        incident_id=second_incident.incident_id,
        update_text="Evidence for the second incident.",
        operation_key="client-generated-operation",
        owner_id="resident-1",
        created_at=now,
    )
    assert first.update_id != second.update_id
    assert len(repo.updates_for(first_incident.incident_id)) == 1
    assert len(repo.updates_for(second_incident.incident_id)) == 1


def test_replayed_operation_key_with_changed_payload_is_rejected(repo, now):
    result = make_submit(repo, now)
    append_evidence(
        repo,
        incident_id=result.incident_id,
        update_text="Original evidence.",
        operation_key="op-immutable",
        owner_id="resident-1",
        created_at=now,
    )
    with pytest.raises(RuntimeError, match="operation key conflicts"):
        append_evidence(
            repo,
            incident_id=result.incident_id,
            update_text="Changed evidence.",
            operation_key="op-immutable",
            owner_id="resident-1",
            created_at=now,
        )
    assert len(repo.updates_for(result.incident_id)) == 1


def test_tool_contract_rejects_unknown_command_fields(repo, now):
    with pytest.raises(ValidationError):
        submit_report(
            repo,
            SubmitReportInput(
                idempotency_key="key-001",
                conversation_id="conversation-1",
                report_scope_id="scope-1",
                reporter_id="resident-1",
                reporter_name="Juan",
                reporter_age=30,
                description="Something happened.",
                created_at=now,
                **{"status": "rejected", "assigned_officer_id": "hacker"},
            ),
        )
    assert repo.incident_count() == 0


@pytest.mark.parametrize("age", [0, 12, 121, 130])
def test_submit_contract_matches_deployed_age_constraint(now, age):
    with pytest.raises(ValidationError):
        SubmitReportInput(
            idempotency_key="key-age",
            conversation_id="conversation-1",
            report_scope_id="scope-1",
            reporter_id="resident-1",
            reporter_name="Juan",
            reporter_age=age,
            description="Synthetic verification.",
            created_at=now,
        )


def test_parse_dt_accepts_postgrest_formats_and_requires_timezone():
    for value in (
        "2026-08-01T01:02:03Z",
        "2026-08-01T01:02:03.123456+00:00",
        "2026-08-01 01:02:03+00:00",
    ):
        parsed = _parse_dt(value, required=True)
        assert parsed is not None
        assert parsed.tzinfo is not None
    assert _parse_dt(None) is None
    assert _parse_dt("malformed") is None
    assert _parse_dt("2026-08-01T01:02:03") is None
    with pytest.raises(RuntimeError, match="invalid authoritative timestamp"):
        _parse_dt("malformed", required=True)


def test_api_runner_rejects_forged_submit_effect(now):
    from agent_k_api.runner import CoordinatorSession
    from agent_k_core.models import CoordinatorState, SubmitReport

    repo = FakeIncidentRepo()
    session = CoordinatorSession(
        conversation_id="conversation-1", repo=repo, owner_id="resident-1"
    )
    state = CoordinatorState(
        conversation_id="conversation-1",
        status=WorkflowStatus.SUBMITTING,
        report_scope_id="scope-1",
        idempotency_key="key-001",
    )
    forged = SubmitReport(
        effect_id="forged-effect",
        conversation_id="conversation-1",
        report_scope_id="scope-1",
        operation_id="operation-1",
        expected_state=WorkflowStatus.SUBMITTING,
        created_at=now,
        idempotency_key="key-001",
        facts=(),
    )
    with pytest.raises(PermissionError, match="operation is no longer active"):
        session._execute(state, forged)
    assert repo.incident_count() == 0


def test_fact_keys_map_into_submit_input(now):
    from agent_k_api.runner import _facts_to_submit_input
    from agent_k_core.models import SubmitReport

    facts = (
        Fact(
            key="reporter_name",
            value="Juan",
            source_type="resident",
            source_id="resident_text",
            confirmation_state=FactProvenance.RESIDENT_REPORTED,
        ),
        Fact(
            key="description",
            value="Visible flames at the store.",
            source_type="resident",
            source_id="resident_text",
            confirmation_state=FactProvenance.RESIDENT_CONFIRMED,
        ),
    )
    effect = SubmitReport(
        effect_id="effect",
        conversation_id="conversation-1",
        report_scope_id="scope-1",
        operation_id="operation",
        expected_state=WorkflowStatus.SUBMITTING,
        created_at=now,
        idempotency_key="key-001",
        facts=facts,
        classification="fire",
    )
    result = _facts_to_submit_input(
        effect=effect,
        conversation_id="conversation-1",
        report_scope_id="scope-1",
        owner_id="resident-1",
    )
    assert result.reporter_id == "resident-1"
    assert result.reporter_name == "Juan"
    assert result.description == "Visible flames at the store."
    assert result.idempotency_key == "key-001"
    assert result.created_at == now
