export interface AgentKAdminConfig {
  baseUrl: string;
  serviceKey?: string;
  enabled: boolean;
}

const DEFAULT_AGENT_K_V2_ADMIN_URL = 'https://agent-k-v2.example.com';

export interface CallSummaryRequest {
  transcript: Array<{ speaker?: string; text?: string }> | string;
  reporter_name?: string;
  reporter_phone?: string;
  incident_location?: string;
  reporter_location?: string;
  dispatcher_notes?: string;
  call_started_at?: string;
  call_ended_at?: string;
}

export interface CallSummaryDraft {
  description: string;
  hazards: string[];
  severity?: number | null;
  confidence?: number | null;
  missing_info: string[];
  rationale?: string | null;
  draft_status: 'review_required';
}

export interface AdvisoryTriage {
  incident_id: string;
  assessment_version: number;
  incident_type?: string | null;
  emergency_state: 'confirmed_emergency' | 'possible_emergency' | 'non_emergency' | 'insufficient_information';
  summary?: string | null;
  hazards: string[];
  missing_information: string[];
  confidence?: number | null;
  severity?: number | null;
  urgency?: string | null;
  dispatch_priority?: number | null;
  assessment_source: 'ai';
  is_current: boolean;
  created_at: string;
  related_reports?: RelatedReportEvidence[];
}

export interface RelatedReportEvidence {
  reference: string;
  relationship_category: 'corroborating_report' | 'possible_duplicate' | 'potentially_unrelated_nearby_report';
  summary: string;
  incident_type?: string | null;
  status?: string | null;
  distance_meters?: number | null;
  minutes_apart: number;
  description_similarity: number;
  visual_similarity?: number | null;
  shared_landmarks: string[];
  matching_signals: string[];
  reported_at: string;
  explanation: string;
}

// -- Full Agent K assessment (Stage 7/8). --------------------------------
// Shape mirrors the versioned records and the admin projection served by
// GET /v1/admin/incidents/{id}/assessment. It is advisory evidence only.

export interface AgentKPhotoFinding {
  media_id: string;
  order: number;
  accepted: boolean;
  analysis_unavailable?: boolean;
  grounded_description?: string | null;
  image_quality?: string | null;
  incident_signals: Array<[string, number]>;
  headline?: string | null;
}

export interface AgentKReasoningEntry {
  conclusion: string;
  evidence: string[];
  explanation: string;
}

export interface AgentKVerificationFlag {
  code: string;
  message: string;
  confidence?: 'low' | 'medium' | 'high' | null;
  evidence: string[];
}

export interface AgentKAdminAssessmentView {
  analysis_unavailable?: boolean;
  version: number;
  is_current: boolean;
  created_at?: string | null;
  accepted?: boolean | null;
  overview?: string | null;
  likely_incident_type?: string | null;
  recommended_agency?: 'pnp' | 'bfp' | 'mdrrmo' | null;
  required_capabilities: string[];
  alternative_interpretations: string[];
  emergency_state?: string | null;
  severity?: number | null;
  urgency?: string | null;
  confidence?: string | null;
  people_potentially_affected: string[];
  visible_hazards: string[];
  supporting_context: string[];
  contradictions: string[];
  missing_information: string[];
  questions_to_improve_confidence: string[];
  recommended_admin_actions: string[];
  responder_considerations: string[];
  verification_flags: AgentKVerificationFlag[];
  reasoning: AgentKReasoningEntry[];
  photo_findings: AgentKPhotoFinding[];
  related_reports: Record<string, unknown>[];
  source?: string;
}

export interface AgentKAssessmentDetail {
  media_id: string;
  accepted: boolean;
  grounded_description?: string | null;
  image_quality?: string | null;
  incident_type_signals: Array<{ incident_type: string; confidence: number }>;
  candidate_facts: Array<{ key: string; value: string; source_type: string }>;
  contradictions: string[];
  uncertainty_reasons: string[];
}

export interface AgentKAssessmentRecord {
  incident_id: string;
  assessment_version: number;
  created_at?: string | null;
  is_current: boolean;
  assessment?: Record<string, unknown> | null;
  photo_observations?: AgentKAssessmentDetail[] | null;
}

export interface AgentKAssessmentResponse {
  incident_id: string;
  assessments: AgentKAssessmentRecord[];
  views: {
    admin?: AgentKAdminAssessmentView;
    responder?: Record<string, unknown>;
    resident?: Record<string, unknown>;
  };
  related_reports: RelatedReportEvidence[];
  advisory_only: true;
  source?: string;
}

export interface AgentKConversationMessage {
  event_id: string;
  role: 'resident' | 'assistant';
  content: string;
  created_at: string;
}

export interface AgentKConversationTranscript {
  conversation_id: string;
  consented_at: string;
  expires_at: string | null;
  messages: AgentKConversationMessage[];
}

export interface AgentKConversationResponse {
  incident_id: string;
  transcript: AgentKConversationTranscript | null;
}

type FetchLike = (url: string, init?: any) => Promise<any>;

export function resolveAgentKAdminConfig(env: NodeJS.ProcessEnv): AgentKAdminConfig {
  const baseUrl = String(env.AGENT_K_V2_ADMIN_URL || DEFAULT_AGENT_K_V2_ADMIN_URL).trim().replace(/\/+$/, '');
  const serviceKey = String(env.AGENT_K_V2_ADMIN_API_KEY || '').trim();
  return { baseUrl, serviceKey, enabled: Boolean(baseUrl) };
}

export function createAgentKAdminClient(options: {
  config: AgentKAdminConfig;
  getAccessToken: () => Promise<string>;
  fetchImpl: FetchLike;
}) {
  const request = async (path: string, init: any = {}) => {
    if (!options.config.enabled) {
      throw new Error('Agent K v2 Admin boundary is not configured');
    }
    const accessToken = await options.getAccessToken();
    if (!accessToken && !options.config.serviceKey) throw new Error('Your sign-in session is unavailable or expired. Sign in again, then retry analysis.');
    const response = await options.fetchImpl(`${options.config.baseUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init.headers || {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : { 'X-API-Key': options.config.serviceKey }),
      },
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Agent K v2 error ${response.status}${text ? `: ${text}` : ''}`);
    }
    return response.json();
  };

  return {
    configured: options.config.enabled,
    health: () => request('/health', { method: 'GET' }),
    reanalyzeIncident: (incidentId: string) => request(
      `/v1/admin/incidents/${encodeURIComponent(incidentId)}/reanalyze`,
      { method: 'POST', body: '{}' },
    ) as Promise<{ triage: AdvisoryTriage; advisory_only: true; rag_disclaimer?: string }>,
    getTriage: (incidentId: string) => request(
      `/v1/admin/incidents/${encodeURIComponent(incidentId)}/triage`,
      { method: 'GET' },
    ) as Promise<{ triage: AdvisoryTriage; advisory_only: true; rag_disclaimer?: string }>,
    getAssessment: (incidentId: string) => request(
      `/v1/admin/incidents/${encodeURIComponent(incidentId)}/assessment`,
      { method: 'GET' },
    ) as Promise<AgentKAssessmentResponse>,
    getConversationTranscript: (incidentId: string) => request(
      `/v1/admin/incidents/${encodeURIComponent(incidentId)}/conversation`,
      { method: 'GET' },
    ) as Promise<AgentKConversationResponse>,
    summarizeCall: (payload: CallSummaryRequest) => request(
      '/v1/admin/calls/summarize',
      { method: 'POST', body: JSON.stringify(payload) },
    ) as Promise<{ summary: CallSummaryDraft; requires_review: true }>,
  };
}
