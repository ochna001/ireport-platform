"""Ground quoted worker proposals and explicit resident phrases before pure rules.

This deliberately bounded fallback recognizes common English/Filipino phrases.
The reasoning worker can propose additional quoted interpretations, including
Bicol. Unsupported wording remains unknown; this is not a language benchmark.
"""
from __future__ import annotations

import hashlib
import re

from agent_k_core.response_requirements import (
    PROVISIONAL_MEDIA_RULE_IDS,
    QUESTIONS,
    ResponseFact,
    ResponseRequirementsAssessment,
)


# Negative spans are excluded from overlapping positive matches. Questions,
# uncertain/historical statements and hypothetical examples cannot clear alerts.
_GUARD = re.compile(r"\b(if|what if|suppose|example|hypothetical|maybe|might|perhaps|possibly|tomorrow|next week|bukas|yesterday|previously|last week|last month|last year|last night|old photo|old video|screenshot|video game|movie|replay|recorded|noong|used to|not sure|unsure|don't know|do not know|kung|halimbawa|baka|siguro|kahapon|dati|hindi ko alam|di ko alam|hindi sigurado|sabi sa balita|saw on the news)\b", re.I)
_ROUTINE_TRANSPORT = re.compile(r"\b(?:routine (?:patient |hospital )?(?:transport|transfer|checkup)|scheduled (?:dialysis|(?:hospital )?transport|(?:hospital )?transfer)|dialysis appointment|planned (?:hospital )?transfer|regular dialysis)\b", re.I)
_QUESTION = re.compile(r"^(?:is|are|was|were|does|do|did|can(?!['’]t)|could|should|would|will|how|what|where|why|when|mayroon bang|meron bang|bakit|paano)\b|\b(?:ba|daw ba)\b", re.I)
_PATTERNS = {
    "public_safety_threat": (r"\b(?:physical (?:altercation|confrontation)|altercation|assault|robbery|theft|(?:people|persons|men|women) (?:are )?fighting(?! (?:a |the )?(?:fire|flames|flood|illness))|nagsusuntukan|suntukan|nag-aaway|nanununtok|may nagnanakaw)\b", r"\b(?:no (?:physical )?(?:altercation|confrontation|assault|robbery|theft)|nobody is fighting|no one is fighting|not fighting|walang (?:nagsusuntukan|suntukan|nag-aaway|nagnanakaw))\b"),
    "vessel_distress": (r"\b(?:(?:boat|vessel|ship|ferry|banca) (?:is |has |was )?(?:sinking|capsiz\w*|taking on water)|(?:lumulubog|tumataob|tumaob|lumubog) (?:ang |yung |na )?(?:bangka|barko))\b", r"\b(?:not sinking|not capsiz\w*|no vessel (?:distress|emergency)|boat is safe|boat (?:is |has )?docked|hindi lumulubog|hindi tumataob|ligtas ang bangka)\b"),
    "emergency_transport": (r"\b(?:(?:emergency|urgent) (?:patient |medical )?transport|(?:patient|person) needs? (?:an? )?ambulance now|need(?:s)? (?:an? )?ambulance (?:now|immediately)|kailangan (?:ng |namin ng |niya ng )?ambulansya (?:ngayon|agad)|agarang transportasyon)\b", r"\b(?:no emergency transport|no ambulance needed|do not need an ambulance|routine (?:patient )?transport|scheduled (?:dialysis|transport|transfer)|walang kailangang ambulansya)\b"),
    "hazardous_exposure": (r"\b(?:chemical spill|hazardous spill|toxic (?:spill|gas leak)|gas leak|leaking (?:toxic gas|chemicals)|natapong kemikal|may (?:tagas|tumagas) (?:ng |na )?(?:gas|kemikal))\b", r"\b(?:no chemical spill|no gas leak|not a gas leak|walang (?:tagas|natapong kemikal))\b"),
    "water_distress": (r"\b(?:drowning|nalulunod|nalumos|struggling (?:to swim|in (?:the )?water)|cannot stay afloat|can't stay afloat|cannot keep (?:his|her|their) head above water|hindi makaahon)\b", r"\b(?:not drowning|no one is drowning|nobody is drowning|hindi nalulunod|walang nalulunod|swimming normally|swimming safely|already rescued|rescued from (?:the )?water|nailigtas na|nakaahon na)\b"),
    "unresponsive": (r"\b(?:unresponsive|unconscious|not responding|won't wake|will not wake|walang malay|hindi sumasagot|di sumasagot)\b", r"\b(?:not unconscious|not unresponsive|awake and responding|conscious and responsive|gising at sumasagot|may malay)\b"),
    "abnormal_breathing": (r"\b(?:not breathing|isn't breathing|cannot breathe|can't breathe|difficulty breathing|breathing abnormally|gasping|hindi humihinga|di humihinga|hirap huminga)\b", r"\b(?:breathing normally|normal breathing|normal ang paghinga|maayos ang paghinga)\b"),
    "severe_bleeding": (r"\b(?:severe bleeding|bleeding heavily|uncontrolled bleeding|malakas ang pagdurugo|malakas ang dugo)\b", r"\b(?:no severe bleeding|not bleeding heavily|no uncontrolled bleeding|walang pagdurugo)\b"),
    "injured": (r"\b(?:injured|hurt|in pain|nasaktan|may sugat|masakit|sumasakit)\b", r"\b(?:no one is injured|nobody is injured|no injuries|not injured|not hurt|walang nasaktan|walang sugat|hindi nasaktan)\b"),
    "entrapment": (r"\b(?:trapped|pinned inside|cannot get out|can't get out|naipit|nakulong sa loob|hindi makalabas)\b", r"\b(?:no one is trapped|nobody is trapped|not trapped|walang naipit|walang nakakulong|hindi naipit)\b"),
    "people_at_risk": (r"\b(?:people (?:are )?in danger|someone is in danger|people (?:are )?at risk|taong nasa panganib|may nanganganib)\b", r"\b(?:no one is in danger|nobody is in danger|no current danger|no ongoing hazard|walang nanganganib|walang panganib)\b"),
    "current_fire": (r"\b(?:on fire|there is a fire|fire is (?:still )?burning|active fire|fire right now|nasusunog|may sunog|may apoy)\b", r"\b(?:not on fire|no active fire|there is no fire|fire (?:is (?:already )?out|has been put out)|walang sunog|walang apoy|apula na ang sunog|hindi nasusunog)\b"),
    "electrical_hazard": (r"\b(?:live wire|exposed wire|electrical sparks|transformer|poste ng kuryente|kable ng kuryente)\b", r"\b(?:no electrical hazard|no live wire|walang kuryente)\b"),
    "mechanical_help": (r"\b(?:need a mechanic|need mechanical help|need a tow|flat tire|flat tyre|tire is flat|tyre is flat|kailangan ng mekaniko|naflat|na flat|flat ang gulong)\b", r"\b(?:do not need a mechanic|don't need a mechanic)\b"),
    "active_violence": (r"\b(?:firing a gun|gunshots right now|gunshots now|attacking people|currently attacking|may nagpapaputok|may namaril ngayon|nanunugod ngayon)\b", r"\b(?:no gunshots|not attacking|walang putukan)\b"),
}


def _assertions(text: str):
    for part in re.findall(r"[^.!?;\n]+[.!?;]?", text):
        part = part.strip()
        if not part or "?" in part or _GUARD.search(part) or _QUESTION.search(part):
            continue
        yield part


_LARGE_FIRE = re.compile(
    r"\b(?:large|major|intense|heavy|thick|roaring|towering|engulfing|spreading|uncontrolled) (?:(?:orange|bright|dark|visible) ){0,2}(?:fire|flames|blaze)\b|"
    r"\b(?:heavy|thick|dense) (?:black |dark )?smoke and (?:visible |bright |orange )?(?:fire|flames)\b|"
    r"\b(?:fire|flames) (?:is |are )?(?:engulfing|spreading|coming from|rising from|erupting from)\b|"
    r"\bengulfed(?: in flames| in fire)?\b|"
    r"\b(?:houses?|homes?|buildings?|structures?|roof(?:s)?|shops?|stalls?|warehouses?) (?:is |are )?(?:on fire|burning|ablaze)\b|"
    r"\bburning (?:houses?|homes?|buildings?|structures?|roof(?:s)?|shops?|stalls?|warehouses?)\b", re.I,
)
_BUILT_AREA = re.compile(r"\b(?:houses?|homes?|buildings?|structures?|roof(?:s)?|shops?|stalls?|warehouses?|residential (?:area|building|neighbou?rhood))\b", re.I)
_NON_LIVE_MEDIA = re.compile(
    r"\b(?:fire (?:drill|simulation)|(?:rescue|evacuation|earthquake|safety|emergency|training|simulated) drill|"
    r"(?:just|only) a drill|controlled (?:burn|fire)|campfire|bonfire|staged|rehearsal|acting|movie(?: scene)?|film(?: set)?|"
    r"simulation only|old (?:photo|image|video)|video game|screenshot|toy|miniature|poster|illustration|"
    r"(?:photo|image|video|footage)(?: is| was)? from (?:yesterday|last (?:week|month|year)|the news))\b", re.I,
)
_MEDIA_CREDIBILITY_CHECKS = {
    "photo_may_show_staged_scene", "photo_may_be_synthetic", "photo_shows_media_playback",
    "photo_timestamp_inconsistent", "image_may_be_reused", "description_may_conflict_with_photo",
    "photos_may_show_unrelated_locations",
}
_VEHICLE = r"(?:car|cars|vehicle|vehicles|sedan|suv|van|truck|bus|jeepney|tricycle|motorcycle|motorbike|motorcyclist|rider)"
_CRASH_SEVERE = re.compile(
    rf"\b(?:overturned|upside[- ]down|flipped|wrecked|mangled|crushed|severely damaged|heavily damaged|smashed) {_VEHICLE}\b|"
    rf"\b{_VEHICLE} (?:is |are |has |have )?(?:overturned|upside[- ]down|flipped|wrecked|mangled|crushed|severely damaged|heavily damaged|smashed|on its side|on its roof)\b|"
    r"\b(?:head-on|multi-vehicle|serious|major|severe) (?:road |traffic |vehicle )?(?:crash|collision|wreck)\b|"
    rf"\b(?:crashed|collided|rammed|slammed) into (?:a |an |the )?(?:building|house|home|store|wall|pole|post|tree|ditch|barrier|guardrail|another {_VEHICLE}|{_VEHICLE})\b|"
    rf"\b(?:person|people|rider|driver|victim|pedestrian) (?:is |are )?(?:lying|down|pinned|trapped) (?:on (?:the )?(?:road|pavement|street|asphalt)|under (?:a |the )?{_VEHICLE}|next to (?:a |an |the )?(?:crashed|downed|damaged|fallen) {_VEHICLE})\b",
    re.I,
)
_CRASH_BENIGN = re.compile(r"\b(?:minor scratch(?:es)?|small dent|parked normally|no visible damage|undamaged)\b", re.I)
_FLOOD_SEVERE = re.compile(
    r"\b(?:flood(?:ed|ing)?|submerged|inundated) (?:houses?|homes?|buildings?|structures?|streets?|roads?|highways?|cars?|vehicles?|neighborhood|barangay|ground floor)\b|"
    r"\b(?:houses?|homes?|buildings?|structures?|streets?|roads?|cars?|vehicles?) (?:are |is |partially )?(?:flooded|submerged|underwater|inundated)\b|"
    r"\b(?:deep|waist-deep|chest-deep|neck-deep|roof-deep|rising|rushing|swift) (?:flood(?:water|waters)?|water)\b|"
    r"\b(?:stranded|trapped) (?:on (?:a |the )?roof(?:s|top)?|by floodwater|in (?:deep )?floodwater)\b",
    re.I,
)
_GEOHAZARD = re.compile(
    r"\b(?:landslide|mudslide|rockslide|rockfall|sinkhole)\b|"
    r"\b(?:collapsed|collapsing|caved[- ]in) (?:building|house|home|wall|bridge|road|highway|roof|ceiling|structure|retaining wall)\b|"
    r"\b(?:building|house|home|wall|bridge|road|roof|structure) (?:has |have |is |are )?(?:collapsed|collapsing|caved in|buckled)\b|"
    r"\b(?:rubble|collapsed debris) from (?:a |the )?(?:collapsed )?(?:building|house|home|wall|structure|bridge)\b",
    re.I,
)
_ELECTRICAL_UTILITY = re.compile(
    r"\b(?:downed|fallen|snapped|hanging|low-hanging|dangling) (?:power ?lines?|electrical wires?|electric cables?|utility poles?|power poles?|electric posts?)\b|"
    r"\b(?:live|exposed) (?:electrical |power )?(?:wires?|cables?|lines?)\b|"
    r"\b(?:sparking|arcing|burning|smoking) (?:transformer|utility pole|power pole|power ?line|electrical (?:wire|box|panel|equipment))\b",
    re.I,
)
_MAJOR_OBSTRUCTION = re.compile(
    r"\b(?:fallen|uprooted) (?:tree|trees|pole|poles|billboard|scaffolding) (?:is |are )?(?:blocking|across|on top of|crushing|fallen onto) (?:the |a )?(?:road|street|highway|lane|lanes|house|home|building|car|vehicle)\b|"
    r"\b(?:road|highway|street) (?:is )?(?:completely |fully )?blocked by (?:a |an )?(?:fallen tree|debris|boulders|landslide|utility pole)\b",
    re.I,
)
_VESSEL_DISTRESS = re.compile(
    r"\b(?:capsized|overturned|sinking|half-sunk|submerged|aground|adrift) (?:boat|vessel|ship|ferry|banca|pump ?boat|raft|kayak)\b|"
    r"\b(?:boat|vessel|ship|ferry|banca|pump ?boat|raft) (?:is |has )?(?:capsized|overturned|sinking|taking on water|half-sunk|capsizing)\b",
    re.I,
)
_MEDICAL_SEVERE = re.compile(
    r"\b(?:bleeding heavily|heavy bleeding|profuse bleeding|pool of blood|blood pooling)\b|"
    r"\b(?:person|man|woman|child|boy|girl|rider|pedestrian|victim|individual) (?:is |appears |looks )?(?:collapsed|lying motionless|unconscious|unresponsive|severely injured|visibly injured|bloodied|bleeding)\b|"
    r"\b(?:visibly injured|injured person|unconscious person|collapsed person) (?:on (?:the )?(?:ground|floor|street|sidewalk|pavement|stretcher))\b",
    re.I,
)
_MEDICAL_ORDINARY = re.compile(r"\b(?:sleeping|napping|resting|sunbathing|yoga|stretching|exercise|workout|playing|costume|makeup|halloween)\b", re.I)


def _media_fact(prefix: str, field: str, media_id: str, quote: str) -> ResponseFact:
    fact_id = f"{prefix}-" + hashlib.sha256((media_id + quote).encode()).hexdigest()[:16]
    return ResponseFact(
        fact_id=fact_id, field=field, value="unknown", source_id=media_id,
        quote=quote, provenance="candidate_observation",
    )


def possible_media_hazard_observations(result, sources, verification_flags) -> tuple[tuple[str, ResponseFact], ...]:
    """Return grounded visual hazard cues across incident types without assuming currentness."""
    if any(flag.code in _MEDIA_CREDIBILITY_CHECKS for flag in verification_flags):
        return ()
    if any(_NON_LIVE_MEDIA.search(text) for _, text in sources):
        return ()
    detected: dict[str, ResponseFact] = {}
    for photo in result.photo_observations:
        text = photo.grounded_description or ""
        if not photo.accepted or photo.image_quality in {"unclear", "unsupported"} or _NON_LIVE_MEDIA.search(text):
            continue
        if "structure_fire" not in detected and _LARGE_FIRE.search(text) and _BUILT_AREA.search(text):
            detected["structure_fire"] = _media_fact("fire-photo", "current_fire", photo.media_id, text)
        if "vessel_distress" not in detected and _VESSEL_DISTRESS.search(text):
            detected["vessel_distress"] = _media_fact("vessel-photo", "vessel_distress", photo.media_id, text)
        if "medical_emergency" not in detected and _MEDICAL_SEVERE.search(text) and not _MEDICAL_ORDINARY.search(text):
            detected["medical_emergency"] = _media_fact("med-photo", "injured", photo.media_id, text)
        if "road_crash" not in detected and _CRASH_SEVERE.search(text) and not _CRASH_BENIGN.search(text):
            detected["road_crash"] = _media_fact("crash-photo", "injured", photo.media_id, text)
        if "geohazard_or_structural_damage" not in detected and _GEOHAZARD.search(text):
            detected["geohazard_or_structural_damage"] = _media_fact("geo-photo", "entrapment", photo.media_id, text)
        if "flood" not in detected and _FLOOD_SEVERE.search(text):
            detected["flood"] = _media_fact("flood-photo", "people_at_risk", photo.media_id, text)
        if "obstruction_or_utility_hazard" not in detected:
            if _ELECTRICAL_UTILITY.search(text):
                detected["obstruction_or_utility_hazard"] = _media_fact("utility-photo", "electrical_hazard", photo.media_id, text)
            elif _MAJOR_OBSTRUCTION.search(text):
                detected["obstruction_or_utility_hazard"] = _media_fact("utility-photo", "people_at_risk", photo.media_id, text)
    return tuple(detected.items())


def possible_structure_fire_observation(result, sources, verification_flags) -> ResponseFact | None:
    """Return a visible structure-fire cue without assuming the scene is current."""
    for kind, fact in possible_media_hazard_observations(result, sources, verification_flags):
        if kind == "structure_fire":
            return fact
    return None


def extract_response_facts(sources: tuple[tuple[str, str], ...], proposals=()) -> tuple[ResponseFact, ...]:
    facts: list[ResponseFact] = []

    def add(field, value, source_id, quote, extraction="explicit_phrase", subject="reported_scene"):
        key = f"{source_id}|{field}|{value}|{quote}|{subject}"
        fact_id = "rf-" + hashlib.sha256(key.encode()).hexdigest()[:16]
        if any(f.fact_id == fact_id for f in facts):
            return
        facts.append(ResponseFact(fact_id=fact_id, field=field, value=value, source_id=source_id,
                                  quote=quote, extraction=extraction, subject=subject))

    source_map = dict(sources)
    for source_id, text in sources:
        for clause in _assertions(text):
            for field, (positive, negative) in _PATTERNS.items():
                if field in {"public_safety_threat", "active_violence"} and re.search(r"\b(?:boxing match|boxing gloves|martial arts|sports training)\b", clause, re.I):
                    continue
                neg = list(re.finditer(negative, clause, re.I))
                for hit in neg:
                    prefix = clause[max(0, hit.start() - 20):hit.start()]
                    if re.search(r"\b(?:not|isn't|hindi|di)\s+$", prefix, re.I):
                        continue
                    add(field, "no", source_id, clause)
                for hit in re.finditer(positive, clause, re.I):
                    if any(n.start() <= hit.start() < n.end() for n in neg):
                        continue
                    # Reject other negations, uncertain reports, and quotations
                    # used as examples rather than claims about this scene.
                    prefix = clause[max(0, hit.start() - 30):hit.start()]
                    if re.search(r"\b(?:not|no|never|isn't|wasn't|hindi|walang|wala|di)\s+(?:\w+\s+){0,2}$", prefix, re.I):
                        continue
                    add(field, "yes", source_id, clause)
    if any(f.field == "current_fire" and f.value == "yes" for f in facts):
        for source_id, text in sources:
            for clause in _assertions(text):
                occupants = re.search(r"\b(?:people (?:are |still )?inside|someone (?:is |still )?inside|may (?:mga )?tao (?:pa(?:ng)? )?(?:sa |nasa )?loob)\b", clause, re.I)
                if occupants and not re.search(r"\b(?:no|not|walang|hindi)\b", clause[:occupants.start()], re.I):
                    add("people_at_risk", "yes", source_id, clause)
    for proposal in proposals:
        text = source_map.get(proposal.source_id)
        quote = proposal.quote.strip()
        # Model negatives never establish the complete negative screening that
        # permits routine review. Only explicit phrase matches can do that.
        if text is None or proposal.value != "yes" or len(quote) < 8 or quote not in text:
            continue
        containing = [clause for clause in _assertions(text) if quote in clause]
        if not containing:
            continue
        # Do not let a model reinterpret a recognized negative as positive.
        if any(f.source_id == proposal.source_id and f.field == proposal.field and f.value == "no" and quote in f.quote for f in facts):
            continue
        if any(f.source_id == proposal.source_id and f.field == proposal.field and quote in f.quote for f in facts):
            continue
        add(proposal.field, "yes", proposal.source_id, quote, "model_candidate", proposal.subject)
    # A transport request for a routine visit is outside emergency intake.
    # Keep a separate, current warning sign even when a routine visit is also
    # mentioned: the patient's deterioration, not the appointment, matters.
    warning = any(f.value == "yes" and f.field not in {"emergency_transport", "mechanical_help"} for f in facts)
    if not warning:
        facts = [f for f in facts if not (f.field == "emergency_transport" and f.value == "yes"
                 and _ROUTINE_TRANSPORT.search(source_map.get(f.source_id, "")))]
    return tuple(facts)


def routine_transport_only(sources, facts) -> bool:
    return (any(_ROUTINE_TRANSPORT.search(text) for _, text in sources)
            and not any(f.value == "yes" for f in facts))


def response_sources(context) -> tuple[tuple[str, str], ...]:
    """Resident evidence only; dispatcher questions/related reports excluded."""
    result: list[tuple[str, str]] = []
    description_seen = False
    for index, (key, value, source_id) in enumerate(context.fact_entries):
        if key in {"description", "resident_description"}:
            label = "description" if not description_seen else f"correction:{index}"
            description_seen = True
        elif key in {"correction", "description_correction"} or key.startswith("correction:"):
            label = f"correction:{index}"
        elif key.startswith("resident_evidence:") or key == "appended_update_text":
            label = key
        else:
            continue
        result.append((label, value))
    if not result and context.text:
        result.append(("description", context.text))
    return tuple(result)


_QUESTION_FIELDS = {
    "public_safety_threat": r"what is happening now|crime|conflict|altercation|robbery|theft|suntukan|pag-aaway|nag-aaway",
    "active_violence": r"attack|threat|weapon|gun|knife|armed|pananakot|sandata|baril",
    "water_distress": r"person in the water|anyone in the water|need help now|already been assisted|drowning|nalulunod|nakaahon|(?:help|danger|distress).{0,50}\bwater\b|\bwater\b.{0,50}(?:help|danger|distress)",
    "vessel_distress": r"boat|vessel|ship|bangka|barko",
    "emergency_transport": r"transport|ambulance|ambulansya|taken|destination",
    "hazardous_exposure": r"substance|chemical|spill|exposed|kemikal|gas leak",
    "unresponsive": r"awake|responding|conscious|malay|sumasagot",
    "abnormal_breathing": r"breath|humihinga|paghinga",
    "injured": r"injur|hurt|pain|nasaktan|sugat",
    "entrapment": r"trapped|unable to get|cannot get out|naipit|makalabas",
    "people_at_risk": r"in (?:immediate )?danger|at risk|nanganganib|panganib",
    "current_fire": r"is there a fire|fire (?:happening|still active|still burning)|may sunog",
    "electrical_hazard": r"electrical|live wire|kuryente",
}
_NO_INCIDENT_ACCOUNT = re.compile(
    r"^(?:photo report with \d+ photos? and no written description\.?|"
    r"please review (?:this|the) (?:image|photo)\.?|(?:help|please help|photo|image)\.?)$", re.I)


def _question_intents(question: str) -> set[str]:
    """Track requested information, preserving new detail in compound questions."""
    patterns = {
        "incident_description": r"what (?:has )?happened|what is happening|what (?:specific )?(?:incident|hazard|problem)",
        "help_needed": r"what (?:kind of )?(?:help|assistance)|what help|what.*help do you need",
        "fire_control": r"\b(?:fire|burning|smoke)\b.*\b(?:controlled|under control|contained)\b|\bcontrolled\b.*\bfire\b",
        "fire_source": r"what is (?:burning|producing (?:the )?(?:fire|smoke))|where is (?:the )?smoke coming from",
        "scene_authenticity": r"\b(?:staged|acting|drill|rehearsal|fictional)\b",
        "location": r"\bwhere\b(?! is (?:the )?smoke coming from)|\b(?:exact|current) location\b",
        "media_time": r"when was (?:it|this|the (?:photo|video|image|attachment)) (?:taken|recorded|captured)|when did you (?:take|capture|record)",
        "current_incident": r"(?:is (?:this|it)|is the (?:incident|fire|flooding)) (?:still )?happening (?:now|right now)",
        "weather_check": r"\b(?:weather|rain|rainfall|storm|drainage|burst pipe)\b",
        "seismic_check": r"\b(?:earthquake|seismic|shaking|tremor|lindol)\b",
        "corroboration": r"\b(?:other residents|other reports|anyone else reported)\b",
    }
    intents = {name for name, pattern in patterns.items() if re.search(pattern, question, re.I)}
    fields = {field for field, pattern in _QUESTION_FIELDS.items() if re.search(pattern, question, re.I)}
    intents.update("screen:" + field for field in fields)
    if "fire_source" in intents and "fire_control" in intents:
        intents.add("screen:current_fire")
    # Counting patients, flood depth, and who/which questions add information
    # beyond a yes/no safety screen and must not disappear as duplicates.
    for detail, pattern in {"count": r"how many", "depth": r"how deep", "identity": r"\b(?:who|which)\b"}.items():
        if re.search(pattern, question, re.I):
            intents.add(detail + ":" + re.sub(r"[^\w\s]", "", question.casefold()))
    return intents


def contextual_follow_up_questions(*, response: ResponseRequirementsAssessment,
                                   incident_type: str | None,
                                   model_questions: tuple[str, ...],
                                   sources: tuple[tuple[str, str], ...],
                                   verification_questions: tuple[str, ...] = (),
                                   visible_hazards: tuple[str, ...] = (),
                                   media_kind: str = "image") -> tuple[str, ...]:
    """Select questions, never facts or priority, from already validated evidence.

    Gemini supplies scene-specific gaps; the calibrated image category supplies
    a fallback topic. Explicit resident warning signs keep their safety screens
    first even when the image looks ordinary. Answered screens are not repeated;
    contradictory answers still need clarification.
    """
    reported = tuple(f for f in response.facts if f.provenance == "resident_reported")
    if routine_transport_only(sources, response.facts):
        return ()
    states = {field: {f.value for f in reported if f.field == field and f.value != "unknown"}
              for field in _QUESTION_FIELDS}
    urgent = response.priority in {"immediate_review", "urgent_review"}
    provisional_media = any(rule.rule_id in PROVISIONAL_MEDIA_RULE_IDS for rule in response.matched_rules)
    has_positive = any(f.value == "yes" for f in reported)
    no_incident_context = (incident_type in {None, "unknown", "normal_or_non_emergency"}
                           and not has_positive and not visible_hazards)
    has_account = any(text.strip() and not _NO_INCIDENT_ACCOUNT.fullmatch(text.strip())
                      for source, text in sources if "evidence_unavailable:" not in source)
    opening = ()
    if no_incident_context and not has_account:
        opening = ("What happened, and what help do you need?",)

    account = " ".join(text for _, text in sources)
    rehearsal_answered = bool(re.search(
        r"\b(?:rehearsal lang ito|practice lang ito|(?:this|it) is (?:just |a |only )*(?:rehearsal|drill|practice)|it['\u2019]s (?:just |a |only )*(?:rehearsal|drill|practice))\b", account, re.I))
    offscreen_report = has_account and bool(re.search(
        r"hindi kita|not (?:shown|visible|in (?:the )?(?:photo|picture|video))|outside (?:the )?(?:frame|photo|picture)", account, re.I))

    current_incident_reported = has_positive and bool(re.search(r"\b(?:now|ngayon|currently|kasalukuyan)\b", account, re.I))

    def unanswered(question: str) -> bool:
        if (rehearsal_answered or offscreen_report or current_incident_reported) and re.search(r"staged|acting|drill|rehears|nakapose", question, re.I):
            return False
        fields = [field for field, pattern in _QUESTION_FIELDS.items() if re.search(pattern, question, re.I)]
        asks_details = re.match(r"(?:who|where|when|what|why|how|which|sino|saan|kailan|ano|bakit|paano|ilan)\b", question, re.I)
        if fields and not asks_details and all(len(states[field]) == 1 for field in fields):
            return False
        # An ordinary object is not a reason for an injury/breathing checklist.
        if no_incident_context and fields and set(fields) <= {"injured", "people_at_risk", "entrapment", "unresponsive", "abnormal_breathing"}:
            return False
        return True

    models = tuple(q for q in model_questions if unanswered(q))
    fallback = response.next_questions
    if no_incident_context:
        fallback = () if opening or models else ("What help do you need with this situation?",)
    elif not models:
        context_question = {
            "water_rescue": QUESTIONS["water_distress"],
            "drowning": QUESTIONS["water_distress"],
            "maritime_incident": QUESTIONS["vessel_distress"],
            "emergency_transport": QUESTIONS["emergency_transport"],
            "special_emergency": "What is happening now, and who needs help?",
            "public_safety": QUESTIONS["public_safety_threat"],
            "fire": "What is burning, and is the fire still active?",
            "road_crash": "Does this photo show a road crash, and what happened?",
            "flood": "Is the water rising, and are homes or roads being affected?",
            "geohazard_or_structural_damage": "Is the ground or structure still moving or collapsing?",
            "obstruction_or_utility_hazard": ("Where is the wire or electrical equipment, and is anyone close to it?"
                if states["electrical_hazard"] == {"yes"}
                else "What is blocked or damaged, and is anyone exposed to it now?"),
        }.get(incident_type)
        if context_question:
            fallback = (context_question, *fallback)
    water_questions = tuple(q for q in response.next_questions if q == QUESTIONS["water_distress"]) if incident_type in {"water_rescue", "drowning"} else ()
    contextual_type = incident_type in {"water_rescue", "drowning", "maritime_incident", "emergency_transport", "special_emergency", "public_safety"}
    if urgent or provisional_media:
        ordered = (
            (*response.next_questions[:1], *models, *verification_questions, *response.next_questions[1:])
            if models
            else (*response.next_questions[:2], *verification_questions, *response.next_questions[2:])
        )
    elif contextual_type:
        ordered = (*water_questions, *models, *verification_questions, *(() if len(models) >= 2 else fallback))
    else:
        ordered = (*opening, *verification_questions, *models, *(() if len(models) >= 2 else fallback))
    result, seen, covered_screens = [], set(), set()
    covered_intents = set()
    for raw in ordered:
        question = raw.strip()
        if media_kind != "image":
            question = re.sub(r"\b(?:photo|image)\b", "video" if media_kind == "video" else "attachment", question, flags=re.I)
        intents = _question_intents(question)
        if intents and intents <= covered_intents:
            continue
        key = re.sub(r"[^\w\s]", "", question.casefold())
        if not key or key in seen or not unanswered(question):
            continue
        fields = {field for field, pattern in _QUESTION_FIELDS.items() if re.search(pattern, question, re.I)}
        if question == QUESTIONS["public_safety_threat"] and "public_safety_threat" in covered_screens:
            continue
        if "water_distress" in fields and "water_distress" in covered_screens and re.match(r"(?:is|are|does|do|has|have)\b", question, re.I):
            continue
        if question in QUESTIONS.values() and fields and fields <= covered_screens:
            continue
        seen.add(key)
        covered_intents.update(intents)
        covered_screens.update(fields)
        result.append(question)
    return tuple(result[:4])
