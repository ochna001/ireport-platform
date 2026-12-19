import { describe, expect, it } from 'vitest';
import { buildStoredAgentKAssessmentResponse } from '../../main/agentKStoredAssessment';

describe('buildStoredAgentKAssessmentResponse', () => {
  it('projects the current persisted assessment for PIN Admin fallback', () => {
    const response = buildStoredAgentKAssessmentResponse('incident-1', [
      {
        assessment_version: 1,
        is_current: false,
        evidence: { agent_k_assessment: { overview: 'Old assessment' } },
      },
      {
        assessment_version: 2,
        is_current: true,
        created_at: '2026-08-10T00:00:00Z',
        evidence: {
          agent_k_assessment: {
            accepted: true,
            overview: 'The image is unverified and needs clarification.',
            likely_incident_type: 'unknown',
            emergency_state: 'unclear_evidence',
            severity: 0,
            urgency: 'unknown',
            confidence: 'low',
            reasoning: [{ conclusion: 'Unverified media', evidence: [], explanation: 'Context is missing.' }],
            recommended_admin_actions: ['Contact the reporter.'],
            verification_flags: [{ code: 'unverified', message: 'Verify the source.', evidence: [] }],
          },
          agent_k_photo_observations: [{
            media_id: 'media-0',
            accepted: true,
            image_quality: 'clear',
            grounded_description: 'A close-up image.',
            incident_type_signals: [{ incident_type: 'medical_emergency', confidence: 0.7 }],
          }],
        },
      },
    ]);

    expect(response.assessments).toHaveLength(2);
    expect(response.views.admin?.version).toBe(2);
    expect(response.views.admin?.likely_incident_type).toBe('unknown');
    expect(response.views.admin?.reasoning[0].conclusion).toBe('Unverified media');
    expect(response.views.admin?.recommended_admin_actions).toEqual(['Contact the reporter.']);
    expect(response.views.admin?.photo_findings[0].grounded_description).toBe('A close-up image.');
  });
});
