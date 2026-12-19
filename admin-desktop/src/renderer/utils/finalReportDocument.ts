import { MDRRMO_TALLY_CATEGORIES } from '../../shared/mdrrmoTally';
import { validReportCount, type CountInput } from '../../shared/reportInputRules';

/** Formatting only: these helpers never mark facts verified or grant publication authority. */
export function reportText(value: unknown, fallback = 'Not recorded'): string {
  const text = String(value ?? '')
    .replace(/[0-9#*]\uFE0F?\u20E3/gu, '')
    .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\uFE0F\u200D]/gu, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return text || fallback;
}

export function reportCount(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const count = Number(value);
  return validReportCount(value) ? count : null;
}

export function reportedCasualtyTotal(explicit: CountInput, ...parts: CountInput[]): CountInput {
  if(explicit!==null)return explicit;
  if(!parts.every(part=>part!==null&&validReportCount(part)))return null;
  const total=parts.reduce<number>((sum,part)=>sum+Number(part),0);
  return validReportCount(total)?total:null;
}

export function reportDate(value: unknown): string {
  if (!value) return 'Not recorded';
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? 'Not recorded' : `${date.toLocaleString('en-PH', {
    timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short',
  })} PHT`;
}

export function decodeReportValue(value: unknown): any {
  for (let attempt = 0; attempt < 3 && typeof value === 'string'; attempt++) {
    const text = value.trim();
    if (!/^[\[{"]/.test(text)) break;
    try { value = JSON.parse(text); } catch { break; }
  }
  return value;
}

const internalFields = new Set([
  'id', 'timestamp', 'agent_k_assessment', 'agent_k_photo_observations', 'raw_vlm_output',
  'model_metadata', 'provider_provenance', 'response_requirements', 'uncertainty_reasons',
  'ai_analysis', 'ai_assessment', 'ai_suggestions', 'source_snapshot', 'input_snapshot_hash',
  'auth_token', 'access_token', 'refresh_token', 'operation_id', 'publish_operation_id',
]);

export function reportContentEntries(value: unknown): [string, unknown][] {
  const decoded = decodeReportValue(value);
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return [];
  return Object.entries(decoded).filter(([key, item]) => {
    if (internalFields.has(key) || /^(?:agent_k_|ai_|raw_)/.test(key) || key.endsWith('_token') || key.endsWith('_position') || key.endsWith('Position')) return false;
    if (['suspects', 'victims'].includes(key) && `${key}_data` in decoded) return false;
    if (key === 'patients_data' && 'patients' in decoded) return false;
    return item !== undefined && item !== null && item !== '';
  });
}

export function sameReviewedReportDetails(left: unknown, right: unknown): boolean {
  const stable = (value: unknown, root = false): unknown => {
    const decoded = decodeReportValue(value);
    if (Array.isArray(decoded)) return decoded.map(item => stable(item));
    if (decoded && typeof decoded === 'object') return Object.fromEntries(Object.entries(decoded)
      .filter(([key]) => !(root && key === 'timestamp')).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, stable(item)]));
    return decoded;
  };
  return JSON.stringify(stable(left, true)) === JSON.stringify(stable(right, true));
}

export function reportAttributionRows(report: any): [string, string][] {
  return [
    ['Prepared by', reportText(report?.prepared_by_name)],
    ['Desk review by', reportText(report?.reviewed_by_name)],
    ['Desk review recorded', reportDate(report?.reviewed_at)],
    ['Approved by Chief', reportText(report?.approved_by_name)],
    ['Approval recorded', reportDate(report?.approved_at)],
    ['Published by', reportText(report?.published_by_name || report?.completed_by_name)],
    ['Published at', reportDate(report?.completed_at)],
  ];
}

const labels: Record<string, string> = {
  casualties_category: 'Casualty count range',
  sources: 'Data sources',
  bfp_operations: 'After-fire operations', engineState: 'Engine recording status', agentState: 'Agent recording status', hoseState: 'Hose recording status', refillCount: 'Water refill count', waterLitres: 'Water replenished (L)', fuelLitres: 'Fuel consumed (L)', diameterMm: 'Diameter (mm)', lineCount: 'Number of lines', sectionCount: 'Hose sections', sectionLengthM: 'Section length (m)', totalLengthM: 'Total length (m)',
  bfp_statistics: 'BFP reporting details', operation: 'Operation performed', fireGroup: 'Fire category', arrivalAlarm: 'Alarm upon arrival', causeGroup: 'Reviewed cause group', nonStructural: 'Non-structural involvement', callReceivedAt: 'Call received', sceneArrivalAt: 'Arrived at scene',
  tally_category: 'MDRRMO tally category',
  incident_type: 'Final incident types', narrative: 'Narrative report', timestamp: 'Report time', report_type: 'Report type',
  disaster_type: 'Disaster type', affected_area: 'Affected area / Barangay(s)',
  casualties_count: 'Reported casualty count', casualties_dead: 'Reported deaths',
  casualties_injured: 'Injured', casualties_missing: 'Missing',
  families_affected: 'Families affected', individuals_affected: 'Individuals affected',
  damage_level: 'Damage level', damage_details: 'Damage details',
  suspects_data: 'Persons recorded as suspects', victims_data: 'Persons recorded as victims', patients_data: 'Patients',
  media_urls: 'Attachments', media_count: 'Attachment count', evidence_count: 'Evidence count',
  number_of_victims: 'Number of victims', c_spine: 'C-spine', avpu: 'Consciousness',
  meds: 'Medications', loc: 'Loss of consciousness', cap_refill: 'Capillary refill',
  bp: 'Blood pressure', spo2: 'SpO2', temp: 'Temperature', obs_time: 'Observation time',
  pulse_rate: 'Pulse rate', resp_rate: 'Respiratory rate', cap_vital: 'Capillary refill',
  gcs_eye: 'GCS eye', gcs_verbal: 'GCS verbal', gcs_motor: 'GCS motor', gcs_total: 'GCS total',
  manage_airway: 'Airway management', manage_circ: 'Circulation management',
  manage_wound: 'Wound care', manage_immob: 'Immobilization', manage_other: 'Other management',
  time_call: 'Time of call', time_dispatch: 'Dispatch time', time_scene: 'Arrival at scene',
  time_depart: 'Departure from scene', time_facility: 'Arrival at facility',
  time_handover: 'Handover time', time_clear: 'Clear time', time_base: 'Return to base',
  t1: 'Reading 1', t2: 'Reading 2', t3: 'Reading 3',
  firstName: 'First name', middleName: 'Middle name', lastName: 'Last name',
  caseNumber: 'Case reference', suspects_count: 'Persons recorded as suspects', victims_count: 'Reported persons affected',
  patients_count: 'Patients recorded', alarmType: 'Fire alarm classification', classOfFire: 'Fire class',
  rootCause: 'Reported fire cause', estimatedDamage: 'Estimated damage', peopleInjured: 'Reported injuries',
  natureOfCall: 'Nature of call', emergencyType: 'Emergency type', areaType: 'Area type',
  incidentLocation: 'Incident location', facilityName: 'Receiving facility', facilityType: 'Facility type',
  nextOfKin: 'Next of kin', chiefComplaint: 'Chief complaint', capRefill: 'Capillary refill',
  pulseRate: 'Pulse rate', respRate: 'Respiratory rate', obsTime: 'Observation time',
  actionsTaken: 'Actions taken', actions_taken: 'Actions taken', outcome: 'Outcome and handover',
};

export function reportFieldLabel(key: string): string {
  if (labels[key]) return labels[key];
  const words = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
  return reportText(words.charAt(0).toUpperCase() + words.slice(1));
}

export function reportFieldValue(field: string, value: unknown): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  const text = reportText(value);
  if (['engineState', 'agentState', 'hoseState'].includes(field)) return ({ not_recorded: 'Not recorded / unknown', recorded: 'Recorded', not_applicable: 'Not used / not applicable' } as Record<string, string>)[text] || text;
  if (field === 'tally_category') {
    const category = MDRRMO_TALLY_CATEGORIES.find(category => category.key === text);
    return category ? category.label.toLowerCase().replace(/\b\w/g, letter => letter.toUpperCase()) : text;
  }
  if (field === 'report_type') return ({
    PNP: 'Police response report', BFP: 'Fire response report',
    MDRRMO_EMERGENCY: 'Emergency response report', EMERGENCY: 'Emergency response report',
    MDRRMO_DISASTER: 'Disaster response report', DISASTER: 'Disaster response report',
    MDRRMO: 'MDRRMO response report', GENERAL: 'General response report',
  } as Record<string, string>)[text.toUpperCase()] || text;
  if (field === 'source' && text.toLowerCase() === 'responder') return 'Field officer report';
  return text;
}

export function reportDocumentRows(value: unknown, prefix = '', field = ''): [string, string][] {
  const decoded = decodeReportValue(value);
  // Source fingerprints are internal matching data, not report prose.
  if (field === 'sources' && decoded && typeof decoded === 'object' && !Array.isArray(decoded)) return Object.entries(decoded)
    .filter(([, source]) => source && typeof source === 'object' && typeof (source as any).label === 'string')
    .map(([path, source]) => [[prefix, reportFieldLabel(path.replace(/\.(\d+)$/, (_, index) => ` ${Number(index) + 1}`))].filter(Boolean).join(' / '), (source as any).label]);
  if (Array.isArray(decoded)) {
    if (!decoded.length) return [[prefix, 'No entries recorded']];
    return decoded.flatMap((item, index) => reportDocumentRows(item, `${prefix} ${index + 1}`.trim(), field));
  }
  if (decoded && typeof decoded === 'object') return reportContentEntries(decoded)
    .filter(([key]) => key !== 'media_urls')
    .flatMap(([key, item]) => reportDocumentRows(item, [prefix, reportFieldLabel(key)].filter(Boolean).join(' / '), key));
  return [[prefix, reportFieldValue(field, decoded)]];
}


