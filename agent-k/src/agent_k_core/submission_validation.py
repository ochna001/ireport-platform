"""Resident-safe checks shared by review and the final submission gate."""

import math

from .media_provenance import GALLERY_UPLOAD_REASONS
from .models import Fact, FactProvenance


def submission_validation_error(facts: tuple[Fact, ...]) -> str | None:
    # Match the submission mapper's provenance precedence; recency breaks ties.
    priority = {FactProvenance.RESIDENT_REPORTED: 1, FactProvenance.RESIDENT_CONFIRMED: 2,
        FactProvenance.DETERMINISTICALLY_VERIFIED: 3, FactProvenance.AUTHORITATIVE: 4}
    resident = [fact for fact in facts if fact.confirmation_state in priority]
    def score(fact):
        return max(priority[fact.confirmation_state], 2 if fact.source_type == "resident_message" else 0)
    values = {fact.key: fact.value.strip() for fact in sorted(resident, key=score)}
    # Missing facts still follow the coordinator's existing completeness policy.
    # Validate the latest resident value, never a model candidate or an old value.
    if "description" in values and not 10 <= len(values["description"]) <= 4000:
        return "Describe what happened using 10–4,000 characters. Open Edit details to add where you saw it or what help is needed."
    if "reporter_name" in values and not 2 <= len(values["reporter_name"]) <= 100:
        return "Check your name. Use 2–100 characters before sending."
    if "reporter_age" in values:
        age = values["reporter_age"]
        if not age.isascii() or not age.isdigit() or not 13 <= int(age) <= 120:
            return "Check your age. It must be a whole number from 13 to 120."
    for key, lower, upper in (("latitude", 4, 22), ("longitude", 116, 127)):
        if key in values:
            try:
                coordinate = float(values[key])
            except ValueError:
                coordinate = float("nan")
            if not math.isfinite(coordinate) or not lower <= coordinate <= upper:
                return "Check the incident address and pin in Edit details before sending. Your draft is still saved."
    urls = values.get("media_urls", "").split(",")
    if not any(url.strip() for url in urls):
        urls = [value for key, value in values.items() if key.startswith("media_url:")]
    attached_urls = {url.strip() for url in urls if url.strip()}
    if len(attached_urls) > 10:
        return "A report can include up to 10 photos and videos. Open Edit details to remove extra attachments."
    for key, url in values.items():
        if key.startswith("media_url:") and url in attached_urls:
            media_id = key.removeprefix("media_url:")
            if (values.get(f"photo_source:{media_id}") == "gallery"
                    and values.get(f"gallery_upload_reason:{media_id}") not in GALLERY_UPLOAD_REASONS):
                return "Choose a source for each gallery photo. Open Edit details to reattach the photo or remove it before sending."
    return None
