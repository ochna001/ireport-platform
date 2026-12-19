import { fetchResidentAI } from './callAiWorker';
import { detectIntent } from './chatKeywords';
import { detectConversationLanguage } from './chatConversation';

export interface ChatClassification {
  status: 'ok' | 'error';
  recommended_agency: 'pnp' | 'bfp' | 'mdrrmo' | 'unknown';
  severity: number | null;
  incident_type: string;
  summary: string;
  suggested_description: string;
  agency_confidence: string;
  agency_reasoning: string;
  confidence: number;
  is_emergency: boolean;
  reason?: string;
  media_failed?: boolean;
  source?: 'keyword' | 'vlm' | 'v2';
  emergency_state?: 'confirmed_emergency' | 'possible_emergency' | 'non_emergency' | 'insufficient_information';
  routing_state?: 'suggested' | 'no_agency' | 'held_for_review';
  agency_suggestions?: Array<{ agency_code: string; role: 'primary' | 'support'; reason_codes?: string[] }>;
  suggested_agencies?: Array<{ agency_code: string; role: 'primary' | 'support'; reason_codes?: string[] }>;
  required_capabilities?: string[];
  missing_facts?: string[];
  contradictions?: string[];
  next_question?: string | null;
  safety_action?: string | null;
  reporter_name?: string;
  reporter_phone?: string;
  reporter_age?: string;
  needs_context?: boolean;
  chat_response?: string;
  resident_reply?: string;
  reporter_info?: {
    reporter_name?: string;
    reporter_age?: string | number;
    reporter_phone?: string;
  };
  action?: 'confirm' | 'cancel' | 'add_details' | null;
}

export interface ClassifyChatInput {
  text: string;
  mediaUrls?: string[];
  context?: string;
  current_step?: string;
  active_classification?: any;
  history?: Array<{ role: string; content: string }>;
  response_language?: string;
}

const TEXT_CLASSIFY_TIMEOUT_MS = 60000;
const MEDIA_CLASSIFY_TIMEOUT_MS = 180000;

const getResponseLanguage = (text: string): string => {
  if (/[\u3040-\u30ff\u3400-\u9fff]/.test(text)) return 'Japanese';
  return detectConversationLanguage(text) === 'fil' ? 'Filipino' : 'English';
};

const createKeywordClassification = (text: string): ChatClassification | null => {
  const trimmed = text.trim();
  if (!trimmed || detectIntent(trimmed).intent !== 'emergency') {
    return null;
  }

  const lower = trimmed.toLowerCase();
  let recommendedAgency: ChatClassification['recommended_agency'] = 'unknown';
  let incidentType = 'general_emergency';
  let severity = 3;
  let agencyReasoning = 'The report contains emergency wording but needs dispatcher review for exact routing.';

  if (['sunog', 'fire', 'apoy', 'nasusunog', 'burning', 'smoke', 'usok'].some((kw) => lower.includes(kw))) {
    recommendedAgency = 'bfp';
    incidentType = 'fire';
    severity = 4;
    agencyReasoning = 'Fire and smoke keywords route this to BFP.';
  } else if (['holdap', 'nakawan', 'crime', 'baril', 'saksak', 'patay', 'magnanakaw'].some((kw) => lower.includes(kw))) {
    recommendedAgency = 'pnp';
    incidentType = 'crime';
    severity = 4;
    agencyReasoning = 'Crime or violence keywords route this to PNP.';
  } else if (['aksidente', 'bangga', 'crash', 'accident', 'nabangga', 'hit and run', 'hit-and-run', 'nahit and run'].some((kw) => lower.includes(kw))) {
    recommendedAgency = 'pnp';
    incidentType = 'accident';
    severity = 3;
    agencyReasoning = 'Accident keywords route this to PNP for initial response.';
  } else if (['baha', 'flood', 'tubig', 'lumulubog'].some((kw) => lower.includes(kw))) {
    incidentType = 'flood';
    severity = 3;
    agencyReasoning = 'Flood keywords route this to MDRRMO.';
  } else if (['lindol', 'earthquake', 'bagyo', 'typhoon', 'landslide', 'guho'].some((kw) => lower.includes(kw))) {
    incidentType = 'disaster';
    severity = 4;
    agencyReasoning = 'Disaster keywords route this to MDRRMO.';
  } else if ([
    'nasaktan', 'injured', 'sugatan', 'ambulansya', 'dugo', 'nabalian',
    'bali ang', 'fracture', 'broken leg', 'broken arm', 'pilay',
  ].some((kw) => lower.includes(kw))) {
    incidentType = 'medical';
    severity = 3;
    agencyReasoning = 'Injury or medical keywords route this to MDRRMO.';
  }

  return {
    status: 'ok',
    recommended_agency: recommendedAgency,
    severity,
    incident_type: incidentType,
    summary: trimmed.substring(0, 100),
    suggested_description: trimmed,
    agency_confidence: 'low',
    agency_reasoning: agencyReasoning,
    confidence: 0.45,
    is_emergency: true,
    source: 'keyword',
    media_failed: false,
    chat_response: `I'm having trouble connecting to the AI assistant, but I can still prepare this as a ${incidentType} report from your text. Please review it before submitting.`,
  };
};

const createLocalChatResponse = (text: string): ChatClassification | null => {
  const intent = detectIntent(text);
  // Ambiguous messages are incident descriptions that need the AI worker's
  // interpretation. Treating them as greetings resets the conversation after
  // every unfamiliar phrase (for example, a fallen tree report).
  if (intent.intent !== 'greeting' && intent.intent !== 'help') {
    return null;
  }

  const lower = text.trim().toLowerCase();
  const filipino = detectConversationLanguage(text) === 'fil';
  const chatResponse = lower.includes('who are you') || lower.includes('what are you') || lower.includes('sino ka') || lower.includes('ano ka')
    ? filipino
      ? 'Ako ang iReport assistant. Tutulungan kitang mag-report ng insidente, magdagdag ng litrato, at tingnan ang status gamit ang Reference ID.'
      : "I'm the iReport assistant. I can help you report emergencies, attach photos, route reports to the right agency, and check report status with a Reference ID."
    : filipino
      ? 'Hi! Ilarawan mo ang insidente, magdagdag ng litrato, o ilagay ang Reference ID para tingnan ang status ng report.'
      : "Hi! I'm the iReport assistant. Describe an emergency, attach a photo, or paste a Reference ID if you want to check a report status.";

  return {
    status: 'ok',
    recommended_agency: 'unknown',
    severity: null,
    incident_type: 'normal',
    summary: 'General assistant message.',
    suggested_description: text,
    agency_confidence: 'low',
    agency_reasoning: 'No emergency report was detected in this message.',
    confidence: 1,
    is_emergency: false,
    source: 'keyword',
    media_failed: false,
    chat_response: chatResponse,
  };
};

/**
 * Classify a chat message (text + optional media URLs) using the AI worker.
 * Does not create an incident; returns structured classification only.
 */
export async function classifyChatInput(input: ClassifyChatInput): Promise<ChatClassification> {
  const controller = new AbortController();
  const hasMedia = Boolean(input.mediaUrls?.length);
  if (!hasMedia) {
    const localChat = createLocalChatResponse(input.text);
    if (localChat) return localChat;
  }
  const timeoutMs = hasMedia ? MEDIA_CLASSIFY_TIMEOUT_MS : TEXT_CLASSIFY_TIMEOUT_MS;
  const startedAt = Date.now();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  const payload: Record<string, unknown> = {
    text: input.text,
    media_urls: input.mediaUrls || [],
    response_language: input.response_language || getResponseLanguage(input.text),
  };
  if (input.context) {
    payload.context = input.context;
  }
  if (input.current_step) {
    payload.current_step = input.current_step;
  }
  if (input.active_classification) {
    payload.active_classification = input.active_classification;
  }
  if (input.history?.length) {
    payload.history = input.history;
  }

  let response: Response;
  try {
    console.log('[classifyChatInput] start', {
      hasMedia,
      timeoutMs,
      textLength: input.text.length,
      mediaCount: input.mediaUrls?.length || 0,
    });
    response = await fetchResidentAI('/v2/chat/classify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (error: any) {
    clearTimeout(timeout);
    console.log('[classifyChatInput] failed', {
      hasMedia,
      elapsedMs: Date.now() - startedAt,
      error: error?.message || String(error),
    });
    if (!hasMedia) {
      const fallback = createKeywordClassification(input.text);
      if (fallback) return fallback;
    }
    if (error?.name === 'AbortError') {
      throw new Error(
        hasMedia
          ? 'The AI assistant took too long to analyze the image. Try a smaller image, add a text description, or send text only.'
          : 'The AI assistant took too long to respond. Please try again.'
      );
    }
    throw new Error(`Could not reach the AI assistant: ${error?.message || 'Network error'}`);
  }
  clearTimeout(timeout);
  console.log('[classifyChatInput] response', {
    hasMedia,
    elapsedMs: Date.now() - startedAt,
    status: response.status,
  });

  if (!response.ok) {
    if (!hasMedia) {
      const fallback = createKeywordClassification(input.text);
      if (fallback) return fallback;
    }
    throw new Error(`Classification request failed: ${response.status}`);
  }

  const data = (await response.json()) as ChatClassification;

  // Normalize Agent K's versioned resident contract to the UI's established
  // field names. Keep the aliases so older direct-worker deployments continue
  // to work during rollout.
  if (!data.chat_response && data.resident_reply) {
    data.chat_response = data.resident_reply;
  }
  const reporterInfo = data.reporter_info || {};
  data.reporter_name ||= reporterInfo.reporter_name;
  data.reporter_age ||= reporterInfo.reporter_age !== undefined ? String(reporterInfo.reporter_age) : undefined;
  data.reporter_phone ||= reporterInfo.reporter_phone;

  // Fallback defaults if the worker returns malformed data
  // v2 is authoritative for routing state. An empty agency suggestion is a
  // deliberate safety outcome, not a reason to invent an MDRRMO default.
  const suggestions = Array.isArray(data.suggested_agencies)
    ? data.suggested_agencies
    : Array.isArray(data.agency_suggestions)
      ? data.agency_suggestions
      : [];
  data.agency_suggestions = suggestions;
  const primary = suggestions.find((item) => item?.role === 'primary') || suggestions[0];
  if (!data.recommended_agency || !['pnp', 'bfp', 'mdrrmo'].includes(data.recommended_agency)) {
    data.recommended_agency = primary?.agency_code && ['pnp', 'bfp', 'mdrrmo'].includes(primary.agency_code)
      ? primary.agency_code as ChatClassification['recommended_agency']
      : 'unknown';
  }

  if (data.severity !== null && (typeof data.severity !== 'number' || data.severity < 1 || data.severity > 5)) {
    data.severity = null;
  }

  if (typeof data.is_emergency !== 'boolean') {
    data.is_emergency = data.emergency_state === 'confirmed_emergency' || data.emergency_state === 'possible_emergency';
  }

  if (!data.incident_type) {
    data.incident_type = 'unknown';
  }

  if (!data.summary) {
    data.summary = 'No summary generated.';
  }

  return data;
}
