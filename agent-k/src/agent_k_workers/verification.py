"""Deterministic, explainable consistency checks for incident evidence.

These checks identify facts a human may want to verify.  They do not classify
intent, make fraud findings, reject reports, or mutate authoritative data.
"""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone

from .contracts import ReportContext, VerificationFlag, VisionWorkerResult
from .environmental_checks import EnvironmentalContext, should_check_seismic, should_check_weather


LOCATION_DISTANCE_THRESHOLD_METERS = 2_000.0
PHOTO_AGE_THRESHOLD_SECONDS = 24 * 60 * 60
PHOTO_FUTURE_TOLERANCE_SECONDS = 5 * 60
REPORT_LOCAL_TIMEZONE = timezone(timedelta(hours=8), name="Asia/Manila")
# Explicit positive visual cues, not a keyword search over arbitrary prose.
# These remain model observations; the code only ensures they survive synthesis.
SCENE_REVIEW_KEYS = {
    "verification_staged_scene": (
        "photo_may_show_staged_scene",
        "visible cues may indicate acting, a drill, or a staged scene. Confirm whether a real incident is happening now at the reported location; these cues do not prove a false report.",
    ),
    "verification_synthetic_media": (
        "photo_may_be_synthetic",
        "visible rendering or manipulation cues need review. Image appearance alone cannot establish whether the report is genuine.",
    ),
    "verification_limited_scene": (
        "photo_has_limited_scene_context",
        "the image does not show enough surroundings to establish the hazard's source or extent. A tight view does not prove a fake report; request context or a wider view only if safe.",
    ),
}
LOCATION_CUE_TERMS = frozenset({
    "in", "at", "near", "beside", "along", "from", "inside", "outside", "sa",
})
# The check is intentionally limited to recognizable place names.  A generic
# phrase such as "near a house" is not enough evidence to call the structured
# address contradictory, while "sa Daet" is a useful location claim to verify.
KNOWN_PLACE_TOKENS = frozenset({
    "basud", "camarines", "capalonga", "daet", "elena", "jose", "labo",
    "lorenzo", "mercedes", "norte", "paracale", "panganiban", "ruiz",
    "talisay", "vicente", "vinzons",
})


def _flag(code, message, *evidence, confidence="medium") -> VerificationFlag:
    return VerificationFlag(
        code=code,
        message=f"Verification suggested: {message}",
        evidence=tuple(item for item in evidence if item),
        confidence=confidence,
    )


def _aware_delta_seconds(first: datetime, second: datetime) -> float | None:
    if (first.tzinfo is None) != (second.tzinfo is None):
        return None
    return (first - second).total_seconds()


def _report_local_time(value: datetime) -> datetime:
    """Use Philippine local time for the current iReport capstone deployment."""
    if value.tzinfo is None:
        return value
    return value.astimezone(REPORT_LOCAL_TIMEZONE)


def _photo_text(result: VisionWorkerResult) -> str:
    parts: list[str] = []
    for observation in result.photo_observations:
        if observation.grounded_description:
            parts.append(observation.grounded_description)
        parts.extend(f"{fact.key} {fact.value}" for fact in observation.candidate_facts)
    parts.extend(f"{fact.key} {fact.value}" for fact in result.candidate_facts)
    return " ".join(parts).casefold()


def _looks_like_daylight(result: VisionWorkerResult) -> bool:
    text = _photo_text(result)
    markers = (
        "daylight", "daytime", "bright sun", "sunlit", "sunny sky",
        "blue sky", "broad daylight", "morning light", "afternoon light",
    )
    return any(marker in text for marker in markers)


def _outdoor_night_photos(result: VisionWorkerResult) -> tuple[str, ...]:
    """Use explicit per-photo lighting observations, never darkness keywords.

    Indoor darkness, exposure, negated descriptions, and uncertain observations
    cannot establish nighttime. A conflicting daylight observation also makes
    that photo unsuitable for this check.
    """
    accepted_ids = {photo.media_id for photo in result.photo_observations if photo.accepted}
    lighting: dict[str, set[str]] = {}
    facts = (*result.candidate_facts, *(fact for photo in result.photo_observations if photo.accepted for fact in photo.candidate_facts))
    for fact in facts:
        if (fact.key == "scene_lighting" and fact.source_id in accepted_ids
                and fact.confidence_band != "low"):
            lighting.setdefault(fact.source_id, set()).add(fact.value.strip().casefold())
    return tuple(media_id for media_id, values in lighting.items() if values == {"outdoor_night"})


_INDOOR_MARKERS = (
    "indoor", "inside a", "inside the", "living room", "bedroom", "kitchen",
    "bathroom", "hallway", "ceiling", "office", "interior", "garage", "dark room",
)
_DARK_NIGHT_MARKERS = (
    "underexposed", "dark silhouettes", "bright spots in the distance", "nighttime",
    "night sky", "pitch dark", "dark street", "dark surroundings", "orange-red illumination",
    "orange-red lighting", "dark environment", "night-time", "at night",
)


def _possible_night_photos(
    result: VisionWorkerResult,
    *,
    already_flagged: set[str],
) -> tuple[tuple[str, str], ...]:
    """Flag explicit possible_night or dark non-indoor nighttime-style scenes."""
    accepted_photos = [
        photo for photo in result.photo_observations
        if photo.accepted and photo.media_id not in already_flagged
    ]
    if not accepted_photos:
        return ()

    accepted_ids = {photo.media_id for photo in accepted_photos}
    lighting: dict[str, set[str]] = {}
    all_facts = (
        *result.candidate_facts,
        *(fact for photo in accepted_photos for fact in photo.candidate_facts),
    )
    for fact in all_facts:
        if fact.key == "scene_lighting" and fact.source_id in accepted_ids:
            lighting.setdefault(fact.source_id, set()).add(
                f"{fact.confidence_band}:{fact.value.strip().casefold()}"
            )

    findings: list[tuple[str, str]] = []
    for photo in accepted_photos:
        media_id = photo.media_id
        # Explicit scene_lighting (including unrelated-source guard) takes precedence.
        has_any_lighting_fact = media_id in lighting or any(
            fact.key == "scene_lighting" for fact in photo.candidate_facts
        )
        if media_id in lighting:
            raw_values = {entry.split(":", 1)[1] for entry in lighting[media_id]}
            non_low = {
                entry.split(":", 1)[1]
                for entry in lighting[media_id]
                if not entry.startswith("low:")
            }
            if non_low == {"possible_night"} and raw_values == {"possible_night"}:
                findings.append((media_id, "medium"))
            continue
        if has_any_lighting_fact:
            continue

        parts = [
            photo.grounded_description or "",
            *(
                fact.value for fact in all_facts
                if fact.source_id == media_id and fact.key == "verification_limited_scene"
            ),
        ]
        text = " ".join(parts).casefold()
        if not text:
            continue
        if any(marker in text for marker in _INDOOR_MARKERS):
            continue
        if re.search(r"\b(?:not night|not nighttime|not taken at night|daylight|daytime|bright sun|sunlit|sunny|blue sky|morning light|afternoon light)\b", text):
            continue
        if any(marker in text for marker in _DARK_NIGHT_MARKERS):
            findings.append((media_id, "low"))
    return tuple(findings)


def _looks_like_media_playback(result: VisionWorkerResult) -> bool:
    text = _photo_text(result)
    markers = (
        "video playback", "video player", "media player", "playback screen",
        "screen displaying", "screen showing", "displayed media", "movie scene",
        "film scene", "video game", "gameplay", "game screen", "tv broadcast",
        "television broadcast", "on-screen content",
    )
    return any(marker in text for marker in markers)


def _tokens(value: str) -> set[str]:
    return {
        token for token in re.findall(r"[a-z0-9]+", value.casefold())
        if len(token) > 2 and token not in {"the", "near", "beside", "photo", "image"}
    }


def _description_location_tokens(description: str) -> set[str]:
    """Extract recognizable place-name tokens following a location cue."""
    words = re.findall(r"[a-z0-9]+", description.casefold())
    mentions: set[str] = set()
    for index, word in enumerate(words):
        if word not in LOCATION_CUE_TERMS:
            continue
        mentions.update(
            token for token in words[index + 1:]
            if token in KNOWN_PLACE_TOKENS
        )
    return mentions


def _description_location_conflict(context: ReportContext) -> tuple[str, ...]:
    if context.location is None or not context.location.address or not context.description:
        return ()
    mentioned_places = _description_location_tokens(context.description)
    if not mentioned_places:
        return ()
    address_places = _tokens(context.location.address) & KNOWN_PLACE_TOKENS
    if mentioned_places & address_places:
        return ()
    return (
        f"description: {context.description}",
        f"recorded address: {context.location.address}",
    )


def _photo_location_values(result: VisionWorkerResult) -> list[tuple[str, str]]:
    values: list[tuple[str, str]] = []
    for observation in result.photo_observations:
        for fact in observation.candidate_facts:
            key = fact.key.casefold()
            if any(term in key for term in ("location", "address", "landmark", "place")):
                values.append((observation.media_id, fact.value))
    return values


def _photos_have_unrelated_locations(result: VisionWorkerResult) -> tuple[str, ...]:
    locations = _photo_location_values(result)
    for index, (first_id, first_value) in enumerate(locations):
        for second_id, second_value in locations[index + 1:]:
            if first_id == second_id:
                continue
            first_tokens = _tokens(first_value)
            second_tokens = _tokens(second_value)
            if first_tokens and second_tokens and not (first_tokens & second_tokens):
                return (f"{first_id}: {first_value}", f"{second_id}: {second_value}")
    for contradiction in result.contradictions:
        text = f"{contradiction.description} {' '.join(contradiction.items)}".casefold()
        if "location" in text and any(term in text for term in ("different", "unrelated", "separate")):
            return (contradiction.description, *contradiction.items)
    return ()


def _description_conflict(result: VisionWorkerResult, context: ReportContext) -> tuple[str, ...]:
    for contradiction in result.contradictions:
        text = f"{contradiction.description} {' '.join(contradiction.items)}".casefold()
        if any(term in text for term in ("description", "resident", "reported", "claim")):
            return (contradiction.description, *contradiction.items)

    description = (context.description or "").casefold()
    emergency_words = ("fire", "flame", "crash", "flood", "injured", "collapse", "emergency")
    claimed_emergency = any(word in description for word in emergency_words)
    confident_signals = [
        signal.incident_type for signal in result.incident_type_signals
        if not signal.uncertain and signal.confidence >= 0.7
    ]
    if claimed_emergency and confident_signals and set(confident_signals) == {"normal_or_non_emergency"}:
        return (context.description or "resident description", "vision: normal_or_non_emergency")
    return ()


def build_verification_flags(
    result: VisionWorkerResult,
    context: ReportContext | None,
    *,
    environmental_context: EnvironmentalContext | None = None,
    likely_incident_type: str | None = None,
) -> tuple[VerificationFlag, ...]:
    """Return stable advisory flags grounded only in supplied context/evidence."""
    if context is None:
        context = ReportContext()
    flags: list[VerificationFlag] = []
    gallery = [photo for photo in context.ordered_photos if photo.photo_source == "gallery"]
    if gallery:
        flags.append(_flag(
            "gallery_photo_needs_verification",
            "confirm whether the gallery photos show the reported incident and current danger via callback or resident chat.",
            *(f"Photo {photo.position + 1}: {'recent camera timestamp' if photo.gallery_recent else 'older or missing reliable camera timestamp'}"
              for photo in gallery),
        ))

    scene_evidence: dict[str, list[str]] = {}
    scene_sources: dict[str, set[str]] = {}
    facts = (*result.candidate_facts, *(fact for photo in result.photo_observations for fact in photo.candidate_facts))
    media_ids = {photo.media_id for photo in result.photo_observations}
    for fact in facts:
        if fact.key not in SCENE_REVIEW_KEYS or (media_ids and fact.source_id not in media_ids):
            continue
        # The prompt omits absent findings; tolerate simple absent values from
        # providers without turning them into allegations.
        value = fact.value.strip()
        if (value.casefold() in {"none", "unknown", "no", "false", "yes", "true"}
                or re.match(r"^(?:no|not|without|unknown|unclear|cannot|can't|unable)\b", value, re.I)):
            continue
        scene_evidence.setdefault(fact.key, []).append(f"{fact.source_id}: {fact.value}")
        scene_sources.setdefault(fact.key, set()).add(fact.source_type)
    for key, evidence in scene_evidence.items():
        code, message = SCENE_REVIEW_KEYS[key]
        # The experimental SigLIP context head is intentionally a weak second
        # opinion. Keep its solo advisory low-confidence; a separate vision
        # provider can corroborate it, but neither result proves report truth.
        confidence = (
            "low"
            if scene_sources.get(key) == {"siglip2_auxiliary_head"}
            else "medium"
        )
        flags.append(_flag(code, message, *dict.fromkeys(evidence), confidence=confidence))

    distance = context.reporter_to_incident_distance_meters
    if distance is not None and distance >= LOCATION_DISTANCE_THRESHOLD_METERS:
        flags.append(_flag(
            "reported_location_far_from_device",
            f"the reported incident location is about {distance / 1000:.1f} km from the device location. Please confirm the incident location.",
            f"device-to-incident distance: {distance:.0f} meters",
        ))

    if context.report_time is not None:
        for photo in context.ordered_photos:
            if photo.captured_at is None:
                continue
            reference_time = photo.attached_at or context.report_time
            delta = _aware_delta_seconds(reference_time, photo.captured_at)
            if delta is None:
                continue
            event_label = "attachment" if photo.attached_at else "submission"
            time_label = "attached" if photo.attached_at else "submitted"
            if delta > PHOTO_AGE_THRESHOLD_SECONDS:
                flags.append(_flag(
                    "photo_timestamp_inconsistent",
                    f"photo {photo.media_id} appears to have been captured {delta / 3600:.1f} hours before {event_label}. It may be an older photo.",
                    f"captured: {photo.captured_at.isoformat()}",
                    f"{time_label}: {reference_time.isoformat()}",
                    confidence="high",
                ))
                break
            if delta < -PHOTO_FUTURE_TOLERANCE_SECONDS:
                flags.append(_flag(
                    "photo_timestamp_inconsistent",
                    f"photo {photo.media_id} has a capture time later than the {event_label} time. Please verify the device clock and photo metadata.",
                    f"captured: {photo.captured_at.isoformat()}",
                    f"{time_label}: {reference_time.isoformat()}",
                    confidence="high",
                ))
                break

        local_report_time = _report_local_time(context.report_time)
        followup_ids = {photo.media_id for photo in context.ordered_photos if photo.attached_at}
        original_lighting = result if not followup_ids else result.model_copy(update={
            "photo_observations": tuple(photo for photo in result.photo_observations if photo.media_id not in followup_ids),
            "candidate_facts": tuple(
                fact for fact in result.candidate_facts if fact.source_id and fact.source_id not in followup_ids
            ),
        })
        # Broad daylight in the Philippines, away from dawn/dusk. This is a
        # consistency cue; neither the upload time nor the model dates a photo.
        if 8 <= local_report_time.hour < 17:
            night_ids = _outdoor_night_photos(original_lighting)
            for media_id in night_ids:
                flags.append(_flag(
                    "night_photo_during_day",
                    f"photo {media_id} has visible outdoor nighttime cues, while the report was submitted at {local_report_time.strftime('%I:%M %p').lstrip('0')} Philippine time. It may be an earlier photo; confirm when it was taken and whether the incident is still happening. This does not establish a false report.",
                    f"{media_id}: scene_lighting=outdoor_night (model observation)",
                    f"submitted: {context.report_time.isoformat()}",
                    confidence="medium",
                ))
            for media_id, conf in _possible_night_photos(original_lighting, already_flagged=set(night_ids)):
                flags.append(_flag(
                    "night_photo_during_day",
                    f"photo {media_id} looks dark or possibly taken at night, while the report was submitted at {local_report_time.strftime('%I:%M %p').lstrip('0')} Philippine time. Confirm when it was taken and whether this is indoors or an earlier photo. This does not establish a false report.",
                    f"{media_id}: dark or possible nighttime visual cues",
                    f"submitted: {context.report_time.isoformat()}",
                    confidence=conf,
                ))
        if local_report_time.hour >= 20 or local_report_time.hour < 5:
            if _looks_like_daylight(original_lighting):
                flags.append(_flag(
                    "daylight_photo_at_night",
                    f"the image appears to have been captured during daylight, while the report was submitted at {local_report_time.strftime('%I:%M %p').lstrip('0')}. This may be an older photo.",
                    "vision evidence indicates daylight",
                    f"submitted: {context.report_time.isoformat()}",
                    confidence="medium",
                ))

    unrelated_locations = _photos_have_unrelated_locations(result)
    if unrelated_locations:
        flags.append(_flag(
            "photos_may_show_unrelated_locations",
            "different photos contain location cues that do not appear to match. Please confirm that all photos belong to this report.",
            *unrelated_locations,
        ))

    conflict = _description_conflict(result, context)
    if conflict:
        flags.append(_flag(
            "description_may_conflict_with_photo",
            "the resident description and visible evidence may not agree. Please review both before relying on the classification.",
            *conflict,
        ))

    location_conflict = _description_location_conflict(context)
    if location_conflict:
        flags.append(_flag(
            "description_may_conflict_with_reported_location",
            "the description mentions a place that does not appear in the structured incident address. Please confirm the incident location.",
            *location_conflict,
        ))

    if _looks_like_media_playback(result):
        flags.append(_flag(
            "photo_shows_media_playback",
            "the apparent event may be content shown on a phone, monitor, television, game, movie, or video rather than a live scene.",
            "vision evidence indicates displayed or replayed media",
            confidence="high",
        ))

    reused_refs: list[str] = []
    for related in context.related_reports:
        signals = " ".join(related.matching_signals).casefold()
        if any(term in signals for term in ("exact image", "same image", "media hash", "reused image")):
            reused_refs.append(related.reference)
    for entry in context.history:
        text = f"{entry.event} {entry.detail or ''}".casefold()
        if any(term in text for term in ("image reused", "same image", "media hash match")):
            reused_refs.append(entry.detail or entry.event)
    if reused_refs:
        flags.append(_flag(
            "image_may_be_reused",
            "an image appears to match media attached to another report. Please verify whether it documents the same event or was reused for context.",
            *tuple(dict.fromkeys(reused_refs)),
            confidence="high",
        ))

    duplicates = tuple(
        related.reference for related in context.related_reports
        if related.relationship_category == "possible_duplicate"
    )
    if duplicates:
        flags.append(_flag(
            "reports_may_be_duplicates",
            "one or more nearby reports may describe the same incident. Human review is needed before linking or merging anything.",
            *duplicates,
        ))

    if (
        environmental_context is not None
        and environmental_context.weather_checked
        and should_check_weather(result, context, likely_incident_type)
    ):
        code = environmental_context.weather_code
        current_mm = environmental_context.current_precipitation_mm or 0.0
        past_24h_mm = environmental_context.past_24h_precipitation_mm or 0.0
        if code is not None and code <= 3 and current_mm < 0.2 and past_24h_mm < 1.0:
            label = environmental_context.weather_label or f"Weather code {code}"
            flags.append(_flag(
                "weather_inconsistent_with_flood",
                f"local weather near this location is {label.lower()} with only {past_24h_mm:.1f} mm of rain in the past 24 hours, which conflicts with rain-driven flooding. Confirm whether this is localized drainage/pipe runoff or an older photo.",
                f"Local weather: {label}",
                f"Past 24h rainfall: {past_24h_mm:.1f} mm",
                confidence="medium",
            ))

    if environmental_context is not None and should_check_seismic(result, context, likely_incident_type):
        if (
            environmental_context.seismic_checked
            and (environmental_context.recent_earthquakes_count or 0) == 0
            and environmental_context.nearby_same_event_reports == 0
        ):
            flags.append(_flag(
                "uncorroborated_earthquake_report",
                "no earthquake (M3.0+ within 250 km in the past 24 hours) was recorded in USGS seismic data, and no other nearby residents have reported shaking or damage. Confirm when this damage occurred and whether it is a localized structural issue or older damage.",
                "USGS seismic records (250 km, 24h): 0 events M3.0+",
                "Other nearby resident reports: 0",
                confidence="medium",
            ))
        elif (
            not environmental_context.seismic_checked
            and environmental_context.nearby_same_event_reports == 0
        ):
            flags.append(_flag(
                "uncorroborated_earthquake_report",
                "no other nearby residents have reported an earthquake or shaking recently. Confirm when this damage occurred and whether it is older damage or a localized structural issue.",
                "Other nearby resident reports: 0",
                "Live seismic feed: unavailable",
                confidence="low",
            ))

    if context.corrections:
        latest = context.corrections[-1]
        flags.append(_flag(
            "resident_correction_supersedes_fact",
            "a resident correction supersedes an earlier reported detail. Use the correction while preserving the original fact in history.",
            latest.text,
            confidence="high",
        ))

    return tuple(flags)
