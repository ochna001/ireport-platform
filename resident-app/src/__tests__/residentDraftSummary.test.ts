import { summarizeResidentDraft } from '../../lib/residentDraftSummary';

describe('summarizeResidentDraft', () => {
  it('keeps the existing legacy draft presentation', () => {
    expect(summarizeResidentDraft({ description: 'Fallen tree', createdAt: 12 })).toEqual({
      hasDraft: true,
      title: 'Fallen tree',
      updatedAt: 12,
      source: 'legacy',
    });
  });

  it('surfaces a meaningful guided-chat draft when the legacy draft is empty', () => {
    expect(summarizeResidentDraft(
      { description: '', media: [], createdAt: 0 },
      {
        userDescription: '',
        pendingImages: ['file:///photo.jpg'],
        classification: { incident_type: 'Flood' },
        updatedAt: 42,
      },
      true,
    )).toEqual({
      hasDraft: true,
      title: 'Possible flooding',
      updatedAt: 42,
      source: 'guided',
    });
  });

  it('does not expose an unhydrated or non-meaningful guided draft', () => {
    expect(summarizeResidentDraft(
      { description: '', media: [] },
      { userDescription: 'hello', updatedAt: 42 },
      false,
    ).hasDraft).toBe(false);
  });
});
