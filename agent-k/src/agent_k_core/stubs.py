"""Deterministic model-free workers used by the Phase 1 demo and tests."""

from __future__ import annotations

from .models import (
    AnalyzeEvidence,
    AnswerGeneralQuestion,
    ConfidenceBand,
    Fact,
    FactProvenance,
    InterpretTurn,
    ReasoningWorkerResult,
    TurnInterpreted,
    VisionWorkerResult,
)


class StubVisionWorker:
    def run(self, effect: AnalyzeEvidence) -> VisionWorkerResult:
        has_fire_fixture = any("fire" in media_id.lower() for media_id in effect.media_ids)
        if has_fire_fixture:
            facts = (
                Fact(
                    key="observed_hazard",
                    value="visible flames and smoke",
                    source_type="vision_worker",
                    source_id=effect.media_ids[0],
                    confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
                    confidence_band=ConfidenceBand.HIGH,
                ),
            )
            return VisionWorkerResult(
                event_id=f"{effect.effect_id}:result",
                conversation_id=effect.conversation_id,
                created_at=effect.created_at,
                report_scope_id=effect.report_scope_id,
                operation_id=effect.operation_id,
                expected_state=effect.expected_state,
                candidate_facts=facts,
                classification="fire",
                recommended_agency="Fire service",
                missing_information="What is the exact location?",
                safety_guidance="Keep a safe distance and call emergency services if anyone is in immediate danger.",
            )
        return VisionWorkerResult(
            event_id=f"{effect.effect_id}:result",
            conversation_id=effect.conversation_id,
            created_at=effect.created_at,
            report_scope_id=effect.report_scope_id,
            operation_id=effect.operation_id,
            expected_state=effect.expected_state,
            classification="unknown",
            recommended_agency=None,
            missing_information="Please describe what happened and where it is.",
        )


class StubReasoningWorker:
    def run(self, effect: AnswerGeneralQuestion) -> ReasoningWorkerResult:
        return ReasoningWorkerResult(
            event_id=f"{effect.effect_id}:result",
            conversation_id=effect.conversation_id,
            created_at=effect.created_at,
            report_scope_id=effect.report_scope_id,
            operation_id=effect.operation_id,
            expected_state=effect.expected_state,
            response="You can review and correct the report before explicitly confirming submission.",
        )

    def run_interpret(self, effect: InterpretTurn) -> TurnInterpreted:
        """Deterministic model-free interpretation for the coordinator policy.

        The stub keys off plain words so the policy and the effect loop are
        testable without a provider. Explicit confirmation and cancel/new-report
        wording still resolve to intents the coordinator policy never lets the
        model act on directly.
        """
        text = (effect.text or "").strip()
        lowered = text.lower()
        if "cancel" in lowered:
            intent = "cancel"
        elif "i don't know" in lowered or "i do not know" in lowered or lowered in {"idk", "not sure"}:
            intent = "unsure"
        elif "new report" in lowered or "new incident" in lowered:
            intent = "new_report"
        elif any(word in lowered for word in ("correct", "wrong address", "wrong location", "change the location")):
            intent = "append_correction"
        elif any(word in lowered for word in ("update", "spreading", "worsening", "now trapped")):
            intent = "append_evidence"
        elif "send" in lowered or "confirm" in lowered or "submit" in lowered:
            intent = "confirm_send"
        elif "review" in lowered or "check my report" in lowered or lowered in {"ok", "okay", "sige"}:
            intent = "request_review"
        elif "?" in text or lowered in {
            "hello", "hi", "hey", "good morning", "good afternoon",
            "good evening", "kumusta", "kamusta", "thanks", "thank you",
        }:
            intent = "general_question"
        elif not text:
            intent = "unsure"
        else:
            intent = "report_detail"
        if intent in {"append_evidence", "append_correction", "status_lookup"}:
            target = "previous_report"
        elif intent == "new_report":
            target = "new_incident"
        elif intent == "general_question":
            target = "none"
        else:
            target = "active_draft"
        patches = ()
        if intent == "report_detail" and text:
            patches = (
                Fact(
                    key="description",
                    value=text,
                    source_type="resident_message",
                    source_id=effect.operation_id,
                    confirmation_state=FactProvenance.CANDIDATE_OBSERVATION,
                    confidence_band=ConfidenceBand.HIGH,
                ),
            )
        return TurnInterpreted(
            event_id=f"{effect.effect_id}:result",
            conversation_id=effect.conversation_id,
            created_at=effect.created_at,
            report_scope_id=effect.report_scope_id,
            operation_id=effect.operation_id,
            expected_state=effect.expected_state,
            intent=intent,
            target=target,
            fact_patches=patches,
            answer=f"Interpreted as {intent}.",
            clarification_question=None,
            safety_guidance=None,
            missing_facts=(),
        )
