"""Video failures must not discard photo/text evidence or trigger retry storms."""
import json
import shutil
import subprocess

import pytest

from agent_k_workers._transport import HttpResponse
from agent_k_workers.contracts import MediaReference, VisionWorkerRequest, WorkerSettings
from agent_k_workers.errors import UnsupportedMediaError
from agent_k_workers.vision_video import GeminiVideoWorker, MAX_VIDEO_BYTES, validate_video
from agent_k_api.workers_adapter import EvidenceContext, EvidenceRegistry, RealVisionPort
from test_phase4_workers_adapter import RecordingVision, RecordingReasoning, _analyze, _vision_result
from agent_k_workers.contracts import ReasoningWorkerResult


def request(scope="scope-1", text=None):
    return VisionWorkerRequest(conversation_id="conv-1", report_scope_id=scope, operation_id="op-1",
        media=(MediaReference(media_id="clip", mime_type="video/mp4", media_url="https://project.supabase.co/storage/v1/object/public/incident-media/clip.mp4"),), text=text)


def test_native_video_payload_and_scoped_cache(monkeypatch):
    monkeypatch.setattr("agent_k_workers.vision_video.validate_video", lambda *args: 5.0)
    calls = []
    def post(url, payload, headers, timeout):
        calls.append(payload)
        answer = {"schema_version": "1.0", "image_quality": "clear", "candidate_facts": [], "incident_type_signals": [],
            "photo_observations": [{"media_id": "clip", "accepted": True, "grounded_description": "00:02 Smoke is visible.", "image_quality": "clear"}]}
        return HttpResponse(200, json.dumps({"candidates": [{"content": {"parts": [{"text": json.dumps(answer)}]}}]}))
    worker = GeminiVideoWorker(WorkerSettings(gemini_api_key="test-key"), http_post=post, http_get=lambda *args: b"video")
    first = worker.analyze(request())
    assert first.accepted, first.uncertainty_reasons
    assert "00:02" in first.photo_observations[0].grounded_description
    assert worker.analyze(request(text="Follow-up detail")) == first
    assert len(calls) == 1
    video = calls[0]["contents"][0]["parts"][-1]
    assert video["inline_data"]["mime_type"] == "video/mp4"
    assert video["video_metadata"]["fps"] == 2
    worker.analyze(request(scope="another-report"))
    assert len(calls) == 2


@pytest.mark.parametrize("status", [429, 500, 400])
def test_provider_failure_has_one_attempt_and_cooldown(monkeypatch, status):
    monkeypatch.setattr("agent_k_workers.vision_video.validate_video", lambda *args: 5.0)
    calls = []
    def post(*args):
        calls.append(args)
        return HttpResponse(status, "unavailable")
    worker = GeminiVideoWorker(WorkerSettings(gemini_max_retries=5, gemini_api_key="test", gemini_api_key_backup="backup"),
        http_post=post, http_get=lambda *args: b"video")
    result = worker.analyze(request())
    assert not result.accepted
    assert result.missing_facts
    worker.analyze(request(text="More details"))
    assert len(calls) == 1


def test_invalid_video_never_calls_provider(monkeypatch):
    def reject(*args):
        raise UnsupportedMediaError("Too long")
    monkeypatch.setattr("agent_k_workers.vision_video.validate_video", reject)
    def forbidden(*args):
        pytest.fail("invalid video reached Gemini")
    worker = GeminiVideoWorker(WorkerSettings(gemini_api_key="test-key"), http_post=forbidden, http_get=lambda *args: b"bad")
    assert not worker.analyze(request()).accepted


def test_video_size_and_missing_probe(monkeypatch):
    with pytest.raises(UnsupportedMediaError):
        validate_video(b"x" * (MAX_VIDEO_BYTES + 1), "video/mp4")
    monkeypatch.setattr(shutil, "which", lambda name: None)
    with pytest.raises(UnsupportedMediaError):
        validate_video(b"clip", "video/mp4")


@pytest.mark.parametrize("seconds,valid", [(1, True), (10, True), (11, False)])
def test_real_container_duration(tmp_path, seconds, valid):
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg or not shutil.which("ffprobe"):
        pytest.skip("FFmpeg tools unavailable")
    path = tmp_path / "clip.mp4"
    subprocess.run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=32x32:r=2", "-t", str(seconds), str(path)],
        check=True, capture_output=True, timeout=15)
    if valid:
        assert validate_video(path.read_bytes(), "video/mp4") == seconds
    else:
        with pytest.raises(UnsupportedMediaError):
            validate_video(path.read_bytes(), "video/mp4")


def test_failed_video_preserves_photo_result_and_never_reaches_image_worker():
    gemini = RecordingVision(_vision_result("fire"))
    video = RecordingVision(_vision_result(accepted=False))
    port = RealVisionPort(gemini=gemini, video=video, registry=EvidenceRegistry())
    context = EvidenceContext(media_urls={
        "photo": "https://project.supabase.co/storage/v1/object/public/incident-media/photo.jpg",
        "clip": "https://project.supabase.co/storage/v1/object/public/incident-media/clip.mp4"})
    result = port._analyze_media(_analyze(("photo", "clip")), context)
    assert result.accepted
    assert result.incident_type_signals[0].incident_type == "fire"
    assert [m.media_id for m in gemini.requests[0].media] == ["photo"]
    assert [m.media_id for m in video.requests[0].media] == ["clip"]


def test_failed_video_keeps_text_analysis_available():
    reasoning = RecordingReasoning(ReasoningWorkerResult(accepted=True, intent="fire", provider=_vision_result().provider))
    photo = RecordingVision(_vision_result())
    port = RealVisionPort(gemini=photo, video=RecordingVision(_vision_result(accepted=False)), reasoning=reasoning, registry=EvidenceRegistry())
    result = port._analyze_media(_analyze(("clip",)), EvidenceContext(text="There is a fire", media_urls={"clip": request().media[0].media_url}))
    assert result.accepted
    assert result.incident_type_signals[0].incident_type == "fire"
    assert not photo.requests
