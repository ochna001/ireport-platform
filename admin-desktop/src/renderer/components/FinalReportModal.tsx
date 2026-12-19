import { countInput, validReportCount, patientInputIssues, validReportTime, casualtyBands, casualtyBand, bandMatches, type CountInput } from '../../shared/reportInputRules';
import BfpStatisticsFields from './BfpStatisticsFields';
import { BFP_CHOICES, cleanBfpStatistics, type BfpStatistics } from '../../shared/bfpReporting';
import type { RegisteredAgency } from '../../shared/agency';
import { MDRRMO_TALLY_CATEGORIES } from '../../shared/mdrrmoTally';
import { isFinalReportReadyForApproval } from '../../shared/finalReportPermissions';
import { useHistoryTab } from '../utils/useHistoryTab';
import { AlertCircle, Check, ChevronRight, Edit3, FileText, Flame, Plus, Save, Send, Shield, Sparkles, Trash2, User, Waves, X } from 'lucide-react';
import { Children, isValidElement, useEffect, useState, type SelectHTMLAttributes } from 'react';
import { getSessionScope } from '../utils/sessionScope';
import { getIncidentReference } from '../utils/incidentReference';
import ResponderReportPreview from './ResponderReportPreview';
import { reportAttributionRows, reportDate, reportedCasualtyTotal, reportText, sameReviewedReportDetails } from '../utils/finalReportDocument';

// Retain values from older reports and free-text Responder selections.
// A native select otherwise displays its placeholder for an unlisted value.
function ReportSelect({ value, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  const hasOption = (nodes: React.ReactNode): boolean => Children.toArray(nodes).some(node => {
    if (!isValidElement<{ value?: string; children?: React.ReactNode }>(node)) return false;
    return (node.type === 'option' && String(node.props.value) === String(value))
      || hasOption(node.props.children);
  });
  return (
    <select {...props} value={value}>
      {children}
      {value !== undefined && value !== '' && !hasOption(children) && (
        <option value={String(value)}>{String(value)}</option>
      )}
    </select>
  );
}

interface FinalReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  incident: any;
  agencyConfiguration?: RegisteredAgency;
  existingFinalReport: any | null;
  onReportPublished: () => void;
  onDraftSaved?: () => void;
  latestUnitReport?: any;
  unitReports?: any[];
  readOnly?: boolean;
  canPrepareDraft?: boolean;
  canSubmitForChiefReview?: boolean;
  canApprovePublish?: boolean;
}

// ============================================
// PERSON ENTRY (for PNP suspects/victims)
// ============================================
interface PersonEntry {
  firstName: string;
  middleName: string;
  lastName: string;
  address: string;
  occupation: string;
  status: string;
}

// ============================================
// PNP FORM FIELDS (matches PnpReportFormActivity.java)
// ============================================
interface PnpFormData {
  narrative: string;
  suspects: PersonEntry[];
  victims: PersonEntry[];
  evidenceCount: CountInput;
  casualtiesCount: CountInput;
  caseNumber: string;
  incidentTypes: string;
  actionsTaken: string;
  outcome: string;
}

// ============================================
// BFP FORM FIELDS (matches BfpReportFormActivity.java)
// ============================================
interface BfpFormData {
  narrative: string;
  fireLocation: string;
  areaOwnership: string;
  classOfFire: string;
  alarmType: string;
  victimsCount: CountInput;
  estimatedDamage: string;
  rootCause: string;
  statistics: BfpStatistics;
  retained: Record<string, unknown>;
}

// ============================================
// MDRRMO FORM FIELDS (matches MdrrmoReportFormActivity.java)
// ============================================
interface MdrrmoFormData {
  natureOfCall: string;
  emergencyType: string;
  areaType: string;
  incidentLocation: string;
  narrative: string;
  facilityType: string;
  facilityName: string;
  timeCall: string;
  timeDispatch: string;
  timeScene: string;
  timeDeparture: string;
  timeFacility: string;
  timeHandover: string;
  timeClear: string;
  timeBase: string;
  patients: MdrrmoPatientEntry[];
  patientsConfirmedZero: boolean;
  legacyPatientsCount: number | null;
}

interface MdrrmoPatientEntry {
  id: string;
  // Basic Info
  name: string;
  age: string;
  sex: string;
  address: string;
  nextOfKin: string;
  // Primary Survey
  chiefComplaint: string;
  cSpine: string;
  airway: string;
  breathing: string;
  pulse: string;
  skin: string;
  loc: string;
  consciousness: string;
  capRefill: string;
  // SAMPLE History
  signs: string;
  allergies: string;
  medications: string;
  history: string;
  oral: string;
  events: string;
  // Vital Signs (t1 values)
  vitals: {
    obsTime: string;
    bp: string;
    pulseRate: string;
    respRate: string;
    temp: string;
    spo2: string;
    capVital: string;
    pain: string;
    glucose: string;
  };
  // GCS
  gcsEye: string;
  gcsVerbal: string;
  gcsMotor: string;
  gcsTotal: string;
  // Management
  manageAirway: string;
  manageCirc: string;
  manageWound: string;
  manageImmob: string;
  manageOther: string;
  // Injury Details
  injuryType: string;
  affectedBodyParts: string;
  interventions: string;
  patientNarrative: string;
}

const createEmptyMdrrmoPatient = (): MdrrmoPatientEntry => ({
  id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  // Basic Info
  name: '',
  age: '',
  sex: '',
  address: '',
  nextOfKin: '',
  // Primary Survey
  chiefComplaint: '',
  cSpine: '',
  airway: '',
  breathing: '',
  pulse: '',
  skin: '',
  loc: '',
  consciousness: '',
  capRefill: '',
  // SAMPLE History
  signs: '',
  allergies: '',
  medications: '',
  history: '',
  oral: '',
  events: '',
  // Vital Signs
  vitals: {
    obsTime: '',
    bp: '',
    pulseRate: '',
    respRate: '',
    temp: '',
    spo2: '',
    capVital: '',
    pain: '',
    glucose: ''
  },
  // GCS
  gcsEye: '',
  gcsVerbal: '',
  gcsMotor: '',
  gcsTotal: '',
  // Management
  manageAirway: '',
  manageCirc: '',
  manageWound: '',
  manageImmob: '',
  manageOther: '',
  // Injury Details
  injuryType: '',
  affectedBodyParts: '',
  interventions: '',
  patientNarrative: ''
});

const MDRRMO_PATIENT_MAPPED_SNAKE_KEYS = [
  'next_of_kin',
  'chief_complaint',
  'c_spine',
  'avpu',
  'cap_refill',
  'meds',
  'gcs_eye',
  'gcs_verbal',
  'gcs_motor',
  'gcs_total',
  'manage_airway',
  'manage_circ',
  'manage_wound',
  'manage_immob',
  'manage_other',
  'injury_type',
  'affected_body_parts',
  'patient_narrative',
] as const;

const MDRRMO_VITAL_FIELDS: Record<keyof MdrrmoPatientEntry['vitals'], string> = {
  obsTime: 'obs_time',
  bp: 'bp',
  pulseRate: 'pulse_rate',
  respRate: 'resp_rate',
  temp: 'temp',
  spo2: 'spo2',
  capVital: 'cap_vital',
  pain: 'pain',
  glucose: 'glucose',
};

const isMdrrmoDisasterDetails = (details: any): boolean => {
  if (!details || typeof details !== 'object') return false;
  const reportType = String(details.report_type || '').trim().toUpperCase();
  return reportType === 'DISASTER' || reportType === 'MDRRMO_DISASTER' || Boolean(details.disaster_type || details.disasterType);
};

const parseMdrrmoPatients = (raw: any): MdrrmoPatientEntry[] => {
  if (!raw) return [];
  let parsed: any[] = [];

  // Handle string input (possibly double-escaped JSON)
  if (typeof raw === 'string') {
    let data = raw;
    // Keep parsing while it's still a string that looks like JSON
    let maxAttempts = 3; // Prevent infinite loop
    while (typeof data === 'string' && maxAttempts > 0) {
      try {
        data = JSON.parse(data);
        maxAttempts--;
      } catch (e) {
        console.warn('Failed to parse MDRRMO patients JSON', e, 'raw:', raw);
        return [];
      }
    }

    if (Array.isArray(data)) {
      parsed = data;
    } else {
      console.warn('Parsed MDRRMO patients is not an array:', data);
      return [];
    }
  } else if (Array.isArray(raw)) {
    parsed = raw;
  } else if (raw?.patients && Array.isArray(raw.patients)) {
    parsed = raw.patients;
  } else {
    console.warn('Unknown MDRRMO patients format:', raw);
    return [];
  }

  console.log('Parsed MDRRMO patients:', parsed);

  // Helper to extract vital value from nested object with t1/t2/t3 structure
  const extractVital = (vitalObj: any): string => {
    if (!vitalObj) return '';
    if (typeof vitalObj === 'string') return vitalObj;
    if (typeof vitalObj === 'object') {
      // Try t1, t2, t3 in order, return first non-empty
      return vitalObj.t1 || vitalObj.t2 || vitalObj.t3 || '';
    }
    return '';
  };

  return parsed.map((patient, index) => {
    const rest: Record<string, any> = patient && typeof patient === 'object' ? { ...patient } : {};
    for (const key of MDRRMO_PATIENT_MAPPED_SNAKE_KEYS) {
      delete rest[key];
    }
    for (const nativeKey of Object.values(MDRRMO_VITAL_FIELDS)) {
      const val = rest[nativeKey];
      if (!val || typeof val !== 'object' || Array.isArray(val)) {
        delete rest[nativeKey];
      }
    }
    return {
      ...rest, // Preserve later observation rounds and unmapped source fields during desk review.
      id: patient?.id || `patient-${index}-${Date.now()}`,
      // Basic Info
      name: patient?.name ?? '',
      age: patient?.age?.toString?.() ?? patient?.age ?? '',
      sex: patient?.sex ?? '',
      address: patient?.address ?? '',
      nextOfKin: patient?.nextOfKin ?? patient?.next_of_kin ?? '',
      // Primary Survey
      chiefComplaint: patient?.chiefComplaint ?? patient?.chief_complaint ?? '',
      cSpine: patient?.cSpine ?? patient?.c_spine ?? '',
      airway: patient?.airway ?? '',
      breathing: patient?.breathing ?? '',
      pulse: patient?.pulse ?? '',
      skin: patient?.skin ?? '',
      loc: patient?.loc ?? '',
      consciousness: patient?.consciousness ?? patient?.avpu ?? '',
      capRefill: patient?.capRefill ?? patient?.cap_refill ?? '',
      // SAMPLE History
      signs: patient?.signs ?? '',
      allergies: patient?.allergies ?? '',
      medications: patient?.medications ?? patient?.meds ?? '',
      history: patient?.history ?? '',
      oral: patient?.oral ?? '',
      events: patient?.events ?? '',
      // Vital Signs
      vitals: {
        obsTime: extractVital(patient?.vitals?.obsTime ?? patient?.obs_time),
        bp: extractVital(patient?.vitals?.bp ?? patient?.bp),
        pulseRate: extractVital(patient?.vitals?.pulseRate ?? patient?.pulse_rate),
        respRate: extractVital(patient?.vitals?.respRate ?? patient?.resp_rate),
        temp: extractVital(patient?.vitals?.temp ?? patient?.temp),
        spo2: extractVital(patient?.vitals?.spo2 ?? patient?.spo2),
        capVital: extractVital(patient?.vitals?.capVital ?? patient?.cap_vital),
        pain: extractVital(patient?.vitals?.pain ?? patient?.pain),
        glucose: extractVital(patient?.vitals?.glucose ?? patient?.glucose)
      },
      // GCS
      gcsEye: patient?.gcsEye ?? patient?.gcs_eye ?? '',
      gcsVerbal: patient?.gcsVerbal ?? patient?.gcs_verbal ?? '',
      gcsMotor: patient?.gcsMotor ?? patient?.gcs_motor ?? '',
      gcsTotal: patient?.gcsTotal ?? patient?.gcs_total ?? '',
      // Management
      manageAirway: patient?.manageAirway ?? patient?.manage_airway ?? '',
      manageCirc: patient?.manageCirc ?? patient?.manage_circ ?? '',
      manageWound: patient?.manageWound ?? patient?.manage_wound ?? '',
      manageImmob: patient?.manageImmob ?? patient?.manage_immob ?? '',
      manageOther: patient?.manageOther ?? patient?.manage_other ?? '',
      // Injury Details
      injuryType: patient?.injuryType ?? patient?.injury_type ?? '',
      affectedBodyParts: patient?.affectedBodyParts ?? patient?.affected_body_parts ?? '',
      interventions: patient?.interventions ?? '',
      patientNarrative: patient?.patientNarrative ?? patient?.patient_narrative ?? ''
    };
  });
};

// Keep every native observation round when the desk edits the displayed reading.
const serializeMdrrmoPatient = (patient: MdrrmoPatientEntry): MdrrmoPatientEntry => {
  const result: any = { ...patient, vitals: { ...patient.vitals } };
  for (const key of MDRRMO_PATIENT_MAPPED_SNAKE_KEYS) {
    delete result[key];
  }
  for (const [display, native] of Object.entries(MDRRMO_VITAL_FIELDS)) {
    const raw = (patient as any)[native];
    const structured = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw
      : (patient.vitals as any)?.[display] && typeof (patient.vitals as any)[display] === 'object' ? (patient.vitals as any)[display] : null;
    if (structured) {
      const slot = ['t1', 't2', 't3'].find(key => structured[key] !== undefined && structured[key] !== null && String(structured[key]).trim() !== '') || 't1';
      const value = (patient.vitals as any)[display];
      result[native] = { ...structured, [slot]: typeof value === 'object' ? structured[slot] : value };
    } else if (native in result) {
      delete result[native];
    }
  }
  return result;
};

// ============================================
// MDRRMO DISASTER REPORT FIELDS (matches MdrrmoDisasterReportFormActivity.java)
// ============================================
interface MdrrmoDisasterFormData {
  disasterType: string;
  disasterTypeOther: string;
  affectedArea: string;
  casualtiesCount: CountInput;
  casualtiesCategory: string;
  casualtiesDead: CountInput;
  casualtiesInjured: CountInput;
  casualtiesMissing: CountInput;
  familiesAffected: CountInput;
  individualsAffected: CountInput;
  damageLevel: string;
  damageDetails: string;
  narrative: string;
}

// Validation errors interface
interface ValidationErrors {
  [key: string]: string;
}

const emptyPerson: PersonEntry = {
  firstName: '',
  middleName: '',
  lastName: '',
  address: '',
  occupation: '',
  status: ''
};

const toPhtDateTimeOffset = (timestamp?: string | null): string | null => {
  if (!timestamp || typeof timestamp !== 'string') return null;
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) return null;
  return `${new Date(parsed + 28800000).toISOString().slice(0, 16)}:00+08:00`;
};

const toPhtTimeHHMM = (timestamp?: string | null): string => {
  if (!timestamp || typeof timestamp !== 'string') return '';
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) return '';
  return new Date(parsed + 28800000).toISOString().slice(11, 16);
};

const inferBfpArrivalAlarm = (alarmType?: string): string | null => {
  const raw = String(alarmType || '').trim().toLowerCase();
  if (!raw || raw === 'unknown') return null;
  if (raw.includes('fire out')) return 'Fire out upon arrival';
  if (raw.includes('1st') || raw.includes('first')) return '1st alarm';
  if (raw.includes('2nd') || raw.includes('second')) return '2nd alarm';
  if (raw.includes('3rd') || raw.includes('third')) return '3rd alarm';
  if (raw.includes('4th') || raw.includes('fourth')) return '4th alarm';
  if (raw.includes('5th') || raw.includes('fifth')) return '5th alarm';
  if (raw.includes('alpha')) return 'Task Force Alpha';
  if (raw.includes('bravo')) return 'Task Force Bravo';
  if (raw.includes('charlie')) return 'Task Force Charlie';
  if (raw.includes('delta')) return 'Task Force Delta';
  if (raw.includes('general')) return 'General alarm';
  return BFP_CHOICES.arrivalAlarm.find(choice => choice.toLowerCase() === raw) || null;
};

const inferBfpOperation = (form?: Partial<BfpFormData>, incidentDescription?: string): string => {
  const existing = String(form?.statistics?.operation || '').trim();
  if (existing) return existing;
  if (form?.statistics?.rescueType) return 'Technical rescue';
  if (form?.classOfFire || form?.alarmType || form?.statistics?.fireGroup || form?.statistics?.occupancy || form?.statistics?.nonStructural) {
    return 'Fire';
  }
  const text = String(incidentDescription || '').toLowerCase();
  if (!text) return '';
  const hasFire = /\b(fire|smoke|burn|burning|flame|sunog|arson|blaze)\b/i.test(text);
  const hasRescue = /\b(rescue|trapped|collapsed|extricat|retrieval|stuck)\b/i.test(text);
  if (hasRescue && !hasFire) return 'Technical rescue';
  if (hasFire) return 'Fire';
  return '';
};

const inferMdrrmoTallyCategory = (emergencyType?: string, disasterType?: string): string => {
  const raw = String(emergencyType || disasterType || '').trim().toLowerCase();
  if (!raw) return '';
  if (/(vehicular|traffic|road crash|collision|motorcycle|car crash)/.test(raw)) return 'vehicular_accident';
  if (/(medical|trauma|cardiac|injury|seizure|stroke|hypertension|illness)/.test(raw)) return 'medical_attention';
  if (/(patient transport|transport|transfer)/.test(raw)) return 'patient_transport';
  if (/(open water)/.test(raw)) return 'open_water_incident';
  if (/(drowning)/.test(raw)) return 'drowning_incident';
  if (/(maritime|sea|boat|vessel)/.test(raw)) return 'maritime_incident';
  if (/(fire|burn|sunog)/.test(raw)) return 'fire_incident';
  if (/(rescue|flood|flooding|landslide|typhoon|earthquake|storm surge|tsunami|drought|volcanic|collapse|hazmat|chemical|special|other)/.test(raw)) {
    return 'special_cases';
  }
  return '';
};

const suggestPnpCaseNumber = (incident: any): string => {
  const ref = String(incident?.incident_reference || incident?.short_code || '').trim();
  if (!ref) return '';
  return /^pnp-/i.test(ref) ? ref : `PNP-${ref}`;
};

const parsePnpIncidentTypes = (details: any): string => {
  if (Array.isArray(details?.incident_types)) {
    return details.incident_types.map((t: any) => String(t || '').trim()).filter(Boolean).join(', ');
  }
  return typeof details?.incident_type === 'string' ? details.incident_type : '';
};

const parseUnitReportDetails = (raw: any): any | null => {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try { return JSON.parse(raw); } catch { return { narrative: raw }; }
  }
  return typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
};

const defaultPnpForm: PnpFormData = {
  narrative: '',
  suspects: [{ ...emptyPerson }],
  victims: [{ ...emptyPerson }],
  evidenceCount: null,
  casualtiesCount: null,
  incidentTypes: '',
  caseNumber: '',
  actionsTaken: '',
  outcome: ''
};

const defaultBfpForm: BfpFormData = {
  narrative: '',
  fireLocation: '',
  areaOwnership: '',
  classOfFire: '',
  alarmType: '',
  victimsCount: null,
  rootCause: '',
  statistics: {},
  retained: {},
  estimatedDamage: ''
};

const buildDefaultMdrrmoForm = (): MdrrmoFormData => ({
  natureOfCall: '',
  emergencyType: '',
  areaType: '',
  incidentLocation: '',
  narrative: '',
  facilityType: '',
  facilityName: '',
  timeCall: '',
  timeDispatch: '',
  timeScene: '',
  timeDeparture: '',
  timeFacility: '',
  timeHandover: '',
  timeClear: '',
  timeBase: '',
  patients: [],
  patientsConfirmedZero: false,
  legacyPatientsCount: null
});

const defaultMdrrmoForm = buildDefaultMdrrmoForm();

const defaultMdrrmoDisasterForm: MdrrmoDisasterFormData = {
  disasterType: '',
  disasterTypeOther: '',
  casualtiesCategory: '',
  affectedArea: '',
  casualtiesCount: null,
  casualtiesDead: null,
  casualtiesInjured: null,
  casualtiesMissing: null,
  familiesAffected: null,
  individualsAffected: null,
  damageLevel: '',
  damageDetails: '',
  narrative: ''
};

export function FinalReportModal({ isOpen, onClose, incident, agencyConfiguration, existingFinalReport, onReportPublished, onDraftSaved, latestUnitReport, unitReports = [], readOnly: incidentLocked, canPrepareDraft = false, canSubmitForChiefReview = false, canApprovePublish = false }: FinalReportModalProps) {
  const readOnly = Boolean(incidentLocked || !canPrepareDraft);
  const [activeTab, setActiveTab] = useHistoryTab('draft', ['draft', 'published'] as const, 'reportTab');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<any>(null);
  const [errors, setErrors] = useState<ValidationErrors>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [autofillNotice, setAutofillNotice] = useState<string | null>(null);
  const [showPublishConfirmation, setShowPublishConfirmation] = useState(false);
  const [selectedPublication, setSelectedPublication] = useState<number | null>(null);
  const publishedVersions: { publication_version: number; published_at: string; report: any }[] = existingFinalReport?.publication_versions || [];
  const displayedFinalReport = selectedPublication === null ? existingFinalReport
    : publishedVersions.find(version => version.publication_version === selectedPublication)?.report || existingFinalReport;

  useEffect(() => { setSelectedPublication(null); }, [incident?.id, existingFinalReport?.publish_operation_id]);

  // Agency-specific form data
  const [pnpForm, setPnpForm] = useState<PnpFormData>({ ...defaultPnpForm });
  const [bfpForm, setBfpForm] = useState<BfpFormData>({ ...defaultBfpForm });
  const [mdrrmoForm, setMdrrmoForm] = useState<MdrrmoFormData>(buildDefaultMdrrmoForm());
  const [mdrrmoDisasterForm, setMdrrmoDisasterForm] = useState<MdrrmoDisasterFormData>({ ...defaultMdrrmoDisasterForm });
  const [generalForm, setGeneralForm] = useState<Record<string, any>>({ narrative: '', actionsTaken: '', outcome: '' });

  // For MDRRMO, we can have either "Emergency" or "Disaster" report types
  const [mdrrmoReportType, setMdrrmoReportType] = useState<'emergency' | 'disaster'>('emergency');
  const [tallyCategory, setTallyCategory] = useState('');

  const rawAgencyType = String(incident?.agency_type || '').trim().toLowerCase();
  const agencyCode = ['pdrrmo', 'mdrrmo_disaster'].includes(rawAgencyType) ? 'mdrrmo' : rawAgencyType || 'unknown';
  const agencyType = agencyConfiguration?.report_template || (['pnp', 'bfp', 'mdrrmo'].includes(agencyCode) ? agencyCode : 'general');
  const isGeneralReport = agencyType === 'general';
  const isRejectedReport = String(incident?.status || '').toLowerCase() === 'rejected';

  useEffect(() => {
    if (isOpen && incident?.id && !isRejectedReport) {
      loadDraft();
    }
  }, [isOpen, incident?.id, agencyType, isRejectedReport]);

  // Pre-fill location when incident changes
  useEffect(() => {
    if (incident?.location_address) {
      if (agencyType === 'bfp') {
        setBfpForm(prev => ({ ...prev, fireLocation: prev.fireLocation || incident.location_address }));
      } else if (agencyType === 'mdrrmo') {
        // Pre-fill both forms just in case
        setMdrrmoForm(prev => ({ ...prev, incidentLocation: prev.incidentLocation || incident.location_address }));
        setMdrrmoDisasterForm(prev => ({ ...prev, affectedArea: prev.affectedArea || incident.location_address }));
      }
    }
  }, [incident, agencyType]);

  const canImportContribution = (report: any) => {
    const rawSource = String(report?.agency || '').trim().toLowerCase();
    const sourceAgency = rawSource === 'pdrrmo' ? 'mdrrmo' : rawSource;
    const targetAgency = agencyCode;
    return sourceAgency === targetAgency || (sourceAgency === 'mdrrmo' && targetAgency === 'mdrrmo_disaster');
  };

  const findLeadUnitReport = () => {
    const candidates = [
      ...(Array.isArray(unitReports) ? unitReports : []),
      ...(latestUnitReport ? [latestUnitReport] : []),
    ].filter(report => report && report.details && canImportContribution(report));
    if (!candidates.length) return null;
    const leadId = incident?.assigned_officer_id ? String(incident.assigned_officer_id) : '';
    return [...candidates].sort((a, b) => {
      const aIsLead = leadId && String(a.responder_id || '') === leadId ? 0 : 1;
      const bIsLead = leadId && String(b.responder_id || '') === leadId ? 0 : 1;
      if (aIsLead !== bIsLead) return aIsLead - bIsLead;
      return Date.parse(String(b.created_at || '')) - Date.parse(String(a.created_at || ''));
    })[0];
  };

  const applySmartIncidentAutofill = (showFeedback = false, mdrrmoTypeOverride?: 'emergency' | 'disaster', seedDetails?: any) => {
    if (!incident) return;
    const callPhtOffset = toPhtDateTimeOffset(incident.created_at);
    const arrivalPhtOffset = toPhtDateTimeOffset(incident.first_response_at);
    const validArrivalOffset = callPhtOffset && arrivalPhtOffset && Date.parse(arrivalPhtOffset) >= Date.parse(callPhtOffset)
      ? arrivalPhtOffset
      : (!callPhtOffset ? arrivalPhtOffset : null);
    const callPhtHHMM = toPhtTimeHHMM(incident.created_at);
    const arrivalPhtHHMM = toPhtTimeHHMM(incident.first_response_at);
    const description = typeof incident.description === 'string' ? incident.description.trim() : '';
    const address = typeof incident.location_address === 'string' ? incident.location_address.trim() : '';

    if (agencyType === 'bfp') {
      setBfpForm(prev => {
        const nextOperation = prev.statistics.operation || inferBfpOperation(prev, description) || undefined;
        const nextArrivalAlarm = prev.statistics.arrivalAlarm || inferBfpArrivalAlarm(prev.alarmType) || undefined;
        const nextStats: BfpStatistics = {
          ...prev.statistics,
          ...(nextOperation ? { operation: nextOperation } : {}),
          ...(prev.statistics.callReceivedAt || !callPhtOffset ? {} : { callReceivedAt: callPhtOffset }),
          ...(prev.statistics.sceneArrivalAt || !validArrivalOffset ? {} : { sceneArrivalAt: validArrivalOffset }),
          ...(nextArrivalAlarm ? { arrivalAlarm: nextArrivalAlarm } : {}),
        };
        return {
          ...prev,
          fireLocation: prev.fireLocation || address,
          narrative: prev.narrative || description,
          statistics: nextStats,
        };
      });
    } else if (agencyType === 'pnp') {
      const suggestedCase = suggestPnpCaseNumber(incident);
      setPnpForm(prev => ({
        ...prev,
        caseNumber: prev.caseNumber || suggestedCase,
        narrative: prev.narrative || description,
      }));
    } else if (agencyType === 'mdrrmo') {
      const targetMode = mdrrmoTypeOverride || mdrrmoReportType;
      if (targetMode === 'emergency') {
        const seedEmergencyType = seedDetails?.emergencyType || seedDetails?.emergency_type || mdrrmoForm.emergencyType;
        const inferredTally = inferMdrrmoTallyCategory(seedEmergencyType);
        setMdrrmoForm(prev => ({
          ...prev,
          incidentLocation: prev.incidentLocation || address,
          narrative: prev.narrative || description,
          timeCall: prev.timeCall || callPhtHHMM,
          timeScene: prev.timeScene || arrivalPhtHHMM,
        }));
        if (inferredTally) {
          setTallyCategory(current => current || inferredTally);
        }
      } else {
        setMdrrmoDisasterForm(prev => ({
          ...prev,
          affectedArea: prev.affectedArea || address,
          narrative: prev.narrative || description,
        }));
      }
    } else if (isGeneralReport) {
      setGeneralForm(prev => ({
        ...prev,
        narrative: prev.narrative || description,
      }));
    }

    if (showFeedback) {
      setAutofillNotice('Blank fields were auto-filled from the incident record. Existing edits were kept.');
    }
  };

  const loadDraft = async () => {
    setLoading(true);
    setErrors({});
    setSaveError(null);
    setAutofillNotice(null);
    setDraft(null);
    setPnpForm({ ...defaultPnpForm });
    setBfpForm({ ...defaultBfpForm, fireLocation: incident?.location_address || '' });
    setMdrrmoForm({ ...buildDefaultMdrrmoForm(), incidentLocation: incident?.location_address || '' });
    setMdrrmoDisasterForm({ ...defaultMdrrmoDisasterForm, affectedArea: incident?.location_address || '' });
    const defaultMdrrmoType: 'emergency' | 'disaster' = rawAgencyType === 'mdrrmo_disaster' ? 'disaster' : 'emergency';
    setMdrrmoReportType(defaultMdrrmoType);
    setTallyCategory('');
    setGeneralForm({ narrative: '', actionsTaken: '', outcome: '' });
    try {
      const draftData = await window.api.getFinalReportDraft(incident.id);
      const leadUnitReport = findLeadUnitReport();

      if (draftData) {
        setDraft(draftData);
        let details = draftData.draft_details;

        // For MDRRMO Emergency drafts, if draft doesn't have patients but the lead agency's unit report does, merge them
        if (agencyType === 'mdrrmo' && !isMdrrmoDisasterDetails(details) && leadUnitReport?.details) {
          const unitDetails = parseUnitReportDetails(leadUnitReport.details);

          // Only merge responder patients when the draft has not explicitly recorded zero patients
          const draftExplicitlyZero = String(details.patients_count ?? '').trim() === '0' || Array.isArray(details.patients);
          const draftHasPatients = details.patients?.length > 0 || details.patients_data?.length > 0 ||
            (typeof details.patients === 'string' && details.patients.length > 2) ||
            (typeof details.patients_data === 'string' && details.patients_data.length > 2);
          const unitHasPatients = unitDetails?.patients || unitDetails?.patients_data;

          if (unitDetails && !draftExplicitlyZero && !draftHasPatients && unitHasPatients) {
            console.log('Merging patients from unit report into draft');
            details = {
              ...details,
              patients: unitDetails.patients,
              patients_data: unitDetails.patients_data
            };
          }
        }

        populateFormFromDetails(details);

        // Auto-detect report type for MDRRMO based on report_type or disaster fields present
        if (agencyType === 'mdrrmo') {
          if (isMdrrmoDisasterDetails(details)) {
            setMdrrmoReportType('disaster');
          } else {
            setMdrrmoReportType('emergency');
          }
        }
      } else {
        // No draft, try to load existing final report to pre-fill
        if (existingFinalReport) {
          const details = existingFinalReport.report_details;
          populateFormFromDetails(details);

          if (agencyType === 'mdrrmo') {
            if (isMdrrmoDisasterDetails(details)) {
              setMdrrmoReportType('disaster');
            }
          }
        } else {
          let detectedMdrrmoType: 'emergency' | 'disaster' = defaultMdrrmoType;
          let leadDetails: any = null;
          if (leadUnitReport && leadUnitReport.details) {
            leadDetails = parseUnitReportDetails(leadUnitReport.details);
            if (leadDetails) {
              console.log('Pre-filling from lead agency unit report:', leadDetails);
              populateFormFromDetails(leadDetails);
              if (agencyType === 'mdrrmo') {
                detectedMdrrmoType = isMdrrmoDisasterDetails(leadDetails) ? 'disaster' : 'emergency';
                setMdrrmoReportType(detectedMdrrmoType);
              }
            }
          }
          // Smart auto-fill missing fields on brand-new editable drafts without overwriting responder inputs
          if (!readOnly) {
            applySmartIncidentAutofill(false, detectedMdrrmoType, leadDetails);
          }
        }
      }
    } catch (error) {
      console.error('Failed to load draft:', error);
    } finally {
      setLoading(false);
    }
  };

  // Helper to parse person data from various formats (JSON array, semicolon-separated string, or simple name)
  const parsePersonList = (data: any): PersonEntry[] => {
    if (!data) return [];

    // If already an array
    if (Array.isArray(data)) {
      return data.map((p: any) => ({
        firstName: p.firstName || p.first_name || p.name?.split(' ')[0] || '',
        middleName: p.middleName || p.middle_name || '',
        lastName: p.lastName || p.last_name || p.name?.split(' ').slice(1).join(' ') || '',
        address: p.address || '',
        occupation: p.occupation || '',
        status: p.status || ''
      }));
    }

    // If it's a string
    if (typeof data === 'string') {
      const trimmed = data.trim();
      if (!trimmed) return [];

      // Try JSON parse first
      if (trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed);
          return parsePersonList(parsed);
        } catch (e) {
          console.warn('Failed to parse as JSON:', e);
        }
      }

      // Handle semicolon-separated names (e.g., "Walter White; John Doe;")
      const names = trimmed.split(';').map(n => n.trim()).filter(n => n.length > 0);
      return names.map(name => {
        const parts = name.split(' ');
        return {
          firstName: parts[0] || '',
          middleName: parts.length > 2 ? parts.slice(1, -1).join(' ') : '',
          lastName: parts.length > 1 ? parts[parts.length - 1] : '',
          address: '',
          occupation: '',
          status: ''
        };
      });
    }

    return [];
  };

  const hasReportValue = (value: any): boolean => {
    if (typeof value === 'string') return value.trim().length > 0;
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value === 'boolean') return true;
    if (Array.isArray(value)) return value.some(hasReportValue);
    if (value && typeof value === 'object') return Object.values(value).some(hasReportValue);
    return false;
  };

  const mergeMissingReportFields = (current: any, incoming: any): any => {
    if (Array.isArray(current) || Array.isArray(incoming)) {
      return hasReportValue(current) ? current : (incoming ?? current);
    }
    if (current && incoming && typeof current === 'object' && typeof incoming === 'object') {
      const merged: Record<string, any> = { ...current };
      for (const [key, value] of Object.entries(incoming)) {
        merged[key] = key in current ? mergeMissingReportFields(current[key], value) : value;
      }
      return merged;
    }
    return hasReportValue(current) ? current : (incoming ?? current);
  };

  const populateFormFromDetails = (details: any, preserveExisting = false) => {
    if (!details) return;
    if (typeof details === 'string') {
      try { details = JSON.parse(details); } catch { details = { narrative: details }; }
    }
    if (!details || typeof details !== 'object' || Array.isArray(details)) return;
    const isDisaster = isMdrrmoDisasterDetails(details);
    if (agencyType === 'mdrrmo') {
      const recordedCategory = typeof details.tally_category === 'string' ? details.tally_category : '';
      setTallyCategory(current => preserveExisting && current ? current : recordedCategory);
    }

    if (agencyType === 'pnp') {
      // Parse suspects/victims from stored format
      console.log('PNP details:', details);
      console.log('PNP suspects raw:', details.suspects_data, details.suspects);
      console.log('PNP victims raw:', details.victims_data, details.victims);

      const parseSuspects = parsePersonList(details.suspects_data || details.suspects);
      const parseVictims = parsePersonList(details.victims_data || details.victims);

      console.log('PNP suspects parsed:', parseSuspects);
      console.log('PNP victims parsed:', parseVictims);

      const imported: PnpFormData = {
        narrative: details.narrative || '',
        suspects: Array.isArray(parseSuspects) && parseSuspects.length > 0
          ? parseSuspects
          : [{ ...emptyPerson }],
        victims: Array.isArray(parseVictims) && parseVictims.length > 0
          ? parseVictims
          : [{ ...emptyPerson }],
        evidenceCount: countInput(details.evidence_count),
        casualtiesCount: countInput(details.casualties_count ?? details.casualtiesCount),
        caseNumber: details.caseNumber || details.case_number || '',
        incidentTypes: parsePnpIncidentTypes(details),
        actionsTaken: details.actionsTaken || details.actions_taken || '',
        outcome: details.outcome || ''
      };
      setPnpForm(prev => preserveExisting ? mergeMissingReportFields(prev, imported) : imported);
    } else if (agencyType === 'bfp') {
      const retained = { ...details };
      // Keep historical draft data without copying the retired section from field reports.
      if (preserveExisting) delete retained.bfp_operations;
      const imported: BfpFormData = {
        narrative: typeof details.narrative === 'string' ? details.narrative : '',
        fireLocation: details.fireLocation || details.fire_location || incident?.location_address || '',
        areaOwnership: details.areaOwnership || details.area_ownership || '',
        classOfFire: details.classOfFire || details.class_of_fire || '',
        alarmType: details.alarmType || details.alarm_type || '',
        victimsCount: countInput(details.victims_count ?? details.number_of_victims ?? details.casualties_count ?? details.people_injured),
        estimatedDamage: String(details.estimatedDamage ?? details.estimated_damage ?? ''),
        rootCause: details.rootCause || details.root_cause || '',
        retained,
        statistics: cleanBfpStatistics(details.bfp_statistics)
      };
      setBfpForm(prev => preserveExisting ? mergeMissingReportFields(prev, imported) : imported);
    } else if (agencyType === 'mdrrmo' && !isDisaster) {
      console.log('MDRRMO details:', details);
      console.log('MDRRMO patients raw:', details.patients, 'patients_data:', details.patients_data);
      const patients = parseMdrrmoPatients(details.patients || details.patients_data);
      console.log('MDRRMO patients parsed:', patients);
      const rawPatientsCount = details.patients_count ?? details.patientsCount;
      const parsedPositiveCount = typeof rawPatientsCount === 'number' && Number.isSafeInteger(rawPatientsCount) && rawPatientsCount > 0
        ? rawPatientsCount
        : typeof rawPatientsCount === 'string' && /^\d+$/.test(rawPatientsCount.trim()) && Number(rawPatientsCount.trim()) > 0
          ? Number(rawPatientsCount.trim())
          : null;
      const confirmedZero = patients.length === 0 && (rawPatientsCount === 0 || (typeof rawPatientsCount === 'string' && rawPatientsCount.trim() === '0'));
      const imported: MdrrmoFormData = {
        natureOfCall: details.natureOfCall || details.nature_of_call || '',
        emergencyType: details.emergencyType || details.emergency_type || '',
        areaType: details.areaType || details.area_type || '',
        incidentLocation: details.incidentLocation || details.incident_location || incident?.location_address || '',
        narrative: details.narrative || '',
        facilityType: details.facilityType || details.facility_type || '',
        facilityName: details.facilityName || details.facility_name || '',
        timeCall: details.time_call || details.timeCall || '',
        timeDispatch: details.time_dispatch || details.timeDispatch || '',
        timeScene: details.time_scene || details.timeScene || '',
        timeDeparture: details.time_depart || details.timeDeparture || '',
        timeFacility: details.time_facility || details.timeFacility || '',
        timeHandover: details.time_handover || details.timeHandover || '',
        timeClear: details.time_clear || details.timeClear || '',
        timeBase: details.time_base || details.timeBase || '',
        patients: patients,
        patientsConfirmedZero: confirmedZero,
        legacyPatientsCount: patients.length === 0 ? parsedPositiveCount : null
      };
      setMdrrmoForm(prev => preserveExisting ? mergeMissingReportFields(prev, imported) : imported);
    } else if (agencyType === 'mdrrmo') {
      setMdrrmoReportType('disaster');
      const imported: MdrrmoDisasterFormData = {
        disasterType: details.disaster_type || details.disasterType || '',
        disasterTypeOther: details.disaster_type_other || details.disasterTypeOther || '',
        casualtiesCategory: details.casualties_category || '',
        affectedArea: details.affected_area || details.affectedArea || incident?.location_address || '',
        casualtiesCount: countInput(details.casualties_count ?? details.casualtiesCount),
        casualtiesDead: countInput(details.casualties_dead ?? details.casualtiesDead),
        casualtiesInjured: countInput(details.casualties_injured ?? details.casualtiesInjured),
        casualtiesMissing: countInput(details.casualties_missing ?? details.casualtiesMissing),
        familiesAffected: countInput(details.families_affected ?? details.familiesAffected),
        individualsAffected: countInput(details.individuals_affected ?? details.individualsAffected),
        damageLevel: details.damage_level || details.damageLevel || '',
        damageDetails: details.damage_details || details.damageDetails || '',
        narrative: details.narrative || ''
      };
      setMdrrmoDisasterForm(prev => preserveExisting ? mergeMissingReportFields(prev, imported) : imported);
    } else if (isGeneralReport) {
      const imported = { ...details, narrative: details.narrative || details.summary || '',
        actionsTaken: details.actionsTaken || details.actions_taken || '', outcome: details.outcome || '' };
      setGeneralForm(prev => preserveExisting ? mergeMissingReportFields(prev, imported) : imported);
    }
  };

  const importResponderContribution = (report: any) => {
    const details = parseUnitReportDetails(report?.details);
    if (details) {
      populateFormFromDetails(details, true);
      if (agencyType === 'mdrrmo' && !isMdrrmoDisasterDetails(details)) {
        const inferred = inferMdrrmoTallyCategory(details.emergencyType || details.emergency_type);
        if (inferred) setTallyCategory(current => current || inferred);
      }
    }
  };

  // ============================================
  // VALIDATION
  // ============================================
  const validateForm = (): boolean => {
    const newErrors: ValidationErrors = {};

    if (isGeneralReport) {
      if (String(generalForm.narrative || '').trim().length < 20) {
        newErrors.narrative = 'Add an incident narrative of at least 20 characters';
      }
      if (!String(generalForm.actionsTaken || '').trim()) newErrors.actionsTaken = 'Describe the actions taken';
      if (!String(generalForm.outcome || '').trim()) newErrors.outcome = 'Record the outcome or follow-up';
    } else if (agencyType === 'pnp') {
      if (!pnpForm.caseNumber.trim() || pnpForm.caseNumber.trim().length > 80) {
        newErrors.caseNumber = 'Enter a case number of up to 80 characters';
      }
      const finalTypes = pnpForm.incidentTypes.split(',').map(type => type.trim());
      if (finalTypes.some(type => !type || type.length > 120)) {
        newErrors.incidentTypes = 'Enter each final incident type, separated by commas';
      }
      if(!validReportCount(pnpForm.casualtiesCount)||!validReportCount(pnpForm.evidenceCount))newErrors.counts='Counts must be non-negative whole numbers within the supported range, or left unknown.';
      if (!pnpForm.narrative.trim()) {
        newErrors.narrative = 'Incident narrative is required';
      } else if (pnpForm.narrative.trim().length < 20) {
        newErrors.narrative = 'Narrative must be at least 20 characters';
      }
    } else if (agencyType === 'bfp') {
      const bfpOperation = String(bfpForm.statistics.operation || '').trim();
      if (!bfpOperation) {
        newErrors.operation = 'Select the operation performed';
      }
      if(!validReportCount(bfpForm.victimsCount))newErrors.counts='Persons affected: enter a non-negative whole number within the supported range, or leave unknown.';
      if (!bfpForm.fireLocation.trim()) {
        newErrors.fireLocation = bfpOperation === 'Fire' ? 'Fire location is required' : 'Incident location is required';
      }
      if (!bfpForm.narrative.trim()) newErrors.narrative = 'Incident narrative is required';
      if (bfpOperation === 'Fire') {
        if (!bfpForm.alarmType.trim()) newErrors.alarmType = 'Type of alarm is required';
        if (!bfpForm.classOfFire.trim()) newErrors.classOfFire = 'Class of fire is required';
      } else if (bfpOperation === 'Technical rescue') {
        if (!String(bfpForm.statistics.rescueType || '').trim()) {
          newErrors.rescueType = 'Select the technical rescue type';
        }
      }
    } else if (agencyType === 'mdrrmo') {
      if (mdrrmoReportType === 'emergency') {
        if (!mdrrmoForm.incidentLocation.trim()) {
          newErrors.incidentLocation = 'Incident location is required';
        }
        if (!mdrrmoForm.natureOfCall) {
          newErrors.natureOfCall = 'Nature of call is required';
        }
        if(!mdrrmoForm.emergencyType)newErrors.emergencyType='Incident / response type is required';
        if (mdrrmoForm.natureOfCall === 'Emergency' && !tallyCategory) {
          newErrors.tallyCategory = 'Select the MDRRMO tally category for this emergency report';
        }
        const facilityIsNone = !mdrrmoForm.facilityType
          || mdrrmoForm.facilityType === 'None'
          || mdrrmoForm.facilityType.trim().toLowerCase() === 'on-site treatment';
        const facilityRequired = Boolean(mdrrmoForm.facilityName.trim() || mdrrmoForm.timeFacility || mdrrmoForm.timeHandover || !facilityIsNone);
        if (facilityRequired && !mdrrmoForm.facilityType) {
          newErrors.facilityType = 'Select the receiving facility type';
        }
        if (facilityRequired && (!mdrrmoForm.facilityName.trim() || facilityIsNone)) {
          newErrors.facilityName = 'Identify the receiving facility for this transfer or handover';
        }
        if(!mdrrmoForm.narrative.trim())newErrors.narrative='Narrative report is required';
        mdrrmoForm.patients.forEach((patient,index)=>{const issues=patientInputIssues(serializeMdrrmoPatient(patient));if(issues.length)newErrors[`patient${index}`]=`Patient ${index+1}: ${issues.join(' ')}`;});
        for(const key of ['timeCall','timeDispatch','timeScene','timeDeparture','timeFacility','timeHandover','timeClear','timeBase'] as const)if(!validReportTime(mdrrmoForm[key]))newErrors[key]=`${key}: enter a valid time, or leave unknown.`;
      } else {
        // Disaster validation
        if (!mdrrmoDisasterForm.disasterType) {
          newErrors.disasterType = 'Disaster type is required';
        }
        if (mdrrmoDisasterForm.disasterType === 'Other' && !mdrrmoDisasterForm.disasterTypeOther.trim()) {
          newErrors.disasterTypeOther = 'Please specify the disaster type';
        }
        if (!mdrrmoDisasterForm.affectedArea.trim()) {
          newErrors.affectedArea = 'Affected area is required';
        }
        if (!mdrrmoDisasterForm.narrative.trim()) {
          newErrors.narrative = 'Narrative report is required';
        }
        for(const key of ['casualtiesCount','casualtiesDead','casualtiesInjured','casualtiesMissing','familiesAffected','individualsAffected'] as const)if(!validReportCount(mdrrmoDisasterForm[key]))newErrors[key]=`${key}: enter a non-negative whole number within the supported range, or leave unknown.`;
        const componentCounts = [mdrrmoDisasterForm.casualtiesDead, mdrrmoDisasterForm.casualtiesInjured, mdrrmoDisasterForm.casualtiesMissing]
          .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
        const componentSum = componentCounts.reduce((sum, value) => sum + value, 0);
        if (typeof mdrrmoDisasterForm.casualtiesCount === 'number' && componentCounts.length > 0 && mdrrmoDisasterForm.casualtiesCount < componentSum) {
          newErrors.casualtiesCount = `Number of casualties (${mdrrmoDisasterForm.casualtiesCount}) cannot be less than dead + injured + missing (${componentSum}).`;
        }
        if(!bandMatches(mdrrmoDisasterForm.casualtiesCategory,reportedCasualtyTotal(mdrrmoDisasterForm.casualtiesCount,mdrrmoDisasterForm.casualtiesDead,mdrrmoDisasterForm.casualtiesInjured,mdrrmoDisasterForm.casualtiesMissing)))newErrors.casualtiesCategory='The casualty range and exact count disagree.';
      }
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const getFormDetails = (): any => {
    const timestamp = new Date().toISOString();

    // Helper to parse and merge citizen + draft + responder field-report media URLs (deduplicated)
    const parseMediaList = (raw: unknown): string[] => {
      if (!raw) return [];
      if (Array.isArray(raw)) return raw.filter((u): u is string => typeof u === 'string' && u.trim().length > 0);
      if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!trimmed) return [];
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) return parsed.filter((u): u is string => typeof u === 'string' && u.trim().length > 0);
        } catch {
          if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return [trimmed];
        }
      }
      return [];
    };

    const getMediaUrls = (): string[] => {
      const merged: string[] = [
        ...parseMediaList(incident?.media_urls),
        ...parseMediaList(draft?.draft_details?.media_urls),
      ];
      const allUnitReports = [
        ...(Array.isArray(unitReports) ? unitReports : []),
        ...(latestUnitReport ? [latestUnitReport] : []),
      ];
      for (const report of allUnitReports) {
        if (!report?.details) continue;
        const parsed = parseUnitReportDetails(report.details);
        if (parsed) {
          merged.push(...parseMediaList(parsed.media_urls));
        }
      }
      return Array.from(new Set(merged));
    };

    const mediaUrls = getMediaUrls();
    const stationPin = {
      ...(incident?.assigned_station_id ? { published_station_id: Number(incident.assigned_station_id) } : {}),
      ...(incident?.assigned_station_name ? { published_station_name: String(incident.assigned_station_name) } : {}),
    };

    if (agencyType === 'pnp') {
      // Filter out empty person entries
      const validSuspects = pnpForm.suspects.filter(s => s.firstName || s.lastName);
      const validVictims = pnpForm.victims.filter(v => v.firstName || v.lastName);
      const normalizedTypes = [...new Set(pnpForm.incidentTypes.split(',').map(type => type.trim()).filter(Boolean))];
      const actionsText = pnpForm.actionsTaken.trim();
      const outcomeText = pnpForm.outcome.trim();

      return {
        narrative: pnpForm.narrative,
        suspects_data: pnpForm.suspects,
        victims_data: pnpForm.victims,
        suspects: validSuspects.map(s => `${s.firstName} ${s.lastName}`.trim()).join('; '),
        victims: validVictims.map(v => `${v.firstName} ${v.lastName}`.trim()).join('; '),
        suspects_count: validSuspects.length.toString(),
        victims_count: validVictims.length.toString(),
        evidence_count: pnpForm.evidenceCount?.toString() ?? null,
        casualties_count: pnpForm.casualtiesCount?.toString() ?? null,
        caseNumber: pnpForm.caseNumber.trim(),
        incident_type: normalizedTypes.join(', '),
        ...(normalizedTypes.length ? { incident_types: normalizedTypes } : {}),
        ...(actionsText ? { actions_taken: actionsText, actionsTaken: actionsText } : {}),
        ...(outcomeText ? { outcome: outcomeText } : {}),
        ...stationPin,
        media_urls: mediaUrls,
        timestamp
      };
    } else if (agencyType === 'bfp') {
      const { number_of_victims: _staleVictims, ...cleanedRetained } = bfpForm.retained || {};
      return {
        ...cleanedRetained,
        narrative: bfpForm.narrative,
        fireLocation: bfpForm.fireLocation,
        areaOwnership: bfpForm.areaOwnership,
        classOfFire: bfpForm.classOfFire,
        alarmType: bfpForm.alarmType,
        victims_count: bfpForm.victimsCount?.toString() ?? null,
        estimatedDamage: bfpForm.estimatedDamage,
        rootCause: bfpForm.rootCause,
        bfp_statistics: cleanBfpStatistics(bfpForm.statistics),
        ...stationPin,
        media_urls: mediaUrls,
        timestamp
      };
    } else if (agencyType === 'mdrrmo') {
      if (mdrrmoReportType === 'emergency') {
        const patientsCountValue = mdrrmoForm.patients.length > 0
          ? mdrrmoForm.patients.length.toString()
          : mdrrmoForm.patientsConfirmedZero
            ? '0'
            : mdrrmoForm.legacyPatientsCount !== null
              ? mdrrmoForm.legacyPatientsCount.toString()
              : null;
        return {
          ...(tallyCategory ? { tally_category: tallyCategory } : {}),
          natureOfCall: mdrrmoForm.natureOfCall,
          emergencyType: mdrrmoForm.emergencyType,
          areaType: mdrrmoForm.areaType,
          incidentLocation: mdrrmoForm.incidentLocation,
          narrative: mdrrmoForm.narrative,
          facilityType: mdrrmoForm.facilityType,
          facilityName: mdrrmoForm.facilityName,
          time_call: mdrrmoForm.timeCall,
          time_dispatch: mdrrmoForm.timeDispatch,
          time_scene: mdrrmoForm.timeScene,
          time_depart: mdrrmoForm.timeDeparture,
          time_facility: mdrrmoForm.timeFacility,
          time_handover: mdrrmoForm.timeHandover,
          time_clear: mdrrmoForm.timeClear,
          time_base: mdrrmoForm.timeBase,
          patients_count: patientsCountValue,
          patients: mdrrmoForm.patients.map(serializeMdrrmoPatient),
          patients_data: mdrrmoForm.patients.map(serializeMdrrmoPatient),
          ...stationPin,
          media_urls: mediaUrls,
          timestamp
        };
      } else {
        // MDRRMO Disaster Report
        const finalDisasterType = mdrrmoDisasterForm.disasterType === 'Other'
          ? mdrrmoDisasterForm.disasterTypeOther
          : mdrrmoDisasterForm.disasterType;

        const totalCasualties = reportedCasualtyTotal(mdrrmoDisasterForm.casualtiesCount, mdrrmoDisasterForm.casualtiesDead, mdrrmoDisasterForm.casualtiesInjured, mdrrmoDisasterForm.casualtiesMissing);
        return {
          report_type: 'DISASTER',
          ...(mdrrmoDisasterForm.casualtiesCategory ? { casualties_category: mdrrmoDisasterForm.casualtiesCategory } : {}),
          ...(tallyCategory ? { tally_category: tallyCategory } : {}),
          disaster_type: finalDisasterType,
          affected_area: mdrrmoDisasterForm.affectedArea,
          casualties_dead: mdrrmoDisasterForm.casualtiesDead,
          casualties_injured: mdrrmoDisasterForm.casualtiesInjured,
          casualties_missing: mdrrmoDisasterForm.casualtiesMissing,
          casualties_count: totalCasualties?.toString() ?? null,
          families_affected: mdrrmoDisasterForm.familiesAffected,
          individuals_affected: mdrrmoDisasterForm.individualsAffected,
          damage_level: mdrrmoDisasterForm.damageLevel,
          damage_details: mdrrmoDisasterForm.damageDetails,
          narrative: mdrrmoDisasterForm.narrative,
          ...stationPin,
          media_urls: mediaUrls,
          timestamp
        };
      }
    }

    // Preserve general documentation while the agency is undetermined.
    return {
      ...generalForm,
      report_type: 'GENERAL',
      ...stationPin,
      media_urls: mediaUrls,
      timestamp
    };
  };

  const handleSaveDraft = async (status: 'draft' | 'ready_for_review' = 'draft') => {
    if (readOnly || isRejectedReport) return;
    if (status === 'ready_for_review' && !canSubmitForChiefReview) return;
    setSaveError(null);

    // Validate only when submitting for review
    if (status === 'ready_for_review' && !validateForm()) {
      setSaveError('Complete the required fields before sending the report to the Chief.');
      return;
    }

    setSaving(true);
    try {
      const scope = getSessionScope();
      await window.api.saveFinalReportDraft({
        incidentId: incident.id,
        agencyType: agencyCode,
        draftDetails: getFormDetails(),
        status,
        authorId: scope.userId || undefined,
        expectedRevision: Number(draft?.revision ?? 0),
      });
      await loadDraft();
      setSaveError(null);
      if (onDraftSaved) onDraftSaved();
    } catch (error: any) {
      setSaveError(error.message || 'Failed to save draft');
    } finally {
      setSaving(false);
    }
  };

  const handlePublish = async () => {
    if (incidentLocked || isRejectedReport || !canApprovePublish) return;
    setShowPublishConfirmation(false);
    setSaveError(null);

    if (!isFinalReportReadyForApproval(draft)) {
      setSaveError('The Desk Officer needs to review this version before you can approve it.');
      return;
    }
    if (!validateForm()) {
      setSaveError('Complete the required fields and send the draft for Desk Officer review before publishing.');
      return;
    }

    if (!sameReviewedReportDetails(getFormDetails(), draft.draft_details)) {
      setSaveError('The draft has changed since Desk Officer review. Save the changes for Desk Officer review before approval.');
      return;
    }

    setSaving(true);
    try {
      const scope = getSessionScope();

      await window.api.promoteFinalReportDraft({
        incidentId: incident.id,
        authorId: scope.userId || undefined,
        expectedRevision: Number(draft.revision),
      });

      onReportPublished();
      setShowPublishConfirmation(false);
      onClose();
    } catch (error: any) {
      setSaveError((error.message || 'Failed to publish report')
        .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, ''));
    } finally {
      setSaving(false);
    }
  };

  const handleReturnToDesk = async () => {
    if (incidentLocked || isRejectedReport || !canApprovePublish || !draft) return;
    setSaveError(null);
    setSaving(true);
    try {
      const scope = getSessionScope();
      await window.api.saveFinalReportDraft({
        incidentId: incident.id,
        agencyType: agencyCode,
        draftDetails: draft.draft_details,
        status: 'draft',
        authorId: scope.userId || undefined,
        expectedRevision: Number(draft.revision),
      });
      await loadDraft();
      setSaveError(null);
      if (onDraftSaved) onDraftSaved();
    } catch (error: any) {
      setSaveError((error.message || 'Failed to return draft to Desk Officer')
        .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, ''));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteDraft = async () => {
    if (readOnly || !draft) return;
    if (!confirm('Delete this draft? This cannot be undone.')) return;

    try {
      await window.api.deleteFinalReportDraft(incident.id, Number(draft?.revision));
      setDraft(null);
      setPnpForm({ ...defaultPnpForm });
      setBfpForm({ ...defaultBfpForm });
      setMdrrmoForm({ ...defaultMdrrmoForm });
      setMdrrmoDisasterForm({ ...defaultMdrrmoDisasterForm });
      setTallyCategory('');
      setGeneralForm({ narrative: '', actionsTaken: '', outcome: '' });
      if (onDraftSaved) onDraftSaved();
    } catch (error: any) {
      setSaveError(error.message || 'Failed to delete draft');
    }
  };

  const getAgencyIcon = () => {
    switch (agencyType) {
      case 'pnp': return <Shield className="text-blue-600" size={24} />;
      case 'bfp': return <Flame className="text-red-600" size={24} />;
      case 'mdrrmo': return <Waves className="text-cyan-600" size={24} />;
      default: return <FileText size={24} />;
    }
  };

  const getAgencyColor = () => {
    switch (agencyType) {
      case 'pnp': return 'blue';
      case 'bfp': return 'red';
      case 'mdrrmo': return 'cyan';
      default: return 'gray';
    }
  };

  const agencyColorClasses: Record<string, string> = {
    blue: 'text-blue-600 border-blue-600 bg-blue-50/50 dark:bg-blue-900/10',
    red: 'text-red-600 border-red-600 bg-red-50/50 dark:bg-red-900/10',
    cyan: 'text-cyan-600 border-cyan-600 bg-cyan-50/50 dark:bg-cyan-900/10',
    gray: 'text-slate-600 border-slate-600 bg-slate-50/50 dark:bg-slate-900/10',
  } as const;

  const agencySpinnerClasses: Record<string, string> = {
    blue: 'border-blue-600',
    red: 'border-red-600',
    cyan: 'border-cyan-600',
    gray: 'border-slate-600',
  } as const;

  if (!isOpen || isRejectedReport) return null;

  const color = getAgencyColor();
  const draftReadyForApproval = isFinalReportReadyForApproval(draft);
  const draftStatusLabel = draftReadyForApproval
    ? (canApprovePublish ? 'Ready to approve' : 'Awaiting Chief approval')
    : 'Working draft';

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[9999] p-4" role="presentation" style={{ isolation: 'isolate' }}>
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden relative z-10" role="dialog" aria-modal="true" aria-labelledby="final-report-dialog-title">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-900">
          <div className="flex items-center gap-3">
            {getAgencyIcon()}
            <div>
              <h2 id="final-report-dialog-title" className="text-lg font-bold text-slate-800 dark:text-white">
                {isGeneralReport ? 'General final report' : `${agencyType.toUpperCase()} final report`}
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {getIncidentReference(incident || {})}
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close final report dialog" className="min-h-10 min-w-10 flex items-center justify-center p-2 hover:bg-white/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:bg-slate-700 rounded-lg transition-colors">
            <X size={20} />
          </button>
        </div>

        {/* Tabs */}
        <div role="tablist" aria-label="Final report views" className="flex border-b border-slate-200 dark:border-slate-700">
          <button
            id="final-report-tab-draft"
            type="button"
            onClick={() => setActiveTab('draft')}
            role="tab"
            aria-selected={activeTab === 'draft'}
            aria-controls="final-report-panel-draft"
            className={`min-h-11 flex-1 px-4 py-3 text-sm font-medium flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${activeTab === 'draft'
              ? agencyColorClasses[color]
              : 'text-slate-500 hover:text-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700/50'
              }`}
          >
            <Edit3 size={16} />
            Draft
            {draft && (
              <span className={`text-xs px-2 py-0.5 rounded-full ${draftReadyForApproval
                ? 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300'
                : 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
                }`}>
                {draftStatusLabel}
              </span>
            )}
          </button>
          <button
            id="final-report-tab-published"
            type="button"
            onClick={() => setActiveTab('published')}
            role="tab"
            aria-selected={activeTab === 'published'}
            aria-controls="final-report-panel-published"
            className={`min-h-11 flex-1 px-4 py-3 text-sm font-medium flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${activeTab === 'published'
              ? agencyColorClasses[color]
              : 'text-slate-500 hover:text-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700/50'
              }`}
          >
            <FileText size={16} />
            Published
            {existingFinalReport && (
              <span className="text-xs bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300 px-2 py-0.5 rounded-full">
                Final
              </span>
            )}
          </button>
        </div>

        {/* Status / Chain-of-command Banner */}
        {!existingFinalReport && !loading && <p className="mx-6 mt-4 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-200">
          {canApprovePublish
            ? (draftReadyForApproval
              ? 'The Desk Officer reviewed this version. Verify the details below, then choose Approve and publish to close the incident or Return to Desk Officer for revisions.'
              : 'Awaiting Desk Officer review — this draft is view-only for you. The Desk Officer needs to review this version before you can approve it.')
            : canSubmitForChiefReview
              ? (draftReadyForApproval
                ? 'This version is with the Chief. Send it again if you make changes.'
                : 'Check the field report and draft, then send it to the Chief for approval.')
              : 'The Desk Officer reviews the draft. The station Chief approves and publishes it.'}
        </p>}
        {saveError && (
            <div role="alert" className="mx-6 mt-4 p-3 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-lg flex items-center gap-2 text-red-700 dark:text-red-300">
            <AlertCircle size={18} />
            <span className="text-sm">{saveError}</span>
            <button type="button" aria-label="Dismiss final report error" onClick={() => setSaveError(null)} className="ml-auto min-h-10 min-w-10 flex items-center justify-center p-1 hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:hover:bg-red-800/50 rounded">
              <X size={14} />
            </button>
          </div>
        )}

        {/* Content */}
        <div id={`final-report-panel-${activeTab}`} role="tabpanel" aria-labelledby={`final-report-tab-${activeTab}`} tabIndex={0} className="flex-1 overflow-y-auto p-4 sm:p-5">
          {activeTab==='draft' && Object.values(errors).some(Boolean) && <div role="status" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200"><strong>Complete these report details</strong><ul className="mt-2 list-disc space-y-1 pl-5">{Object.entries(errors).filter(([,message])=>message).map(([key,message])=><li key={key}>{message}</li>)}</ul></div>}
          {activeTab === 'draft' && unitReports.length > 0 && (
            <section className="mb-5 rounded-xl border border-blue-200 bg-blue-50/70 p-4 dark:border-blue-900/60 dark:bg-blue-950/20" aria-labelledby="responder-contributions-title">
              <h3 id="responder-contributions-title" className="text-sm font-semibold text-slate-900 dark:text-white">Submitted field reports ({unitReports.length})</h3>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">Review each responder’s findings before including them in the final draft. Import fills empty fields and keeps existing draft edits.</p>
              <div className="mt-3 space-y-2">
                {unitReports.map((report) => {
                  let details = report.details;
                  if (typeof details === 'string') {
                    try { details = JSON.parse(details); } catch { details = { narrative: details }; }
                  }
                  return (
                    <details key={String(report.id)} className="rounded-lg border border-blue-200 bg-white p-3 dark:border-blue-900 dark:bg-slate-900/60">
                      <summary className="cursor-pointer text-sm font-medium text-slate-800 dark:text-slate-100">
                        {reportText(report.profiles?.display_name || report.title, 'Field report author not recorded')} · {reportText(report.agency, 'Agency not recorded')} · Submitted {reportDate(report.created_at)}
                      </summary>
                      <ResponderReportPreview details={details} />
                      <button
                        type="button"
                        disabled={readOnly || !canImportContribution(report)}
                        onClick={() => importResponderContribution(report)}
                        className="mt-2 min-h-9 rounded-md border border-blue-600 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50 dark:text-blue-300 dark:hover:bg-blue-950/40"
                      >
                        {canImportContribution(report) ? 'Import missing fields' : 'View only · different agency form'}
                      </button>
                    </details>
                  );
                })}
              </div>
            </section>
          )}
          {loading ? (
            <div className="flex items-center justify-center h-64" role="status" aria-label="Loading final report">
              <div className={`animate-spin rounded-full h-12 w-12 border-b-2 ${agencySpinnerClasses[color]}`}></div>
              <span className="sr-only">Loading final report</span>
            </div>
          ) : activeTab === 'draft' ? (
            <div className="space-y-4">
              {/* Incident Info Header */}
              <div className="bg-slate-50 dark:bg-slate-900 rounded-lg p-4 border border-slate-200 dark:border-slate-700">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">
                    Incident Information
                  </h3>
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={() => applySmartIncidentAutofill(true)}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-blue-700 dark:bg-slate-800 dark:text-blue-300 dark:hover:bg-blue-950/40"
                    >
                      <Sparkles size={14} />
                      Auto-fill from incident
                    </button>
                  )}
                </div>
                {autofillNotice && (
                  <p role="status" className="mb-3 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-200">
                    {autofillNotice}
                  </p>
                )}
                <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Agency:</span>
                    <span className="ml-2 font-medium text-slate-800 dark:text-white">{agencyCode === 'unknown' ? 'General · Agency undetermined' : agencyCode.toUpperCase()}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Report received:</span>
                    <span className="ml-2 font-medium text-slate-800 dark:text-white">
                      {reportDate(incident?.created_at)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Resident reporter:</span>
                    <span className="ml-2 font-medium text-slate-800 dark:text-white">{reportText(incident?.reporter_name)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Location:</span>
                    <span className="ml-2 font-medium text-slate-800 dark:text-white">{incident?.location_address || 'N/A'}</span>
                  </div>
                </div>
                <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-700">
                  <span className="text-slate-500 dark:text-slate-400 text-sm">Description:</span>
                  <p className="mt-1 text-sm text-slate-800 dark:text-white">{incident?.description || 'N/A'}</p>
                </div>
              </div>

              {/* Agency-specific form */}
              {agencyType === 'pnp' ? (
                <PnpForm form={pnpForm} setForm={setPnpForm} errors={errors} setErrors={setErrors} readOnly={readOnly} />
              ) : agencyType === 'bfp' ? (
                <BfpForm form={bfpForm} setForm={setBfpForm} errors={errors} setErrors={setErrors} readOnly={readOnly} />
              ) : agencyType === 'mdrrmo' ? (
                <div className="space-y-4">
                  {/* MDRRMO specific sub-tabs */}
                  <div className="flex p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                    <button
                      type="button"
                      aria-pressed={mdrrmoReportType === 'emergency'}
                      disabled={readOnly}
                      className={`min-h-10 flex-1 px-4 py-2 text-sm font-medium rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 disabled:cursor-not-allowed disabled:opacity-60 ${mdrrmoReportType === 'emergency'
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-500 dark:bg-slate-800 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                        }`}
                      onClick={() => setMdrrmoReportType('emergency')}
                    >
                      Emergency Report
                    </button>
                    <button
                      type="button"
                      aria-pressed={mdrrmoReportType === 'disaster'}
                      disabled={readOnly}
                      className={`min-h-10 flex-1 px-4 py-2 text-sm font-medium rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 disabled:cursor-not-allowed disabled:opacity-60 ${mdrrmoReportType === 'disaster'
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-500 dark:bg-slate-800 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                        }`}
                      onClick={() => setMdrrmoReportType('disaster')}
                    >
                      Disaster Report
                    </button>
                  </div>

                  <div>
                    <label htmlFor="mdrrmo-tally-category" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">
                      MDRRMO tally category{mdrrmoReportType === 'emergency' && mdrrmoForm.natureOfCall === 'Emergency' && <span aria-hidden="true" className="text-red-500"> *</span>}
                    </label>
                    <ReportSelect id="mdrrmo-tally-category" value={tallyCategory} disabled={readOnly}
                      aria-invalid={Boolean(errors.tallyCategory)}
                      onChange={event => {
                        setTallyCategory(event.target.value);
                        if (errors.tallyCategory) setErrors(prev => ({ ...prev, tallyCategory: '' }));
                      }}
                      aria-describedby="mdrrmo-tally-category-hint"
                      className={`w-full rounded-lg border bg-white px-3 py-2 text-slate-900 focus:border-transparent focus:ring-2 focus:ring-cyan-500 dark:bg-slate-700 dark:text-white ${errors.tallyCategory ? 'border-red-500' : 'border-slate-300 dark:border-slate-600'}`}>
                      <option value="">Not recorded</option>
                      {MDRRMO_TALLY_CATEGORIES.map(category => <option key={category.key} value={category.key}>{category.label.toLowerCase().replace(/\b\w/g, letter => letter.toUpperCase())}</option>)}
                    </ReportSelect>
                    {errors.tallyCategory && (
                      <p className="mt-1 flex items-center gap-1 text-sm text-red-500">
                        <AlertCircle size={14} /> {errors.tallyCategory}
                      </p>
                    )}
                    <p id="mdrrmo-tally-category-hint" className="mt-1 text-xs text-slate-500 dark:text-slate-400">Choose the category supported by the reviewed report. Required for Emergency tally reports; auto-suggested from the emergency or disaster type.</p>
                  </div>

                  {mdrrmoReportType === 'emergency' ? (
                    <MdrrmoForm
                      form={mdrrmoForm}
                      setForm={setMdrrmoForm}
                      errors={errors}
                      setErrors={setErrors}
                      readOnly={readOnly}
                      onEmergencyTypeChange={nextType => {
                        const inferred = inferMdrrmoTallyCategory(nextType);
                        if (inferred) setTallyCategory(current => current || inferred);
                      }}
                    />
                  ) : (
                    <MdrrmoDisasterForm
                      form={mdrrmoDisasterForm}
                      setForm={setMdrrmoDisasterForm}
                      errors={errors}
                      setErrors={setErrors}
                      readOnly={readOnly}
                    />
                  )}
                </div>
              ) : (
                <section aria-label="General report" className="space-y-4">
                  <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                    Record the lead responder’s findings while the responsible agency is undetermined. Keep unverified resident details identified in the narrative.
                  </p>
                  {([{ key: 'narrative', label: 'Incident narrative', required: true },
                    { key: 'actionsTaken', label: 'Actions taken', required: true },
                    { key: 'outcome', label: 'Outcome / follow-up', required: true }] as const).map(field => (
                    <div key={field.key}>
                      <label htmlFor={`general-report-${field.key}`} className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">
                        {field.label}{field.required && <span className="text-red-500"> *</span>}
                      </label>
                      <textarea id={`general-report-${field.key}`} value={generalForm[field.key] || ''} disabled={readOnly}
                        required={field.required} rows={field.key === 'narrative' ? 5 : 3}
                        aria-invalid={field.required && Boolean(errors[field.key])}
                        aria-describedby={errors[field.key] ? `general-report-${field.key}-error` : undefined}
                        onChange={event => {
                          setGeneralForm(current => ({ ...current, [field.key]: event.target.value }));
                          setErrors(current => ({ ...current, [field.key]: '' }));
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-800 dark:text-white" />
                      {errors[field.key] && <p id={`general-report-${field.key}-error`} className="mt-1 text-sm text-red-600">{errors[field.key]}</p>}
                    </div>
                  ))}
                </section>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {displayedFinalReport ? (
                <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-700 rounded-lg p-4">
                  <div className="flex items-center gap-2 mb-4">
                    <Check className="text-green-600" size={20} />
                    <span className="font-semibold text-green-800 dark:text-green-200">Published Final Report</span>
                  </div>

                  {publishedVersions.length > 1 && <label className="mb-4 block text-sm font-semibold text-slate-700 dark:text-slate-200">
                    Published version
                    <select value={selectedPublication ?? publishedVersions[0].publication_version}
                      onChange={event => setSelectedPublication(Number(event.target.value))}
                      className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white">
                      {publishedVersions.map((version, index) => <option key={version.publication_version} value={version.publication_version}>
                        Version {version.publication_version}{index === 0 ? ' · Latest' : ''} · {new Date(version.published_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}
                      </option>)}
                    </select>
                  </label>}
                  {existingFinalReport?.publication_history_available === false && <p role="status" className="mb-4 text-sm text-amber-800 dark:text-amber-200">Previous report versions could not load. The current published report is shown.</p>}

                  <ResponderReportPreview details={displayedFinalReport.report_details} />
                  <dl className="mt-4 space-y-2 border-t border-green-200 pt-3 text-sm dark:border-green-800" aria-label="Report preparation and approval">
                    {reportAttributionRows(displayedFinalReport).map(([label, value]) => <div key={label} className="grid gap-1 sm:grid-cols-2"><dt className="text-slate-500 dark:text-slate-400">{label}</dt><dd className="font-medium text-slate-800 dark:text-slate-100">{value}</dd></div>)}
                  </dl>
                </div>
              ) : (
                <div className="text-center py-12 text-slate-500">
                  <FileText size={48} className="mx-auto mb-4 opacity-50" />
                  <p>No published report yet</p>
                  <p className="text-sm">The Desk Officer prepares the draft for Chief approval and publication.</p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        {activeTab === 'draft' && (
          <div className="flex flex-col gap-3 border-t border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-900 sm:flex-row sm:items-center sm:justify-between">
            <div>
              {draft && !readOnly && (
                <button
                  type="button"
                  onClick={handleDeleteDraft}
                  className="flex min-h-10 items-center gap-2 rounded-lg px-4 py-2 text-red-600 transition-colors hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:hover:bg-red-900/20"
                >
                  <Trash2 size={16} />
                  Delete Draft
                </button>
              )}
            </div>
            <div className="flex items-center gap-3">
              {!readOnly && (
                <>
                  <button
                    type="button"
                    onClick={() => handleSaveDraft('draft')}
                    disabled={saving}
                    className="px-4 py-2 bg-slate-200 hover:bg-slate-300 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-800 dark:text-white rounded-lg flex items-center gap-2 disabled:opacity-50 transition-colors"
                  >
                    <Save size={16} />
                    {saving ? 'Saving...' : canApprovePublish ? (draftReadyForApproval ? 'Save edits for desk review' : 'Save draft for desk review') : draftReadyForApproval ? 'Return to draft' : 'Save draft'}
                  </button>
                  {draftReadyForApproval ? (
                    <>
                      {canSubmitForChiefReview && <button type="button" onClick={() => handleSaveDraft('ready_for_review')} disabled={saving} className="flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-slate-800 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-white dark:hover:bg-slate-700">
                        <Save size={16} /> Send to Chief for approval
                      </button>}
                      {canApprovePublish && <button type="button" onClick={() => { if (validateForm()) setShowPublishConfirmation(true); }} disabled={saving} className={`flex min-h-10 items-center gap-2 rounded-lg px-4 py-2 font-semibold text-white transition-colors disabled:opacity-50 ${color === 'blue' ? 'bg-blue-600 hover:bg-blue-700' : color === 'red' ? 'bg-red-600 hover:bg-red-700' : 'bg-cyan-600 hover:bg-cyan-700'}`}>
                        <Check size={16} /> Approve and publish
                      </button>}
                    </>
                  ) : (
                    canSubmitForChiefReview && <button type="button" onClick={() => handleSaveDraft('ready_for_review')} disabled={saving} className="flex min-h-10 items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50">
                      <Send size={16} /> Send to Chief for approval
                    </button>
                  )}
                </>
              )}
              {readOnly && !incidentLocked && canApprovePublish && (
                draftReadyForApproval ? (
                  <>
                    <button
                      type="button"
                      onClick={handleReturnToDesk}
                      disabled={saving}
                      className="flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-slate-800 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-white dark:hover:bg-slate-700"
                    >
                      <Edit3 size={16} />
                      Return to Desk Officer
                    </button>
                    <button
                      type="button"
                      onClick={() => { if (validateForm()) setShowPublishConfirmation(true); }}
                      disabled={saving}
                      className={`flex min-h-10 items-center gap-2 rounded-lg px-4 py-2 font-semibold text-white transition-colors disabled:opacity-50 ${color === 'blue' ? 'bg-blue-600 hover:bg-blue-700' : color === 'red' ? 'bg-red-600 hover:bg-red-700' : 'bg-cyan-600 hover:bg-cyan-700'}`}
                    >
                      <Check size={16} /> Approve and publish
                    </button>
                  </>
                ) : (
                  <div className="px-4 py-2 bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 rounded-lg flex items-center gap-2 text-sm">
                    <Shield size={16} />
                    Awaiting Desk Officer review (view-only)
                  </div>
                )
              )}
              {readOnly && (incidentLocked || !canApprovePublish) && (
                <div className="px-4 py-2 bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 rounded-lg flex items-center gap-2 italic">
                  <Shield size={16} />
                  {incidentLocked ? 'Published record is locked' : 'View only for your role or station'}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      {showPublishConfirmation && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/60 p-4" role="presentation">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-slate-800" role="alertdialog" aria-modal="true" aria-labelledby="publish-report-title" aria-describedby="publish-report-description">
            <div className="flex items-start gap-3">
              <div className="rounded-full bg-amber-100 p-2 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300"><AlertCircle size={20} /></div>
              <div>
                <h3 id="publish-report-title" className="text-base font-semibold text-slate-900 dark:text-white">Approve and publish the final report?</h3>
                <p id="publish-report-description" className="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">{existingFinalReport ? 'This publishes a new official version and closes the reopened incident. Earlier versions remain available in the Published tab.' : 'This creates the official record and closes the incident. The report can no longer be edited.'} Officers and resources will be released automatically.</p>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-3">
              <button type="button" onClick={() => setShowPublishConfirmation(false)} disabled={saving} className="min-h-10 rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700">Continue reviewing</button>
              <button type="button" onClick={handlePublish} disabled={saving} className="min-h-10 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">{saving ? 'Publishing...' : 'Approve and publish'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================
// PNP FORM COMPONENT (matches PnpReportFormActivity.java)
// ============================================
function PnpForm({ form, setForm, errors, setErrors, readOnly }: {
  form: PnpFormData;
  setForm: React.Dispatch<React.SetStateAction<PnpFormData>>;
  errors: ValidationErrors;
  setErrors: React.Dispatch<React.SetStateAction<ValidationErrors>>;
  readOnly?: boolean;
}) {
  const addPerson = (type: 'suspects' | 'victims') => {
    setForm(prev => ({
      ...prev,
      [type]: [...prev[type], { ...emptyPerson }]
    }));
  };

  const removePerson = (type: 'suspects' | 'victims', index: number) => {
    setForm(prev => ({
      ...prev,
      [type]: prev[type].filter((_, i) => i !== index)
    }));
  };

  const updatePerson = (type: 'suspects' | 'victims', index: number, field: keyof PersonEntry, value: string) => {
    setForm(prev => ({
      ...prev,
      [type]: prev[type].map((p, i) => i === index ? { ...p, [field]: value } : p)
    }));
  };

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2">
        {([
          { key: 'caseNumber', label: 'Case number', maxLength: 80, placeholder: 'e.g. 2026-001234' },
          { key: 'incidentTypes', label: 'Final incident types', maxLength: 600, placeholder: 'e.g. Theft, Trespassing' },
        ] as const).map(field => (
          <div key={field.key}>
            <label htmlFor={field.key} className="mb-1 block text-sm font-medium">
              {field.label} <span className="text-red-500">*</span>
            </label>
            <input id={field.key} type="text" required maxLength={field.maxLength} value={form[field.key]}
              onChange={event => {
                setForm(previous => ({ ...previous, [field.key]: event.target.value }));
                setErrors(previous => ({ ...previous, [field.key]: '' }));
              }}
              disabled={readOnly} placeholder={field.placeholder} aria-invalid={Boolean(errors[field.key])}
              aria-describedby={errors[field.key] ? field.key + '-error' : undefined}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 dark:border-slate-600 dark:bg-slate-700"
            />
            {errors[field.key] && <p id={field.key + '-error'} className="mt-1 text-sm text-red-600">{errors[field.key]}</p>}
          </div>
        ))}
      </div>

      {/* Narrative */}
      <div>
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
          Incident Narrative <span className="text-red-500">*</span>
        </label>
        <textarea
          value={form.narrative}
          onChange={(e) => {
            setForm(prev => ({ ...prev, narrative: e.target.value }));
            if (errors.narrative) setErrors(prev => ({ ...prev, narrative: '' }));
          }}
          disabled={readOnly}
          rows={5}
          className={`w-full px-3 py-2 border rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-transparent ${errors.narrative ? 'border-red-500' : 'border-slate-300 dark:border-slate-600'
            }`}
          placeholder="Provide a detailed narrative of the incident, including what happened, when, and how..."
        />
        {errors.narrative && (
          <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
            <AlertCircle size={14} /> {errors.narrative}
          </p>
        )}
        <p className="mt-1 text-xs text-slate-500">Minimum 20 characters required</p>
      </div>

      {/* Suspects Section */}
      <div className="border border-slate-200 dark:border-slate-700 rounded-lg p-4">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-semibold text-slate-800 dark:text-white flex items-center gap-2">
            <User size={18} className="text-red-500" />
            Suspects ({form.suspects.filter(s => s.firstName || s.lastName).length})
          </h3>
          {!readOnly && (
            <button
              type="button"
              onClick={() => addPerson('suspects')}
              className="px-3 py-1 bg-red-100 hover:bg-red-200 dark:bg-red-900/30 dark:hover:bg-red-900/50 text-red-700 dark:text-red-300 rounded-lg text-sm flex items-center gap-1 transition-colors"
            >
              <Plus size={14} /> Add Suspect
            </button>
          )}
        </div>
        <div className="space-y-4">
          {form.suspects.map((suspect, index) => (
            <PersonCard
              key={index}
              person={suspect}
              index={index}
              type="Suspect"
              onUpdate={(field, value) => updatePerson('suspects', index, field, value)}
              onRemove={() => removePerson('suspects', index)}
              canRemove={!readOnly && form.suspects.length > 1}
              readOnly={readOnly}
            />
          ))}
        </div>
      </div>

      {/* Victims Section */}
      <div className="border border-slate-200 dark:border-slate-700 rounded-lg p-4">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-semibold text-slate-800 dark:text-white flex items-center gap-2">
            <User size={18} className="text-blue-500" />
            Victims ({form.victims.filter(v => v.firstName || v.lastName).length})
          </h3>
          {!readOnly && (
            <button
              type="button"
              onClick={() => addPerson('victims')}
              className="px-3 py-1 bg-blue-100 hover:bg-blue-200 dark:bg-blue-900/30 dark:hover:bg-blue-900/50 text-blue-700 dark:text-blue-300 rounded-lg text-sm flex items-center gap-1 transition-colors"
            >
              <Plus size={14} /> Add Victim
            </button>
          )}
        </div>
        <div className="space-y-4">
          {form.victims.map((victim, index) => (
            <PersonCard
              key={index}
              person={victim}
              index={index}
              type="Victim"
              onUpdate={(field, value) => updatePerson('victims', index, field, value)}
              onRemove={() => removePerson('victims', index)}
              canRemove={!readOnly && form.victims.length > 1}
              readOnly={readOnly}
            />
          ))}
        </div>
      </div>

      {/* Evidence Count and Casualties Count */}
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
            Evidence Count
          </label>
          <input
            type="number"
            min="0"
            value={form.evidenceCount ?? ''}
            onChange={(e) => setForm(prev => ({ ...prev, evidenceCount: countInput(e.target.value) }))}
            disabled={readOnly}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-transparent"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Number of Casualties</label>
          <input type="number" min="0" value={form.casualtiesCount ?? ''}
            onChange={e => setForm(prev => ({ ...prev, casualtiesCount: countInput(e.target.value) }))}
            disabled={readOnly} className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-slate-700" />
        </div>
      </div>

      {/* Actions Taken & Outcome */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="pnp-actions-taken" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
            Actions Taken
          </label>
          <textarea
            id="pnp-actions-taken"
            rows={3}
            value={form.actionsTaken}
            onChange={(e) => setForm(prev => ({ ...prev, actionsTaken: e.target.value }))}
            disabled={readOnly}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            placeholder="Describe police actions taken at the scene or station..."
          />
        </div>
        <div>
          <label htmlFor="pnp-outcome" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
            Outcome / Disposition
          </label>
          <textarea
            id="pnp-outcome"
            rows={3}
            value={form.outcome}
            onChange={(e) => setForm(prev => ({ ...prev, outcome: e.target.value }))}
            disabled={readOnly}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            placeholder="e.g., Suspect apprehended, referred to investigator, case cleared..."
          />
        </div>
      </div>
    </div>
  );
}

// Person Card Component (for suspects/victims)
function PersonCard({ person, index, type, onUpdate, onRemove, canRemove, readOnly }: {
  person: PersonEntry;
  index: number;
  type: string;
  onUpdate: (field: keyof PersonEntry, value: string) => void;
  onRemove: () => void;
  canRemove: boolean;
  readOnly?: boolean;
}) {
  return (
    <div className="bg-slate-50 dark:bg-slate-900 rounded-lg p-4 border border-slate-200 dark:border-slate-700">
      <div className="flex items-center justify-between mb-3">
        <span className="text-sm font-medium text-slate-600 dark:text-slate-400">{type} {index + 1}</span>
        {canRemove && (
          <button
            type="button"
            onClick={onRemove}
            className="p-1 text-red-500 hover:bg-red-100 dark:hover:bg-red-900/30 rounded transition-colors"
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>
      <div className="grid grid-cols-3 gap-3">
        <input
          type="text"
          value={person.firstName}
          onChange={(e) => onUpdate('firstName', e.target.value)}
          disabled={readOnly}
          placeholder="First Name"
          className="px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent"
        />
        <input
          type="text"
          value={person.middleName}
          onChange={(e) => onUpdate('middleName', e.target.value)}
          disabled={readOnly}
          placeholder="Middle Name"
          className="px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent"
        />
        <input
          type="text"
          value={person.lastName}
          onChange={(e) => onUpdate('lastName', e.target.value)}
          disabled={readOnly}
          placeholder="Last Name"
          className="px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent"
        />
        <input
          type="text"
          value={person.address}
          onChange={(e) => onUpdate('address', e.target.value)}
          disabled={readOnly}
          placeholder="Address"
          className="col-span-2 px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent"
        />
        <input
          type="text"
          value={person.occupation}
          onChange={(e) => onUpdate('occupation', e.target.value)}
          disabled={readOnly}
          placeholder="Occupation"
          className="px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent"
        />
        <input
          type="text"
          value={person.status}
          onChange={(e) => onUpdate('status', e.target.value)}
          disabled={readOnly}
          aria-label={`${type} ${index + 1} Status`}
          placeholder="Status (e.g. Arrested, At large, Injured, Safe)"
          className="col-span-3 px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent"
        />
      </div>
    </div>
  );
}

// ============================================
// BFP FORM COMPONENT (matches BfpReportFormActivity.java)
// ============================================
function BfpForm({ form, setForm, errors, setErrors, readOnly }: {
  form: BfpFormData;
  setForm: React.Dispatch<React.SetStateAction<BfpFormData>>;
  errors: ValidationErrors;
  setErrors: React.Dispatch<React.SetStateAction<ValidationErrors>>;
  readOnly?: boolean;
}) {
  const operation = String(form.statistics.operation || '');
  const isNonFireOperation = operation === 'Technical rescue' || operation === 'Other emergency';

  return (
    <div className="space-y-4">
      {/* Operation Performed (Primary Classification) */}
      <div>
        <label htmlFor="bfp-operation" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">
          Operation performed <span className="text-red-500">*</span>
        </label>
        <select
          id="bfp-operation"
          aria-label="Operation performed"
          value={operation}
          disabled={readOnly}
          aria-invalid={Boolean(errors.operation)}
          onChange={event => {
            const nextOp = event.target.value || null;
            setForm(previous => ({
              ...previous,
              statistics: { ...previous.statistics, operation: nextOp },
            }));
            setErrors(previous => ({ ...previous, operation: '', classOfFire: '', alarmType: '', rescueType: '' }));
          }}
          className={`w-full rounded-lg border bg-white px-3 py-2 text-slate-900 dark:bg-slate-700 dark:text-white ${errors.operation ? 'border-red-500' : 'border-slate-300 dark:border-slate-600'}`}
        >
          <option value="">Not recorded</option>
          {BFP_CHOICES.operation.map(choice => (
            <option key={choice} value={choice}>{choice}</option>
          ))}
        </select>
        {errors.operation && (
          <p className="mt-1 flex items-center gap-1 text-sm text-red-500">
            <AlertCircle size={14} /> {errors.operation}
          </p>
        )}
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          Select Fire for firefighting operations (requires fire class and alarm) or Technical rescue / Other emergency (hides fire-only fields).
        </p>
      </div>

      <div>
        <label htmlFor="bfp-narrative" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">
          Incident narrative <span className="text-red-500">*</span>
        </label>
        <textarea
          id="bfp-narrative" required rows={4} disabled={readOnly} value={form.narrative}
          aria-invalid={Boolean(errors.narrative)}
          aria-describedby={errors.narrative ? 'bfp-narrative-error' : undefined}
          onChange={event => {
            setForm(previous => ({ ...previous, narrative: event.target.value }));
            setErrors(previous => ({ ...previous, narrative: '' }));
          }}
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 dark:border-slate-600 dark:bg-slate-700"
        />
        {errors.narrative && <p id="bfp-narrative-error" className="text-sm text-red-600">{errors.narrative}</p>}
      </div>
      {/* Fire / Incident Location */}
      <div>
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
          {isNonFireOperation ? 'Incident Location' : 'Fire Location'} <span className="text-red-500">*</span>
        </label>
        <input
          type="text"
          value={form.fireLocation}
          onChange={(e) => {
            setForm(prev => ({ ...prev, fireLocation: e.target.value }));
            if (errors.fireLocation) setErrors(prev => ({ ...prev, fireLocation: '' }));
          }}
          disabled={readOnly}
          className={`w-full px-3 py-2 border rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-red-500 focus:border-transparent ${errors.fireLocation ? 'border-red-500' : 'border-slate-300 dark:border-slate-600'
            }`}
          placeholder={isNonFireOperation ? 'Exact location of the incident...' : 'Exact location of the fire...'}
        />
        {errors.fireLocation && (
          <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
            <AlertCircle size={14} /> {errors.fireLocation}
          </p>
        )}
      </div>

      {/* Area Ownership */}
      <div>
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
          Area Ownership
        </label>
        <ReportSelect
          value={form.areaOwnership}
          onChange={(e) => setForm(prev => ({ ...prev, areaOwnership: e.target.value }))}
          disabled={readOnly}
          className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-red-500 focus:border-transparent"
        >
          <option value="">Select area ownership...</option>
          <optgroup label="Residential">
            <option value="Residential - Private">Residential - Private</option>
            <option value="Residential - Rental">Residential - Rental</option>
            <option value="Residential - Government">Residential - Government</option>
          </optgroup>
          <optgroup label="Commercial">
            <option value="Commercial - Private">Commercial - Private</option>
            <option value="Commercial - Rental">Commercial - Rental</option>
            <option value="Commercial - Government">Commercial - Government</option>
          </optgroup>
          <optgroup label="Industrial">
            <option value="Industrial - Private">Industrial - Private</option>
            <option value="Industrial - Rental">Industrial - Rental</option>
            <option value="Industrial - Government">Industrial - Government</option>
          </optgroup>
          <optgroup label="Agricultural">
            <option value="Agricultural - Private">Agricultural - Private</option>
            <option value="Agricultural - Rental">Agricultural - Rental</option>
            <option value="Agricultural - Government">Agricultural - Government</option>
          </optgroup>
          <optgroup label="Institutional">
            <option value="Institutional - Private">Institutional - Private</option>
            <option value="Institutional - Government">Institutional - Government</option>
          </optgroup>
          <optgroup label="Other">
            <option value="Mixed Use - Private">Mixed Use - Private</option>
            <option value="Mixed Use - Rental">Mixed Use - Rental</option>
            <option value="Vacant Lot">Vacant Lot</option>
            <option value="Public Space">Public Space</option>
            <option value="Other">Other</option>
          </optgroup>
                  <option value="Industrial">Industrial</option>
          <option value="Government Property">Government Property</option>
          <option value="Public Area">Public Area</option>
          <option value="Agricultural Land">Agricultural Land</option>
        </ReportSelect>
      </div>

      {/* Class of Fire & Type of Alarm (Fire operations only) */}
      {!isNonFireOperation && (
        <>
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
              Class of Fire <span className="text-red-500">*</span>
            </label>
            <ReportSelect
              value={form.classOfFire}
              onChange={(e) => {
                setForm(prev => ({ ...prev, classOfFire: e.target.value }));
                if (errors.classOfFire) setErrors(prev => ({ ...prev, classOfFire: '' }));
              }}
              disabled={readOnly}
              className={`w-full px-3 py-2 border rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-red-500 focus:border-transparent ${errors.classOfFire ? 'border-red-500' : 'border-slate-300 dark:border-slate-600'
                }`}
            >
              <option value="">Select class of fire...</option>
              <option value="Unknown">Unknown / not determined</option>
              <option value="Class A">Class A - Ordinary Combustibles (wood, paper, cloth)</option>
              <option value="Class B">Class B - Flammable Liquids (gasoline, oil)</option>
              <option value="Class C">Class C - Electrical Equipment</option>
              <option value="Class D">Class D - Combustible Metals</option>
              <option value="Class K">Class K - Cooking Oils/Fats</option>
                      <option value="Class A - Ordinary Combustibles (Wood, Paper, Cloth)">Class A - Ordinary Combustibles (Wood, Paper, Cloth)</option>
              <option value="Class B - Flammable Liquids (Gasoline, Oil, Paint)">Class B - Flammable Liquids (Gasoline, Oil, Paint)</option>
              <option value="Class C - Electrical Equipment">Class C - Electrical Equipment</option>
              <option value="Class D - Combustible Metals">Class D - Combustible Metals</option>
              <option value="Class K - Cooking Oils and Fats">Class K - Cooking Oils and Fats</option>
            </ReportSelect>
            {errors.classOfFire && (
              <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
                <AlertCircle size={14} /> {errors.classOfFire}
              </p>
            )}
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
              Type of Alarm <span className="text-red-500">*</span>
            </label>
            <ReportSelect
              value={form.alarmType}
              required aria-invalid={Boolean(errors.alarmType)}
              onChange={(event) => {
                const nextAlarm = event.target.value;
                const matchedArrival = inferBfpArrivalAlarm(nextAlarm);
                setForm(previous => ({
                  ...previous,
                  alarmType: nextAlarm,
                  statistics: previous.statistics.arrivalAlarm || !matchedArrival
                    ? previous.statistics
                    : { ...previous.statistics, arrivalAlarm: matchedArrival },
                }));
                setErrors(previous => ({ ...previous, alarmType: '' }));
              }}
              disabled={readOnly}
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-red-500 focus:border-transparent"
            >
              <option value="">Select alarm type...</option>
              <option value="Unknown">Unknown / not recorded</option>
              <option value="1st Alarm">1st Alarm (Daet FS units)</option>
              <option value="2nd Alarm">2nd Alarm (+ Vinzons, Labo, San Lorenzo Ruiz)</option>
              <option value="3rd Alarm">3rd Alarm (+ Paracale, Jose Panganiban, Capalonga, Sta Elena)</option>
              <option value="4th Alarm">4th Alarm (+ Lupi, Sipocot, Libmanan)</option>
              <option value="5th Alarm">5th Alarm (+ Ragay, Pamplona, San Fernando, Minalabac)</option>
              <option value="Task Force 'ALPHA'">Task Force ALPHA (Naga, Del Gallego)</option>
              <option value="Task Force 'BRAVO'">Task Force BRAVO (Pili, Calabanga, Nabua)</option>
              <option value="Task Force 'CHARLIE'">Task Force CHARLIE (Baao, Iriga City)</option>
              <option value="Task Force 'DELTA'">Task Force DELTA (Bato, Goa)</option>
                      <option value="Task Force ALPHA">Task Force ALPHA</option>
              <option value="Task Force BRAVO">Task Force BRAVO</option>
              <option value="Task Force CHARLIE">Task Force CHARLIE</option>
              <option value="Task Force DELTA">Task Force DELTA</option>
            </ReportSelect>
          </div>
        </>
      )}

      {/* Victims Count & Estimated Damage */}
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
            Victims Count
          </label>
          <input
            type="number"
            min="0"
            aria-label="Reported persons affected"
            value={form.victimsCount ?? ''}
            onChange={(e) => setForm(prev => ({ ...prev, victimsCount: countInput(e.target.value) }))}
            disabled={readOnly}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-red-500 focus:border-transparent"
            placeholder="Number of victims/injured"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
            Estimated Damage (₱)
          </label>
          <input
            type="text"
            value={form.estimatedDamage}
            onChange={(e) => setForm(prev => ({ ...prev, estimatedDamage: e.target.value }))}
            disabled={readOnly}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-red-500 focus:border-transparent"
            placeholder="e.g., 500,000"
          />
        </div>
      </div>
      {!isNonFireOperation && (
        <label className="block text-sm">Reported fire cause<input className="mt-1 w-full rounded-lg border p-2 dark:bg-slate-700" disabled={readOnly} value={form.rootCause} onChange={e=>setForm(prev=>({...prev,rootCause:e.target.value}))} placeholder="Recorded findings, or leave blank"/></label>
      )}
      <BfpStatisticsFields
        value={form.statistics}
        onChange={statistics => {
          setForm(prev => ({ ...prev, statistics }));
          if (errors.rescueType && statistics.rescueType) setErrors(prev => ({ ...prev, rescueType: '' }));
        }}
        readOnly={readOnly}
        hideOperation
        rescueTypeError={errors.rescueType}
      />
    </div>
  );
}

// ============================================
// MDRRMO FORM COMPONENT (matches MdrrmoReportFormActivity.java)
// ============================================
function MdrrmoForm({ form, setForm, errors, setErrors, readOnly, onEmergencyTypeChange }: {
  form: MdrrmoFormData;
  setForm: React.Dispatch<React.SetStateAction<MdrrmoFormData>>;
  errors: ValidationErrors;
  setErrors: React.Dispatch<React.SetStateAction<ValidationErrors>>;
  readOnly?: boolean;
  onEmergencyTypeChange?: (value: string) => void;
}) {
  return (
    <div className="space-y-4">
      {/* Call Classification */}
      <div className="grid grid-cols-3 gap-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
            Nature of Call <span className="text-red-500">*</span>
          </label>
          <ReportSelect
            value={form.natureOfCall}
            onChange={(e) => {
              setForm(prev => ({ ...prev, natureOfCall: e.target.value }));
              if (errors.natureOfCall) setErrors(prev => ({ ...prev, natureOfCall: '' }));
            }}
            disabled={readOnly}
            className={`w-full px-3 py-2 border rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-cyan-500 focus:border-transparent ${errors.natureOfCall ? 'border-red-500' : 'border-slate-300 dark:border-slate-600'
              }`}
          >
            <option value="">Select...</option>
            <option value="Emergency">Emergency</option>
            <option value="Non-Emergency">Non-Emergency</option>
            <option value="Transfer">Transfer</option>
            <option value="Standby">Standby</option>
          </ReportSelect>
          {errors.natureOfCall && (
            <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
              <AlertCircle size={14} /> {errors.natureOfCall}
            </p>
          )}
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
            Emergency Type
          </label>
          <ReportSelect
            value={form.emergencyType}
            onChange={(e) => {
              setForm(prev => ({ ...prev, emergencyType: e.target.value }));
              onEmergencyTypeChange?.(e.target.value);
            }}
            disabled={readOnly}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-cyan-500 focus:border-transparent"
          >
            <option value="">Select...</option>
            <option value="Medical">Medical</option>
            <option value="Trauma">Trauma</option>
            <option value="Vehicular Accident">Vehicular Accident</option>
            <option value="Drowning">Drowning</option>
            <option value="Rescue">Rescue</option>
            <option value="Other">Other</option>
          </ReportSelect>
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
            Area Type
          </label>
          <ReportSelect
            value={form.areaType}
            onChange={(e) => setForm(prev => ({ ...prev, areaType: e.target.value }))}
            disabled={readOnly}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-cyan-500 focus:border-transparent"
          >
            <option value="">Select...</option>
            <option value="Urban">Urban</option>
            <option value="Rural">Rural</option>
            <option value="Highway">Highway</option>
            <option value="Coastal">Coastal</option>
                    <option value="Residential">Residential</option>
          <option value="Commercial">Commercial</option>
          <option value="Recreation">Recreation</option>
          <option value="Road">Road</option>
          <option value="Others">Others</option>
        </ReportSelect>
        </div>
      </div>

      {/* Incident Location */}
      <div>
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
          Incident Location <span className="text-red-500">*</span>
        </label>
        <input
          type="text"
          value={form.incidentLocation}
          onChange={(e) => {
            setForm(prev => ({ ...prev, incidentLocation: e.target.value }));
            if (errors.incidentLocation) setErrors(prev => ({ ...prev, incidentLocation: '' }));
          }}
          disabled={readOnly}
          className={`w-full px-3 py-2 border rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-cyan-500 focus:border-transparent ${errors.incidentLocation ? 'border-red-500' : 'border-slate-300 dark:border-slate-600'
            }`}
        />
        {errors.incidentLocation && (
          <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
            <AlertCircle size={14} /> {errors.incidentLocation}
          </p>
        )}
      </div>

      {/* Response Timeline */}
      <div className="bg-cyan-50 dark:bg-cyan-900/20 rounded-lg p-4 border border-cyan-200 dark:border-cyan-800">
        <h4 className="font-medium text-cyan-800 dark:text-cyan-200 mb-3">Response Timeline</h4>
        <div className="grid grid-cols-4 gap-3">
          {[
            { label: 'Time of Call', key: 'timeCall' },
            { label: 'Dispatch', key: 'timeDispatch' },
            { label: 'Arrival at Scene', key: 'timeScene' },
            { label: 'Departure', key: 'timeDeparture' },
            { label: 'Arrival at Facility', key: 'timeFacility' },
            { label: 'Patient Handover', key: 'timeHandover' },
            { label: 'Clear', key: 'timeClear' },
            { label: 'Return to Base', key: 'timeBase' }
          ].map(({ label, key }) => (
            <div key={key}>
              <label className="block text-xs text-cyan-700 dark:text-cyan-300 mb-1">{label}</label>
              <input
                type="time"
                value={(form as any)[key]}
                onChange={(e) => setForm(prev => ({ ...prev, [key]: e.target.value }))}
                disabled={readOnly}
                className="w-full px-2 py-1.5 text-sm border border-cyan-300 dark:border-cyan-700 rounded bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-cyan-500 focus:border-transparent"
              />
            </div>
          ))}
        </div>
      </div>

      {/* Facility Info */}
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
            Receiving Facility Type
          </label>
          <ReportSelect
            value={form.facilityType}
            onChange={(e) => setForm(prev => ({ ...prev, facilityType: e.target.value }))}
            disabled={readOnly}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-cyan-500 focus:border-transparent"
          >
            <option value="">Select...</option>
            <option value="Hospital">Hospital</option>
            <option value="Clinic">Clinic</option>
            <option value="Health Center">Health Center</option>
            <option value="None">None (On-site treatment)</option>
                    <option value="Home">Home</option>
          <option value="Terminal">Terminal</option>
          <option value="Institution">Institution</option>
        </ReportSelect>
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
            Facility Name
          </label>
          <input
            type="text"
            value={form.facilityName}
            onChange={(e) => setForm(prev => ({ ...prev, facilityName: e.target.value }))}
            disabled={readOnly}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-cyan-500 focus:border-transparent"
            placeholder="Name of hospital/clinic..."
          />
        </div>
      </div>

      {/* Patients Section - Editable */}
      <div className="bg-cyan-50 dark:bg-cyan-900/20 rounded-lg p-4 border border-cyan-200 dark:border-cyan-800">
        <div className="flex items-center justify-between mb-3">
          <h4 className="font-medium text-cyan-800 dark:text-cyan-200">
            Patient Details ({form.patients.length} patient{form.patients.length !== 1 ? 's' : ''})
          </h4>
          {!readOnly && (
            <button
              type="button"
              onClick={() => setForm(prev => ({
                ...prev,
                patients: [...prev.patients, createEmptyMdrrmoPatient()],
                patientsConfirmedZero: false,
                legacyPatientsCount: null,
              }))}
              className="px-3 py-1 text-sm bg-cyan-600 hover:bg-cyan-700 text-white rounded-lg flex items-center gap-1"
            >
              <Plus size={14} /> Add Patient
            </button>
          )}
        </div>

        {form.patients.length === 0 ? (
          <div className="space-y-3 py-3 text-center">
            <p className="text-slate-500 dark:text-slate-400 text-sm">
              {form.legacyPatientsCount !== null
                ? `Legacy report recorded ${form.legacyPatientsCount} patient${form.legacyPatientsCount !== 1 ? 's' : ''} without individual patient cards.`
                : 'No patient cards added yet. Click "Add Patient" to record patient details.'}
            </p>
            <label className="inline-flex items-center gap-2 rounded-lg border border-cyan-200 bg-white px-3 py-2 text-left text-sm text-slate-700 dark:border-cyan-800 dark:bg-slate-800 dark:text-slate-200">
              <input
                type="checkbox"
                checked={form.patientsConfirmedZero}
                disabled={readOnly}
                onChange={(e) => setForm(prev => ({
                  ...prev,
                  patientsConfirmedZero: e.target.checked,
                  legacyPatientsCount: e.target.checked ? null : prev.legacyPatientsCount,
                }))}
              />
              <span>Confirmed zero (0) patients on scene</span>
            </label>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Leave unchecked if the patient count is unknown (exports as Not recorded instead of 0).
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {form.patients.map((patient, index) => (
              <MdrrmoPatientCard
                key={patient.id}
                patient={patient}
                index={index}
                onUpdate={(field, value) => {
                  setForm(prev => ({
                    ...prev,
                    patients: prev.patients.map((p, i) => i === index ? { ...p, [field]: value } : p)
                  }));
                }}
                onUpdateVitals={(field, value) => {
                  setForm(prev => ({
                    ...prev,
                    patients: prev.patients.map((p, i) => i === index ? { ...p, vitals: { ...p.vitals, [field]: value } } : p)
                  }));
                }}
                onRemove={() => {
                  setForm(prev => ({
                    ...prev,
                    patients: prev.patients.filter((_, i) => i !== index)
                  }));
                }}
                canRemove={!readOnly && form.patients.length > 0}
                readOnly={readOnly}
              />
            ))}
          </div>
        )}
      </div>

      {/* Narrative */}
      <div>
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
          Incident Narrative
        </label>
        <textarea
          value={form.narrative}
          onChange={(e) => setForm(prev => ({ ...prev, narrative: e.target.value }))}
          disabled={readOnly}
          rows={4}
          className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-cyan-500 focus:border-transparent"
          placeholder="Detailed narrative of the emergency response..."
        />
      </div>
    </div>
  );
}

// ============================================
// MDRRMO PATIENT CARD COMPONENT (Editable)
// ============================================
function MdrrmoPatientCard({ patient, index, onUpdate, onUpdateVitals, onRemove, canRemove, readOnly }: {
  patient: MdrrmoPatientEntry;
  index: number;
  onUpdate: (field: keyof MdrrmoPatientEntry, value: string) => void;
  onUpdateVitals: (field: keyof MdrrmoPatientEntry['vitals'], value: string) => void;
  onRemove: () => void;
  canRemove: boolean;
  readOnly?: boolean;
}) {
  const [expanded, setExpanded] = useState(true);

  const inputClass = "w-full px-2 py-1.5 text-sm border border-slate-300 dark:border-slate-600 rounded bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-1 focus:ring-cyan-500";
  const selectClass = "w-full px-2 py-1.5 text-sm border border-slate-300 dark:border-slate-600 rounded bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-1 focus:ring-cyan-500";
  const labelClass = "block text-xs text-slate-600 dark:text-slate-400 mb-1";

  return (
    <div className="bg-white dark:bg-slate-800 rounded-lg border border-cyan-300 dark:border-cyan-700 overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2 bg-cyan-100 dark:bg-cyan-900/40 border-b border-cyan-200 dark:border-cyan-700">
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="flex items-center gap-2 text-cyan-800 dark:text-cyan-200 font-medium"
        >
          <ChevronRight size={16} className={`transform transition-transform ${expanded ? 'rotate-90' : ''}`} aria-hidden="true" />
          Patient {index + 1}: {patient.name || '(No name)'}
        </button>
        {canRemove && (
          <button
            type="button"
            onClick={onRemove}
            className="p-1 text-red-500 hover:bg-red-100 dark:hover:bg-red-900/30 rounded"
          >
            <Trash2 size={16} />
          </button>
        )}
      </div>

      {expanded && (
        <div className="p-4 space-y-4">
          {/* Basic Info */}
          <div>
            <h6 className="text-xs font-semibold text-cyan-700 dark:text-cyan-300 uppercase mb-2">Basic Information</h6>
            <div className="grid grid-cols-5 gap-2">
              <div>
                <label className={labelClass}>Name</label>
                <input type="text" value={patient.name} onChange={(e) => onUpdate('name', e.target.value)} disabled={readOnly} className={inputClass} placeholder="Patient name" />
              </div>
              <div>
                <label className={labelClass}>Age</label>
                <input type="text" value={patient.age} onChange={(e) => onUpdate('age', e.target.value)} disabled={readOnly} className={inputClass} placeholder="Age" />
              </div>
              <div>
                <label className={labelClass}>Sex</label>
                <ReportSelect value={patient.sex} onChange={(e) => onUpdate('sex', e.target.value)} disabled={readOnly} className={selectClass}>
                  <option value="">Select...</option>
                  <option value="M">Male</option>
                  <option value="F">Female</option>
                </ReportSelect>
              </div>
              <div className="col-span-2">
                <label className={labelClass}>Address</label>
                <input type="text" value={patient.address} onChange={(e) => onUpdate('address', e.target.value)} disabled={readOnly} className={inputClass} placeholder="Address" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 mt-2">
              <div>
                <label className={labelClass}>Next of Kin</label>
                <input type="text" value={patient.nextOfKin} onChange={(e) => onUpdate('nextOfKin', e.target.value)} disabled={readOnly} className={inputClass} placeholder="Next of kin" />
              </div>
              <div>
                <label className={labelClass}>Chief Complaint / MOI</label>
                <ReportSelect
                  value={patient.chiefComplaint}
                  onChange={(e) => onUpdate('chiefComplaint', e.target.value)}
                  disabled={readOnly}
                  className={selectClass}
                >
                  <option value="">Select...</option>
                  <option value="Trauma">Trauma</option>
                  <option value="Cardiac">Cardiac</option>
                  <option value="Burns">Burns</option>
                  <option value="Diabetes">Diabetes</option>
                  <option value="OB">OB</option>
                  <option value="Drowning">Drowning</option>
                  <option value="Alcohol">Alcohol</option>
                  <option value="Respiratory">Respiratory</option>
                  <option value="Snake bite">Snake bite</option>
                  <option value="Hypothermia">Hypothermia</option>
                  <option value="Poisoning">Poisoning</option>
                  <option value="Drug OD">Drug OD</option>
                  <option value="Seizure">Seizure</option>
                  <option value="Behavioral">Behavioral</option>
                  <option value="Other Medical">Other Medical</option>
                  <option value="Stroke">Stroke</option>
                </ReportSelect>
              </div>
            </div>
          </div>

          {/* Primary Survey */}
          <div>
            <h6 className="text-xs font-semibold text-cyan-700 dark:text-cyan-300 uppercase mb-2">Primary Survey</h6>
            <div className="grid grid-cols-5 gap-2">
              <div>
                <label className={labelClass}>C-Spine</label>
                <ReportSelect value={patient.cSpine} onChange={(e) => onUpdate('cSpine', e.target.value)} disabled={readOnly} className={selectClass}>
                  <option value="">Select...</option>
                  <option value="Not Indicated">Not Indicated</option>
                  <option value="Indicated">Indicated</option>
                  <option value="Applied">Applied</option>
                          <option value="Suspected">Suspected</option>
        </ReportSelect>
              </div>
              <div>
                <label className={labelClass}>Airway</label>
                <ReportSelect value={patient.airway} onChange={(e) => onUpdate('airway', e.target.value)} disabled={readOnly} className={selectClass}>
                  <option value="">Select...</option>
                  <option value="Clear">Clear</option>
                  <option value="Obstructed">Obstructed</option>
                  <option value="Partial">Partial</option>
                          <option value="Partially Obstructed">Partially Obstructed</option>
        </ReportSelect>
              </div>
              <div>
                <label className={labelClass}>Breathing</label>
                <ReportSelect value={patient.breathing} onChange={(e) => onUpdate('breathing', e.target.value)} disabled={readOnly} className={selectClass}>
                  <option value="">Select...</option>
                  <option value="Normal">Normal</option>
                  <option value="Labored">Labored</option>
                  <option value="Shallow">Shallow</option>
                  <option value="Absent">Absent</option>
                          <option value="Fast">Fast</option>
          <option value="Slow">Slow</option>
        </ReportSelect>
              </div>
              <div>
                <label className={labelClass}>Pulse</label>
                <ReportSelect value={patient.pulse} onChange={(e) => onUpdate('pulse', e.target.value)} disabled={readOnly} className={selectClass}>
                  <option value="">Select...</option>
                  <option value="Present">Present</option>
                  <option value="Absent">Absent</option>
                  <option value="Weak">Weak</option>
                  <option value="Strong">Strong</option>
                          <option value="Hemorrhage">Hemorrhage</option>
        </ReportSelect>
              </div>
              <div>
                <label className={labelClass}>Skin</label>
                <ReportSelect value={patient.skin} onChange={(e) => onUpdate('skin', e.target.value)} disabled={readOnly} className={selectClass}>
                  <option value="">Select...</option>
                  <option value="Normal">Normal</option>
                  <option value="Pale">Pale</option>
                  <option value="Cyanotic">Cyanotic</option>
                  <option value="Flushed">Flushed</option>
                  <option value="Diaphoretic">Diaphoretic</option>
                          <option value="Cyanosed">Cyanosed</option>
        </ReportSelect>
              </div>
            </div>
            <div className="grid grid-cols-4 gap-2 mt-2">
              <div>
                <label className={labelClass}>LOC</label>
                <ReportSelect value={patient.loc} onChange={(e) => onUpdate('loc', e.target.value)} disabled={readOnly} className={selectClass}>
                  <option value="">Select...</option>
                  <option value="Yes">Yes</option>
                  <option value="No">No</option>
                </ReportSelect>
              </div>
              <div>
                <label className={labelClass}>Consciousness</label>
                <ReportSelect value={patient.consciousness} onChange={(e) => onUpdate('consciousness', e.target.value)} disabled={readOnly} className={selectClass}>
                  <option value="">Select...</option>
                  <option value="Alert">Alert</option>
                  <option value="Verbal">Verbal</option>
                  <option value="Pain">Pain</option>
                  <option value="Unresponsive">Unresponsive</option>
                          <option value="Verbal Response">Verbal Response</option>
          <option value="Painful Stimuli">Painful Stimuli</option>
        </ReportSelect>
              </div>
              <div>
                <label className={labelClass}>Cap Refill</label>
                <ReportSelect value={patient.capRefill} onChange={(e) => onUpdate('capRefill', e.target.value)} disabled={readOnly} className={selectClass}>
                  <option value="">Select...</option>
                  <option value="&lt; 2 Seconds">&lt; 2 Seconds</option>
                  <option value="&gt; 2 Seconds">&gt; 2 Seconds</option>
                </ReportSelect>
              </div>
            </div>
          </div>

          {/* SAMPLE History */}
          <div>
            <h6 className="text-xs font-semibold text-cyan-700 dark:text-cyan-300 uppercase mb-2">SAMPLE History</h6>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className={labelClass}>Signs/Symptoms</label>
                <input type="text" value={patient.signs} onChange={(e) => onUpdate('signs', e.target.value)} disabled={readOnly} className={inputClass} placeholder="Signs/Symptoms" />
              </div>
              <div>
                <label className={labelClass}>Allergies</label>
                <input type="text" value={patient.allergies} onChange={(e) => onUpdate('allergies', e.target.value)} disabled={readOnly} className={inputClass} placeholder="Allergies" />
              </div>
              <div>
                <label className={labelClass}>Medications</label>
                <input type="text" value={patient.medications} onChange={(e) => onUpdate('medications', e.target.value)} disabled={readOnly} className={inputClass} placeholder="Medications" />
              </div>
              <div>
                <label className={labelClass}>Past History</label>
                <input type="text" value={patient.history} onChange={(e) => onUpdate('history', e.target.value)} disabled={readOnly} className={inputClass} placeholder="Past medical history" />
              </div>
              <div>
                <label className={labelClass}>Last Oral Intake</label>
                <input type="text" value={patient.oral} onChange={(e) => onUpdate('oral', e.target.value)} disabled={readOnly} className={inputClass} placeholder="Last oral intake" />
              </div>
              <div>
                <label className={labelClass}>Events Leading</label>
                <input type="text" value={patient.events} onChange={(e) => onUpdate('events', e.target.value)} disabled={readOnly} className={inputClass} placeholder="Events leading to incident" />
              </div>
            </div>
          </div>

          {/* Vital Signs */}
          <div>
            <h6 className="text-xs font-semibold text-cyan-700 dark:text-cyan-300 uppercase mb-2">Vital Signs</h6>
            <div className="grid grid-cols-5 gap-2">
              <div>
                <label className={labelClass}>BP</label>
                <input type="text" value={patient.vitals.bp} onChange={(e) => onUpdateVitals('bp', e.target.value)} disabled={readOnly} className={inputClass} placeholder="120/80" />
              </div>
              <div>
                <label className={labelClass}>Pulse Rate</label>
                <input type="text" value={patient.vitals.pulseRate} onChange={(e) => onUpdateVitals('pulseRate', e.target.value)} disabled={readOnly} className={inputClass} placeholder="bpm" />
              </div>
              <div>
                <label className={labelClass}>Resp Rate</label>
                <input type="text" value={patient.vitals.respRate} onChange={(e) => onUpdateVitals('respRate', e.target.value)} disabled={readOnly} className={inputClass} placeholder="/min" />
              </div>
              <div>
                <label className={labelClass}>Temp</label>
                <input type="text" value={patient.vitals.temp} onChange={(e) => onUpdateVitals('temp', e.target.value)} disabled={readOnly} className={inputClass} placeholder="°C" />
              </div>
              <div>
                <label className={labelClass}>SpO2</label>
                <input type="text" value={patient.vitals.spo2} onChange={(e) => onUpdateVitals('spo2', e.target.value)} disabled={readOnly} className={inputClass} placeholder="%" />
              </div>
            </div>
            <div className="grid grid-cols-4 gap-2 mt-2">
              <div>
                <label className={labelClass}>Pain (0-10)</label>
                <input type="text" value={patient.vitals.pain} onChange={(e) => onUpdateVitals('pain', e.target.value)} disabled={readOnly} className={inputClass} placeholder="0-10" />
              </div>
              <div>
                <label className={labelClass}>Glucose</label>
                <input type="text" value={patient.vitals.glucose} onChange={(e) => onUpdateVitals('glucose', e.target.value)} disabled={readOnly} className={inputClass} placeholder="mg/dL" />
              </div>
              <div>
                <label className={labelClass}>Cap Refill</label>
                <input type="text" value={patient.vitals.capVital} onChange={(e) => onUpdateVitals('capVital', e.target.value)} disabled={readOnly} className={inputClass} placeholder="seconds" />
              </div>
              <div>
                <label className={labelClass}>Obs Time</label>
                <input type="text" value={patient.vitals.obsTime} onChange={(e) => onUpdateVitals('obsTime', e.target.value)} disabled={readOnly} className={inputClass} placeholder="HH:MM" />
              </div>
            </div>
          </div>

          {/* GCS */}
          <div>
            <h6 className="text-xs font-semibold text-cyan-700 dark:text-cyan-300 uppercase mb-2">Glasgow Coma Scale (GCS)</h6>
            <div className="grid grid-cols-4 gap-2">
              <div>
                <label className={labelClass}>Eye (1-4)</label>
                <input type="text" value={patient.gcsEye} onChange={(e) => onUpdate('gcsEye', e.target.value)} disabled={readOnly} className={inputClass} placeholder="1-4" />
              </div>
              <div>
                <label className={labelClass}>Verbal (1-5)</label>
                <input type="text" value={patient.gcsVerbal} onChange={(e) => onUpdate('gcsVerbal', e.target.value)} disabled={readOnly} className={inputClass} placeholder="1-5" />
              </div>
              <div>
                <label className={labelClass}>Motor (1-6)</label>
                <input type="text" value={patient.gcsMotor} onChange={(e) => onUpdate('gcsMotor', e.target.value)} disabled={readOnly} className={inputClass} placeholder="1-6" />
              </div>
              <div>
                <label className={labelClass}>Total (3-15)</label>
                <input type="text" value={patient.gcsTotal} onChange={(e) => onUpdate('gcsTotal', e.target.value)} disabled={readOnly} className={inputClass} placeholder="3-15" />
              </div>
            </div>
          </div>

          {/* Management */}
          <div>
            <h6 className="text-xs font-semibold text-cyan-700 dark:text-cyan-300 uppercase mb-2">Management</h6>
            <div className="grid grid-cols-5 gap-2">
              <div>
                <label className={labelClass}>Airway Mgmt</label>
                <ReportSelect value={patient.manageAirway} onChange={(e) => onUpdate('manageAirway', e.target.value)} disabled={readOnly} className={selectClass}>
                  <option value="">Select...</option>
                  <option value="None">None</option>
                  <option value="Suction">Suction</option>
                  <option value="OPA">OPA</option>
                  <option value="NPA">NPA</option>
                  <option value="BVM">BVM</option>
                  <option value="Intubation">Intubation</option>
                          <option value="Open Airway">Open Airway</option>
          <option value="Nasal Cannula">Nasal Cannula</option>
          <option value="Face Mask">Face Mask</option>
          <option value="NRB Mask">NRB Mask</option>
          <option value="Airway Adjuncts">Airway Adjuncts</option>
        </ReportSelect>
              </div>
              <div>
                <label className={labelClass}>Circulation</label>
                <ReportSelect value={patient.manageCirc} onChange={(e) => onUpdate('manageCirc', e.target.value)} disabled={readOnly} className={selectClass}>
                  <option value="">Select...</option>
                  <option value="None">None</option>
                  <option value="IV Access">IV Access</option>
                  <option value="CPR">CPR</option>
                  <option value="AED">AED</option>
                          <option value="Compression">Compression</option>
          <option value="Bleeding Control">Bleeding Control</option>
          <option value="Defibrillation">Defibrillation</option>
        </ReportSelect>
              </div>
              <div>
                <label className={labelClass}>Wound Care</label>
                <ReportSelect value={patient.manageWound} onChange={(e) => onUpdate('manageWound', e.target.value)} disabled={readOnly} className={selectClass}>
                  <option value="">Select...</option>
                  <option value="None">None</option>
                  <option value="Bandage">Bandage</option>
                  <option value="Pressure">Pressure</option>
                  <option value="Tourniquet">Tourniquet</option>
                          <option value="Cleaning &amp; Disinfecting">Cleaning &amp; Disinfecting</option>
          <option value="Dressing &amp; Bandaging">Dressing &amp; Bandaging</option>
          <option value="Compression">Compression</option>
        </ReportSelect>
              </div>
              <div>
                <label className={labelClass}>Immobilization</label>
                <ReportSelect value={patient.manageImmob} onChange={(e) => onUpdate('manageImmob', e.target.value)} disabled={readOnly} className={selectClass}>
                  <option value="">Select...</option>
                  <option value="None">None</option>
                  <option value="C-Collar">C-Collar</option>
                  <option value="Splint">Splint</option>
                  <option value="Backboard">Backboard</option>
                  <option value="KED">KED</option>
                          <option value="C-Spine Control">C-Spine Control</option>
          <option value="Spineboard">Spineboard</option>
          <option value="Splints">Splints</option>
        </ReportSelect>
              </div>
              <div>
                <label className={labelClass}>Other</label>
                <ReportSelect value={patient.manageOther} onChange={(e) => onUpdate('manageOther', e.target.value)} disabled={readOnly} className={selectClass}>
                  <option value="">Select...</option>
                  <option value="None">None</option>
                  <option value="O2 Therapy">O2 Therapy</option>
                  <option value="Medication">Medication</option>
                  <option value="Monitoring">Monitoring</option>
                          <option value="Positioning">Positioning</option>
          <option value="Cold/Warm Compress">Cold/Warm Compress</option>
        </ReportSelect>
              </div>
            </div>
          </div>

          {/* Injury Details */}
          <div>
            <h6 className="text-xs font-semibold text-cyan-700 dark:text-cyan-300 uppercase mb-2">Injury Details</h6>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className={labelClass}>Injury Type</label>
                <input type="text" value={patient.injuryType} onChange={(e) => onUpdate('injuryType', e.target.value)} disabled={readOnly} className={inputClass} placeholder="Type of injury" />
              </div>
              <div>
                <label className={labelClass}>Affected Body Parts</label>
                <input type="text" value={patient.affectedBodyParts} onChange={(e) => onUpdate('affectedBodyParts', e.target.value)} disabled={readOnly} className={inputClass} placeholder="Body parts affected" />
              </div>
            </div>
            <div className="mt-2">
              <label className={labelClass}>Interventions Performed</label>
              <input type="text" value={patient.interventions} onChange={(e) => onUpdate('interventions', e.target.value)} disabled={readOnly} className={inputClass} placeholder="CPR, Oxygen Administration, Wound Care, etc." />
            </div>
            <div className="mt-2">
              <label className={labelClass}>Patient Narrative</label>
              <textarea
                value={patient.patientNarrative}
                onChange={(e) => onUpdate('patientNarrative', e.target.value)}
                disabled={readOnly}
                rows={2}
                className="w-full px-2 py-1.5 text-sm border border-slate-300 dark:border-slate-600 rounded bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-1 focus:ring-cyan-500"
                placeholder="Additional notes about this patient..."
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================
// MDRRMO DISASTER FORM COMPONENT (matches MdrrmoDisasterReportFormActivity.java)
// ============================================
function MdrrmoDisasterForm({ form, setForm, errors, setErrors, readOnly, onDisasterTypeChange }: {
  form: MdrrmoDisasterFormData;
  setForm: React.Dispatch<React.SetStateAction<MdrrmoDisasterFormData>>;
  errors: ValidationErrors;
  setErrors: React.Dispatch<React.SetStateAction<ValidationErrors>>;
  readOnly?: boolean;
  onDisasterTypeChange?: (value: string) => void;
}) {
  return (
    <div className="space-y-4">
      {/* Disaster Information */}
      <div className="bg-cyan-50 dark:bg-cyan-900/20 rounded-lg p-4 border border-cyan-200 dark:border-cyan-800">
        <h4 className="font-medium text-cyan-800 dark:text-cyan-200 mb-3">Disaster Information</h4>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
              Disaster Type <span className="text-red-500">*</span>
            </label>
            <ReportSelect
              value={form.disasterType}
              disabled={readOnly}
              onChange={(e) => {
                setForm(prev => ({ ...prev, disasterType: e.target.value }));
                if (errors.disasterType) setErrors(prev => ({ ...prev, disasterType: '' }));
                onDisasterTypeChange?.(e.target.value);
              }}
              className={`w-full px-3 py-2 border rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-cyan-500 focus:border-transparent ${errors.disasterType ? 'border-red-500' : 'border-slate-300 dark:border-slate-600'
                }`}
            >
              <option value="">Select...</option>
              <option value="Flood">Flood</option>
              <option value="Typhoon">Typhoon</option>
              <option value="Earthquake">Earthquake</option>
              <option value="Landslide">Landslide</option>
              <option value="Fire">Fire</option>
              <option value="Tsunami">Tsunami</option>
              <option value="Drought">Drought</option>
              <option value="Other">Other</option>
                      <option value="Flooding">Flooding</option>
          <option value="Storm Surge">Storm Surge</option>
          <option value="Volcanic Activity">Volcanic Activity</option>
          <option value="Building Collapse">Building Collapse</option>
          <option value="Hazmat/Chemical Spill">Hazmat/Chemical Spill</option>
        </ReportSelect>
            {errors.disasterType && (
              <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
                <AlertCircle size={14} /> {errors.disasterType}
              </p>
            )}
          </div>
          {form.disasterType === 'Other' && (
            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                Specify Disaster Type <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={form.disasterTypeOther}
                disabled={readOnly}
                onChange={(e) => {
                  setForm(prev => ({ ...prev, disasterTypeOther: e.target.value }));
                  if (errors.disasterTypeOther) setErrors(prev => ({ ...prev, disasterTypeOther: '' }));
                }}
                className={`w-full px-3 py-2 border rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-cyan-500 focus:border-transparent ${errors.disasterTypeOther ? 'border-red-500' : 'border-slate-300 dark:border-slate-600'
                  }`}
                placeholder="Specify other disaster type..."
              />
              {errors.disasterTypeOther && (
                <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
                  <AlertCircle size={14} /> {errors.disasterTypeOther}
                </p>
              )}
            </div>
          )}
        </div>
        <div className="mt-4">
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
            Affected Area / Barangay(s) <span className="text-red-500">*</span>
          </label>
          <textarea
            value={form.affectedArea}
            disabled={readOnly}
            onChange={(e) => {
              setForm(prev => ({ ...prev, affectedArea: e.target.value }));
              if (errors.affectedArea) setErrors(prev => ({ ...prev, affectedArea: '' }));
            }}
            rows={2}
            className={`w-full px-3 py-2 border rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-cyan-500 focus:border-transparent ${errors.affectedArea ? 'border-red-500' : 'border-slate-300 dark:border-slate-600'
              }`}
            placeholder="List affected areas, barangays, or sitios..."
          />
          {errors.affectedArea && (
            <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
              <AlertCircle size={14} /> {errors.affectedArea}
            </p>
          )}
        </div>
      </div>

      {/* Casualties */}
      <div className="bg-red-50 dark:bg-red-900/20 rounded-lg p-4 border border-red-200 dark:border-red-800">
        <h4 className="font-medium text-red-800 dark:text-red-200 mb-3">Casualties</h4>
        <div className="mb-4">
          <label htmlFor="mdrrmo-casualty-count" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Number of Casualties</label>
          <input id="mdrrmo-casualty-count" type="number" min="0" step="1"
            value={form.casualtiesCount !== null ? form.casualtiesCount : (reportedCasualtyTotal(form.casualtiesCount, form.casualtiesDead, form.casualtiesInjured, form.casualtiesMissing) ?? '')}
            onChange={e => {
              setForm(prev => ({ ...prev, casualtiesCount: countInput(e.target.value), casualtiesCategory: casualtyBand(e.target.value)||prev.casualtiesCategory }));
              if (errors.casualtiesCount) setErrors(prev => ({ ...prev, casualtiesCount: '' }));
            }}
            disabled={readOnly} className={`w-full px-3 py-2 border rounded-lg bg-white dark:bg-slate-700 ${errors.casualtiesCount ? 'border-red-500' : 'border-slate-300 dark:border-slate-600'}`} />
          {errors.casualtiesCount && (
            <p className="mt-1 flex items-center gap-1 text-sm text-red-500">
              <AlertCircle size={14} /> {errors.casualtiesCount}
            </p>
          )}
        </div>
        <label htmlFor="mdrrmo-casualty-band" className="mb-4 block text-sm font-medium text-slate-700 dark:text-slate-300">Casualty count range (optional)
          <ReportSelect id="mdrrmo-casualty-band" value={form.casualtiesCategory} disabled={readOnly} onChange={e=>setForm(prev=>({...prev,casualtiesCategory:e.target.value}))} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white p-2 dark:border-slate-600 dark:bg-slate-700">
            <option value="">Not recorded</option>{casualtyBands.map(band=><option key={band} value={band}>{band==='None'?'None (0)':band}</option>)}
          </ReportSelect><span className="mt-1 block text-xs font-normal text-slate-500">An exact count fills the range. A range alone does not invent an exact count.</span>
        </label>
        <div className="grid grid-cols-3 gap-4 mb-4">
          <div>
            <label className="block text-sm font-medium text-red-700 dark:text-red-300 mb-1">Dead</label>
            <input
              type="number"
              min="0"
              value={form.casualtiesDead ?? ''}
              disabled={readOnly}
              onChange={(e) => setForm(prev => ({ ...prev, casualtiesDead: countInput(e.target.value) }))}
              className="w-full px-3 py-2 border border-red-300 dark:border-red-700 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-red-500 focus:border-transparent text-center"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-orange-700 dark:text-orange-300 mb-1">Injured</label>
            <input
              type="number"
              min="0"
              value={form.casualtiesInjured ?? ''}
              disabled={readOnly}
              onChange={(e) => setForm(prev => ({ ...prev, casualtiesInjured: countInput(e.target.value) }))}
              className="w-full px-3 py-2 border border-orange-300 dark:border-orange-700 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-orange-500 focus:border-transparent text-center"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-blue-700 dark:text-blue-300 mb-1">Missing</label>
            <input
              type="number"
              min="0"
              value={form.casualtiesMissing ?? ''}
              disabled={readOnly}
              onChange={(e) => setForm(prev => ({ ...prev, casualtiesMissing: countInput(e.target.value) }))}
              className="w-full px-3 py-2 border border-blue-300 dark:border-blue-700 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-transparent text-center"
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Families Affected</label>
            <input
              type="number"
              min="0"
              value={form.familiesAffected ?? ''}
              disabled={readOnly}
              onChange={(e) => setForm(prev => ({ ...prev, familiesAffected: countInput(e.target.value) }))}
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-cyan-500 focus:border-transparent"
              placeholder="Number of families"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Individuals Affected</label>
            <input
              type="number"
              min="0"
              value={form.individualsAffected ?? ''}
              disabled={readOnly}
              onChange={(e) => setForm(prev => ({ ...prev, individualsAffected: countInput(e.target.value) }))}
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-cyan-500 focus:border-transparent"
              placeholder="Number of individuals"
            />
          </div>
        </div>
      </div>

      {/* Damage Assessment */}
      <div className="bg-orange-50 dark:bg-orange-900/20 rounded-lg p-4 border border-orange-200 dark:border-orange-800">
        <h4 className="font-medium text-orange-800 dark:text-orange-200 mb-3">Damage Assessment</h4>
        <div className="mb-4">
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Damage Level</label>
          <ReportSelect
            value={form.damageLevel}
            disabled={readOnly}
            onChange={(e) => setForm(prev => ({ ...prev, damageLevel: e.target.value }))}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-orange-500 focus:border-transparent"
          >
            <option value="">Select...</option>
            <option value="Minor">Minor</option>
            <option value="Moderate">Moderate</option>
            <option value="Severe">Severe</option>
            <option value="Catastrophic">Catastrophic</option>
                    <option value="No Damage">No Damage</option>
          <option value="Minor - Slight damage, habitable">Minor - Slight damage, habitable</option>
          <option value="Moderate - Significant damage, partially habitable">Moderate - Significant damage, partially habitable</option>
          <option value="Major - Severe damage, uninhabitable">Major - Severe damage, uninhabitable</option>
          <option value="Total - Complete destruction">Total - Complete destruction</option>
        </ReportSelect>
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Damage Details</label>
          <textarea
            value={form.damageDetails}
            disabled={readOnly}
            onChange={(e) => setForm(prev => ({ ...prev, damageDetails: e.target.value }))}
            rows={3}
            className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-orange-500 focus:border-transparent"
            placeholder="Describe infrastructure, property, or agricultural damage..."
          />
        </div>
      </div>

      {/* Narrative */}
      <div>
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
          Narrative Report <span className="text-red-500">*</span>
        </label>
        <textarea
          value={form.narrative}
          disabled={readOnly}
          onChange={(e) => {
            setForm(prev => ({ ...prev, narrative: e.target.value }));
            if (errors.narrative) setErrors(prev => ({ ...prev, narrative: '' }));
          }}
          rows={4}
          className={`w-full px-3 py-2 border rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white focus:ring-2 focus:ring-cyan-500 focus:border-transparent ${errors.narrative ? 'border-red-500' : 'border-slate-300 dark:border-slate-600'
            }`}
          placeholder="Provide a detailed chronological account of the disaster response..."
        />
        {errors.narrative && (
          <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
            <AlertCircle size={14} /> {errors.narrative}
          </p>
        )}
      </div>
    </div>
  );
}
