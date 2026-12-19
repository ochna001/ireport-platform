import pytest
from pydantic import ValidationError

from agent_k_core.models import (
    AnalyzeEvidence,
    AnswerGeneralQuestion,
    CancelOperation,
    ClarificationAnswered,
    ConfidenceBand,
    ConfirmSubmission,
    CoordinatorState,
    Fact,
    FactProvenance,
    GeneralQuestion,
    Operation,
    ReasoningWorkerResult,
    RequestFinalConfirmation,
    StartReport,
    SubmissionAccepted,
    SubmitReport,
    VisionWorkerResult,
    WorkflowStatus,
)
from agent_k_core.runner import InMemoryEffectRunner
from agent_k_core.transition import transition


def begin(state, now, scope="scope-1", key="key-1", operation="op-1"):
    return transition(state, StartReport(event_id="start", conversation_id="conversation-1", created_at=now, report_scope_id=scope, idempotency_key=key, operation_id=operation))


def test_workers_cannot_emit_authoritative_submission_effects(idle_state, now):
    result = begin(idle_state, now)
    worker_event = InMemoryEffectRunner().run(result.state, result.effects[0])
    assert isinstance(worker_event, VisionWorkerResult)
    assert not isinstance(worker_event, SubmitReport)
    assert {effect.kind for effect in result.effects} == {"analyze_evidence"}


def test_runner_rejects_effect_outside_permitted_state(idle_state, now):
    result = begin(idle_state, now)
    cancelled = transition(
        result.state,
        CancelOperation(
            event_id="cancel",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-1",
            operation_id="op-1",
        ),
    )
    with pytest.raises(PermissionError):
        InMemoryEffectRunner().run(cancelled.state, result.effects[0])


def test_new_reports_use_supplied_distinct_scope_and_key(idle_state, now):
    first = begin(idle_state, now, "scope-a", "key-a", "op-a")
    second_base = CoordinatorState(conversation_id="conversation-1", status=WorkflowStatus.CANCELLED)
    second = begin(second_base, now, "scope-b", "key-b", "op-b")
    assert first.state.report_scope_id != second.state.report_scope_id
    assert first.state.idempotency_key != second.state.idempotency_key


def test_general_question_does_not_create_report_facts(idle_state, now):
    active = begin(idle_state, now).state
    result = transition(active, GeneralQuestion(event_id="q", conversation_id="conversation-1", created_at=now, report_scope_id="scope-1", operation_id="help", question="What happens next?"))
    assert result.state.facts == active.facts


def test_forged_reasoning_result_without_pending_operation_is_ignored(idle_state, now):
    active = begin(idle_state, now).state
    forged = ReasoningWorkerResult(
        event_id="forged-help-result",
        conversation_id="conversation-1",
        created_at=now,
        report_scope_id="scope-1",
        operation_id="not-requested",
        expected_state=WorkflowStatus.ANALYZING,
        response="forged response",
    )
    ignored = transition(active, forged)
    assert ignored.ignored
    assert ignored.reason == "stale or superseded operation"
    assert ignored.state == active


def test_runner_rejects_forged_help_effect(idle_state, now):
    active = begin(idle_state, now).state
    effect = AnswerGeneralQuestion(
        effect_id="forged-help",
        conversation_id="conversation-1",
        report_scope_id="scope-1",
        operation_id="not-requested",
        expected_state=WorkflowStatus.ANALYZING,
        created_at=now,
        question="What happens next?",
    )
    with pytest.raises(PermissionError, match="no longer pending"):
        InMemoryEffectRunner().run(active, effect)


def test_submission_requires_explicit_confirmation(idle_state, now):
    started = begin(idle_state, now)
    analyzed = transition(
        started.state,
        InMemoryEffectRunner().run(started.state, started.effects[0]),
    )
    active = transition(
        analyzed.state,
        ClarificationAnswered(
            event_id="answer",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-1",
            fact=Fact(
                key="location",
                value="Central Avenue",
                source_type="resident",
                source_id="resident-1",
                confirmation_state=FactProvenance.RESIDENT_REPORTED,
            ),
        ),
    ).state
    premature = transition(active, ConfirmSubmission(event_id="submit", conversation_id="conversation-1", created_at=now, report_scope_id="scope-1", operation_id="submit-1", online=True))
    assert premature.ignored
    final = transition(active, RequestFinalConfirmation(event_id="review", conversation_id="conversation-1", created_at=now, report_scope_id="scope-1"))
    allowed = transition(final.state, ConfirmSubmission(event_id="submit", conversation_id="conversation-1", created_at=now, report_scope_id="scope-1", operation_id="submit-1", online=True))
    assert allowed.state.status == WorkflowStatus.SUBMITTING
    assert isinstance(allowed.effects[0], SubmitReport)


def test_stale_superseded_wrong_scope_and_wrong_state_results_are_ignored(idle_state, now):
    active = begin(idle_state, now, operation="current-op").state
    base = dict(event_id="result", conversation_id="conversation-1", created_at=now)
    stale = transition(active, VisionWorkerResult(**base, report_scope_id="scope-1", operation_id="old-op", expected_state=WorkflowStatus.ANALYZING))
    wrong_scope = transition(active, VisionWorkerResult(**base, report_scope_id="other-scope", operation_id="current-op", expected_state=WorkflowStatus.ANALYZING))
    wrong_state = transition(active, VisionWorkerResult(**base, report_scope_id="scope-1", operation_id="current-op", expected_state=WorkflowStatus.READY_FOR_REVIEW))
    assert stale.ignored and stale.reason == "stale or superseded operation"
    assert wrong_scope.ignored and wrong_scope.reason == "wrong report scope"
    assert wrong_state.ignored and wrong_state.reason == "unexpected state"
    assert stale.state == wrong_scope.state == wrong_state.state == active


def test_unknown_classification_has_no_agency(idle_state, now):
    started = begin(idle_state, now)
    result = transition(started.state, InMemoryEffectRunner().run(started.state, started.effects[0]))
    assert result.state.classification == "unknown"
    assert result.state.recommended_agency is None


def test_runner_rejects_forged_submit_effect_without_confirmation(idle_state, now):
    started = begin(idle_state, now)
    forged_state = started.state.model_copy(
        update={
            "status": WorkflowStatus.SUBMITTING,
            "active_operation": Operation(
                operation_id="submit-1",
                expected_state=WorkflowStatus.SUBMITTING,
            ),
        }
    )
    forged_effect = SubmitReport(
        effect_id="forged-submit",
        conversation_id="conversation-1",
        report_scope_id="scope-1",
        operation_id="submit-1",
        expected_state=WorkflowStatus.SUBMITTING,
        created_at=now,
        idempotency_key="key-1",
        facts=(),
    )
    with pytest.raises(PermissionError, match="explicit resident confirmation"):
        InMemoryEffectRunner().run(forged_state, forged_effect)


def test_runner_rejects_submit_effect_with_wrong_idempotency_key(idle_state, now):
    started = begin(idle_state, now)
    confirmed_state = started.state.model_copy(
        update={
            "status": WorkflowStatus.SUBMITTING,
            "resident_confirmed": True,
            "active_operation": Operation(
                operation_id="submit-1",
                expected_state=WorkflowStatus.SUBMITTING,
            ),
        }
    )
    wrong_key_effect = SubmitReport(
        effect_id="forged-submit",
        conversation_id="conversation-1",
        report_scope_id="scope-1",
        operation_id="submit-1",
        expected_state=WorkflowStatus.SUBMITTING,
        created_at=now,
        idempotency_key="different-key",
        facts=(),
    )
    with pytest.raises(PermissionError, match="idempotency key"):
        InMemoryEffectRunner().run(confirmed_state, wrong_key_effect)


def test_worker_cannot_promote_candidate_fact_authority(now):
    promoted = Fact(
        key="location",
        value="claimed location",
        source_type="vision_worker",
        source_id="media-1",
        confirmation_state=FactProvenance.RESIDENT_CONFIRMED,
        confidence_band=ConfidenceBand.HIGH,
    )
    with pytest.raises(ValidationError):
        VisionWorkerResult(
            event_id="worker-result",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-1",
            operation_id="op-1",
            expected_state=WorkflowStatus.ANALYZING,
            candidate_facts=(promoted,),
        )


def test_subsequent_report_must_use_fresh_identity(now):
    prior = CoordinatorState(
        conversation_id="conversation-1",
        status=WorkflowStatus.CANCELLED,
        report_scope_id="scope-1",
        idempotency_key="key-1",
    )
    same_scope = begin(prior, now, scope="scope-1", key="key-2", operation="op-2")
    same_key = begin(prior, now, scope="scope-2", key="key-1", operation="op-2")
    assert same_scope.ignored
    assert same_key.ignored
