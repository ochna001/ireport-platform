import { describe, expect, it } from 'vitest';
import { mergeAgentKPipelineReport } from '../../renderer/utils/agentKPipelineDisplay';

describe('mergeAgentKPipelineReport', () => {
  it('uses the full v2 assessment when the compatibility report is thin', () => {
    const result = mergeAgentKPipelineReport(
      {
        incident_id: 'incident-1',
        status: 'completed',
        severity: 1,
        summary: 'The submitted photo does not show a clear emergency.',
        hazards: [],
        model_metadata: {
          source: 'agent-k-v2',
          vlm_model: 'unknown',
        },
        raw_vlm_output: {
          source: 'agent-k-v2',
          incident_type: 'normal_or_non_emergency',
        },
      },
      {
        assessments: [
          {
            is_current: true,
            assessment: {
              accepted: false,
              likely_incident_type: 'unknown',
              overview: 'The photo appears to show a screen recording of a video.',
              emergency_state: 'unclear_evidence',
              confidence: 'low',
              provider: {
                provider: 'mimo',
                model: 'mimo-v2.5-free',
                latency_ms: 33056,
                retry_count: 0,
                notes: [],
              },
            },
            photo_observations: [
              {
                provider: {
                  provider: 'gemini',
                  model: 'gemini-3.1-flash-lite',
                  retry_count: 2,
                },
                provider_provenance: [
                  { provider: 'siglip2_mlp', model: 'siglip2-local' },
                ],
              },
            ],
          },
        ],
        views: {
          admin: {
            accepted: false,
            likely_incident_type: null,
            overview: 'The photo appears to show a screen recording of a video.',
            emergency_state: 'unclear_evidence',
            confidence: 'low',
            visible_hazards: ['Bright orange light suggesting possible fire.'],
            reasoning: [
              {
                conclusion: 'The media is unverified.',
                explanation: 'The scene cannot be confirmed as a current local emergency.',
              },
            ],
            source: 'agent-k-v2',
          },
        },
      },
    );

    expect(result.report.model_metadata.vlm_provider).toBe('mimo');
    expect(result.report.model_metadata.vlm_model).toBe('mimo-v2.5-free');
    expect(result.report.model_metadata.vision_model).toBe('siglip2-local');
    expect(result.report.model_metadata.vision_provider).toBe('gemini');
    expect(result.report.model_metadata.vision_provider_model).toBe('gemini-3.1-flash-lite');
    expect(result.report.raw_vlm_output.incident_type).toBe('unknown');
    expect(result.report.raw_vlm_output.image_description).toContain('screen recording');
    expect(result.report.raw_vlm_output.visual_confirmation).toEqual([
      'Bright orange light suggesting possible fire.',
    ]);
    expect(result.report.raw_vlm_output.agency_reasoning).toContain('unverified');
    expect(result.report.model_metadata.emergency_state).toBe('unclear_evidence');
  });

  it('leaves a legacy report unchanged when no v2 assessment exists', () => {
    const report = { incident_id: 'incident-1', summary: 'Legacy result' };
    const result = mergeAgentKPipelineReport(report, null);

    expect(result.report).toEqual(report);
    expect(result.admin).toBeNull();
  });
});
