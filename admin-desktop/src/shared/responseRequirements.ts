export interface ResponseRequirements {
  rules_version: string;
  input_snapshot_hash: string;
  created_at: string;
  priority: 'immediate_review' | 'urgent_review' | 'review_needed' | 'routine_review' | 'undetermined';
  assessment_state: 'provisional' | 'sufficient_for_suggestion';
  requires_prompt_review: boolean;
  facts: { fact_id: string; field: string; value: string; source_id: string; quote: string; subject: string; extraction: string; provenance?: 'resident_reported' | 'candidate_observation' }[];
  matched_rules: { rule_id: string; explanation: string; fact_ids: string[]; references: string[] }[];
  capabilities: { capability: string; rule_ids: string[]; quantity: number | null }[];
  missing_information: string[];
  next_questions: string[];
  verification_flags: string[];
  advisory_only: boolean;
}

export function isResidentReportedFact(fact: ResponseRequirements['facts'][number]): boolean {
  return fact.provenance !== 'candidate_observation' && !/^(photo|video|vision|image):/i.test(fact.source_id);
}

export const PROVISIONAL_MEDIA_RULE_IDS = [
  'AK-FIRE-04',
  'AK-CRASH-02',
  'AK-FLOOD-02',
  'AK-GEO-02',
  'AK-UTILITY-02',
  'AK-VESSEL-02',
  'AK-MED-03',
] as const;

export function getProvisionalMediaRule(assessment?: ResponseRequirements | null) {
  if (assessment?.priority !== 'review_needed') return undefined;
  return assessment.matched_rules.find(rule =>
    (PROVISIONAL_MEDIA_RULE_IDS as readonly string[]).includes(rule.rule_id));
}

export function isProvisionalMediaHazard(assessment?: ResponseRequirements | null): boolean {
  return Boolean(getProvisionalMediaRule(assessment));
}

export function isProvisionalStructureFire(assessment?: ResponseRequirements | null): boolean {
  return assessment?.priority === 'review_needed' && assessment.matched_rules.some(rule => rule.rule_id === 'AK-FIRE-04');
}
