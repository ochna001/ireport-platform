"""Grounded water-distress review cues, separate from the seven-class head.

These cues select a review topic, never confirm drowning, breathing or injury.
"""
from __future__ import annotations

import hashlib
import re

from agent_k_core.response_requirements import ResponseFact

_PERSON = re.compile(r"\b(?:person|people|child|boy|girl|man|woman|swimmer|head)\b", re.I)
_WATER = re.compile(r"\b(?:water|pool|river|sea|ocean|lake|pond)\b", re.I)
_DISTRESS = re.compile(r"\b(?:drowning|struggling|flailing|calling for help|gasping|raised hand|hand (?:is )?raised)\b", re.I)
_ORDINARY = re.compile(r"\b(?:no (?:visible )?distress|not (?:in distress|drowning)|swimming (?:normally|safely|recreationally)|playing (?:in|with)|swimming lesson|swimming race|lifeguard drill|rescue drill|mannequin|video game|movie scene|screen showing|poster|illustration)\b", re.I)
_FLOOD = re.compile(r"\b(?:flood(?:water|ing|ed)?|baha|rising water|submerged (?:homes?|houses?|roads?|streets?))\b", re.I)


def photo_water_distress_facts(result) -> tuple[ResponseFact, ...]:
    facts = []
    for photo in result.photo_observations:
        text = photo.grounded_description or ""
        if not photo.accepted or not (_PERSON.search(text) and _WATER.search(text) and _DISTRESS.search(text)) or _ORDINARY.search(text):
            continue
        facts.append(ResponseFact(
            fact_id="water-photo-" + hashlib.sha256((photo.media_id + text).encode()).hexdigest()[:16],
            field="water_distress", value="yes", source_id=photo.media_id, quote=text,
            provenance="candidate_observation",
        ))
    return tuple(facts)


def has_flood_context(result, sources) -> bool:
    return any(_FLOOD.search(photo.grounded_description or "") for photo in result.photo_observations if photo.accepted) or any(
        _FLOOD.search(text) for _, text in sources)
