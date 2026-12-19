"""Seven-class mapping shared by the vision adapters.

Agency strings here are advisory recommendations only. They are never
authoritative assignments, and unknown/uncertain/normal outputs never map to
an agency.
"""

from __future__ import annotations

# Advisory agency label for a confident, accepted incident-type signal.
CLASS_TO_AGENCY: dict[str, str | None] = {
    "fire": "Fire service",
    "flood": "Disaster response",
    "geohazard_or_structural_damage": "Disaster response",
    "medical_emergency": "Emergency medical service",
    "obstruction_or_utility_hazard": "Utility/police",
    "road_crash": "Police/traffic",
    "normal_or_non_emergency": None,
}

VALID_CLASSES = frozenset(CLASS_TO_AGENCY)
