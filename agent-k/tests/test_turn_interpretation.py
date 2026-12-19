"""Model-first resident turn interpretation and its deterministic policy.

The coordinator accepts a raw ``ResidentTurn``, interprets it with the reasoning
worker FIRST, and only then applies deterministic policy. These tests pin the
invariants that must hold regardless of what the model recommends:

- a general question never mutates report facts;
- the model can never confirm submission, create a scope, or cancel an operation;
- clarification answers move the report forward only when nothing is missing;
- a late or superseded interpretation result is rejected;
- the runner's effective-fact projection keeps the latest resident value
  (the delayed photo-only description replaces the synthetic placeholder).
"""

from agent_k_core.models import (
    ApplyCorrection,
    ClarificationAnswered,
    ConfidenceBand,
    Fact,
    FactProvenance,
    RequestFinalConfirmation,
    Receipt,
    ResidentTurn,
    TurnInterpreted,
    VisionWorkerResult,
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


def start(
    state,
    now,
    *,
    scope="scope-1",
    key="key-1",
    operation="analyze-1",
    media=("fire-1.jpg",),
    initial_facts=(),
):
    from agent_k_core.models import StartReport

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
            initial_facts=initial_facts,
        ),
    )


def ready_report(idle_state, now, *, initial_facts=()):
    runner = InMemoryEffectRunner()
    started = start(idle_state, now, initial_facts=initial_facts)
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


def resident_turn(state, now, text, operation="interpret-1", media_ids=()):
    return transition(
        state,
        ResidentTurn(
            event_id="turn-1",
            conversation_id=state.conversation_id,
            created_at=now,
            report_scope_id=state.report_scope_id,
            text=text,
            operation_id=operation,
            media_ids=media_ids,
        ),
    )


def interpreted(state, now, *, intent, target="active_draft", operation="interpret-1", patches=(), answer=None,
                clarification=None, missing=(), safety=None, resident_text=None):
    """Feed a hand-crafted interpretation through the full coordinator boundary.

    ``TurnInterpreted`` is only accepted while its interpretation operation is
    active, so the resident turn that opened the operation is dispatched first.
    """
    turn = transition(
        state,
        ResidentTurn(
            event_id="turn-1",
            conversation_id=state.conversation_id,
            created_at=now,
            report_scope_id=state.report_scope_id,
            operation_id=operation,
            text=" ",
        ),
    )
    if turn.ignored:
        return turn
    return transition(
        turn.state,
        TurnInterpreted(
            event_id="turn-1:result",
            conversation_id=state.conversation_id,
            created_at=now,
            report_scope_id=state.report_scope_id,
            operation_id=operation,
            expected_state=turn.state.status,
            intent=intent,
            target=target,
            resident_text=resident_text,
            fact_patches=patches,
            answer=answer,
            clarification_question=clarification,
            safety_guidance=safety,
            missing_facts=missing,
        ),
    )


def test_resident_turn_is_interpreted_before_policy(idle_state, now):
    runner, state = ready_report(idle_state, now)
    assert state.status == WorkflowStatus.READY_FOR_REVIEW

    turn = resident_turn(state, now, "ok, send it")
    assert turn.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert len(turn.effects) == 1
    assert turn.effects[0].kind == "interpret_turn"

    result = transition(turn.state, runner.run(turn.state, turn.effects[0]))
    assert "Tap Send" in (result.state.help_response or "")
    assert result.state.last_turn_intent == "confirm_send"
    assert result.state.last_turn_target == "active_draft"


def test_general_question_does_not_mutate_facts(idle_state, now):
    runner, state = ready_report(idle_state, now)
    before = state.facts

    turn = resident_turn(state, now, "what is your name?")
    result = transition(turn.state, runner.run(turn.state, turn.effects[0]))

    assert result.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert result.state.facts == before
    assert result.state.help_response == "Interpreted as general_question."


def test_follow_up_photo_reaches_interpretation_and_active_draft(idle_state, now):
    _, state = ready_report(idle_state, now)

    turn = resident_turn(
        state,
        now,
        "The resident attached additional photo evidence.",
        media_ids=("follow-up-1.jpg",),
    )

    assert turn.effects[0].media_ids == ("fire-1.jpg", "follow-up-1.jpg")
    # Media stays outside the active scope until the interpretation authorizes
    # the active-draft target.
    assert turn.state.media_ids == ("fire-1.jpg",)
    interpreted_turn = transition(
        turn.state,
        InMemoryEffectRunner().run(turn.state, turn.effects[0]),
    )
    assert interpreted_turn.state.media_ids == ("fire-1.jpg", "follow-up-1.jpg")


def test_follow_up_photo_does_not_mutate_submitted_original(idle_state, now):
    state = ready_report(idle_state, now)[1].model_copy(
        update={
            "status": WorkflowStatus.SUBMITTED,
            "receipt": Receipt(
                incident_id="incident-1", reference="IR-000001", accepted_at=now,
            ),
        }
    )
    before = state.media_ids

    turn = resident_turn(
        state,
        now,
        "The resident attached additional photo evidence.",
        media_ids=("follow-up-1.jpg",),
    )

    assert turn.effects[0].media_ids == ("fire-1.jpg", "follow-up-1.jpg")
    assert turn.state.media_ids == before


def complete_final_media_review(state, event):
    pending = transition(state, event)
    if not pending.effects:
        return pending
    result = InMemoryEffectRunner().run(pending.state, pending.effects[0])
    return transition(pending.state, result)


def test_model_cannot_confirm_submission(idle_state, now):
    # Even an explicit "send it" interpretation is only a recommendation. The
    # coordinator holds the report in review and defers to the typed Send control.
    state = ready_report(idle_state, now)[1]
    confirmation = complete_final_media_review(
        state,
        RequestFinalConfirmation(
            event_id="r", conversation_id="conversation-1", created_at=now, report_scope_id="scope-1"
        ),
    ).state
    result = interpreted(
        confirmation,
        now,
        intent="confirm_send",
        answer="I will submit this now.",
    )
    assert result.state.status == WorkflowStatus.FINAL_CONFIRMATION
    assert not result.state.resident_confirmed
    assert result.state.receipt is None
    assert "Tap Send" in (result.state.help_response or "")
    assert result.state.report_scope_id == "scope-1"


def test_model_cannot_create_new_report(idle_state, now):
    state = ready_report(idle_state, now)[1]
    result = interpreted(state, now, intent="new_report", answer="Starting a new one.")
    assert result.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert result.state.report_scope_id == "scope-1"
    assert result.state.idempotency_key == "key-1"


def test_model_cannot_cancel_a_report(idle_state, now):
    state = ready_report(idle_state, now)[1]
    result = interpreted(state, now, intent="cancel", answer="Cancelling.")
    assert result.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert result.state.active_operation is None


def test_request_review_moves_ready_to_final_confirmation(idle_state, now):
    state = ready_report(idle_state, now)[1]
    result = interpreted(state, now, intent="request_review")
    assert result.state.status == WorkflowStatus.FINAL_CONFIRMATION


def test_decline_review_returns_to_ready_for_review(idle_state, now):
    state = ready_report(idle_state, now)[1]
    confirmation = complete_final_media_review(
        state,
        RequestFinalConfirmation(
            event_id="r", conversation_id="conversation-1", created_at=now, report_scope_id="scope-1"
        ),
    ).state
    patch = Fact(
        key="description",
        value="Small fire, now out.",
        source_type="resident_message",
        source_id="scope-1",
        confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
    )
    result = interpreted(confirmation, now, intent="decline_review", patches=(patch,))
    assert result.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert any(f.value == "Small fire, now out." for f in result.state.facts)


def test_answer_clarification_stays_when_still_missing(idle_state, now):
    state = ready_report(idle_state, now)[1]
    needs = state.model_copy(
        update={
            "status": WorkflowStatus.NEEDS_CLARIFICATION,
            "clarification_question": "What is the exact location?",
        }
    )
    result = interpreted(
        needs,
        now,
        intent="answer_clarification",
        missing=("a nearby landmark",),
        clarification="What landmark is near the scene?",
    )
    assert result.state.status == WorkflowStatus.NEEDS_CLARIFICATION
    assert result.state.clarification_question == "What landmark is near the scene?"


def test_answer_clarification_completes_when_nothing_missing(idle_state, now):
    state = ready_report(idle_state, now)[1]
    needs = state.model_copy(
        update={
            "status": WorkflowStatus.NEEDS_CLARIFICATION,
            "clarification_question": "What is the exact location?",
        }
    )
    patch = Fact(
        key="description",
        value="Fire beside the market.",
        source_type="resident_message",
        source_id="scope-1",
        confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
    )
    result = interpreted(needs, now, intent="answer_clarification", patches=(patch,))
    assert result.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert any(f.value == "Fire beside the market." for f in result.state.facts)


def test_late_or_superseded_interpretation_is_rejected(idle_state, now):
    runner, state = ready_report(idle_state, now)
    turn = resident_turn(state, now, "ok send it")
    # Cancel the interpretation operation before its result arrives.
    from agent_k_core.models import CancelOperation

    cancelled = transition(
        turn.state,
        CancelOperation(
            event_id="cancel-interpret",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-1",
            operation_id="interpret-1",
        ),
    )
    late = interpreted(
        cancelled.state,
        now,
        intent="request_review",
        operation="interpret-1",
    )
    assert late.ignored
    assert late.state.status == WorkflowStatus.CANCELLED


def test_resident_turn_is_ignored_when_no_active_draft(idle_state, now):
    result = transition(
        idle_state,
        ResidentTurn(
            event_id="turn-1",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="scope-1",
            operation_id="interpret-1",
            text="hello",
        ),
    )
    assert result.ignored


def test_effective_fact_projection_keeps_latest_description():
    """The delayed written description must replace the synthetic photo one."""
    from agent_k_api.runner import _fact_value

    facts = (
        Fact(
            key="description",
            value="Photo report with 1 photo and no written description.",
            source_type="resident_message",
            source_id="scope-1",
            confirmation_state=FactProvenance.RESIDENT_REPORTED,
        ),
        Fact(
            key="description",
            value="Smoke coming from the market roof.",
            source_type="resident_message",
            source_id="scope-1",
            confirmation_state=FactProvenance.RESIDENT_REPORTED,
        ),
    )
    assert _fact_value(facts, "description") == "Smoke coming from the market roof."


def test_effective_fact_projection_prefers_resident_value_over_later_candidate():
    from agent_k_api.runner import _fact_value

    facts = (
        resident_fact("description", "Resident description"),
        Fact(
            key="description",
            value="Model hallucination",
            source_type="reasoning_worker",
            source_id="turn-1",
            confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
        ),
    )
    assert _fact_value(facts, "description") == "Resident description"


def test_clarification_corrections_keep_history(idle_state, now):
    state = ready_report(idle_state, now)[1].model_copy(
        update={"status": WorkflowStatus.NEEDS_CLARIFICATION}
    )
    first = transition(
        state,
        ClarificationAnswered(
            event_id="answer-1", conversation_id="conversation-1", created_at=now,
            report_scope_id="scope-1", fact=resident_fact("location", "First place"),
        ),
    ).state
    second = transition(
        first.model_copy(update={"status": WorkflowStatus.NEEDS_CLARIFICATION}),
        ClarificationAnswered(
            event_id="answer-2", conversation_id="conversation-1", created_at=now,
            report_scope_id="scope-1", fact=resident_fact("location", "Corrected place"),
        ),
    ).state
    assert [fact.value for fact in second.facts if fact.key == "location"] == [
        "Central Avenue", "First place", "Corrected place"
    ]


def test_danger_guidance_survives_before_interpretation_worker(idle_state, now):
    state = ready_report(idle_state, now)[1]
    turn = resident_turn(state, now, "Someone is trapped and not breathing")
    assert turn.state.safety_guidance is not None
    assert "Immediate danger" in turn.state.safety_guidance


def test_fixed_safety_guidance_covers_spreading_fire_variants(idle_state, now):
    state = ready_report(idle_state, now)[1]
    for text in ("The fire is spreading", "Flames are spreading", "There is an electric shock"):
        turn = resident_turn(state, now, text)
        assert "Immediate danger" in (turn.state.safety_guidance or "")


def test_plain_cancel_cannot_become_a_clarification_answer(idle_state, now):
    state = ready_report(idle_state, now)[1].model_copy(
        update={
            "status": WorkflowStatus.NEEDS_CLARIFICATION,
            "clarification_question": "Where did this happen?",
        }
    )
    turn = resident_turn(state, now, "Cancel")
    assert turn.state.status == WorkflowStatus.CANCELLED
    assert not turn.effects


def test_turn_target_keeps_cross_report_updates_from_mutating_draft(idle_state, now):
    state = ready_report(idle_state, now)[1]
    result = interpreted(
        state,
        now,
        intent="report_detail",
        patches=(Fact(
            key="description",
            value="A different incident",
            source_type="resident_message",
            source_id="turn-1",
            confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
        ),),
    )
    assert result.state.status == WorkflowStatus.READY_FOR_REVIEW

    wrong_target = transition(
        transition(
            state,
            ResidentTurn(
                event_id="turn-target",
                conversation_id=state.conversation_id,
                created_at=now,
                report_scope_id=state.report_scope_id,
                operation_id="target-op",
                text="A different incident",
            ),
        ).state,
        TurnInterpreted(
            event_id="turn-target:result",
            conversation_id=state.conversation_id,
            created_at=now,
            report_scope_id=state.report_scope_id,
            operation_id="target-op",
            expected_state=state.status,
            intent="report_detail",
            target="new_incident",
            media_ids=("new-photo",),
        ),
    )
    assert wrong_target.state.facts == state.facts
    assert "new-photo" not in wrong_target.state.media_ids
    assert "current report" in (wrong_target.state.help_response or "")


def test_additional_media_attaches_only_after_active_draft_target(idle_state, now):
    state = ready_report(idle_state, now)[1]
    pending = resident_turn(state, now, "Here is another photo", media_ids=("media-2",))
    result = transition(
        pending.state,
        TurnInterpreted(
            event_id="media-turn:result", conversation_id=state.conversation_id, created_at=now,
            report_scope_id=state.report_scope_id, operation_id="interpret-1",
            expected_state=state.status, intent="report_detail", target="active_draft",
            media_ids=("media-2",),
        ),
    )
    assert "media-2" not in state.media_ids
    assert "media-2" in result.state.media_ids


def test_ambiguous_target_requires_report_boundary_before_mutation(idle_state, now):
    state = ready_report(idle_state, now)[1]
    result = interpreted(
        state,
        now,
        intent="report_detail",
        target="ambiguous",
        patches=(Fact(
            key="description", value="different incident", source_type="reasoning_worker",
            source_id="turn-1", confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
        ),),
    )
    assert result.state.facts == state.facts
    assert "current report" in (result.state.help_response or "")


def test_settled_draft_has_explicit_cancel_event(idle_state, now):
    from agent_k_core.models import CancelDraft

    state = ready_report(idle_state, now)[1]
    result = transition(
        state,
        CancelDraft(
            event_id="cancel-draft", conversation_id="conversation-1", created_at=now,
            report_scope_id="scope-1",
        ),
    )
    assert result.state.status == WorkflowStatus.CANCELLED


def test_photo_only_placeholder_cannot_reach_final_confirmation(idle_state, now):
    from agent_k_core.models import StartReport

    started = transition(
        idle_state,
        StartReport(
            event_id="photo-start", conversation_id="conversation-1", created_at=now,
            report_scope_id="photo-scope", idempotency_key="photo-key",
            operation_id="photo-op", requires_resident_description=True,
        ),
    )
    ready = started.state.model_copy(update={"status": WorkflowStatus.READY_FOR_REVIEW})
    review = transition(
        ready,
        RequestFinalConfirmation(
            event_id="photo-review", conversation_id="conversation-1", created_at=now,
            report_scope_id="photo-scope",
        ),
    )
    assert review.ignored
    assert review.state.status == WorkflowStatus.READY_FOR_REVIEW


def test_photo_only_placeholder_is_immediately_reviewable_and_sendable(idle_state, now):
    from agent_k_core.models import StartReport

    started = transition(
        idle_state,
        StartReport(
            event_id="photo-ready-start", conversation_id="conversation-1", created_at=now,
            report_scope_id="photo-ready-scope", idempotency_key="photo-ready-key",
            operation_id="photo-ready-op", media_ids=("media-1",),
            initial_facts=(
                resident_fact("description", "Photo report with 1 photo and no written description."),
                resident_fact("latitude", "14.1"),
                resident_fact("longitude", "122.9"),
                resident_fact("location_address", "Central Avenue"),
            ),
            requires_resident_description=True,
        ),
    )
    analyzed = transition(
        started.state,
        VisionWorkerResult(
            event_id="photo-ready-result", conversation_id="conversation-1", created_at=now,
            report_scope_id="photo-ready-scope", operation_id="photo-ready-op",
            expected_state=WorkflowStatus.ANALYZING,
            missing_information="Please describe what happened and where it is.",
        ),
    )
    assert analyzed.state.status == WorkflowStatus.READY_FOR_REVIEW
    review = complete_final_media_review(
        analyzed.state,
        RequestFinalConfirmation(
            event_id="photo-ready-review", conversation_id="conversation-1", created_at=now,
            report_scope_id="photo-ready-scope",
        ),
    )
    assert review.state.status == WorkflowStatus.FINAL_CONFIRMATION


def test_initial_danger_guidance_does_not_depend_on_vision_worker(idle_state, now):
    from agent_k_core.models import StartReport

    started = transition(
        idle_state,
        StartReport(
            event_id="danger-start", conversation_id="conversation-1", created_at=now,
            report_scope_id="danger-scope", idempotency_key="danger-key",
            operation_id="danger-op",
            initial_facts=(resident_fact("description", "Someone is trapped and not breathing"),),
        ),
    )
    assert "Immediate danger" in (started.state.safety_guidance or "")
    analyzed = transition(
        started.state,
        InMemoryEffectRunner().run(started.state, started.effects[0]),
    )
    assert "Immediate danger" in (analyzed.state.safety_guidance or "")


def test_report_detail_reopens_final_confirmation(idle_state, now):
    state = ready_report(idle_state, now)[1]
    final = complete_final_media_review(
        state,
        RequestFinalConfirmation(
            event_id="review", conversation_id="conversation-1", created_at=now,
            report_scope_id="scope-1",
        ),
    ).state
    result = interpreted(
        final,
        now,
        intent="report_detail",
        patches=(Fact(
            key="description", value="Someone is trapped", source_type="resident_message",
            source_id="turn-1", confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
        ),),
    )
    assert result.state.status == WorkflowStatus.READY_FOR_REVIEW


def test_delayed_photo_text_replaces_placeholder_with_resident_provenance(idle_state, now):
    state = ready_report(idle_state, now)[1].model_copy(
        update={
            "requires_resident_description": True,
            "facts": ready_report(idle_state, now)[1].facts + (
                resident_fact("description", "Photo report with 1 photo and no written description."),
            ),
        }
    )
    pending = resident_turn(state, now, "Smoke coming from the market roof.")
    result = interpreted(
        pending.state,
        now,
        intent="report_detail",
        patches=(Fact(
            key="description", value="model candidate", source_type="reasoning_worker",
            source_id="turn-1", confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
        ),),
        resident_text="Smoke coming from the market roof.",
    )
    descriptions = [fact for fact in result.state.facts if fact.key == "description"]
    assert descriptions[-1].confirmation_state == FactProvenance.RESIDENT_REPORTED
    assert descriptions[-1].value == "Smoke coming from the market roof."


def test_location_followup_keeps_initial_incident_description(idle_state, now):
    from agent_k_api.runner import _fact_value

    _, state = ready_report(
        idle_state,
        now,
        initial_facts=(resident_fact("description", "may sunog"),),
    )
    assert _fact_value(state.facts, "description") == "may sunog"

    result = interpreted(
        state,
        now,
        intent="report_detail",
        patches=(
            Fact(
                key="description", value="sa may daet marker", source_type="reasoning_worker",
                source_id="turn-1", confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
            ),
            Fact(
                key="location_address", value="Daet marker", source_type="reasoning_worker",
                source_id="turn-1", confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
            ),
        ),
        resident_text="sa may daet marker",
    )

    assert _fact_value(result.state.facts, "description") == "may sunog"
    assert _fact_value(result.state.facts, "location_address") == "Daet marker"


def test_written_address_correction_preserves_incident_coordinates(idle_state, now):
    from agent_k_api.runner import _fact_value

    _, state = ready_report(
        idle_state,
        now,
        initial_facts=(
            resident_fact("latitude", "14.1"),
            resident_fact("longitude", "122.9"),
            resident_fact("location_address", "Old reverse-geocoded address"),
        ),
    )
    result = transition(
        state,
        ApplyCorrection(
            event_id="address-correction",
            conversation_id=state.conversation_id,
            created_at=now,
            report_scope_id=state.report_scope_id,
            fact=resident_fact("location_address_override", "Corrected written address"),
        ),
    )

    assert result.effects == ()
    assert _fact_value(result.state.facts, "latitude") == "14.1"
    assert _fact_value(result.state.facts, "longitude") == "122.9"
    assert _fact_value(result.state.facts, "location_address") == "Old reverse-geocoded address"
    assert _fact_value(result.state.facts, "location_address_override") == "Corrected written address"


def test_resident_location_correction_replaces_device_value_without_mutating_history(idle_state, now):
    from agent_k_api.runner import _fact_value

    base = ready_report(idle_state, now)[1]
    state = base.model_copy(update={
        "facts": base.facts + (
            Fact(
                key="location_address",
                value="Device geocode",
                source_type="device",
                source_id="scope-1",
                confirmation_state=FactProvenance.RESIDENT_CONFIRMED,
            ),
        ),
    })
    result = interpreted(
        state,
        now,
        intent="report_detail",
        patches=(Fact(
            key="location_address", value="Near the school", source_type="reasoning_worker",
            source_id="turn-1", confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
        ),),
        resident_text="The location is actually near the school.",
    )
    assert result.state.facts[-1].confirmation_state == FactProvenance.RESIDENT_REPORTED
    assert _fact_value(result.state.facts, "location_address") == "Near the school"


def test_resident_contradiction_clears_stale_fire_classification(idle_state, now):
    state = ready_report(idle_state, now)[1]
    assert state.classification == "fire"
    result = interpreted(
        state,
        now,
        intent="report_detail",
        patches=(Fact(
            key="description", value="cooking smoke", source_type="reasoning_worker",
            source_id="turn-1", confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
        ),),
        resident_text="That's cooking smoke, not a fire.",
    )
    assert result.state.classification is None
    assert result.state.recommended_agency is None


def test_submitted_turn_uses_post_submission_policy_without_mutating_original(idle_state, now):
    state = ready_report(idle_state, now)[1].model_copy(
        update={
            "status": WorkflowStatus.SUBMITTED,
            "receipt": Receipt(
                incident_id="incident-1", reference="IR-000001", accepted_at=now,
            ),
        }
    )
    before = state.facts
    result = interpreted(
        state,
        now,
        intent="append_evidence",
        target="previous_report",
        patches=(Fact(
            key="description", value="The fire is spreading", source_type="resident_message",
            source_id="turn-1", confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
        ),),
    )
    assert result.state.status == WorkflowStatus.SUBMITTED
    assert result.state.facts == before
    assert "Add evidence" in (result.state.help_response or "")


def test_submitted_append_requires_a_previous_report_target(idle_state, now):
    state = ready_report(idle_state, now)[1].model_copy(
        update={
            "status": WorkflowStatus.SUBMITTED,
            "receipt": Receipt(
                incident_id="incident-1", reference="IR-000001", accepted_at=now,
            ),
        }
    )
    result = interpreted(state, now, intent="append_evidence")
    assert result.state.facts == state.facts
    assert "earlier submitted report" in (result.state.help_response or "")
