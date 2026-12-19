import { MDRRMO_AREA_TYPES, MDRRMO_CLINICAL_LABELS, MDRRMO_FACILITY_TYPES, MDRRMO_TRANSPORT_OUTCOMES,
  type MdrrmoPatientStatistics, type MdrrmoReportStatistics, type MdrrmoStatisticsGeography } from '../shared/mdrrmoDetailedStatistics';
import { barangaysByMunicipality } from '../renderer/data/camarinesNorteLocations';

type Row = Record<string, unknown>;

function object(value: unknown): Row | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : null;
}

function decode(value: unknown): unknown {
  for (let depth = 0; depth < 3 && typeof value === 'string'; depth++) {
    try { value = JSON.parse(value); } catch { break; }
  }
  return value;
}

function normalized(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toLowerCase() : '';
}

function enumValue<const T extends readonly string[]>(value: unknown, options: T): T[number] | null {
  return options.find(option => normalized(option) === normalized(value)) ?? null;
}

function callTime(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const clock24 = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (clock24) {
    const hour24 = Number(clock24[1]);
    const minute24 = Number(clock24[2]);
    return hour24 < 24 && minute24 < 60 ? `${String(hour24).padStart(2, '0')}:${clock24[2]}` : null;
  }
  const clock12 = /^(\d{1,2}):(\d{2})\s*(am|pm)$/i.exec(text);
  if (!clock12) return null;
  const hour = Number(clock12[1]);
  const minute = Number(clock12[2]);
  if (hour < 1 || hour > 12 || minute > 59) return null;
  const converted = hour % 12 + (clock12[3].toLowerCase() === 'pm' ? 12 : 0);
  return `${String(converted).padStart(2, '0')}:${clock12[2]}`;
}

// Keep this criterion aligned with the tally loader: blank form templates are not patients.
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

function meaningfulPatient(value: unknown): value is Row {
  const row = object(value);
  return !!row && Object.entries(row).some(([key, item]) => patientFields.has(key.toLowerCase().replace(/_/g, '')) && hasValue(item));
}

function ageYears(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !/^\d+$/.test(value.trim())) return null;
  const age = Number(value);
  return Number.isInteger(age) && age >= 0 && age <= 120 ? age : null;
}

function sex(value: unknown): 'Male' | 'Female' | null {
  const text = normalized(value);
  return ['m', 'male'].includes(text) ? 'Male' : ['f', 'female'].includes(text) ? 'Female' : null;
}

type ClinicalMap = Record<string, string[]>;
const clinicalMap = (entries: Record<string, string[]>): ClinicalMap =>
  Object.fromEntries(Object.entries(entries).map(([key, value]) => [normalized(key), value]));
const woundMap = clinicalMap({
  None: [], Bandage: ['DRESSING & BANDAGING'], 'Dressing & Bandaging': ['DRESSING & BANDAGING'],
  'Cleaning & Disinfecting': ['CLEANING'], Pressure: ['BLEEDING CONTROL'],
  Tourniquet: ['BLEEDING CONTROL'], Compression: ['BLEEDING CONTROL'],
});
const immobilizationMap = clinicalMap({
  None: [], 'C-Collar': ['C-COLLAR'], Backboard: ['SPINE BOARD'], Spineboard: ['SPINE BOARD'],
  KED: ['KED'], Splint: ['SPLINTS'], Splints: ['SPLINTS'],
});
const dcapMap = clinicalMap({
  ...Object.fromEntries(MDRRMO_CLINICAL_LABELS.dcap.map(value => [value, [value]])),
  'None / Not Applicable': [], None: [], '(B) Burn': ['Burn'], '(C) Contusion': ['Contusion'],
  '(D) Dislocation': ['Dislocation'], '(F) Fracture': ['Fracture'], '(N) Numbness': ['Numbness'],
  '(P) Pain': ['Pain'], '(R) Rash': ['Rashes'], '(S) Swelling': ['Swelling'],
});
const bodyPartsMap = clinicalMap({
  ...Object.fromEntries(MDRRMO_CLINICAL_LABELS.bodyParts.map(value => [value, [value]])),
  None: [], 'Left Shoulder': ['Shoulder Left'], 'Right Shoulder': ['Shoulder Right'],
  'Left Arm (Upper)': ['Arm Left'], 'Right Arm (Upper)': ['Arm Right'],
  'Left Leg (Upper/Thigh)': ['Thigh Left'], 'Right Leg (Upper/Thigh)': ['Thigh Right'],
});
const illnessMap = clinicalMap({ None: [], Cardiac: ['CARDIAC'], Respiratory: ['RESPIRATORY'],
  Trauma: ['TRAUMA'], OB: ['OBS/GYNAE'], 'Other Medical': ['MEDICAL'] });
const impressionMap = clinicalMap({ None: [], Burns: ['BURNS'], Hypothermia: ['HYPOTHERMIA'],
  Poisoning: ['POISONING'], Seizure: ['SEIZURES'], Stroke: ['STROKE'], 'Other Medical': ['OTHER MEDICAL'] });

/** Whole fixed choices only. An unknown part makes the dimension incomplete. */
function clinicalChoices(value: unknown, choices: ClinicalMap): string[] | null {
  const parts = typeof value === 'string' ? value.split(',') : Array.isArray(value) ? value : null;
  if (!parts?.length || parts.some(part => typeof part !== 'string' || !part.trim())) return null;
  const selected: string[][] = [];
  for (const part of parts) {
    const key = normalized(part);
    if (!Object.prototype.hasOwnProperty.call(choices, key)) return null;
    selected.push(choices[key]);
  }
  if (selected.length > 1 && selected.some(part => part.length === 0)) return null;
  return [...new Set(selected.flat())];
}

function clinical(patient: Row): MdrrmoPatientStatistics['clinical'] {
  const wound = patient.manageWound ?? patient.manage_wound;
  const immob = patient.manageImmob ?? patient.manage_immob;
  const injury = patient.injuryType ?? patient.injury_type;
  const body = patient.affectedBodyParts ?? patient.affected_body_parts;
  const complaint = patient.chiefComplaint ?? patient.chief_complaint;
  if ([wound, immob, injury, body, complaint].every(value => value === undefined || value === null || value === '')) return undefined;
  return { woundCare: clinicalChoices(wound, woundMap), immobilization: clinicalChoices(immob, immobilizationMap),
    dcap: clinicalChoices(injury, dcapMap), bodyParts: clinicalChoices(body, bodyPartsMap),
    illness: clinicalChoices(complaint, illnessMap), illnessImpression: clinicalChoices(complaint, impressionMap) };
}

const municipalities = Object.keys(barangaysByMunicipality);
function geography(address: unknown, structured: Row): MdrrmoStatisticsGeography | undefined {
  const tokens = typeof address === 'string' ? address.split(',').map(normalized) : [];
  const province = normalized(structured.province);
  // A matching town name on a foreign/ambiguous address is insufficient evidence.
  if (province ? province !== 'camarines norte' : !tokens.includes('camarines norte')) return undefined;
  const exactMatches = (values: string[]) => [...new Set(values.filter(value => tokens.includes(normalized(value))))];
  const town = normalized(structured.municipality);
  const towns = town ? municipalities.filter(value => normalized(value) === town) : exactMatches(municipalities);
  const municipality = towns.length === 1 ? towns[0] : null;
  const barangayValue = normalized(structured.barangay);
  const barangays = municipality ? barangayValue
    ? barangaysByMunicipality[municipality].filter(value => normalized(value) === barangayValue)
    : exactMatches(barangaysByMunicipality[municipality]) : [];
  return { province: 'Camarines Norte', municipality, barangay: barangays.length === 1 ? barangays[0] : null };
}

function demographics(details: Row, reviewedPatientCount: number | null): MdrrmoReportStatistics['patientDemographics'] {
  if (reviewedPatientCount === 0) return [];
  for (const key of ['patients', 'patients_data']) {
    const decoded = decode(details[key]);
    if (!Array.isArray(decoded)) continue;
    let patients = decoded.filter(meaningfulPatient);
    if (reviewedPatientCount !== null && Number.isSafeInteger(reviewedPatientCount) && reviewedPatientCount >= 0) {
      patients = patients.slice(0, reviewedPatientCount);
    }
    if (!patients.length && reviewedPatientCount === null) return null;
    return patients.map(patient => {
      const patientClinical = clinical(patient);
      const residence = geography(patient.address, object(patient.residenceGeography ?? patient.residence_geography) || {
        province: patient.residenceProvince ?? patient.residence_province ?? patient.province,
        municipality: patient.residenceMunicipality ?? patient.residence_municipality ?? patient.municipality,
        barangay: patient.residenceBarangay ?? patient.residence_barangay ?? patient.barangay,
      });
      return { ageYears: ageYears(patient.age), sex: sex(patient.sex ?? patient.gender),
        ...(patientClinical ? { clinical: patientClinical } : {}), ...(residence ? { residenceGeography: residence } : {}) };
    });
  }
  return reviewedPatientCount === null ? null : [];
}

/** Whitelisted statistics only; clinical descriptions and patient identity never leave this boundary. */
export function extractMdrrmoStatistics(details: Row, reviewedPatientCount: number | null): MdrrmoReportStatistics {
  const facility = details.facilityType ?? details.facility_type;
  const incidentGeography = geography(details.incidentLocation ?? details.incident_location,
    object(details.incidentGeography ?? details.incident_geography) || {
      province: details.incidentProvince ?? details.incident_province,
      municipality: details.incidentMunicipality ?? details.incident_municipality,
      barangay: details.incidentBarangay ?? details.incident_barangay,
    });
  return {
    timeOfCall: callTime(details.time_call ?? details.timeCall),
    areaType: enumValue(details.areaType ?? details.area_type, MDRRMO_AREA_TYPES),
    facilityType: normalized(facility) === 'none' ? 'On-site treatment' : enumValue(facility, MDRRMO_FACILITY_TYPES),
    transportOutcome: enumValue(details.transportOutcome ?? details.transport_outcome, MDRRMO_TRANSPORT_OUTCOMES),
    ...(incidentGeography ? { incidentGeography } : {}),
    patientDemographics: demographics(details, reviewedPatientCount),
  };
}
