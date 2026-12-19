"""Bounded scene/topic signals for desk review, never emergency facts or priority.

Use the resident account and accepted photo descriptions. Questions, speculative
alternatives, generic assessment prose, related reports and raw classifier scores
are deliberately not sources for this fallback.
"""
from __future__ import annotations

from dataclasses import dataclass
import re


@dataclass(frozen=True)
class ReviewHint:
    agency: str
    source_id: str
    quote: str


# Recognize incident depictions, including staged/uncertain depictions, rather
# than the word "police", a fire engine, a water container or a medical uniform.
_TOPICS = (
    ("mdrrmo", r"\b(?:drowning|nalulunod|nalumos|water[- ]rescue|struggling (?:to swim|in (?:the )?water))\b", r"\b(?:swimming lesson|swimming race|rescue drill|video game|movie scene)\b"),
    ("bfp", r"\b(?:fire|flames?|burning|smoke|sunog|usok)\b",
     r"\b(?:cooking|stove|barbecue|campfire|bonfire|candle|cigarette|vape|exhaust|fog|sunset|fire (?:station|truck|engine|extinguisher|department|insurance|alarm)|fire safety (?:poster|sign)|smoke detector|smoke[- ]like clouds?|steam from)\b"),
    ("mdrrmo", r"\b(?:flood(?:ing|ed|water)?|baha|rising water|submerged (?:homes?|houses?|roads?|streets?)|water[- ]?logged (?:roads?|streets?))\b", None),
    ("mdrrmo", r"\b(?:road (?:crash|accident)|(?:car|vehicle|motorcycle|bus|truck|traffic)[ -](?:crash|collision|accident)|collided|wrecked (?:car|vehicle)|banggaan|nabundol)\b", None),
    ("mdrrmo", r"\b(?:medical emergency|unconscious|unresponsive|injured|bleeding|severe wound|walang malay|nasaktan|hirap huminga)\b", None),
    ("mdrrmo", r"\b(?:landslide|structural damage|(?:collapsed|collapsing) (?:building|house|wall|bridge|structure)|(?:building|house|wall|bridge|structure) (?:has collapsed|is collapsing)|pagguho)\b", None),
    ("mdrrmo", r"\b(?:fallen (?:tree|power line|power pole)|downed (?:power line|wire)|live wire|exposed electrical wire|blocked (?:road|street)|electrical hazard)\b", None),
    ("pnp", r"\b(?:altercation|(?:physical|violent|mock physical) confrontation|assault|robbery|theft|stealing|mugging|breaking into|stabbing|gunfire|gunshots|shooting (?:a gun|at|incident)|(?:people|persons?|men|women) (?:are )?fighting(?! (?:a |the )?(?:fire|flames|flood|illness))|(?:punch(?:ing|es)?|kick(?:ing|s)?|attack(?:ing|s)?|chok(?:ing|es)) (?:a |an |the |another |someone|each other)|(?:person|man|woman|individual|someone)\b.{0,40}\b(?:pointing|points|aiming|aims|brandishing|holding)\b.{0,25}\b(?:gun|firearm|knife)|fist\b.{0,60}\b(?:toward|(?:positioned |held )?near (?:the |a |another )?(?:man|woman|person|individual))|(?:human|dead|lifeless|wrapped) body|body[- ]shaped (?:bundle|bag)|nagsusuntukan|suntukan|nanununtok|nag-aaway|nagbabarilan|nanaksak|nananaksak|naninipa|may nagnanakaw)\b",
     r"\b(?:boxing match|boxing gloves|martial arts|sports training|chopping|kitchen utensil)\b"),
)
_NEGATION = re.compile(r"\b(?:no|not|without|isn't|wasn't|walang|wala|hindi|di)\s+(?:\w+\s+){0,3}$", re.I)
_NON_REPORT = re.compile(r"\b(?:what if|hypothetical|for example|suppose|old (?:photo|video)|yesterday|last (?:week|year)|kahapon|halimbawa)\b|\?", re.I)
_QUESTION_START = re.compile(r"^(?:is|are|does|did|how|what|why|when|where|can|should|mayroon bang|meron bang)\b", re.I)
_PLAYBACK = re.compile(r"\b(?:video game|gameplay|movie screen|television screen|from a movie)\b", re.I)
_SPORT = re.compile(r"\b(?:boxing match|boxing gloves|martial arts|sports training|punching bag|training pad)\b", re.I)
_PERSON_TARGET = r"(?:him|her|them|someone|another person|(?:the|a|another) (?:man|woman|person|individual))\b"
_DIRECTED_FORCE = re.compile(
    r"\b(?:punch(?:es|ing)?|kick(?:s|ing)?|slap(?:s|ping)?|blow|strike|striking)\b"
    r"(?:\s+\w+){0,3}\s+(?:towards?|at|against)\s+" + _PERSON_TARGET, re.I)
_EXPLICIT_SIMULATION = re.compile(
    r"\b(?:rehearsal lang ito|practice lang ito|(?:this|it) is (?:just |a |only )*(?:rehearsal|drill|practice)|"
    r"it['\u2019]s (?:just |a |only )*(?:rehearsal|drill|practice))\b", re.I)


def _depicted_force(photo):
    """Ground a depicted-action topic separately from authenticity and urgency."""
    description = photo.grounded_description or ""
    if _PLAYBACK.search(description) or _SPORT.search(description):
        return ()
    quotes = []
    # Current workers supply the semantic topic with an exact evidence quote.
    # Historical rows can still recover directed actions from their description.
    for fact in photo.candidate_facts:
        if (fact.key == "depicted_interpersonal_force" and fact.source_id == photo.media_id
                and fact.confidence_band in {"medium", "high"} and len(fact.value.split()) >= 4
                and fact.value.casefold() in description.casefold()
                and re.search(r"\b(?:punch\w*|kick\w*|slap\w*|strik\w*|struck|chok\w*|weapon|gun|knife)\b", fact.value, re.I)
                and not re.search(r"\b(?:no|not|without|never)\b", fact.value, re.I)):
            quotes.append(fact.value)
    for clause in re.findall(r"[^.!?;\n]+", description):
        for match in _DIRECTED_FORCE.finditer(clause):
            if not _NEGATION.search(clause[max(0, match.start() - 45):match.start()]):
                quotes.append(clause.strip())
    return tuple(ReviewHint("pnp", f"photo:{photo.media_id}", quote) for quote in dict.fromkeys(quotes))


def _hints(source_id: str, text: str, *, resident: bool) -> tuple[ReviewHint, ...]:
    result = []
    for clause in re.findall(r"[^.!?;\n]+[.!?;]?", text):
        clause = clause.strip()
        if not clause or "?" in clause or (resident and (_NON_REPORT.search(clause) or _QUESTION_START.search(clause))):
            continue
        for agency, pattern, ordinary in _TOPICS:
            serious_fire = agency == "bfp" and re.search(r"\b(?:spreading|uncontrolled|out of control|(?:house|building|structure) (?:on fire|burning))\b", clause, re.I)
            if ordinary and re.search(ordinary, clause, re.I) and not serious_fire:
                continue
            for match in re.finditer(pattern, clause, re.I):
                if _NEGATION.search(clause[max(0, match.start() - 45):match.start()]):
                    continue
                hint = ReviewHint(agency, source_id, clause)
                if hint not in result:
                    result.append(hint)
                break
    return tuple(result)


def review_hints(assessment, photo_observations=(), resident_sources=()) -> tuple[ReviewHint, ...]:
    result = [hint for source, text in resident_sources for hint in _hints(source, text, resident=True)]
    flags = {flag.code for flag in getattr(assessment, "verification_flags", ())}
    category = getattr(assessment, "likely_incident_type", None)
    simulation_reported = any(_EXPLICIT_SIMULATION.search(text) and not _NON_REPORT.search(text)
                              for _, text in resident_sources)
    # A clear game/movie or an ordinary scene does not override a separate
    # resident report. Its pixels alone are not a reason to pick an agency.
    skip_photos = "photo_shows_media_playback" in flags or (
        category == "normal_or_non_emergency" and "photo_may_show_staged_scene" not in flags)
    for photo in photo_observations:
        if photo.accepted and photo.grounded_description and not _PLAYBACK.search(photo.grounded_description):
            if not simulation_reported and "photo_shows_media_playback" not in flags:
                result.extend(_depicted_force(photo))
            if not skip_photos and not simulation_reported:
                result.extend(_hints(f"photo:{photo.media_id}", photo.grounded_description, resident=False))
    return tuple(dict.fromkeys(result))
