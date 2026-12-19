"""Tests for day/night exposure mismatch, weather vs flood, and earthquake corroboration."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

from agent_k_api.workers_adapter import EvidenceRegistry, RealVisionPort
from agent_k_core.models import AnalyzeEvidence, Fact, FactProvenance, WorkflowStatus
from agent_k_workers.contracts import (
    IncidentAssessment,
    IncidentTypeSignal,
    PhotoObservation,
    ProviderMetadata,
    RelatedReport,
    ReportContext,
    ReportLocation,
    VisionWorkerResult,
    WorkerFact,
)
from agent_k_workers.environmental_checks import (
    EnvironmentalContext,
    clear_environmental_caches,
    fetch_environmental_context,
    should_check_seismic,
    should_check_weather,
)
from agent_k_workers.verification import build_verification_flags

MANILA = timezone(timedelta(hours=8))
PROVIDER = ProviderMetadata(provider="gemini", model="test")


def _vision(
    description: str,
    *,
    facts: tuple[WorkerFact, ...] = (),
    signal_type: str | None = None,
) -> VisionWorkerResult:
    signals = (
        (IncidentTypeSignal(incident_type=signal_type, confidence=0.92, source="siglip"),)
        if signal_type
        else ()
    )
    return VisionWorkerResult(
        accepted=True,
        provider=PROVIDER,
        image_quality="unclear",
        photo_observations=(
            PhotoObservation(
                media_id="media-0",
                accepted=True,
                grounded_description=description,
                candidate_facts=facts,
                provider=PROVIDER,
            ),
        ),
        incident_type_signals=signals,
    )


def test_dark_underexposed_daytime_photo_and_possible_night_flag_day_mismatch():
    submitted = datetime(2026, 11, 22, 13, 33, tzinfo=MANILA)
    limited = WorkerFact(
        key="verification_limited_scene",
        value=(
            "The image is blurry, underexposed, and tightly framed, showing only diffuse "
            "orange-red lighting, obscured structures, and ambiguous bright spots without "
            "clear surrounding context to establish the source, scale, or occupancy of the fire or hazard."
        ),
        source_id="media-0",
    )
    fallback_result = _vision(
        "An underexposed, blurry, and low-resolution image dominated by diffuse orange "
        "and yellowish illumination, with indistinct dark silhouettes of structures or "
        "objects and small bright spots in the distance.",
        facts=(limited,),
    )
    flags = build_verification_flags(fallback_result, ReportContext(report_time=submitted))
    night_flag = next(f for f in flags if f.code == "night_photo_during_day")
    assert night_flag.confidence == "low"
    assert "looks dark or possibly taken at night" in night_flag.message
    assert "1:33 PM" in night_flag.message

    explicit_result = _vision(
        "Dark street with firelight glow.",
        facts=(
            WorkerFact(
                key="scene_lighting",
                value="possible_night",
                source_id="media-0",
                confidence_band="medium",
            ),
        ),
    )
    explicit_flags = build_verification_flags(explicit_result, ReportContext(report_time=submitted))
    assert explicit_flags[0].code == "night_photo_during_day"
    assert explicit_flags[0].confidence == "medium"

    indoor_result = _vision(
        "An underexposed indoor living room near a stove with dark silhouettes.",
        facts=(),
    )
    assert build_verification_flags(indoor_result, ReportContext(report_time=submitted)) == ()

    night_submitted = datetime(2026, 11, 22, 22, 30, tzinfo=MANILA)
    night_flags = build_verification_flags(fallback_result, ReportContext(report_time=night_submitted))
    assert not any(f.code == "night_photo_during_day" for f in night_flags)


def test_clear_local_weather_flags_flood_and_heavy_rain_or_old_report_skips():
    now = datetime(2026, 11, 22, 13, 45, tzinfo=MANILA)
    clear_payload = json.dumps({
        "current": {"time": "2026-11-22T13:45", "weather_code": 0, "precipitation": 0.0},
        "hourly": {"time": ["2026-11-22T12:00", "2026-11-22T13:00", "2026-11-22T14:00"], "precipitation": [0.0, 0.0, 5.0]},
    }).encode()
    calls: list[str] = []

    def fake_get(url: str, timeout: float) -> bytes:
        del timeout
        calls.append(url)
        return clear_payload

    flood_vision = _vision("Knee-deep floodwater covers the street.", signal_type="flood")
    flood_ctx = ReportContext(
        description="Severe flooding in our barangay.",
        report_time=now,
        location=ReportLocation(latitude=14.11, longitude=122.95),
    )
    assert should_check_weather(flood_vision, flood_ctx, "flood")
    env = fetch_environmental_context(
        latitude=14.11, longitude=122.95, report_time=now,
        check_weather=True, check_seismic=False, http_get=fake_get, now=now,
    )
    assert len(calls) == 1
    assert env.weather_checked is True
    assert env.weather_label == "Clear sky"
    assert env.past_24h_precipitation_mm == 0.0

    flags = build_verification_flags(flood_vision, flood_ctx, environmental_context=env)
    weather_flag = next(f for f in flags if f.code == "weather_inconsistent_with_flood")
    assert weather_flag.evidence == ("Local weather: Clear sky", "Past 24h rainfall: 0.0 mm")
    assert "conflicts with rain-driven flooding" in weather_flag.message

    rainy_env = EnvironmentalContext(
        weather_checked=True, weather_code=63, weather_label="Moderate rain",
        current_precipitation_mm=6.2, past_24h_precipitation_mm=25.0,
    )
    assert not any(
        f.code == "weather_inconsistent_with_flood"
        for f in build_verification_flags(flood_vision, flood_ctx, environmental_context=rainy_env)
    )

    old_calls: list[str] = []
    old_env = fetch_environmental_context(
        latitude=14.11, longitude=122.95, report_time=now - timedelta(hours=48),
        check_weather=True, check_seismic=False,
        http_get=lambda u, t: (old_calls.append(u), clear_payload)[1], now=now,
    )
    assert old_calls == []
    assert old_env.weather_checked is False


def test_earthquake_seismic_and_corroboration_checks():
    now = datetime(2026, 11, 22, 13, 45, tzinfo=MANILA)
    quake_vision = _vision("Cracked concrete walls inside a store.")
    quake_ctx = ReportContext(
        description="Our house walls cracked after an earthquake.",
        report_time=now,
        location=ReportLocation(latitude=14.11, longitude=122.95),
    )
    assert should_check_seismic(quake_vision, quake_ctx, "geohazard_or_structural_damage")

    empty_usgs = json.dumps({"type": "FeatureCollection", "features": []}).encode()
    env_none = fetch_environmental_context(
        latitude=14.11, longitude=122.95, report_time=now,
        check_weather=False, check_seismic=True, nearby_same_event_reports=0,
        http_get=lambda _u, _t: empty_usgs, now=now,
    )
    flags = build_verification_flags(
        quake_vision, quake_ctx, environmental_context=env_none,
        likely_incident_type="geohazard_or_structural_damage",
    )
    quake_flag = next(f for f in flags if f.code == "uncorroborated_earthquake_report")
    assert quake_flag.confidence == "medium"
    assert "0" in " ".join(quake_flag.evidence)

    # Real USGS M4.6 event nearby -> no uncorroborated flag, exposes distance summary
    real_usgs = json.dumps({
        "type": "FeatureCollection",
        "features": [{
            "properties": {"mag": 4.6},
            "geometry": {"coordinates": [123.1, 14.3, 10.0]},
        }],
    }).encode()
    env_quake = fetch_environmental_context(
        latitude=14.11, longitude=122.95, report_time=now,
        check_weather=False, check_seismic=True, nearby_same_event_reports=0,
        http_get=lambda _u, _t: real_usgs, now=now,
    )
    assert env_quake.recent_earthquakes_count == 1
    assert env_quake.nearest_earthquake_summary is not None
    assert env_quake.nearest_earthquake_summary.startswith("M4.6 earthquake recorded ~")
    assert not any(
        f.code == "uncorroborated_earthquake_report"
        for f in build_verification_flags(quake_vision, quake_ctx, environmental_context=env_quake)
    )

    # Corroborated by another resident -> no uncorroborated flag even if USGS is 0 or offline
    corroborated_env = EnvironmentalContext(
        seismic_checked=True, recent_earthquakes_count=0, nearby_same_event_reports=1,
    )
    assert not any(
        f.code == "uncorroborated_earthquake_report"
        for f in build_verification_flags(quake_vision, quake_ctx, environmental_context=corroborated_env)
    )

    # Offline USGS + 0 nearby residents -> low-confidence fallback flag
    offline_env = fetch_environmental_context(
        latitude=14.11, longitude=122.95, report_time=now,
        check_weather=False, check_seismic=True, nearby_same_event_reports=0,
        http_get=lambda _u, _t: (_ for _ in ()).throw(OSError("offline")), now=now,
    )
    assert offline_env.seismic_checked is False
    offline_flags = build_verification_flags(quake_vision, quake_ctx, environmental_context=offline_env)
    offline_flag = next(f for f in offline_flags if f.code == "uncorroborated_earthquake_report")
    assert offline_flag.confidence == "low"
    assert "Live seismic feed: unavailable" in offline_flag.evidence
    clear_environmental_caches()


def test_adapter_wires_environmental_checks_and_deduplicates_fire_question():
    now = datetime(2026, 11, 22, 13, 33, tzinfo=MANILA)
    limited = WorkerFact(
        key="verification_limited_scene",
        value="An underexposed blurry view showing orange-red lighting without context.",
        source_id="media-0",
    )
    vision = _vision(
        "An underexposed, blurry view dominated by orange-red lighting and dark silhouettes.",
        facts=(limited,),
        signal_type="fire",
    )

    class Vision:
        def __init__(self, result):
            self._result = result

        def analyze(self, request):
            return self._result

    class Reasoning:
        def __init__(self, category: str):
            self._category = category

        def assess(self, request):
            return IncidentAssessment(
                accepted=True, provider=PROVIDER, overview="Possible hazard.",
                likely_incident_type=self._category, emergency_state="unclear_evidence",
                severity=0, urgency="unknown", confidence="high",
            )

    registry = EvidenceRegistry()
    registry.record_facts(conversation_id="c1", report_scope_id="s1", facts=(
        Fact(key="media_url:media-0", value="https://project.supabase.co/storage/v1/object/public/incident-media/fire.jpg", source_type="resident", source_id="r", confirmation_state=FactProvenance.RESIDENT_REPORTED),
        Fact(key="description", value="Photo report with 1 photo and no written description.", source_type="resident", source_id="r", confirmation_state=FactProvenance.RESIDENT_REPORTED),
    ))
    env_calls: list[dict] = []
    fire_port = RealVisionPort(
        gemini=Vision(vision), reasoning=Reasoning("fire"), registry=registry,
        environmental_checker=lambda **kw: env_calls.append(kw) or EnvironmentalContext(),
    )
    fire_result = fire_port.analyze(AnalyzeEvidence(
        effect_id="e1", conversation_id="c1", report_scope_id="s1", operation_id="o1",
        expected_state=WorkflowStatus.ANALYZING, created_at=now, media_ids=("media-0",),
    ))
    assert env_calls == []  # Non-flood, non-earthquake adds zero external calls.
    flags = fire_result.incident_assessment.verification_flags
    assert {f.code for f in flags} == {"photo_has_limited_scene_context", "night_photo_during_day"}
    questions = fire_result.incident_assessment.questions_to_improve_confidence
    assert len(questions) <= 4
    assert "What is producing the fire or smoke, and is it controlled?" in questions
    assert "Is there a fire happening now?" not in questions

    # Now test earthquake with a recorded M4.6 USGS match adding responder context.
    registry.record_facts(conversation_id="c2", report_scope_id="s2", facts=(
        Fact(key="description", value="Wall cracked during the earthquake.", source_type="resident", source_id="r", confirmation_state=FactProvenance.RESIDENT_REPORTED),
        Fact(key="latitude", value="14.11", source_type="resident", source_id="r", confirmation_state=FactProvenance.RESIDENT_REPORTED),
        Fact(key="longitude", value="122.95", source_type="resident", source_id="r", confirmation_state=FactProvenance.RESIDENT_REPORTED),
    ))
    quake_port = RealVisionPort(
        gemini=Vision(vision), reasoning=Reasoning("geohazard_or_structural_damage"), registry=registry,
        environmental_checker=lambda **_kw: EnvironmentalContext(
            seismic_checked=True, recent_earthquakes_count=1,
            nearest_earthquake_summary="M4.6 earthquake recorded ~18 km away",
        ),
    )
    quake_result = quake_port.analyze(AnalyzeEvidence(
        effect_id="e2", conversation_id="c2", report_scope_id="s2", operation_id="o2",
        expected_state=WorkflowStatus.ANALYZING, created_at=now, media_ids=(),
    ))
    assert "Seismic context: M4.6 earthquake recorded ~18 km away." in quake_result.incident_assessment.responder_considerations
    assert not any(f.code == "uncorroborated_earthquake_report" for f in quake_result.incident_assessment.verification_flags)


def test_situational_context_reaches_gemini_before_assess_and_dynamic_questions_lead():
    from agent_k_display.views import to_admin_view
    from agent_k_tools.contracts import PersistedAssessment, SubmitReportInput
    from agent_k_tools.repo import FakeIncidentRepo
    from agent_k_workers.contracts import Contradiction

    now = datetime(2026, 11, 22, 13, 33, tzinfo=MANILA)
    repo = FakeIncidentRepo()
    repo.submit_incident(SubmitReportInput(
        conversation_id="c0",
        report_scope_id="s0",
        reporter_id="rep-1",
        reporter_name="Alex",
        reporter_age=28,
        description="Trash smoke near market",
        latitude=14.111,
        longitude=122.951,
        location_address="Daet",
        idempotency_key="idem-test-1",
        created_at=now - timedelta(minutes=25),
    ))
    db_ctx = repo.get_situational_db_context(
        latitude=14.11, longitude=122.95, report_time=now, reporter_id="rep-1",
    )
    assert "1 other incident(s) within 10 km" in db_ctx["area_summary"]
    assert "1 other report(s) in the past 7 days" in db_ctx["reporter_summary"]
    assert len(db_ctx["nearby_incidents"]) == 1

    captured_requests = []
    dynamic_questions = (
        "This photo looks dark though it was sent at 1:33 PM — when was it taken and what is burning?",
        "Is anyone near the burning structure unable to evacuate safely?",
    )
    dynamic_contradiction = Contradiction(
        description="The scene looks dark and nighttime-lit even though the report arrived at 1:33 PM PHT in clear weather.",
        items=("Photo lighting: dark/underexposed", "Submitted: 1:33 PM PHT", "Local weather: Clear sky"),
    )

    class Vision:
        def analyze(self, request):
            return _vision(
                "An underexposed blurry view with orange-red lighting and dark silhouettes.",
                facts=(
                    WorkerFact(
                        key="verification_limited_scene",
                        value="Tight underexposed view showing orange-red lighting.",
                        source_id="media-0",
                    ),
                ),
                signal_type="fire",
            )

    class Reasoning:
        def assess(self, request):
            captured_requests.append(request)
            return IncidentAssessment(
                accepted=True, provider=PROVIDER, overview="Possible fire requiring timing verification.",
                likely_incident_type="fire", emergency_state="unclear_evidence",
                severity=0, urgency="unknown", confidence="medium",
                contradictions=(dynamic_contradiction,),
                questions_to_improve_confidence=dynamic_questions,
            )

    registry = EvidenceRegistry()
    registry.record_facts(conversation_id="c3", report_scope_id="s3", facts=(
        Fact(key="media_url:media-0", value="https://project.supabase.co/storage/v1/object/public/incident-media/fire.jpg", source_type="resident", source_id="r", confirmation_state=FactProvenance.RESIDENT_REPORTED),
        Fact(key="description", value="Photo report with 1 photo and no written description.", source_type="resident", source_id="r", confirmation_state=FactProvenance.RESIDENT_REPORTED),
        Fact(key="latitude", value="14.11", source_type="resident", source_id="r", confirmation_state=FactProvenance.RESIDENT_REPORTED),
        Fact(key="longitude", value="122.95", source_type="resident", source_id="r", confirmation_state=FactProvenance.RESIDENT_REPORTED),
        Fact(key="reporter_id", value="rep-1", source_type="resident", source_id="r", confirmation_state=FactProvenance.RESIDENT_REPORTED),
        Fact(key="reporter_to_incident_distance_meters", value="3400", source_type="resident", source_id="r", confirmation_state=FactProvenance.RESIDENT_REPORTED),
    ))
    port = RealVisionPort(
        gemini=Vision(),
        reasoning=Reasoning(),
        registry=registry,
        related_report_retriever=repo,
        environmental_checker=lambda **_kw: EnvironmentalContext(
            weather_checked=True, weather_code=0, weather_label="Clear sky",
            current_precipitation_mm=0.0, past_24h_precipitation_mm=0.0,
            wind_speed_kmh=8.2, temperature_c=31.0,
        ),
    )
    result = port.analyze(AnalyzeEvidence(
        effect_id="e3", conversation_id="c3", report_scope_id="s3", operation_id="o3",
        expected_state=WorkflowStatus.ANALYZING, created_at=now, media_ids=("media-0",),
    ))
    assert len(captured_requests) == 1
    sc = captured_requests[0].report_context.situational_context
    assert sc is not None
    assert "1:33 PM PHT" in sc.local_report_time
    assert "Clear sky" in sc.local_weather
    assert "1 other incident(s)" in sc.database_area_summary
    assert "1 other report(s)" in sc.reporter_db_summary
    assert "3.4 km" in sc.device_pin_distance_note

    # Gemini's dynamic questions lead cleanly without canned fallback checklist padding.
    assert result.incident_assessment.questions_to_improve_confidence == dynamic_questions
    # Weather flag does NOT falsely fire on a fire report.
    assert not any(f.code == "weather_inconsistent_with_flood" for f in result.incident_assessment.verification_flags)

    # Admin view formats contradictions as clean human strings (never raw Python repr).
    view = to_admin_view(PersistedAssessment(
        incident_id="inc-1", assessment_version=1, is_current=True,
        created_at=now, assessment=result.incident_assessment,
    ))
    assert len(view.contradictions) == 1
    assert "description=" not in view.contradictions[0]
    assert "1:33 PM PHT" in view.contradictions[0]
    assert "Local weather: Clear sky" in view.contradictions[0]
