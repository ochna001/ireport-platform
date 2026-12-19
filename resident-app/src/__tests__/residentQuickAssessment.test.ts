import { buildResidentQuickAssessment, getResidentIncidentTypeLabel } from '../../lib/residentReportPresentation';

const assessment = (overrides: Partial<Parameters<typeof buildResidentQuickAssessment>[0]> = {}) => ({
  overview: 'Response priority is undetermined from the supplied evidence; a dispatcher needs to verify the missing details.',
  contextual_findings: [], determined: [], not_determined: [], clarification_questions: [],
  ...overrides,
});

describe('resident quick assessment', () => {
  it.each([
    ['public_safety', 'Possible crime or violence'],
    ['crime', 'Possible crime or violence'],
    ['altercation', 'Possible physical confrontation'],
    ['assault', 'Possible assault'],
    ['theft', 'Possible theft'],
    ['robbery', 'Possible robbery'],
    ['fire_incident', 'Possible fire'],
    ['medical_emergency', 'Possible medical emergency'],
    ['maritime_incident', 'Possible boat or vessel emergency'],
  ])('uses a cautious readable topic for %s', (key, label) => {
    expect(getResidentIncidentTypeLabel(key)).toBe(label);
    expect(label).not.toMatch(/confirmed|guilty|criminal|_/i);
  });

  it.each(['new_contextual_type', 'normal_or_non_emergency', 'unknown', 'none', ''])('does not invent a conclusion from %s', key => {
    expect(getResidentIncidentTypeLabel(key)).toBe('Incident report');
  });

  it.each([
    ['Possible fire', 'Smoke is visible above a roadside building; the source is not clear.'],
    ['Possible crime or violence', 'Two people appear to be grabbing each other; the photo does not establish what happened.'],
    ['Possible boat or vessel emergency', 'A small boat appears overturned with people nearby in the water.'],
  ])('shows the concrete report/photo context before a generic %s label', (topic, scene) => {
    const result = buildResidentQuickAssessment(assessment({
      determined: [`Agent K identifies ${topic.toLowerCase()}.`],
      contextual_findings: [scene],
      clarification_questions: ['Is anyone needing help now?'],
    }));
    expect(result.summary).toBe(scene);
    expect(result.details.join(' ')).not.toMatch(/priority|undetermined|severity|triage/i);
    expect(result.question).toBe('Is anyone needing help now?');
  });

  it('uses a useful overview when no concrete scene was supplied', () => {
    const result = buildResidentQuickAssessment(assessment({
      overview: 'The reporter describes smoke entering the house.',
    }));
    expect(result.summary).toBe('The reporter describes smoke entering the house.');
  });

  it('does not turn ordinary or unclear images into a claim of safety or fakery', () => {
    const result = buildResidentQuickAssessment(assessment({
      overview: 'This is not an active emergency.',
      determined: ['Agent K identifies not an active emergency.', 'This is a fake report.', 'Everyone is safe.'],
      contextual_findings: ['A plastic cup is visible on a table.'],
    }));
    expect(result.summary).toBe('A plastic cup is visible on a table.');
    expect(result.details.join(' ')).not.toMatch(/safe|fake|not an active emergency/);
  });

  it('falls back to an information request when only technical or priority boilerplate exists', () => {
    const result = buildResidentQuickAssessment(assessment({
      determined: ['normal_or_non_emergency', 'SigLIP confidence is 0.8.', 'verification_limited_scene'],
      contextual_findings: ['Photo report with 1 photo and no written description.'],
      clarification_questions: ['What happened, and what help do you need?'],
    }));
    expect(result.summary).toContain('More details are needed');
    expect(result.summary).not.toMatch(/safe|fake|normal|confidence|priority/i);
    expect(result.details).toEqual([]);
    expect(result.question).toBe('What happened, and what help do you need?');
  });

  it('makes a legacy raw topic readable without exposing arbitrary internal values', () => {
    const result = buildResidentQuickAssessment(assessment({
      determined: ['public_safety', 'unsupported_internal_value'],
    }));
    expect(result.summary).toBe('Possible crime or violence');
    expect(result.details).toEqual([]);
  });

  it('retains useful scene timing/location checks even when the incident has a pin', () => {
    const result = buildResidentQuickAssessment(assessment({
      contextual_findings: ['A person appears to be struggling in the water.'],
      not_determined: ['location', 'Whether this is happening now at the reported location', 'water_distress'],
    }), { hasIncidentLocation: true });
    expect(result.details).not.toContain('Still needs checking: Location');
    expect(result.details).toContain('Still needs checking: Whether this is happening now at the reported location');
    expect(result.details).toContain('Still needs checking: Whether anyone needs help in the water');
  });

  it('limits the summary and details, removes repetition, and offers only one useful question', () => {
    const scene = 'Smoke is visible near a building.';
    const result = buildResidentQuickAssessment(assessment({
      overview: scene, contextual_findings: [scene, `${scene} ${'Surroundings are partly obscured. '.repeat(20)}`],
      determined: ['Possible fire', 'Visible hazards noted: Smoke'],
      not_determined: ['people_at_risk', 'current_fire'],
      clarification_questions: ['What is producing the smoke?', 'Is anyone trapped?'],
    }));
    expect(result.summary).toBe(scene);
    expect(result.summary.length).toBeLessThanOrEqual(230);
    expect(result.details.length).toBeLessThanOrEqual(3);
    expect(result.details).not.toContain(scene);
    expect(result.question).toBe('What is producing the smoke?');
  });

  it('uses a Filipino fallback without claiming review is already happening', () => {
    const result = buildResidentQuickAssessment(null, { language: 'tl' });
    expect(result.summary).toContain('Kailangan pa ng detalye');
    expect(result.summary).toContain('Susuriin');
    expect(result.question).toBeNull();
  });

  it('explains internal missing-information fields in Filipino', () => {
    const result = buildResidentQuickAssessment(assessment({ not_determined: ['abnormal_breathing'] }), { language: 'tl' });
    expect(result.details).toContain('Kailangan pang alamin: Kung normal ang paghinga ng tao');
    expect(result.details.join(' ')).not.toContain('_');
  });

  it.each([
    ['public_safety_threat', 'Whether anyone is being threatened or in danger now', 'Kung may tinatakot o nasa panganib ngayon'],
    ['active violence', 'Whether violence is happening now', 'Kung may pananakit o karahasan ngayon'],
    ['severe_bleeding', 'Whether anyone is bleeding heavily', 'Kung may malakas na pagdurugo'],
  ])('explains missing %s screening in English and Filipino', (field, english, filipino) => {
    const input = assessment({ not_determined: [field] });
    expect(buildResidentQuickAssessment(input).details).toContain(`Still needs checking: ${english}`);
    expect(buildResidentQuickAssessment(input, { language: 'tl' }).details).toContain(`Kailangan pang alamin: ${filipino}`);
  });

  it('keeps the current resident warning attributed and ahead of an incidental ordinary photo', () => {
    const warning = 'Resident report: “He is not breathing.”';
    const result = buildResidentQuickAssessment(assessment({
      contextual_findings: [warning, 'Photo 1: A plastic cup is visible on a table.'],
      determined: ['Possible medical emergency'],
    }));
    expect(result.summary).toBe(warning);
    expect(result.summary).toContain('Resident report:');
    expect(result.summary).toContain('“He is not breathing.”');
    expect(result.details).toContain('A plastic cup is visible on a table.');
  });
});
