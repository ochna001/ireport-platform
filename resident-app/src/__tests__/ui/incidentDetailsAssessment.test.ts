import fs from 'fs';
import path from 'path';

const screenSource = fs.readFileSync(
  path.join(__dirname, '../../../app/incident-details.tsx'),
  'utf8',
);

describe('resident incident details uses the canonical Agent K assessment', () => {
  it('does not fall back to the vision compatibility summary', () => {
    expect(screenSource).not.toContain('incident_ai_reports');
    expect(screenSource).toContain('getIncidentAssessment(incidentId)');
  });

  it('keeps checking while asynchronous Agent K analysis is still pending', () => {
    expect(screenSource).toContain('ASSESSMENT_POLL_INTERVAL_MS = 5_000');
    expect(screenSource).toContain('ASSESSMENT_POLL_MAX_ATTEMPTS = 24');
    expect(screenSource).toContain('assessmentResult?.assessment');
    expect(screenSource).toContain('pollAssessment(attempt + 1)');
  });

  it('renders a concise resident-safe result instead of the full analysis', () => {
    expect(screenSource).toContain("t('details.keyResults')");
    expect(screenSource).toContain('residentQuickCheckDetails');
    expect(screenSource).toContain('buildResidentQuickAssessment(agentKAssessment');
    expect(screenSource).toContain('quickAssessment.summary');
    expect(screenSource).toContain('quickAssessment.question');
    expect(screenSource).toContain('hasStoredIncidentLocation');
    expect(screenSource).toContain('testID="details-quick-assessment"');
    expect(screenSource).not.toContain("title={t('details.uncertaintyReasons')}");
    expect(screenSource).not.toContain("title={t('details.confidenceQuestions')}");
  });
});
