import {
  buildTriageAssessment,
  calculateSeverity,
  calculateUrgency,
  estimateEvidenceConfidence,
} from '../../lib/triageAssessment';

describe('deterministic triage assessment', () => {
  it('raises severity for a trapped person regardless of image confidence', () => {
    const result = buildTriageAssessment({
      trappedPersons: true,
      evidenceSources: 1,
    });

    expect(result.severity).toBe(4);
    expect(result.urgency).toBe('U1');
    expect(result.evidenceConfidence).toBe('medium');
    expect(result.triggeredRules).toContain('trapped_person');
  });

  it('uses mass-casualty evidence as the highest severity floor', () => {
    const result = calculateSeverity({ estimatedCasualties: 12 });

    expect(result.severity).toBe(5);
    expect(result.triggeredRules).toContain('mass_casualty_potential');
  });

  it('keeps an unclear minor report low priority', () => {
    const result = buildTriageAssessment({ evidenceSources: 0 });

    expect(result.severity).toBe(1);
    expect(result.urgency).toBe('U4');
    expect(result.dispatchPriority).toBe(1);
    expect(result.evidenceConfidence).toBe('low');
  });

  it('does not let confidence lower an explicit urgency floor', () => {
    const urgency = calculateUrgency({ rapidlySpreadingFire: true }, 4);

    expect(urgency).toBe('U1');
  });

  it('marks conflicting sources as low confidence', () => {
    expect(estimateEvidenceConfidence({
      evidenceSources: 4,
      hasConflictingEvidence: true,
    })).toBe('low');
  });
});
