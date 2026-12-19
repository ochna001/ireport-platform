"""Contextual incident topics supported alongside the frozen image classes."""

CONTEXTUAL_INCIDENT_TYPES = frozenset({
    "water_rescue", "drowning", "maritime_incident", "emergency_transport", "special_emergency", "public_safety",
})

INCIDENT_TYPE_LABELS = {
    "fire": "possible fire", "flood": "possible flooding",
    "road_crash": "possible road crash", "medical_emergency": "possible medical emergency",
    "geohazard_or_structural_damage": "possible landslide or structural damage",
    "obstruction_or_utility_hazard": "possible obstruction or utility hazard",
    "normal_or_non_emergency": "no clear emergency visible",
    "water_rescue": "possible person in distress in water", "drowning": "reported drowning",
    "maritime_incident": "possible boat or vessel emergency",
    "emergency_transport": "emergency patient transport request",
    "special_emergency": "other reported emergency", "public_safety": "possible crime or violence",
    "unknown": "incident needing review",
}


def incident_type_label(value: str | None) -> str:
    return INCIDENT_TYPE_LABELS.get(value or "unknown", "incident needing review")


def contextual_assessment_is_usable(assessment) -> bool:
    if assessment is None or assessment.likely_incident_type not in INCIDENT_TYPE_LABELS or assessment.likely_incident_type in {"unknown", "normal_or_non_emergency"}:
        return False
    if assessment.accepted:
        return True
    fields = {
        "water_rescue": {"water_distress"}, "drowning": {"water_distress"},
        "maritime_incident": {"vessel_distress"}, "emergency_transport": {"emergency_transport"},
        "special_emergency": {"hazardous_exposure", "entrapment", "people_at_risk"},
        "public_safety": {"public_safety_threat", "active_violence"},
        "fire": {"current_fire"}, "medical_emergency": {"unresponsive", "abnormal_breathing", "severe_bleeding", "injured"},
        "road_crash": {"injured", "entrapment"}, "obstruction_or_utility_hazard": {"electrical_hazard"},
    }.get(assessment.likely_incident_type, set())
    response = assessment.response_requirements
    return bool(response and any(f.field in fields and f.value == "yes" for f in response.facts))
