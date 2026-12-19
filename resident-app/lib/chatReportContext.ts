export interface FreshReportContext {
  conversationHistory: [];
  classifiedMediaUrls: [];
  submissionIdempotencyKey: null;
}

export function createFreshReportContext(): FreshReportContext {
  return {
    conversationHistory: [],
    classifiedMediaUrls: [],
    submissionIdempotencyKey: null,
  };
}
