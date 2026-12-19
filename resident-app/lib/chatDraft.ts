import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ChatMessageData } from '../components/chat/ChatMessage';
import type { ActiveChatOperation, ConversationMode } from './chatConversation';
import type { SerializedV2Fact } from './agentKV2Controller';
import type { PhotoProvenance } from './photoProvenance';

// Persists the ACTIVE (in-progress) chat conversation so a report survives an
// app restart, backgrounding during a long AI call, or an accidental swipe.
// This stores an unsubmitted draft only — it is cleared on successful submit
// and on cancel/new-report (completed reports already live server-side in
// Supabase). Mirrors the AsyncStorage conventions used by lib/offlineQueue.ts.

const DRAFT_KEY_PREFIX = '@chat_draft:';
const draftKey = (scope: string) => `${DRAFT_KEY_PREFIX}${scope}`;
const LEGACY_DRAFT_KEY = '@chat_draft';

export async function clearLegacyDraft(): Promise<void> {
  try {
    await AsyncStorage.removeItem(LEGACY_DRAFT_KEY);
  } catch (error) {
    console.warn('Could not clear legacy chat draft:', error);
  }
}

// Bump when the persisted shape changes so stale drafts are ignored on load.
const DRAFT_VERSION = 3;
const PREVIOUS_DRAFT_VERSION = 2;

// Drafts older than this are considered stale and discarded on load.
const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24h

export interface ChatDraft {
  version: number;
  updatedAt: number;
  messages: ChatMessageData[];
  conversationHistory: { role: string; content: string }[];
  classification: any | null;
  reporterInfo: { name: string; age: string; phone: string } | null;
  userDescription: string;
  step: string;
  pendingImages: string[];
  photoProvenanceByUri?: Record<string, PhotoProvenance>;
  classifiedMediaUrls: string[];
  mode?: ConversationMode;
  activeOperation?: ActiveChatOperation | null;
  submissionIdempotencyKey?: string | null;
  /**
   * Which Agent K backend created this conversation. Absent on every draft
   * written before Phase 4, and those were unambiguously v1 — `loadDraft` does
   * NOT default this from the environment flag, so flipping the flag to v2 can
   * never move an existing draft onto a different backend.
   */
  backendVersion?: 'v1' | 'v2';
  /** v2 only: conversation + report-scope identity, preserved across restarts. */
  v2ConversationId?: string | null;
  v2ReportScopeId?: string | null;
  v2OperationId?: string | null;
  /**
   * v2 only: the submission idempotency key for THIS report. Preserved so a
   * restored draft retries the same submission instead of creating a second
   * incident.
   */
  v2SubmissionIdempotencyKey?: string | null;
  /** v2 only: stable media ids for the images attached to this report. */
  v2MediaIds?: string[];
  /** Legacy v2 flag retained for drafts created before neutral photo descriptions became sendable. */
  v2RequiresResidentDescription?: boolean;
  /** v2 retry target survives an app restart. */
  v2FailedOperationKind?: 'analysis' | 'submission' | 'append' | null;
  /** v2 only: confirmed facts retained with their original provenance. */
  v2ConfirmedFacts?: SerializedV2Fact[];
  /** v2 only: uploaded media URLs keyed by stable media id. */
  v2MediaUrls?: Record<string, string>;
  v2PhotoProvenanceById?: Record<string, PhotoProvenance>;
  /** v2 only: steering turns accepted while coordinator work is in flight. */
  v2QueuedTurns?: PersistedV2Turn[];
  /** v2 only: a submitted-report append awaiting explicit resident confirmation. */
  v2PendingAppend?: {
    reference: string;
    kind: 'evidence' | 'correction';
    text: string;
    /** Stable operation key, present once the append intent has been prepared. */
    operationKey?: string | null;
    createdAt?: number | null;
  } | null;
}

export interface PersistedV2Turn {
  text: string;
  imageUris: string[];
  conversationId: string | null;
  reportScopeId: string | null;
}

export type ChatDraftInput = Omit<ChatDraft, 'version' | 'updatedAt'>;

function getCurrentReportMessages(messages?: ChatMessageData[]): ChatMessageData[] {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.type === 'separator') {
      return messages.slice(i + 1);
    }
  }
  return messages;
}

// A draft is only worth restoring if the user actually started something —
// i.e. there is more than the initial bot greeting, or a live classification.
export function isDraftMeaningful(draft: ChatDraftInput): boolean {
  if (draft.v2PendingAppend) return true;
  if (Array.isArray(draft.v2QueuedTurns) && draft.v2QueuedTurns.length > 0) return true;
  // A completed submission is a receipt/history entry, not resumable report
  // work. Keeping it in the draft store lets a later message reopen the old
  // classification and render Review & send again.
  if (draft.step === 'done') return false;
  const currentReportMessages = getCurrentReportMessages(draft.messages);
  if (currentReportMessages.some((message) => message.card?.kind === 'submission_receipt')) {
    return false;
  }
  if (draft.v2ConversationId || draft.v2ReportScopeId || draft.pendingImages?.length) return true;
  return Boolean(draft.classification) || [
    'thinking',
    'has_report',
    'collecting_info',
    'confirming',
    'submitting',
  ].includes(draft.step) || [
    'creating_report',
    'submitting_report',
    'emergency_guidance',
  ].includes(draft.mode || '');
}

export async function saveDraft(draft: ChatDraftInput, scope = 'guest'): Promise<void> {
  try {
    if (!isDraftMeaningful(draft)) {
      // Nothing worth persisting yet — make sure we don't leave a stale one.
      await clearDraft(scope);
      return;
    }
    const payload: ChatDraft = {
      ...draft,
      version: DRAFT_VERSION,
      updatedAt: Date.now(),
    };
    await AsyncStorage.setItem(draftKey(scope), JSON.stringify(payload));
  } catch (error) {
    console.error('Error saving chat draft:', error);
  }
}

export async function loadDraft(scope = 'guest'): Promise<ChatDraft | null> {
  try {
    const json = await AsyncStorage.getItem(draftKey(scope));
    if (!json) return null;
    const draft = JSON.parse(json) as ChatDraft;
    if (draft.version !== DRAFT_VERSION && draft.version !== PREVIOUS_DRAFT_VERSION) {
      await clearDraft(scope);
      return null;
    }
    // Preserve active v1/v2 drafts written before the provenance fields were
    // added. They can still resume their stored coordinator scope; absent new
    // fields remain absent rather than being fabricated.
    const migrated = draft.version === PREVIOUS_DRAFT_VERSION
      ? { ...draft, version: DRAFT_VERSION }
      : draft;
    if (!draft.updatedAt || Date.now() - draft.updatedAt > DRAFT_MAX_AGE_MS) {
      await clearDraft(scope);
      return null;
    }
    if (!isDraftMeaningful(migrated)) {
      await clearDraft(scope);
      return null;
    }
    if (migrated !== draft) {
      await AsyncStorage.setItem(draftKey(scope), JSON.stringify(migrated));
    }
    return migrated;
  } catch (error) {
    console.error('Error loading chat draft:', error);
    return null;
  }
}

export async function clearDraft(scope = 'guest'): Promise<void> {
  try {
    await AsyncStorage.removeItem(draftKey(scope));
  } catch (error) {
    console.error('Error clearing chat draft:', error);
  }
}
