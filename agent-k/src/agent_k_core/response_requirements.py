"""Pure, advisory dispatch-review rules; not patient triage or unit allocation.

Public protocol concepts inform the questions. AK rule thresholds are local
project adaptations, not implementations of licensed NHS/MPDS/FPDS protocols.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict

RULES_VERSION = "ak-response-1.6"
PROVISIONAL_STRUCTURE_FIRE_RULE = "AK-FIRE-04"
BFP_FIRE_INTAKE_REFERENCES = ("bfp-fire-reporting", "mandaluyong-fire-intake", "local-project-rule")
PROVISIONAL_MEDIA_RULES: dict[str, tuple[str, str, tuple[str, ...], str]] = {
    "structure_fire": (
        PROVISIONAL_STRUCTURE_FIRE_RULE,
        "An attachment suggests a substantial fire in a built-up area. Verify the location, whether the fire is still burning, and whether anyone is trapped or injured.",
        BFP_FIRE_INTAKE_REFERENCES,
        "fire",
    ),
    "road_crash": (
        "AK-CRASH-02",
        "An attachment suggests a serious road crash. Confirm whether it just happened at the reported location and whether anyone is unconscious, trapped, or injured.",
        ("local-project-rule",),
        "road_crash",
    ),
    "flood": (
        "AK-FLOOD-02",
        "An attachment suggests significant flooding affecting homes, roads, or vehicles. Confirm whether water is rising and whether anyone is stranded or trapped.",
        ("local-project-rule",),
        "flood",
    ),
    "geohazard_or_structural_damage": (
        "AK-GEO-02",
        "An attachment suggests a landslide or major structural collapse. Confirm whether the area is still unstable and whether anyone is trapped or injured.",
        ("local-project-rule",),
        "geohazard_or_structural_damage",
    ),
    "obstruction_or_utility_hazard": (
        "AK-UTILITY-02",
        "An attachment suggests a downed power line, electrical hazard, or major road obstruction. Confirm the location and whether anyone is exposed to danger now.",
        ("local-project-rule",),
        "obstruction_or_utility_hazard",
    ),
    "vessel_distress": (
        "AK-VESSEL-02",
        "An attachment suggests an overturned or sinking boat or vessel. Confirm whether this is happening now and whether anyone is on board or in the water.",
        ("local-project-rule",),
        "maritime_incident",
    ),
    "medical_emergency": (
        "AK-MED-03",
        "An attachment suggests a person who may be visibly injured or collapsed. Confirm whether they are awake, breathing normally, and need immediate medical help.",
        ("local-project-rule",),
        "medical_emergency",
    ),
}
PROVISIONAL_MEDIA_RULE_IDS = frozenset(rule[0] for rule in PROVISIONAL_MEDIA_RULES.values())
# Both active-hazard outcomes enter the same review queue. The immediate
# outcome additionally preserves the existing Chief escalation contract.
REVIEW_QUEUE_PRIORITY = {
    "immediate_review": 5, "urgent_review": 5, "review_needed": 3,
    "routine_review": 1, "undetermined": None,
}
REFERENCES = {
    "nhs-pathways": "https://digital.nhs.uk/services/nhs-pathways/how-it-works",
    "maine-emd": "https://www.maine.gov/ems/sites/maine.gov.ems/files/inline-files/EMD-Priority-Reference-System-20230310.pdf",
    "fpds-overview": "https://www.prioritydispatch.net/en/blog/fire-department-calltaking-systems",
    "bfp-fire-reporting": "https://bfp.gov.ph/wp-content/uploads/2024/08/Volume-3-Fire-Safety-for-Young-Adults.pdf",
    "mandaluyong-fire-intake": "https://mandaluyong.gov.ph/dpo-dps-city-disaster-risk-reduction-management-department/",
    "who-iitt-warning-signs": "https://cdn.who.int/media/docs/default-source/integrated-health-services-%28ihs%29/csy/iitt/iitt_adult.pdf",
    "local-project-rule": "Local project adaptation; requires agency validation",
}
Field = Literal["unresponsive", "abnormal_breathing", "severe_bleeding", "injured",
                "entrapment", "people_at_risk", "current_fire", "electrical_hazard",
                "mechanical_help", "active_violence", "water_distress", "vessel_distress",
                "emergency_transport", "hazardous_exposure", "public_safety_threat"]


class ResponseContract(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)


class ResponseFact(ResponseContract):
    fact_id: str
    field: Field
    value: Literal["yes", "no", "unknown"]
    source_id: str
    quote: str
    subject: str = "reported_scene"
    provenance: Literal["resident_reported", "candidate_observation"] = "resident_reported"
    extraction: Literal["explicit_phrase", "model_candidate"] = "explicit_phrase"


class RuleMatch(ResponseContract):
    rule_id: str
    explanation: str
    fact_ids: tuple[str, ...] = ()
    references: tuple[str, ...] = ()


class CapabilityRecommendation(ResponseContract):
    capability: str
    rule_ids: tuple[str, ...]
    quantity: int | None = None


class ResponseRequirementsAssessment(ResponseContract):
    rules_version: str = RULES_VERSION
    input_snapshot_hash: str
    created_at: datetime
    priority: Literal["immediate_review", "urgent_review", "review_needed", "routine_review", "undetermined"]
    assessment_state: Literal["provisional", "sufficient_for_suggestion"]
    requires_prompt_review: bool
    facts: tuple[ResponseFact, ...] = ()
    matched_rules: tuple[RuleMatch, ...] = ()
    capabilities: tuple[CapabilityRecommendation, ...] = ()
    missing_information: tuple[str, ...] = ()
    next_questions: tuple[str, ...] = ()
    verification_flags: tuple[str, ...] = ()
    advisory_only: bool = True


QUESTIONS = {
    "public_safety_threat": "What is happening now, and is anyone being threatened or hurt?",
    "active_violence": "Is anyone being attacked or threatened with a weapon now?",
    "vessel_distress": "Is the boat still in danger, and is anyone on board or in the water?",
    "emergency_transport": "What is the patient's condition, and where do they need to be taken?",
    "hazardous_exposure": "What substance is involved, and is anyone exposed or feeling unwell?",
    "water_distress": "Does the person in the water need help now, or have they already been assisted?",
    "unresponsive": "Is the person awake and responding?",
    "abnormal_breathing": "Is the person breathing normally?",
    "injured": "Is anyone injured or experiencing pain?",
    "entrapment": "Is anyone trapped or unable to get away?",
    "people_at_risk": "Is anyone currently in danger at the scene?",
    "current_fire": "Is there a fire happening now?",
    "electrical_hazard": "Are electrical wires or equipment involved?",
}


def evaluate_response_requirements(*, facts: tuple[ResponseFact, ...],
                                   incident_type: str | None, media_ids: tuple[str, ...],
                                   input_sources: tuple[tuple[str, str], ...],
                                   created_at: datetime,
                                   structure_fire_observation: ResponseFact | None = None,
                                   provisional_media_observations: tuple[tuple[str, ResponseFact], ...] = ()) -> ResponseRequirementsAssessment:
    """Evaluate review priority from sourced reports and limited provisional media rules.

    Opposite statements are retained as conflicts. Clearing a previous red flag
    requires dispatcher review, rather than a later vague/negative model answer.
    Category and photos never establish currentness, severity, or a vehicle count.
    """
    reported = tuple(f for f in facts if f.provenance == "resident_reported")
    history_incomplete = any("evidence_unavailable:" in source_id for source_id, _ in input_sources)
    states = {key: {f.value for f in reported if f.field == key and f.value != "unknown"}
              for key in QUESTIONS.keys() | {"severe_bleeding", "mechanical_help", "active_violence"}}
    yes = lambda key: "yes" in states[key]
    no = lambda key: states[key] == {"no"}
    matches: list[RuleMatch] = []
    caps: dict[str, list[str]] = {}
    priority = "undetermined"
    def match(rule, level, explanation, fields=(), capabilities=(), references=(), observation_ids=()):
        nonlocal priority
        if level == "immediate_review" or (REVIEW_QUEUE_PRIORITY[level] or 0) > (REVIEW_QUEUE_PRIORITY[priority] or 0):
            priority = level
        matches.append(RuleMatch(rule_id=rule, explanation=explanation,
                                 fact_ids=tuple(f.fact_id for f in reported if f.field in fields) + observation_ids,
                                 references=tuple(REFERENCES[r] for r in references)))
        for cap in capabilities:
            caps.setdefault(cap, []).append(rule)

    if yes("water_distress"):
        match("AK-WATER-01", "immediate_review", "A resident reports current distress in water; review water-rescue and medical needs immediately.",
              ("water_distress",), ("water_rescue", "ems"), ("local-project-rule",))
    elif any(f.field == "water_distress" and f.value == "yes" and f.provenance == "candidate_observation" for f in facts) and not no("water_distress"):
        match("AK-WATER-02", "review_needed", "Photo cues suggest possible distress in water; confirm whether help is needed. This does not confirm drowning.",
              capabilities=("water_rescue",), references=("local-project-rule",))
        matches[-1] = matches[-1].model_copy(update={"fact_ids": tuple(f.fact_id for f in facts if f.field == "water_distress" and f.provenance == "candidate_observation")})
    if yes("vessel_distress"):
        match("AK-VESSEL-01", "immediate_review", "A resident reports a vessel in distress; review rescue needs and people on board immediately.",
              ("vessel_distress",), ("water_rescue", "rescue"), ("local-project-rule",))
    if yes("emergency_transport"):
        match("AK-TRANSPORT-01", "urgent_review", "Emergency patient transport is requested; establish the patient's current condition and destination.",
              ("emergency_transport",), ("ems", "medical_transport"), ("local-project-rule",))
    if yes("hazardous_exposure"):
        match("AK-HAZMAT-01", "urgent_review", "A current hazardous spill or exposure is reported; review specialist response and possible medical needs.",
              ("hazardous_exposure",), ("hazmat",), ("local-project-rule",))
    if any(yes(k) for k in ("unresponsive", "abnormal_breathing", "severe_bleeding")):
        match("AK-MED-01", "immediate_review", "A resident reports a life-threatening warning sign; prompt dispatcher review is required.",
              ("unresponsive", "abnormal_breathing", "severe_bleeding"), ("ems",), ("nhs-pathways", "maine-emd", "who-iitt-warning-signs"))
    if yes("injured"):
        match("AK-MED-02", "urgent_review", "Reported injury or pain needs medical review; the extent of injury is not established.",
              ("injured",), ("ems",), ("local-project-rule",))
    if yes("entrapment"):
        rescue = "water_rescue" if incident_type in {"flood", "water_rescue", "drowning", "maritime_incident"} else "extrication" if incident_type == "road_crash" else "rescue"
        match("AK-RESCUE-01", "immediate_review", "A person is reported trapped; the dispatcher must establish the rescue requirements.",
              ("entrapment",), (rescue,), ("local-project-rule",))
    if yes("current_fire"):
        exposed = yes("people_at_risk") or yes("entrapment")
        match("AK-FIRE-01" if exposed else "AK-FIRE-03", "immediate_review" if exposed else "urgent_review",
              "Current fire is reported with people at risk." if exposed else "Current fire is reported; exposure and spread still require verification.",
              ("current_fire", "people_at_risk", "entrapment"), ("fire_suppression", "rescue") if exposed else ("fire_suppression",),
              ("fpds-overview", *BFP_FIRE_INTAKE_REFERENCES))
        if yes("electrical_hazard"):
            match("AK-UTILITY-01", "urgent_review", "Reported fire involves electrical equipment; request utility-isolation capability review.",
                  ("current_fire", "electrical_hazard"), ("utility_isolation",), ("local-project-rule",))
    provisional_candidates: list[tuple[str, ResponseFact]] = list(provisional_media_observations)
    if structure_fire_observation is not None and not any(
        kind == "structure_fire" and obs.fact_id == structure_fire_observation.fact_id
        for kind, obs in provisional_candidates
    ):
        provisional_candidates.insert(0, ("structure_fire", structure_fire_observation))

    def _provisional_allowed(kind: str) -> bool:
        if kind == "structure_fire":
            return incident_type in {None, "unknown", "fire"} and not states["current_fire"]
        if kind == "vessel_distress":
            return not states["vessel_distress"]
        if kind == "medical_emergency":
            return not (states["unresponsive"] or states["abnormal_breathing"] or states["injured"])
        if kind == "road_crash":
            return (
                not (states["injured"] and states["entrapment"])
                and not (no("injured") and no("entrapment") and no("people_at_risk"))
            )
        if kind in {"flood", "geohazard_or_structural_damage"}:
            return not (no("people_at_risk") and no("injured"))
        if kind == "obstruction_or_utility_hazard":
            return not (no("people_at_risk") and no("injured")) and not no("electrical_hazard")
        return False

    matched_provisional_kinds: set[str] = set()
    for kind, obs in provisional_candidates:
        if kind not in PROVISIONAL_MEDIA_RULES or obs.source_id not in media_ids or not _provisional_allowed(kind):
            continue
        rule_id, explanation, refs, _ = PROVISIONAL_MEDIA_RULES[kind]
        if not any(f.fact_id == obs.fact_id for f in facts):
            facts = (*facts, obs)
        matched_provisional_kinds.add(kind)
        match(rule_id, "review_needed", explanation, references=refs, observation_ids=(obs.fact_id,))
    provisional_fire = "structure_fire" in matched_provisional_kinds
    if yes("active_violence"):
        match("AK-THREAT-01", "immediate_review", "An ongoing threat is reported; review scene security before sending personnel into danger.",
              ("active_violence",), ("scene_security", "law_enforcement"), ("local-project-rule",))
    if yes("public_safety_threat") and not yes("active_violence"):
        match("AK-PUBLIC-01", "review_needed", "A possible crime or conflict is reported; a police desk must review what is happening and who needs help.",
              ("public_safety_threat",), ("law_enforcement",), ("local-project-rule",))
    elif not yes("active_violence") and any(f.field == "public_safety_threat" and f.value == "yes" and f.provenance == "candidate_observation" for f in facts):
        match("AK-PUBLIC-02", "review_needed", "The image may depict a conflict; request police desk review and confirm whether this is happening now. This does not confirm a crime or current violence.",
              capabilities=("law_enforcement",), references=("local-project-rule",))
        matches[-1] = matches[-1].model_copy(update={"fact_ids": tuple(f.fact_id for f in facts if f.field == "public_safety_threat" and f.provenance == "candidate_observation")})
    if yes("people_at_risk") and not yes("current_fire"):
        match("AK-HAZARD-01", "urgent_review", "A resident reports someone currently in danger; verify the hazard and required capabilities promptly.",
              ("people_at_risk",), references=("local-project-rule",))
    screens = ("injured", "entrapment", "people_at_risk")
    if (not history_incomplete and incident_type not in {"fire", "flood", "water_rescue", "drowning", "maritime_incident", "emergency_transport", "special_emergency", "public_safety", "medical_emergency", "geohazard_or_structural_damage"}
            and yes("mechanical_help") and all(no(k) for k in screens)
            and not any(yes(k) for k in ("unresponsive", "abnormal_breathing", "severe_bleeding", "current_fire", "electrical_hazard", "active_violence", "water_distress", "vessel_distress", "emergency_transport", "hazardous_exposure", "public_safety_threat"))):
        match("AK-MECH-01", "routine_review", "Mechanical assistance is explicitly requested and injury, entrapment, and current-danger screening are explicitly negative.",
              ("mechanical_help", *screens), ("mechanical_assistance_referral",), ("local-project-rule",))

    needed: list[str] = []
    if incident_type == "public_safety" or yes("public_safety_threat") or yes("active_violence"):
        needed += ["public_safety_threat", "active_violence", "injured"]
    if incident_type in {"water_rescue", "drowning"} or yes("water_distress"):
        needed += ["water_distress", "unresponsive", "abnormal_breathing"]
    if "vessel_distress" in matched_provisional_kinds or incident_type == "maritime_incident" or yes("vessel_distress"):
        needed += ["vessel_distress", "water_distress", "people_at_risk", "injured"]
    if incident_type == "emergency_transport" or yes("emergency_transport"):
        needed += ["emergency_transport", "unresponsive", "abnormal_breathing", "injured"]
    if yes("hazardous_exposure"):
        needed += ["hazardous_exposure", "people_at_risk", "abnormal_breathing", "injured"]
    if "road_crash" in matched_provisional_kinds:
        needed += ["unresponsive", "abnormal_breathing", "entrapment", "injured"]
    elif incident_type in {"road_crash", "medical_emergency"} or "medical_emergency" in matched_provisional_kinds or yes("injured") or yes("unresponsive") or yes("abnormal_breathing"):
        needed += ["unresponsive", "abnormal_breathing", "injured"]
    if incident_type == "road_crash" and "road_crash" not in matched_provisional_kinds:
        needed += ["entrapment"]
    if provisional_fire or incident_type == "fire" or yes("current_fire"):
        if provisional_fire or yes("current_fire"):
            needed += ["entrapment", "current_fire", "injured", "people_at_risk", "electrical_hazard"]
        else:
            needed += ["current_fire", "people_at_risk", "entrapment", "electrical_hazard"]
    if matched_provisional_kinds & {"flood", "geohazard_or_structural_damage"}:
        needed += ["entrapment", "people_at_risk", "injured"]
    elif incident_type in {"flood", "geohazard_or_structural_damage"}:
        needed += ["people_at_risk", "entrapment", "injured"]
    if "obstruction_or_utility_hazard" in matched_provisional_kinds:
        needed += ["electrical_hazard", "people_at_risk", "injured"]
    if yes("mechanical_help"):
        needed += list(screens)
    if not needed:
        needed = ["people_at_risk", "injured"]
    missing = tuple(dict.fromkeys(k for k in needed if len(states[k]) != 1))
    flags = [f"Conflicting reports about {k.replace('_', ' ')}; earlier warning signs remain active until dispatcher review."
             for k, values in sorted(states.items()) if len(values) > 1]
    if history_incomplete:
        flags.append("Resident evidence history is incomplete; review chat and earlier updates manually. Missing history cannot establish routine priority.")
    if media_ids:
        flags.append("Media currentness and hidden injuries cannot be established from appearance alone.")
    if any(f.extraction == "model_candidate" for f in facts):
        flags.append("Some quoted resident statements were interpreted by a model; verify their meaning with the reporter.")
    if not matches:
        rule = "AK-CRASH-01" if incident_type == "road_crash" else "AK-FIRE-02" if incident_type == "fire" else "AK-UNKNOWN-01"
        match(rule, "undetermined", "The incident category or image appearance alone cannot establish response priority.",
              references=BFP_FIRE_INTAKE_REFERENCES if incident_type == "fire" else ("local-project-rule",))
    snapshot = json.dumps({"rules": RULES_VERSION, "sources": input_sources, "media": media_ids,
                           "type": incident_type, "facts": [f.model_dump(mode="json") for f in facts]}, sort_keys=True, ensure_ascii=False)
    return ResponseRequirementsAssessment(
        input_snapshot_hash=hashlib.sha256(snapshot.encode()).hexdigest(), created_at=created_at,
        priority=priority, assessment_state="provisional" if missing or flags or priority == "undetermined" else "sufficient_for_suggestion",
        requires_prompt_review=(REVIEW_QUEUE_PRIORITY[priority] or 0) >= REVIEW_QUEUE_PRIORITY["review_needed"],
        facts=facts, matched_rules=tuple(matches),
        capabilities=tuple(CapabilityRecommendation(capability=cap, rule_ids=tuple(rules)) for cap, rules in caps.items()),
        missing_information=missing, next_questions=tuple(
            "Is anyone in the water or missing?" if k == "water_distress" and incident_type == "maritime_incident"
            else "Is the fire still burning at the reported location?" if k == "current_fire" and provisional_fire
            else QUESTIONS[k] for k in missing), verification_flags=tuple(flags),
    )


def compatibility_priority(response: ResponseRequirementsAssessment) -> tuple[None, str | None, int | None]:
    """Existing U codes remain dispatch-review ordering, never clinical severity."""
    urgency = {"immediate_review": "U1", "urgent_review": "U2", "review_needed": "U3", "routine_review": "U4"}
    return None, urgency.get(response.priority), REVIEW_QUEUE_PRIORITY[response.priority]
