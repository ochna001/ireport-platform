import type { SupabaseClient } from '@supabase/supabase-js';
import { MDRRMO_TALLY_CATEGORIES, tallyReceivedDate, validateTallyRequest,
  type MdrrmoTallyCategory, type MdrrmoTallyData, type MdrrmoTallyRequest } from '../shared/mdrrmoTally';
import { extractMdrrmoStatistics } from './mdrrmoDetailedStatisticsData';
import { isVerifiedPinReportAdmin } from './reportIdentity';

type TallyClient = Pick<SupabaseClient, 'auth' | 'from'>;
type Row = Record<string, unknown>;
const PAGE_SIZE = 1000;
const STATION_BATCH_SIZE = 100;
const categoryKeys = new Set<string>(MDRRMO_TALLY_CATEGORIES.map(category => category.key));

function object(value: unknown): Row | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : null;
}

/** Legacy report forms sometimes serialized a JSON value more than once. */
function decode(value: unknown): unknown {
  for (let depth = 0; depth < 3 && typeof value === 'string'; depth++) {
    try { value = JSON.parse(value); } catch { break; }
  }
  return value;
}

function label(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalized(value: unknown): string {
  return label(value).toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

async function allPages<T>(query: () => any, message: string): Promise<T[]> {
  const result: T[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await query().range(offset, offset + PAGE_SIZE - 1);
    if (error || !Array.isArray(data)) throw new Error(message);
    result.push(...data);
    if (data.length < PAGE_SIZE) return result;
  }
}

function isMdrrmo(agency: Row): boolean {
  return ['mdrrmo', 'pdrrmo'].includes(normalized(agency.short_name)) || normalized(agency.report_template) === 'mdrrmo';
}

const approvedAliases: Record<string, MdrrmoTallyCategory> = {
  'vehicular accident': 'vehicular_accident', 'road crash': 'vehicular_accident',
  'medical': 'medical_attention', 'medical attention': 'medical_attention', 'medical emergency': 'medical_attention',
  'patient transport': 'patient_transport', 'emergency patient transport': 'patient_transport',
  'open water incident': 'open_water_incident', 'open water rescue': 'open_water_incident',
  'drowning': 'drowning_incident', 'drowning incident': 'drowning_incident',
  'maritime incident': 'maritime_incident', 'maritime emergency': 'maritime_incident',
  'fire': 'fire_incident', 'fire incident': 'fire_incident',
  'special cases': 'special_cases', 'special case': 'special_cases',
};

function approvedCategory(details: Row, issues: string[]): MdrrmoTallyCategory | null {
  // An explicit but invalid reviewed category must not be replaced by a guess.
  if (details.tally_category !== undefined && details.tally_category !== null && details.tally_category !== '') {
    const key = label(details.tally_category);
    if (categoryKeys.has(key)) return key as MdrrmoTallyCategory;
    const alias = approvedAliases[normalized(key)];
    if (alias) return alias;
    issues.push('The published tally category is not recognized.');
    return null;
  }
  const mapped = approvedAliases[normalized(details.emergencyType ?? details.emergency_type)];
  if (mapped) return mapped;
  issues.push('The published report needs a tally category.');
  return null;
}

function explicitlyNonEmergency(details: Row): boolean {
  const nature = normalized(details.natureOfCall ?? details.nature_of_call);
  const type = normalized(details.emergencyType ?? details.emergency_type);
  const excluded = new Set(['non emergency', 'non emergency transport', 'non emergency patient transport',
    'standby', 'standby duty', 'scheduled activity', 'scheduled transport', 'scheduled patient transport',
    'scheduled transfer', 'routine transport', 'routine transfer', 'drill', 'training']);
  return [nature, type, normalized(details.report_type)].some(value => excluded.has(value));
}

const patientFields = new Set(['name', 'patientname', 'age', 'sex', 'gender', 'address', 'nextofkin',
  'chiefcomplaint', 'cspine', 'airway', 'breathing', 'pulse', 'skin', 'loc', 'consciousness', 'caprefill',
  'signs', 'allergies', 'medications', 'history', 'oral', 'events', 'vitals', 'gcseye', 'gcsverbal',
  'gcsmotor', 'gcstotal', 'manageairway', 'managecirc', 'managewound', 'manageother',
  'interventions', 'patientnarrative']);

function hasValue(value: unknown): boolean {
  if (typeof value === 'string') return !!value.trim() && !['n/a', 'na', 'unknown', 'not specified'].includes(value.trim().toLowerCase());
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.some(hasValue);
  const row = object(value);
  return row ? Object.values(row).some(hasValue) : false;
}

function meaningfulPatient(value: unknown): boolean {
  const row = object(value);
  return !!row && Object.entries(row).some(([key, item]) => patientFields.has(key.toLowerCase().replace(/_/g, '')) && hasValue(item));
}

function explicitPatientCount(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !/^\d+$/.test(value.trim())) return null;
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function hasEmergencyPatientRecord(details: Row): boolean {
  const rawCount = details.patients_count ?? details.patientsCount;
  if (rawCount !== undefined && rawCount !== null && String(rawCount).trim() !== '') return true;
  for (const key of ['patients', 'patients_data']) {
    if (details[key] === undefined || details[key] === null) continue;
    const decoded = decode(details[key]);
    if (Array.isArray(decoded) && decoded.some(meaningfulPatient)) return true;
  }
  return false;
}

function patientCount(details: Row, issues: string[]): number | null {
  const rawCount = details.patients_count ?? details.patientsCount;
  const explicit = explicitPatientCount(rawCount);
  if (rawCount !== undefined && rawCount !== null && rawCount !== '' && explicit === null) {
    issues.push('The published patient count is not valid.');
  }
  let patients: unknown[] | null = null;
  for (const key of ['patients', 'patients_data']) {
    if (details[key] === undefined || details[key] === null) continue;
    const decoded = decode(details[key]);
    if (!Array.isArray(decoded)) {
      issues.push('A published patient list could not be read.');
      continue;
    }
    if (patients === null) patients = decoded;
    else if (patients.filter(meaningfulPatient).length !== decoded.filter(meaningfulPatient).length) {
      issues.push('The published patient lists have different totals.');
    }
  }
  if (patients !== null) {
    const count = patients.filter(meaningfulPatient).length;
    if (count !== patients.length) issues.push('Blank patient entries were not counted.');
    if (explicit !== null && explicit !== count) issues.push('The published patient count differs from its patient list.');
    if (count === 0 && explicit !== 0) {
      issues.push('The published report has no confirmed patient total.');
      return null;
    }
    return count;
  }
  if (explicit !== null) return explicit;
  issues.push('The published report has no recorded patient total.');
  return null;
}

/** Published final reports only. The renderer cannot supply its own role or station authority. */
export async function loadMdrrmoTallyData(client: TallyClient, input: MdrrmoTallyRequest, includeStatistics = false): Promise<MdrrmoTallyData> {
  const request = validateTallyRequest(input);
  const { data: identity, error: authError } = await client.auth.getUser();
  if (authError || !identity.user?.id) throw new Error('Sign in with your station account to export the tally.');
  const actorId = identity.user.id;
  const { data: profile, error: profileError } = await client.from('profiles')
    .select('id,role,station_id,agency_id,account_disabled').eq('id', actorId).single();
  if (profileError || !profile || profile.id !== actorId || profile.account_disabled === true) {
    throw new Error('Your active station account could not be verified.');
  }
  const role = isVerifiedPinReportAdmin(identity.user) && ['admin', 'chief'].includes(normalized(profile.role)) ? 'admin' : normalized(profile.role);
  if (!['admin', 'chief', 'desk officer'].includes(role)) throw new Error('Only Admin, Chief, or Desk Officer accounts can export this tally.');
  const agencies = await allPages<Row>(() => client.from('agencies')
    .select('id,name,short_name,report_template').order('id', { ascending: true }), 'The reporting agencies could not be loaded.');
  const agencyIds = agencies.filter(isMdrrmo).map(agency => Number(agency.id)).filter(Number.isSafeInteger);
  if (!agencyIds.length) throw new Error('No MDRRMO reporting agency is available.');
  const stations = await allPages<Row>(() => client.from('agency_stations')
    .select('id,name,agency_id').in('agency_id', agencyIds).order('id', { ascending: true }), 'The MDRRMO stations could not be loaded.');
  let scopedStations = stations;
  if (role !== 'admin') {
    const ownStation = stations.find(station => Number(station.id) === profile.station_id && Number(station.agency_id) === profile.agency_id);
    if (!ownStation) throw new Error('Your account must belong to an MDRRMO reporting station.');
    if (request.stationId !== undefined && request.stationId !== profile.station_id) {
      throw new Error('Your tally is limited to your responsible station.');
    }
    scopedStations = [ownStation];
  } else if (request.stationId !== undefined) {
    scopedStations = stations.filter(station => Number(station.id) === request.stationId);
    if (!scopedStations.length) throw new Error('Choose an MDRRMO reporting station.');
  }
  const scopeLabel = scopedStations.length === 1 ? label(scopedStations[0].name) || 'MDRRMO station' : 'All MDRRMO reporting stations';
  const base: MdrrmoTallyData = { fromDate: request.fromDate, toDate: request.toDate, scopeLabel: request.category ? `${scopeLabel} · ${MDRRMO_TALLY_CATEGORIES.find(c=>c.key===request.category)?.label}` : scopeLabel,
    generatedAt: new Date().toISOString(), records: [], excludedNonEmergency: 0, excludedDisaster: 0 };
  if (!scopedStations.length) return base;
  const stationNames = new Map(scopedStations.map(station => [Number(station.id), label(station.name) || 'MDRRMO station']));
  const from = `${request.fromDate}T00:00:00+08:00`;
  const until = new Date(Date.parse(`${request.toDate}T00:00:00+08:00`) + 86400000).toISOString();
  const published = new Map<string, { row: Row; incident: Row; publishedAt: string }>();
  const ids = [...stationNames.keys()];
  for (let start = 0; start < ids.length; start += STATION_BATCH_SIZE) {
    const stationIds = ids.slice(start, start + STATION_BATCH_SIZE);
    const rows = await allPages<Row>(() => client.from('final_reports')
      .select('id,incident_id,report_details,completed_at,approved_at,incidents!inner(id,incident_reference,short_code,created_at,assigned_station_id)')
      .in('incidents.assigned_station_id', stationIds).gte('incidents.created_at', from).lt('incidents.created_at', until)
      .order('id', { ascending: true }), 'The published final reports could not be loaded.');
    for (const row of rows) {
      const incident = object(Array.isArray(row.incidents) ? row.incidents[0] : row.incidents);
      const id = label(row.incident_id);
      if (!incident || !id || label(incident.id) !== id || !stationNames.has(Number(incident.assigned_station_id))) continue;
      const received = tallyReceivedDate(label(incident.created_at));
      if (!received || received < request.fromDate || received > request.toDate) continue;
      const publishedAt = label(row.approved_at) || label(row.completed_at);
      if (!publishedAt || !Number.isFinite(Date.parse(publishedAt))) continue;
      const prior = published.get(id);
      if (!prior || Date.parse(publishedAt) > Date.parse(prior.publishedAt)) published.set(id, { row, incident, publishedAt });
    }
  }
  let excludedDisaster = 0;
  for (const [id, { row, incident, publishedAt }] of published) {
    const issues: string[] = [];
    const details = object(decode(row.report_details)) || {};
    if (explicitlyNonEmergency(details)) { base.excludedNonEmergency++; continue; }
    const isDisaster = ['disaster', 'mdrrmo disaster'].includes(normalized(details.report_type))
      || Boolean(label(details.disaster_type ?? details.disasterType));
    if (isDisaster && (!label(details.tally_category) || !hasEmergencyPatientRecord(details))) {
      excludedDisaster++;
      continue;
    }
    const category = approvedCategory(details, issues);
    if(request.category&&category!==request.category)continue;
    const patients = patientCount(details, issues);
    base.records.push({ id, reference: label(incident.incident_reference) || label(incident.short_code) || id,
      reportedAt: label(incident.created_at), publishedAt,
      stationName: stationNames.get(Number(incident.assigned_station_id))!,
      category, patients, issues: [...new Set(issues)],
      ...(includeStatistics ? { statistics: extractMdrrmoStatistics(details, patients) } : {}) });
  }
  base.records.sort((left, right) => left.reportedAt.localeCompare(right.reportedAt) || left.id.localeCompare(right.id));
  base.excludedDisaster = excludedDisaster;
  return base;
}
