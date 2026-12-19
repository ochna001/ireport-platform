"""Resident-safe results of screening attached evidence before submission."""

from .intake_evidence import review_hints
from .models import CoordinatorState, FactProvenance, VisionAdvisory, VisionImageQuality


def media_review_warning(
    media_ids: tuple[str, ...], advisory: VisionAdvisory | None, classification: str | None,
) -> str | None:
    if not media_ids:
        return None
    assessment = advisory.incident_assessment if advisory else None
    credibility_flags = {
        "photo_shows_media_playback", "photo_may_show_staged_scene", "photo_may_be_synthetic",
        "image_may_be_reused", "photos_may_show_unrelated_locations",
    }
    if assessment and any(flag.code in credibility_flags for flag in assessment.verification_flags):
        return "credibility"
    if advisory and (
        (assessment and (assessment.emergency_state == "normal_non_emergency"
                         or assessment.likely_incident_type == "normal_or_non_emergency"))
        or classification == "normal_or_non_emergency"
        or any(signal.incident_type == "normal_or_non_emergency" and signal.confidence >= 0.8
               and not signal.uncertain for signal in advisory.incident_type_signals)
    ):
        return "non_emergency"
    if advisory is None or not set(media_ids).issubset(
        photo.media_id for photo in advisory.photo_observations if photo.accepted
    ):
        return "unavailable"
    return None


def video_needs_context(state: CoordinatorState) -> bool:
    """Request context for an inconclusive clip without treating it as suspicious."""
    if not state.vision_advisory:
        return False
    resident_facts = {fact.key: fact.value for fact in state.facts if fact.confirmation_state in {
        FactProvenance.RESIDENT_REPORTED, FactProvenance.RESIDENT_CONFIRMED,
    }}
    description = resident_facts.get("description", "").strip()
    if "no written description" not in description.casefold() and (
        (len(description) >= 10 and len(description.split()) >= 2)
        or review_hints(None, resident_sources=(("description", description),))
    ):
        return False
    video_ids = {
        media_id for media_id in state.media_ids
        if resident_facts.get(f"media_url:{media_id}", "").split("?", 1)[0].split("#", 1)[0]
        .lower().endswith((".mp4", ".mov", ".webm"))
    }
    return any(
        item.media_id in video_ids and item.accepted
        and item.image_quality == VisionImageQuality.UNCLEAR
        for item in state.vision_advisory.photo_observations
    )
