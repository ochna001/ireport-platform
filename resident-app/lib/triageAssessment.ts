export const TRIAGE_RULES_VERSION = '1.0.0';

export type TriageUrgency = 'U1' | 'U2' | 'U3' | 'U4';
export type EvidenceConfidence = 'low' | 'medium' | 'high';

export interface TriageEvidence {
  trappedPersons?: boolean;
  unconsciousPersons?: boolean;
  confirmedInjury?: boolean;
  multipleInjuredPersons?: boolean;
  estimatedCasualties?: number | null;
  activeFire?: boolean;
  rapidlySpreadingFire?: boolean;
  structuralCollapse?: boolean;
  hazardousMaterial?: boolean;
  activeWeaponThreat?: boolean;
  rapidlyRisingWater?: boolean;
  blockedEmergencyAccess?: boolean;
  significantPropertyDamage?: boolean;
  vulnerablePersonAtRisk?: boolean;
  evidenceSources?: number;
  hasConflictingEvidence?: boolean;
}

export interface TriageAssessment {
  severity: 1 | 2 | 3 | 4 | 5;
  urgency: TriageUrgency;
  evidenceConfidence: EvidenceConfidence;
  dispatchPriority: 1 | 2 | 3 | 4 | 5;
  triggeredRules: string[];
  rulesVersion: string;
}

const positive = (value: boolean | undefined): boolean => value === true;

const casualtyCount = (value: number | null | undefined): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
};

export function calculateSeverity(evidence: TriageEvidence): {
  severity: TriageAssessment['severity'];
  triggeredRules: string[];
} {
  const casualties = casualtyCount(evidence.estimatedCasualties);
  const triggeredRules: string[] = [];

  if (casualties >= 10) triggeredRules.push('mass_casualty_potential');
  if (positive(evidence.trappedPersons)) triggeredRules.push('trapped_person');
  if (positive(evidence.unconsciousPersons)) triggeredRules.push('unconscious_person');
  if (positive(evidence.rapidlySpreadingFire)) triggeredRules.push('rapidly_spreading_fire');
  if (positive(evidence.structuralCollapse)) triggeredRules.push('structural_collapse');
  if (positive(evidence.activeWeaponThreat)) triggeredRules.push('active_weapon_threat');
  if (positive(evidence.hazardousMaterial)) triggeredRules.push('hazardous_material');
  if (positive(evidence.rapidlyRisingWater)) triggeredRules.push('rapidly_rising_water');
  if (casualties >= 2 || positive(evidence.multipleInjuredPersons)) {
    triggeredRules.push('multiple_affected_persons');
  }

  if (casualties >= 10) return { severity: 5, triggeredRules };

  if (
    positive(evidence.trappedPersons) ||
    positive(evidence.unconsciousPersons) ||
    positive(evidence.rapidlySpreadingFire) ||
    positive(evidence.structuralCollapse) ||
    positive(evidence.activeWeaponThreat)
  ) {
    return { severity: 4, triggeredRules };
  }

  if (
    positive(evidence.confirmedInjury) ||
    casualties > 0 ||
    positive(evidence.hazardousMaterial) ||
    positive(evidence.rapidlyRisingWater) ||
    positive(evidence.blockedEmergencyAccess) ||
    positive(evidence.significantPropertyDamage)
  ) {
    if (positive(evidence.hazardousMaterial)) triggeredRules.push('hazardous_material');
    if (positive(evidence.blockedEmergencyAccess)) triggeredRules.push('blocked_emergency_access');
    if (positive(evidence.significantPropertyDamage)) triggeredRules.push('significant_property_damage');
    return { severity: 3, triggeredRules: [...new Set(triggeredRules)] };
  }

  if (positive(evidence.vulnerablePersonAtRisk)) {
    triggeredRules.push('vulnerable_person_at_risk');
    return { severity: 2, triggeredRules };
  }

  return { severity: 1, triggeredRules };
}

export function calculateUrgency(
  evidence: TriageEvidence,
  severity: TriageAssessment['severity'],
): TriageUrgency {
  if (
    positive(evidence.trappedPersons) ||
    positive(evidence.unconsciousPersons) ||
    positive(evidence.activeWeaponThreat) ||
    positive(evidence.rapidlySpreadingFire) ||
    positive(evidence.rapidlyRisingWater)
  ) {
    return 'U1';
  }

  if (severity >= 4 || positive(evidence.hazardousMaterial) || positive(evidence.confirmedInjury)) {
    return 'U2';
  }

  if (severity >= 2 || positive(evidence.blockedEmergencyAccess)) return 'U3';
  return 'U4';
}

export function estimateEvidenceConfidence(evidence: TriageEvidence): EvidenceConfidence {
  if (positive(evidence.hasConflictingEvidence)) return 'low';

  const sourceCount = typeof evidence.evidenceSources === 'number'
    ? Math.max(0, evidence.evidenceSources)
    : 0;

  if (sourceCount >= 3) return 'high';
  if (sourceCount >= 1) return 'medium';
  return 'low';
}

export function buildTriageAssessment(evidence: TriageEvidence): TriageAssessment {
  const { severity, triggeredRules } = calculateSeverity(evidence);
  const urgency = calculateUrgency(evidence, severity);

  return {
    severity,
    urgency,
    evidenceConfidence: estimateEvidenceConfidence(evidence),
    dispatchPriority: urgency === 'U1' ? 5 : urgency === 'U2' ? 4 : severity >= 3 ? 3 : severity >= 2 ? 2 : 1,
    triggeredRules: [...new Set(triggeredRules)],
    rulesVersion: TRIAGE_RULES_VERSION,
  };
}
