import { isProvisionalMediaHazard, isResidentReportedFact, type ResponseRequirements } from './responseRequirements';
import { normalizeAssessmentIncidentType } from './assessmentPresentation';

export interface AdvisoryQuestionContext {
  likely_incident_type?: string | null;
  questions_to_improve_confidence?: string[];
  visible_hazards?: string[];
  photo_findings?: { accepted: boolean; incident_signals?: Array<[string, number]> }[];
}

const questionFields: Record<string, RegExp> = {
  water_distress: /person in the water|need help now|already been assisted|drowning|nalulunod|nakaahon|(?:help|danger|distress).{0,50}\bwater\b|\bwater\b.{0,50}(?:help|danger|distress)/i,
  vessel_distress: /boat|vessel|ship|bangka|barko/i,
  emergency_transport: /transport|ambulance|ambulansya|taken|destination/i,
  hazardous_exposure: /substance|chemical|spill|exposed|kemikal|gas leak/i,
  unresponsive: /awake|responding|conscious|malay|sumasagot/i,
  abnormal_breathing: /breath|humihinga|paghinga/i,
  injured: /injur|hurt|pain|nasaktan|sugat/i,
  entrapment: /trapped|unable to get|cannot get out|naipit|makalabas/i,
  people_at_risk: /in (?:immediate |current )?danger|at risk|nanganganib|panganib/i,
  current_fire: /is there a fire|fire (?:happening|still active|still burning)|may sunog/i,
  electrical_hazard: /electrical|live wire|kuryente/i,
  active_violence: /violence|fighting|altercation|assault|threat|weapon|pananakit|nag-aaway|armas/i,
  public_safety_threat: /crime|conflict|police|robbery|theft|nakawan|gulo/i,
};

function questionIntents(question: string): Set<string> {
  const intents = new Set(Object.keys(questionFields).filter(field => questionFields[field].test(question)));
  const patterns: Record<string, RegExp> = {
    incident_description: /what (?:happened|is happening|specific (?:incident|hazard|problem))/i,
    help_needed: /what help|what (?:kind|type) of (?:help|assistance)|what assistance/i,
    fire_control: /controlled|under control|contained/i,
    fire_source: /what is (?:burning|producing.*(?:fire|smoke))|where is the smoke coming from/i,
    media_time: /when (?:was|were).*(?:taken|recorded|captured)|when did you (?:take|record|capture)|when did this (?:damage |)happen/i,
    location: /exact (?:incident )?location|nearest landmark|where (?:is this|did (?:it|this) happen)/i,
    current_incident: /still happening|still ongoing|current incident/i,
    outside_photo: /outside.*(?:photo|frame|area|view)|outside the area shown|beyond the frame/i,
    weather_check: /\b(?:weather|rain|rainfall|storm|drainage|burst pipe|broken pipe|clear sky|dry)\b/i,
    seismic_check: /\b(?:earthquake|seismic|shaking|tremor|lindol)\b/i,
    corroboration: /\b(?:other residents|other reports|anyone else reported)\b/i,
  };
  for (const [intent, pattern] of Object.entries(patterns)) if (pattern.test(question)) intents.add(intent);
  if (intents.has('fire_source') && intents.has('fire_control')) intents.add('current_fire');
  // Preserve distinct quantities, identities, causes, and other detail requests.
  if (/\b(?:how many|how deep|how long|who|which|why|what (?:substance|chemical|symptoms|caused))\b/i.test(question)) {
    intents.add('detail:' + question.toLowerCase().replace(/[^\w\s]/g, ''));
  }
  return intents;
}

/** Prefer the backend's contextual Gemini questions; retain a useful fallback
 * for older saved assessments without requesting another model call on render. */
export function selectAdvisoryQuestions(assessment?: ResponseRequirements | null,
  evidence?: AdvisoryQuestionContext | null, residentDescription?: string | null,
  verificationQuestions: string[] = []): string[] {
  const reported = (assessment?.facts || []).filter(isResidentReportedFact);
  const positive = reported.some(fact => fact.value === 'yes');
  const urgent = ['immediate_review', 'urgent_review'].includes(assessment?.priority || '');
  const signals = (evidence?.photo_findings || []).filter(photo => photo.accepted)
    .flatMap(photo => photo.incident_signals || []).filter(([,score]) => Number.isFinite(score) && score >= 0.65 && score <= 1)
    .sort((a,b) => b[1] - a[1]);
  const category = normalizeAssessmentIncidentType(evidence?.likely_incident_type && evidence.likely_incident_type !== 'unknown'
    ? evidence.likely_incident_type : signals[0]?.[0]);
  const noContext = !urgent && !positive && !evidence?.visible_hazards?.length
    && (!category || ['unknown','normal_or_non_emergency'].includes(category));
  const hasAccount = Boolean(residentDescription?.trim() && !/^Photo report with \d+ photos? and no written description\.?$/i.test(residentDescription.trim()));
  const unanswered = (question: string) => {
    const fields = Object.keys(questionFields).filter(field => questionFields[field].test(question));
    const asksDetails = /^(who|where|when|what|why|how|which|sino|saan|kailan|ano|bakit|paano|ilan)\b/i.test(question);
    if (fields.length && !asksDetails && fields.every(field => new Set(reported.filter(fact => fact.field === field && fact.value !== 'unknown').map(fact => fact.value)).size === 1)) return false;
    return !(noContext && fields.length && fields.every(field => ['injured','people_at_risk','entrapment','unresponsive','abnormal_breathing'].includes(field)));
  };
  const contextual = (evidence?.questions_to_improve_confidence || []).filter(unanswered);
  const screening = assessment?.next_questions || [];
  const opening = noContext && !hasAccount ? ['What happened, and what help do you need?'] : [];
  const topic = !positive && !contextual.length ? ({
    fire: 'What is burning, and is the fire still active?',
    road_crash: 'Does this photo show a road crash, and what happened?',
    flood: 'Is the water rising, and are homes or roads being affected?',
    geohazard_or_structural_damage: 'Is the ground or structure still moving or collapsing?',
    obstruction_or_utility_hazard: 'What is blocked or damaged, and is anyone exposed to it now?',
    medical_emergency: 'What symptoms does the person have, and are they awake and breathing normally?',
    water_rescue: 'Does the person need help in the water now, or have they already been brought to safety?',
    open_water_incident: 'Does the person need help in the water now, or have they already been brought to safety?',
    drowning: 'Is the person out of the water, awake, and breathing normally?',
    drowning_incident: 'Is the person out of the water, awake, and breathing normally?',
    maritime_incident: 'What happened to the boat or vessel, where is it now, and how many people need help?',
    emergency_transport: 'Why is urgent transport needed, and what is the patient’s condition now?',
    patient_transport: 'What transport help is needed, and is there a current medical emergency?',
    special_emergency: 'What specific danger is happening now, and who needs immediate help?',
    public_safety: 'What happened, is anyone in danger now, and is the situation still ongoing?',
    smoke: 'Where is the smoke coming from, and is anyone affected by it now?',
    hazmat: 'What substance or leak is involved, and is anyone exposed or feeling unwell?',
    electrical_hazard: 'What wire or equipment is damaged, and is anyone exposed to it now?',
    rescue: 'Who needs help, where are they, and what is preventing them from reaching safety?',
  } as Record<string,string>)[category || ''] : undefined;
  const fallback = noContext ? [] : topic ? [topic, ...screening.filter(question => !(category === 'fire' && questionFields.current_fire.test(question)))] : screening;
  const contextualIntents = new Set(contextual.flatMap(question => [...questionIntents(question)]));
  const primaryVerifyIntents = ['media_time', 'weather_check', 'seismic_check', 'outside_photo'];
  const uncoveredVerification = verificationQuestions.filter(question => {
    const intents = questionIntents(question);
    const matchingPrimary = primaryVerifyIntents.filter(intent => intents.has(intent));
    return !matchingPrimary.length || !matchingPrimary.every(intent => contextualIntents.has(intent));
  });
  const ordered = urgent || isProvisionalMediaHazard(assessment)
    ? [...screening.slice(0, 2), ...contextual, ...uncoveredVerification, ...screening.slice(2)]
    : [...opening, ...contextual, ...uncoveredVerification, ...(contextual.length ? [] : fallback)];
  const seen = new Set<string>();
  const coveredIntents = new Set<string>();
  const result = ordered.map(question => question.trim()).filter(question => {
    if (!question || !unanswered(question)) return false;
    const key = question.toLowerCase().replace(/[?.!]+$/, '');
    if (seen.has(key)) return false;
    seen.add(key);
    const intents = questionIntents(question);
    if (intents.size && [...intents].every(intent => coveredIntents.has(intent))) return false;
    intents.forEach(intent => coveredIntents.add(intent));
    return true;
  });
  if (!result.length && !screening.length && !contextual.length) return ['What happened, and what help do you need?'];
  return result.slice(0, 4);
}
