import { isDraftMeaningful } from '../../lib/chatDraft';

const baseDraft = {
  messages: [],
  conversationHistory: [],
  classification: { incident_type: 'flood' },
  reporterInfo: null,
  userDescription: 'Flooded road near the market',
  pendingImages: [],
  classifiedMediaUrls: [],
  mode: 'showing_status' as const,
  activeOperation: null,
  submissionIdempotencyKey: null,
};

describe('isDraftMeaningful', () => {
  it('does not persist completed submissions as resumable drafts', () => {
    expect(isDraftMeaningful({ ...baseDraft, step: 'done' })).toBe(false);
  });

  it('does not persist a draft that already contains a submission receipt', () => {
    expect(isDraftMeaningful({
      ...baseDraft,
      step: 'has_report',
      messages: [{
        id: 'receipt',
        role: 'bot',
        text: 'Report sent',
        timestamp: 1,
        card: {
          kind: 'submission_receipt',
          agency: 'ASSIGNMENT PENDING',
          agencyKey: 'unknown',
          incidentType: 'flood',
          severity: null,
          referenceId: 'INC-2026-00001',
        },
      }],
    })).toBe(false);
  });

  it('keeps an unfinished classified report resumable', () => {
    expect(isDraftMeaningful({ ...baseDraft, step: 'has_report' })).toBe(true);
  });

  it('keeps a submitted-report append intent resumable after the receipt', () => {
    expect(isDraftMeaningful({
      ...baseDraft,
      step: 'done',
      v2PendingAppend: {
        reference: 'IR-2026-00001',
        kind: 'evidence',
        text: 'The fire is spreading.',
        operationKey: 'evidence-op-1',
        createdAt: 1,
      },
    })).toBe(true);
  });
});
