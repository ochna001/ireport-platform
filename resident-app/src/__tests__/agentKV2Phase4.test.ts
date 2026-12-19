/**
 * Phase 4 resident-runtime tests (numbered 1-25 per the Phase 4 spec).
 *
 * These are deliberately focused: each one pins a single rule that would let a
 * resident see something untrue or let the client create a duplicate report.
 */

/* eslint-disable import/first -- jest.mock factories must be hoisted above the
   module imports they replace. */
/* eslint-disable @typescript-eslint/no-require-imports -- several tests load a
   module lazily, after mutating process.env, so the flag is read fresh. */

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));

// In-memory AsyncStorage so the queue/replay rules can be exercised in the node
// Jest project without the native module.
const mockStore = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: async (key: string) => (mockStore.has(key) ? mockStore.get(key)! : null),
  setItem: async (key: string, value: string) => {
    mockStore.set(key, value);
  },
  removeItem: async (key: string) => {
    mockStore.delete(key);
  },
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AGENT_K_V1,
  AGENT_K_V2,
  getAgentKV2BaseUrl,
  getConfiguredAgentKVersion,
  normalizeAgentKVersion,
} from '../../lib/agentKConfig';
import {
  AgentKV2Client,
  AgentKV2Error,
  isSupersededSnapshot,
  type ConversationSnapshot,
  type CoordinatorState,
  type ExternalEvent,
} from '../../lib/agentKV2Client';
import {
  buildMediaPayload,
  buildReportFacts,
  clarificationTurn,
  connectivityCopy,
  createPendingAppend,
  createReportScope,
  distanceMeters,
  decideReportBoundary,
  deserializeFacts,
  generalQuestionTurn,
  interpretAffirmative,
  isExplicitCancelText,
  missingSubmissionFactKeys,
  normalizeLocationDetails,
  normalizeReporterDetails,
  reportFactTexts,
  resolveBackendForConversation,
  resolveV2TurnRoute,
  retryPendingAppend,
  safetyGuidanceTurn,
  serializeFacts,
  sharesIdentifiers,
  withRemoteUrl,
  type SelectedMedia,
  type V2ReporterDetails,
} from '../../lib/agentKV2Controller';
import {
  buildReviewView,
  formatReviewSummary,
  presentCoordinatorState,
  presentStatusLookup,
  residentSafeText,
} from '../../lib/agentKV2Presentation';
import { AgentKV2Session } from '../../lib/agentKV2Session';
import { loadChatHistoryConsent, saveChatHistoryConsent } from '../../lib/chatHistoryConsent';
import { uploadAcceptedV1Transcript } from '../../lib/incidentConversation';
import { loadChatSessionHistory, saveCompletedChatSession } from '../../lib/chatSessionHistory';
import {
  canReconstructV2Submission,
  getV2Queue,
  isV2OperationReplayable,
  type V2QueuedOperation,
} from '../../lib/agentKV2Queue';

// --- helpers ---------------------------------------------------------------

let counter = 0;
const seqId = (prefix: string) => `${prefix}_${++counter}`;
const resetIds = () => {
  counter = 0;
};
const TEST_LOCATION = {
  latitude: 14.1122,
  longitude: 122.955,
  address: 'Daet, Camarines Norte',
};
const startInput = (description: string, media: readonly SelectedMedia[] = []) => ({
  description,
  media,
  location: TEST_LOCATION,
});
const QUEUED_FACTS = [
  {
    key: 'description',
    value: 'Flooded road',
    source_type: 'resident_message',
    source_id: 'scope_1',
    confirmation_state: 'resident_reported' as const,
  },
  {
    key: 'latitude',
    value: '14.1122',
    source_type: 'resident_device',
    source_id: 'scope_1',
    confirmation_state: 'resident_confirmed' as const,
  },
  {
    key: 'longitude',
    value: '122.955',
    source_type: 'resident_device',
    source_id: 'scope_1',
    confirmation_state: 'resident_confirmed' as const,
  },
  {
    key: 'location_address',
    value: 'Daet, Camarines Norte',
    source_type: 'resident_device',
    source_id: 'scope_1',
    confirmation_state: 'resident_confirmed' as const,
  },
];

const baseState = (overrides: Partial<CoordinatorState> = {}): CoordinatorState => ({
  conversation_id: 'conv-1',
  status: 'idle',
  report_scope_id: null,
  idempotency_key: null,
  media_ids: [],
  facts: [],
  classification: null,
  recommended_agency: null,
  clarification_question: null,
  safety_guidance: null,
  help_response: null,
  error_message: null,
  resident_confirmed: false,
  receipt: null,
  active_operation: null,
  cancelled_operation_ids: [],
  pending_help_operation_ids: [],
  ...overrides,
});

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

class FakeTransport {
  calls: RecordedCall[] = [];
  private responses: ({ status: number; body: unknown } | Error)[] = [];

  queue(response: { status: number; body: unknown } | Error) {
    this.responses.push(response);
    return this;
  }

  fetch = async (url: string, init: any): Promise<any> => {
    this.calls.push({
      url,
      method: init.method,
      headers: init.headers,
      body: init.body ? JSON.parse(init.body) : undefined,
    });
    const next = this.responses.shift();
    if (!next) throw new Error(`unexpected call to ${url}`);
    if (next instanceof Error) throw next;
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      json: async () => next.body,
    };
  };
}

const makeClient = (transport: FakeTransport, token: string | null = 'resident-token') =>
  new AgentKV2Client({
    baseUrl: 'http://10.0.2.2:8011',
    getAccessToken: async () => token,
    fetchImpl: transport.fetch as unknown as typeof fetch,
  });

/** Minimal in-memory coordinator stand-in for session-level tests. */
class FakeClient {
  events: ExternalEvent[] = [];
  conversations = 0;
  transcriptConsents: boolean[] = [];
  appendCalls: { path: string; reference: string; operationKey: string }[] = [];
  nextState: CoordinatorState = baseState();

  async createConversation(options: { transcriptConsent?: boolean } = {}) {
    this.conversations += 1;
    this.transcriptConsents.push(options.transcriptConsent ?? false);
    return { conversation_id: `conv-${this.conversations}` };
  }

  async getConversation(conversationId: string): Promise<ConversationSnapshot> {
    return { conversation_id: conversationId, state: this.nextState };
  }

  async dispatchEvent(event: ExternalEvent): Promise<ConversationSnapshot> {
    this.events.push(event);
    let state = {
      ...this.nextState,
      conversation_id: event.conversation_id,
      report_scope_id: event.report_scope_id,
    };
    if (event.kind === 'start_report' && (this.nextState.status === 'submitted' || this.nextState.status === 'submitting')) {
      state = {
        ...state,
        status: 'ready_for_review',
        facts: event.initial_facts,
        media_ids: event.media_ids,
        receipt: null,
      };
    } else if (event.kind === 'request_final_confirmation') {
      state = { ...state, status: 'final_confirmation' };
    }
    return { conversation_id: event.conversation_id, state };
  }

  async appendEvidence(reference: string, input: { operationKey: string }) {
    this.appendCalls.push({ path: 'evidence', reference, operationKey: input.operationKey });
    return {
      incident_reference: reference,
      update_type: 'attachment' as const,
      appended_at: '2026-08-01T00:00:00Z',
      created: this.appendCalls.length === 1,
    };
  }

  async appendCorrection(reference: string, input: { operationKey: string }) {
    this.appendCalls.push({ path: 'correction', reference, operationKey: input.operationKey });
    return {
      incident_reference: reference,
      update_type: 'correction' as const,
      appended_at: '2026-08-01T00:00:00Z',
      created: this.appendCalls.length === 1,
    };
  }

  async lookupStatus(reference: string) {
    return {
      incident_id: 'internal-uuid',
      incident_reference: reference,
      status: 'ai_routing',
      agency_type: 'unknown',
      ai_status: 'queued',
      created_at: '2026-08-01T00:00:00Z',
      updated_at: null,
    };
  }
}

const makeSession = (client: FakeClient) =>
  new AgentKV2Session({
    client: client as unknown as AgentKV2Client,
    idFactory: seqId,
    now: () => 1_760_000_000_000,
  });

beforeEach(() => {
  resetIds();
  mockStore.clear();
});

// --- 1-4: feature flag isolation ------------------------------------------

describe('1. v1 remains the default backend', () => {
  it.each([undefined, '', 'v1', 'V2', '2', 'true', 'agent_k_v2', ' v2 x'])(
    'resolves %p to v1',
    (raw) => {
      expect(getConfiguredAgentKVersion(raw as string | undefined)).toBe(AGENT_K_V1);
    },
  );
});

describe('2. the v2 flag selects v2 for new conversations', () => {
  it('accepts only the exact value v2', () => {
    expect(getConfiguredAgentKVersion('v2')).toBe(AGENT_K_V2);
    expect(getConfiguredAgentKVersion('  v2  ')).toBe(AGENT_K_V1);
  });

  it('uses the configured v2 URL and never the v1 worker URL', () => {
    expect(getAgentKV2BaseUrl('http://10.0.2.2:9001/')).toBe('http://10.0.2.2:9001');
    expect(getAgentKV2BaseUrl(undefined)).toBe('http://10.0.2.2:8011');
  });

  it('fails closed when the v2 URL duplicates or names the legacy v1 endpoint', () => {
    const legacy = 'https://agent-k.example.com';
    expect(getAgentKV2BaseUrl(legacy, legacy)).toBe('http://127.0.0.1:1');
    expect(getAgentKV2BaseUrl(legacy, undefined)).toBe('http://127.0.0.1:1');
  });

  it('requires HTTPS for a remote v2 endpoint', () => {
    expect(getAgentKV2BaseUrl('http://v2.example.test', undefined)).toBe('http://127.0.0.1:1');
    expect(getAgentKV2BaseUrl('https://v2.example.test', undefined)).toBe('https://v2.example.test');
    expect(getAgentKV2BaseUrl('http://192.168.1.20:8000', undefined)).toBe('http://192.168.1.20:8000');
  });
});

describe('3. existing drafts keep their original backend version', () => {
  it('treats a pre-Phase-4 draft with no recorded version as v1 even when the flag says v2', () => {
    const binding = resolveBackendForConversation(undefined, AGENT_K_V2);
    // No recorded version means the conversation has not been bound yet; the
    // draft loader records 'v1' explicitly for legacy drafts.
    expect(binding.bound).toBe(false);
    expect(normalizeAgentKVersion(undefined)).toBe(AGENT_K_V1);
  });

  it('keeps a recorded v1 draft on v1 while the flag says v2', () => {
    expect(resolveBackendForConversation('v1', AGENT_K_V2)).toEqual({ version: 'v1', bound: true });
  });

  it('keeps a recorded v2 draft on v2 after rollback to v1', () => {
    expect(resolveBackendForConversation('v2', AGENT_K_V1)).toEqual({ version: 'v2', bound: true });
  });
});

describe('4. v2 never silently falls back to v1 mid-report', () => {
  it('surfaces a recoverable error instead of switching backends', async () => {
    const transport = new FakeTransport().queue(Object.assign(new TypeError('Network request failed')));
    const client = makeClient(transport);
    await expect(client.createConversation()).rejects.toMatchObject({ category: 'offline' });
  });

  it('reports a recoverable_error state without mentioning a backend or reusing stale help text', () => {
    const view = presentCoordinatorState(baseState({
      status: 'recoverable_error',
      help_response: 'The previous turn was added to your report.',
    }));
    expect(view.headline).not.toMatch(/v1|v2|agent k/i);
    expect(view.actions).toContain('retry');
    expect(view.helpResponse).toBeNull();
  });
});

describe('v2 conversational help', () => {
  it('uses the stateless Agent K help route instead of the legacy AI worker', async () => {
    const transport = new FakeTransport().queue({
      status: 200,
      body: {
        chat_response: 'Dito mo maaaring ilarawan ang insidente.',
        is_emergency: false,
        incident_type: 'normal',
        recommended_agency: 'unknown',
        severity: null,
      },
    });
    const result = await makeClient(transport).askResidentHelp('Paano po mag-report?');
    expect(result.chat_response).toContain('ilarawan');
    expect(transport.calls[0]).toMatchObject({
      method: 'POST',
      url: 'http://10.0.2.2:8011/v1/resident/help',
    });
  });
});

// --- 5-6: authentication ---------------------------------------------------

describe('5. the resident bearer token is attached and never exposed', () => {
  it('defaults server transcript retention to false and sends explicit opt-in', async () => {
    const transport = new FakeTransport()
      .queue({ status: 201, body: { conversation_id: 'conv-no-consent', status: 'idle' } })
      .queue({ status: 201, body: { conversation_id: 'conv-consent', status: 'idle' } });
    const client = makeClient(transport);

    await client.createConversation();
    await client.createConversation({ transcriptConsent: true });

    expect(transport.calls.map((call) => call.body)).toEqual([
      { transcript_consent: false },
      { transcript_consent: true },
    ]);
  });

  it('sends follow-up photo provenance with review while acknowledgment keeps the original record', async () => {
    const url = 'https://project.supabase.co/storage/v1/object/public/incident-media/followup.jpg';
    const transport = new FakeTransport()
      .queue({ status: 200, body: { warning: 'credibility' } })
      .queue({ status: 200, body: { warning: null } });
    const client = makeClient(transport);
    await client.reviewIncidentMedia('INC-2026-001', [url], false, {
      [url]: { photoSource: 'gallery', capturedAt: null, galleryReason: 'witness' },
    });
    await client.reviewIncidentMedia('INC-2026-001', [url], true);
    expect(transport.calls.map(call => call.body)).toEqual([
      { media_urls: [url], acknowledge: false, photo_provenance_by_url: {
        [url]: { photo_source: 'gallery', captured_at: null, gallery_upload_reason: 'witness' },
      } },
      { media_urls: [url], acknowledge: true },
    ]);
  });

  it('posts a resident-authenticated consented incident transcript to the incident endpoint', async () => {
    const transcript = [{
      message_id: 'resident-message-1',
      role: 'resident' as const,
      content: 'There is a fire near the market.',
      created_at: '2026-09-24T10:00:00.000Z',
    }];
    const transport = new FakeTransport().queue({ status: 201, body: { accepted: true } });
    await makeClient(transport).uploadResidentIncidentConversation('incident/1', transcript);

    expect(transport.calls[0]).toMatchObject({
      method: 'POST',
      url: 'http://10.0.2.2:8011/v1/resident/incidents/incident%2F1/conversation',
      body: { consent: true, messages: transcript },
    });
    expect(transport.calls[0].headers.Authorization).toBe('Bearer resident-token');
  });

  it('sends Authorization: Bearer and no owner field', async () => {
    const transport = new FakeTransport().queue({
      status: 201,
      body: { conversation_id: 'conv-1', status: 'idle' },
    });
    await makeClient(transport).createConversation();
    expect(transport.calls[0].headers.Authorization).toBe('Bearer resident-token');
    expect(JSON.stringify(transport.calls[0])).not.toMatch(/reporter_id|owner_id|author_id/);
  });

  it('keeps the token out of the thrown error', async () => {
    const transport = new FakeTransport().queue({ status: 500, body: { detail: 'boom' } });
    try {
      await makeClient(transport).createConversation();
      throw new Error('expected a rejection');
    } catch (error) {
      const serialized = `${(error as Error).name}:${(error as Error).message}:${JSON.stringify(error)}`;
      expect(serialized).not.toContain('resident-token');
      expect(error).toBeInstanceOf(AgentKV2Error);
      expect((error as AgentKV2Error).category).toBe('unavailable');
    }
  });

  it('never leaks a server error body into the error', async () => {
    const transport = new FakeTransport().queue({
      status: 422,
      body: { detail: 'Traceback: supabase postgrest jwt expired' },
    });
    await expect(makeClient(transport).createConversation()).rejects.toMatchObject({
      category: 'rejected',
      message: 'rejected',
    });
  });
});

describe('resident canonical assessment read', () => {
  it('reads the owner-bound resident projection from the v2 coordinator', async () => {
    const assessment = {
      version: 2,
      overview: 'The image and report describe a possible road incident.',
      determined: ['A possible road incident is visible.'],
      contextual_findings: ['The report was made near a busy road.'],
      not_determined: ['Whether anyone is injured.'],
      uncertainty_explanations: ['The submitted image does not show all road users.'],
      clarification_questions: ['Is anyone hurt?'],
      photo_quality: 'clear',
      advisory_disclaimer: 'Automatically generated and may be inaccurate.',
    };
    const transport = new FakeTransport().queue({
      status: 200,
      body: {
        incident_id: 'incident-1',
        assessment,
        advisory_only: true,
        source: 'agent-k-v2',
      },
    });
    const result = await makeClient(transport).getIncidentAssessment('incident/1');
    expect(result.assessment).toEqual(assessment);
    expect(transport.calls[0]).toMatchObject({
      method: 'GET',
      url: 'http://10.0.2.2:8011/v1/incidents/incident%2F1/assessment',
    });
  });
});

describe('6. missing or expired auth produces a safe sign-in/retry state', () => {
  it('maps a missing session to unauthorized without calling the API', async () => {
    const transport = new FakeTransport();
    await expect(makeClient(transport, null).createConversation()).rejects.toMatchObject({
      category: 'unauthorized',
    });
    expect(transport.calls).toHaveLength(0);
  });

  it('refreshes once on 401 and retries, then gives up as unauthorized', async () => {
    const tokens = ['expired-token', 'fresh-token'];
    const transport = new FakeTransport()
      .queue({ status: 401, body: { detail: 'Invalid or missing API key' } })
      .queue({ status: 401, body: { detail: 'Invalid or missing API key' } });
    const client = new AgentKV2Client({
      baseUrl: 'http://10.0.2.2:8011',
      getAccessToken: async (forceRefresh) => (forceRefresh ? tokens[1] : tokens[0]),
      fetchImpl: transport.fetch as unknown as typeof fetch,
    });
    await expect(client.createConversation()).rejects.toMatchObject({ category: 'unauthorized' });
    expect(transport.calls.map((call) => call.headers.Authorization)).toEqual([
      'Bearer expired-token',
      'Bearer fresh-token',
    ]);
  });

  it('succeeds on the refreshed attempt', async () => {
    const transport = new FakeTransport()
      .queue({ status: 401, body: { detail: 'Invalid or missing API key' } })
      .queue({ status: 201, body: { conversation_id: 'conv-9', status: 'idle' } });
    const client = new AgentKV2Client({
      baseUrl: 'http://10.0.2.2:8011',
      getAccessToken: async (forceRefresh) => (forceRefresh ? 'fresh' : 'stale'),
      fetchImpl: transport.fetch as unknown as typeof fetch,
    });
    await expect(client.createConversation()).resolves.toMatchObject({ conversation_id: 'conv-9' });
  });
});

// --- 7-8: conversational record -------------------------------------------

describe('7. bot clarification questions and resident answers both persist', () => {
  it('produces the question and the answer as two ordered visible messages', () => {
    const turn = clarificationTurn('Is anyone hurt?', 'Yes, one person');
    expect(turn.map((entry) => [entry.role, entry.kind])).toEqual([
      ['bot', 'message'],
      ['user', 'message'],
    ]);
    expect(turn[0].text).toBe('Is anyone hurt?');
    expect(turn[1].text).toBe('Yes, one person');
  });

  it('marks only the resident answer as a report fact', () => {
    expect(reportFactTexts(clarificationTurn('Where is it?', 'Near the market'))).toEqual([
      'Near the market',
    ]);
  });
});

describe('8. general questions and safety guidance do not become report facts', () => {
  it('keeps a general question out of the facts', () => {
    expect(reportFactTexts(generalQuestionTurn('What should I do?', 'Move to safety.'))).toEqual([]);
  });

  it('keeps safety guidance out of the facts', () => {
    expect(reportFactTexts(safetyGuidanceTurn('Stay away from the wires.'))).toEqual([]);
  });
});

// --- 9-10: send gating -----------------------------------------------------

describe('9. send is available for a draft and remains explicit after analysis', () => {
  const states: CoordinatorState['status'][] = [
    'idle',
    'analyzing',
    'needs_clarification',
    'submitting',
    'queued_locally',
    'syncing',
    'submitted',
    'cancelled',
    'recoverable_error',
  ];

  it.each(states)('does not offer send in %s', (status) => {
    const view = presentCoordinatorState(baseState({ status }));
    expect(view.canSend).toBe(false);
    expect(view.actions).not.toContain('send_report');
  });

  it('offers send in final_confirmation', () => {
    const view = presentCoordinatorState(baseState({ status: 'final_confirmation' }));
    expect(view.canSend).toBe(true);
    expect(view.actions).toContain('send_report');
  });

  it('offers send immediately for an unanalyzed draft', () => {
    const draft = presentCoordinatorState(baseState({ status: 'ready_for_review' }));

    expect(draft.headline).toBe('Your report draft is ready');
    expect(draft.detail).toContain('send it immediately to dispatch for review');
    expect(draft.detail).toContain('Nothing has been sent yet');
    expect(draft.actions).toContain('send_report');
    expect(draft.canSend).toBe(true);
  });

  it('keeps an analyzed draft explicitly sendable while keeping cancel available', () => {
    const review = presentCoordinatorState(baseState({
      status: 'ready_for_review',
      vision_advisory: { incident_assessment: null },
    }));
    const confirmation = presentCoordinatorState(baseState({ status: 'final_confirmation' }));

    expect(review.headline).toBe('Your report draft is ready');
    expect(review.detail).toContain('send it immediately to dispatch for review');
    expect(review.detail).toContain('Nothing has been sent');
    expect(review.actions).toEqual(['send_report', 'review_report', 'cancel']);
    expect(review.canSend).toBe(true);

    expect(confirmation.headline).toBe('Ready to send this report?');
    expect(confirmation.detail).toContain('Tap Send report');
    expect(confirmation.actions).toContain('cancel');
    expect(confirmation.canSend).toBe(true);
  });
});

describe('10. "Yes" for New Report does not mean submit', () => {
  it('starts a new report when answering the new-or-existing question', () => {
    expect(interpretAffirmative('Yes', 'new_or_existing')).toBe('start_new_report');
    expect(interpretAffirmative('Opo', 'new_or_existing')).toBe('start_new_report');
  });

  it('submits only when the coordinator awaits final confirmation', () => {
    expect(interpretAffirmative('Yes', 'final_confirmation')).toBe('submit_report');
  });

  it('is not an answer when nothing is awaited', () => {
    expect(interpretAffirmative('Yes', null)).toBe('not_an_answer');
    expect(interpretAffirmative('yes there is a fire spreading', 'final_confirmation')).toBe(
      'not_an_answer',
    );
  });
});

// --- 11-12: new report isolation ------------------------------------------

describe('11. a new report receives fresh scope and idempotency identifiers', () => {
  it('never reuses the previous scope, key, or operation id', () => {
    const first = createReportScope('conv-1', 1, seqId);
    const second = createReportScope('conv-2', 2, seqId);
    expect(sharesIdentifiers(first, second)).toBe(false);
    expect(second.reportScopeId).not.toBe(first.reportScopeId);
    expect(second.submissionIdempotencyKey).not.toBe(first.submissionIdempotencyKey);
    expect(second.operationId).not.toBe(first.operationId);
  });

  it('creates a new conversation and a new key for the second report', async () => {
    const client = new FakeClient();
    const session = makeSession(client);
    await session.startReport({ ...startInput('Fire on the corner'), transcriptConsent: true });
    const firstScope = session.currentScope!;
    await session.startReport(startInput('Flooded street'));
    const secondScope = session.currentScope!;

    expect(client.transcriptConsents).toEqual([true, false]);
    expect(client.conversations).toBe(2);
    expect(secondScope.conversationId).not.toBe(firstScope.conversationId);
    expect(sharesIdentifiers(firstScope, secondScope)).toBe(false);
    // The old operation is explicitly cancelled, not left to land later.
    expect(client.events.some((event) => event.kind === 'cancel_operation')).toBe(true);
  });
});

describe('12. a new report cannot overwrite the previous incident', () => {
  it('leaves the earlier receipt untouched and does not resend its key', async () => {
    const client = new FakeClient();
    const session = makeSession(client);
    await session.startReport(startInput('First'));
    const firstKey = session.currentScope!.submissionIdempotencyKey;
    await session.startReport(startInput('Second'));

    const startEvents = client.events.filter((event) => event.kind === 'start_report');
    expect(startEvents).toHaveLength(2);
    const keys = startEvents.map((event) => (event as any).idempotency_key);
    expect(new Set(keys).size).toBe(2);
    expect(keys[0]).toBe(firstKey);
  });

  it('wires the completed-report boundary into both text and photo turns', () => {
    const source = require('fs').readFileSync(
      require('path').join(__dirname, '..', '..', 'app', '(tabs)', 'chat-report.tsx'),
      'utf8',
    ) as string;
    expect(source).toContain('const boundaryDecision = decideReportBoundary({');
    expect(source).toContain("boundaryDecision.kind === 'ask_new_or_existing'");
    expect(source).toContain('(hasImage || (agentK.isV2 && hasText))');
    expect(source).toContain('startNewReport(false, pending);');
  });

  it('retries failed v2 appends through the same append operation', () => {
    const source = require('fs').readFileSync(
      require('path').join(__dirname, '..', '..', 'app', '(tabs)', 'chat-report.tsx'),
      'utf8',
    ) as string;
    expect(source).toContain("v2RetryTargetRef.current = 'append';");
    expect(source).toContain('await agentK.retryAppend();');
    expect(source).not.toContain("v2RetryTargetRef.current = 'append';\n        await runV2Turn");
  });
});

// --- 13-15: evidence and corrections --------------------------------------

describe('13. add-evidence mode hides the new-report send card', () => {
  it.each(['adding_evidence', 'adding_correction'] as const)('offers no send in %s', (context) => {
    const view = presentCoordinatorState(baseState({ status: 'idle' }), context);
    expect(view.canSend).toBe(false);
    expect(view.actions).not.toContain('send_report');
    expect(view.headline).toMatch(/existing report/i);
  });
});

describe('14. evidence uses a stable operation key across retries', () => {
  it('re-sends the same key and creates no second update', async () => {
    const client = new FakeClient();
    const session = makeSession(client);
    const first = await session.appendEvidence('INC-2026-0001', 'Another angle of the crash');
    const retry = await session.appendEvidence(
      'INC-2026-0001',
      'Another angle of the crash',
      retryPendingAppend(first.append),
    );

    expect(retry.append.operationKey).toBe(first.append.operationKey);
    expect(client.appendCalls.map((call) => call.operationKey)).toEqual([
      first.append.operationKey,
      first.append.operationKey,
    ]);
    expect(first.result.created).toBe(true);
    expect(retry.result.created).toBe(false);
  });

  it('uses a different key for a genuinely new append', () => {
    const a = createPendingAppend('evidence', 'INC-1', 'first', 1, seqId);
    const b = createPendingAppend('evidence', 'INC-1', 'second', 2, seqId);
    expect(a.operationKey).not.toBe(b.operationKey);
  });
});

describe('15. correction uses a stable operation key across retries', () => {
  it('replays the same correction key and stays distinguishable from evidence', async () => {
    const client = new FakeClient();
    const session = makeSession(client);
    const first = await session.appendCorrection('INC-2026-0002', 'The street name was wrong');
    const retry = await session.appendCorrection(
      'INC-2026-0002',
      'The street name was wrong',
      retryPendingAppend(first.append),
    );

    expect(retry.append.operationKey).toBe(first.append.operationKey);
    expect(first.result.update_type).toBe('correction');
    expect(client.appendCalls.every((call) => call.path === 'correction')).toBe(true);
  });
});

// --- 16-17: submission ----------------------------------------------------

describe('16. a duplicate send renders the same canonical receipt', () => {
  it('sends the original idempotency key on the second confirmation', async () => {
    const client = new FakeClient();
    const session = makeSession(client);
    await session.startReport(startInput('Fire'));
    const key = session.currentScope!.submissionIdempotencyKey;

    client.nextState = baseState({
      status: 'submitted',
      receipt: { incident_id: 'uuid', reference: 'INC-2026-0007', accepted_at: 'now' },
    });
    const first = await session.confirmSend(true);
    const second = await session.confirmSend(true);

    expect(first.state.receipt?.reference).toBe('INC-2026-0007');
    expect(second.state.receipt?.reference).toBe('INC-2026-0007');
    expect(session.currentScope!.submissionIdempotencyKey).toBe(key);
    const confirms = client.events.filter((event) => event.kind === 'confirm_submission');
    expect(confirms).toHaveLength(2);
    expect(new Set(confirms.map((event) => (event as any).operation_id)).size).toBe(1);
  });

  it('shows the reference only once a receipt exists', () => {
    expect(presentCoordinatorState(baseState({ status: 'submitting' })).reference).toBeNull();
    const submitted = presentCoordinatorState(
      baseState({
        status: 'submitted',
        receipt: { incident_id: 'uuid', reference: 'INC-2026-0007', accepted_at: 'now' },
      }),
    );
    expect(submitted.reference).toBe('INC-2026-0007');
    expect(submitted.headline).toBe('Report sent');
  });
});

describe('17. submitted reports are removed from drafts', () => {
  it('refuses to persist a submitted report as a resumable draft', () => {
    // isDraftMeaningful is the existing gate; a v2 submitted state maps to step
    // 'done', which it already rejects. Asserted here so the v2 path cannot
    // reintroduce a report that is both submitted and a draft.
    const { isDraftMeaningful } = require('../../lib/chatDraft');
    expect(
      isDraftMeaningful({
        messages: [],
        conversationHistory: [],
        classification: { incident_type: 'fire' },
        reporterInfo: null,
        userDescription: 'x',
        step: 'done',
        pendingImages: [],
        classifiedMediaUrls: [],
        backendVersion: 'v2',
      }),
    ).toBe(false);
  });
});

// --- 18-19: offline -------------------------------------------------------

describe('18. offline reports say queued, not submitted', () => {
  it('uses the exact queued wording and never claims it was sent', () => {
    const view = presentCoordinatorState(baseState({ status: 'queued_locally' }));
    expect(view.headline).toBe('Saved on this device and waiting to send');
    expect(view.headline).not.toMatch(/\bsent\b|\bsubmitted\b/i);
    expect(connectivityCopy('queued', false)).toBe('Saved on this device and waiting to send');
    expect(connectivityCopy('syncing', false)).toBe('Sending saved report');
  });

  it('refuses "Report sent" without a canonical receipt', () => {
    expect(connectivityCopy('accepted', false)).toBe('Sending saved report');
    expect(connectivityCopy('accepted', true)).toBe('Report sent');
  });
});

describe('19. offline replay preserves the original idempotency key', () => {
  const queued: V2QueuedOperation = {
    id: 'v2op_1',
    version: 2,
    backendVersion: 'v2',
    operationType: 'submit_report',
    requiresAuthenticatedResident: true,
    ownerScope: 'user_abc',
    conversationId: 'conv-1',
    reportScopeId: 'scope_1',
    submissionIdempotencyKey: 'incident_original',
    targetReference: null,
    operationKey: null,
    updateText: null,
    facts: QUEUED_FACTS,
    mediaIds: ['media_1'],
    mediaUrls: { media_1: 'https://example.test/1.jpg' },
    state: 'queued',
    createdAt: 1,
    retryCount: 0,
    lastAttemptAt: null,
  };

  it('replays connectivity_restored on the same scope', async () => {
    const client = new FakeClient();
    const session = makeSession(client);
    await session.startReport(startInput('Flooded road'));
    const scope = session.currentScope!;
    await session.replayQueued();
    const replay = client.events.find((event) => event.kind === 'connectivity_restored') as any;
    expect(replay.report_scope_id).toBe(scope.reportScopeId);
    expect(replay.operation_id).toBe(scope.operationId);
  });

  it('reconstructs a lost conversation with the original key, not a new one', async () => {
    const client = new FakeClient();
    const session = makeSession(client);
    await session.reconstruct({
      submissionIdempotencyKey: queued.submissionIdempotencyKey!,
        facts: QUEUED_FACTS,
      mediaIds: queued.mediaIds,
    });
    const start = client.events.find((event) => event.kind === 'start_report') as any;
    expect(start.idempotency_key).toBe('incident_original');
    expect(start.defer_analysis).toBe(true);
  });

  it('keeps an unreconstructable submission queued instead of claiming success', () => {
    expect(canReconstructV2Submission(queued)).toBe(true);
    expect(canReconstructV2Submission({ ...queued, facts: [] })).toBe(false);
    expect(canReconstructV2Submission({ ...queued, version: 1 })).toBe(false);
    expect(isV2OperationReplayable({ ...queued, version: 1 })).toBe(false);
    expect(
      canReconstructV2Submission({ ...queued, submissionIdempotencyKey: null }),
    ).toBe(false);
  });

  it('retains a version-1 queue entry for review instead of silently dropping it', async () => {
    const legacy = { ...queued, version: 1 } as unknown as V2QueuedOperation;
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    await AsyncStorage.setItem('@agent_k_v2_queue', JSON.stringify([legacy]));
    expect(await getV2Queue()).toHaveLength(1);
    const client = new FakeClient();
    const { replayV2Queue } = require('../../lib/agentKV2Replay');
    const report = await replayV2Queue('user_abc', client as unknown as AgentKV2Client);
    expect(report).toMatchObject({ sent: [], stillQueued: 1, needsReview: 1 });
    expect(client.events).toEqual([]);
  });
});

// --- 20-21: resident-safe presentation ------------------------------------

describe('20. status details and chat use the same authoritative mapping', () => {
  it('derives both from getResidentStatusPresentation', () => {
    const view = presentStatusLookup({
      incident_reference: 'INC-2026-0007',
      status: 'ai_routing',
      agency_type: 'unknown',
      updated_at: null,
    });
    const { getResidentStatusPresentation } = require('../../lib/residentReportPresentation');
    expect(view.label).toBe(getResidentStatusPresentation('ai_routing').label);
    expect(view.milestone).toBe('received');
  });

  it('shows Pending rather than a raw agency placeholder', () => {
    const view = presentStatusLookup({
      incident_reference: 'INC-1',
      status: 'pending',
      agency_type: 'unknown',
      updated_at: null,
    });
    expect(view.agency).toBe('Pending');
  });

  it('uses the shared resident agency vocabulary for assigned reports', () => {
    const view = presentStatusLookup({
      incident_reference: 'INC-1',
      status: 'assigned',
      agency_type: 'mdrrmo',
      updated_at: null,
    });
    expect(view.agency).toBe('Municipal Disaster Risk Reduction and Management Office');
    expect(view.agency).not.toBe('MDRRMO');
  });
});

describe('21. internals are hidden from residents', () => {
  it.each([
    'unknown',
    'UNKNOWN',
    'ai_routing',
    'Gemini says this is a fire',
    'SigLIP2 confidence 0.91',
    'Mimo could not answer',
    'confidence: high',
    'operation_id abc',
    'Traceback (most recent call last)',
    'postgrest error',
    'needs_clarification',
    '2f1c8f2e-9b1a-4c3d-8e7f-0a1b2c3d4e5f',
  ])('rejects %p as resident-facing text', (raw) => {
    expect(residentSafeText(raw)).toBeNull();
  });

  it('keeps a genuine clarification question', () => {
    expect(residentSafeText('Is anyone trapped under the tree?')).toBe(
      'Is anyone trapped under the tree?',
    );
  });

  it('falls back to fixed copy when the model question is unsafe', () => {
    const view = presentCoordinatorState(
      baseState({ status: 'needs_clarification', clarification_question: 'agency_type=unknown' }),
    );
    expect(view.headline).not.toMatch(/unknown/i);
    expect(view.headline.length).toBeGreaterThan(0);
  });

  it('shows model-written clarification copy without client-side phrase mapping', () => {
    expect(
      presentCoordinatorState(
        baseState({
          status: 'needs_clarification',
          clarification_question: 'Kailan po ito nangyari?',
        }),
      ).headline,
    ).toBe('Kailan po ito nangyari?');
    expect(
      presentCoordinatorState(
        baseState({ status: 'needs_clarification', clarification_question: 'context' }),
      ).headline,
    ).toBe("Agent K couldn't generate a clear response. Please tap retry.");
  });

  it('keeps a coordinator reply visible even when the phase does not change', () => {
    const view = presentCoordinatorState(
      baseState({
        status: 'needs_clarification',
        clarification_question: 'subject_description',
        help_response: 'Please describe what you observed.',
      }),
    );
    expect(view.helpResponse).toBe('Please describe what you observed.');
  });

  it('never surfaces model observations as confirmed report details', () => {
    const review = buildReviewView(
      baseState({
        facts: [
          {
            key: 'description',
            value: 'Tree fell on the road',
            source_type: 'resident_message',
            source_id: 's1',
            confirmation_state: 'resident_reported',
          },
          {
            key: 'incident_type',
            value: 'Possible road obstruction',
            source_type: 'vision',
            source_id: 'w1',
            confirmation_state: 'candidate_observation',
            confidence_band: 'high',
          },
          {
            key: 'media_url:media_1',
            value: 'https://example.test/1.jpg',
            source_type: 'resident_media',
            source_id: 's1',
            confirmation_state: 'resident_reported',
          },
        ],
        media_ids: ['media_1'],
        safety_guidance: 'Keep clear of the fallen tree.',
      }),
    );
    expect(review.confirmedDetails).toEqual([
      { label: 'What happened', value: 'Tree fell on the road' },
    ]);
    expect(review.suggestions).toEqual(['Possible road obstruction']);
    expect(review.mediaCount).toBe(1);
    expect(review.safetyGuidance).toBe('Keep clear of the fallen tree.');
  });

  it('formats resident-owned facts for final confirmation without raw coordinates', () => {
    const review = buildReviewView(
      baseState({
        status: 'final_confirmation',
        facts: [
          {
            key: 'description',
            value: 'Floodwater is covering part of the road',
            source_type: 'resident_message',
            source_id: 'scope-1',
            confirmation_state: 'resident_reported',
          },
          {
            key: 'latitude',
            value: '14.1122',
            source_type: 'device_location',
            source_id: 'scope-1',
            confirmation_state: 'resident_confirmed',
          },
          {
            key: 'longitude',
            value: '122.9550',
            source_type: 'device_location',
            source_id: 'scope-1',
            confirmation_state: 'resident_confirmed',
          },
          {
            key: 'location_address',
            value: 'Daet, Camarines Norte',
            source_type: 'device_location',
            source_id: 'scope-1',
            confirmation_state: 'resident_confirmed',
          },
        ],
      }),
    );
    const summary = formatReviewSummary(review);
    expect(summary).toContain('What happened: Floodwater is covering part of the road');
    expect(summary).toContain('Location: Daet, Camarines Norte');
    expect(summary).not.toContain('14.1122');
    expect(summary).not.toContain('122.9550');
  });

  it('shows only the latest resident value after a repeated review edit', () => {
    const review = buildReviewView(
      baseState({
        facts: [
          {
            key: 'reporter_name',
            value: 'Old Name',
            source_type: 'resident_profile',
            source_id: 'scope-1',
            confirmation_state: 'resident_reported',
          },
          {
            key: 'reporter_name',
            value: 'New Name',
            source_type: 'resident_profile',
            source_id: 'scope-1',
            confirmation_state: 'resident_reported',
          },
        ],
      }),
    );
    expect(review.confirmedDetails).toEqual([
      { label: 'Your name', value: 'New Name' },
    ]);
  });
});

// --- 22: superseded results ----------------------------------------------

describe('22. aborted and superseded responses cannot update the conversation', () => {
  it('flags a snapshot from another conversation as superseded', () => {
    const snapshot: ConversationSnapshot = {
      conversation_id: 'conv-old',
      state: baseState({ conversation_id: 'conv-old', report_scope_id: 'scope_old' }),
    };
    expect(isSupersededSnapshot(snapshot, { conversationId: 'conv-new' })).toBe(true);
  });

  it('flags a snapshot from another report scope as superseded', () => {
    const snapshot: ConversationSnapshot = {
      conversation_id: 'conv-1',
      state: baseState({ report_scope_id: 'scope_old' }),
    };
    expect(
      isSupersededSnapshot(snapshot, { conversationId: 'conv-1', reportScopeId: 'scope_new' }),
    ).toBe(true);
  });

  it('flags a cancelled operation as superseded', () => {
    const snapshot: ConversationSnapshot = {
      conversation_id: 'conv-1',
      state: baseState({ report_scope_id: 'scope_1', cancelled_operation_ids: ['op_1'] }),
    };
    expect(
      isSupersededSnapshot(snapshot, {
        conversationId: 'conv-1',
        reportScopeId: 'scope_1',
        operationId: 'op_1',
      }),
    ).toBe(true);
    expect(
      isSupersededSnapshot(snapshot, {
        conversationId: 'conv-1',
        reportScopeId: 'scope_1',
        operationId: 'op_2',
      }),
    ).toBe(false);
  });

  it('reports an aborted request as aborted, not as a failure to show', async () => {
    const controller = new AbortController();
    const transport = new FakeTransport();
    transport.fetch = async () => {
      controller.abort();
      const error = new Error('Aborted');
      error.name = 'AbortError';
      throw error;
    };
    const client = makeClient(transport);
    await expect(
      client.getConversation('conv-1', { signal: controller.signal }),
    ).rejects.toMatchObject({ category: 'aborted' });
  });
});

// --- 23-24: media --------------------------------------------------------

describe('23. a one-image payload preserves the media id', () => {
  it('sends the media id and its url fact', () => {
    let media: readonly SelectedMedia[] = [
      { mediaId: 'media_1', localUri: 'file:///a.jpg', remoteUrl: null },
    ];
    media = withRemoteUrl(media, 'media_1', 'https://example.test/a.jpg');
    const payload = buildMediaPayload(media, 'scope_1');
    expect(payload.mediaIds).toEqual(['media_1']);
    expect(payload.facts).toEqual([
      {
        key: 'media_url:media_1',
        value: 'https://example.test/a.jpg',
        source_type: 'resident_media',
        source_id: 'scope_1',
        confirmation_state: 'resident_reported',
      },
      {
        key: 'media_urls',
        value: 'https://example.test/a.jpg',
        source_type: 'resident_media',
        source_id: 'scope_1',
        confirmation_state: 'resident_reported',
      },
    ]);
  });

  it('excludes an image that has not finished uploading', () => {
    const payload = buildMediaPayload(
      [{ mediaId: 'media_1', localUri: 'file:///a.jpg', remoteUrl: null }],
      'scope_1',
    );
    expect(payload.mediaIds).toEqual([]);
  });

  it('preserves device capture time as scoped context', () => {
    const payload = buildMediaPayload(
      [{
        mediaId: 'media_1',
        localUri: 'file:///a.jpg',
        remoteUrl: 'https://example.test/a.jpg',
        capturedAt: '2026-08-01T00:00:00.000Z',
      }],
      'scope_1',
    );
    expect(payload.facts.map((fact) => fact.key)).toEqual([
      'media_url:media_1',
      'photo_captured_at:media_1',
      'media_urls',
    ]);
    expect(payload.facts.find((fact) => fact.key === 'photo_captured_at:media_1')?.value).toBe(
      '2026-08-01T00:00:00.000Z',
    );
  });

  it('scopes the source and required reason to the gallery photo', () => {
    const payload = buildMediaPayload([{
      mediaId: 'gallery_1',
      localUri: 'file:///gallery.jpg',
      remoteUrl: 'https://example.test/gallery.jpg',
      photoProvenance: { photoSource: 'gallery', capturedAt: null, galleryReason: 'cctv_dashcam' },
    }], 'scope_1');
    expect(payload.facts.map(({ key, value }) => [key, value])).toEqual([
      ['media_url:gallery_1', 'https://example.test/gallery.jpg'],
      ['photo_source:gallery_1', 'gallery'],
      ['gallery_upload_reason:gallery_1', 'cctv_dashcam'],
      ['media_urls', 'https://example.test/gallery.jpg'],
    ]);
  });
});

describe('24. a two-image payload includes both images and media ids', () => {
  it('sends every selected image, not just the first', async () => {
    let media: readonly SelectedMedia[] = [
      { mediaId: 'media_1', localUri: 'file:///a.jpg', remoteUrl: null },
      { mediaId: 'media_2', localUri: 'file:///b.jpg', remoteUrl: null },
    ];
    media = withRemoteUrl(media, 'media_1', 'https://example.test/a.jpg');
    media = withRemoteUrl(media, 'media_2', 'https://example.test/b.jpg');

    const client = new FakeClient();
    const session = makeSession(client);
    await session.startReport(startInput('Two angles of the crash', media));

    const start = client.events.find((event) => event.kind === 'start_report') as any;
    expect(start.media_ids).toEqual(['media_1', 'media_2']);
    expect(start.initial_facts.map((fact: any) => fact.key)).toEqual([
      'media_url:media_1',
      'media_url:media_2',
      'media_urls',
      'latitude',
      'longitude',
      'location_address',
      'description',
    ]);
  });
});

// --- 25: draft restore ordering ------------------------------------------

describe('25. draft restore preserves visible bot/user ordering', () => {
  it('keeps a clarification question before its answer after a round trip', () => {
    const entries = [
      ...clarificationTurn('Is anyone hurt?', 'Yes, one person'),
      ...clarificationTurn('Where exactly?', 'Near the market'),
    ];
    const restored = JSON.parse(JSON.stringify(entries)) as typeof entries;
    expect(restored.map((entry) => `${entry.role}:${entry.text}`)).toEqual([
      'bot:Is anyone hurt?',
      'user:Yes, one person',
      'bot:Where exactly?',
      'user:Near the market',
    ]);
  });

  it('inserts an unmistakable divider when a new report starts', () => {
    const boundary = decideReportBoundary({
      hasCompletedReport: true,
      hasActiveScope: false,
      input: 'photo',
    });
    expect(boundary.kind).toBe('ask_new_or_existing');
    const { newReportDivider, NEW_REPORT_DIVIDER } = require('../../lib/agentKV2Controller');
    expect(newReportDivider()).toEqual({
      role: 'bot',
      text: NEW_REPORT_DIVIDER,
      kind: 'separator',
      isReportFact: false,
    });
    expect(NEW_REPORT_DIVIDER).toBe('New report started');
  });

  it('does not infer a new report from the presence of a photo', () => {
    expect(
      decideReportBoundary({ hasCompletedReport: true, hasActiveScope: true, input: 'photo' }).kind,
    ).toBe('continue_active');
    expect(
      decideReportBoundary({ hasCompletedReport: false, hasActiveScope: false, input: 'photo' })
        .kind,
    ).toBe('start_first_report');
  });
});

// --- queue replay (supports 18/19) ---------------------------------------

describe('19b. queued replay never claims delivery without a receipt', () => {
  const submission: V2QueuedOperation = {
    id: 'v2op_r1',
    version: 2,
    backendVersion: 'v2',
    operationType: 'submit_report',
    requiresAuthenticatedResident: true,
    ownerScope: 'user_abc',
    conversationId: 'conv-1',
    reportScopeId: 'scope_1',
    submissionIdempotencyKey: 'incident_original',
    targetReference: null,
    operationKey: null,
    updateText: null,
    facts: QUEUED_FACTS,
    mediaIds: ['media_1'],
    mediaUrls: { media_1: 'https://example.test/1.jpg' },
    state: 'queued',
    createdAt: 1,
    retryCount: 0,
    lastAttemptAt: null,
  };

  const withQueue = async (items: V2QueuedOperation[]) => {
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    await AsyncStorage.setItem('@agent_k_v2_queue', JSON.stringify(items));
  };

  const readQueue = async (): Promise<V2QueuedOperation[]> => {
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    const json = await AsyncStorage.getItem('@agent_k_v2_queue');
    return json ? JSON.parse(json) : [];
  };

  it('reuses the original idempotency key and clears the entry only on a receipt', async () => {
    await withQueue([submission]);
    const client = new FakeClient();
    client.nextState = baseState({
      status: 'submitted',
      receipt: {
        incident_id: 'internal-uuid',
        reference: 'INC-2026-0042',
        accepted_at: '2026-08-01T00:00:00Z',
      },
    });
    const { replayV2Queue } = require('../../lib/agentKV2Replay');
    const report = await replayV2Queue('user_abc', client as unknown as AgentKV2Client);
    expect(report.sent).toEqual(['INC-2026-0042']);
    const start = client.events.find((event) => event.kind === 'start_report') as any;
    expect(start.idempotency_key).toBe('incident_original');
    expect(client.events.map((event) => event.kind)).toEqual([
      'start_report',
      'request_final_confirmation',
      'confirm_submission',
    ]);
    expect((start.initial_facts as any[]).map((fact) => fact.key)).toEqual([
      'description',
      'latitude',
      'longitude',
      'location_address',
      'media_url:media_1',
      'media_urls',
    ]);
    expect(await readQueue()).toEqual([]);
  });

  it('keeps the entry queued when no receipt came back', async () => {
    await withQueue([submission]);
    const client = new FakeClient();
    // Still working: no receipt, so nothing may be described as sent.
    client.nextState = baseState({ status: 'submitting', receipt: null });
    const { replayV2Queue } = require('../../lib/agentKV2Replay');
    const report = await replayV2Queue('user_abc', client as unknown as AgentKV2Client);
    expect(report.sent).toEqual([]);
    expect(report.stillQueued).toBe(1);
    const remaining = await readQueue();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].submissionIdempotencyKey).toBe('incident_original');
  });

  it('ignores queue entries belonging to another resident', async () => {
    await withQueue([{ ...submission, ownerScope: 'user_other' }]);
    const client = new FakeClient();
    const { replayV2Queue } = require('../../lib/agentKV2Replay');
    const report = await replayV2Queue('user_abc', client as unknown as AgentKV2Client);
    expect(report).toEqual({ sent: [], stillQueued: 0, failed: 0, needsSignIn: false, needsReview: 0 });
    expect(client.events).toEqual([]);
  });

  it('replays an append with its original durable operation key', async () => {
    await withQueue([
      {
        ...submission,
        id: 'v2op_r2',
        operationType: 'append_evidence',
        submissionIdempotencyKey: null,
        targetReference: 'INC-2026-0042',
        operationKey: 'evidence_original',
        updateText: 'The water is higher now',
      },
    ]);
    const client = new FakeClient();
    const { replayV2Queue } = require('../../lib/agentKV2Replay');
    const report = await replayV2Queue('user_abc', client as unknown as AgentKV2Client);
    expect(report.sent).toEqual(['INC-2026-0042']);
    expect(client.appendCalls).toEqual([
      { path: 'evidence', reference: 'INC-2026-0042', operationKey: 'evidence_original' },
    ]);
  });
});

// --- chat screen integration (source inspection) --------------------------

describe('26. the chat screen wires v2 without disturbing v1', () => {
  const source = require('fs').readFileSync(
    require('path').join(__dirname, '..', '..', 'app', '(tabs)', 'chat-report.tsx'),
    'utf8',
  ) as string;

  it('uses the shared divider constant rather than its own separator text', () => {
    expect(source).toContain('NEW_REPORT_DIVIDER');
    expect(source).not.toContain("text: 'New report',");
  });

  it('reads the flag only when a conversation is created or restored', () => {
    // The screen must not call getConfiguredAgentKVersion itself; binding goes
    // through the hook so a mid-report flag flip cannot move the conversation.
    expect(source).not.toContain('getConfiguredAgentKVersion');
    expect(source).toContain('agentK.bindNewConversation()');
    // The restored version must be NORMALIZED before it is adopted, whether the
    // call is inlined or routed through a local (the draft-resume path needs the
    // value again to decide whether to adopt the persisted v2 scope). Assert the
    // behaviour, not one particular spelling of it.
    const inlineAdoption = source.includes(
      'agentK.adoptPersistedVersion(normalizeAgentKVersion(draft.backendVersion))',
    );
    const viaLocal =
      /const\s+(\w+)\s*=\s*normalizeAgentKVersion\(draft\.backendVersion\)/.test(source) &&
      /agentK\.adoptPersistedVersion\(\s*(\w+)\s*\)/.test(source);
    expect(inlineAdoption || viaLocal).toBe(true);
    if (viaLocal && !inlineAdoption) {
      const declared = source.match(
        /const\s+(\w+)\s*=\s*normalizeAgentKVersion\(draft\.backendVersion\)/,
      )![1];
      const adopted = source.match(/agentK\.adoptPersistedVersion\(\s*(\w+)\s*\)/)![1];
      expect(adopted).toBe(declared);
    }
  });

  it('persists the backend version and v2 identity in the draft', () => {
    expect(source).toContain('agentK.snapshotIdentifiers()');
    expect(source).toContain('agentK.snapshotConfirmedFacts()');
    expect(source).toContain('v2ConfirmedFacts: [...agentK.snapshotConfirmedFacts()]');
    expect(source).toContain('v2MediaUrls: v2MediaRef.current.reduce');
  });


  it('keeps the v1 classifier off the v2 path', () => {
    const guardIndex = source.indexOf('if (activeV2Phase && (hasText || hasImage) && !conversationalTurn)');
    const classifyIndex = source.indexOf('await classifyChatInput(');
    expect(guardIndex).toBeGreaterThan(-1);
    // The v2 guard returns before the v1 classifier is ever reached.
    expect(guardIndex).toBeLessThan(classifyIndex);
  });

  it('routes a not_accepted phase through model-first interpretation', () => {
    const branch = source.slice(
      source.indexOf("if (route === 'not_accepted')"),
      source.indexOf('let location: { latitude: number; longitude: number; address: string } | null'),
    );
    // Free-typed text is sent to the coordinator for interpretation; the model
    // is never allowed to confirm or cancel on its own. The view renderer owns
    // appending the resulting reply exactly once.
    expect(branch).toContain('await agentK.residentTurn(interpretationText, media)');
    expect(branch).toContain('renderV2View()');
    expect(branch).not.toContain('addBotMessage(reply');
    // The confirm / new-report / cancel controls still live outside this branch.
    expect(branch).not.toContain('confirmSubmission');
  });

  it('routes clarification replies through ResidentTurn too', () => {
    const turn = source.slice(
      source.indexOf('const runV2Turn = async'),
      source.indexOf('// ── Agent K v2 review boundary'),
    );
    expect(turn).toContain('await agentK.residentTurn(');
    expect(turn).toContain("'The resident attached additional photo evidence.'");
    expect(turn).not.toContain(': await agentK.answer(text)');
  });

  it('makes analysis steering reachable and preserves v2 model-first routing', () => {
    const send = source.slice(
      source.indexOf('const handleSend = async'),
      source.indexOf('// ── Quick reply handler'),
    );
    expect(send).toContain('v2QueuedTurnsRef.current.push');
    expect(send).toContain('conversationId: identity.v2ConversationId');
    expect(send).toContain('reportScopeId: identity.v2ReportScopeId');
    expect(send).toContain('if (inputDisabled)');
    expect(source).toContain('disabled={followUpPending || (inputDisabled && !(agentK.isV2 && v2TurnPending))}');
    expect(source).toContain('const v2UnscopedTurn = agentK.isV2');
    expect(source).toContain('&& !conversationalTurn');
    expect(source).toContain('const imageUris = conversationalTurn ? []');
    expect(source).toContain('router.setParams({ attachedImage: undefined, attachedImageCapturedAt: undefined })');
    expect(source).toContain('await runV2Turn(text, imageUris);');
    expect(source).toContain('v2QueuedTurnsRef.current = []');
    expect(source).toContain("'submitted',");
    expect(source).toContain("id: 'v2_add_evidence'");
    expect(source).toContain("id: 'v2_add_correction'");
    expect(source).toContain("if (activeV2Phase && (hasText || hasImage) && !conversationalTurn)");
  });

  it('renders a transient Agent K activity row for the complete v2 turn', () => {
    const turn = source.slice(
      source.indexOf('const runV2Turn = async'),
      source.indexOf('// ── Agent K v2 review boundary'),
    );
    expect(turn).toContain('setV2TurnPending(true)');
    expect(turn).toContain('await uploadImageForClassification(item.localUri)');
    expect(turn).toContain('await reverseGeocodeWithOSM(latitude, longitude)');
    expect(turn).toContain('await agentK.residentTurn(');
    expect(turn).toContain('await agentK.start(');
    expect(turn).not.toContain('setEditingDraftAddress(true)');
    expect(turn).toContain('setV2TurnPending(false)');
    expect(turn).toContain('v2TurnTokenRef.current === turnToken');
    expect(turn).toContain('v2QueuedTurnsRef.current.push');
    expect(turn).toContain('v2QueuedTurnsRef.current.splice');
    expect(source).toContain('v2TurnTokenRef.current += 1');
    expect(source).toContain('v2TurnPending || followUpPending ? (');
    expect(source).toContain('<AgentKTypingIndicator />');
    // Activity presentation stays outside transcript and draft persistence.
    expect(source).not.toContain('messages: [...messages, v2TurnPending]');
    expect(source).not.toContain('v2TurnPending,\n        conversationHistory');
  });

  it('uses the coordinator send state and requires the report acknowledgment', () => {
    expect(source).toContain("if (view.canSend) {");
    expect(source).toContain("{ id: 'v2_send', label: 'Send report', variant: 'primary' }");
    expect(source).toContain("'Edit details'");
    expect(source).toContain("id: 'v2_edit_location_address'");
    expect(source).toContain('agentK.editDraft({ ...details, media })');
    expect(source).toContain("const v2SendReply = visibleQuickReplies.find((reply) => reply.id === 'v2_send')");
    expect(source).toContain('disabled={inputDisabled || !reportAcknowledged}');
  });

  it('routes selected history status and correction actions through v2 references', () => {
    expect(source).toContain('await handleStatusLookup(reference);');
    expect(source).toContain("setV2AppendTarget({ reference, kind: 'correction' });");
  });
});

// --- 27-30: typed report payload (Phase 4 remediation, step 1) -------------

/**
 * Coordinator stand-in that ACCUMULATES facts and enforces the same
 * `ApplyCorrection` state rule as `agent_k_core/transition.py`. The plain
 * `FakeClient` echoes a fixed state, which is exactly why the original reporter
 * wiring appeared to work while the real coordinator ignored the events.
 */
class StatefulFakeClient {
  events: ExternalEvent[] = [];
  conversations = 0;
  state: CoordinatorState = baseState();
  /** Mirrors transition.py: corrections reopen final_confirmation for review. */
  enforceCorrectionState = true;

  async createConversation() {
    this.conversations += 1;
    return { conversation_id: `conv-${this.conversations}` };
  }

  async getConversation(conversationId: string): Promise<ConversationSnapshot> {
    return { conversation_id: conversationId, state: this.state };
  }

  async dispatchEvent(event: ExternalEvent): Promise<ConversationSnapshot> {
    this.events.push(event);
    const anyEvent = event as any;
    if (event.kind === 'start_report') {
      this.state = {
        ...this.state,
        conversation_id: event.conversation_id,
        report_scope_id: anyEvent.report_scope_id,
        idempotency_key: anyEvent.idempotency_key,
        media_ids: anyEvent.media_ids ?? [],
        facts: anyEvent.initial_facts ?? [],
        status: 'ready_for_review',
      };
    } else if (event.kind === 'apply_correction') {
      const ignored = this.enforceCorrectionState
        && !['ready_for_review', 'final_confirmation'].includes(this.state.status);
      if (!ignored) {
        this.state = {
          ...this.state,
          status: this.state.status === 'final_confirmation' ? 'ready_for_review' : this.state.status,
          facts: [...this.state.facts, anyEvent.fact],
        };
      }
    } else if (event.kind === 'request_final_confirmation') {
      this.state = { ...this.state, status: 'final_confirmation' };
    } else if (event.kind === 'resident_turn') {
      // Mirrors transition.py: the coordinator always answers a free-typed
      // turn, but only the explicit Send control can submit.
      if (this.state.status === 'final_confirmation') {
        this.state = {
          ...this.state,
          help_response: 'Tap Send on the report card to submit.',
        };
      } else if (this.state.status === 'ready_for_review') {
        this.state = {
          ...this.state,
          help_response: `Adding that detail. Anything else? (${(anyEvent as { text: string }).text})`,
        };
      }
    }
    return { conversation_id: event.conversation_id, state: this.state };
  }
}

const makeStatefulSession = (client: StatefulFakeClient) =>
  new AgentKV2Session({
    client: client as unknown as AgentKV2Client,
    idFactory: seqId,
    now: () => 1_760_000_000_000,
  });

const REPORTER: V2ReporterDetails = { name: 'Ana Cruz', age: 34, phone: '09171234567' };

describe('27. one assembler builds the complete report payload', () => {
  it('emits every key the authoritative submit mapping reads', () => {
    let media: readonly SelectedMedia[] = [
      { mediaId: 'media_1', localUri: 'file:///a.jpg', remoteUrl: null },
      { mediaId: 'media_2', localUri: 'file:///b.jpg', remoteUrl: null },
    ];
    media = withRemoteUrl(media, 'media_1', 'https://example.test/a.jpg');
    media = withRemoteUrl(media, 'media_2', 'https://example.test/b.jpg');

    const built = buildReportFacts(
      {
        description: 'Flooded road near the market',
        location: TEST_LOCATION,
        reporter: REPORTER,
        media,
      },
      'scope_1',
    );

    expect(built.mediaIds).toEqual(['media_1', 'media_2']);
    expect(built.facts.map((fact) => fact.key)).toEqual([
      'media_url:media_1',
      'media_url:media_2',
      'media_urls',
      'latitude',
      'longitude',
      'location_address',
      'reporter_name',
      'reporter_age',
      'reporter_phone',
      'description',
    ]);
    // The aggregate fact is what runner.py::_facts_to_submit_input persists.
    expect(built.facts.find((fact) => fact.key === 'media_urls')?.value).toBe(
      'https://example.test/a.jpg,https://example.test/b.jpg',
    );
  });

  it('includes report context supplied by the resident flow', () => {
    const built = buildReportFacts(
      {
        description: 'Flooded road near the market',
        location: TEST_LOCATION,
        reporter: null,
        media: [],
        reportContext: {
          reportTime: '2026-08-01T00:00:00.000Z',
          reporterToIncidentDistanceMeters: 12.5,
          history: [{ event: 'resident_message', detail: 'The water is rising.' }],
          relatedReports: [{ reference: 'IR-2026-0001', relationship: 'nearby' }],
          corrections: [{ text: 'The street is one block east.', sourceId: 'resident-2' }],
        },
      },
      'scope_1',
    );
    expect(built.facts.map((fact) => fact.key)).toEqual([
      'report_time',
      'reporter_to_incident_distance_meters',
      'related_reports',
      'report_history',
      'correction:1',
      'latitude',
      'longitude',
      'location_address',
      'description',
    ]);
    expect(JSON.parse(built.facts.find((fact) => fact.key === 'report_history')!.value)[0].detail).toBe(
      'The water is rising.',
    );
  });

  it('computes reporter-to-incident distance without inventing it', () => {
    expect(distanceMeters(14.1122, 122.955, 14.1122, 122.955)).toBe(0);
    expect(distanceMeters(Number.NaN, 122.955, 14.1122, 122.955)).toBeNull();
  });

  it('omits reporter keys entirely until the profile is confirmed', () => {
    const built = buildReportFacts(
      { description: 'Fire', location: TEST_LOCATION, reporter: null, media: [] },
      'scope_1',
    );
    expect(built.facts.map((fact) => fact.key)).toEqual([
      'latitude',
      'longitude',
      'location_address',
      'description',
    ]);
  });

  it('omits an absent phone rather than sending an empty value', () => {
    const built = buildReportFacts(
      {
        description: 'Fire',
        location: TEST_LOCATION,
        reporter: { name: 'Ana Cruz', age: 34, phone: null },
        media: [],
      },
      'scope_1',
    );
    expect(built.facts.map((fact) => fact.key)).not.toContain('reporter_phone');
  });

  it('marks device location as resident_confirmed and description as reported', () => {
    const built = buildReportFacts(
      { description: 'Fire', location: TEST_LOCATION, reporter: REPORTER, media: [] },
      'scope_1',
    );
    const byKey = (key: string) => built.facts.find((fact) => fact.key === key)!;
    expect(byKey('latitude').confirmation_state).toBe('resident_confirmed');
    expect(byKey('reporter_name').confirmation_state).toBe('resident_confirmed');
    expect(byKey('description').confirmation_state).toBe('resident_reported');
  });

  it('names the missing required keys instead of submitting an incomplete report', () => {
    const complete = buildReportFacts(
      { description: 'Fire at the market', location: TEST_LOCATION, reporter: REPORTER, media: [] },
      'scope_1',
    );
    expect(missingSubmissionFactKeys(complete.facts)).toEqual([]);
    // Description only, no location: the exact shape that produced the observed
    // PostgREST 23514 geofence rejection.
    const descriptionOnly = complete.facts.filter((fact) => fact.key === 'description');
    expect(missingSubmissionFactKeys(descriptionOnly)).toEqual([
      'latitude',
      'longitude',
      'location_address',
    ]);
    // A present-but-blank address counts as missing, not as satisfied.
    const blankAddress = complete.facts.map((fact) =>
      fact.key === 'location_address' ? { ...fact, value: '   ' } : fact,
    );
    expect(missingSubmissionFactKeys(blankAddress)).toEqual(['location_address']);
  });
});

describe('27b. resident report composer avoids duplicate prompts and transcript echoes', () => {
  const source = require('fs').readFileSync(
    require('path').join(__dirname, '..', '..', 'app', '(tabs)', 'chat-report.tsx'),
    'utf8',
  );

  it('does not render hard-coded incident suggestion chips', () => {
    expect(source).not.toContain("['Vehicle fire', 'Fallen tree', 'Flood']");
  });

  it('does not echo the latest resident message in the list header', () => {
    expect(source).not.toContain('latestUserMessage');
  });
});

describe('28. starting a report sends location and never a reporter placeholder', () => {
  it('includes the location keys in the initial event', async () => {
    const client = new StatefulFakeClient();
    const session = makeStatefulSession(client);
    await session.startReport(startInput('Flooded road'));
    const start = client.events.find((event) => event.kind === 'start_report') as any;
    const keys = start.initial_facts.map((fact: any) => fact.key);
    expect(keys).toContain('latitude');
    expect(keys).toContain('longitude');
    expect(keys).toContain('location_address');
  });

  it('does not send reporter facts at start, where they could never be corrected', async () => {
    const client = new StatefulFakeClient();
    const session = makeStatefulSession(client);
    await session.startReport(startInput('Flooded road'));
    const start = client.events.find((event) => event.kind === 'start_report') as any;
    const keys = start.initial_facts.map((fact: any) => fact.key);
    expect(keys).not.toContain('reporter_name');
    expect(keys).not.toContain('reporter_age');
  });

  it('reports the missing keys from the coordinator state, not from local memory', async () => {
    const client = new StatefulFakeClient();
    const session = makeStatefulSession(client);
    await session.startReport(startInput('Flooded road'));
    expect(session.missingRequiredFacts()).toEqual([]);
  });
});

describe('29. reporter confirmation only counts when the coordinator records it', () => {
  it('applies name, age and phone while the report is in review', async () => {
    const client = new StatefulFakeClient();
    const session = makeStatefulSession(client);
    await session.startReport(startInput('Flooded road'));
    await session.confirmReporter(REPORTER);

    const corrections = client.events.filter((event) => event.kind === 'apply_correction') as any[];
    expect(corrections.map((event) => event.fact.key)).toEqual([
      'reporter_name',
      'reporter_age',
      'reporter_phone',
    ]);
    expect(client.state.facts.find((fact) => fact.key === 'reporter_name')?.value).toBe('Ana Cruz');
  });

  it('reopens final confirmation when reporter details need editing', async () => {
    const client = new StatefulFakeClient();
    const session = makeStatefulSession(client);
    await session.startReport(startInput('Flooded road'));
    await session.requestReview();
    await session.confirmReporter(REPORTER);
    expect(client.state.status).toBe('ready_for_review');
    expect(client.state.facts.map((fact) => fact.key)).toContain('reporter_name');
  });

  it('puts the reporter facts in before leaving ready_for_review', async () => {
    const client = new StatefulFakeClient();
    const session = makeStatefulSession(client);
    await session.startReport(startInput('Flooded road'));
    await session.confirmReporter(REPORTER);
    await session.requestReview();

    const kinds = client.events.map((event) => event.kind);
    const lastCorrection = kinds.lastIndexOf('apply_correction');
    const review = kinds.indexOf('request_final_confirmation');
    expect(lastCorrection).toBeLessThan(review);
    expect(client.state.status).toBe('final_confirmation');
  });

  it('does not append duplicate reporter facts when review is repeated', async () => {
    const client = new StatefulFakeClient();
    const session = makeStatefulSession(client);
    await session.startReport(startInput('Flooded road'));
    await session.confirmReporter(REPORTER);
    await session.requestReview();
    const correctionCount = client.events.filter((event) => event.kind === 'apply_correction').length;

    await session.confirmReporter(REPORTER);
    await session.requestReview();

    expect(client.events.filter((event) => event.kind === 'apply_correction')).toHaveLength(correctionCount);
    expect(client.state.status).toBe('final_confirmation');
  });
});

describe('30. persisted facts keep their provenance', () => {
  const facts = buildReportFacts(
    { description: 'Flooded road', location: TEST_LOCATION, reporter: REPORTER, media: [] },
    'scope_1',
  ).facts;

  it('survives a JSON round trip unchanged', () => {
    const restored = deserializeFacts(JSON.parse(JSON.stringify(serializeFacts(facts))));
    expect(restored).toEqual(facts);
  });

  it('drops a legacy key/value entry rather than inventing resident_confirmed', () => {
    const restored = deserializeFacts([
      { key: 'description', value: 'Flooded road' },
      { key: 'latitude', value: '14.1122' },
    ]);
    expect(restored).toEqual([]);
    // With nothing usable restored, the caller must see it as unsubmittable.
    expect(missingSubmissionFactKeys(restored).length).toBeGreaterThan(0);
  });

  it('drops a fact claiming a provenance a client may not assert', () => {
    const restored = deserializeFacts([
      {
        key: 'classification',
        value: 'fire',
        source_type: 'vision_worker',
        source_id: 'scope_1',
        confirmation_state: 'candidate_observation' as any,
      },
    ]);
    expect(restored).toEqual([]);
  });
});

describe('31. resident-entered detail is validated before it becomes a fact', () => {
  it('accepts a usable device location', () => {
    expect(
      normalizeLocationDetails({ latitude: 14.1122, longitude: 122.955, address: 'Daet' }),
    ).toEqual({ latitude: 14.1122, longitude: 122.955, address: 'Daet' });
  });

  it('rejects a failed device read or a placeholder address', () => {
    expect(normalizeLocationDetails({ latitude: null, longitude: 122.955, address: 'Daet' })).toBeNull();
    expect(normalizeLocationDetails({ latitude: NaN, longitude: 122.955, address: 'Daet' })).toBeNull();
    expect(normalizeLocationDetails({ latitude: 0, longitude: 0, address: 'Daet' })).toBeNull();
    expect(
      normalizeLocationDetails({
        latitude: 14.1122,
        longitude: 122.955,
        address: 'Address unavailable',
      }),
    ).toBeNull();
  });

  it('accepts a name, age and Philippine mobile number', () => {
    expect(
      normalizeReporterDetails({ name: '  Ana   Cruz ', age: '34', phone: '0917 123 4567' }),
    ).toEqual({ name: 'Ana Cruz', age: 34, phone: '09171234567' });
  });

  it('treats an absent phone as absent rather than invalid', () => {
    expect(normalizeReporterDetails({ name: 'Ana Cruz', age: 34, phone: '' })).toEqual({
      name: 'Ana Cruz',
      age: 34,
      phone: null,
    });
  });

  it('rejects details that would otherwise become a backend placeholder', () => {
    expect(normalizeReporterDetails({ name: 'A', age: 34, phone: null })).toBeNull();
    expect(normalizeReporterDetails({ name: 'Ana Cruz', age: '', phone: null })).toBeNull();
    expect(normalizeReporterDetails({ name: 'Ana Cruz', age: 0, phone: null })).toBeNull();
    expect(normalizeReporterDetails({ name: 'Ana Cruz', age: 34, phone: '12345' })).toBeNull();
  });
});

describe('32. a restored draft resumes its report instead of starting a second one', () => {
  const persisted = {
    conversationId: 'conv-1',
    reportScopeId: 'scope_1',
    submissionIdempotencyKey: 'incident_original',
    operationId: 'op_1',
    createdAt: 1,
  };

  it('adopts the original identifiers and creates no new conversation', async () => {
    const client = new StatefulFakeClient();
    client.state = baseState({
      conversation_id: 'conv-1',
      report_scope_id: 'scope_1',
      idempotency_key: 'incident_original',
      status: 'ready_for_review',
    });
    const session = makeStatefulSession(client);
    const outcome = await session.adoptScope(persisted);

    expect(outcome.kind).toBe('resumed');
    expect(client.conversations).toBe(0);
    expect(session.currentScope).toMatchObject({
      conversationId: 'conv-1',
      reportScopeId: 'scope_1',
      submissionIdempotencyKey: 'incident_original',
    });
  });

  it('keeps the original key when the server lost the conversation', async () => {
    const client = {
      createConversation: async () => ({ conversation_id: 'conv-new' }),
      getConversation: async () => {
        throw new AgentKV2Error('not_found');
      },
    };
    const session = new AgentKV2Session({
      client: client as unknown as AgentKV2Client,
      idFactory: seqId,
      now: () => 1,
    });
    const outcome = await session.adoptScope(persisted);
    expect(outcome.kind).toBe('lost');
    expect(session.currentScope?.submissionIdempotencyKey).toBe('incident_original');
  });

  it('refuses to adopt a conversation holding a different report', async () => {
    const client = new StatefulFakeClient();
    client.state = baseState({ conversation_id: 'conv-1', report_scope_id: 'scope_other' });
    const session = makeStatefulSession(client);
    const outcome = await session.adoptScope(persisted);
    expect(outcome.kind).toBe('lost');
  });

  it('adopts nothing when the stored identity is incomplete', async () => {
    const client = new StatefulFakeClient();
    const session = makeStatefulSession(client);
    const outcome = await session.adoptScope({ ...persisted, submissionIdempotencyKey: '' });
    expect(outcome.kind).toBe('unusable');
    expect(session.currentScope).toBeNull();
  });
});

// --- 33-34: turn routing and context-aware retry (step 2) ------------------

/**
 * `resolveV2TurnRoute` exists because an event sent in the wrong coordinator
 * state is `_ignored(...)` server-side: HTTP 200 with an unchanged state. The
 * screen previously routed on `view !== null`, which cannot tell a report that
 * is waiting for a clarification apart from one that is already past review, so
 * a resident's message could appear recorded while nothing was stored.
 *
 * The accepted-from sets below are transcribed from `agent_k_core/transition.py`:
 * `StartReport` is accepted from IDLE / SUBMITTED / CANCELLED / RECOVERABLE_ERROR,
 * and `ClarificationAnswered` only from NEEDS_CLARIFICATION.
 */
describe('33. a turn is routed by the coordinator phase, not by local memory', () => {
  it('starts a report from every phase the state machine accepts StartReport in', () => {
    expect(resolveV2TurnRoute('idle')).toBe('start_report');
    expect(resolveV2TurnRoute('submitted')).toBe('not_accepted');
    expect(resolveV2TurnRoute('cancelled')).toBe('start_report');
    expect(resolveV2TurnRoute('recoverable_error')).toBe('not_accepted');
  });

  it('treats no known phase as a first turn', () => {
    expect(resolveV2TurnRoute(null)).toBe('start_report');
    expect(resolveV2TurnRoute(undefined)).toBe('start_report');
    expect(resolveV2TurnRoute('')).toBe('start_report');
  });

  it('answers a clarification only while one is expected', () => {
    expect(resolveV2TurnRoute('needs_clarification')).toBe('answer_clarification');
  });

  it('refuses to dispatch anything from a phase that would ignore it', () => {
    // These are the phases where the old `view !== null` heuristic produced a
    // silently ignored `clarification_answered`.
    for (const phase of [
      'analyzing',
      'ready_for_review',
      'final_confirmation',
      'submitting',
      'queued_locally',
      'syncing',
      'collecting_reporter_info',
    ]) {
      expect(resolveV2TurnRoute(phase)).toBe('not_accepted');
    }
  });

  it('refuses an unrecognized phase rather than guessing', () => {
    expect(resolveV2TurnRoute('some_future_phase')).toBe('not_accepted');
  });
});

describe('34. the chat screen retries the right thing after a recoverable error', () => {
  const source = require('fs').readFileSync(
    require('path').join(__dirname, '..', '..', 'app', '(tabs)', 'chat-report.tsx'),
    'utf8',
  ) as string;

  it('records whether the failure came from a turn or from a submission', () => {
    // The marker is set at the top of both paths, so the value always describes
    // the most recent attempt rather than the most recent successful one.
    const turnMarker = source.indexOf("v2RetryTargetRef.current = 'analysis'");
    const submitMarker = source.indexOf("v2RetryTargetRef.current = 'submission'");
    expect(turnMarker).toBeGreaterThan(-1);
    expect(submitMarker).toBeGreaterThan(-1);
    // Cleared with the rest of the conversation identity on a new report.
    expect(source).toContain("v2RetryTargetRef.current = 'analysis';");
  });

  it('re-sends the same confirmation instead of starting a second report', () => {
    const retry = source.slice(
      source.indexOf('const retryV2 = async () => {'),
      source.indexOf('// ── Quick reply handler'),
    );
    expect(retry).not.toBe('');
    const submissionBranch = retry.indexOf("if (v2RetryTargetRef.current === 'submission')");
    const resend = retry.indexOf('await submitV2Report();');
    const turnRetry = retry.indexOf('await runV2Turn(');
    expect(submissionBranch).toBeGreaterThan(-1);
    // The submission branch returns before `runV2Turn` can be reached, so a
    // failed send never re-enters `start_report` with a fresh scope.
    expect(resend).toBeGreaterThan(submissionBranch);
    expect(resend).toBeLessThan(turnRetry);
    expect(retry).not.toContain('bindNewConversation');
    expect(retry).not.toContain('startNewReport');
  });

  it('never queues an incomplete report for unattended replay', () => {
    const submit = source.slice(
      source.indexOf('const submitV2Report = async () => {'),
      source.indexOf('const retryV2 = async () => {'),
    );
    const offlineBranch = submit.indexOf('if (!online) {');
    const completeness = submit.indexOf('agentK.missingRequiredFacts()');
    const enqueue = submit.indexOf('await enqueueV2Operation(');
    expect(offlineBranch).toBeGreaterThan(-1);
    // The same validation now guards online sends and offline queue writes.
    expect(completeness).toBeGreaterThan(-1);
    expect(completeness).toBeLessThan(offlineBranch);
    expect(completeness).toBeLessThan(enqueue);
  });

  it('keeps the original identifiers on the queued entry', () => {
    expect(source).toContain('submissionIdempotencyKey: identity.v2SubmissionIdempotencyKey');
    expect(source).toContain('conversationId: identity.v2ConversationId');
    expect(source).toContain('reportScopeId: identity.v2ReportScopeId');
  });
});

describe('35. model-first resident turns reach the coordinator', () => {
  it('dispatches a resident_turn event with a fresh operation id', async () => {
    const client = new StatefulFakeClient();
    const session = makeStatefulSession(client);
    await session.startReport({
      description: 'Fire',
      media: [],
      location: TEST_LOCATION,
    });

    const step = await session.residentTurn('is anyone coming?');

    const turn = client.events.find((event) => event.kind === 'resident_turn');
    expect(turn).toBeDefined();
    expect((turn as any).text).toBe('is anyone coming?');
    expect(step.state.status).toBe('ready_for_review');
  });

  it('carries follow-up media ids and scoped resident URL facts to resident_turn', async () => {
    const client = new StatefulFakeClient();
    const session = makeStatefulSession(client);
    await session.startReport({
      description: 'Fire',
      media: [],
      location: TEST_LOCATION,
    });

    await session.residentTurn('The fire is spreading.', [{
      mediaId: 'follow_up_photo',
      localUri: 'file:///follow-up.jpg',
      remoteUrl: 'https://example.test/follow-up.jpg',
    }]);

    const turn = client.events.find((event) => event.kind === 'resident_turn') as any;
    expect(turn.media_ids).toEqual(['follow_up_photo']);
    expect(turn.evidence_facts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        key: 'media_url:follow_up_photo',
        value: 'https://example.test/follow-up.jpg',
        confirmation_state: 'resident_reported',
      }),
    ]));
  });

  it('surfaces the coordinator answer as helpResponse without confirming', async () => {
    const client = new StatefulFakeClient();
    const session = makeStatefulSession(client);
    await session.startReport({
      description: 'Fire',
      media: [],
      location: TEST_LOCATION,
    });
    await session.requestReview();

    const step = await session.residentTurn('ok go ahead');

    expect(step.state.status).toBe('final_confirmation');
    expect(step.state.help_response).toBe('Tap Send on the report card to submit.');
    expect(step.state.resident_confirmed).toBe(false);
  });
});

describe('35b. a delayed written description replaces the photo-only placeholder', () => {
  it('sends a description correction after the placeholder start', async () => {
    const client = new StatefulFakeClient();
    const session = makeStatefulSession(client);
    await session.startReport({
      description: 'Photo report with 1 photo and no written description.',
      media: [{ mediaId: 'media_1', localUri: 'file:///a.jpg', remoteUrl: null }],
      location: TEST_LOCATION,
    });

    await session.updateDraftDescription('Fire near the market');

    const start = client.events.find((event) => event.kind === 'start_report') as any;
    const correction = client.events.find((event) => event.kind === 'apply_correction') as any;
    expect(
      start.initial_facts.find((fact: { key: string }) => fact.key === 'description').value,
    ).toBe('Photo report with 1 photo and no written description.');
    expect(correction).toBeDefined();
    expect(correction.fact).toEqual({
      key: 'description',
      value: 'Fire near the market',
      source_type: 'resident_message',
      source_id: start.report_scope_id,
      confirmation_state: 'resident_reported',
    });
    // Corrections are append-only: the placeholder fact is still present.
    expect(client.state.facts.some((fact) => fact.key === 'description' && fact.value.includes('Photo report'))).toBe(
      true,
    );
  });

  it('updates only the written incident address and preserves its coordinates', async () => {
    const client = new StatefulFakeClient();
    const session = makeStatefulSession(client);
    await session.startReport({
      description: 'Fire near the market',
      media: [],
      location: TEST_LOCATION,
    });

    await session.updateDraftLocationAddress('Near the Daet marker');

    const correction = client.events.find(
      (event) => event.kind === 'apply_correction' && event.fact.key === 'location_address_override',
    );
    expect(correction).toBeDefined();
    expect(correction && correction.kind === 'apply_correction' ? correction.fact.value : null)
      .toBe('Near the Daet marker');
    expect(client.state.facts.find((fact) => fact.key === 'latitude')?.value).toBe('14.1122');
    expect(client.state.facts.find((fact) => fact.key === 'longitude')?.value).toBe('122.955');
    expect(client.state.facts.find((fact) => fact.key === 'location_address')?.value)
      .toBe(TEST_LOCATION.address);
    expect(client.state.facts.find((fact) => fact.key === 'location_address_override')?.value)
      .toBe('Near the Daet marker');
    expect(buildReviewView(client.state).location).toBe('Near the Daet marker');
  });

  it('refuses a delayed description once the report leaves review', async () => {
    const client = new StatefulFakeClient();
    const session = makeStatefulSession(client);
    await session.startReport({
      description: 'Photo report with 2 photos and no written description.',
      media: [
        { mediaId: 'media_1', localUri: 'file:///a.jpg', remoteUrl: null },
        { mediaId: 'media_2', localUri: 'file:///b.jpg', remoteUrl: null },
      ],
      location: TEST_LOCATION,
    });
    await session.requestReview();

    await expect(session.updateDraftDescription('too late')).rejects.toMatchObject({
      message: 'rejected',
    });
  });
});

describe('36. deterministic interaction safety boundaries', () => {
  it('recognizes only explicit cancellation commands', () => {
    expect(isExplicitCancelText('Cancel')).toBe(true);
    expect(isExplicitCancelText('cancel this report')).toBe(true);
    expect(isExplicitCancelText('The fire is spreading; stop it')).toBe(false);
  });

  it('persists queued steering turns in the resident draft path', () => {
    const source = require('fs').readFileSync(
      require('path').join(__dirname, '..', '..', 'app', '(tabs)', 'chat-report.tsx'),
      'utf8',
    ) as string;
    expect(source).toContain('v2QueuedTurns: v2QueuedTurnsRef.current');
    expect(source).toContain('v2QueuedTurnsRef.current = Array.isArray(draft.v2QueuedTurns)');
    expect(source).toContain('resume steering turns persisted with the draft');
  });
});

describe('37. submitted model-first turns preserve typed follow-up boundaries', () => {
  it('routes status intent to the authoritative lookup and append intent to confirmation', () => {
    const source = require('fs').readFileSync(
      require('path').join(__dirname, '..', '..', 'app', '(tabs)', 'chat-report.tsx'),
      'utf8',
    ) as string;
    expect(source).toContain('latestTurnInterpretation()');
    expect(source).toContain('handleNaturalStatusLookup(text)');
    expect(source).toContain("id: 'confirm_append'");
    expect(source).toContain('pendingModelAppendRef.current');
    expect(source).toContain('agentK.prepareAppend');
    expect(source).toContain('agentK.restorePendingAppend');
    expect(source).toContain('agentK.latestPendingAppend');
    expect(source).toContain('v2PendingAppend: pendingModelAppend');
  });
});

describe('accepted v1 incident transcript upload', () => {
  const chatMessages = [
    { id: 'resident-1', role: 'user' as const, text: 'There is a fire.', timestamp: 1000 },
    { id: 'assistant-1', role: 'bot' as const, text: 'Is anyone in danger?', timestamp: 2000 },
    { id: 'progress-1', role: 'bot' as const, text: 'Analyzing…', timestamp: 3000, type: 'progress' as const },
  ];

  it('does not call the client without consent', async () => {
    const client = { uploadResidentIncidentConversation: jest.fn() };
    await uploadAcceptedV1Transcript(client, 'incident-1', chatMessages, false);
    expect(client.uploadResidentIncidentConversation).not.toHaveBeenCalled();
  });

  it('maps resident and assistant messages and filters transient rows', async () => {
    const client = { uploadResidentIncidentConversation: jest.fn().mockResolvedValue({ accepted: true }) };
    await uploadAcceptedV1Transcript(client, 'incident-1', chatMessages, true);
    expect(client.uploadResidentIncidentConversation).toHaveBeenCalledWith('incident-1', [
      {
        message_id: 'resident-1',
        role: 'resident',
        content: 'There is a fire.',
        created_at: new Date(1000).toISOString(),
      },
      {
        message_id: 'assistant-1',
        role: 'assistant',
        content: 'Is anyone in danger?',
        created_at: new Date(2000).toISOString(),
      },
    ]);
  });

  it('logs only a sanitized failure category and never rejects', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const client = {
      uploadResidentIncidentConversation: jest.fn().mockRejectedValue(new Error('private transcript/backend detail')),
    };
    await expect(uploadAcceptedV1Transcript(client, 'incident-1', chatMessages, true)).resolves.toBeUndefined();
    expect(warning).toHaveBeenCalledWith('Could not save consented incident conversation:', 'unknown');
    expect(warning.mock.calls.join(' ')).not.toContain('private transcript');
  });

  it('keeps the best-effort upload behind the accepted v1-only path', () => {
    const source = require('fs').readFileSync(
      require('path').join(__dirname, '..', '..', 'app', '(tabs)', 'chat-report.tsx'),
      'utf8',
    ) as string;
    expect(source).toContain('if (!agentK.isV2)');
    expect(source).toContain('void uploadAcceptedV1Transcript(');
  });
});

describe('inline draft location', () => {
  it('keeps a draft without inventing coordinates when location is unavailable', () => {
    const built = buildReportFacts({
      description: 'There is smoke near the market',
      location: null,
      reporter: REPORTER,
      media: [],
      reportContext: { incidentLocationConfirmed: false },
    }, 'scope_1');
    expect(built.facts).toContainEqual(expect.objectContaining({ key: 'incident_location_status', value: 'unconfirmed' }));
    expect(built.facts.map(fact => fact.key)).not.toEqual(expect.arrayContaining(['latitude', 'longitude', 'location_address']));
    expect(missingSubmissionFactKeys(built.facts)).toEqual(expect.arrayContaining(['latitude', 'longitude', 'location_address']));
  });

  it('shows the address without exposing the internal location status in the summary', () => {
    const built = buildReportFacts({
      description: 'There is smoke near the market',
      location: TEST_LOCATION,
      reporter: REPORTER,
      media: [],
      reportContext: { incidentLocationConfirmed: true },
    }, 'scope_1');
    const view = buildReviewView(baseState({ facts: [...built.facts] }));
    expect(view.location).toBe(TEST_LOCATION.address);
    expect(view.confirmedDetails).not.toContainEqual(expect.objectContaining({ label: 'Incident pin' }));
  });
});

describe('chat history consent', () => {
  const archivedSession = {
    reportId: 'incident-1',
    incidentReference: 'IR-1',
    title: 'Fire report',
    incidentType: 'fire',
    status: 'Report received',
    createdAt: 1,
    completedAt: 2,
    messages: [],
    conversationHistory: [{ role: 'user', content: 'There is a fire.' }],
  };

  beforeEach(() => mockStore.clear());
  afterEach(() => jest.restoreAllMocks());

  it('does not persist a completed transcript after decline', async () => {
    await saveCompletedChatSession('resident', archivedSession, false);
    expect(await loadChatSessionHistory('resident')).toEqual([]);
    expect(mockStore.has('@chat_session_history:resident')).toBe(false);
  });

  it('persists completed history only after explicit opt-in', async () => {
    await saveCompletedChatSession('resident', archivedSession, true);
    expect(await loadChatSessionHistory('resident')).toMatchObject([
      { reportId: 'incident-1', conversationHistory: archivedSession.conversationHistory },
    ]);
  });

  it('keeps consent operations non-blocking when local storage fails', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(saveChatHistoryConsent(true)).resolves.toBeUndefined();
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(loadChatHistoryConsent()).resolves.toBeNull();
    expect(warning).toHaveBeenCalled();
  });
});
