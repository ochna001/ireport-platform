import pytest
from pydantic import ValidationError

from agent_k_core.models import (
    ConfirmSubmission,
    EditDraft,
    Receipt,
    RequestFinalConfirmation,
    SubmissionFailed,
    SubmitReport,
    WorkflowStatus,
)
from agent_k_core.transition import transition
from agent_k_api.runner import CoordinatorSession
from agent_k_tools.repo import FakeIncidentRepo
from test_resident_draft_edits import draft, fact as draft_fact
from test_phase4_runner import COMPLETE, _map


def fact(key, value, candidate=False):
    return draft_fact(key, value, candidate).model_copy(update={'source_type': 'resident_message'})


@pytest.mark.parametrize('description', ['may sunog', '  may sunog  ', 'a' * 4001])
def test_invalid_description_never_emits_submission(idle_state, now, description):
    state = draft(idle_state, now).model_copy(update={'facts': (fact('description', description),)})
    review = transition(state, RequestFinalConfirmation(event_id='review', conversation_id=state.conversation_id,
        report_scope_id='scope', created_at=now))
    assert review.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert '10' in review.state.help_response
    for status in (WorkflowStatus.FINAL_CONFIRMATION, WorkflowStatus.RECOVERABLE_ERROR):
        result = transition(state.model_copy(update={'status': status, 'resident_confirmed': True}),
            ConfirmSubmission(event_id='send', conversation_id=state.conversation_id, report_scope_id='scope',
                operation_id='submit', created_at=now, online=True))
        assert result.state.status == WorkflowStatus.READY_FOR_REVIEW
        assert not result.effects and result.state.receipt is None
        assert result.state.facts == state.facts


def test_failed_short_draft_can_be_edited_and_sent_once(idle_state, now):
    state = draft(idle_state, now).model_copy(update={'status': WorkflowStatus.RECOVERABLE_ERROR,
        'resident_confirmed': True, 'error_message': 'submission failed',
        'facts': COMPLETE + (fact('description', 'may sunog'),)})
    repo = FakeIncidentRepo()
    session = CoordinatorSession(conversation_id=state.conversation_id, owner_id='resident-1', repo=repo, restored_state=state)
    session.dispatch(EditDraft(event_id='edit', conversation_id=state.conversation_id, report_scope_id='scope',
        created_at=now, description='may sunog sa bahay', location_address='Daet market', latitude=14.11, longitude=122.95))
    assert session.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert session.state.error_message is None
    assert session.state.idempotency_key == 'key'
    session.dispatch(RequestFinalConfirmation(event_id='review', conversation_id=state.conversation_id,
        report_scope_id='scope', created_at=now))
    event = ConfirmSubmission(event_id='send', conversation_id=state.conversation_id, report_scope_id='scope',
        operation_id='submit', created_at=now, online=True)
    session.dispatch(event)
    assert session.state.status == WorkflowStatus.SUBMITTED
    receipt = session.state.receipt
    session.dispatch(event.model_copy(update={'event_id': 'double-send'}))
    assert session.state.receipt == receipt
    assert session.effect_results.count('submit_report') == 1


def test_latest_resident_description_wins_over_history_and_candidate(idle_state, now):
    candidate = fact('description', 'A sufficiently long candidate description', True)
    state = draft(idle_state, now).model_copy(update={'status': WorkflowStatus.FINAL_CONFIRMATION,
        'facts': (fact('description', 'A real resident description'), fact('description', 'short'), candidate)})
    result = transition(state, ConfirmSubmission(event_id='send', conversation_id=state.conversation_id,
        report_scope_id='scope', operation_id='op', created_at=now, online=False))
    assert result.state.status == WorkflowStatus.READY_FOR_REVIEW and not result.effects


@pytest.mark.parametrize('value', ['may sunog', '  may sunog  ', 'a' * 4001])
def test_tool_contract_rejects_short_or_long_description_before_repository(value):
    with pytest.raises(ValidationError):
        _map(*(f for f in COMPLETE if f.key != 'description'), fact('description', value))


@pytest.mark.parametrize('value', ['a' * 10, 'a' * 4000])
def test_tool_accepts_description_boundaries(value):
    assert _map(*(f for f in COMPLETE if f.key != 'description'), fact('description', value)).description == value


def test_submission_trims_the_same_outer_whitespace_as_the_editor():
    assert _map(*(f for f in COMPLETE if f.key != 'description'), fact('description', '  Smoke at the market  ')).description == 'Smoke at the market'


@pytest.mark.parametrize('key,value', [('reporter_age', '12'), ('reporter_age', '121'), ('reporter_age', '13.5'), ('reporter_name', 'A')])
def test_invalid_reporter_details_stop_review(idle_state, now, key, value):
    state = draft(idle_state, now).model_copy(update={'facts': COMPLETE + (fact(key, value),)})
    result = transition(state, RequestFinalConfirmation(event_id='review', conversation_id=state.conversation_id,
        report_scope_id='scope', created_at=now))
    assert result.state.status == WorkflowStatus.READY_FOR_REVIEW and result.state.help_response


@pytest.mark.parametrize('key,value', [('latitude', 'NaN'), ('longitude', '0'),
    ('media_urls', ','.join(f'https://example.org/{i}.jpg' for i in range(11)))])
def test_invalid_location_or_attachment_count_stops_before_write(idle_state, now, key, value):
    state = draft(idle_state, now).model_copy(update={'status': WorkflowStatus.FINAL_CONFIRMATION,
        'facts': tuple(f for f in COMPLETE if f.key != key) + (fact(key, value),)})
    result = transition(state, ConfirmSubmission(event_id='send', conversation_id=state.conversation_id,
        report_scope_id='scope', operation_id='op', created_at=now, online=True))
    assert result.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert result.state.help_response and not result.effects


def test_recoverable_error_confirm_submission_retries_and_emits_submit_report(idle_state, now):
    base = draft(idle_state, now).model_copy(update={
        'media_ids': (), 'facts': COMPLETE,
        'status': WorkflowStatus.FINAL_CONFIRMATION, 'resident_confirmed': True,
    })
    first_try = transition(base, ConfirmSubmission(event_id='send-1', conversation_id=base.conversation_id,
        report_scope_id='scope', operation_id='submit-1', created_at=now, online=True))
    assert first_try.state.status == WorkflowStatus.SUBMITTING
    failed = transition(first_try.state, SubmissionFailed(event_id='fail-1', conversation_id=base.conversation_id,
        report_scope_id='scope', operation_id='submit-1', expected_state=WorkflowStatus.SUBMITTING,
        created_at=now, message='submission failed')).state
    assert failed.status == WorkflowStatus.RECOVERABLE_ERROR
    assert failed.error_message == 'submission failed'

    retried = transition(failed, ConfirmSubmission(event_id='send-2', conversation_id=base.conversation_id,
        report_scope_id='scope', operation_id='submit-2', created_at=now, online=True))
    assert not retried.ignored
    assert retried.state.status == WorkflowStatus.SUBMITTING
    assert retried.state.error_message is None
    assert retried.state.idempotency_key == 'key'
    assert len(retried.effects) == 1 and isinstance(retried.effects[0], SubmitReport)
    assert retried.effects[0].idempotency_key == 'key'

    # Guards still hold in RECOVERABLE_ERROR: unreviewed media bounces to review,
    # and an already-receipted state is never resubmitted.
    unreviewed = failed.model_copy(update={'media_ids': ('photo-1',), 'submission_reviewed_media_ids': ()})
    bounced = transition(unreviewed, ConfirmSubmission(event_id='send-3', conversation_id=base.conversation_id,
        report_scope_id='scope', operation_id='submit-3', created_at=now, online=True))
    assert bounced.state.status == WorkflowStatus.READY_FOR_REVIEW and not bounced.effects

    already_receipted = failed.model_copy(update={
        'receipt': Receipt(incident_id='inc-1', reference='IR-000001', accepted_at=now),
    })
    blocked = transition(already_receipted, ConfirmSubmission(event_id='send-4', conversation_id=base.conversation_id,
        report_scope_id='scope', operation_id='submit-4', created_at=now, online=True))
    assert blocked.ignored and not blocked.effects


def test_recoverable_error_request_final_confirmation_and_session_retry(idle_state, now):
    class FlakyRepo(FakeIncidentRepo):
        def __init__(self):
            super().__init__()
            self.attempts = 0

        def submit_incident(self, input_):
            self.attempts += 1
            if self.attempts == 1:
                raise RuntimeError('transient failure')
            return super().submit_incident(input_)

    base = draft(idle_state, now).model_copy(update={
        'media_ids': (), 'facts': COMPLETE, 'status': WorkflowStatus.RECOVERABLE_ERROR,
        'error_message': 'submission failed',
    })
    reviewed = transition(base, RequestFinalConfirmation(event_id='review-retry',
        conversation_id=base.conversation_id, report_scope_id='scope', created_at=now))
    assert not reviewed.ignored
    assert reviewed.state.status == WorkflowStatus.FINAL_CONFIRMATION
    assert reviewed.state.error_message is None

    repo = FlakyRepo()
    session = CoordinatorSession(conversation_id=base.conversation_id, owner_id='resident-1',
        repo=repo, restored_state=reviewed.state)
    session.dispatch(ConfirmSubmission(event_id='send-1', conversation_id=base.conversation_id,
        report_scope_id='scope', operation_id='submit-1', created_at=now, online=True))
    assert session.state.status == WorkflowStatus.RECOVERABLE_ERROR
    session.dispatch(ConfirmSubmission(event_id='send-2', conversation_id=base.conversation_id,
        report_scope_id='scope', operation_id='submit-2', created_at=now, online=True))
    assert session.state.status == WorkflowStatus.SUBMITTED
    assert session.state.receipt is not None
    assert repo.attempts == 2
