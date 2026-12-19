"""Regressions reproduced by the October 27 local media audit."""
import json
import shutil
import subprocess
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from agent_k_api.workers_adapter import EvidenceContext, EvidenceRegistry, RealVisionPort
from agent_k_core.intake_routing import suggest_intake
from agent_k_core.response_requirements import evaluate_response_requirements
from agent_k_workers._transport import HttpResponse
from agent_k_workers.contracts import MediaReference, PhotoObservation, VisionWorkerRequest, WorkerSettings
from agent_k_workers.response_requirements import contextual_follow_up_questions, extract_response_facts
from agent_k_workers.vision_gemini import GeminiVisionWorker
from agent_k_workers.vision_siglip_mlp import SigLIPMLPVisionWorker
from agent_k_workers.vision_video import GeminiVideoWorker
from test_phase4_workers_adapter import RecordingVision, _analyze, _vision_result
from test_siglip_multi_media import SequenceBackend


@pytest.mark.parametrize("description,agency", [
    ("A woman has her arm extended with a clenched fist positioned near the man.", "pnp"),
    ("A boxing match shows a fist positioned near the man.", None),
    ("A woman holds a clenched fist near her chest.", None),
    ("No fist is held near the man.", None),
])
def test_directed_fist_is_review_topic_not_confirmed_violence(description, agency):
    assessment = SimpleNamespace(accepted=True, likely_incident_type="unknown", response_requirements=None,
                                 recommended_agency=None, verification_flags=())
    suggestion = suggest_intake(assessment, photo_observations=(
        PhotoObservation(media_id="p", accepted=True, grounded_description=description),))
    assert suggestion.agency == agency
    assert suggestion.required_capabilities == ()


def test_two_clips_are_isolated_and_one_failure_preserves_other():
    class Video:
        def __init__(self): self.ids = []
        def analyze(self, request):
            assert len(request.media) == 1
            mid = request.media[0].media_id
            self.ids.append(mid)
            return _vision_result("fire" if mid == "good" else None, accepted=mid == "good").model_copy(
                update={"photo_observations": (PhotoObservation(media_id=mid, accepted=mid == "good"),)})
    video = Video()
    port = RealVisionPort(gemini=None, video=video, registry=EvidenceRegistry())
    result = port._analyze_media(_analyze(("bad", "good")), EvidenceContext(media_urls={
        mid: f"https://project.supabase.co/storage/v1/object/public/incident-media/{mid}.mp4" for mid in ("bad", "good")}))
    assert video.ids == ["bad", "good"]
    assert result.accepted and result.incident_type_signals[0].incident_type == "fire"
    assert [p.media_id for p in result.photo_observations] == ["bad", "good"]


@pytest.mark.parametrize("recovers", [True, False])
def test_malformed_json_gets_exactly_one_fresh_generation(recovers):
    calls = []
    def post(*args):
        calls.append(args)
        payload = {"schema_version": "1.0", "image_quality": "clear", "candidate_facts": [],
                   "incident_type_signals": [], "photo_observations": []}
        text = json.dumps(payload) if recovers and len(calls) == 2 else '{"broken":'
        return HttpResponse(200, json.dumps({"candidates": [{"content": {"parts": [{"text": text}]}}]}))
    result = GeminiVisionWorker(WorkerSettings(gemini_api_key="test"), http_post=post, http_get=lambda *args: b"image").analyze(
        VisionWorkerRequest(conversation_id="test", media=(MediaReference(media_id="p", media_url="https://example.test/p.jpg"),)))
    assert len(calls) == 2
    assert "malformed_json_retry=1" in result.provider.notes
    assert any(r.code == "malformed_json" for r in result.uncertainty_reasons) == (not recovers)


def test_real_frame_extraction_keeps_parent_id_and_limited_provenance(tmp_path):
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        pytest.skip("FFmpeg unavailable")
    clip = tmp_path / "clip.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=red:s=32x32:r=10",
                    "-t", "1", str(clip)], check=True, capture_output=True)
    backend = SequenceBackend([("fire", .9)] * 3)
    worker = GeminiVideoWorker(WorkerSettings())
    request = VisionWorkerRequest(conversation_id="c", media=(MediaReference(media_id="original-video", media_path=str(clip), mime_type="video/mp4"),))
    result = worker.analyze_frames(request, SigLIPMLPVisionWorker(WorkerSettings(), backend=backend))
    assert result is not None and result.accepted
    assert len(backend.calls) == 3
    assert result.photo_observations[0].media_id == "original-video"
    assert result.photo_observations[0].grounded_description is None
    assert all("video_frame:" in s.source for s in result.incident_type_signals)
    assert "Motion, audio" in result.uncertainty_reasons[0].reason
    assert not result.candidate_facts
    assert all(not __import__('pathlib').Path(path).exists() for path, _ in backend.calls)
    clip.write_bytes(b"broken")
    assert worker.analyze_frames(request, SigLIPMLPVisionWorker(WorkerSettings(), backend=backend)) is None


def questions(text="", models=(), verification=(), category="unknown", kind="image"):
    sources = (("description", text),) if text else ()
    response = evaluate_response_requirements(facts=extract_response_facts(sources), incident_type=category,
        media_ids=("p",), input_sources=sources, created_at=datetime.now(timezone.utc))
    return contextual_follow_up_questions(response=response, incident_type=category, model_questions=models,
                                         sources=sources, verification_questions=verification, media_kind=kind)


def test_question_equivalents_and_video_noun():
    result = questions(models=("What is happening, and what help do you need?",),
                       verification=("The photo appears to show daylight. When was it taken?",), kind="video")
    assert sum("help" in q for q in result) == 1
    assert any("video" in q for q in result)
    assert not any("photo" in q for q in result)
    result = questions(category="fire", models=("What is burning, and is this fire controlled?",),
                       verification=("What is producing the fire or smoke, and is it controlled?",))
    assert sum("controlled" in q for q in result) == 1


@pytest.mark.parametrize("text", ["Rehearsal lang ito.", "May taong nahimatay sa labas, hindi kita sa picture.", "May nagsusuntukan dito ngayon."])
def test_answered_or_irrelevant_staging_question_removed(text):
    assert not any("drill" in q for q in questions(text=text,
        verification=("Is this happening now or does the image show acting or a drill?",)))


def test_rephrased_authenticity_questions_are_not_repeated():
    result = questions(models=("Is this photo depicting a staged, recorded, or fictional event?",),
                       verification=("Is this happening now or does the image show acting or a drill?",))
    assert sum("staged" in q or "drill" in q for q in result) == 1


@pytest.mark.parametrize("category", ["unknown", "normal_or_non_emergency"])
@pytest.mark.parametrize("description", [
    "Beside him, a young woman wearing a patterned white top throws a simulated punch toward him while holding her other hand in a fist near her chest.",
    "A woman directs a mock kick at the man.",
])
def test_simulated_action_keeps_review_topic_even_with_normal_category(category, description):
    assessment = SimpleNamespace(accepted=True, likely_incident_type=category, response_requirements=None,
                                 recommended_agency=None, verification_flags=())
    photo = PhotoObservation(media_id="p", accepted=True, grounded_description=description)
    result = suggest_intake(assessment, photo_observations=(photo,))
    assert result.agency == "pnp" and result.provisional
    assert not result.required_capabilities
    assert suggest_intake(assessment, photo_observations=(photo,),
                          resident_sources=(("description", "Rehearsal lang ito."),)).agency is None


def test_structured_depiction_requires_its_own_source_quote_and_excludes_sports():
    from agent_k_workers.contracts import WorkerFact
    from agent_k_core.intake_evidence import review_hints
    assessment = SimpleNamespace(likely_incident_type="normal_or_non_emergency", verification_flags=())
    quote = "The woman has struck the man with her hand."
    fact = WorkerFact(key="depicted_interpersonal_force", value=quote, source_id="p")
    photo = PhotoObservation(media_id="p", accepted=True, grounded_description=quote, candidate_facts=(fact,))
    assert review_hints(assessment, (photo,))[0].agency == "pnp"
    assert not review_hints(assessment, (photo.model_copy(update={"candidate_facts": (fact.model_copy(update={"source_id": "other"}),)}),))
    assert not review_hints(assessment, (photo.model_copy(update={"grounded_description": "Two people are smiling."}),))
    assert not review_hints(assessment, (photo.model_copy(update={"grounded_description": "A boxing match. " + quote}),))
    assert not review_hints(assessment, (photo.model_copy(update={"accepted": False}),))


def test_equivalent_fire_control_and_help_intents_preserve_new_location():
    result = questions(category="fire",
        verification=("What is producing the fire or smoke, and is it controlled?",),
        models=("What is burning, and is the fire currently under control?", "Is the fire under control, and where is this located?"))
    assert "What is burning, and is the fire currently under control?" not in result
    assert "Is the fire under control, and where is this located?" in result
    result = questions(models=("What specific incident or hazard are you reporting in this area?",
                              "What kind of assistance do you need right now?"))
    assert result == ("What happened, and what help do you need?",)


def test_compound_question_covers_generic_screen_but_keeps_new_detail():
    result = questions(category="flood", models=(
        "How deep is the floodwater, and are any residents trapped or in need of rescue?",
        "How many people are trapped?"))
    assert "Is anyone trapped or unable to get away?" not in result
    assert "How many people are trapped?" in result
