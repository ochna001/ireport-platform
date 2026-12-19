import { createFreshReportContext } from '../../lib/chatReportContext';

describe('fresh report context', () => {
  it('cannot inherit the previous report identity or AI context', () => {
    expect(createFreshReportContext()).toEqual({
      conversationHistory: [],
      classifiedMediaUrls: [],
      submissionIdempotencyKey: null,
    });
  });
});
