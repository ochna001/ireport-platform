export const MDRRMO_AREA_TYPES = ['Urban', 'Rural', 'Highway', 'Coastal', 'Residential', 'Commercial', 'Recreation', 'Road', 'Others'] as const;
export const MDRRMO_FACILITY_TYPES = ['Hospital', 'Clinic', 'Health Center', 'On-site treatment', 'Home', 'Terminal', 'Institution'] as const;
export const MDRRMO_TRANSPORT_OUTCOMES = ['Transported', 'Refused', 'Not transported'] as const;

/** Exact labels present in the supplied tally workbook. */
export const MDRRMO_CLINICAL_LABELS = {
  woundCare: ['BLEEDING CONTROL', 'CLEANING', 'APPLIED ANTISEPTIC', 'DRESSING & BANDAGING'],
  immobilization: ['C-COLLAR', 'SPINE BOARD', 'KED', 'SPLINTS', 'SCOOP STRETCHER'],
  dcap: ['Deformity', 'Contusion', 'Abrasion', 'Puncture', 'Burn', 'Tenderness', 'Laceration', 'Swelling',
    'Fracture', 'Avulsion', 'Dislocation', 'Pain', 'Rashes', 'Numbness'],
  bodyParts: ['Head', 'Face', 'Neck', 'Shoulder', 'Arm', 'Elbow', 'Forearm', 'Wrist', 'Hand', 'Upper Body',
    'Hip', 'Thigh', 'Knee', 'Leg', 'Ankle', 'Foot', 'Shoulder Right', 'Shoulder Left', 'Arm Right', 'Arm Left',
    'Elbow Right', 'Elbow Left', 'Forearm Right', 'Forearm Left', 'Wrist Right', 'Wrist Left', 'Hand Right', 'Hand Left',
    'Upper Body Right', 'Upper Body Left', 'Hip Right', 'Hip Left', 'Thigh Right', 'Thigh Left', 'Knee Right', 'Knee Left',
    'Leg Right', 'Leg Left', 'Ankle Right', 'Ankle Left', 'Foot Right', 'Foot Left',
    'AXIAL BODY PARTS', 'UPPER EXTREMITIES', 'LOWER EXTREMITIES'],
  illness: ['CARDIAC', 'MEDICAL', 'NEUROLOGICAL', 'OBS/GYNAE', 'RESPIRATORY', 'TRAUMA', 'GENERAL'],
  illnessImpression: ['BURNS', 'HYPOTHERMIA', 'POISONING', 'SEIZURES', 'STROKE', 'OTHER MEDICAL'],
} as const;
export const MDRRMO_CLINICAL_DIMENSIONS = Object.keys(MDRRMO_CLINICAL_LABELS) as (keyof typeof MDRRMO_CLINICAL_LABELS)[];
export type MdrrmoClinicalDimension = keyof typeof MDRRMO_CLINICAL_LABELS;
export interface MdrrmoStatisticsGeography {
  province: 'Camarines Norte' | null;
  municipality: string | null;
  barangay: string | null;
}
export interface MdrrmoPatientStatistics {
  ageYears: number | null;
  sex: 'Male' | 'Female' | null;
  residenceGeography?: MdrrmoStatisticsGeography;
  clinical?: Partial<Record<MdrrmoClinicalDimension, string[] | null>>;
}

/** Statistical dimensions from the published report. No names, addresses or clinical narrative. */
export interface MdrrmoReportStatistics {
  timeOfCall: string | null;
  areaType: typeof MDRRMO_AREA_TYPES[number] | null;
  facilityType: typeof MDRRMO_FACILITY_TYPES[number] | null;
  transportOutcome: typeof MDRRMO_TRANSPORT_OUTCOMES[number] | null;
  incidentGeography?: MdrrmoStatisticsGeography;
  patientDemographics: MdrrmoPatientStatistics[] | null;
}
