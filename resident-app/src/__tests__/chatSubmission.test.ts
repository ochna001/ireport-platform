import { getSubmissionDescription } from '../../lib/chatSubmission';

describe('getSubmissionDescription', () => {
  it('prefers the resident description when it meets the database minimum', () => {
    expect(getSubmissionDescription({
      userDescription: 'Truck burning beside the road',
      suggestedDescription: 'fire',
      summary: 'fire',
    })).toBe('Truck burning beside the road');
  });

  it('falls back to a valid classifier description', () => {
    expect(getSubmissionDescription({
      userDescription: 'bri',
      suggestedDescription: 'Photo report with no text description.',
      summary: 'flood',
    })).toBe('Photo report with no text description.');
  });

  it('returns null instead of allowing a guaranteed database rejection', () => {
    expect(getSubmissionDescription({
      userDescription: 'bri',
      suggestedDescription: 'flood',
      summary: 'flood',
    })).toBeNull();
  });
});
