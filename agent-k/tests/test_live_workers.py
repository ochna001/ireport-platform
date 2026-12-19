"""Optional live provider smoke tests.

These are opt-in and clearly marked. They require credentials and, for SigLIP,
a machine with torch/transformers and the reference artifacts. They skip
cleanly when anything is unavailable and never claim to have passed when
skipped.
"""

from __future__ import annotations

import importlib.util
import os

import pytest

from agent_k_workers import (
    GeminiVisionWorker,
    MediaReference,
    GeminiReasoningWorker,
    ReasoningWorkerRequest,
    SigLIPMLPVisionWorker,
    VisionWorkerRequest,
    WorkerSettings,
    siglip_to_vision_result,
)
from agent_k_workers._class_map import VALID_CLASSES

REFERENCE_ROOT = r"C:\Projects\ireportAI-v1"
SAMPLE_IMAGE = os.path.join(REFERENCE_ROOT, "samples", "sample.jpg")
LORA_ADAPTER = os.path.join(REFERENCE_ROOT, "version1.1", "models", "siglip2_7class", "lora_adapter")
CALIBRATION = os.path.join(
    REFERENCE_ROOT, "version1.1", "config", "calibration", "siglip2_7class.json"
)
MLP_HEAD = os.path.join(
    REFERENCE_ROOT, "version1.1", "models", "siglip2_supervised_head_5th", "mlp_head.pt"
)

pytestmark = pytest.mark.live


def _media():
    return MediaReference(media_id="sample", media_path=SAMPLE_IMAGE)


@pytest.mark.skipif(
    not os.getenv("GEMINI_API_KEY"),
    reason="GEMINI_API_KEY is not set",
)
def test_live_gemini_reasoning():
    settings = WorkerSettings.from_env()
    worker = GeminiReasoningWorker(settings)
    result = worker.analyze(
        ReasoningWorkerRequest(
            conversation_id="live-smoke",
            text="may sunog sa kanto ng tindahan",
        )
    )
    assert result.schema_version == "1.0"
    assert result.provider.provider == "gemini"
    secret = settings.gemini_api_key
    assert secret not in result.model_dump_json()
    print(f"[live] gemini reasoning accepted={result.accepted} code={result.uncertainty_reasons[0].code if result.uncertainty_reasons else 'none'}")


@pytest.mark.skipif(
    not (os.getenv("GEMINI_API_KEY") and os.path.exists(SAMPLE_IMAGE)),
    reason="GEMINI_API_KEY or a sample image is unavailable",
)
def test_live_gemini_vision():
    settings = WorkerSettings.from_env()
    worker = GeminiVisionWorker(settings)
    result = worker.analyze(
        VisionWorkerRequest(conversation_id="live-smoke", media=(_media(),), text="describe this")
    )
    assert result.schema_version == "1.0"
    assert result.provider.provider == "gemini"
    secret = settings.gemini_api_key
    assert secret not in result.model_dump_json()
    print(f"[live] gemini accepted={result.accepted} quality={result.image_quality}")


@pytest.mark.skipif(
    not (os.getenv("GEMINI_API_KEY") and os.path.exists(SAMPLE_IMAGE)),
    reason="GEMINI_API_KEY or a sample image is unavailable",
)
def test_live_gemini_two_images():
    sample2 = os.path.join(REFERENCE_ROOT, "samples", "sample3.jpg")
    if not os.path.exists(sample2):
        pytest.skip("second sample image unavailable")
    settings = WorkerSettings.from_env()
    captured: dict = {}

    def recording_post(url, payload, headers, timeout):
        from agent_k_workers._transport import default_http_post

        captured["inline_data_count"] = sum(
            1 for part in payload["contents"][0]["parts"] if "inline_data" in part
        )
        captured["user_text"] = payload["contents"][0]["parts"][1]["text"]
        return default_http_post(url, payload, headers, timeout)

    worker = GeminiVisionWorker(settings, http_post=recording_post)
    media = (
        MediaReference(media_id="sample", media_path=SAMPLE_IMAGE),
        MediaReference(media_id="sample3", media_path=sample2),
    )
    result = worker.analyze(
        VisionWorkerRequest(
            conversation_id="live-smoke-2img", media=media, text="describe both"
        )
    )
    assert result.schema_version == "1.0"
    assert result.provider.provider == "gemini"
    secret = settings.gemini_api_key
    assert secret not in result.model_dump_json()
    assert captured["inline_data_count"] == 2
    assert "sample" in captured["user_text"] and "sample3" in captured["user_text"]
    media_ids = {ref.media_id for ref in media}
    for fact in result.candidate_facts:
        assert fact.source_id in media_ids
    print(
        f"[live] gemini-2img accepted={result.accepted} facts={len(result.candidate_facts)} "
        f"images_sent={captured['inline_data_count']}"
    )


@pytest.mark.skipif(
    not (importlib.util.find_spec("torch") and importlib.util.find_spec("transformers")),
    reason="torch/transformers are unavailable in this interpreter",
)
def test_live_siglip_mlp_requires_artifacts():
    for path in (SAMPLE_IMAGE, MLP_HEAD):
        if not os.path.exists(path):
            pytest.skip(f"artifact unavailable: {path}")
    settings = WorkerSettings.from_env()
    settings = settings.model_copy(
        update={
            "siglip_mlp_head_path": MLP_HEAD,
            "siglip_calibration_path": CALIBRATION,
            "siglip_lora_adapter_path": LORA_ADAPTER,
            "siglip_processor_path": os.path.join(
                REFERENCE_ROOT, "version1.1", "models", "siglip2_7class", "processor"
            ),
        }
    )
    worker = SigLIPMLPVisionWorker(settings)
    evidence = worker.analyze(
        VisionWorkerRequest(conversation_id="live-smoke", media=(_media(),))
    )
    result = siglip_to_vision_result(evidence, VisionWorkerRequest(conversation_id="live-smoke", media=(_media(),)), settings)
    assert result.schema_version == "1.0"
    assert result.provider.source_version is not None
    if evidence.accepted:
        assert evidence.label in VALID_CLASSES
    else:
        assert result.recommended_agency is None
        assert result.incident_type_signals == () or all(
            signal.incident_type is None for signal in result.incident_type_signals
        )
    print(f"[live] siglip accepted={evidence.accepted} label={evidence.label} confidence={evidence.confidence}")
