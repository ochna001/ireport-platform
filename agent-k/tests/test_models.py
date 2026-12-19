import pytest
from pydantic import ValidationError

from agent_k_core.models import (
    CoordinatorState,
    Fact,
    FactProvenance,
    IncidentTypeSignal,
    ProviderProvenance,
    Receipt,
    StartReport,
    VisionImageQuality,
    VisionPhotoObservation,
    VisionWorkerResult,
    WorkflowStatus,
)
from agent_k_core.transition import transition


def test_contracts_reject_unknown_fields():
    try:
        CoordinatorState(conversation_id="c", unexpected=True)
    except ValidationError:
        pass
    else:
        raise AssertionError("unknown fields must be rejected")


def test_submitted_requires_receipt():
    try:
        CoordinatorState(conversation_id="c", status=WorkflowStatus.SUBMITTED)
    except ValidationError:
        pass
    else:
        raise AssertionError("submitted state without receipt must be rejected")


def test_contracts_are_strict_and_reject_empty_identifiers(now):
    with pytest.raises(ValidationError):
        StartReport(
            event_id="",
            conversation_id="c",
            created_at=now,
            report_scope_id="scope",
            idempotency_key="key",
            operation_id="operation",
        )

    with pytest.raises(ValidationError):
        StartReport(
            event_id="event",
            conversation_id="c",
            created_at=now,
            report_scope_id=123,
            idempotency_key="key",
            operation_id="operation",
        )

    with pytest.raises(ValidationError):
        Receipt(incident_id="", reference="IR-1", accepted_at=now)


def test_generated_effect_contract_rejects_unexpected_worker_commands(now):
    from agent_k_core.models import EFFECT_ADAPTER

    with pytest.raises(ValidationError):
        EFFECT_ADAPTER.validate_python(
            {
                "kind": "submit_report",
                "effect_id": "effect",
                "conversation_id": "c",
                "report_scope_id": "scope",
                "operation_id": "operation",
                "expected_state": "submitting",
                "created_at": now,
                "idempotency_key": "key",
                "facts": [],
                "database_command": "INSERT INTO incidents ...",
            }
        )


def test_worker_result_contract_has_no_authoritative_command_fields(now):
    with pytest.raises(ValidationError):
        VisionWorkerResult(
            event_id="result",
            conversation_id="c",
            created_at=now,
            report_scope_id="scope",
            operation_id="operation",
            expected_state=WorkflowStatus.ANALYZING,
            submit_incident=True,
        )


def test_vision_event_retains_typed_advisory_photo_evidence_after_scope_validation(now):
    initial = CoordinatorState(conversation_id="c")
    started = transition(
        initial,
        StartReport(
            event_id="start",
            conversation_id="c",
            created_at=now,
            report_scope_id="scope",
            idempotency_key="key",
            operation_id="analyze",
            media_ids=("media-1",),
        ),
    ).state
    candidate = Fact(
        key="observed_hazard",
        value="smoke beside a vehicle",
        source_type="vision_worker",
        source_id="media-1",
        confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
    )
    result = transition(
        started,
        VisionWorkerResult(
            event_id="vision",
            conversation_id="c",
            created_at=now,
            report_scope_id="scope",
            operation_id="analyze",
            expected_state=WorkflowStatus.ANALYZING,
            candidate_facts=(candidate,),
            photo_observations=(
                VisionPhotoObservation(
                    media_id="media-1",
                    accepted=True,
                    grounded_description="Smoke is visible beside a vehicle.",
                    candidate_facts=(candidate,),
                    incident_type_signals=(
                        IncidentTypeSignal(
                            incident_type="road_crash",
                            confidence=0.82,
                            source="gemini",
                        ),
                    ),
                    image_quality=VisionImageQuality.CLEAR,
                    provider=ProviderProvenance(provider="gemini", model="test-model"),
                ),
            ),
            incident_type_signals=(
                IncidentTypeSignal(incident_type="road_crash", confidence=0.82, source="gemini"),
            ),
            image_quality=VisionImageQuality.CLEAR,
            resident_reply="I found a possible road crash.",
            provider_provenance=(ProviderProvenance(provider="gemini", model="test-model"),),
        ),
    )

    assert result.ignored is False
    assert result.state.facts[-1].confirmation_state == FactProvenance.CANDIDATE_OBSERVATION
    assert result.state.vision_advisory is not None
    assert result.state.vision_advisory.photo_observations[0].media_id == "media-1"
    assert result.state.vision_advisory.photo_observations[0].provider.provider == "gemini"
    assert result.state.vision_advisory.incident_type_signals[0].confidence == 0.82

    stale = transition(
        result.state,
        VisionWorkerResult(
            event_id="late-vision",
            conversation_id="c",
            created_at=now,
            report_scope_id="wrong-scope",
            operation_id="analyze",
            expected_state=WorkflowStatus.ANALYZING,
            resident_reply="This must not replace the accepted evidence.",
        ),
    )
    assert stale.ignored is True
    assert stale.reason == "wrong report scope"
    assert stale.state.vision_advisory == result.state.vision_advisory

    submitted = result.state.model_copy(
        update={
            "status": WorkflowStatus.SUBMITTED,
            "receipt": Receipt(incident_id="incident-1", reference="IR-1", accepted_at=now),
        }
    )
    fresh = transition(
        submitted,
        StartReport(
            event_id="fresh-start",
            conversation_id="c",
            created_at=now,
            report_scope_id="fresh-scope",
            idempotency_key="fresh-key",
            operation_id="fresh-analyze",
        ),
    )
    assert fresh.ignored is False
    assert fresh.state.vision_advisory is None
