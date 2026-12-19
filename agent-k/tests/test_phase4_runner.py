"""Phase 4 tests for the runner's fact-to-submission mapping.

``_facts_to_submit_input`` is the seam where resident-supplied coordinator facts
become an authoritative ``SubmitReportInput``. It is deliberately forgiving about
*shape* and deliberately unforgiving about *authority*:

- a missing key must degrade to NULL (the deployed in-province CHECK constraint
  then rejects the submission) rather than to an invented coordinate;
- media must survive whichever representation the client sent, because the
  aggregate ``media_urls`` fact and the per-image ``media_url:<id>`` facts exist
  for two different consumers;
- ``reporter_id`` must come only from the trusted server-derived owner, never
  from a fact, however the fact is spelled.
"""

from datetime import datetime, timezone

import pytest

from agent_k_api.runner import (
    _coordinate,
    _facts_to_submit_input,
    _failure_category,
    _media_urls_from_facts,
)
from agent_k_core.models import Fact, FactProvenance, SubmitReport, WorkflowStatus
from agent_k_tools.contracts import IncidentNotFoundError

NOW = datetime(2026, 8, 1, tzinfo=timezone.utc)


def _fact(key: str, value: str, *, confirmed: bool = False) -> Fact:
    return Fact(
        key=key,
        value=value,
        source_type="resident_device" if confirmed else "resident_message",
        source_id="scope-1",
        confirmation_state=(
            FactProvenance.RESIDENT_CONFIRMED
            if confirmed
            else FactProvenance.RESIDENT_REPORTED
        ),
    )


def _effect(*facts: Fact) -> SubmitReport:
    return SubmitReport(
        effect_id="effect-1",
        conversation_id="conversation-1",
        report_scope_id="scope-1",
        operation_id="operation-1",
        expected_state=WorkflowStatus.SUBMITTING,
        created_at=NOW,
        idempotency_key="key-001",
        facts=facts,
        classification="fire",
    )


def _map(*facts: Fact, media_ids: tuple[str, ...] = ()):
    return _facts_to_submit_input(
        effect=_effect(*facts),
        conversation_id="conversation-1",
        report_scope_id="scope-1",
        owner_id="resident-1",
        media_ids=media_ids,
    )


COMPLETE = (
    _fact("description", "Smoke rising from the market."),
    _fact("latitude", "14.1122", confirmed=True),
    _fact("longitude", "122.9550", confirmed=True),
    _fact("location_address", "Daet, Camarines Norte", confirmed=True),
    _fact("reporter_name", "Juan Dela Cruz", confirmed=True),
    _fact("reporter_age", "34", confirmed=True),
    _fact("reporter_phone", "09171234567", confirmed=True),
)


# --- 1. the complete client payload maps through unchanged -----------------


def test_complete_resident_payload_maps_without_placeholders():
    result = _map(*COMPLETE)
    assert result.description == "Smoke rising from the market."
    assert result.latitude == pytest.approx(14.1122)
    assert result.longitude == pytest.approx(122.9550)
    assert result.location_address == "Daet, Camarines Norte"
    assert result.reporter_name == "Juan Dela Cruz"
    assert result.reporter_age == 34
    assert result.reporter_phone == "09171234567"
    assert result.classification == "fire"
    assert result.idempotency_key == "key-001"
    assert result.created_at == NOW


def test_written_address_override_changes_address_without_changing_coordinates():
    result = _map(*COMPLETE, _fact("location_address_override", "Near the Daet marker"))

    assert result.latitude == pytest.approx(14.1122)
    assert result.longitude == pytest.approx(122.9550)
    assert result.location_address == "Near the Daet marker"


def test_later_candidate_cannot_replace_resident_submission_value():
    candidate = Fact(
        key="description",
        value="Model-invented description",
        source_type="reasoning_worker",
        source_id="turn-1",
        confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
    )
    result = _map(_fact("description", "Resident description"), candidate)
    assert result.description == "Resident description"


# --- 2. media: aggregate fact, per-media fallback, ordering ---------------


def test_aggregate_media_fact_is_authoritative():
    result = _map(
        *COMPLETE,
        _fact("media_url:m1", "https://example/a.jpg"),
        _fact("media_url:m2", "https://example/b.jpg"),
        _fact("media_urls", "https://example/a.jpg,https://example/b.jpg"),
    )
    assert result.media_urls == ("https://example/a.jpg", "https://example/b.jpg")


def test_two_image_aggregate_keeps_both_images():
    urls = _media_urls_from_facts(
        (_fact("media_urls", " https://example/a.jpg , https://example/b.jpg "),)
    )
    assert urls == ("https://example/a.jpg", "https://example/b.jpg")


def test_per_media_facts_are_used_when_the_aggregate_is_missing():
    # An older client, or a reconstructed offline entry, may carry only the
    # per-image facts. Persisting none of them would lose the evidence silently.
    result = _map(
        *COMPLETE,
        _fact("media_url:m1", "https://example/a.jpg"),
        _fact("media_url:m2", "https://example/b.jpg"),
        media_ids=("m1", "m2"),
    )
    assert result.media_urls == ("https://example/a.jpg", "https://example/b.jpg")


def test_fallback_follows_coordinator_media_order_not_fact_order():
    urls = _media_urls_from_facts(
        (
            _fact("media_url:m2", "https://example/b.jpg"),
            _fact("media_url:m1", "https://example/a.jpg"),
        ),
        ("m1", "m2"),
    )
    assert urls == ("https://example/a.jpg", "https://example/b.jpg")


def test_fallback_keeps_media_the_coordinator_did_not_list():
    # A media id absent from state must still be persisted rather than dropped:
    # the resident did attach it, and losing evidence is worse than odd ordering.
    urls = _media_urls_from_facts(
        (
            _fact("media_url:m1", "https://example/a.jpg"),
            _fact("media_url:mX", "https://example/x.jpg"),
        ),
        ("m1",),
    )
    assert urls == ("https://example/a.jpg", "https://example/x.jpg")


def test_repeated_url_is_persisted_once():
    urls = _media_urls_from_facts(
        (_fact("media_urls", "https://example/a.jpg,https://example/a.jpg"),)
    )
    assert urls == ("https://example/a.jpg",)


def test_text_only_report_has_no_media():
    assert _map(*COMPLETE).media_urls == ()
    assert _media_urls_from_facts(()) == ()


def test_empty_aggregate_falls_back_rather_than_persisting_nothing():
    urls = _media_urls_from_facts(
        (
            _fact("media_urls", " , "),
            _fact("media_url:m1", "https://example/a.jpg"),
        ),
        ("m1",),
    )
    assert urls == ("https://example/a.jpg",)


# --- 3. location is never invented ---------------------------------------


def test_missing_location_maps_to_null_so_the_database_rejects_it():
    result = _map(_fact("description", "Something happened."))
    assert result.latitude is None
    assert result.longitude is None
    assert result.location_address is None


@pytest.mark.parametrize("raw", ["", "  ", "not-a-number", "14,1122", "NaN", "inf"])
def test_unusable_coordinate_is_absent_rather_than_guessed(raw):
    assert _coordinate(raw, key="latitude") is None


def test_zero_and_negative_coordinates_are_preserved():
    # 0.0 is a real coordinate; a truthiness test would have dropped it, and the
    # in-province constraint — not this mapper — is what rejects it.
    assert _coordinate("0", key="latitude") == 0.0
    assert _coordinate("-14.1122", key="latitude") == pytest.approx(-14.1122)


def test_partial_location_is_passed_through_partially():
    result = _map(
        _fact("description", "Something happened."),
        _fact("latitude", "14.1122", confirmed=True),
    )
    assert result.latitude == pytest.approx(14.1122)
    assert result.longitude is None


# --- 4. owner identity cannot come from a fact ---------------------------


@pytest.mark.parametrize(
    "key", ["reporter_id", "owner_id", "user_id", "reporter_uid", "auth_uid"]
)
def test_no_fact_can_supply_the_owner(key):
    result = _map(*COMPLETE, _fact(key, "attacker-uuid"))
    assert result.reporter_id == "resident-1"


def test_owner_comes_from_the_trusted_argument_only():
    result = _facts_to_submit_input(
        effect=_effect(*COMPLETE),
        conversation_id="conversation-1",
        report_scope_id="scope-1",
        owner_id="resident-9",
    )
    assert result.reporter_id == "resident-9"


@pytest.mark.parametrize("key", ["status", "agency_type", "assigned_officer_id"])
def test_no_fact_can_supply_a_command_field(key):
    # The strict contract has no such field, so a fact named after a column is
    # simply not read. This pins that it is also not smuggled in some other way.
    result = _map(*COMPLETE, _fact(key, "rejected"))
    assert not hasattr(result, key)


# --- 5. failure categories reveal nothing -------------------------------


def test_failure_category_is_derived_from_type_not_message():
    secret = "https://db.example/rest/v1/incidents?apikey=SECRET"
    assert _failure_category(ValueError(secret)) == "invalid_report_data"
    assert _failure_category(RuntimeError(secret)) == "conflicting_or_unsafe_state"
    assert _failure_category(PermissionError(secret)) == "not_permitted"
    assert _failure_category(IncidentNotFoundError(secret)) == "target_missing"
    assert _failure_category(KeyboardInterrupt()) == "unexpected"


def test_failure_category_never_contains_payload_text():
    for exc in (
        ValueError("apikey=SECRET"),
        RuntimeError("reporter_phone 09171234567"),
        PermissionError("Bearer abc.def.ghi"),
    ):
        category = _failure_category(exc)
        assert "SECRET" not in category
        assert "0917" not in category
        assert "Bearer" not in category


def test_validation_failure_is_categorised_as_invalid_report_data():
    from pydantic import ValidationError

    from agent_k_tools.contracts import SubmitReportInput

    with pytest.raises(ValidationError) as caught:
        SubmitReportInput(
            idempotency_key="key-001",
            conversation_id="conversation-1",
            report_scope_id="scope-1",
            reporter_id="resident-1",
            reporter_name="Juan",
            reporter_age=34,
            description="",
            created_at=NOW,
        )
    assert _failure_category(caught.value) == "invalid_report_data"


# --- 6. the failing submission effect is diagnosable but not revealing ----


class _BoomRepo:
    """Repository whose failure message carries everything that must not leak."""

    SECRET_MESSAGE = (
        "PostgREST 400 https://db.example/rest/v1/incidents?apikey=SUPER_SECRET "
        "23514 in Camarines Norte 09171234567"
    )

    def submit_incident(self, input_):
        raise RuntimeError(self.SECRET_MESSAGE)

    def find_incident(self, *args, **kwargs):
        return None

    def append_update(self, *args, **kwargs):
        raise NotImplementedError


def _submitting_session(repo):
    from agent_k_api.runner import CoordinatorSession
    from agent_k_core.models import CoordinatorState, Operation

    session = CoordinatorSession(
        conversation_id="conversation-1", repo=repo, owner_id="resident-1"
    )
    state = CoordinatorState(
        conversation_id="conversation-1",
        status=WorkflowStatus.SUBMITTING,
        report_scope_id="scope-1",
        idempotency_key="key-001",
        resident_confirmed=True,
        media_ids=("m1", "m2"),
        active_operation=Operation(
            operation_id="operation-1", expected_state=WorkflowStatus.SUBMITTING
        ),
    )
    return session, state


def test_failed_submission_logs_type_and_category_only(caplog):
    session, state = _submitting_session(_BoomRepo())
    with caplog.at_level("WARNING", logger="agent_k_api"):
        event = session._execute(state, _effect(*COMPLETE))

    # The resident-facing copy is unchanged and generic.
    assert event.kind == "submission_failed"
    assert event.message == "submission failed"

    record = next(r for r in caplog.records if r.message == "submission effect failed")
    data = record.extra
    assert data["error_type"] == "RuntimeError"
    assert data["error_category"] == "conflicting_or_unsafe_state"
    # Correlation identifiers only — no payload, no message, no provider detail.
    assert set(data) == {
        "conversation_id",
        "report_scope_id",
        "operation_id",
        "error_type",
        "error_category",
    }
    rendered = str(data)
    for leak in ("SUPER_SECRET", "apikey", "rest/v1", "09171234567", "23514"):
        assert leak not in rendered


def test_the_session_hands_the_coordinator_media_order_to_the_mapper():
    """`state.media_ids` must reach the mapper, or the fallback loses its order."""
    captured = {}

    class _CapturingRepo(_BoomRepo):
        def submit_incident(self, input_):
            captured["media_urls"] = input_.media_urls
            raise RuntimeError("stop here")

    session, state = _submitting_session(_CapturingRepo())
    session._execute(
        state,
        _effect(
            *COMPLETE,
            _fact("media_url:m2", "https://example/b.jpg"),
            _fact("media_url:m1", "https://example/a.jpg"),
        ),
    )
    assert captured["media_urls"] == (
        "https://example/a.jpg",
        "https://example/b.jpg",
    )
