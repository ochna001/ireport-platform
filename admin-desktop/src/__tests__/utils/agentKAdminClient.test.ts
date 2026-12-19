import { describe, expect, it, vi } from 'vitest';
import { createAgentKAdminClient, resolveAgentKAdminConfig } from '../../main/agentKAdminClient';

describe('Agent K v2 Admin boundary client', () => {
  it('uses the cloud v2 boundary and never falls back to AI_WORKER_URL', () => {
    expect(resolveAgentKAdminConfig({ AI_WORKER_URL: 'http://127.0.0.1:8011' } as any)).toEqual({
      baseUrl: 'https://agent-k-v2.example.com', serviceKey: '', enabled: true,
    });
    expect(resolveAgentKAdminConfig({
      AGENT_K_V2_ADMIN_URL: 'http://127.0.0.1:8011/',
      AGENT_K_V2_ADMIN_API_KEY: 'secret',
    } as any)).toEqual({ baseUrl: 'http://127.0.0.1:8011', serviceKey: 'secret', enabled: true });
  });

  it('sends the human session without requiring a distributed service key', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ advisory_only: true, triage: {} }) });
    const client = createAgentKAdminClient({
      config: { baseUrl: 'http://127.0.0.1:8011', enabled: true },
      getAccessToken: async () => 'user-session', fetchImpl,
    });
    await client.reanalyzeIncident('incident/1');
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:8011/v1/admin/incidents/incident%2F1/reanalyze',
      expect.objectContaining({ headers: expect.objectContaining({
        Authorization: 'Bearer user-session',
      }) }),
    );
    expect(fetchImpl.mock.calls[0][1].headers).not.toHaveProperty('X-API-Key');
  });

  it('loads a consented incident conversation from the admin boundary', async () => {
    const conversation = {
      incident_id: 'incident/1',
      transcript: {
        conversation_id: 'conversation-1',
        consented_at: '2026-08-01T10:00:00Z',
        expires_at: '2026-08-08T10:00:00Z',
        messages: [{ event_id: 'event-1', role: 'resident', content: 'There is smoke.', created_at: '2026-08-01T10:01:00Z' }],
      },
    };
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => conversation });
    const client = createAgentKAdminClient({
      config: { baseUrl: 'http://127.0.0.1:8011', enabled: true },
      getAccessToken: async () => 'user-session', fetchImpl,
    });

    await expect(client.getConversationTranscript('incident/1')).resolves.toEqual(conversation);
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:8011/v1/admin/incidents/incident%2F1/conversation',
      expect.objectContaining({ method: 'GET', headers: expect.objectContaining({ Authorization: 'Bearer user-session' }) }),
    );
  });

  it('fails closed without configuration or any credential', async () => {
    const fetchImpl = vi.fn();
    const unconfigured = createAgentKAdminClient({
      config: { baseUrl: '', serviceKey: '', enabled: false }, getAccessToken: async () => 'token', fetchImpl,
    });
    await expect(unconfigured.getTriage('1')).rejects.toThrow('not configured');
    const noSession = createAgentKAdminClient({
      config: { baseUrl: 'http://v2', enabled: true }, getAccessToken: async () => '', fetchImpl,
    });
    await expect(noSession.getTriage('1')).rejects.toThrow('Sign in again');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reads the full versioned assessment from the v2 boundary', async () => {
    const assessment = {
      incident_id: 'incident-1',
      assessments: [{ assessment_version: 1, is_current: true, created_at: '2026-08-08T00:00:00Z' }],
      views: {
        admin: {
          version: 1,
          is_current: true,
          overview: 'Visible smoke column',
          likely_incident_type: 'fire',
          severity: 4,
          confidence: 'high',
          reasoning: [],
          photo_findings: [],
          verification_flags: [],
        },
      },
      related_reports: [],
      advisory_only: true,
      source: 'agent-k-v2',
    };
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => assessment });
    const client = createAgentKAdminClient({
      config: { baseUrl: 'http://127.0.0.1:8011', serviceKey: 'service-secret', enabled: true },
      getAccessToken: async () => 'user-session', fetchImpl,
    });
    const result = await client.getAssessment('incident-1');
    expect(result.advisory_only).toBe(true);
    expect(result.views.admin?.overview).toBe('Visible smoke column');
    expect(result.assessments?.[0]?.assessment_version).toBe(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:8011/v1/admin/incidents/incident-1/assessment',
      expect.objectContaining({ method: 'GET', headers: expect.objectContaining({
        Authorization: 'Bearer user-session',
      }) }),
    );
    expect(fetchImpl.mock.calls[0][1].headers).not.toHaveProperty('X-API-Key');
  });

  it('uses only service authentication for the configured local PIN host', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    const client = createAgentKAdminClient({
      config: { baseUrl: 'http://v2', serviceKey: 'local-key', enabled: true }, getAccessToken: async () => '', fetchImpl,
    });
    await client.getTriage('1');
    expect(fetchImpl.mock.calls[0][1].headers).toHaveProperty('X-API-Key', 'local-key');
    expect(fetchImpl.mock.calls[0][1].headers).not.toHaveProperty('Authorization');
  });

  it('does not use a host key when the human session lookup rejects', async () => {
    const fetchImpl = vi.fn();
    const client = createAgentKAdminClient({
      config: { baseUrl: 'http://v2', serviceKey: 'local-key', enabled: true },
      getAccessToken: async () => { throw new Error('Session expired'); }, fetchImpl,
    });
    await expect(client.getTriage('1')).rejects.toThrow('Session expired');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
