"""Phase 2 worker adapter tests. Fake transports/backends only.

The default suite never makes network calls, needs credentials, a GPU, or a
downloaded model. Live provider tests live in ``test_live_workers.py`` behind
``@pytest.mark.live``.
"""

from __future__ import annotations

import json
import sys

import pytest
from pydantic import ValidationError

from agent_k_core.models import WorkflowStatus
from agent_k_workers import (
    GeminiVisionWorker,
    GeminiReasoningWorker,
    IncidentAssessmentRequest,
    IncidentTypeSignal,
    MediaReference,
    MimoReasoningWorker,
    ProviderTimeoutError,
    ProviderTransportError,
    ReasoningWorkerRequest,
    SigLIPMLPVisionWorker,
    VisionWorkerRequest,
    VisionWorkerResult,
    WorkerSettings,
    siglip_to_vision_result,
)
from agent_k_workers._transport import HttpResponse
from agent_k_workers.contracts import (
    IncidentTypeSignal,
    PhotoObservation,
    ProviderMetadata,
    ReasoningWorkerResult,
    UncertaintyReason,
    VisionWorkerResult,
    WorkerFact,
)
from agent_k_workers.normalize import to_phase1_reasoning_result, to_phase1_vision_result

# ---------------------------------------------------------------- helpers


def openai_completion(content: str) -> HttpResponse:
    return HttpResponse(
        status=200,
        text=json.dumps({"choices": [{"message": {"content": content}}]}),
    )


def gemini_completion(text: str) -> HttpResponse:
    return HttpResponse(
        status=200,
        text=json.dumps({"candidates": [{"content": {"parts": [{"text": text}]}}]}),
    )


class SequencePost:
    """Returns scripted responses/raises in order, recording calls."""

    def __init__(self, responses):
        self.responses = list(responses)
        self.calls: list[tuple] = []

    def __call__(self, url, payload, headers, timeout):
        self.calls.append((url, payload, headers, timeout))
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response


def test_gemini_primary_conversation_never_calls_mimo_even_with_legacy_key():
    post = SequencePost([gemini_completion(json.dumps(MIMO_OK))])
    worker = GeminiReasoningWorker(
        WorkerSettings(gemini_api_key="gemini-test", mimo_api_key="unused-legacy-key"),
        http_post=post,
    )
    result = worker.analyze(REASONING_REQUEST)
    assert result.accepted
    assert result.resident_reply == MIMO_OK["resident_reply"]
    assert result.provider.provider == "gemini"
    assert result.provider.notes == ()
    assert len(post.calls) == 1
    assert post.calls[0][0].startswith("https://generativelanguage.googleapis.com/")


def test_gemini_primary_assessment_uses_direct_gemini_endpoint():
    post = SequencePost([gemini_completion(json.dumps(ASSESSMENT_OK))])
    result = GeminiReasoningWorker(
        WorkerSettings(gemini_api_key="gemini-test"), http_post=post,
    ).assess(assessment_request())
    assert result.accepted
    assert result.likely_incident_type == "fire"
    assert result.provider.provider == "gemini"
    assert "fallback_from_mimo" not in result.provider.notes
    assert len(post.calls) == 1
    assert ":generateContent" in post.calls[0][0]


@pytest.mark.parametrize("assessment", [False, True])
def test_gemini_primary_failure_stays_gemini_and_does_not_try_mimo(assessment):
    post = SequencePost([HttpResponse(status=400, text="invalid request")])
    worker = GeminiReasoningWorker(
        WorkerSettings(gemini_api_key="gemini-test", mimo_api_key="unused"), http_post=post,
    )
    result = worker.assess(assessment_request()) if assessment else worker.analyze(REASONING_REQUEST)
    assert not result.accepted
    assert result.provider.provider == "gemini"
    assert len(post.calls) == 1


def test_real_ports_select_gemini_reasoning_without_mimo_credentials():
    from agent_k_api.workers_adapter import EvidenceRegistry, build_real_ports

    vision, reasoning = build_real_ports(registry=EvidenceRegistry(), settings=WorkerSettings(gemini_api_key="g"))
    assert isinstance(reasoning._worker, GeminiReasoningWorker)
    assert vision._reasoning is reasoning._worker


MIMO_OK = {
    "schema_version": "1.0",
    "intent": "report",
    "candidate_facts": [{"key": "hazard", "value": "smoke visible", "confidence_band": "medium"}],
    "missing_facts": ["exact location"],
    "summary": "A fire was reported at a street corner.",
    "clarification_suggestion": "Where exactly did this happen?",
    "resident_reply": "Salamat. Nasaan po ang eksaktong lugar?",
}

ASSESSMENT_OK = {
    "schema_version": "1.0",
    "accepted": True,
    "overview": "The photo evidence indicates an active fire.",
    "likely_incident_type": "fire",
    "recommended_agency": "bfp",
    "required_capabilities": ["fire_suppression"],
    "emergency_state": "possible_emergency",
    "severity": 3,
    "urgency": "urgent",
    "confidence": "high",
    "visible_hazards": ["flames", "smoke"],
    "reasoning": [
        {
            "conclusion": "Possible active fire",
            "evidence": ["photo evidence"],
            "explanation": "The image evidence shows visible flames and smoke.",
        }
    ],
}

REASONING_REQUEST = ReasoningWorkerRequest(
    conversation_id="conversation-1",
    report_scope_id="report-1",
    text="may sunog sa kanto ng tapat ng simbahan",
)

GEMINI_OK = {
    "schema_version": "1.0",
    "image_quality": "clear",
    "candidate_facts": [
        {
            "key": "observed_hazard",
            "value": "visible flames and smoke",
            "source_id": "media-1",
            "confidence_band": "high",
        }
    ],
    "incident_type_signals": [
        {"incident_type": "fire", "confidence": 0.9, "source": "gemini", "uncertain": False}
    ],
    "missing_facts": ["exact address"],
    "safety_flags": [{"flag": "flames", "severity": "warning", "guidance": "Keep a safe distance."}],
}

MEDIA_1 = MediaReference(media_id="media-1", media_path=r"C:\Projects\ireportAi-agentK-v1\README.md")
MEDIA_2 = MediaReference(media_id="media-2", media_path=r"C:\Projects\ireportAi-agentK-v1\README.md")


def vision_request(*media):
    return VisionWorkerRequest(
        conversation_id="conversation-1",
        report_scope_id="report-1",
        media=media or (MEDIA_1,),
        text="may sunog",
    )


def assessment_request():
    return IncidentAssessmentRequest(
        conversation_id="conversation-1",
        report_scope_id="report-1",
        text="may sunog sa kanto",
        evidence=VisionWorkerResult(
            accepted=True,
            candidate_facts=(
                WorkerFact(
                    key="observed_hazard",
                    value="visible flames and smoke",
                    source_id="media-1",
                    confidence_band="high",
                ),
            ),
            incident_type_signals=(
                IncidentTypeSignal(
                    incident_type="fire",
                    confidence=0.9,
                    source="siglip2",
                ),
            ),
            image_quality="clear",
            provider=ProviderMetadata(provider="gemini", model="gemini-3.1-flash-lite"),
        ),
    )


class FakeSigLIPBackend:
    def __init__(self, label: str, accepted: bool = True, confidence: float = 0.95, margin: float = 0.4, context_scores=None):
        self.label = label
        self.accepted = accepted
        self.confidence = confidence
        self.margin = margin
        self.calls = []
        self.context_scores = context_scores or {}

    def classify(self, image_path, image_bytes):
        self.calls.append((image_path, image_bytes))
        return {
            "label": self.label if self.accepted else None,
            "top_label": self.label,
            "confidence": self.confidence,
            "margin": self.margin,
            "accepted": self.accepted,
            "scores": {},
            "source": "siglip2_frozen_mlp_5th",
            "artifact_version": "siglip2_supervised_head_5th",
            "context_scores": self.context_scores,
            "context_artifact_version": "full_external_aux_v1",
            "requires_human_review": not self.accepted,
            "reason": None if self.accepted else "confidence_or_margin_below_threshold",
        }


ALL_SEVEN_CLASSES = [
    "fire",
    "flood",
    "geohazard_or_structural_damage",
    "medical_emergency",
    "normal_or_non_emergency",
    "obstruction_or_utility_hazard",
    "road_crash",
]


# 1. Valid Mimo response normalizes to the typed reasoning result.


def test_valid_mimo_response_normalizes_to_typed_result():
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key"),
        http_post=SequencePost([openai_completion(json.dumps(MIMO_OK))]),
    )
    result = worker.analyze(REASONING_REQUEST)

    assert isinstance(result, ReasoningWorkerResult)
    assert result.schema_version == "1.0"
    assert result.accepted is True
    assert result.intent == "report"
    assert result.candidate_facts[0].value == "smoke visible"
    assert result.candidate_facts[0].confidence_band == "medium"
    assert result.candidate_facts[0].provenance == "candidate_observation"
    # Ordinary missing details are advisory and do not block the report.
    assert result.missing_facts == ()
    assert result.resident_reply == "Salamat. Nasaan po ang eksaktong lugar?"
    assert result.provider.provider == "mimo"
    assert result.provider.model == "mimo-v2.5-free"


def test_invalid_combined_mimo_response_falls_back_to_complete_gemini_response():
    invalid = dict(MIMO_OK, clarification_suggestion="nature of the incident", resident_reply=None)
    post = SequencePost(
        [
            openai_completion(json.dumps(invalid)),
            gemini_completion(json.dumps(MIMO_OK)),
        ]
    )
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key", gemini_api_key="gemini-key"),
        http_post=post,
    )

    result = worker.analyze(REASONING_REQUEST)

    assert len(post.calls) == 2
    assert result.resident_reply == MIMO_OK["resident_reply"]
    assert result.provider.provider == "gemini"
    assert "fallback_from_mimo" in result.provider.notes


def test_mimo_contextual_assessment_falls_back_to_gemini_on_provider_error():
    post = SequencePost(
        [
            HttpResponse(status=400, text="invalid Mimo request"),
            gemini_completion(json.dumps(ASSESSMENT_OK)),
        ]
    )
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="mimo-key", gemini_api_key="gemini-key"),
        http_post=post,
    )

    result = worker.assess(assessment_request())

    assert len(post.calls) == 2
    assert result.accepted is True
    assert result.likely_incident_type == "fire"
    assert result.provider.provider == "gemini"
    assert result.provider.model == worker.settings.gemini_model
    assert "fallback_from_mimo" in result.provider.notes


def test_mimo_request_sends_browser_user_agent():
    post = SequencePost([openai_completion(json.dumps(MIMO_OK))])
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key"),
        http_post=post,
    )
    result = worker.analyze(REASONING_REQUEST)

    _, _, headers, _ = post.calls[0]
    ua = headers.get("User-Agent", "")
    assert ua.startswith("Mozilla/5.0 ")
    assert "Python-urllib" not in ua
    assert headers.get("Authorization") == "Bearer test-key"
    assert result.accepted is True
    assert "test-key" not in result.model_dump_json()


def test_mimo_request_payload_matches_settings():
    post = SequencePost([openai_completion(json.dumps(MIMO_OK))])
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key", mimo_model="mimo-v2.5-free"),
        http_post=post,
    )
    result = worker.analyze(REASONING_REQUEST)

    _, payload, _, _ = post.calls[0]
    assert payload["model"] == "mimo-v2.5-free"
    assert payload["max_tokens"] >= 4096
    assert [m["role"] for m in payload["messages"]] == ["system", "user"]
    assert REASONING_REQUEST.text in payload["messages"][1]["content"]
    assert result.accepted is True


# 2. Mimo malformed JSON becomes a typed validation failure / uncertain result.


def test_mimo_malformed_json_is_typed_uncertain():
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key"),
        http_post=SequencePost([openai_completion("this is not json at all")]),
    )
    result = worker.analyze(REASONING_REQUEST)

    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "malformed_json"
    assert result.candidate_facts == ()
    assert result.provider.provider == "mimo"


def test_mimo_code_fenced_json_is_parsed_safely():
    fenced = "Here is the analysis:\n```json\n" + json.dumps(MIMO_OK) + "\n```\nRegards."
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key"),
        http_post=SequencePost([openai_completion(fenced)]),
    )
    result = worker.analyze(REASONING_REQUEST)

    assert result.accepted is True
    assert result.intent == "report"
    assert result.candidate_facts[0].value == "smoke visible"


# 3. Mimo command-like output is rejected and never becomes an effect.


def test_mimo_command_like_output_is_rejected():
    command_payload = dict(MIMO_OK)
    command_payload["submit_incident"] = {"incident_id": "model-supplied-1"}

    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key"),
        http_post=SequencePost([openai_completion(json.dumps(command_payload))]),
    )
    result = worker.analyze(REASONING_REQUEST)

    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "command_like_output"
    serialized = result.model_dump_json()
    assert "model-supplied-1" not in serialized


def test_mimo_command_like_text_is_rejected():
    payload = dict(MIMO_OK)
    payload["resident_reply"] = "I will submit_report for you now."
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key"),
        http_post=SequencePost([openai_completion(json.dumps(payload))]),
    )
    result = worker.analyze(REASONING_REQUEST)
    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "command_like_output"


# 4. Mimo timeout/503 retries within the configured bound.


def test_mimo_timeout_retries_within_bound():
    responses = [ProviderTimeoutError("boom"), openai_completion(json.dumps(MIMO_OK))]
    post = SequencePost(responses)
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key", reasoning_max_retries=1),
        http_post=post,
    )
    result = worker.analyze(REASONING_REQUEST)

    assert len(post.calls) == 2
    assert result.accepted is True
    assert result.provider.retry_count == 1


def test_mimo_503_retries_within_bound():
    responses = [
        HttpResponse(status=503, text="temporarily unavailable"),
        openai_completion(json.dumps(MIMO_OK)),
    ]
    post = SequencePost(responses)
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key", reasoning_max_retries=1),
        http_post=post,
    )
    result = worker.analyze(REASONING_REQUEST)

    assert len(post.calls) == 2
    assert result.accepted is True
    assert result.provider.retry_count == 1


def test_mimo_connection_error_retries_within_bound():
    responses = [
        ProviderTransportError("connection refused"),
        openai_completion(json.dumps(MIMO_OK)),
    ]
    post = SequencePost(responses)
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key", reasoning_max_retries=1),
        http_post=post,
    )
    result = worker.analyze(REASONING_REQUEST)

    assert len(post.calls) == 2
    assert result.accepted is True
    assert result.provider.retry_count == 1


def test_mimo_connection_error_exhausted_is_uncertain():
    responses = [ProviderTransportError("refused"), ProviderTransportError("refused")]
    post = SequencePost(responses)
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key", reasoning_max_retries=1),
        http_post=post,
    )
    result = worker.analyze(REASONING_REQUEST)

    assert len(post.calls) == 2
    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "provider_error"


def test_mimo_exhausted_retries_become_uncertain():
    responses = [
        HttpResponse(status=503, text="a"),
        HttpResponse(status=503, text="b"),
        HttpResponse(status=503, text="c"),
    ]
    post = SequencePost(responses)
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key", reasoning_max_retries=2),
        http_post=post,
    )
    result = worker.analyze(REASONING_REQUEST)

    assert len(post.calls) == 3
    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "provider_error"


def test_mimo_retry_count_preserved_on_exhausted_failure():
    responses = [
        HttpResponse(status=503, text="a"),
        HttpResponse(status=503, text="b"),
    ]
    post = SequencePost(responses)
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key", reasoning_max_retries=1),
        http_post=post,
    )
    result = worker.analyze(REASONING_REQUEST)

    assert len(post.calls) == 2
    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "provider_error"
    assert result.provider.retry_count == 1


# 5. Mimo validation failure is not retried forever.


def test_mimo_validation_failure_not_retried():
    post = SequencePost([openai_completion("not json")])
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key", reasoning_max_retries=5),
        http_post=post,
    )
    result = worker.analyze(REASONING_REQUEST)

    assert len(post.calls) == 1
    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "malformed_json"


def test_mimo_client_4xx_not_retried():
    post = SequencePost([HttpResponse(status=400, text="bad request")])
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key", reasoning_max_retries=5),
        http_post=post,
    )
    result = worker.analyze(REASONING_REQUEST)

    assert len(post.calls) == 1
    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "provider_error"


# 6. Valid Gemini response normalizes grounded observations with media provenance.


def test_valid_gemini_normalizes_grounded_observations():
    worker = GeminiVisionWorker(
        WorkerSettings(gemini_api_key="test-key"),
        http_post=SequencePost([gemini_completion(json.dumps(GEMINI_OK))]),
    )
    result = worker.analyze(vision_request(MEDIA_1))

    assert isinstance(result, VisionWorkerResult)
    assert result.accepted is True
    assert result.image_quality == "clear"
    assert result.candidate_facts[0].source_id == "media-1"
    assert result.candidate_facts[0].provenance == "candidate_observation"
    assert result.incident_type_signals[0].incident_type == "fire"
    assert result.incident_type_signals[0].confidence == 0.9
    assert result.recommended_agency == "Fire service"
    assert result.missing_facts == ("exact address",)
    assert result.safety_flags[0].guidance == "Keep a safe distance."
    assert result.provider.provider == "gemini"


def test_gemini_normalizes_explicit_game_screen_as_non_emergency_not_unknown():
    payload = {
        "schema_version": "1.0",
        "image_quality": "clear",
        "candidate_facts": [
            {
                "key": "media_source",
                "value": "photo of video game gameplay on a monitor",
                "source_id": "media-1",
                "confidence_band": "high",
            }
        ],
        # Even if the model hedges on its type signal, its explicit grounded
        # display context is positive non-emergency evidence.
        "incident_type_signals": [
            {
                "incident_type": None,
                "confidence": 0.7,
                "source": "gemini",
                "uncertain": True,
            }
        ],
        "missing_facts": [],
    }
    worker = GeminiVisionWorker(
        WorkerSettings(gemini_api_key="test-key"),
        http_post=SequencePost([gemini_completion(json.dumps(payload))]),
    )

    result = worker.analyze(vision_request(MEDIA_1))

    assert result.image_quality == "clear"
    assert result.incident_type_signals[0].incident_type == "normal_or_non_emergency"
    assert result.incident_type_signals[0].uncertain is False
    assert result.recommended_agency is None


def test_gemini_does_not_equate_clear_but_unclassified_image_with_normal():
    payload = {
        "schema_version": "1.0",
        "image_quality": "clear",
        "candidate_facts": [
            {
                "key": "visible_object",
                "value": "indistinct object beside a road",
                "source_id": "media-1",
                "confidence_band": "low",
            }
        ],
        "incident_type_signals": [],
        "missing_facts": ["a clearer view"],
    }
    worker = GeminiVisionWorker(
        WorkerSettings(gemini_api_key="test-key"),
        http_post=SequencePost([gemini_completion(json.dumps(payload))]),
    )

    result = worker.analyze(vision_request(MEDIA_1))

    assert result.incident_type_signals == ()
    assert result.recommended_agency is None


# 7. Gemini multi-image response preserves all media/source references.


def test_gemini_multi_image_preserves_all_media_references():
    multi_facts = [
        {
            "key": "fire_visible",
            "value": "flames on the second floor",
            "source_id": "media-1",
            "confidence_band": "high",
        },
        {
            "key": "second_image",
            "value": "fire truck approaching",
            "source_id": "media-2",
            "confidence_band": "medium",
        },
    ]
    payload = dict(GEMINI_OK)
    payload["candidate_facts"] = multi_facts

    def capturing_post(url, body, headers, timeout):
        inline_parts = [p for p in body["contents"][0]["parts"] if "inline_data" in p]
        assert len(inline_parts) == 2, "both images must be sent in one turn"
        return gemini_completion(json.dumps(payload))

    worker = GeminiVisionWorker(WorkerSettings(gemini_api_key="test-key"), http_post=capturing_post)
    result = worker.analyze(vision_request(MEDIA_1, MEDIA_2))

    source_ids = {fact.source_id for fact in result.candidate_facts}
    assert source_ids == {"media-1", "media-2"}
    assert len(result.candidate_facts) == 2


# 8. Gemini unclear/error becomes uncertain, never a fabricated agency.


def test_gemini_unclear_response_is_uncertain_no_agency():
    worker = GeminiVisionWorker(
        WorkerSettings(gemini_api_key="test-key"),
        http_post=SequencePost([gemini_completion("I cannot tell from this image.")] * 2),
    )
    result = worker.analyze(vision_request(MEDIA_1))

    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "malformed_json"
    assert result.provider.retry_count == 1
    assert result.recommended_agency is None
    assert result.incident_type_signals == ()


def test_gemini_code_fenced_json_is_parsed_safely():
    fenced = "```json\n" + json.dumps(GEMINI_OK) + "\n```"
    worker = GeminiVisionWorker(
        WorkerSettings(gemini_api_key="test-key"),
        http_post=SequencePost([gemini_completion(fenced)]),
    )
    result = worker.analyze(vision_request(MEDIA_1))

    assert result.accepted is True
    assert result.incident_type_signals[0].incident_type == "fire"
    assert result.candidate_facts[0].source_id == "media-1"


def test_gemini_provider_error_is_uncertain_no_agency():
    worker = GeminiVisionWorker(
        WorkerSettings(gemini_api_key="test-key", gemini_max_retries=0),
        http_post=SequencePost([HttpResponse(status=500, text="server error")]),
    )
    result = worker.analyze(vision_request(MEDIA_1))

    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "provider_error"
    assert result.recommended_agency is None


def test_gemini_retry_count_preserved_on_exhausted_failure():
    responses = [
        HttpResponse(status=429, text="rate limited"),
        HttpResponse(status=429, text="rate limited"),
    ]
    post = SequencePost(responses)
    worker = GeminiVisionWorker(
        WorkerSettings(gemini_api_key="test-key", gemini_max_retries=1),
        http_post=post,
    )
    result = worker.analyze(vision_request(MEDIA_1))

    assert len(post.calls) == 2
    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "provider_error"
    assert result.provider.retry_count == 1


# 8b. Backup API-key fallback on rate-limit / authorization failures.


def test_mimo_fallback_key_used_on_rate_limit():
    responses = [
        HttpResponse(status=429, text="rate limited"),
        HttpResponse(status=429, text="rate limited"),
        openai_completion(json.dumps(MIMO_OK)),
    ]
    post = SequencePost(responses)
    worker = MimoReasoningWorker(
        WorkerSettings(
            mimo_api_key="primary-key",
            mimo_api_key_backup="backup-key",
            reasoning_max_retries=1,
        ),
        http_post=post,
    )
    result = worker.analyze(REASONING_REQUEST)

    assert len(post.calls) == 3
    assert result.accepted is True
    assert post.calls[2][2]["Authorization"] == "Bearer backup-key"
    assert result.provider.retry_count == 2
    assert result.provider.notes == ("used_backup_key",)
    assert "backup-key" not in result.model_dump_json()


def test_gemini_fallback_key_used_on_auth_failure():
    responses = [
        HttpResponse(status=401, text="unauthorized"),
        gemini_completion(json.dumps(GEMINI_OK)),
    ]
    post = SequencePost(responses)
    worker = GeminiVisionWorker(
        WorkerSettings(gemini_api_key="primary-key", gemini_api_key_backup="backup-key"),
        http_post=post,
    )
    result = worker.analyze(vision_request(MEDIA_1))

    assert len(post.calls) == 2
    assert result.accepted is True
    assert "backup-key" in post.calls[1][0]
    assert result.provider.retry_count == 1
    assert result.provider.notes == ("used_backup_key",)


def test_mimo_no_backup_does_not_fallback():
    responses = [
        HttpResponse(status=429, text="rate limited"),
        HttpResponse(status=429, text="rate limited"),
    ]
    post = SequencePost(responses)
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="primary-key", reasoning_max_retries=1),
        http_post=post,
    )
    result = worker.analyze(REASONING_REQUEST)

    assert len(post.calls) == 2
    assert result.accepted is False
    assert result.provider.retry_count == 1
    assert result.provider.notes == ()


def test_fallback_not_triggered_on_non_key_error():
    post = SequencePost([HttpResponse(status=404, text="not found")])
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="primary-key", mimo_api_key_backup="backup-key"),
        http_post=post,
    )
    result = worker.analyze(REASONING_REQUEST)

    assert len(post.calls) == 1
    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "provider_error"
    assert result.provider.notes == ()


# 9. SigLIP/MLP class mapping handles every existing seven-class label.


@pytest.mark.parametrize("label", ALL_SEVEN_CLASSES)
def test_siglip_class_mapping_covers_all_seven_labels(label):
    worker = SigLIPMLPVisionWorker(WorkerSettings(), backend=FakeSigLIPBackend(label))
    evidence = worker.analyze(vision_request(MEDIA_1))
    result = siglip_to_vision_result(evidence, vision_request(MEDIA_1))

    assert evidence.accepted is True
    signal = result.incident_type_signals[0]
    assert signal.incident_type == label
    if label == "normal_or_non_emergency":
        assert result.recommended_agency is None
    else:
        assert result.recommended_agency is not None


# 10. SigLIP rejected/low-margin output remains uncertain and never defaults to an agency.


def test_siglip_low_margin_is_uncertain_without_agency():
    worker = SigLIPMLPVisionWorker(
        WorkerSettings(), backend=FakeSigLIPBackend("fire", accepted=False, confidence=0.5, margin=0.02)
    )
    evidence = worker.analyze(vision_request(MEDIA_1))
    result = siglip_to_vision_result(evidence, vision_request(MEDIA_1))

    assert result.accepted is False
    assert result.incident_type_signals[0].uncertain is True
    assert result.incident_type_signals[0].incident_type is None
    assert result.recommended_agency is None
    assert result.uncertainty_reasons[0].code == "low_margin"


# 11. Artifact configuration is injected and lazy loading does not run during imports.


def test_worker_import_does_not_load_heavy_libraries():
    assert "torch" not in sys.modules
    assert "transformers" not in sys.modules
    import agent_k_workers.vision_siglip_mlp  # noqa: F401  (imported again; must stay lazy)

    assert "torch" not in sys.modules
    assert "transformers" not in sys.modules
    worker = SigLIPMLPVisionWorker(WorkerSettings(siglip_mlp_head_path="C:/nonexistent/head.pt"))
    assert "torch" not in sys.modules
    assert worker._lazy_backend is None


def test_siglip_artifact_config_is_injected():
    settings = WorkerSettings(
        siglip_model_name="google/siglip2-base-patch16-384",
        siglip_mlp_head_path="C:/models/siglip2_balanced_head_6th/mlp_head.pt",
    )
    worker = SigLIPMLPVisionWorker(settings, backend=FakeSigLIPBackend("flood"))
    evidence = worker.analyze(vision_request(MEDIA_1))
    result = siglip_to_vision_result(evidence, vision_request(MEDIA_1), settings)

    assert result.provider.model == "google/siglip2-base-patch16-384"
    assert result.provider.source_version == "siglip2_supervised_head_5th"


def test_experimental_context_head_emits_only_a_low_confidence_candidate_fact():
    settings = WorkerSettings(siglip_context_head_path="C:/models/context/auxiliary_head.pt")
    worker = SigLIPMLPVisionWorker(
        settings,
        backend=FakeSigLIPBackend("fire", context_scores={"staged_or_prop_cues": 0.82}),
    )
    evidence = worker.analyze(vision_request(MEDIA_1))
    result = siglip_to_vision_result(evidence, vision_request(MEDIA_1), settings)

    cue = result.photo_observations[0].candidate_facts[0]
    assert cue.key == "verification_staged_scene"
    assert cue.source_type == "siglip2_auxiliary_head"
    assert cue.confidence_band == "low"
    assert "not proof" in cue.value


# 12. Provider metadata does not leak credentials.


def test_provider_metadata_does_not_leak_credentials():
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="super-secret-mimo-key"),
        http_post=SequencePost([openai_completion(json.dumps(MIMO_OK))]),
    )
    result = worker.analyze(REASONING_REQUEST)
    assert "super-secret-mimo-key" not in result.model_dump_json()
    assert "super-secret-mimo-key" not in repr(result)
    assert result.provider.api_key if hasattr(result.provider, "api_key") else True

    gemini_worker = GeminiVisionWorker(
        WorkerSettings(gemini_api_key="super-secret-gemini-key"),
        http_post=SequencePost([gemini_completion(json.dumps(GEMINI_OK))]),
    )
    vresult = gemini_worker.analyze(vision_request(MEDIA_1))
    assert "super-secret-gemini-key" not in vresult.model_dump_json()
    assert "super-secret-gemini-key" not in repr(vresult)


def test_worker_settings_expose_no_secret_fields():
    settings = WorkerSettings(mimo_api_key="topsecretvalue123")
    worker = MimoReasoningWorker(settings, http_post=SequencePost([openai_completion(json.dumps(MIMO_OK))]))
    result = worker.analyze(REASONING_REQUEST)
    assert "topsecretvalue123" not in result.model_dump_json()
    assert result.provider.model_dump().get("model") == "mimo-v2.5-free"


# 13. Normalized worker results feed the Phase 1 coordinator boundary unchanged.


def test_normalized_reasoning_result_flows_through_coordinator(now):
    from agent_k_core.models import (
        CoordinatorState,
        GeneralQuestion,
        StartReport,
        WorkflowStatus,
    )
    from agent_k_core.transition import transition

    state = CoordinatorState(conversation_id="conversation-1")
    state = transition(
        state,
        StartReport(
            event_id="e-start",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="report-1",
            idempotency_key="key-1",
            operation_id="op-analyze",
            media_ids=("media-1",),
            initial_facts=(),
        ),
    ).state
    assert state.status == WorkflowStatus.ANALYZING

    state = transition(
        state,
        GeneralQuestion(
            event_id="e-q",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="report-1",
            operation_id="op-help",
            question="Paano ba mag-report?",
        ),
    ).state

    worker_result = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key"),
        http_post=SequencePost([openai_completion(json.dumps(MIMO_OK))]),
    ).analyze(REASONING_REQUEST)

    phase1_event = to_phase1_reasoning_result(
        worker_result,
        event_id="e-help-result",
        conversation_id="conversation-1",
        created_at=now,
        report_scope_id="report-1",
        operation_id="op-help",
        expected_state=WorkflowStatus.ANALYZING,
    )
    result = transition(state, phase1_event)

    assert result.ignored is False
    assert result.state.help_response == "Salamat. Nasaan po ang eksaktong lugar?"
    assert result.state.pending_help_operation_ids == frozenset()
    assert result.state.facts == ()


def test_normalized_vision_result_flows_through_coordinator(now):
    from agent_k_core.models import (
        CoordinatorState,
        StartReport,
        WorkflowStatus,
    )
    from agent_k_core.transition import transition

    state = CoordinatorState(conversation_id="conversation-1")
    state = transition(
        state,
        StartReport(
            event_id="e-start",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="report-1",
            idempotency_key="key-1",
            operation_id="op-analyze",
            media_ids=("media-1",),
            initial_facts=(),
        ),
    ).state

    worker_result = GeminiVisionWorker(
        WorkerSettings(gemini_api_key="test-key"),
        http_post=SequencePost([gemini_completion(json.dumps(GEMINI_OK))]),
    ).analyze(vision_request(MEDIA_1))

    phase1_event = to_phase1_vision_result(
        worker_result,
        event_id="e-vision-result",
        conversation_id="conversation-1",
        created_at=now,
        report_scope_id="report-1",
        operation_id="op-analyze",
        expected_state=WorkflowStatus.ANALYZING,
    )
    result = transition(state, phase1_event)

    assert result.ignored is False
    assert result.state.classification == "fire"
    assert result.state.recommended_agency == "Fire service"
    assert len(result.state.facts) == 1
    assert result.state.facts[0].confirmation_state.value == "candidate_observation"


def test_normalized_uncertain_vision_result_stays_unknown_no_agency(now):
    from agent_k_core.models import CoordinatorState, StartReport, WorkflowStatus
    from agent_k_core.transition import transition

    state = CoordinatorState(conversation_id="conversation-1")
    state = transition(
        state,
        StartReport(
            event_id="e-start",
            conversation_id="conversation-1",
            created_at=now,
            report_scope_id="report-1",
            idempotency_key="key-1",
            operation_id="op-analyze",
            media_ids=("media-1",),
            initial_facts=(),
        ),
    ).state

    worker_result = GeminiVisionWorker(
        WorkerSettings(gemini_api_key="test-key", gemini_max_retries=0),
        http_post=SequencePost([HttpResponse(status=503, text="down")]),
    ).analyze(vision_request(MEDIA_1))

    phase1_event = to_phase1_vision_result(
        worker_result,
        event_id="e-vision-result",
        conversation_id="conversation-1",
        created_at=now,
        report_scope_id="report-1",
        operation_id="op-analyze",
        expected_state=WorkflowStatus.ANALYZING,
    )
    result = transition(state, phase1_event)

    assert result.state.classification == "unknown"
    assert result.state.recommended_agency is None
    assert result.state.facts == ()
    assert result.state.status == WorkflowStatus.READY_FOR_REVIEW
    assert result.state.clarification_question is None


def test_normalization_preserves_and_consolidates_per_photo_advisory_evidence(now):
    gemini = ProviderMetadata(provider="gemini", model="gemini-test")
    siglip = ProviderMetadata(provider="siglip", model="siglip-test")
    gemini_photo = PhotoObservation(
        media_id="media-1",
        accepted=True,
        grounded_description="A vehicle has visible smoke.",
        candidate_facts=(
            WorkerFact(key="smoke", value="visible", source_id="media-1"),
        ),
        incident_type_signals=(
            IncidentTypeSignal(incident_type="road_crash", confidence=0.8, source="gemini"),
        ),
        image_quality="clear",
        provider_provenance=(gemini,),
        provider=gemini,
    )
    siglip_photo = PhotoObservation(
        media_id="media-1",
        accepted=False,
        incident_type_signals=(
            IncidentTypeSignal(
                incident_type="fire", confidence=0.51, source="siglip", uncertain=True
            ),
        ),
        image_quality="unclear",
        uncertainty_reasons=(UncertaintyReason(code="low_margin", reason="close labels"),),
        provider_provenance=(siglip,),
        provider=siglip,
    )
    worker_result = VisionWorkerResult(
        accepted=True,
        candidate_facts=gemini_photo.candidate_facts,
        incident_type_signals=gemini_photo.incident_type_signals,
        image_quality="clear",
        resident_reply="I found a possible vehicle incident.",
        photo_observations=(gemini_photo, siglip_photo),
        provider=gemini,
    )

    event = to_phase1_vision_result(
        worker_result,
        event_id="normalized-evidence",
        conversation_id="conversation-1",
        created_at=now,
        report_scope_id="report-1",
        operation_id="op-analyze",
        expected_state=WorkflowStatus.ANALYZING,
    )

    assert len(event.photo_observations) == 1
    photo = event.photo_observations[0]
    assert photo.media_id == "media-1"
    assert photo.grounded_description == "A vehicle has visible smoke."
    assert {signal.source for signal in photo.incident_type_signals} == {"gemini", "siglip"}
    assert photo.uncertainty_reasons[0].code == "low_margin"
    assert {item.provider for item in photo.provider_provenance} == {"gemini", "siglip"}
    assert event.resident_reply == "I found a possible vehicle incident."


# ------------------------------------------------------------ extra validation


def test_mimo_unsupported_schema_version_is_rejected():
    payload = dict(MIMO_OK)
    payload["schema_version"] = "2.0"
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key"),
        http_post=SequencePost([openai_completion(json.dumps(payload))]),
    )
    result = worker.analyze(REASONING_REQUEST)
    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "unsupported_schema"


def test_mimo_missing_required_fields_is_rejected():
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key"),
        http_post=SequencePost([openai_completion(json.dumps({"schema_version": "1.0"}))]),
    )
    result = worker.analyze(REASONING_REQUEST)
    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "missing_fields"


def test_mimo_invalid_enum_value_is_rejected():
    payload = dict(MIMO_OK)
    payload["candidate_facts"] = [
        {"key": "hazard", "value": "smoke", "confidence_band": "extreme"}
    ]
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key"),
        http_post=SequencePost([openai_completion(json.dumps(payload))]),
    )
    result = worker.analyze(REASONING_REQUEST)
    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "missing_fields"


def test_oversized_text_is_rejected_without_calling_provider():
    post = SequencePost([openai_completion(json.dumps(MIMO_OK))])
    worker = MimoReasoningWorker(
        WorkerSettings(mimo_api_key="test-key", reasoning_max_text_chars=10),
        http_post=post,
    )
    request = ReasoningWorkerRequest(
        conversation_id="c", text="this text is far longer than ten characters"
    )
    result = worker.analyze(request)
    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "oversized_text"
    assert len(post.calls) == 0


def test_media_limit_exceeded_is_rejected_without_calling_provider():
    post = SequencePost([gemini_completion(json.dumps(GEMINI_OK))])
    worker = GeminiVisionWorker(
        WorkerSettings(gemini_api_key="test-key", gemini_max_media=1),
        http_post=post,
    )
    result = worker.analyze(vision_request(MEDIA_1, MEDIA_2))
    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "media_limit_exceeded"
    assert len(post.calls) == 0


def test_missing_credentials_guard_with_default_transport():
    worker = MimoReasoningWorker(WorkerSettings())
    result = worker.analyze(REASONING_REQUEST)
    assert result.accepted is False
    assert result.uncertainty_reasons[0].code == "credential_missing"


def test_worker_contracts_reject_command_like_fields():
    with pytest.raises(ValidationError):
        ReasoningWorkerResult(
            schema_version="1.0",
            accepted=True,
            submit_incident="forged",  # type: ignore[call-arg]
            provider={"provider": "mimo", "model": "m", "source_version": None},
        )


def test_siglip_worker_uses_injected_backend_without_touching_artifacts():
    backend = FakeSigLIPBackend("road_crash")
    worker = SigLIPMLPVisionWorker(
        WorkerSettings(siglip_mlp_head_path="C:/does/not/exist/mlp_head.pt"),
        backend=backend,
    )
    evidence = worker.analyze(vision_request(MEDIA_1))
    assert evidence.label == "road_crash"
    assert len(backend.calls) == 1
