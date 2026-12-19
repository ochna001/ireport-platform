"""Small in-memory effect runner and authoritative fake submission tool."""

from __future__ import annotations

from .models import (
    AnalyzeEvidence,
    AnswerGeneralQuestion,
    CoordinatorState,
    Effect,
    InterpretTurn,
    Receipt,
    SubmissionAccepted,
    SubmitReport,
)
from .stubs import StubReasoningWorker, StubVisionWorker


class InMemoryEffectRunner:
    """Execute only the three permitted Phase 1 effects.

    Submission receipts are cached by idempotency key, so replaying a submit effect
    returns the same authoritative incident rather than creating a duplicate.
    """

    def __init__(self) -> None:
        self.vision = StubVisionWorker()
        self.reasoning = StubReasoningWorker()
        self._receipts: dict[str, Receipt] = {}
        self.created_incident_count = 0

    def run(self, state: CoordinatorState, effect: Effect):
        if effect.conversation_id != state.conversation_id:
            raise PermissionError("effect conversation does not match current state")
        if effect.report_scope_id != state.report_scope_id:
            raise PermissionError("effect report scope does not match current state")
        if effect.expected_state != state.status:
            raise PermissionError("effect is not permitted in the current state")
        if isinstance(effect, (AnalyzeEvidence, SubmitReport, InterpretTurn)):
            operation = state.active_operation
            if operation is None or operation.operation_id != effect.operation_id:
                raise PermissionError("effect operation is no longer active")
            if operation.cancelled or operation.expected_state != state.status:
                raise PermissionError("effect operation is not permitted in the current state")
        if isinstance(effect, AnswerGeneralQuestion):
            if effect.operation_id not in state.pending_help_operation_ids:
                raise PermissionError("help operation is no longer pending")
        if isinstance(effect, AnalyzeEvidence):
            return self.vision.run(effect)
        if isinstance(effect, AnswerGeneralQuestion):
            return self.reasoning.run(effect)
        if isinstance(effect, InterpretTurn):
            interpreted = self.reasoning.run_interpret(effect)
            return interpreted.model_copy(
                update={"resident_text": effect.text, "media_ids": effect.media_ids}
            )
        if isinstance(effect, SubmitReport):
            if not state.resident_confirmed:
                raise PermissionError("submission requires explicit resident confirmation")
            if effect.idempotency_key != state.idempotency_key:
                raise PermissionError("effect idempotency key does not match current report")
            receipt = self._receipts.get(effect.idempotency_key)
            if receipt is None:
                self.created_incident_count += 1
                receipt = Receipt(
                    incident_id=f"incident-{self.created_incident_count:04d}",
                    reference=f"IR-{self.created_incident_count:06d}",
                    accepted_at=effect.created_at,
                )
                self._receipts[effect.idempotency_key] = receipt
            return SubmissionAccepted(
                event_id=f"{effect.effect_id}:accepted",
                conversation_id=effect.conversation_id,
                created_at=effect.created_at,
                report_scope_id=effect.report_scope_id,
                operation_id=effect.operation_id,
                expected_state=effect.expected_state,
                idempotency_key=effect.idempotency_key,
                receipt=receipt,
            )
        raise TypeError(f"unsupported effect: {type(effect).__name__}")
