"""Suggest an intake agency, or general desk review when the agency is unclear."""
from __future__ import annotations

from dataclasses import dataclass
from .intake_evidence import review_hints


@dataclass(frozen=True)
class IntakeSuggestion:
    agency: str | None
    required_capabilities: tuple[str, ...] = ()
    supporting_agencies: tuple[str, ...] = ()
    reason: str = "The appropriate agency is undetermined; route to the designated general review desk."
    evidence: tuple[tuple[str, str], ...] = ()
    provisional: bool = False


_CATEGORY_AGENCIES = {
    "water_rescue": "mdrrmo",
    "drowning": "mdrrmo", "maritime_incident": "mdrrmo", "emergency_transport": "mdrrmo",
    "fire": "bfp", "flood": "mdrrmo", "medical_emergency": "mdrrmo",
    "road_crash": "mdrrmo", "geohazard_or_structural_damage": "mdrrmo",
    "obstruction_or_utility_hazard": "mdrrmo",
    "altercation": "pnp", "assault": "pnp", "crime": "pnp",
    "violence": "pnp", "public_safety": "pnp",
}
_AGENCY_CAPABILITIES = {
    "bfp": {"fire_suppression", "extrication", "hazmat"},
    "mdrrmo": {"ems", "medical_transport", "water_rescue", "rescue", "evacuation", "disaster_coordination", "debris_clearance"},
    "pnp": {"law_enforcement", "scene_security", "traffic_control"},
}


def suggest_intake(assessment, classification: str | None = None, *, photo_observations=(), resident_sources=()) -> IntakeSuggestion:
    """A validated classifier can route review when contextual analysis fails.

    ``classification`` is the accepted/non-uncertain vision category selected
    at the worker boundary, not the raw highest score from an uncertain image.
    It selects a reviewing agency only; it supplies no urgency or field team.
    """
    response = getattr(assessment, "response_requirements", None)
    caps = {item.capability for item in response.capabilities} if response else set()
    hints = review_hints(assessment, photo_observations, resident_sources)
    hinted_agencies = tuple(dict.fromkeys(hint.agency for hint in hints))
    evidence = tuple((hint.source_id, hint.quote) for hint in hints)
    agencies = [agency for agency, supported in _AGENCY_CAPABILITIES.items() if caps & supported]
    if agencies:
        if "law_enforcement" in caps and "pnp" in agencies and "bfp" not in agencies:
            # Police review of a conflict remains visible when medical support
            # is also needed; adding an injury must not hide the police desk.
            agencies = ["pnp", *(agency for agency in agencies if agency != "pnp")]
        primary = agencies[0]
        primary_caps = _AGENCY_CAPABILITIES[primary] & caps
        supporting = tuple(dict.fromkeys((*agencies[1:], *(agency for agency in hinted_agencies if agency != primary))))
        return IntakeSuggestion(primary, tuple(sorted(primary_caps)), supporting,
                                "Sourced response rules support this agency's intake review.", evidence)
    if response and response.priority == "routine_review":
        return IntakeSuggestion(None, reason="Screened mechanical assistance needs referral review by the designated general review desk.")
    category = getattr(assessment, "likely_incident_type", None) if assessment else classification
    category_agency = _CATEGORY_AGENCIES.get(category) if assessment is None or assessment.accepted else None
    if hinted_agencies or category_agency:
        # A scene/topic is enough to select a reviewing desk, even when its
        # currentness or authenticity is uncertain. It grants no field response.
        primary = hinted_agencies[0] if hinted_agencies else category_agency
        supporting = tuple(agency for agency in dict.fromkeys((*hinted_agencies, category_agency))
                           if agency is not None and agency != primary)
        return IntakeSuggestion(primary, supporting_agencies=supporting, evidence=evidence, provisional=True,
            reason="The resident account or grounded image evidence supports provisional agency desk review. "
                   "Confirm what is happening now; authenticity, urgency and response needs remain separate decisions.")
    if assessment is not None and not getattr(assessment, "accepted", False):
        agency = _CATEGORY_AGENCIES.get(classification)
        return IntakeSuggestion(agency, reason=(
            "Contextual analysis was unavailable or unusable; the validated image classification "
            f"({classification}) supports provisional agency intake review. A dispatcher must confirm the incident and response."
        ), provisional=True) if agency else IntakeSuggestion(None)
    # Unclear reports still reach a desk without inventing an emergency agency.
    if category in {None, "unknown", "normal_or_non_emergency"}:
        return IntakeSuggestion(None)
    agency = getattr(assessment, "recommended_agency", None)
    if agency not in {"bfp", "mdrrmo", "pnp"}:
        agency = _CATEGORY_AGENCIES.get(category)
    return IntakeSuggestion(agency, reason="The contextual incident category supports provisional agency intake review.")
