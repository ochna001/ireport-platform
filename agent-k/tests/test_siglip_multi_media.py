from __future__ import annotations

from pathlib import Path

from agent_k_workers import (
    MediaReference,
    SigLIPMLPVisionWorker,
    VisionWorkerRequest,
    WorkerSettings,
    siglip_to_vision_result,
)


class SequenceBackend:
    def __init__(self, results: list[tuple[str, float]]) -> None:
        self.results = list(results)
        self.calls: list[tuple[str | None, bytes | None]] = []

    def classify(self, image_path: str | None, image_bytes: bytes | None):
        self.calls.append((image_path, image_bytes))
        label, confidence = self.results.pop(0)
        return {
            "accepted": True,
            "label": label,
            "top_label": label,
            "confidence": confidence,
            "margin": 0.4,
            "scores": {label: confidence},
            "source": "siglip-test",
            "artifact_version": "test-head",
            "requires_human_review": False,
            "reason": None,
        }


def _request(*media: MediaReference) -> VisionWorkerRequest:
    return VisionWorkerRequest(conversation_id="conversation-1", media=media)


def test_siglip_downloads_supabase_media_url_for_classification():
    url = (
        "https://project.supabase.co/storage/v1/object/public/incident-media/"
        "reports/photo.jpg"
    )
    downloads: list[tuple[str, int]] = []

    def fake_get(media_url, headers, timeout):
        downloads.append((media_url, timeout))
        return b"resident-photo"

    backend = SequenceBackend([("fire", 0.91)])
    worker = SigLIPMLPVisionWorker(
        WorkerSettings(gemini_timeout_seconds=17),
        backend=backend,
        http_get=fake_get,
    )

    evidence = worker.analyze(
        _request(MediaReference(media_id="photo-1", media_url=url))
    )

    assert downloads == [(url, 17)]
    assert backend.calls == [(None, b"resident-photo")]
    assert evidence.accepted is True
    assert evidence.observations[0].media_id == "photo-1"
    assert evidence.observations[0].label == "fire"


def test_siglip_preserves_and_normalizes_one_observation_per_photo():
    readable = str(Path(__file__).resolve())
    request = _request(
        MediaReference(media_id="photo-1", media_path=readable),
        MediaReference(media_id="photo-2", media_path=readable),
    )
    backend = SequenceBackend([("fire", 0.71), ("road_crash", 0.96)])

    evidence = SigLIPMLPVisionWorker(
        WorkerSettings(), backend=backend
    ).analyze(request)
    normalized = siglip_to_vision_result(evidence, request)

    # Existing aggregate callers still receive the strongest observation.
    assert evidence.label == "road_crash"
    assert [(item.media_id, item.label) for item in evidence.observations] == [
        ("photo-1", "fire"),
        ("photo-2", "road_crash"),
    ]
    assert [(fact.source_id, fact.value) for fact in normalized.candidate_facts] == [
        ("photo-1", "fire scene"),
        ("photo-2", "road_crash scene"),
    ]
    assert [signal.incident_type for signal in normalized.incident_type_signals] == [
        "fire",
        "road_crash",
    ]


def test_siglip_retains_failed_photo_alongside_successful_photo():
    valid = Path(__file__).resolve()
    request = _request(
        MediaReference(media_id="missing", media_path=str(valid.with_name("missing.jpg"))),
        MediaReference(media_id="valid", media_path=str(valid)),
    )

    evidence = SigLIPMLPVisionWorker(
        WorkerSettings(), backend=SequenceBackend([("flood", 0.88)])
    ).analyze(request)
    normalized = siglip_to_vision_result(evidence, request)

    assert evidence.accepted is True
    assert len(evidence.observations) == 2
    assert evidence.observations[0].media_id == "missing"
    assert evidence.observations[0].accepted is False
    assert "cannot read media missing" in (evidence.observations[0].reason or "")
    assert evidence.observations[1].label == "flood"
    assert normalized.uncertainty_reasons[0].code == "unsupported_media"
    assert normalized.candidate_facts[0].source_id == "valid"
