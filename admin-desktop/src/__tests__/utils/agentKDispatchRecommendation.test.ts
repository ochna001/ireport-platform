import { describe, expect, it } from 'vitest';
import { shouldAskResidentBeforeDispatch } from '../../renderer/pages/IncidentDetail';

describe('Agent K dispatch recommendation gate', () => {
  it('routes unclear low-confidence evidence to resident clarification', () => {
    expect(shouldAskResidentBeforeDispatch({
      accepted: true,
      emergency_state: 'unclear_evidence',
      confidence: 'low',
      missing_information: ['written description'],
      questions_to_improve_confidence: ['What is happening in the photo?'],
      contradictions: [],
    }, null, 0.35)).toBe(true);
  });

  it('keeps confirmed emergencies eligible for dispatch review despite follow-up questions', () => {
    expect(shouldAskResidentBeforeDispatch({
      accepted: true,
      emergency_state: 'confirmed_emergency',
      confidence: 'high',
      missing_information: ['current number of occupants'],
      questions_to_improve_confidence: ['Are people still inside?'],
      contradictions: [],
    }, null, 0.85)).toBe(false);
  });

  it('routes rejected assessments to clarification even without a question', () => {
    expect(shouldAskResidentBeforeDispatch({
      accepted: false,
      emergency_state: 'unclear_evidence',
      confidence: 'low',
      missing_information: [],
      questions_to_improve_confidence: [],
      contradictions: [],
    }, null, 0.35)).toBe(true);
  });
});
