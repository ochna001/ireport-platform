"""Stage 6 explainable consistency checks remain advisory and grounded."""

from datetime import datetime, timedelta, timezone

import pytest

from agent_k_core.models import WorkflowStatus
from agent_k_workers.contracts import (
    IncidentAssessment,
    IncidentTypeSignal,
    PhotoObservation,
    ProviderMetadata,
    RelatedReport,
    ReportContext,
    ReportCorrection,
    ReportHistoryEntry,
    ReportLocation,
    ReportPhoto,
    VerificationFlag,
    VisionWorkerResult,
    WorkerFact,
)
from agent_k_workers.normalize import to_phase1_vision_result
from agent_k_workers.verification import build_verification_flags


MANILA = timezone(timedelta(hours=8))
SUBMITTED = datetime(2026, 8, 7, 22, 42, tzinfo=MANILA)
PROVIDER = ProviderMetadata(provider="test", model="deterministic")


def _evidence() -> VisionWorkerResult:
    return VisionWorkerResult(
        accepted=True,
        candidate_facts=(
            WorkerFact(
                key="display_context",
                value="video playback on a television screen in daylight",
                source_id="photo-1",
            ),
        ),
        incident_type_signals=(
            IncidentTypeSignal(
                incident_type="normal_or_non_emergency",
                confidence=0.91,
                source="gemini",
            ),
        ),
        photo_observations=(
            PhotoObservation(
                media_id="photo-1",
                accepted=True,
                grounded_description="A daytime video playback is visible on a TV screen.",
                candidate_facts=(
                    WorkerFact(
                        key="visible_location",
                        value="Daet Public Market",
                        source_id="photo-1",
                    ),
                ),
                provider=PROVIDER,
            ),
            PhotoObservation(
                media_id="photo-2",
                accepted=True,
                grounded_description="A different roadside scene is visible.",
                candidate_facts=(
                    WorkerFact(
                        key="visible_location",
                        value="Labo Municipal Hall",
                        source_id="photo-2",
                    ),
                ),
                provider=PROVIDER,
            ),
        ),
        provider=PROVIDER,
    )


def _context() -> ReportContext:
    return ReportContext(
        description="There is a live fire here now.",
        ordered_photos=(
            ReportPhoto(
                media_id="photo-1",
                position=0,
                captured_at=SUBMITTED - timedelta(hours=30),
            ),
            ReportPhoto(media_id="photo-2", position=1),
        ),
        report_time=SUBMITTED,
        reporter_to_incident_distance_meters=8_400,
        corrections=(
            ReportCorrection(text="Correction: the incident is beside the market, not the school."),
        ),
        related_reports=(
            RelatedReport(
                reference="INC-2026-00012",
                relationship_category="possible_duplicate",
                matching_signals=("exact image media hash match",),
            ),
        ),
        history=(
            ReportHistoryEntry(event="media hash match", detail="Same image in INC-2026-00012"),
        ),
    )


def test_all_stage6_consistency_checks_are_verification_flags():
    flags = build_verification_flags(_evidence(), _context())
    codes = {flag.code for flag in flags}

    assert codes == {
        "reported_location_far_from_device",
        "photo_timestamp_inconsistent",
        "daylight_photo_at_night",
        "photos_may_show_unrelated_locations",
        "description_may_conflict_with_photo",
        "photo_shows_media_playback",
        "image_may_be_reused",
        "reports_may_be_duplicates",
        "resident_correction_supersedes_fact",
    }
    assert all(flag.message.startswith("Verification suggested:") for flag in flags)
    assert all("fraud" not in flag.message.casefold() for flag in flags)
    daylight = next(flag for flag in flags if flag.code == "daylight_photo_at_night")
    assert "10:42 PM" in daylight.message
    assert "older photo" in daylight.message


def test_missing_or_weak_context_does_not_create_flags():
    evidence = VisionWorkerResult(accepted=False, provider=PROVIDER)
    assert build_verification_flags(evidence, ReportContext()) == ()


def _night_evidence(value="outdoor_night", *, confidence="medium", accepted=True):
    return VisionWorkerResult(
        accepted=True, provider=PROVIDER,
        photo_observations=(PhotoObservation(
            media_id="night-photo", accepted=accepted, provider=PROVIDER,
            grounded_description="An outdoor street with a night sky is visible.",
            candidate_facts=(WorkerFact(
                key="scene_lighting", value=value, source_id="night-photo",
                confidence_band=confidence,
            ),),
        ),),
    )


@pytest.mark.parametrize("hour", [14, 15, 16])
def test_outdoor_night_photo_in_afternoon_is_advisory_and_uses_philippine_time(hour):
    # The same UTC afternoon submission must be evaluated in Philippine time.
    submitted = SUBMITTED.replace(hour=hour).astimezone(timezone.utc)
    flags = build_verification_flags(_night_evidence(), ReportContext(report_time=submitted))
    flag, = flags
    assert flag.code == "night_photo_during_day"
    assert f"{hour - 12}:42 PM" in flag.message
    assert "does not establish a false report" in flag.message
    assert "night-photo" in " ".join(flag.evidence)
    assert flag.confidence == "medium"


@pytest.mark.parametrize("hour", [5, 7, 17, 19, 22])
def test_night_photo_outside_broad_daylight_is_not_flagged(hour):
    assert build_verification_flags(
        _night_evidence(), ReportContext(report_time=SUBMITTED.replace(hour=hour)),
    ) == ()


@pytest.mark.parametrize("value,confidence,accepted", [
    ("dark indoor room", "high", True),
    ("outdoor_daylight", "high", True),
    ("not outdoor_night", "high", True),
    ("unknown", "medium", True),
    ("outdoor_night", "low", True),
    ("outdoor_night", "high", False),
])
def test_darkness_negation_and_uncertain_lighting_do_not_establish_night(value, confidence, accepted):
    evidence = _night_evidence(value, confidence=confidence, accepted=accepted)
    assert build_verification_flags(evidence, ReportContext(report_time=SUBMITTED.replace(hour=15))) == ()


def test_missing_time_unrelated_media_and_conflicting_lighting_do_not_create_night_flag():
    evidence = _night_evidence()
    assert build_verification_flags(evidence, ReportContext()) == ()
    photo = evidence.photo_observations[0]
    fact = photo.candidate_facts[0]
    for additional in (
        (fact.model_copy(update={"source_id": "unrelated-photo"}),),
        (fact, fact.model_copy(update={"value": "outdoor_daylight"})),
    ):
        changed = evidence.model_copy(update={"photo_observations": (photo.model_copy(update={"candidate_facts": additional}),)})
        assert build_verification_flags(changed, ReportContext(report_time=SUBMITTED.replace(hour=15))) == ()


def test_older_night_photo_remains_supporting_context_rather_than_a_fraud_finding():
    submitted = SUBMITTED.replace(hour=15)
    context = ReportContext(
        report_time=submitted,
        description="This photo was taken last night. The incident is still ongoing.",
        ordered_photos=(ReportPhoto(media_id="night-photo", position=0, captured_at=submitted - timedelta(hours=18)),),
    )
    flags = build_verification_flags(_night_evidence(), context)
    assert [flag.code for flag in flags] == ["night_photo_during_day"]
    assert "earlier photo" in flags[0].message
    assert "whether the incident is still happening" in flags[0].message


def test_description_location_mismatch_is_flagged():
    context = ReportContext(
        description="subog sa daet",
        location=ReportLocation(address="Del Carmen, Talisay"),
    )

    flags = build_verification_flags(
        VisionWorkerResult(accepted=True, provider=PROVIDER),
        context,
    )

    flag = next(
        flag for flag in flags
        if flag.code == "description_may_conflict_with_reported_location"
    )
    assert "daet" in " ".join(flag.evidence).casefold()
    assert "talisay" in " ".join(flag.evidence).casefold()


def test_matching_description_location_is_not_flagged():
    context = ReportContext(
        description="subog sa Talisay",
        location=ReportLocation(address="Del Carmen, Talisay"),
    )

    flags = build_verification_flags(
        VisionWorkerResult(accepted=True, provider=PROVIDER),
        context,
    )

    assert not any(
        flag.code == "description_may_conflict_with_reported_location"
        for flag in flags
    )


def test_verification_flags_survive_the_core_boundary():
    flag = VerificationFlag(
        code="photo_shows_media_playback",
        message="Verification suggested: the photo may show media playback.",
        evidence=("photo-1",),
        confidence="high",
    )
    assessment = IncidentAssessment(
        accepted=True,
        overview="The visible scene may be displayed media.",
        emergency_state="normal_non_emergency",
        severity=0,
        urgency="routine",
        confidence="high",
        verification_flags=(flag,),
        reasoning=(
            {
                "conclusion": "Displayed media",
                "evidence": ("photo-1",),
                "explanation": "The display context is visible.",
            },
        ),
        provider=PROVIDER,
    )
    worker = VisionWorkerResult(
        accepted=True,
        provider=PROVIDER,
        incident_assessment=assessment,
    )

    event = to_phase1_vision_result(
        worker,
        event_id="vision-1",
        conversation_id="conversation-1",
        created_at=SUBMITTED,
        report_scope_id="scope-1",
        operation_id="op-1",
        expected_state=WorkflowStatus.ANALYZING,
    )

    core_flag = event.incident_assessment.verification_flags[0]
    assert core_flag.code == "photo_shows_media_playback"
    assert core_flag.confidence == "high"
