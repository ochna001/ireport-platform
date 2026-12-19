import type { ResidentAssessmentView } from './agentKV2Client';

export type ResidentStatusMilestone =
  | 'received'
  | 'assigned'
  | 'responding'
  | 'on_scene'
  | 'resolved'
  | 'closed'
  | 'cancelled'
  | 'rejected'
  | 'update';

export interface ResidentStatusPresentation {
  label: string;
  hint: string;
  milestone: ResidentStatusMilestone;
}

/** These are report topics suggested by analysis, not confirmed diagnoses. */
export function getResidentIncidentTypeLabel(incidentType?: string | null): string {
  const key = String(incidentType || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const labels: Record<string, string> = {
    fire: 'Possible fire', fire_incident: 'Possible fire', flood: 'Possible flooding',
    road_crash: 'Possible road crash', accident: 'Possible road crash', vehicular_accident: 'Possible road crash',
    medical_emergency: 'Possible medical emergency', medical: 'Possible medical emergency',
    public_safety: 'Possible crime or violence', crime: 'Possible crime or violence',
    altercation: 'Possible physical confrontation', fighting: 'Possible physical confrontation',
    assault: 'Possible assault', violence: 'Possible violence',
    theft: 'Possible theft', robbery: 'Possible robbery',
    weapon_threat: 'Possible weapon threat', gunfire: 'Possible gunfire', shooting: 'Possible gunfire',
    stabbing: 'Possible stabbing', domestic_violence: 'Possible domestic violence',
    disaster: 'Possible disaster-related incident',
    geohazard_or_structural_damage: 'Possible landslide or structural damage',
    obstruction_or_utility_hazard: 'Possible road obstruction or utility hazard',
    water_rescue: 'Possible person in distress in water', open_water_incident: 'Possible person in distress in water',
    drowning: 'Possible drowning or water distress', drowning_incident: 'Possible drowning or water distress',
    maritime_incident: 'Possible boat or vessel emergency',
    emergency_transport: 'Possible emergency medical transport', patient_transport: 'Patient transport request',
    special_emergency: 'Other possible emergency',
  };
  if (labels[key]) return labels[key];
  return 'Incident report';
}

type QuickAssessmentInput = Pick<ResidentAssessmentView,
  'overview' | 'determined' | 'contextual_findings' | 'not_determined' | 'clarification_questions'>;

export interface ResidentQuickAssessment {
  summary: string;
  details: readonly string[];
  question: string | null;
}

const INTERNAL_ASSESSMENT_TEXT = /\b(?:gemini|siglip\w*|mimo|classifier|schema|provider|provenance|confidence|severity|priority|urgency|triage|unknown|null|undefined|assessment version|reasoning result|missing field|retry|U[1-4])\b/i;
const GENERIC_ASSESSMENT_TEXT = /^(?:response priority|reported warning signs require|reported conditions require|a dispatcher needs to review|detailed AI (?:analysis|assessment)|contextual (?:analysis|interpretation)|photo report with|no description supplied|media currentness and hidden injuries|the incident category or image appearance)/i;
const NO_EMERGENCY_CLAIM = /\b(?:no (?:real |active |actual |current )?emergency|not (?:an? )?(?:(?:active|actual|real|current) )?emergency|non[- ]emergency|(?:scene|person|people|everyone|everybody|report|image) (?:is|are|appears?) (?:completely )?safe|no (?:visible |immediate |ongoing )?danger|(?:fake|false) report)\b/i;

function readableAssessmentText(raw?: string | null): string | null {
  if (!raw?.trim()) return null;
  let text = raw.trim().replace(/\s+/g, ' ');
  if (INTERNAL_ASSESSMENT_TEXT.test(text) || GENERIC_ASSESSMENT_TEXT.test(text)
      || NO_EMERGENCY_CLAIM.test(text) || /\b(?:unavailable|invalid|could not determine)\b/i.test(text)) return null;
  // Plain labels are supported for old saved assessments. Unknown technical
  // values never become a new resident-facing emergency category.
  if (/^[a-z]+(?:_[a-z]+)+$/.test(text)) {
    const label = getResidentIncidentTypeLabel(text);
    return label === 'Incident report' ? null : label;
  }
  if (/\b[a-z]+_[a-z_]+\b/i.test(text)) return null;
  text = text.replace(/^Agent K identifies\s+/i, '').replace(/^Photo \d+:\s*/i, '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function shortAssessmentSentence(text: string, limit = 230): string {
  if (text.length <= limit) return text;
  const firstSentence = text.match(/^.+?[.!?](?:\s|$)/)?.[0].trim();
  if (firstSentence && firstSentence.length <= limit) return firstSentence;
  return `${text.slice(0, limit - 1).replace(/\s+\S*$/, '').replace(/[,:;.]$/, '')}…`;
}

/** A brief scene/account summary, kept separate from response status or priority. */
export function buildResidentQuickAssessment(
  assessment?: QuickAssessmentInput | null,
  options: { language?: 'en' | 'tl'; hasIncidentLocation?: boolean } = {},
): ResidentQuickAssessment {
  const filipino = options.language === 'tl';
  const fallback = filipino
    ? 'Kailangan pa ng detalye para maunawaan ang nangyari. Susuriin ng dispatcher ang report mo.'
    : 'More details are needed to understand what happened. A dispatcher will review your report.';
  const clean = (items: readonly string[] = []) => items.flatMap(item => {
    const value = readableAssessmentText(item);
    return value ? [value] : [];
  });
  // The concrete scene/account is more useful here than a generic response
  // priority sentence or an image-category label.
  const context = clean(assessment?.contextual_findings);
  const overview = readableAssessmentText(assessment?.overview);
  const determined = clean(assessment?.determined);
  const candidates = [...context, ...(overview ? [overview] : []), ...determined];
  const summary = candidates[0] ? shortAssessmentSentence(candidates[0]) : fallback;
  const summaryKey = summary.toLowerCase().replace(/[.!?]$/, '');
  const missingLabels: Record<string, [string, string]> = {
    water_distress: ['Whether anyone needs help in the water', 'Kung may nangangailangan ng tulong sa tubig'],
    vessel_distress: ['Whether the boat or its passengers still need help', 'Kung kailangan pa ng tulong ng bangka o mga pasahero'],
    emergency_transport: ["The patient's current condition and transport needs", 'Kasalukuyang kondisyon at kailangang transportasyon ng pasyente'],
    hazardous_exposure: ['The substance involved and whether anyone was exposed', 'Kung anong sangkap ang sangkot at kung may nalantad dito'],
    unresponsive: ['Whether the person is awake and responding', 'Kung gising at sumasagot ang tao'],
    abnormal_breathing: ['Whether the person is breathing normally', 'Kung normal ang paghinga ng tao'],
    injured: ['Whether anyone is injured', 'Kung may nasaktan'],
    people_at_risk: ['Whether anyone needs help now', 'Kung may nangangailangan ng tulong ngayon'],
    entrapment: ['Whether anyone is trapped', 'Kung may naipit o hindi makalabas'],
    current_fire: ['Whether the fire is still burning', 'Kung may apoy pa'],
    electrical_hazard: ['Whether electrical equipment or wires are involved', 'Kung may sangkot na kable o kagamitang de-kuryente'],
    public_safety_threat: ['Whether anyone is being threatened or in danger now', 'Kung may tinatakot o nasa panganib ngayon'],
    active_violence: ['Whether violence is happening now', 'Kung may pananakit o karahasan ngayon'],
    severe_bleeding: ['Whether anyone is bleeding heavily', 'Kung may malakas na pagdurugo'],
  };
  const missing = (assessment?.not_determined || []).flatMap(item => {
    if (options.hasIncidentLocation && /^(?:(?:missing|unconfirmed) )?(?:incident )?(?:location|address|coordinates?|gps(?: coordinates?)?)(?: (?:is )?(?:missing|needed|unavailable|unknown|unconfirmed))?\.?$/i.test(item.trim())) return [];
    const key = item.trim().toLowerCase().replace(/\s+/g, '_');
    const text = missingLabels[key]?.[filipino ? 1 : 0] || readableAssessmentText(item);
    return text ? [`${filipino ? 'Kailangan pang alamin' : 'Still needs checking'}: ${text}`] : [];
  });
  const seen = new Set([summaryKey]);
  const details = [...candidates, ...missing].flatMap(item => {
    const text = shortAssessmentSentence(item);
    const key = text.toLowerCase().replace(/[.!?]$/, '');
    if (seen.has(key)) return [];
    seen.add(key);
    return [text];
  }).slice(0, 3);
  const question = clean(assessment?.clarification_questions).find(item => /\?$/.test(item)) || null;
  return { summary, details, question };
}

const AGENCY_NAMES: Record<string, string> = {
  pnp: 'Philippine National Police',
  bfp: 'Bureau of Fire Protection',
  pdrrmo: 'Provincial Disaster Risk Reduction and Management Office',
  mdrrmo: 'Municipal Disaster Risk Reduction and Management Office',
};

export interface ResidentStationSummary {
  id?: number;
  name: string;
  agency?: string | null;
}

export interface ResidentIntake {
  state: 'awaiting_acceptance' | 'accepted' | 'transfer_pending' | 'main_dispatcher' | null;
  assigned_station?: ResidentStationSummary | null;
  owner_station?: ResidentStationSummary | null;
  target_station?: ResidentStationSummary | null;
}

export function getResidentReceivingStation(
  intake?: ResidentIntake | null,
  assignedStation?: { name?: string | null; agency?: string | null } | null,
): { name: string; agency: string | null } | null {
  if (assignedStation?.name?.trim()) {
    return { name: assignedStation.name.trim(), agency: assignedStation.agency ?? null };
  }
  const candidate = intake?.assigned_station || intake?.owner_station || intake?.target_station;
  if (candidate?.name?.trim()) {
    return { name: candidate.name.trim(), agency: candidate.agency ?? null };
  }
  return null;
}

function statusPresentation(status?: string | null, intake?: ResidentIntake | null, teamAssigned = false): ResidentStatusPresentation {
  switch (String(status || '').trim().toLowerCase()) {
    case 'ai_routing':
    case 'pending':
      if (intake?.state === 'awaiting_acceptance') return {
        label: 'Report routed', milestone: 'received',
        hint: `Your report was routed to ${intake.target_station?.name || 'a station desk'} for review. Responders have not been assigned.`,
      };
      if (intake?.state === 'accepted') return {
        label: 'With responsible station', milestone: 'received',
        hint: `${intake.owner_station?.name || 'The receiving desk'} is responsible for reviewing the report and assigning responders when needed.`,
      };
      if (intake?.state === 'transfer_pending') return {
        label: 'Report routed', milestone: 'received',
        hint: `The report is with ${intake.target_station?.name || intake.owner_station?.name || 'Admin'} for review and response planning.`,
      };
      return {
        label: 'Report received',
        hint: 'Your report is in the review queue. We will notify you when responders are assigned.',
        milestone: 'received',
      };
    case 'assigned':
      return {
        label: teamAssigned ? 'Team assigned' : 'Assigned to station',
        hint: teamAssigned ? 'A response team has been assigned. We will update you when the response is in progress.' : 'A station is responsible for your report. This does not yet mean a response team is on the way.',
        milestone: 'assigned',
      };
    case 'in_progress':
      return {
        label: 'Response in progress',
        hint: 'The assigned agency is responding to your report.',
        milestone: 'responding',
      };
    case 'responding':
      return {
        label: 'Response in progress',
        hint: 'The assigned agency is responding to your report.',
        milestone: 'responding',
      };
    case 'resolved':
      return {
        label: 'Resolved',
        hint: 'The response has been completed. You can review the report history below.',
        milestone: 'resolved',
      };
    case 'closed':
      return {
        label: 'Closed',
        hint: 'This report has been closed. You can review its history below.',
        milestone: 'closed',
      };
    case 'cancelled':
      return {
        label: 'Cancelled',
        hint: 'This report was cancelled.',
        milestone: 'cancelled',
      };
    case 'rejected':
      return {
        label: 'Report not accepted',
        hint: 'The report could not be accepted. Open the report history for more information.',
        milestone: 'rejected',
      };
    default:
      return {
        label: 'Update available',
        hint: 'Open the report history for the latest information.',
        milestone: 'update',
      };
  }
}

export function getResidentStatusPresentation(
  status?: string | null,
  intake?: ResidentIntake | null,
  language: 'en' | 'tl' = 'en',
  teamAssigned = false,
): ResidentStatusPresentation {
  const presentation = statusPresentation(status, intake, teamAssigned);
  if (language !== 'tl') return presentation;
  const copy: Record<ResidentStatusMilestone, [string, string]> = {
    received: ['Natanggap ang report', 'Nasa pila ng pagsusuri ang iyong report. Aabisuhan ka kapag may naitalagang responder.'],
    assigned: teamAssigned ? ['May nakatalagang team', 'May response team nang nakatalaga. Aabisuhan ka kapag nagsimula ang pagtugon.'] : ['Nakatalaga sa station', 'May station nang responsable sa report. Hindi pa ito nangangahulugang may team nang papunta.'],
    responding: ['Isinasagawa ang pagtugon', 'Tumutugon ang nakatalagang ahensya sa iyong report.'],
    on_scene: ['Nasa lugar ang mga responder', 'Nasa lugar na ng insidente ang mga responder.'],
    resolved: ['Nalutas', 'Tapos na ang pagtugon. Maaari mong tingnan ang kasaysayan ng report sa ibaba.'],
    closed: ['Isinara', 'Isinara na ang report na ito. Maaari mong tingnan ang kasaysayan nito sa ibaba.'],
    cancelled: ['Kinansela', 'Kinansela ang report na ito.'],
    rejected: ['Hindi tinanggap ang report', 'Hindi tinanggap ang report. Tingnan ang kasaysayan ng report para sa karagdagang impormasyon.'],
    update: ['May bagong update', 'Tingnan ang kasaysayan ng report para sa pinakabagong impormasyon.'],
  };
  if (presentation.milestone === 'received' && intake) {
    if (intake.state === 'awaiting_acceptance') return {
      milestone: 'received', label: 'Naipadala sa station',
      hint: `Ipinadala ang report sa ${intake.target_station?.name || 'station desk'} para suriin. Wala pang naitalagang responder.`,
    };
    if (intake.state === 'accepted') return {
      milestone: 'received', label: 'Nasa responsableng station',
      hint: `Responsable ang ${intake.owner_station?.name || 'station'} sa pagsusuri at pagtatalaga ng responder kung kailangan.`,
    };
    if (intake.state === 'transfer_pending') return {
      milestone: 'received', label: 'Naipadala sa station',
      hint: `Nasa ${intake.target_station?.name || intake.owner_station?.name || 'Admin'} ang report para sa pagsusuri at pagpaplano ng tugon.`,
    };
  }
  const [label, hint] = copy[presentation.milestone];
  return { ...presentation, label, hint };
}

export function isResidentTerminalStatus(status?: string | null): boolean {
  return ['resolved', 'closed', 'cancelled', 'rejected'].includes(String(status || '').trim().toLowerCase());
}

export function matchesResidentReportFilter(status: string, filter: 'all' | 'active' | 'completed'): boolean {
  return filter === 'all' || (filter === 'completed' ? isResidentTerminalStatus(status) : !isResidentTerminalStatus(status));
}

export function getResidentReportJourney(status: string, teamAssigned = false) {
  const { milestone } = getResidentStatusPresentation(status);
  if (milestone === 'rejected' || milestone === 'cancelled') {
    return { stages: ['submitted', milestone] as const, currentIndex: 1 };
  }
  return {
    stages: ['submitted', 'review', 'response', milestone === 'closed' ? 'closed' : 'resolved'] as const,
    currentIndex: milestone === 'resolved' || milestone === 'closed' ? 3
      : ['responding', 'on_scene'].includes(milestone) || (milestone === 'assigned' && teamAssigned) ? 2 : 1,
  };
}

export function getResidentAgencyPresentation(
  agencyType?: string | null,
  status?: string | null,
): { label: string; name: string; isAssigned: boolean } {
  const normalizedStatus = String(status || '').trim().toLowerCase();
  const normalizedAgency = String(agencyType || '').trim().toLowerCase();
  const isAssigned = !['', 'unknown'].includes(normalizedAgency)
    && !['', 'ai_routing', 'pending', 'rejected', 'cancelled'].includes(normalizedStatus);

  if (!isAssigned) {
    return {
      label: 'Agency assignment',
      name: isResidentTerminalStatus(status) ? 'Not assigned' : 'Pending',
      isAssigned: false,
    };
  }

  return {
    label: 'Assigned agency',
    name: AGENCY_NAMES[normalizedAgency] || normalizedAgency.toUpperCase(),
    isAssigned: true,
  };
}

export function isResidentNotifiableStatus(status?: string | null): boolean {
  return ['assigned', 'in_progress', 'responding', 'resolved', 'closed', 'cancelled', 'rejected']
    .includes(String(status || '').toLowerCase());
}

