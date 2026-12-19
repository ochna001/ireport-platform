import { describe, expect, it } from 'vitest';
import { validateCallIncidentInput } from '../../shared/callIncidentInput';

const input = { summary: { description: 'Caller reports a fire near the market.' }, reporter_age: 27, incident_latitude: 14.1, incident_longitude: 122.9 };
describe('manual call incident input', () => {
  it('accepts manual notes with actual intake values without any AI output', () => {
    expect(validateCallIncidentInput(input)).toEqual({ description: input.summary.description, reporterAge: 27, latitude: 14.1, longitude: 122.9 });
  });
  it.each([undefined, null, '', ' ', 0, 12, 121, 18.5])('does not invent age 18 for %s', reporter_age => {
    expect(() => validateCallIncidentInput({ ...input, reporter_age })).toThrow('actual age');
  });
  it.each([undefined, null, '', ' ', 0, NaN, 90])('does not invent an incident location for latitude %s', incident_latitude => {
    expect(() => validateCallIncidentInput({ ...input, incident_latitude })).toThrow('No default location');
  });
  it('requires a useful human description', () => {
    expect(() => validateCallIncidentInput({ ...input, summary: { description: 'help' } })).toThrow('10–5000');
  });
});
