from agent_k_core.models import (
    ApplyCorrection,
    CancelOperation,
    ClarificationAnswered,
    ConfidenceBand,
    ConfirmSubmission,
    ConnectivityRestored,
    CoordinatorState,
    Fact,
    FactProvenance,
    GeneralQuestion,
    RequestFinalConfirmation,
    ResidentTurn,
    StartReport,
    WorkflowStatus,
)
from agent_k_core.runner import InMemoryEffectRunner
from agent_k_core.transition import transition


def resident_fact(key, value):
    return Fact(
        key=key,
        value=value,
        source_type="resident",
        source_id="resident-1",
        confirmation_state=FactProvenance.RESIDENT_REPORTED,
        confidence_band=ConfidenceBand.HIGH,
    )


def start(state, now, *, scope="scope-1", key="key-1", operation="analyze-1", media=("fire-1.jpg",)):
    return transition(
        state,
        StartReport(
            event_id=f"start-{scope}",
            conversation_id=state.conversation_id,
            created_at=now,
            report_scope_id=scope,
            idempotency_key=key,
            operation_id=operation,
            media_ids=media,
        ),
    )


def ready_report(idle_state, now):
    runner = InMemoryEffectRunner()
    started = start(idle_state, now)
    analyzed = transition(started.state, runner.run(started.state, started.effects[0]))
    answered = transition(
        analyzed.state,
        ClarificationAnswered(
            event_id="answer-1",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-1",
            fact=resident_fact("location", "Central Avenue"),
        ),
    )
    return runner, answered.state


def review(runner, state, event):
    pending = transition(state, event)
    if not pending.effects:
        return pending
    return transition(pending.state, runner.run(pending.state, pending.effects[0]))


def test_complete_report_flow_with_correction_and_receipt(idle_state, now):
    runner, state = ready_report(idle_state, now)
    assert state.status == WorkflowStatus.READY_FOR_REVIEW
    assert state.safety_guidance

    corrected = transition(
        state,
        ApplyCorrection(
            event_id="correct-1",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-1",
            fact=resident_fact("location", "Central Avenue near the school"),
        ),
    )
    confirmation = review(
        runner, corrected.state,
        RequestFinalConfirmation(
            event_id="review-1",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-1",
        ),
    )
    submitting = transition(
        confirmation.state,
        ConfirmSubmission(
            event_id="confirm-1",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-1",
            operation_id="submit-1",
            online=True,
            accept_media_warning=True,
        ),
    )
    submitted = transition(submitting.state, runner.run(submitting.state, submitting.effects[0]))

    assert submitted.state.status == WorkflowStatus.SUBMITTED
    assert submitted.state.receipt.reference == "IR-000001"
    locations = [f.value for f in submitted.state.facts if f.key == "location"]
    assert locations == ["Central Avenue", "Central Avenue near the school"]


def test_new_report_is_isolated_after_submission(idle_state, now):
    runner, ready = ready_report(idle_state, now)
    confirm_page = review(runner, ready, RequestFinalConfirmation(event_id="r", conversation_id="conversation-1", created_at=now, report_scope_id="scope-1"))
    submitting = transition(confirm_page.state, ConfirmSubmission(event_id="c", conversation_id="conversation-1", created_at=now, report_scope_id="scope-1", operation_id="submit-1", online=True, accept_media_warning=True))
    submitted = transition(submitting.state, runner.run(submitting.state, submitting.effects[0]))

    second = start(submitted.state, now, scope="scope-2", key="key-2", operation="analyze-2", media=())
    assert second.state.report_scope_id == "scope-2"
    assert second.state.idempotency_key == "key-2"
    assert second.state.facts == ()
    assert second.state.media_ids == ()
    assert second.state.receipt is None


def test_cancellation_ignores_late_analysis(idle_state, now):
    runner = InMemoryEffectRunner()
    started = start(idle_state, now)
    late_result = runner.run(started.state, started.effects[0])
    cancelled = transition(started.state, CancelOperation(event_id="cancel-1", conversation_id="conversation-1", created_at=now, report_scope_id="scope-1", operation_id="analyze-1"))
    ignored = transition(cancelled.state, late_result)
    assert ignored.ignored
    assert ignored.reason == "cancelled operation"
    assert ignored.state.facts == ()


def test_general_question_does_not_modify_report_facts(idle_state, now):
    _, ready = ready_report(idle_state, now)
    original_facts = ready.facts
    question = transition(ready, GeneralQuestion(event_id="q-1", conversation_id="conversation-1", created_at=now, report_scope_id="scope-1", operation_id="help-1", question="Can I correct this first?"))
    assert question.state.facts == original_facts
    assert question.state.pending_help_operation_ids == frozenset({"help-1"})
    response = InMemoryEffectRunner().run(question.state, question.effects[0])
    answered = transition(question.state, response)
    assert answered.state.help_response
    assert answered.state.pending_help_operation_ids == frozenset()
    assert answered.state.facts == original_facts
    assert answered.state.status == WorkflowStatus.READY_FOR_REVIEW


def test_duplicate_submission_creates_one_incident(idle_state, now):
    runner, ready = ready_report(idle_state, now)
    final = review(runner, ready, RequestFinalConfirmation(event_id="r", conversation_id="conversation-1", created_at=now, report_scope_id="scope-1"))
    submitting = transition(final.state, ConfirmSubmission(event_id="c", conversation_id="conversation-1", created_at=now, report_scope_id="scope-1", operation_id="submit-1", online=True, accept_media_warning=True))
    first = runner.run(submitting.state, submitting.effects[0])
    replay = runner.run(submitting.state, submitting.effects[0])
    assert first.receipt == replay.receipt
    assert first.receipt.incident_id == replay.receipt.incident_id == "incident-0001"
    assert first.receipt.reference == replay.receipt.reference == "IR-000001"
    assert runner.created_incident_count == 1
    assert len(runner._receipts) == 1
    submitted = transition(submitting.state, first)
    duplicate_event = transition(submitted.state, replay)
    assert submitted.state.receipt == first.receipt
    assert duplicate_event.ignored
    assert duplicate_event.state == submitted.state


def test_offline_submission_restore_sync_and_accept(idle_state, now):
    runner, ready = ready_report(idle_state, now)
    final = review(runner, ready, RequestFinalConfirmation(event_id="r", conversation_id="conversation-1", created_at=now, report_scope_id="scope-1"))
    queued = transition(final.state, ConfirmSubmission(event_id="c", conversation_id="conversation-1", created_at=now, report_scope_id="scope-1", operation_id="local-1", online=False, accept_media_warning=True))
    assert queued.state.status == WorkflowStatus.QUEUED_LOCALLY
    assert queued.effects == ()

    restored = CoordinatorState.model_validate_json(queued.state.model_dump_json())
    syncing = transition(restored, ConnectivityRestored(event_id="online-1", conversation_id="conversation-1", created_at=now, report_scope_id="scope-1", operation_id="sync-1"))
    assert syncing.state.status == WorkflowStatus.SYNCING
    accepted = transition(syncing.state, runner.run(syncing.state, syncing.effects[0]))
    assert accepted.state.status == WorkflowStatus.SUBMITTED
    assert accepted.state.receipt.incident_id == "incident-0001"


def test_deferred_draft_stays_ready_without_analysis_and_accepts_edits(idle_state, now):
    started = transition(
        idle_state,
        StartReport(
            event_id="start-deferred",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-deferred",
            idempotency_key="key-deferred",
            operation_id="operation-deferred",
            media_ids=("photo-1",),
            initial_facts=(resident_fact("description", "Smoke near a vehicle"),),
            defer_analysis=True,
        ),
    )
    assert started.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert started.effects == ()

    edited = transition(
        started.state,
        ResidentTurn(
            event_id="edit-deferred",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-deferred",
            operation_id="operation-edit",
            text="Correction: smoke is coming from two vehicles.",
            media_ids=("photo-2",),
        ),
    )
    assert edited.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert edited.effects == ()
    assert edited.state.media_ids == ("photo-1", "photo-2")
    assert edited.state.facts[-1].value == "Smoke near a vehicle\nCorrection: smoke is coming from two vehicles."
    assert started.state.facts[-1].value == "Smoke near a vehicle"


def test_deferred_photo_only_edit_preserves_written_description(idle_state, now):
    started = transition(
        idle_state,
        StartReport(
            event_id="start-photo-edit",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-photo-edit",
            idempotency_key="key-photo-edit",
            operation_id="operation-photo-edit",
            initial_facts=(resident_fact("description", "Smoke near a vehicle"),),
            defer_analysis=True,
        ),
    )

    edited = transition(
        started.state,
        ResidentTurn(
            event_id="add-photo",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-photo-edit",
            operation_id="operation-add-photo",
            text="",
            media_ids=("photo-2",),
        ),
    )

    descriptions = [fact.value for fact in edited.state.facts if fact.key == "description"]
    assert descriptions == ["Smoke near a vehicle"]
    assert edited.state.media_ids == ("photo-2",)
    assert edited.effects == ()


def test_deferred_photo_only_edit_reopens_final_confirmation(idle_state, now):
    started = transition(
        idle_state,
        StartReport(
            event_id="start-final-photo-edit",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-final-photo-edit",
            idempotency_key="key-final-photo-edit",
            operation_id="operation-final-photo-edit",
            initial_facts=(resident_fact("description", "Smoke near a vehicle"),),
            defer_analysis=True,
        ),
    )
    final = transition(
        started.state,
        RequestFinalConfirmation(
            event_id="request-final-photo-edit",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-final-photo-edit",
        ),
    )
    assert final.state.status == WorkflowStatus.FINAL_CONFIRMATION

    edited = transition(
        final.state,
        ResidentTurn(
            event_id="add-final-photo",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-final-photo-edit",
            operation_id="operation-add-final-photo",
            media_ids=("photo-2",),
        ),
    )

    descriptions = [fact.value for fact in edited.state.facts if fact.key == "description"]
    assert edited.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert descriptions == ["Smoke near a vehicle"]
    assert edited.state.media_ids == ("photo-2",)
    assert edited.effects == ()
