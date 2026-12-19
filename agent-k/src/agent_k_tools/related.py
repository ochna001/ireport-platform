"""Deterministic related-report retrieval and relationship labelling.

Supabase supplies bounded candidate rows; this module ranks them without a
model.  The result is advisory evidence for assessment, never an incident
merge, status change, or duplicate decision.
"""

from __future__ import annotations

import math
import re
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


RelationshipCategory = Literal[
    "corroborating_report",
    "possible_duplicate",
    "potentially_unrelated_nearby_report",
]


class RelatedReportContract(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)


class RelatedReportQuery(RelatedReportContract):
    description: str = ""
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    location_address: str | None = None
    report_time: datetime
    incident_type: str | None = None
    exclude_incident_id: str | None = None
    visual_signature: dict[str, float] | None = None


class RelatedReportCandidate(RelatedReportContract):
    incident_id: str
    reference: str
    description: str = ""
    latitude: float | None = None
    longitude: float | None = None
    location_address: str | None = None
    reported_at: datetime
    incident_type: str | None = None
    status: str | None = None
    visual_signature: dict[str, float] | None = None


class RelatedReportMatch(RelatedReportContract):
    reference: str
    relationship_category: RelationshipCategory
    summary: str
    incident_type: str | None = None
    status: str | None = None
    distance_meters: float | None = Field(default=None, ge=0)
    minutes_apart: float = Field(ge=0)
    description_similarity: float = Field(ge=0, le=1)
    visual_similarity: float | None = Field(default=None, ge=0, le=1)
    shared_landmarks: tuple[str, ...] = ()
    matching_signals: tuple[str, ...] = ()
    reported_at: datetime
    explanation: str


_WORD = re.compile(r"[a-z0-9]+")
_STOPWORDS = frozenset({
    "a", "an", "and", "ang", "at", "ay", "by", "for", "from", "in", "is",
    "it", "may", "near", "ng", "on", "or", "sa", "the", "there", "this", "to",
    "visible", "with", "report", "incident", "road", "street", "barangay", "brgy",
    "municipality", "province", "camarines", "norte",
})


def _tokens(value: str | None) -> set[str]:
    return {word for word in _WORD.findall((value or "").casefold()) if len(word) > 2 and word not in _STOPWORDS}


def _jaccard(left: str | None, right: str | None) -> float:
    a, b = _tokens(left), _tokens(right)
    return len(a & b) / len(a | b) if a and b else 0.0


def _haversine(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    radius = 6_371_000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return radius * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def _cosine(left: dict[str, float] | None, right: dict[str, float] | None) -> float | None:
    if not left or not right:
        return None
    keys = set(left) | set(right)
    dot = sum(left.get(key, 0.0) * right.get(key, 0.0) for key in keys)
    norm_left = math.sqrt(sum(left.get(key, 0.0) ** 2 for key in keys))
    norm_right = math.sqrt(sum(right.get(key, 0.0) ** 2 for key in keys))
    return dot / (norm_left * norm_right) if norm_left and norm_right else None


def rank_related_reports(
    query: RelatedReportQuery,
    candidates: list[RelatedReportCandidate],
    *,
    max_results: int = 5,
) -> tuple[RelatedReportMatch, ...]:
    """Rank bounded candidates and label what the evidence does (not) support."""
    matches: list[tuple[float, RelatedReportMatch]] = []
    for candidate in candidates:
        if candidate.incident_id == query.exclude_incident_id:
            continue
        minutes = abs((query.report_time - candidate.reported_at).total_seconds()) / 60
        distance = None
        if None not in (query.latitude, query.longitude, candidate.latitude, candidate.longitude):
            distance = _haversine(
                query.latitude, query.longitude, candidate.latitude, candidate.longitude  # type: ignore[arg-type]
            )
        description_similarity = _jaccard(query.description, candidate.description)
        shared_landmarks = tuple(sorted(_tokens(query.location_address) & _tokens(candidate.location_address)))
        same_type = bool(query.incident_type and candidate.incident_type == query.incident_type)
        visual_similarity = _cosine(query.visual_signature, candidate.visual_signature)
        nearby = distance is not None and distance <= 1_500
        same_window = minutes <= 120
        semantic_match = description_similarity >= 0.22 or bool(shared_landmarks)
        text_only_related = (
            description_similarity >= 0.35
            and same_window
            and (same_type or description_similarity >= 0.60)
        )

        # Address-only retrieval remains useful when GPS is unavailable.  A row
        # with neither spatial/address overlap nor semantic evidence is omitted.
        if distance is not None and not nearby:
            continue
        if distance is None and not shared_landmarks and not text_only_related:
            continue

        duplicate_strength = sum((
            distance is not None and distance <= 400,
            minutes <= 20,
            description_similarity >= 0.55,
            bool(shared_landmarks),
            visual_similarity is not None and visual_similarity >= 0.92,
        ))
        corroboration_strength = sum((
            nearby,
            same_window,
            same_type,
            semantic_match,
            visual_similarity is not None and visual_similarity >= 0.75,
        ))
        if duplicate_strength >= 3 and (description_similarity >= 0.55 or bool(shared_landmarks)):
            category: RelationshipCategory = "possible_duplicate"
        elif corroboration_strength >= 3 and (same_type or semantic_match):
            category = "corroborating_report"
        else:
            category = "potentially_unrelated_nearby_report"

        signals: list[str] = []
        if distance is not None:
            signals.append(f"{round(distance):d} metres away")
        signals.append(f"{round(minutes):d} minutes apart")
        if same_type:
            signals.append("same incident classification")
        if description_similarity >= 0.22:
            signals.append("similar description terms")
        if shared_landmarks:
            signals.append(f"shared address/landmark: {', '.join(shared_landmarks)}")
        if visual_similarity is not None:
            signals.append("visual signature compared")
        else:
            signals.append("visual similarity unavailable")

        category_text = category.replace("_", " ")
        explanation = f"Labeled {category_text} from {', '.join(signals)}. Human review is required."
        summary = candidate.description.strip()[:280] or "No description supplied."
        match = RelatedReportMatch(
            reference=candidate.reference,
            relationship_category=category,
            summary=summary,
            incident_type=candidate.incident_type,
            status=candidate.status,
            distance_meters=round(distance, 1) if distance is not None else None,
            minutes_apart=round(minutes, 1),
            description_similarity=round(description_similarity, 4),
            visual_similarity=round(visual_similarity, 4) if visual_similarity is not None else None,
            shared_landmarks=shared_landmarks,
            matching_signals=tuple(signals),
            reported_at=candidate.reported_at,
            explanation=explanation,
        )
        category_weight = {"possible_duplicate": 3, "corroborating_report": 2, "potentially_unrelated_nearby_report": 1}[category]
        score = category_weight + corroboration_strength / 10 - min(minutes, 1440) / 100_000 - (distance or 0) / 1_000_000
        matches.append((score, match))
    matches.sort(key=lambda item: item[0], reverse=True)
    return tuple(match for _, match in matches[:max_results])
