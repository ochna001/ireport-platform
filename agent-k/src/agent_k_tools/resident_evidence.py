"""Read resident-authored evidence for an already authorized incident analysis."""
from __future__ import annotations
import math
import re
from agent_k_core.media_provenance import GALLERY_UPLOAD_REASONS, PHOTO_SOURCES


def read_resident_evidence(client, *, url, headers, timeout, incident_id):
    evidence = []
    # No dispatcher messages, generated summaries or related incidents enter
    # the resident assertion corpus. Preserve message IDs and original wording.
    for table, columns, filters, body_key in (
        ("incident_messages", "id,body,media_urls,created_at,sender_id", {"sender_role": "eq.resident"}, "body"),
        ("incident_updates", "id,update_text,created_at,author_id", {"source": "in.(resident,citizen)"}, "update_text"),
    ):
        try:
            response = client.get(f"{url}/rest/v1/{table}", params={
                "select": columns, "incident_id": f"eq.{incident_id}",
                "order": "created_at.asc,id.asc", **filters,
            }, headers=headers, timeout=timeout)
            response.raise_for_status()
            for row in response.json():
                evidence.append({"source_id": f"{table}:{row['id']}",
                                 "text": str(row.get(body_key) or ""),
                                 "media_urls": list(dict.fromkeys([*(row.get("media_urls") or ()), *legacy_attachment_urls(str(row.get(body_key) or ""))])),
                                 "actor_id": row.get("sender_id") if table == "incident_messages" else row.get("author_id"),
                                 "created_at": row.get("created_at")})
        except Exception:
            # Do not treat an unreadable chat/update history as negative screening.
            evidence.append({"source_id": f"evidence_unavailable:{table}",
                             "text": "Evidence history could not be read; review resident updates manually.",
                             "media_urls": [], "created_at": None})
    if any(entry["media_urls"] for entry in evidence):
        try:
            response = client.get(f"{url}/rest/v1/incident_media_reviews", params={
                "select": "actor_id,media_url,photo_provenance",
                "incident_id": f"eq.{incident_id}", "photo_provenance": "not.is.null",
            }, headers=headers, timeout=timeout)
            response.raise_for_status()
            by_attachment = {(row["actor_id"], row["media_url"]): row["photo_provenance"]
                             for row in response.json()}
            for entry in evidence:
                actor_id = entry.get("actor_id")
                entry["photo_provenance_by_url"] = {
                    media_url: by_attachment[actor_id, media_url] for media_url in entry["media_urls"]
                    if (actor_id, media_url) in by_attachment
                }
        except Exception:
            # Text, images and legacy evidence remain readable during a schema upgrade.
            pass
    return tuple(evidence)


def legacy_attachment_urls(text: str) -> list[str]:
    """Read explicit attachment lines emitted by older resident builds."""
    result = []
    for line in text.splitlines():
        if line.strip().startswith(("Attached photo evidence:", "Attached follow-up evidence:")):
            result.extend(url.rstrip(",.;)") for url in re.findall(r"https://[^\s,]+", line))
    return list(dict.fromkeys(result))


def photo_provenance_values(media_id, metadata):
    values = {}
    if isinstance(metadata, dict):
        source = metadata.get("photo_source")
        reason = metadata.get("gallery_upload_reason")
        timestamp = metadata.get("captured_at")
        if source in PHOTO_SOURCES:
            values[f"photo_source:{media_id}"] = source
        if source == "gallery" and reason in GALLERY_UPLOAD_REASONS:
            values[f"gallery_upload_reason:{media_id}"] = reason
        if isinstance(timestamp, str) and timestamp:
            values[f"photo_captured_at:{media_id}"] = timestamp
    return values


def analysis_context_facts(content):
    from agent_k_core.models import Fact, FactProvenance
    source_id = str(content.get("id") or "incident")
    metadata = content.get("report_context")
    if not isinstance(metadata, dict):
        metadata = {}
    values = {key: value for key, value in metadata.items()
              if key in {"occurred_at_text", "incident_location_status"} or key.startswith("photo_captured_at:")}
    values["report_time"] = str(content.get("created_at") or "")
    values["incident_id"] = source_id
    if content.get("reporter_id"):
        values["reporter_id"] = str(content["reporter_id"])
    try:
        lat = content.get("latitude")
        lon = content.get("longitude")
        rlat = content.get("reporter_latitude")
        rlon = content.get("reporter_longitude")
        if None not in (lat, lon, rlat, rlon):
            p1, p2 = math.radians(float(lat)), math.radians(float(rlat))
            dp = math.radians(float(rlat) - float(lat))
            dl = math.radians(float(rlon) - float(lon))
            a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
            meters = 6_371_000.0 * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
            values["reporter_to_incident_distance_meters"] = f"{meters:.1f}"
    except (TypeError, ValueError):
        pass
    # Reconstructed media IDs must retain the metadata of the same URLs.
    def lookup(key, url):
        items = metadata.get(key)
        return items.get(url) if isinstance(items, dict) else None

    original_urls = content.get("media_urls") or ()
    followups = {}
    for entry in content.get("_response_evidence", ()):
        for url in entry.get("media_urls", ()):
            followups.setdefault(url, entry)
    urls = list(dict.fromkeys((*original_urls, *followups)))
    for index, url in enumerate(urls):
        media_id = f"media-{index}"
        if url in original_urls:
            photo_metadata = {
                "captured_at": lookup("capture_times_by_url", url),
                "photo_source": lookup("media_sources_by_url", url),
                "gallery_upload_reason": lookup("gallery_upload_reason", url),
            }
        else:
            entry = followups[url]
            photo_metadata = entry.get("photo_provenance_by_url", {}).get(url)
            if entry.get("created_at"):
                values[f"photo_attached_at:{media_id}"] = str(entry["created_at"])
        values.update(photo_provenance_values(media_id, photo_metadata))
    return tuple(Fact(key=key, value=str(value), source_type="incident_context", source_id=source_id,
        confirmation_state=FactProvenance.RESIDENT_REPORTED)
        for key, value in values.items() if value)
