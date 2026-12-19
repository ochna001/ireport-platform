import {
  classifyCitizenIntent,
  createChatOperation,
  detectConversationLanguage,
  filterVisibleQuickReplies,
  hasIncidentLocationContext,
  isExplicitNewReportRequest,
  isExplicitSubmissionRequest,
  isLikelyGeneralQuestion,
  isCurrentOperation,
  loadingStageForElapsed,
} from '../../lib/chatConversation';

describe('citizen chatbot conversation model', () => {
  it('routes a natural-language previous-report question to status lookup', () => {
    expect(classifyCitizenIntent('What happened to the fire I reported earlier?')).toMatchObject({
      intent: 'status_lookup',
      incidentType: 'fire',
    });
  });

  it('clarifies an ambiguous earlier incident instead of creating a draft', () => {
    expect(classifyCitizenIntent('fire earlier')).toMatchObject({
      intent: 'unclear',
      incidentType: 'fire',
    });
  });

  it('surfaces current danger immediately', () => {
    expect(classifyCitizenIntent('The fire is spreading right now')).toMatchObject({
      intent: 'current_emergency',
      possibleDanger: true,
    });
  });

  it('starts a report without classifying a generic reporting request as an incident', () => {
    expect(classifyCitizenIntent('May ire-report po ako')).toMatchObject({
      intent: 'new_report',
      incidentType: undefined,
    });
  });

  it('recognizes explicit new-report commands without matching ordinary report text', () => {
    expect(isExplicitNewReportRequest('new report')).toBe(true);
    expect(isExplicitNewReportRequest('Start a new report')).toBe(true);
    expect(isExplicitNewReportRequest('Bagong report')).toBe(true);
    expect(isExplicitNewReportRequest('There is a new report of a fire')).toBe(false);
  });

  it('detects Filipino conversation wording', () => {
    expect(detectConversationLanguage('May hit and run po, sino ang dapat reportan?')).toBe('fil');
    expect(detectConversationLanguage('There was a hit and run near the market')).toBe('en');
    expect(detectConversationLanguage('gising pa', 'fil')).toBe('fil');
    expect(detectConversationLanguage('oo', 'fil')).toBe('fil');
  });

  it('does not treat a safety answer as permission to submit', () => {
    expect(isExplicitSubmissionRequest('gising pa')).toBe(false);
    expect(isExplicitSubmissionRequest('ipadala ngayon ang report')).toBe(true);
  });

  it('recognizes conversational questions without classifying their topic', () => {
    expect(isLikelyGeneralQuestion('paano po mag report')).toBe(true);
    expect(isLikelyGeneralQuestion('sino ka')).toBe(true);
    expect(isLikelyGeneralQuestion('anong gagawin pag may nasusunog')).toBe(true);
    expect(isLikelyGeneralQuestion('im asking what to do')).toBe(true);
    expect(isLikelyGeneralQuestion('what?')).toBe(true);
    expect(isLikelyGeneralQuestion('kailangan ng picture?')).toBe(true);
    expect(isLikelyGeneralQuestion('May hit and run po, sino ang dapat reportan?')).toBe(false);
    expect(isLikelyGeneralQuestion('there is a person under the tree')).toBe(false);
  });

  it('keeps asking for location until the user provides one', () => {
    expect(hasIncidentLocationContext('may nabalian ng paa, gising pa')).toBe(false);
    expect(hasIncidentLocationContext('nasa bahay namin sa Barangay 2')).toBe(true);
  });

  it('rejects responses from an older operation', () => {
    const oldOperation = createChatOperation('status_lookup');
    const currentOperation = createChatOperation('classification');
    expect(isCurrentOperation(currentOperation, oldOperation.requestId)).toBe(false);
    expect(isCurrentOperation(currentOperation, currentOperation.requestId)).toBe(true);
  });

  it('reuses a supplied idempotency key across submission retries', () => {
    const first = createChatOperation('report_submission');
    const retry = createChatOperation('report_submission', { idempotencyKey: first.idempotencyKey });
    expect(retry.idempotencyKey).toBe(first.idempotencyKey);
    expect(retry.requestId).not.toBe(first.requestId);
  });

  it('uses one progressive stage value for each elapsed interval', () => {
    expect(loadingStageForElapsed(100)).toBe('starting');
    expect(loadingStageForElapsed(500)).toBe('working');
    expect(loadingStageForElapsed(8_000)).toBe('delayed');
    expect(loadingStageForElapsed(20_000)).toBe('extended');
  });

  it('keeps coordinator-supplied v2 cancel controls visible in every mode', () => {
    const replies = [
      { id: 'v2_review', label: 'Review report' },
      { id: 'cancel', label: 'Cancel' },
    ];
    expect(
      filterVisibleQuickReplies(replies, {
        activeLoadingStage: null,
        mode: 'idle',
        isAgentKV2: true,
      }),
    ).toEqual(replies);
  });

  it('continues to hide legacy report controls outside legacy report modes', () => {
    expect(
      filterVisibleQuickReplies(
        [
          { id: 'status', label: 'Check status' },
          { id: 'cancel', label: 'Cancel' },
        ],
        {
          activeLoadingStage: null,
          mode: 'general_help',
          isAgentKV2: false,
        },
      ),
    ).toEqual([{ id: 'status', label: 'Check status' }]);
  });
});
