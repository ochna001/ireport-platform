"""Recover contextual emergency topics only from current, sourced evidence."""
from __future__ import annotations

import re
import hashlib

from agent_k_core.incident_types import incident_type_label
from agent_k_core.intake_evidence import review_hints
from agent_k_core.response_requirements import ResponseFact
from .contracts import AssessmentReason
from .water_review import has_flood_context
from .response_requirements import routine_transport_only, _assertions

_DROWNING = re.compile(r"\b(?:drowning|nalulunod|nalumos)\b", re.I)
_REPORTED_TOPICS = (
    ("fire", r"\b(?:fire|flames?|burning|smoke|sunog|usok)\b", r"\b(?:cooking|stove|campfire|candle|cigarette|vape|exhaust|fog|sunset|fire (?:station|truck|engine|extinguisher)|smoke detector)\b"),
    ("road_crash", r"\b(?:(?:road|car|vehicle|motorcycle|bus|truck|traffic)[ -](?:crash|collision|accident)|collided|banggaan|nabundol)\b", None),
    ("flood", r"\b(?:flood(?:ing|ed|water)?|baha|rising water|submerged (?:homes?|houses?|roads?))\b", None),
    ("geohazard_or_structural_damage", r"\b(?:landslide|structural damage|(?:collapsed|collapsing) (?:building|wall|bridge)|pagguho)\b", None),
    ("obstruction_or_utility_hazard", r"\b(?:fallen (?:tree|power line|pole)|live wire|exposed wire|downed (?:power line|wire)|blocked (?:road|street)|electrical hazard)\b", None),
)


def reported_scene_topic(sources):
    """Keep a current resident topic for review; never create urgency from it."""
    for source_id, text in sources:
        for clause in _assertions(text):
            for topic, pattern, ordinary in _REPORTED_TOPICS:
                serious_fire = topic == "fire" and re.search(r"\b(?:spreading|uncontrolled|out of control|(?:house|building) (?:on fire|burning))\b", clause, re.I)
                if ordinary and re.search(ordinary, clause, re.I) and not serious_fire:
                    continue
                for match in re.finditer(pattern, clause, re.I):
                    prefix = clause[max(0, match.start() - 45):match.start()]
                    if re.search(r"\b(?:no|not|without|isn't|wasn't|walang|wala|hindi|di)\s+(?:\w+\s+){0,3}$", prefix, re.I):
                        continue
                    return topic, (source_id, clause)
    return None, None


def photo_public_safety_facts(assessment, result, sources=()):
    """A depicted conflict selects desk review, never confirms current violence."""
    hints = review_hints(assessment, result.photo_observations, sources)
    return tuple(ResponseFact(
        fact_id="public-photo-" + hashlib.sha256((hint.source_id + hint.quote).encode()).hexdigest()[:16],
        field="public_safety_threat", value="yes", source_id=hint.source_id, quote=hint.quote,
        provenance="candidate_observation",
    ) for hint in hints if hint.agency == "pnp" and hint.source_id.startswith("photo:"))


def recover_contextual_topic(assessment, result, facts, photo_facts, *, sources=()):
    if assessment.likely_incident_type == "emergency_transport" and routine_transport_only(sources, (*facts, *photo_facts)):
        return assessment.model_copy(update={"likely_incident_type": "normal_or_non_emergency", "recommended_agency": None,
            "reasoning": (AssessmentReason(conclusion="Routine transport request.", evidence=tuple(text for _, text in sources),
                explanation="No current emergency warning sign was identified in the supplied account. Scheduled transport is outside emergency intake."),)})
    positives = {f.field for f in facts if f.value == "yes"}
    water_values = {f.value for f in facts if f.field == "water_distress"}
    water_photo_facts = tuple(f for f in photo_facts if f.field == "water_distress")
    public_photo_facts = tuple(f for f in photo_facts if f.field == "public_safety_threat")
    category, selected = None, ()
    topic, topic_quote = reported_scene_topic(sources)
    # Current rescue needs take precedence over a normal-looking image or an
    # unavailable contextual provider. Generic danger remains insufficient to
    # invent a special emergency category.
    if "current_fire" in positives:
        category, selected = "fire", ("current_fire",)
    elif positives & {"active_violence", "public_safety_threat"}:
        category, selected = "public_safety", ("active_violence", "public_safety_threat")
    elif "vessel_distress" in positives:
        category, selected = "maritime_incident", ("vessel_distress",)
    elif "water_distress" in positives:
        quoted = tuple(f.quote for f in facts if f.field == "water_distress" and f.value == "yes")
        category = "drowning" if any(_DROWNING.search(quote) for quote in quoted) else "water_rescue"
        selected = ("water_distress",)
    elif "emergency_transport" in positives:
        category, selected = "emergency_transport", ("emergency_transport",)
    elif "hazardous_exposure" in positives:
        category, selected = "special_emergency", ("hazardous_exposure",)
    elif topic:
        category = topic
    elif positives & {"unresponsive", "abnormal_breathing", "severe_bleeding", "injured"}:
        category, selected = "medical_emergency", ("unresponsive", "abnormal_breathing", "severe_bleeding", "injured")
    elif public_photo_facts:
        category, selected = "public_safety", ("public_safety_threat",)
    elif water_photo_facts and water_values != {"no"} and not has_flood_context(result, ()):
        category, selected = "water_rescue", ("water_distress",)
    if category is None:
        return assessment
    # A supported existing fire/crash description can remain the main topic;
    # sourced transport/rescue/hazmat needs are still retained by response rules.
    if assessment.accepted and assessment.likely_incident_type in {"fire", "road_crash", "geohazard_or_structural_damage"}:
        return assessment
    basis = tuple(f.quote for f in (*facts, *photo_facts) if f.field in selected and f.value == "yes")
    if not basis and topic_quote:
        basis = (topic_quote[1],)
    resident_basis = tuple(f.quote for f in facts if f.field in selected and f.value == "yes" and f.provenance == "resident_reported")
    if not resident_basis and topic_quote:
        resident_basis = (topic_quote[1],)
    reasoning = assessment.reasoning if assessment.accepted and assessment.likely_incident_type == category and assessment.reasoning else (
        AssessmentReason(conclusion=f"Review {incident_type_label(category)}.", evidence=basis,
            explanation="This topic comes from the resident's current account or the described photo cues. The image label alone does not confirm the incident, injuries or safety."),
    )
    return assessment.model_copy(update={
        "likely_incident_type": category,
        "supporting_context": tuple(dict.fromkeys((*(f"Resident report: {quote}" for quote in resident_basis), *assessment.supporting_context))),
        "reasoning": reasoning,
    })
