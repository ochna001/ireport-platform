jest.mock('../../lib/callAiWorker', () => ({
  fetchResidentAI: (path: string, init: RequestInit) => fetch(`http://127.0.0.1:8000${path}`, init),
}));

import { classifyChatInput } from '../../lib/chatClassifier';

describe('chat classifier local responses', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('answers a bare greeting locally without calling the AI worker', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({}),
    } as Response);

    const result = await classifyChatInput({ text: 'hello' });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.is_emergency).toBe(false);
    expect(result.chat_response).toContain('iReport assistant');
  });

  it('keeps an unfamiliar incident description out of the greeting path', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'ok',
        recommended_agency: 'mdrrmo',
        severity: 2,
        incident_type: 'fallen_tree',
        summary: 'A branch fell.',
        suggested_description: 'may nahulog na sanga',
        is_emergency: false,
        chat_response: 'Is the branch blocking a road or putting anyone in danger?',
      }),
    } as Response);

    const result = await classifyChatInput({ text: 'may nahulog na sanga' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:8000/v2/chat/classify');
    expect(result.chat_response).toBe('Is the branch blocking a road or putting anyone in danger?');
    expect(result.chat_response).not.toContain("Hi! I'm your iReport assistant");
  });

  it('preserves the v2 no-agency safety contract', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'ok',
        emergency_state: 'insufficient_information',
        routing_state: 'held_for_review',
        suggested_agencies: [],
        severity: null,
        incident_type: 'unknown',
        summary: 'More information is needed.',
        suggested_description: 'Please help',
        is_emergency: false,
      }),
    } as Response);

    const result = await classifyChatInput({ text: 'Please help' });
    expect(result.recommended_agency).toBe('unknown');
    expect(result.severity).toBeNull();
    expect(result.routing_state).toBe('held_for_review');
  });

  it('normalizes the Agent K v2 resident contract for the chat UI', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'ok',
        emergency_state: 'confirmed_emergency',
        routing_state: 'suggested',
        suggested_agencies: [{ agency_code: 'bfp', role: 'primary' }],
        severity: 4,
        incident_type: 'fire',
        summary: 'A house is on fire.',
        suggested_description: 'May sunog sa bahay.',
        resident_reply: 'I understood this as a current fire report.',
        reporter_info: { reporter_age: '31', reporter_phone: '09171234567' },
      }),
    } as Response);

    const result = await classifyChatInput({ text: 'May sunog sa bahay.' });

    expect(result.recommended_agency).toBe('bfp');
    expect(result.chat_response).toBe('I understood this as a current fire report.');
    expect(result.agency_suggestions).toEqual([{ agency_code: 'bfp', role: 'primary' }]);
    expect(result.reporter_age).toBe('31');
    expect(result.reporter_phone).toBe('09171234567');
  });
});
