import { isValidReportDescription, reportValidationMessage } from '../../lib/inputValidation';
import { missingSubmissionFactKeys, normalizeReporterDetails } from '../../lib/agentKV2Controller';
import type { ResidentFact } from '../../lib/agentKV2Client';

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));

const fact = (key: string, value: string): ResidentFact => ({ key, value, source_type: 'resident', source_id: 'test', confirmation_state: 'resident_confirmed' });

it.each(['may sunog', '  may sunog  ', ' '.repeat(20), 'a'.repeat(4001)])('rejects an unsendable description', value => {
  expect(isValidReportDescription(value)).toBe(false);
  expect(missingSubmissionFactKeys([fact('description', value)])).toContain('description');
});

it.each(['a'.repeat(10), 'a'.repeat(4000), 'Photo report with 1 photo and no written description.'])('accepts valid descriptions including photo-only reports', value => {
  expect(isValidReportDescription(value)).toBe(true);
  expect(missingSubmissionFactKeys([fact('description', value)])).not.toContain('description');
});

it('validates the latest value instead of an older valid description', () => {
  expect(missingSubmissionFactKeys([fact('description', 'There is a fire'), fact('description', 'short')])).toContain('description');
});

it.each([12, 121, 1.5])('rejects ages that the database would reject', age => {
  expect(normalizeReporterDetails({ name: 'Ana Cruz', age })).toBeNull();
  expect(missingSubmissionFactKeys([fact('reporter_age', String(age))])).toContain('reporter_age');
});

it.each([13, 120])('accepts the database age boundaries', age => {
  expect(normalizeReporterDetails({ name: 'Ana Cruz', age })).not.toBeNull();
});

it('offers an actionable correction in both languages without discarding the draft', () => {
  expect(reportValidationMessage(['description'], 'en')).toContain('Edit details');
  expect(reportValidationMessage(['description'], 'tl')).toContain('I-edit ang detalye');
});
