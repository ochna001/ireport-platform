export type ConversationMode =
  | 'idle'
  | 'clarifying_intent'
  | 'creating_report'
  | 'submitting_report'
  | 'checking_status'
  | 'showing_status'
  | 'emergency_guidance'
  | 'general_help'
  | 'offline'
  | 'recoverable_error';

export type CitizenIntent =
  | 'new_report'
  | 'status_lookup'
  | 'current_emergency'
  | 'report_correction'
  | 'general_help'
  | 'unclear';

export type OperationType = 'status_lookup' | 'report_submission' | 'classification';

export type LoadingStage = 'starting' | 'working' | 'delayed' | 'extended';

export interface ActiveChatOperation {
  requestId: string;
  operationType: OperationType;
  idempotencyKey: string;
  startedAt: number;
  loadingStage: LoadingStage;
  draftReportId?: string;
  selectedReportId?: string;
}

export interface IntentResult {
  intent: CitizenIntent;
  confidence: number;
  possibleDanger: boolean;
  incidentType?: string;
}

export type ConversationLanguage = 'en' | 'fil';

const FILIPINO_WORDS = /\b(po|ako|ang|ano|paano|sino|dapat|niyo|ninyo|nang|ng|sa|ito|may|pakisabi|paki|ireport|i-report|reportan|aksidente|sunog|baha|nasaktan|nabangga|tulong|gising|humihinga|oo|hindi|wala|meron|bahay|nasaan|pa|kailangan|litrato|larawan)\b/gi;

export function detectConversationLanguage(text: string, current: ConversationLanguage = 'en'): ConversationLanguage {
  const matches = text.match(FILIPINO_WORDS)?.length || 0;
  if (matches >= 2 || (current === 'fil' && matches >= 1)) return 'fil';
  return 'en';
}

const INCIDENT_PATTERNS: Array<[string, RegExp]> = [
  ['fire', /\b(fire|sunog|apoy|nasusunog|smoke|usok)\b/i],
  ['flood', /\b(flood|baha|lumulubog)\b/i],
  ['accident', /\b(accident|crash|bangga|nabangga|aksidente|hit\s*(?:and|-)\s*run|nahit\s*(?:and|-)\s*run)\b/i],
  ['crime', /\b(crime|holdap|nakawan|magnanakaw|baril|saksak)\b/i],
  ['medical', /\b(medical|ambulance|ambulansya|injured|nasaktan|sugatan)\b/i],
  ['disaster', /\b(earthquake|lindol|landslide|guho|typhoon|bagyo)\b/i],
];

const STATUS_PATTERN = /\b(status|update|progress|what happened|where is|check|follow up|follow-up|ano na|kamusta)\b/i;
const OWN_REPORT_PATTERN = /\b(my report|i reported|i submitted|reported earlier|earlier report|previous report|reference id|report ko|ni-report ko|isinumbong ko)\b/i;
const CURRENT_DANGER_PATTERN = /\b(now|right now|currently|ongoing|still burning|spreading|trapped|immediate danger|ngayon|kasalukuyan|kumakalat|na-trap)\b/i;
const REPORT_ACTION_PATTERN = /\b(report|reportan|submit|file|send|ireport|i-report|magsumbong|mag-report|ipasa)\b/i;
const EXPLICIT_NEW_REPORT_PATTERN = /^(?:(?:please\s+)?(?:start|create|begin)\s+(?:a\s+)?new\s+(?:incident\s+)?report|new\s+(?:incident\s+)?report|new\s+incident|bagong\s+(?:report|insidente)|(?:magsimula|simulan)\s+(?:ng\s+)?bagong\s+(?:report|insidente))[.!?]*$/i;
const CORRECTION_PATTERN = /\b(correct|correction|update details|add evidence|add photo|attach evidence|change my report|dagdag|itama|ebidensya)\b/i;
const HELP_PATTERN = /\b(how do i|how to|what can you do|help with the app|app help|settings|sign in|login|privacy|paano gamitin|tulong sa app)\b/i;
const GENERAL_QUESTION_PATTERN = /^(?:who|what|why|how|can|could|should|where|when|sino|ano|anong|paano|bakit|saan|kailan|kailangan|puwede|pwede)\b|\bwhat (?:should|can|to do)\b|\?$/i;

/**
 * A conservative client-side guard for conversational questions. This is not
 * incident classification; it only prevents an already-open report from
 * treating questions such as "sino ka" or "what should I do" as evidence.
 */
export function isLikelyGeneralQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (findIncidentType(trimmed) && REPORT_ACTION_PATTERN.test(trimmed)) return false;
  return GENERAL_QUESTION_PATTERN.test(trimmed);
}
const EARLIER_PATTERN = /\b(earlier|before|previous|last|kanina|noong|dati)\b/i;

export function isExplicitSubmissionRequest(text: string): boolean {
  return /\b(submit|send|file|ipadala|ipasa|isumite)\b.*\b(report|ito|this)?\b|\b(submit now|send now|ipadala ngayon)\b/i.test(text.trim());
}

export function isExplicitNewReportRequest(text: string): boolean {
  return EXPLICIT_NEW_REPORT_PATTERN.test(text.trim());
}

export function hasIncidentLocationContext(text: string): boolean {
  const normalized = text.toLowerCase();
  const placeWord = /\b(barangay|brgy|street|st\.?|road|rd\.?|highway|bahay|house|school|paaralan|hospital|ospital|market|palengke|terminal|intersection|kanto)\b/i;
  const filipinoLocation = /\b(sa|nasa|dito sa|doon sa|roon sa|malapit sa|tapat ng|loob ng|labas ng)\s+(?!panganib\b|danger\b)\S+/i;
  const englishLocation = /\b(at|near|inside|outside|along)\s+(?:the\s+)?\S+/i;
  return placeWord.test(normalized) || filipinoLocation.test(normalized) || englishLocation.test(normalized);
}

function findIncidentType(text: string): string | undefined {
  return INCIDENT_PATTERNS.find(([, pattern]) => pattern.test(text))?.[0];
}

export function classifyCitizenIntent(text: string): IntentResult {
  const trimmed = text.trim();
  const incidentType = findIncidentType(trimmed);
  const possibleDanger = CURRENT_DANGER_PATTERN.test(trimmed);

  if (!trimmed) return { intent: 'unclear', confidence: 0, possibleDanger: false };

  if (CORRECTION_PATTERN.test(trimmed) && OWN_REPORT_PATTERN.test(trimmed)) {
    return { intent: 'report_correction', confidence: 0.92, possibleDanger, incidentType };
  }

  if (STATUS_PATTERN.test(trimmed) && (OWN_REPORT_PATTERN.test(trimmed) || !!incidentType)) {
    return { intent: 'status_lookup', confidence: 0.95, possibleDanger, incidentType };
  }

  if (OWN_REPORT_PATTERN.test(trimmed) && (EARLIER_PATTERN.test(trimmed) || !possibleDanger)) {
    return { intent: 'status_lookup', confidence: 0.86, possibleDanger, incidentType };
  }

  if (incidentType && EARLIER_PATTERN.test(trimmed) && !REPORT_ACTION_PATTERN.test(trimmed)) {
    return { intent: 'unclear', confidence: 0.45, possibleDanger, incidentType };
  }

  if (incidentType && possibleDanger) {
    return { intent: 'current_emergency', confidence: 0.96, possibleDanger: true, incidentType };
  }

  if (incidentType && REPORT_ACTION_PATTERN.test(trimmed)) {
    return { intent: 'new_report', confidence: 0.92, possibleDanger, incidentType };
  }

  if (HELP_PATTERN.test(trimmed)) {
    return { intent: 'general_help', confidence: 0.9, possibleDanger: false };
  }

  if (REPORT_ACTION_PATTERN.test(trimmed)) {
    return { intent: 'new_report', confidence: 0.82, possibleDanger, incidentType };
  }

  if (incidentType) {
    return { intent: 'new_report', confidence: 0.72, possibleDanger, incidentType };
  }

  return { intent: 'unclear', confidence: 0.35, possibleDanger: false };
}

function randomToken(): string {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export function createChatOperation(
  operationType: OperationType,
  options: Partial<Pick<ActiveChatOperation, 'idempotencyKey' | 'draftReportId' | 'selectedReportId'>> = {},
): ActiveChatOperation {
  return {
    requestId: `request_${randomToken()}`,
    operationType,
    idempotencyKey: options.idempotencyKey || `incident_${randomToken()}`,
    startedAt: Date.now(),
    loadingStage: 'starting',
    draftReportId: options.draftReportId,
    selectedReportId: options.selectedReportId,
  };
}

export function loadingStageForElapsed(elapsedMs: number): LoadingStage {
  if (elapsedMs < 500) return 'starting';
  if (elapsedMs < 8_000) return 'working';
  if (elapsedMs < 20_000) return 'delayed';
  return 'extended';
}

export function isCurrentOperation(
  activeOperation: ActiveChatOperation | null,
  requestId: string,
): boolean {
  return activeOperation?.requestId === requestId;
}

const LEGACY_REPORT_ACTION_IDS = new Set(['submit', 'details', 'cancel', 'retry']);
const EXTENDED_OPERATION_ACTION_IDS = new Set([
  'keep_waiting',
  'retry_operation',
  'cancel_operation',
]);

/**
 * Keeps report-only legacy controls out of unrelated chat modes without
 * discarding controls supplied by the authoritative Agent K v2 presentation.
 */
export function filterVisibleQuickReplies<T extends { readonly id: string }>(
  replies: readonly T[],
  options: {
    readonly activeLoadingStage: LoadingStage | null;
    readonly mode: ConversationMode;
    readonly isAgentKV2: boolean;
  },
): T[] {
  if (options.activeLoadingStage) {
    return options.activeLoadingStage === 'extended'
      ? replies.filter((reply) => EXTENDED_OPERATION_ACTION_IDS.has(reply.id))
      : [];
  }
  if (
    options.isAgentKV2 ||
    options.mode === 'creating_report' ||
    options.mode === 'submitting_report'
  ) {
    return [...replies];
  }
  return replies.filter((reply) => !LEGACY_REPORT_ACTION_IDS.has(reply.id));
}

export function progressText(
  operationType: OperationType,
  stage: LoadingStage,
  language: ConversationLanguage = 'en',
): string {
  if (language === 'fil') {
    if (operationType === 'status_lookup') return 'Tinitingnan ko ang mga report mo...';
    if (operationType === 'report_submission') return 'Ipinapadala ang report mo...';
    return 'Tinitingnan ko ang mga detalye...';
  }
  if (operationType === 'status_lookup') return 'Checking your reports...';
  if (operationType === 'report_submission') return 'Sending your report...';
  return 'Reviewing the details...';
}
