import { useEffect, useRef, useState } from 'react';
import {
  AppState,
  Alert,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { ArrowLeft, Image as ImageIcon, PhoneCall } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import ChatInput from '../../components/chat/ChatInput';
import { photoReportContext, type PhotoProvenance } from '../../lib/photoProvenance';
import DraftDetailsEditor from '../../components/chat/DraftDetailsEditor';
import ActionLabel from '../../components/ActionLabel';
import type { DraftDetails } from '../../lib/agentKV2Session';
import ChatMessage, { AgentKTypingIndicator, ChatCardData, ChatMessageData } from '../../components/chat/ChatMessage';
import type { GuestInfoValues } from '../../components/chat/GuestInfoCard';
import type { QuickReply } from '../../components/chat/QuickReplies';
import { MiniCard } from '../../components/design';
import { Colors } from '../../constants/colors';
import { Design, DesignStatus } from '../../constants/designTokens';
import { Label, Radius, Separator, Spacing, Type } from '../../constants/theme';
import { useResidentDesignScale } from '../../hooks/useResidentDesignScale';
import { useAuth } from '../../contexts/AuthProvider';
import { useLanguage } from '../../contexts/LanguageProvider';
import { useLocation } from '../../contexts/LocationProvider';
import { classifyChatInput } from '../../lib/chatClassifier';
import { createFreshReportContext } from '../../lib/chatReportContext';
import { logAgentKDebug, normalizeAgentKVersion } from '../../lib/agentKConfig';
import {
  NEW_REPORT_DIVIDER,
  assignMediaIds,
  distanceMeters,
  decideReportBoundary,
  normalizeLocationDetails,
  normalizeReporterDetails,
  isExplicitCancelText,
  resolveV2TurnRoute,
  type SelectedMedia,
  type PendingAppend,
  type V2ReportContextInput,
  type V2ReporterDetails,
} from '../../lib/agentKV2Controller';
import { enqueueV2Operation } from '../../lib/agentKV2Queue';
import { replayV2Queue } from '../../lib/agentKV2Replay';
import { AgentKV2Error } from '../../lib/agentKV2Client';
import { getAgentKV2Client } from '../../lib/agentKV2Runtime';
import { formatReviewSummary } from '../../lib/agentKV2Presentation';
import { useAgentKV2Report } from '../../hooks/useAgentKV2Report';
import { detectIntent } from '../../lib/chatKeywords';
import { formatPhilippineAddress, isCoordinateAddress, reverseGeocodeWithOSM } from '../../lib/geocoding';
import { compressImageForUpload } from '../../lib/imageCompression';
import { type VideoAttachment } from '../../lib/videoAttachment';
import { uploadVideo } from '../../lib/uploadVideo';
import { assertInsideCamarinesNorte, isInsideCamarinesNorte, CAMARINES_NORTE_GEOFENCE_ERROR } from '../../lib/geofence';
import {
  hasUsableLocationText,
  isValidPersonName,
  isValidPhilippineMobileNumber,
  normalizePhilippineMobileNumber,
  sanitizeName,
  reportValidationMessage,
} from '../../lib/inputValidation';
import { addToQueue, isOnline, subscribeNetworkReconnect } from '../../lib/offlineQueue';
import { clearDraft, clearLegacyDraft, isDraftMeaningful, loadDraft, saveDraft, type PersistedV2Turn } from '../../lib/chatDraft';
import { reviewIncidentAttachments } from '../../lib/reviewIncidentAttachments';
import { loadChatSessionHistory, saveCompletedChatSession } from '../../lib/chatSessionHistory';
import { uploadAcceptedV1Transcript } from '../../lib/incidentConversation';
import { saveGuestReportHistory } from '../../lib/guestReportHistory';
import {
  collectUniqueImageUris,
  sanitizeGuidedIntakeDraftMessages,
  selectGuidedIntakeMessages,
} from '../../lib/guidedIntakePresentation';
import {
  ActiveChatOperation,
  ConversationMode,
  classifyCitizenIntent,
  createChatOperation,
  detectConversationLanguage,
  filterVisibleQuickReplies,
  hasIncidentLocationContext,
  isLikelyGeneralQuestion,
  isExplicitSubmissionRequest,
  isExplicitNewReportRequest,
  isCurrentOperation,
  loadingStageForElapsed,
  progressText,
} from '../../lib/chatConversation';
import { extractReferenceId, isIncidentReference, isShortId, isUUID } from '../../lib/referenceId';
import { getIncidentReference } from '../../lib/incidentReference';
import { getSubmissionDescription } from '../../lib/chatSubmission';
import {
  getResidentAgencyPresentation,
  getResidentIncidentTypeLabel,
  getResidentStatusPresentation,
} from '../../lib/residentReportPresentation';
import { supabase } from '../../lib/supabase';
import WebChatSimulator, {
  loadSimState,
  saveSimState,
  computeOverrideLocation,
  type SimState,
} from '../../components/chat/WebChatSimulator';

// ── Simplified step type ────────────────────────────────────────────────
// 'idle'           — ready for any input (default)
// 'thinking'       — AI is processing
// 'has_report'     — classification exists, user can refine, chat, or submit
// 'collecting_info'— guest reporter info still needed
// 'confirming'     — final confirmation before submit
// 'submitting'     — submission in progress
// 'done'           — report submitted or cancelled → ready for new report
type ChatStep = 'idle' | 'thinking' | 'has_report' | 'collecting_info' | 'confirming' | 'submitting' | 'done';
type ConversationEntry = { role: string; content: string; occurredAt?: string };
type SendOptions = {
  isRetry?: boolean;
  imageUris?: string[];
  history?: ConversationEntry[];
  skipUserMessage?: boolean;
  startFresh?: boolean;
};

type PendingImageTurn = { text: string; imageUris: string[] };
type PendingModelAppend = {
  reference: string;
  kind: 'evidence' | 'correction';
  text: string;
  operationKey?: string | null;
  createdAt?: number | null;
};

interface ClassificationResult {
  recommended_agency: 'pnp' | 'bfp' | 'mdrrmo' | 'unknown';
  severity: number | null;
  incident_type: string;
  summary: string;
  suggested_description: string;
  is_emergency: boolean;
}

interface ReporterInfo {
  name: string;
  age: string;
  phone: string;
}

const AGENCY_LABELS: Record<string, string> = {
  pnp: 'Philippine National Police (PNP)',
  bfp: 'Bureau of Fire Protection (BFP)',
  mdrrmo: 'MDRRMO',
};

const RESIDENT_UNKNOWN_AGENCY = 'the appropriate response team';
const UNKNOWN_INCIDENT_TYPES = new Set(['', 'unknown', 'general_emergency', 'normal']);

const isKnownIncidentType = (incidentType?: string | null): boolean =>
  !UNKNOWN_INCIDENT_TYPES.has(String(incidentType || '').trim().toLowerCase());

const residentIncidentType = getResidentIncidentTypeLabel;

const CONTEXT_QUESTIONS: Record<string, string> = {
  fire: 'I detected a fire-related report. Can you tell me more? Where exactly is the fire? Is it spreading? Is anyone trapped or in immediate danger?',
  flood: 'I detected a flood-related report. Can you tell me more? How deep is the water? Is anyone stranded? Are homes being affected?',
  accident: 'I detected an accident report. Can you tell me more? How many vehicles are involved? Is anyone injured? Is the road blocked?',
  crime: 'I detected a crime-related report. Are you in a safe location right now? Is the perpetrator still there? Can you describe what happened?',
  disaster: 'I detected a disaster report. Can you tell me more? What kind of disaster? How widespread is it? Are there casualties?',
  medical: 'I detected a medical emergency. What happened to the person? Are they conscious? Is anyone providing first aid?',
};

const FILIPINO_CONTEXT_QUESTIONS: Record<string, string> = {
  fire: 'Saan eksaktong lugar ang sunog? Kumakalat ba ito o may taong nasa panganib?',
  flood: 'Saan ang baha at gaano ito kalalim? May taong na-stranded o bahay na apektado?',
  accident: 'Saan at kailan nangyari ito? May nasaktan ba? Idagdag din ang plate number o itsura ng sasakyan kung nakita mo.',
  crime: 'Ligtas ka ba ngayon? Saan nangyari ito at naroon pa ba ang taong sangkot?',
  disaster: 'Saan ito nangyari at ano ang kasalukuyang sitwasyon? May nasaktan o nangangailangan ng tulong?',
  medical: 'Ano ang nangyari at nasaan ang pasyente? Gising ba siya at humihinga nang maayos?',
};

function needsMoreIncidentContext(text: string, incidentType: string, modelNeedsContext?: boolean): boolean {
  if (modelNeedsContext) return true;
  const trimmed = text.trim();
  const asksWhereToReport = /\b(sino|kanino|where|who)\b.*\b(report|reportan|ireport|i-report)\b|\bdapat\b.*\b(report|reportan)\b/i.test(trimmed);
  return asksWhereToReport || trimmed.length < 28 || incidentType === 'unknown' || incidentType === 'general_emergency';
}

export default function ChatReportScreen() {
  const { session, isAnonymous, isGuestMode, loading: authLoading, signInAnonymously } = useAuth();
  const { language: appLanguage } = useLanguage();
  const { location: globalLocation, permissionDenied, refreshLocation } = useLocation();
  const insets = useSafeAreaInsets();
  const { value, font, touch } = useResidentDesignScale();
  // Camera-first entry: the home hero / CameraFab capture a photo, then open
  // guided intake with the image preattached via this route param.
  const {
    attachedImage,
    attachedImageCapturedAt,
    entryIntent,
    clarificationIncidentId,
    clarificationReference,
    clarificationRequestId,
    clarificationQuestion,
  } = useLocalSearchParams<{
    attachedImage?: string;
    attachedImageCapturedAt?: string;
    entryIntent?: string;
    clarificationIncidentId?: string;
    clarificationReference?: string;
    clarificationRequestId?: string;
    clarificationQuestion?: string;
  }>();

  const [messages, setMessages] = useState<ChatMessageData[]>([]);
  const [reportAcknowledged, setReportAcknowledged] = useState(false);
  const [reviewingReportMedia, setReviewingReportMedia] = useState(false);
  const mediaWarningOpen = useRef(false);
  const archivedV2Receipt = useRef<string | null>(null);
  const [draftReady, setDraftReady] = useState(false);
  const [step, setStep] = useState<ChatStep>('idle');
  const [inputDisabled, setInputDisabled] = useState(false);
  const [cameraPromptOpen, setCameraPromptOpen] = useState(false);
  const pendingCameraEntryPhotosRef = useRef<string[]>([]);
  // This is presentation-only state. It never enters `messages`, draft storage,
  // or conversation history, and therefore cannot reappear after hydration.
  const [v2TurnPending, setV2TurnPending] = useState(false);
  const v2TurnPendingRef = useRef(false);
  const [videoUploadStatus, setVideoUploadStatus] = useState('');
  const [quickReplies, setQuickReplies] = useState<QuickReply[]>([]);
  const [pendingImages, setPendingImages] = useState<string[]>([]);
  const [pendingImageTurn, setPendingImageTurn] = useState<PendingImageTurn | null>(null);
  const [classification, setClassification] = useState<ClassificationResult | null>(null);
  const [awaitingDetails, setAwaitingDetails] = useState(false);
  const [userDescription, setUserDescription] = useState('');
  const [reporterInfo, setReporterInfo] = useState<ReporterInfo | null>(null);
  const [correctionIncidentId, setCorrectionIncidentId] = useState<string | null>(null);
  const [conversationHistory, setConversationHistory] = useState<ConversationEntry[]>([]);
  const [mode, setMode] = useState<ConversationMode>('idle');
  const [activeOperation, setActiveOperation] = useState<ActiveChatOperation | null>(null);
  const [dispatcherFollowUp, setDispatcherFollowUp] = useState<{
    incidentId: string;
    reference: string;
    requestId: string;
  } | null>(null);
  const [followUpPending, setFollowUpPending] = useState(false);

  // ── Agent K v2 (feature-flagged) ───────────────────────────────────────
  // The v2 path lives beside the v1 path. `agentK.isV2` is decided when a
  // conversation is created (or restored from a draft) and never re-read from
  // the environment afterwards, so flipping the flag cannot move an in-flight
  // report between backends.
  const agentK = useAgentKV2Report();
  const v2MediaRef = useRef<SelectedMedia[]>([]);
  const videoUploadsRef = useRef(new Map<string, SelectedMedia>());
  const videoSendPendingRef = useRef(false);
  /**
   * What a v2 `recoverable_error` should retry.
   *
   * `analysis` means the last resident turn can be re-run. `submission` means the
   * coordinator already holds a confirmed report and only the send failed — that
   * must re-issue `confirm_submission` on the SAME scope and idempotency key.
   * Calling `runV2Turn` there would dispatch a clarification answer into a report
   * that is past review, or start a second report.
   */
  const v2RetryTargetRef = useRef<'analysis' | 'submission' | 'append'>('analysis');
  // A later turn/reset supersedes an earlier pending request. Only the current
  // token may hide the activity row when its async work settles.
  const v2TurnTokenRef = useRef(0);
  // Incremented on resetChat / scope switch so queued Turn-1 steering turns
  // know whether they belong to the current report session epoch.
  const v2ReportEpochRef = useRef(0);
  const v2QueuedTurnEpochRef = useRef(new WeakMap<PersistedV2Turn, number>());
  // Rendering controls may run repeatedly after refreshes/status actions, but
  // an unchanged coordinator state must not append the same assistant message
  // (especially the submission receipt) more than once.
  const lastRenderedV2MessageRef = useRef<string | null>(null);
  const lastUnreachableV2DraftRef = useRef<{
    v2ConversationId?: string | null;
    v2ReportScopeId?: string | null;
    v2SubmissionIdempotencyKey?: string | null;
    v2OperationId?: string | null;
    updatedAt?: number;
  } | null>(null);
  const v2QueuedTurnsRef = useRef<PersistedV2Turn[]>([]);
  const [v2QueueRevision, setV2QueueRevision] = useState(0);
  /** True while the reporter form on screen is collecting details for v2 review. */
  const v2CollectingReporterRef = useRef(false);
  /** True when the resident opened reporter details from the immediate-send action. */
  const v2SubmitAfterReviewRef = useRef(false);
  const [draftEditor, setDraftEditor] = useState<'details' | 'description' | null>(null);
  const [videoContextPromptOpen, setVideoContextPromptOpen] = useState(false);
  const videoContextDecision = useRef<((choice: 'details' | 'send' | 'cancel') => void) | null>(null);
  useEffect(() => () => {
    const resolve = videoContextDecision.current;
    videoContextDecision.current = null;
    resolve?.('cancel');
  }, []);
  const [highlightDraftLocation, setHighlightDraftLocation] = useState(false);
  // v2 appends target a CANONICAL reference the resident owns — never a raw
  // incident UUID — and stay in append mode so no new-report send card appears.
  const [v2AppendTarget, setV2AppendTarget] = useState<{
    reference: string;
    kind: 'evidence' | 'correction';
  } | null>(null);
  // A model-first post-submission append recommendation is held for an
  // explicit resident confirmation before the append-only side effect runs.
  const pendingModelAppendRef = useRef<PendingModelAppend | null>(null);
  const [pendingModelAppend, setPendingModelAppend] = useState<PendingModelAppend | null>(null);

  const flatListRef = useRef<FlatList<ChatMessageData>>(null);
  const classifyStartTimeRef = useRef<number | null>(null);
  const classifiedMediaUrlsRef = useRef<string[]>([]);
  const lastClassifyAttemptRef = useRef<number>(0);
  // Guards so we don't auto-save before the initial restore/greeting has run.
  const draftHydratedRef = useRef(false);
  const lastHydratedScopeRef = useRef<string | null>(null);
  const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDraftSaveRef = useRef<{
    scope: string;
    buildPayload: () => Parameters<typeof saveDraft>[0];
  } | null>(null);
  const activeOperationRef = useRef<ActiveChatOperation | null>(null);
  const progressTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const retiredRequestIdsRef = useRef<Set<string>>(new Set());
  const submissionIdempotencyKeyRef = useRef<string | null>(null);
  const userInteractedRef = useRef(false);
  const conversationLanguageRef = useRef<'en' | 'fil'>(appLanguage === 'tl' ? 'fil' : 'en');
  const conversationHistoryRef = useRef<ConversationEntry[]>([]);
  // One-shot guard so a preattached capture is consumed exactly once, even if
  // the screen re-renders before the draft rehydrates with the image.
  const consumedAttachedImageRef = useRef<string | null>(null);
  const consumedCameraEntryRef = useRef(false);
  const consumedClarificationRef = useRef<string | null>(null);
  const followUpSubmittingRef = useRef(false);
  const handleSendLockRef = useRef(false);
  const submitV2LockRef = useRef(false);
  const reviewV2LockRef = useRef(false);
  const photoProvenanceByUriRef = useRef<Record<string, PhotoProvenance>>({});

  const isGuest = !session || Boolean(session.user.is_anonymous) || (!session && (isAnonymous || isGuestMode));
  const draftScope = isGuest ? 'guest' : `user_${session?.user?.id}`;

  useEffect(() => {
    if (!userInteractedRef.current) {
      conversationLanguageRef.current = appLanguage === 'tl' ? 'fil' : 'en';
    }
  }, [appLanguage]);


  const clearProgressTimers = () => {
    progressTimersRef.current.forEach(clearTimeout);
    progressTimersRef.current = [];
  };

  const replaceProgressMessage = (operation: ActiveChatOperation, elapsedMs: number) => {
    if (!isCurrentOperation(activeOperationRef.current, operation.requestId)) return;
    if (retiredRequestIdsRef.current.has(operation.requestId)) return;
    const loadingStage = loadingStageForElapsed(elapsedMs);
    const progressMessage: ChatMessageData = {
      id: `progress_${operation.requestId}`,
      role: 'bot',
      text: progressText(operation.operationType, loadingStage, conversationLanguageRef.current),
      timestamp: operation.startedAt,
      type: 'progress',
    };
    setMessages((previous) => {
      const index = previous.findIndex((message) => message.id === progressMessage.id);
      if (index === -1) return [...previous, progressMessage];
      return previous.map((message, messageIndex) => messageIndex === index ? progressMessage : message);
    });
    const updated = { ...operation, loadingStage };
    activeOperationRef.current = updated;
    setActiveOperation(updated);
    if (loadingStage === 'extended') {
      if (operation.operationType === 'report_submission') {
        // Submission cannot be cancelled or safely retried while its request is
        // still active. Keep only the action that is valid for this operation.
        setQuickReplies(conversationLanguageRef.current === 'fil'
          ? [{ id: 'keep_waiting', label: 'Maghintay', variant: 'outline' }]
          : [{ id: 'keep_waiting', label: 'Keep waiting', variant: 'outline' }]);
        return;
      }
      setQuickReplies(conversationLanguageRef.current === 'fil'
        ? [
            { id: 'keep_waiting', label: 'Maghintay', variant: 'outline' },
            { id: 'retry_operation', label: 'Subukan ulit', variant: 'primary' },
            { id: 'cancel_operation', label: 'Kanselahin', variant: 'danger' },
          ]
        : [
            { id: 'keep_waiting', label: 'Keep waiting', variant: 'outline' },
            { id: 'retry_operation', label: 'Retry', variant: 'primary' },
            { id: 'cancel_operation', label: 'Cancel', variant: 'danger' },
          ]);
    }
  };

  const startOperation = (
    operationType: ActiveChatOperation['operationType'],
    nextMode: ConversationMode,
    idempotencyKey?: string,
  ) => {
    clearProgressTimers();
    const previous = activeOperationRef.current;
    if (previous) {
      retiredRequestIdsRef.current.add(previous.requestId);
      setMessages((messages) => messages.filter((message) => message.id !== `progress_${previous.requestId}`));
    }
    const operation = createChatOperation(operationType, { idempotencyKey });
    activeOperationRef.current = operation;
    setActiveOperation(operation);
    setMode(nextMode);
    setQuickReplies([]);
    progressTimersRef.current = [500, 8_000, 20_000].map((elapsed) =>
      setTimeout(() => replaceProgressMessage(operation, elapsed), elapsed),
    );
    return operation;
  };

  const finishOperation = (requestId: string): boolean => {
    if (!isCurrentOperation(activeOperationRef.current, requestId)) return false;
    retiredRequestIdsRef.current.add(requestId);
    clearProgressTimers();
    setMessages((messages) => messages.filter((message) => message.id !== `progress_${requestId}`));
    activeOperationRef.current = null;
    setActiveOperation(null);
    setQuickReplies([]);
    return true;
  };

  const cancelActiveOperation = (announce = true) => {
    const operation = activeOperationRef.current;
    if (!operation || operation.operationType === 'report_submission') return false;
    finishOperation(operation.requestId);
    setMode('idle');
    setInputDisabled(false);
    if (announce) addBotMessage('Cancelled. What would you like to do next?');
    return true;
  };

  const [simState, setSimState] = useState<SimState>(() => loadSimState());
  const effectiveLocation = computeOverrideLocation(Platform.OS as string, simState, globalLocation);
  // Persist sim state across page reloads on web
  useEffect(() => {
    if (Platform.OS === 'web') saveSimState(simState);
  }, [simState]);


  const clearPendingDraftSave = () => {
    if (draftSaveTimerRef.current) {
      clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
    pendingDraftSaveRef.current = null;
  };

  const flushPendingDraftSave = () => {
    if (draftSaveTimerRef.current) {
      clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
    const pending = pendingDraftSaveRef.current;
    if (!pending) return;
    pendingDraftSaveRef.current = null;
    void saveDraft(pending.buildPayload(), pending.scope);
  };

  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;

    const scopeChanged = lastHydratedScopeRef.current !== null && lastHydratedScopeRef.current !== draftScope;

    // A live conversation owns the screen within the SAME account scope.
    // Switching accounts (e.g. guest -> signed-in user) must reset the previous
    // in-memory session and re-hydrate for the new scope so conversations never
    // leak across accounts.
    if (userInteractedRef.current && !scopeChanged) {
      draftHydratedRef.current = true;
      if (permissionDenied) refreshLocation();
      return () => {
        cancelled = true;
      };
    }

    if (scopeChanged) {
      flushPendingDraftSave();
      userInteractedRef.current = false;
      v2TurnTokenRef.current += 1;
      v2ReportEpochRef.current += 1;
      v2QueuedTurnsRef.current = [];
      v2MediaRef.current = [];
      v2RetryTargetRef.current = 'analysis';
      v2CollectingReporterRef.current = false;
      v2SubmitAfterReviewRef.current = false;
      pendingModelAppendRef.current = null;
      setPendingModelAppend(null);
      setV2AppendTarget(null);
      setDispatcherFollowUp(null);
      setCameraPromptOpen(false);
      pendingCameraEntryPhotosRef.current = [];
      lastUnreachableV2DraftRef.current = null;
      lastRenderedV2MessageRef.current = null;
      classifiedMediaUrlsRef.current = [];
      photoProvenanceByUriRef.current = {};
      submissionIdempotencyKeyRef.current = null;
      void agentK.reset();
    }
    lastHydratedScopeRef.current = draftScope;

    draftHydratedRef.current = false;
    setMessages([]);
    setConversationHistory([]);
    conversationHistoryRef.current = [];
    setClassification(null);
    setAwaitingDetails(false);
    setReportAcknowledged(false);
    setReporterInfo(null);
    setUserDescription('');
    setPendingImages([]);
    setQuickReplies([]);
    setStep('idle');
    setMode('idle');
    (async () => {
      await clearLegacyDraft();
      const draft = await loadDraft(draftScope);
      if (cancelled) return;

      if (draft) {
        const restoredMessages = sanitizeGuidedIntakeDraftMessages(draft.messages || []);
        setMessages(restoredMessages);
        setAwaitingDetails(restoredMessages.at(-1)?.type === 'clarification');
        const restoredHistory = draft.conversationHistory || [];
        conversationHistoryRef.current = restoredHistory;
        setConversationHistory(restoredHistory);
        setClassification(draft.classification || null);
        setReporterInfo(draft.reporterInfo || null);
        setUserDescription(draft.userDescription || '');
        setPendingImages(draft.pendingImages || []);
        photoProvenanceByUriRef.current = draft.photoProvenanceByUri || {};
        classifiedMediaUrlsRef.current = draft.classifiedMediaUrls || [];
        v2MediaRef.current = (draft.v2MediaIds || []).map((mediaId) => ({
          mediaId,
          localUri: '',
          remoteUrl: draft.v2MediaUrls?.[mediaId] ?? null,
          photoProvenance: draft.v2PhotoProvenanceById?.[mediaId],
        }));
        v2QueuedTurnsRef.current = Array.isArray(draft.v2QueuedTurns)
          ? draft.v2QueuedTurns.filter((turn) =>
              turn && typeof turn.text === 'string' && Array.isArray(turn.imageUris),
            )
          : [];
        const restoredAppend = draft.v2PendingAppend;
        let restoredPendingAppend: PendingModelAppend | null = null;
        if (
          restoredAppend
          && typeof restoredAppend.reference === 'string'
          && (restoredAppend.kind === 'evidence' || restoredAppend.kind === 'correction')
          && typeof restoredAppend.text === 'string'
        ) {
          const pendingOperation: PendingAppend =
            typeof restoredAppend.operationKey === 'string' && restoredAppend.operationKey.length > 0
              && typeof restoredAppend.createdAt === 'number'
              ? {
                  kind: restoredAppend.kind,
                  targetReference: restoredAppend.reference,
                  operationKey: restoredAppend.operationKey,
                  text: restoredAppend.text,
                  createdAt: restoredAppend.createdAt,
                }
              : agentK.prepareAppend(restoredAppend.kind, restoredAppend.reference, restoredAppend.text);
          if (typeof restoredAppend.operationKey === 'string' && restoredAppend.operationKey.length > 0) {
            agentK.restorePendingAppend(pendingOperation);
          }
          restoredPendingAppend = {
            reference: pendingOperation.targetReference,
            kind: pendingOperation.kind,
            text: pendingOperation.text,
            operationKey: pendingOperation.operationKey,
            createdAt: pendingOperation.createdAt,
          };
          pendingModelAppendRef.current = restoredPendingAppend;
          setPendingModelAppend(restoredPendingAppend);
          setV2AppendTarget({ reference: pendingOperation.targetReference, kind: pendingOperation.kind });
          agentK.setContext(pendingOperation.kind === 'evidence' ? 'adding_evidence' : 'adding_correction');
        }
        setV2QueueRevision((revision) => revision + 1);
        if (draft.v2FailedOperationKind) {
          v2RetryTargetRef.current = draft.v2FailedOperationKind;
        }
        submissionIdempotencyKeyRef.current = draft.submissionIdempotencyKey || null;
        // A restored draft keeps the backend it was created on. A draft written
        // before Phase 4 has no recorded version and is therefore v1.
        const restoredVersion = normalizeAgentKVersion(draft.backendVersion);
        agentK.adoptPersistedVersion(restoredVersion);

        // Restore the interaction step (and its quick replies) so the user can
        // pick up where they left off. 'thinking'/'submitting' are transient —
        // never resume mid-flight; drop back to a safe interactive step.
        const restoredStep = draft.step === 'thinking' || draft.step === 'submitting'
          ? (draft.classification ? 'has_report' : 'idle')
          : (draft.step as ChatStep) || 'idle';
        setStep(restoredStep);
        setMode(draft.mode === 'submitting_report' ? 'recoverable_error' : draft.mode || (draft.classification ? 'creating_report' : 'idle'));
        if (restoredStep === 'has_report') {
          setQuickReplies(getReportQuickReplies());
        } else if (restoredStep === 'confirming') {
          setQuickReplies([
            { id: 'submit', label: 'Submit report', sendText: 'Submit report', variant: 'primary' },
            { id: 'cancel', label: 'Cancel', sendText: 'Cancel', variant: 'danger' },
          ]);
        }

        // A v2 draft carries the identity of a report the coordinator may still
        // hold. Adopting it — above all the ORIGINAL submission idempotency key —
        // is what stops a restored draft from quietly becoming a second report.
        if (restoredVersion === 'v2') {
          const resumed = await resumeV2Draft(draft);
          if (cancelled) return;
          if (resumed) {
            if (restoredPendingAppend) {
              const retryingAppend = draft.v2FailedOperationKind === 'append';
              setQuickReplies(retryingAppend
                ? [
                    { id: 'v2_retry', label: 'Retry', variant: 'primary' },
                    { id: 'cancel', label: 'Cancel', variant: 'danger' },
                  ]
                : [
                    {
                      id: 'confirm_append',
                      label: restoredPendingAppend.kind === 'evidence' ? 'Add to report' : 'Add this correction',
                      variant: 'primary',
                    },
                    { id: 'cancel', label: 'Cancel', variant: 'danger' },
                  ]);
            }
            draftHydratedRef.current = true;
            setDraftReady(true);
            return;
          }
        }

      } else {
        // A brand-new conversation is bound to whatever the flag currently
        // says. This is the only moment the environment decides the backend.
        agentK.bindNewConversation();
        addBotMessage(
          'Hi! I\'m your iReport assistant. You can describe an emergency, attach a photo, or just chat with me. I\'ll help route your report to the right agency.'
        );
      }

      if (permissionDenied) {
        refreshLocation();
      }
      draftHydratedRef.current = true;
      setDraftReady(true);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, draftScope]);

  // ── Auto-save the active draft (debounced) ────────────────────────────
  useEffect(() => {
    if (!draftHydratedRef.current) return;
    // Persist only report work. Plain chat, status checks, and a cancelled
    // report must not turn the entire transcript into a restorable draft.
    const buildPayload = (): Parameters<typeof saveDraft>[0] => ({
      messages,
      conversationHistory,
      classification,
      reporterInfo,
      userDescription,
      step,
      pendingImages,
      photoProvenanceByUri: { ...photoProvenanceByUriRef.current },
      classifiedMediaUrls: classifiedMediaUrlsRef.current,
      mode,
      activeOperation,
      submissionIdempotencyKey: submissionIdempotencyKeyRef.current,
      v2PendingAppend: pendingModelAppend,
      // Record which backend owns this conversation, plus the v2 identity, so
      // a restored draft resumes the SAME report instead of starting another.
      ...agentK.snapshotIdentifiers(),
      v2ConfirmedFacts: [...agentK.snapshotConfirmedFacts()],
      v2FailedOperationKind: v2RetryTargetRef.current,
      v2MediaUrls: v2MediaRef.current.reduce<Record<string, string>>((urls, item) => {
        if (item.remoteUrl) urls[item.mediaId] = item.remoteUrl;
        return urls;
      }, {}),
      v2PhotoProvenanceById: Object.fromEntries(v2MediaRef.current.flatMap(item =>
        item.photoProvenance ? [[item.mediaId, item.photoProvenance]] : [])),
      v2QueuedTurns: v2QueuedTurnsRef.current,
    });
    if (!isDraftMeaningful(buildPayload())) {
      clearPendingDraftSave();
      clearDraft(draftScope);
      return;
    }
    pendingDraftSaveRef.current = { scope: draftScope, buildPayload };
    if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
    draftSaveTimerRef.current = setTimeout(() => {
      flushPendingDraftSave();
    }, 600);
    return () => {
      if (draftSaveTimerRef.current) {
        clearTimeout(draftSaveTimerRef.current);
        draftSaveTimerRef.current = null;
      }
    };
    // `agentK` is intentionally omitted: snapshotIdentifiers() reads the live
    // session at save time, so re-running this effect on every coordinator
    // state change would only add redundant debounced writes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, conversationHistory, classification, reporterInfo, userDescription, step, pendingImages, mode, activeOperation, draftScope, v2QueueRevision, pendingModelAppend]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'inactive') {
        flushPendingDraftSave();
        return;
      }
      if (state !== 'active') return;
      const operation = activeOperationRef.current;
      if (!operation) return;
      replaceProgressMessage(operation, Date.now() - operation.startedAt);
    });
    return () => {
      subscription.remove();
      flushPendingDraftSave();
    };
  }, []);

  // ── Agent K v2: replay locally queued operations ──────────────────────
  // Runs when the screen becomes active or network reconnects. A queued
  // entry keeps its original identifiers, so this is a replay the server
  // deduplicates — never a second report. Anything that cannot be completed
  // stays queued and is reported truthfully.
  useEffect(() => {
    if (!draftReady) return;
    if (!agentK.isV2) return;
    if (!session?.user?.id) return;
    let cancelled = false;
    let running = false;

    const runReplay = async () => {
      if (cancelled || running) return;
      if (!(await isOnline())) return;
      running = true;
      try {
        const report = await replayV2Queue(draftScope, getAgentKV2Client());
        if (cancelled) return;
        if (report.sent.length > 0) {
          addBotMessage(
            report.sent.length === 1
              ? `Report sent. Reference: ${report.sent[0]}`
              : `Saved reports sent. References: ${report.sent.join(', ')}`,
            undefined,
            undefined,
            'success',
          );
        }
        if (report.needsSignIn) {
          addBotMessage('Please sign in to finish sending your saved report.', undefined, undefined, 'error');
          setQuickReplies([{ id: 'sign_in', label: 'Sign in', variant: 'primary' }]);
          return;
        }
        if (report.stillQueued > 0) {
          addBotMessage(
            report.needsReview > 0
              ? 'Your saved report needs review before it can be sent. It is still on this device.'
              : 'Sending saved report. It is still on this device until it is accepted.',
          );
        }
      } finally {
        running = false;
      }
    };

    void runReplay();
    const unsubscribeNet = typeof subscribeNetworkReconnect === 'function'
      ? subscribeNetworkReconnect(() => {
          void runReplay();
        })
      : () => {};

    return () => {
      cancelled = true;
      unsubscribeNet();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftReady, agentK.isV2, session?.user?.id, draftScope]);

  // ── Message helpers ──────────────────────────────────────────────────

  const appendConversationEntry = (entry: ConversationEntry) => {
    const next = [
      ...conversationHistoryRef.current.slice(-14),
      { ...entry, occurredAt: entry.occurredAt ?? new Date().toISOString() },
    ];
    conversationHistoryRef.current = next;
    setConversationHistory(next);
  };

  const addBotMessage = (
    text: string,
    imageUri?: string,
    responseTimeMs?: number,
    type?: 'text' | 'success' | 'error' | 'clarification',
    card?: ChatCardData,
    guestInfo?: Partial<GuestInfoValues>
  ) => {
    if (agentK.isV2 && text) logAgentKDebug('assistant-ui', { text, type: type || 'text' });
    setMessages((prev) => [
      ...prev,
      {
        id: `bot_${Date.now()}_${Math.random()}`,
        role: 'bot' as const,
        text,
        imageUri,
        timestamp: Date.now(),
        responseTimeMs,
        type,
        card,
        guestInfo,
      },
    ]);
    // Track in conversation history
    if (text && type !== 'error') {
      appendConversationEntry({ role: 'assistant', content: text });
    }
  };

  const addV2ErrorOnce = (text: string) => {
    setMessages((previous) => {
      const last = previous[previous.length - 1];
      if (last?.role === 'bot' && last.type === 'error' && last.text === text) {
        return previous;
      }
      return [
        ...previous,
        {
          id: `bot_${Date.now()}_${Math.random()}`,
          role: 'bot' as const,
          text,
          timestamp: Date.now(),
          type: 'error' as const,
        },
      ];
    });
  };

  const addUserMessage = (text: string, imageUris?: string[], videoUri?: string) => {
    if (agentK.isV2) logAgentKDebug('resident-message', {
      text: text || '[photo attached]',
      imageUris: imageUris?.length ? '[redacted]' : undefined,
    });
    setMessages((prev) => [
      ...prev,
      {
        id: `user_${Date.now()}_${Math.random()}`,
        role: 'user',
        text,
        imageUris: imageUris && imageUris.length > 0 ? imageUris : undefined,
        videoUri,
        timestamp: Date.now(),
      },
    ]);
    // Track in conversation history
    appendConversationEntry({
      role: 'user',
      content: text || (videoUri ? '[video attached]' : imageUris && imageUris.length > 1 ? '[images attached]' : '[image attached]'),
    });
  };

  useEffect(() => {
    if (!draftReady) return;
    if (!clarificationQuestion || !clarificationReference || !clarificationIncidentId || !clarificationRequestId) return;
    if (consumedClarificationRef.current === clarificationRequestId) return;
    consumedClarificationRef.current = clarificationRequestId;
    const activePhase = agentK.latestView()?.phase ?? null;
    const hasActiveDraft = (agentK.isV2
      && activePhase != null
      && !['idle', 'cancelled', 'submitted', 'queued_locally'].includes(activePhase))
      || (!agentK.isV2 && step !== 'done' && Boolean(classification || awaitingDetails || userDescription.trim()));
    setDispatcherFollowUp({
      incidentId: clarificationIncidentId,
      reference: clarificationReference,
      requestId: clarificationRequestId,
    });
    // Clear unsent photos from unrelated drafts so they are never accidentally
    // attached to the earlier incident being clarified.
    setPendingImages([]);
    if (!hasActiveDraft) {
      setMode('general_help');
      setStep('idle');
    }
    addBotMessage(
      `May follow-up question ang dispatcher tungkol sa report ${clarificationReference}:\n\n${clarificationQuestion}\n\nPwede mong sagutin dito.`,
      undefined,
      undefined,
      'clarification',
    );
    setQuickReplies([
      {
        id: 'cancel_dispatcher_followup',
        label: conversationLanguageRef.current === 'fil' ? 'Kanselahin' : 'Cancel',
        variant: 'danger',
      },
    ]);
    // This route handoff is deliberately consumed once per dispatcher request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clarificationIncidentId, clarificationQuestion, clarificationReference, clarificationRequestId, draftReady]);

  const handleImagesAdded = (uris: string[], provenance: readonly PhotoProvenance[]) => {
    if (uris.length === 0) return;
    userInteractedRef.current = true;
    setPendingImages((previous) => {
      const selected = new Set(previous);
      uris.forEach((uri, index) => {
        if (selected.size >= 4 || selected.has(uri)) return;
        selected.add(uri);
        if (provenance[index]) photoProvenanceByUriRef.current[uri] = provenance[index];
      });
      return [...selected];
    });
  };

  const handleImageRemoved = (index: number) => {
    setPendingImages((prev) => {
      const removed = prev[index];
      if (removed) delete photoProvenanceByUriRef.current[removed];
      return prev.filter((_, i) => i !== index);
    });
  };

  // ── Reset ────────────────────────────────────────────────────────────

  const resetChat = () => {
    clearPendingDraftSave();
    setReportAcknowledged(false);
    v2TurnTokenRef.current += 1;
    v2ReportEpochRef.current += 1;
    v2QueuedTurnsRef.current = [];
    setV2QueueRevision((revision) => revision + 1);
    const operation = activeOperationRef.current;
    if (operation && operation.operationType !== 'report_submission') finishOperation(operation.requestId);
    setStep('idle');
    setMode('idle');
    setClassification(null);
    setAwaitingDetails(false);
    setCorrectionIncidentId(null);
    setDispatcherFollowUp(null);
    if (dispatcherFollowUp || clarificationIncidentId || clarificationReference || clarificationRequestId || clarificationQuestion) {
      try {
        router.setParams({
          clarificationIncidentId: undefined,
          clarificationReference: undefined,
          clarificationRequestId: undefined,
          clarificationQuestion: undefined,
        });
      } catch {
        // Ignore if router is not mounted (e.g., unit tests or unmount).
      }
    }
    setCameraPromptOpen(false);
    pendingCameraEntryPhotosRef.current = [];
    lastUnreachableV2DraftRef.current = null;
    setV2AppendTarget(null);
    pendingModelAppendRef.current = null;
    setPendingModelAppend(null);
    setUserDescription('');
    setReporterInfo(null);
    setConversationHistory([]);
    conversationHistoryRef.current = [];
    setPendingImages([]);
    photoProvenanceByUriRef.current = {};
    setPendingImageTurn(null);
    setV2TurnPending(false);
    v2TurnPendingRef.current = false;
    v2SubmitAfterReviewRef.current = false;
    classifiedMediaUrlsRef.current = [];
    submissionIdempotencyKeyRef.current = null;
    setInputDisabled(false);
    setQuickReplies([]);
    clearDraft(draftScope);
  };

  // Keep the transcript useful while making the report boundary unmistakable.
  // The separator is also used by context/image selection below so an older
  // receipt or photo cannot become part of the next report.
  const startNewReport = (withGreeting = true, carriedTurn: PendingImageTurn | null = null) => {
    const carriedProvenance = carriedTurn?.imageUris.flatMap(uri => {
      const provenance = photoProvenanceByUriRef.current[uri];
      return provenance ? [[uri, provenance] as const] : [];
    }) ?? [];
    resetChat();
    photoProvenanceByUriRef.current = Object.fromEntries(carriedProvenance);
    // v2: supersede the previous scope and re-bind the backend for the NEW
    // conversation. Nothing (scope id, idempotency key, operation, media) is
    // inherited, so a second report can never overwrite the first incident.
    void agentK.reset();
    v2MediaRef.current = [];
    v2RetryTargetRef.current = 'analysis';
    v2CollectingReporterRef.current = false;
    agentK.bindNewConversation();
    const boundary: ChatMessageData = {
      id: `report_boundary_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      role: 'bot',
      text: NEW_REPORT_DIVIDER,
      type: 'separator',
      timestamp: Date.now(),
    };
    setMessages((previous) => {
      if (!carriedTurn) return [...previous, boundary];

      // The ambiguous turn was shown before we asked whether it belonged to a
      // new or existing report.  When the resident chooses New report, move
      // that turn across the boundary and drop the now-obsolete clarification
      // bubble.  This keeps the photo/text visibly inside the same report scope
      // that receives it on the server.
      const carriedIndex = previous.findLastIndex((message) => message.role === 'user');
      if (carriedIndex === -1) return [...previous, boundary];
      return [
        ...previous.slice(0, carriedIndex),
        boundary,
        previous[carriedIndex],
      ];
    });
    if (withGreeting) {
      addBotMessage(
        'Hi! I\'m your iReport assistant. You can describe an emergency, attach a photo, or just chat with me.',
      );
    }
  };

  // Keep the latest render-local commands available to the one-shot camera route effect.
  const cameraEntryActionsRef = useRef({ addBotMessage, startNewReport });
  cameraEntryActionsRef.current = { addBotMessage, startNewReport };

  // Consume camera intent only after any saved draft has been restored, so a
  // camera capture cannot be mistaken for evidence on a submitted report.
  useEffect(() => {
    if (entryIntent !== 'new_report') {
      consumedCameraEntryRef.current = false;
    }
    if (!draftReady) return;

    const startsNewReport = entryIntent === 'new_report';
    const cameraImage = typeof attachedImage === 'string' ? attachedImage : null;
    if (!startsNewReport && !cameraImage) return;
    if (startsNewReport && consumedCameraEntryRef.current) return;
    if (!startsNewReport && cameraImage && consumedAttachedImageRef.current === cameraImage) return;

    if (startsNewReport) {
      consumedCameraEntryRef.current = true;
      router.setParams({ attachedImage: undefined, attachedImageCapturedAt: undefined, entryIntent: undefined });
    } else if (cameraImage) {
      consumedAttachedImageRef.current = cameraImage;
      router.setParams({ attachedImage: undefined, attachedImageCapturedAt: undefined });
    }

    userInteractedRef.current = true;
    const cameraProvenance: PhotoProvenance = {
      photoSource: 'live_capture',
      capturedAt: attachedImageCapturedAt || new Date().toISOString(),
    };
    if (cameraImage && startsNewReport) photoProvenanceByUriRef.current[cameraImage] = cameraProvenance;

    if (startsNewReport) {
      const phase = agentK.latestView()?.phase;
      const hasActiveV2Draft = agentK.isV2
        && phase != null
        && !['idle', 'cancelled', 'submitted', 'queued_locally'].includes(phase);
      const hasActiveV1Draft = !agentK.isV2
        && step !== 'done'
        && Boolean(classification || awaitingDetails || userDescription.trim() || reporterInfo || pendingImages.length);

      if (hasActiveV2Draft || hasActiveV1Draft) {
        const imageUris = cameraImage ? [cameraImage] : [];
        pendingCameraEntryPhotosRef.current = imageUris;
        cameraEntryActionsRef.current.addBotMessage(
          conversationLanguageRef.current === 'fil'
            ? 'May hindi ka pa tapos na report. Magsimula ng bagong report gamit ang capture na ito? Mapapalitan ang kasalukuyang draft.'
            : 'You have an unfinished report. Start a new report with this capture? Your current draft will be replaced.',
          undefined,
          undefined,
          'clarification',
        );
        setCameraPromptOpen(true);
        setQuickReplies([
          {
            id: 'camera_new_report',
            label: conversationLanguageRef.current === 'fil' ? 'Bagong report' : 'Start new report',
            variant: 'primary',
          },
          {
            id: 'camera_keep_current',
            label: conversationLanguageRef.current === 'fil' ? 'Ituloy ang draft' : 'Keep current draft',
            variant: 'outline',
          },
        ]);
        return;
      }

      cameraEntryActionsRef.current.startNewReport();
      if (cameraImage) {
        photoProvenanceByUriRef.current[cameraImage] = cameraProvenance;
        setPendingImages([cameraImage]);
      }
      return;
    }

    if (cameraImage) {
      setPendingImages((previous) =>
        previous.includes(cameraImage) ? previous : [...previous, cameraImage].slice(0, 4),
      );
    }
  }, [
    agentK,
    attachedImage,
    attachedImageCapturedAt,
    awaitingDetails,
    classification,
    draftReady,
    entryIntent,
    pendingImages.length,
    reporterInfo,
    step,
    userDescription,
  ]);

  const getCurrentReportMessages = (items: ChatMessageData[]) => {
    const boundaryIndex = items.findLastIndex((message) => message.type === 'separator');
    return boundaryIndex === -1 ? items : items.slice(boundaryIndex + 1);
  };

  // ── Build active state for AI context ─────────────────────────────────

  const buildActiveClassification = () => {
    if (!classification) return undefined;
    return {
      incident_type: classification.incident_type,
      recommended_agency: classification.recommended_agency,
      severity: classification.severity,
      summary: classification.summary,
      reporter_name: reporterInfo?.name || null,
      reporter_age: reporterInfo?.age || null,
      reporter_phone: reporterInfo?.phone || null,
    };
  };

  // ── Check if reporter info is complete ────────────────────────────────

  const isReporterInfoComplete = (info: ReporterInfo | null): boolean => {
    if (!info) return false;
    return (
      !!info.name &&
      isValidPersonName(info.name) &&
      !!info.age &&
      !isNaN(parseInt(info.age, 10)) &&
      parseInt(info.age, 10) >= 13 &&
      parseInt(info.age, 10) <= 120 &&
      !!info.phone &&
      isValidPhilippineMobileNumber(info.phone)
    );
  };

  // ── Status lookup (supports full UUID and short ID) ───────────────────

  const formatIncidentStatus = (incident: any) => {
    const statusText = getResidentStatusPresentation(incident.status).label;
    const agency = getResidentAgencyPresentation(incident.agency_type, incident.status);
    const createdDate = new Date(incident.created_at).toLocaleString('en-PH', {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    });
    return `Report Status\n\nReference: ${getIncidentReference(incident)}\n${agency.label}: ${agency.name}\nType: ${residentIncidentType(incident.incident_type)}\nStatus: ${statusText}\nFiled: ${createdDate}\n\nDescription: ${incident.description || 'N/A'}`;
  };

  const handleStatusLookup = async (idInput: string) => {
    const operation = startOperation('status_lookup', 'checking_status');
    setStep('thinking');
    setInputDisabled(false);
    try {
      const trimmed = extractReferenceId(idInput.trim()) || idInput.trim();

      // ── Agent K v2: owner-bound lookup by canonical reference ──────────
      // The server derives the owner from the resident's token, so a report
      // belonging to someone else is indistinguishable from one that does not
      // exist. `ai_status` and raw agency placeholders are never shown.
      if (agentK.isV2 && isIncidentReference(trimmed)) {
        agentK.setContext('status_lookup');
        const view = await agentK.status(trimmed.toUpperCase());
        agentK.setContext('none');
        if (!finishOperation(operation.requestId)) return;
        if (!view) {
          renderV2Failure();
          setInputDisabled(false);
          return;
        }
        const updated = view.updatedAt
          ? new Date(view.updatedAt).toLocaleString('en-PH', {
              month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
            })
          : null;
        addBotMessage(
          `Report Status\n\nReference: ${view.reference}\nAgency: ${view.agency}\nStatus: ${view.label}\n${view.hint}` +
            (updated ? `\nLast update: ${updated}` : ''),
          undefined,
          undefined,
          'text',
          {
            kind: 'report_status',
            agency: view.agency,
            agencyKey: 'unknown',
            incidentType: 'Report',
            severity: null,
            referenceId: view.reference,
            status: view.label,
          },
        );
        setMode('showing_status');
        setStep('idle');
        setInputDisabled(false);
        return;
      }

      console.log('[handleStatusLookup] input:', idInput, 'extracted:', trimmed, 'session.user.id:', session?.user?.id);

      // Use fresh auth session at lookup time (not stale React state)
      const { data: currentSession } = await supabase.auth.getSession();
      if (!isCurrentOperation(activeOperationRef.current, operation.requestId)) return;
      const currentUserId = currentSession.session?.user?.id || null;
      console.log('[handleStatusLookup] fresh session user id:', currentUserId);

      // Full UUID: exact match with reporter_id filter for visibility
      if (isUUID(trimmed)) {
        let query = supabase
          .from('incidents')
          .select('id, incident_reference, reference_year, reference_number, status, agency_type, created_at, assigned_station_id, description')
          .eq('id', trimmed);

        if (currentUserId) {
          query = query.eq('reporter_id', currentUserId);
        }

        const { data: incident, error: lookupError } = await query.maybeSingle();

        console.log('[handleStatusLookup] full UUID lookup error:', lookupError, 'incident found:', !!incident);

        if (lookupError || !incident) {
          addBotMessage('I could not find a report with that ID. Please check the ID and try again.');
        } else {
          addBotMessage(formatIncidentStatus(incident));
        }
      }
      // Short ID: prefix match
      else if (isIncidentReference(trimmed)) {
        let query = supabase.from('incidents')
          .select('id, incident_reference, reference_year, reference_number, status, agency_type, created_at, assigned_station_id, description')
          .eq('incident_reference', trimmed.toUpperCase());
        if (currentUserId) query = query.eq('reporter_id', currentUserId);
        const { data: incident, error: lookupError } = await query.maybeSingle();
        if (lookupError || !incident) addBotMessage('I could not find a report with that reference. Please check it and try again.');
        else addBotMessage(formatIncidentStatus(incident));
      }
      else if (isShortId(trimmed)) {
        if (!currentUserId) {
          finishOperation(operation.requestId);
          addBotMessage('I need your current session to search reports. Please sign in or submit a report first.');
          setStep('idle');
          setInputDisabled(false);
          return;
        }

        const { data: visibleReports, error: lookupError } = await supabase
          .from('incidents')
          .select('id, incident_reference, reference_year, reference_number, status, agency_type, created_at, description')
          .eq('reporter_id', currentUserId)
          .order('created_at', { ascending: false })
          .limit(100);

        console.log('[handleStatusLookup] short ID lookup error:', lookupError, 'reports found:', visibleReports?.length);

        const matches = (visibleReports || [])
          .filter((incident: any) => String(incident.id).toLowerCase().startsWith(trimmed.toLowerCase()))
          .slice(0, 5);

        console.log('[handleStatusLookup] short ID matches:', matches.length);

        if (lookupError || !matches || matches.length === 0) {
          addBotMessage(`I couldn't find any reports starting with "${trimmed}". Make sure you have the correct Reference ID.`);
        } else if (matches.length === 1) {
          addBotMessage(formatIncidentStatus(matches[0]));
        } else {
          let msg = `I found ${matches.length} reports matching "${trimmed}":\n\n`;
          matches.forEach((inc: any, i: number) => {
            const shortId = getIncidentReference(inc);
            const statusText = getResidentStatusPresentation(inc.status).label;
            const date = new Date(inc.created_at).toLocaleString('en-PH', { month: 'short', day: 'numeric' });
            msg += `${i + 1}. ${shortId}... — ${residentIncidentType(inc.incident_type)} (${statusText}) — ${date}\n`;
          });
          msg += '\nReply with the full ID or more characters to narrow it down.';
          addBotMessage(msg);
        }
      } else {
        addBotMessage('That doesn\'t look like a valid ID. Paste your Reference ID (full or first 4-8 characters) to check status.');
      }

      if (!finishOperation(operation.requestId)) return;
      setMode('showing_status');
      setStep('idle');
      setInputDisabled(false);
    } catch {
      if (activeOperationRef.current && !isCurrentOperation(activeOperationRef.current, operation.requestId)) return;
      finishOperation(operation.requestId);
      setMode('recoverable_error');
      addBotMessage('I could not look up that report. Please try again later.');
      setStep('idle');
      setInputDisabled(false);
    }
  };

  // ── Upload image for classification/submission ────────────────────────

  const handleNaturalStatusLookup = async (statusInput: string) => {
    const exactReference = extractReferenceId(statusInput.trim());
    if (exactReference && isIncidentReference(exactReference)) {
      await handleStatusLookup(exactReference);
      return;
    }
    const operation = startOperation('status_lookup', 'checking_status');
    setStep('thinking');
    setInputDisabled(false);
    try {
      const { data: currentSession } = await supabase.auth.getSession();
      if (!isCurrentOperation(activeOperationRef.current, operation.requestId)) return;
      const currentUserId = currentSession.session?.user?.id;
      if (!currentUserId) {
        finishOperation(operation.requestId);
        setMode('recoverable_error');
        addBotMessage('Sign in to securely check reports linked to your account.', undefined, undefined, 'error');
        setQuickReplies([
          { id: 'sign_in', label: 'Sign in', variant: 'primary' },
          { id: 'new', label: 'Report new incident', variant: 'outline' },
        ]);
        return;
      }

      const { data: reports, error } = await supabase
        .from('incidents')
        .select('id, incident_reference, reference_year, reference_number, status, agency_type, created_at, updated_at, description, location_address')
        .eq('reporter_id', currentUserId)
        .order('created_at', { ascending: false })
        .limit(100);
      if (!finishOperation(operation.requestId)) return;
      if (error) throw error;

      const incidentType = classifyCitizenIntent(statusInput).incidentType;
      const matches = (reports || []).filter((incident: any) => {
        if (!incidentType) return true;
        return String(incident.description || '').toLowerCase().includes(incidentType);
      }).slice(0, 5);

      setMode('showing_status');
      setStep('idle');
      if (matches.length === 0) {
        addBotMessage('I could not find a matching report linked to this account. Try a date or incident type, open report history, or create a new report.');
        setQuickReplies([
          { id: 'status', label: 'Try filters', variant: 'outline' },
          { id: 'report_history', label: 'Report history', variant: 'primary' },
          { id: 'new', label: 'New report', variant: 'outline' },
        ]);
        return;
      }

      if (matches.length > 1) addBotMessage('I found several matching reports. Choose one using its date, location, type, and status:');
      for (const incident of matches) {
        const updatedAt = incident.updated_at || incident.created_at;
        addBotMessage('', undefined, undefined, 'text', {
          kind: 'report_status',
          agency: getResidentAgencyPresentation(incident.agency_type, incident.status).isAssigned
            ? incident.agency_type.toUpperCase()
            : 'ASSIGNMENT PENDING',
          agencyKey: getResidentAgencyPresentation(incident.agency_type, incident.status).isAssigned
            ? incident.agency_type
            : 'unknown',
           incidentType: 'Incident report',
          severity: 1,
          referenceId: getIncidentReference(incident),
          incidentId: incident.id,
          status: getResidentStatusPresentation(incident.status).label,
          lastUpdated: updatedAt ? new Date(updatedAt).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : undefined,
          location: incident.location_address || undefined,
          latestUpdate: 'Open details to view the verified public timeline.',
        });
      }
      setQuickReplies(matches.length === 1
        ? [
            { id: `view_${matches[0].id}`, label: 'View details', variant: 'primary' },
            { id: `correct_${matches[0].id}`, label: 'Add correction', variant: 'outline' },
          ]
        : matches.map((incident: any) => ({
            id: `status_select_${incident.id}`,
             label: `${new Date(incident.created_at).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' })} - ${incident.id.substring(0, 8)}`,
            variant: 'outline' as const,
          })));
    } catch (error: any) {
      if (activeOperationRef.current && !isCurrentOperation(activeOperationRef.current, operation.requestId)) return;
      finishOperation(operation.requestId);
      setMode('recoverable_error');
      addBotMessage(`I could not check your reports: ${error?.message || 'Service unavailable'}.`, undefined, undefined, 'error');
      setQuickReplies([
        { id: 'retry_operation', label: 'Retry', variant: 'primary' },
        { id: 'cancel_operation', label: 'Cancel', variant: 'danger' },
      ]);
    } finally {
      setInputDisabled(false);
    }
  };

  const uploadImageForClassification = async (imageUri: string): Promise<string | null> => {
    // Ensure we have a session for upload
    const { data: currentSession } = await supabase.auth.getSession();
    if (!currentSession.session) {
      try {
        await signInAnonymously();
        await new Promise((resolve) => setTimeout(resolve, 500));
        const { data: newSession } = await supabase.auth.getSession();
        if (!newSession.session) return null;
      } catch {
        return null;
      }
    }

    try {
      const uploadImage = await compressImageForUpload(imageUri);
      const uploadUri = uploadImage.uri;
      const uriWithoutParams = uploadUri.split('?')[0];
      let fileExt = uriWithoutParams.split('.').pop()?.toLowerCase() || 'jpg';
      if (fileExt === 'jpeg') fileExt = 'jpg';
      if (!['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(fileExt)) fileExt = 'jpg';

      const fileName = `${Date.now()}_${Math.random().toString(36).substring(7)}.${fileExt}`;
      const filePath = `incidents/${fileName}`;

      const response = await fetch(uploadUri);
      const arrayBuffer = await response.arrayBuffer();
      const fileData = new Uint8Array(arrayBuffer);

      const { error: uploadError } = await supabase.storage
        .from('incident-media')
        .upload(filePath, fileData, { contentType: `image/${fileExt === 'jpg' ? 'jpeg' : fileExt}`, cacheControl: '3600' });

      if (uploadError) return null;

      const { data: urlData } = supabase.storage.from('incident-media').getPublicUrl(filePath);
      return urlData.publicUrl;
    } catch {
      return null;
    }
  };

  // Upload several images in parallel. Returns the public URLs that uploaded
  // successfully (order preserved, failures dropped).
  const uploadImagesForClassification = async (imageUris: string[]): Promise<string[]> => {
    const results = await Promise.all(imageUris.map((uri) => uploadImageForClassification(uri)));
    if (results.some(url => !url)) {
      // Keep the full selection for retry; never silently send half an update.
      setPendingImages(imageUris);
      return [];
    }
    results.forEach((url, index) => {
      const provenance = photoProvenanceByUriRef.current[imageUris[index]];
      if (url && provenance) photoProvenanceByUriRef.current[url] = provenance;
    });
    return results.filter((url): url is string => !!url);
  };

  // ── Apply classification result from AI ───────────────────────────────

  const applyClassificationResult = (
    result: any,
    text: string,
    responseTimeMs?: number,
    startFresh = false,
    treatAsGeneralHelp = false,
  ) => {
    const activeClassification = startFresh || treatAsGeneralHelp ? null : classification;
    const explicitSubmission = isExplicitSubmissionRequest(text);

    if (treatAsGeneralHelp) {
      // Some older Agent K workers return a triage-style resident_reply even
      // for a conversational question. Do not surface that report wording;
      // use a direct chat answer, or a safety action, and otherwise provide a
      // neutral help prompt.
      const responseText = result.chat_response ||
        (result.intent === 'help' ? result.resident_reply : undefined) ||
        result.safety_action ||
        'I can help explain what to do. Tell me what you want to know, or start a new report when you are ready.';
      addBotMessage(
        responseText,
        undefined,
        responseTimeMs,
        result.needs_context ? 'clarification' : undefined,
      );
      setInputDisabled(false);
      if (classification && !startFresh && step !== 'done') {
        setMode('creating_report');
        if (step === 'confirming') {
          setStep('confirming');
          setQuickReplies([
            { id: 'submit', label: 'Submit report', sendText: 'Submit report', variant: 'primary' },
            { id: 'cancel', label: 'Cancel', sendText: 'Cancel', variant: 'danger' },
          ]);
        } else {
          setStep('has_report');
          setQuickReplies(getReportQuickReplies());
        }
        return;
      }
      setMode('general_help');
      setAwaitingDetails(false);
      setQuickReplies([]);
      return;
    }
    const explicitlyNonEmergency = result.is_emergency === false || result.emergency_state === 'non_emergency';

    // Model prose is useful for help, but emergency responses are rendered
    // with calm app copy so internal severity and routing metadata stay hidden.
    if (result.chat_response && !result.is_emergency && (!activeClassification || explicitlyNonEmergency) && step !== 'collecting_info') {
      addBotMessage(
        result.chat_response,
        undefined,
        responseTimeMs,
        result.needs_context || result.action === 'add_details' ? 'clarification' : undefined,
      );
    }

    // 2. Handle AI-detected actions
    if (result.action === 'cancel') {
      if (activeClassification) {
        addBotMessage('Report cancelled. You can start a new report anytime.');
      }
      resetChat();
      return;
    }

    if (result.action === 'confirm' && activeClassification && explicitSubmission) {
      // User wants to submit — go to reporter info collection or submit
      if (isGuest) {
        const currentInfo = mergeReporterInfo(result);
        if (isReporterInfoComplete(currentInfo)) {
          showFinalConfirmation(currentInfo);
        } else {
          showGuestInfoForm(currentInfo);
        }
      } else {
        fetchProfileAndSubmit();
      }
      return;
    }

    // `add_details` is a valid follow-up action only when a report is already
    // classified. On a fresh report (for example, a new photo after a prior
    // submission), Agent K can still return this action while also returning
    // the new classification. Let that fresh classification continue through
    // the normal report-ready path so the resident gets Send/Add details/
    // Cancel actions instead of a dead-end message with no buttons.
    if (result.action === 'add_details' && activeClassification) {
      setAwaitingDetails(true);
      if (!result.chat_response) {
        addBotMessage(
          conversationLanguageRef.current === 'fil'
            ? 'Ano pa ang gusto mong idagdag? Maaari kang magbigay ng detalye o mag-attach ng litrato.'
            : 'What else would you like to add? You can describe more details or attach another photo.',
          undefined,
          undefined,
          'clarification',
        );
      }
      setStep(activeClassification ? 'has_report' : 'idle');
      setInputDisabled(false);
      setQuickReplies(activeClassification ? getReportQuickReplies() : []);
      return;
    }

    // 3. Update reporter info from AI extraction
    const updatedInfo = mergeReporterInfo(result);

    // Keep contact collection in the structured form. Never fall through to
    // incident classification and recreate the submit prompt after invalid input.
    if (step === 'collecting_info') {
      if (isReporterInfoComplete(updatedInfo)) {
        showFinalConfirmation(updatedInfo);
      } else {
        showGuestInfoForm(updatedInfo);
      }
      setInputDisabled(false);
      return;
    }

    // 4. Handle emergency classification. An explicit non-emergency result
    // must win over the stale active-report UI state; otherwise a normal
    // photo/follow-up is incorrectly pushed back into the emergency flow.
    if (result.is_emergency === true || (activeClassification && step === 'has_report' && !explicitlyNonEmergency)) {
      setMode('creating_report');
      const language = detectConversationLanguage(text);
      conversationLanguageRef.current = language;
      const classificationResult: ClassificationResult = {
        recommended_agency: result.recommended_agency || activeClassification?.recommended_agency || 'unknown',
        severity: result.severity ?? activeClassification?.severity ?? null,
        incident_type: result.incident_type || activeClassification?.incident_type,
        summary: result.summary || activeClassification?.summary,
        suggested_description: result.suggested_description || text,
        is_emergency: true,
      };

      // Check if classification changed from what we had
      const isNewOrChanged = !activeClassification ||
        activeClassification.incident_type !== classificationResult.incident_type ||
        activeClassification.severity !== classificationResult.severity ||
        activeClassification.recommended_agency !== classificationResult.recommended_agency;

      setClassification(classificationResult);
      setUserDescription((prev) => text ? (prev ? `${prev}\n${text}` : text) : prev);

      const combinedDescription = [userDescription, text].filter(Boolean).join('\n');

      if (!activeClassification && needsMoreIncidentContext(text, classificationResult.incident_type, result.needs_context)) {
        const knownType = isKnownIncidentType(classificationResult.incident_type);
        const question = (knownType && result.next_question) || (language === 'fil'
          ? FILIPINO_CONTEXT_QUESTIONS[classificationResult.incident_type] || 'Ano mismo ang nangyari at saan ito nangyayari?'
          : CONTEXT_QUESTIONS[classificationResult.incident_type] || 'What happened, where is it, and is anyone in immediate danger?');
        const agencyName = AGENCY_LABELS[classificationResult.recommended_agency];
        const residentPrompt = agencyName && knownType
          ? (language === 'fil'
            ? `Tutulungan kitang ipadala ito sa ${agencyName}. ${question}`
            : `I can help send this to ${agencyName}. ${question}`)
          : (language === 'fil'
            ? `Tutulungan kitang ihanda ang report na ito. ${question}`
            : `I can help prepare this report. ${question}`);
        addBotMessage(
          residentPrompt,
          undefined,
          responseTimeMs,
          'clarification',
        );
        setStep('has_report');
        setAwaitingDetails(true);
        setQuickReplies([]);
        setInputDisabled(false);
        return;
      }

      // A short answer to a safety question, such as "gising pa", is context,
      // not permission to submit. Ask only for the missing location before
      // exposing report actions.
      if (!hasIncidentLocationContext(combinedDescription)) {
        addBotMessage(
          language === 'fil'
            ? 'Salamat. Nasaan mismo ang insidente o ang taong nangangailangan ng tulong?'
            : 'Thanks. Where exactly is the incident or the person who needs help?',
          undefined,
          responseTimeMs,
          'clarification',
        );
        setStep('has_report');
        setAwaitingDetails(true);
        setQuickReplies([]);
        setInputDisabled(false);
        return;
      }

      // Routing metadata stays internal. Keep the citizen-facing response calm
      // and do not expose the severity score or an agency card.
      if (isNewOrChanged) {
        addBotMessage(
          language === 'fil'
            ? 'Naitala ko na ang mga detalye. Maaari mo itong ipadala ngayon o magdagdag pa ng impormasyon.'
            : 'I have the details. You can send the report now or add more information.',
          undefined,
          responseTimeMs
        );
      } else {
        addBotMessage(
          language === 'fil' ? 'Salamat. Idinagdag ko iyon sa report.' : 'Thanks. I added that to the report.',
          undefined,
          responseTimeMs,
        );
      }

      const freshReportNeedsActions = !activeClassification && result.action === 'add_details';
      if (!result.action || (result.action === 'confirm' && !explicitSubmission) || freshReportNeedsActions) {
        setStep('has_report');
        setAwaitingDetails(false);
        setQuickReplies(getReportQuickReplies());
      }
      setInputDisabled(false);
      return;
    }

    // 5. Handle keyword-matched needs_context (ask follow-up before VLM classification)
    if (result.needs_context && result.source === 'keyword') {
      const question = CONTEXT_QUESTIONS[result.incident_type] || 'Can you tell me more about what happened?';
      if (!result.chat_response) {
        addBotMessage(question, undefined, responseTimeMs, 'clarification');
      }
      // Store basic classification but don't finalize — wait for user context
      setClassification({
        recommended_agency: result.recommended_agency,
        severity: result.severity,
        incident_type: result.incident_type,
        summary: result.summary,
        suggested_description: text,
        is_emergency: true,
      });
      setUserDescription(text);
      setStep('has_report');
      setAwaitingDetails(true);
      setInputDisabled(false);
      return;
    }

    // 6. Non-emergency — just chat
    if (!result.chat_response) {
      addBotMessage(
        conversationLanguageRef.current === 'fil'
          ? 'Hindi ko pa matukoy ang insidente. Sabihin kung ano ang nangyari at saan ito nangyayari, o mag-attach ng litrato.'
          : 'I cannot identify the incident yet. Tell me what happened and where it is happening, or attach a photo.',
        undefined,
        undefined,
        'clarification',
      );
    }
    setMode('general_help');

    // If we were in has_report step (user was asking questions about their report),
    // keep the state. Otherwise stay idle.
    if (step === 'has_report' || step === 'confirming') {
      setStep(activeClassification ? 'has_report' : 'idle');
      setQuickReplies(activeClassification ? getReportQuickReplies() : []);
    } else {
      setStep('idle');
      setQuickReplies([]);
    }
    setInputDisabled(false);
  };

  // ── Merge reporter info from AI response ──────────────────────────────

  const mergeReporterInfo = (result: any): ReporterInfo => {
    const current = reporterInfo || { name: '', age: '', phone: '' };
    const updated: ReporterInfo = {
      name: result.reporter_name || current.name,
      age: result.reporter_age ? String(result.reporter_age) : current.age,
      phone: result.reporter_phone ? normalizePhilippineMobileNumber(String(result.reporter_phone)) : current.phone,
    };
    if (updated.name || updated.age || updated.phone) {
      setReporterInfo(updated);
    }
    return updated;
  };

  // ── Quick reply helpers ───────────────────────────────────────────────

  const getReportQuickReplies = (): QuickReply[] => conversationLanguageRef.current === 'fil'
    ? [
        { id: 'submit', label: 'Ipadala ngayon', variant: 'primary' },
        { id: 'details', label: 'Magdagdag', variant: 'outline' },
        { id: 'cancel', label: 'Kanselahin', variant: 'danger' },
      ]
    : [
        { id: 'submit', label: 'Submit now', variant: 'primary' },
        { id: 'details', label: 'Add details', variant: 'outline' },
        { id: 'cancel', label: 'Cancel', variant: 'danger' },
      ];

  const showGuestInfoForm = (initialValues?: Partial<GuestInfoValues>) => {
    setStep('collecting_info');
    setMode('creating_report');
    setInputDisabled(false);
    setQuickReplies([]);
    addBotMessage(
      conversationLanguageRef.current === 'fil'
        ? 'Bago natin ipadala, kailangan ko ang pangalan, edad, at phone number mo para makapag follow up ang agency.'
        : 'Before we send this, I need your name, age, and phone number so the agency can follow up.',
      undefined,
      undefined,
      'text',
      undefined,
      initialValues || {},
    );
  };

  const handleGuestInfoSubmit = (values: GuestInfoValues) => {
    const normalized: ReporterInfo = {
      name: values.name.trim(),
      age: values.age.trim(),
      phone: normalizePhilippineMobileNumber(values.phone),
    };
    setReporterInfo(normalized);

    if (!normalized.name || !isValidPersonName(normalized.name)) {
      addBotMessage('Please enter a name, or choose Anonymous.');
      return;
    }
    const age = parseInt(normalized.age, 10);
    if (isNaN(age) || age < 13 || age > 120) {
      addBotMessage(conversationLanguageRef.current === 'fil' ? 'Pakilagay ang tamang edad.' : 'Please enter a valid age.');
      return;
    }
    if (!isValidPhilippineMobileNumber(normalized.phone)) {
      addBotMessage(
        conversationLanguageRef.current === 'fil'
          ? 'Pakilagay ang 11 digit na phone number na nagsisimula sa 09.'
          : 'Please use an 11 digit phone number starting with 09.',
      );
      return;
    }

    // Same form, same rules, two destinations. A v2 report never goes through
    // `showFinalConfirmation` (which drives the v1 Supabase submit): the
    // coordinator owns the confirmation boundary, so the validated details are
    // handed to it as facts and the send card comes back from its own state.
    if (v2CollectingReporterRef.current) {
      const reporter = normalizeReporterDetails({
        name: normalized.name,
        age: normalized.age,
        phone: normalized.phone,
      });
      if (!reporter) {
        addBotMessage('Please check your name, age, and phone number.');
        return;
      }
      void runV2Review(reporter, v2SubmitAfterReviewRef.current);
      return;
    }

    showFinalConfirmation(normalized);
  };

  const handleGuestInfoCancel = () => {
    if (v2CollectingReporterRef.current) {
      const sendAfterReview = v2SubmitAfterReviewRef.current;
      // Nothing was dispatched, so the coordinator is still `ready_for_review`
      // and the resident can review again whenever they want.
      v2CollectingReporterRef.current = false;
      v2SubmitAfterReviewRef.current = false;
      agentK.setContext('none');
      addBotMessage('No problem. The report is still here if you want to continue later.');
      setStep('has_report');
      setMode('creating_report');
      setQuickReplies([
        {
          id: sendAfterReview ? 'v2_send' : 'v2_review',
          label: sendAfterReview ? 'Send report' : 'Review report',
          variant: 'primary',
        },
        { id: 'cancel', label: 'Cancel', variant: 'danger' },
      ]);
      return;
    }
    addBotMessage('No problem. The report is still here if you want to continue later.');
    setQuickReplies(getReportQuickReplies());
    setStep('has_report');
    setMode('creating_report');
  };

  // ── Agent K v2 turn ───────────────────────────────────────────────────

  /**
   * Render the coordinator's authoritative presentation as chat.
   *
   * The screen never decides what phase the resident is in: every line comes
   * from `presentCoordinatorState` through the hook, and the Send card is
   * offered only when the coordinator says `canSend`.
   *
   * It reads `latestView()` rather than `agentK.view`: this runs immediately
   * after an awaited coordinator call, and the React state value captured by this
   * render is still the pre-call one, so a first turn would render nothing.
   */
  const readV2DraftDetails = (): DraftDetails => {
    const facts = agentK.snapshotConfirmedFacts();
    const value = (key: string) => [...facts].reverse().find(fact => fact.key === key)?.value || '';
    return { description: value('description'), address: value('location_address_override') || value('location_address'),
      latitude: value('latitude') ? Number(value('latitude')) : effectiveLocation?.coords.latitude ?? NaN,
      longitude: value('longitude') ? Number(value('longitude')) : effectiveLocation?.coords.longitude ?? NaN,
      occurredAtText: value('occurred_at_text'), media: v2MediaRef.current };
  };

  const requireConfirmedDraftLocation = () => {
    const status = [...agentK.snapshotConfirmedFacts()].reverse().find(fact => fact.key === 'incident_location_status')?.value;
    if (status === 'confirmed') return true;
    setHighlightDraftLocation(true);
    flatListRef.current?.scrollToEnd({ animated: true });
    return false;
  };

  const renderV2View = () => {
    const view = agentK.latestView();
    if (!view) return;
    // Show the resident-owned draft details before analysis as well as at the
    // final confirmation boundary. This makes the chat behave like an editable
    // form without waiting for Agent K's advisory work.
    const reviewSummary =
      view.phase === 'ready_for_review' || view.phase === 'final_confirmation'
        ? formatReviewSummary(agentK.latestReview() ?? {
            confirmedDetails: [],
            suggestions: [],
            location: null,
            mediaCount: 0,
            safetyGuidance: null,
            openQuestion: null,
          })
        : '';
    const detail = [reviewSummary, view.detail].filter(Boolean).join('\n\n');
    // Model-first turns return their resident-facing answer in helpResponse.
    // Prefer it over the phase headline so a successful 200 response cannot
    // appear to make the conversation stop. Include it in the dedupe key so a
    // new answer on the same clarification phase is still rendered.
    const coordinatorReply = view.helpResponse?.trim() || '';
    const stateText = detail ? `${view.headline}\n\n${detail}` : view.headline;
    const messageText = coordinatorReply && reviewSummary
      ? `${coordinatorReply}\n\n${detail}`
      : coordinatorReply || stateText;
    const messageKey = [view.phase, view.reference || '', coordinatorReply, messageText].join('|');
    if (lastRenderedV2MessageRef.current !== messageKey) {
      lastRenderedV2MessageRef.current = messageKey;
      addBotMessage(
        messageText,
        undefined,
        undefined,
        view.phase === 'needs_clarification'
          ? 'clarification'
          : view.phase === 'submitted'
            ? 'success'
            : view.phase === 'recoverable_error'
              ? 'error'
              : 'text',
        view.phase === 'submitted' && view.reference
          ? {
              kind: 'submission_receipt',
              agency: 'ASSIGNMENT PENDING',
              agencyKey: 'unknown',
              incidentType: 'Report',
              severity: null,
              referenceId: view.reference,
              status: 'Report received',
            }
          : undefined,
      );
    }

    // `canSend` is true for the immediate draft-send state and the final
    // confirmation state. Analysis is advisory and no longer gates submission.
    if (view.canSend) {
      setStep('confirming');
      setQuickReplies([
        { id: 'v2_send', label: 'Send report', variant: 'primary' },
        {
          id: 'v2_edit_location_address',
          label: appLanguage === 'tl' ? 'I-edit ang detalye' : 'Edit details',
          variant: 'outline',
        },
        { id: 'cancel', label: 'Cancel', variant: 'danger' },
      ]);
      return;
    }
    if (view.phase === 'ready_for_review') {
      setStep('has_report');
      setQuickReplies([
        { id: 'v2_review', label: 'Review report', variant: 'primary' },
        {
          id: 'v2_edit_location_address',
          label: appLanguage === 'tl' ? 'I-edit ang detalye' : 'Edit details',
          variant: 'outline',
        },
        { id: 'cancel', label: 'Cancel', variant: 'danger' },
      ]);
      return;
    }
    if (view.phase === 'submitted') {
      setStep('done');
      setMode('showing_status');
      // Accepted server-side, so it is no longer a draft. It stays visible in
      // the transcript and under submitted reports, never in both places.
      // A model-first post-submission append may be waiting for confirmation
      // or retry. Keep that durable intent in the draft store until its own
      // append succeeds or the resident cancels it.
      const receipt = agentK.latestReceipt();
      if (receipt && archivedV2Receipt.current !== receipt.incident_id) {
        archivedV2Receipt.current = receipt.incident_id;
        void saveCompletedChatSession(draftScope, {
          reportId: receipt.incident_id,
          incidentReference: receipt.reference,
          title: 'Incident report',
          incidentType: 'Report',
          status: 'Report received',
          createdAt: messages.find(message => message.timestamp)?.timestamp ?? Date.now(),
          completedAt: Date.parse(receipt.accepted_at) || Date.now(),
          messages,
          conversationHistory: conversationHistoryRef.current,
        }, true);
      }
      if (!pendingModelAppendRef.current) {
        clearPendingDraftSave();
        clearDraft(draftScope);
      }
      setQuickReplies([
        { id: 'v2_add_evidence', label: 'Add photos or details', variant: 'outline' },
        { id: 'v2_add_correction', label: 'Add correction', variant: 'outline' },
        { id: 'new', label: 'Start a new report', sendText: 'Start a new report', variant: 'primary' },
        { id: 'status', label: 'Check status', sendText: 'Check status', variant: 'outline' },
      ]);
      return;
    }
    if (view.phase === 'recoverable_error') {
      setStep(classification ? 'has_report' : 'idle');
      setQuickReplies([
        {
          id: 'v2_retry',
          // A submission failure retries the send, not the conversation turn.
          label: v2RetryTargetRef.current === 'submission' ? 'Try sending again' : 'Retry',
          variant: 'primary',
        },
        ...(agentK.missingRequiredFacts().includes('description') ? [{
          id: 'v2_edit_location_address',
          label: appLanguage === 'tl' ? 'I-edit ang detalye' : 'Edit details',
          variant: 'outline' as const,
        }] : []),
        { id: 'cancel', label: 'Cancel', variant: 'danger' },
      ]);
      return;
    }
    if (view.phase === 'queued_locally') {
      // The v2 queue now owns this confirmed report, so the chat draft is
      // released. The wording above says saved-on-device, not sent.
      clearPendingDraftSave();
      clearDraft(draftScope);
      setStep('done');
      setMode('offline');
      setQuickReplies([
        { id: 'new', label: 'Start a new report', sendText: 'Start a new report', variant: 'primary' },
      ]);
      return;
    }
    setStep('idle');
    setQuickReplies([]);
  };

  const renderV2Failure = () => {
    // Read through the ref for the same reason `renderV2View` does: this runs
    // straight after an awaited call, before the new state is visible here.
    const failure = agentK.latestFailure();
    // `aborted` is a superseded request the resident already moved past: it has
    // deliberately empty copy so nothing is shown.
    if (!failure || failure.message === '') return;
    addV2ErrorOnce(failure.message);
    setStep('idle');
    if (failure.category === 'not_found') {
      setQuickReplies([
        { id: 'new', label: 'Start a new report', sendText: 'Start a new report', variant: 'primary' },
        { id: 'cancel', label: 'Cancel', variant: 'danger' },
      ]);
      return;
    }
    const canCancel = Boolean(
      agentK.snapshotIdentifiers().v2ReportScopeId
      || pendingModelAppendRef.current
      || v2AppendTarget
      || v2RetryTargetRef.current === 'submission'
      || v2RetryTargetRef.current === 'append',
    );
    setQuickReplies([
      ...(failure.needsSignIn ? [{ id: 'sign_in', label: 'Sign in', variant: 'primary' as const }] : []),
      ...(failure.canRetry
        ? [{
            id: 'v2_retry',
            label: v2RetryTargetRef.current === 'submission' ? 'Try sending again' : 'Retry',
            variant: 'primary' as const,
          }]
        : []),
      ...(canCancel ? [{ id: 'cancel', label: 'Cancel', variant: 'danger' as const }] : []),
    ]);
  };

  /**
   * Adopt a restored v2 draft's report scope.
   *
   * Returns true when the screen state has been taken over by the resumed report.
   * A `lost` scope keeps the ORIGINAL idempotency key (so a later send still
   * collapses onto one incident) but must not be presented as an active report,
   * because the coordinator no longer holds its facts.
   */
  const resumeV2Draft = async (draft: {
    v2ConversationId?: string | null;
    v2ReportScopeId?: string | null;
    v2SubmissionIdempotencyKey?: string | null;
    v2OperationId?: string | null;
    updatedAt?: number;
  }): Promise<boolean> => {
    const outcome = await agentK.resumeScope({
      conversationId: draft.v2ConversationId || '',
      reportScopeId: draft.v2ReportScopeId || '',
      submissionIdempotencyKey: draft.v2SubmissionIdempotencyKey || '',
      operationId: draft.v2OperationId || '',
      createdAt: draft.updatedAt || Date.now(),
    });
    if (outcome === 'resumed') {
      lastUnreachableV2DraftRef.current = null;
      renderV2View();
      return true;
    }
    if (outcome === 'unreachable') {
      // Transient offline/server error — preserve the saved draft and any
      // pending append so the resident can retry resuming once back online.
      lastUnreachableV2DraftRef.current = draft;
      const failure = agentK.latestFailure();
      addV2ErrorOnce(
        failure?.message
          || 'I could not reach the report service to resume your draft. Your details are still saved on this device.',
      );
      setStep('idle');
      setQuickReplies([
        ...(failure?.needsSignIn ? [{ id: 'sign_in', label: 'Sign in', variant: 'primary' as const }] : []),
        { id: 'v2_retry_resume', label: 'Retry resume', variant: 'primary' },
        { id: 'cancel', label: 'Cancel', variant: 'danger' },
      ]);
      return true;
    }
    if (outcome === 'lost') {
      lastUnreachableV2DraftRef.current = null;
      // A submitted append cannot be retried against a coordinator scope that
      // no longer exists. Drop only that pending append intent and let the
      // resident explicitly start a new report; never replay it into a new
      // scope.
      pendingModelAppendRef.current = null;
      setPendingModelAppend(null);
      setV2AppendTarget(null);
      v2RetryTargetRef.current = 'analysis';
      agentK.setContext('none');
      addBotMessage(
        'I could not pick up that report where it left off. Your details are still on this device — please start it again.',
        undefined,
        undefined,
        'error',
      );
      setStep('idle');
      setQuickReplies([
        { id: 'new', label: 'Start a new report', sendText: 'Start a new report', variant: 'primary' },
      ]);
      return true;
    }
    // 'unusable': there was no v2 identity to adopt (or no resident session), so
    // the ordinary restored-draft state stands.
    return false;
  };

  /** Route a submitted-report interpretation into an explicit next action. */
  const handleSubmittedTurnInterpretation = async (text: string): Promise<boolean> => {
    const view = agentK.latestView();
    const interpretation = agentK.latestTurnInterpretation();
    if (view?.phase !== 'submitted' || !interpretation) return false;

    if (interpretation.intent === 'status_lookup') {
      await handleNaturalStatusLookup(text);
      return true;
    }

    if (
      (interpretation.intent === 'append_evidence' || interpretation.intent === 'append_correction')
      && (interpretation.target === 'previous_report' || interpretation.target === 'selected_reference')
      && view.reference
    ) {
      const kind = interpretation.intent === 'append_evidence' ? 'evidence' : 'correction';
      const prepared = agentK.prepareAppend(kind, view.reference, text.trim());
      const pending: PendingModelAppend = {
        reference: prepared.targetReference,
        kind: prepared.kind,
        text: prepared.text,
        operationKey: prepared.operationKey,
        createdAt: prepared.createdAt,
      };
      pendingModelAppendRef.current = pending;
      setPendingModelAppend(pending);
      setV2AppendTarget({ reference: view.reference, kind });
      agentK.setContext(kind === 'evidence' ? 'adding_evidence' : 'adding_correction');
      setMode('general_help');
      setStep('idle');
      setQuickReplies([
        {
          id: 'confirm_append',
          label: kind === 'evidence' ? 'Add to report' : 'Add this correction',
          variant: 'primary',
        },
        { id: 'cancel', label: 'Cancel', variant: 'danger' },
      ]);
      addBotMessage(
        kind === 'evidence'
          ? 'Add these photos or details to your submitted report?'
          : 'I understood this as a correction to your submitted report. Add it to the report history?',
        undefined,
        undefined,
        'clarification',
      );
      setInputDisabled(false);
      return true;
    }
    return false;
  };

  const restoreActiveDraftControlsAfterInterrupt = () => {
    if (agentK.isV2) {
      if (agentK.latestView()) {
        renderV2View();
      } else {
        setStep('idle');
      }
      return;
    }
    if (step === 'confirming' && classification) {
      setMode('creating_report');
      setQuickReplies([
        { id: 'submit', label: 'Submit report', sendText: 'Submit report', variant: 'primary' },
        { id: 'cancel', label: 'Cancel', sendText: 'Cancel', variant: 'danger' },
      ]);
    } else if (classification) {
      setMode('creating_report');
      setStep('has_report');
      setQuickReplies(getReportQuickReplies());
    } else {
      setStep('idle');
    }
  };

  const cancelDispatcherFollowUp = () => {
    setDispatcherFollowUp(null);
    setV2AppendTarget(null);
    v2RetryTargetRef.current = 'analysis';
    router.setParams({
      clarificationIncidentId: undefined,
      clarificationReference: undefined,
      clarificationRequestId: undefined,
      clarificationQuestion: undefined,
    });
    addBotMessage(
      conversationLanguageRef.current === 'fil'
        ? 'Kinansela ang follow-up. Hindi binago ang naipadala mong report.'
        : 'Follow-up cancelled. Your submitted report is unchanged.',
    );
    setInputDisabled(false);
    restoreActiveDraftControlsAfterInterrupt();
  };

  const cancelV2PendingAppendLocally = () => {
    pendingModelAppendRef.current = null;
    setPendingModelAppend(null);
    setV2AppendTarget(null);
    v2RetryTargetRef.current = 'analysis';
    agentK.setContext('none');
    clearPendingDraftSave();
    clearDraft(draftScope);
    addBotMessage('Update cancelled. Your submitted report is unchanged.');
    setMode('showing_status');
    setStep('done');
    setInputDisabled(false);
    if (agentK.latestView()?.phase === 'submitted') {
      setQuickReplies([
        { id: 'v2_add_evidence', label: 'Add photos or details', variant: 'outline' },
        { id: 'v2_add_correction', label: 'Add correction', variant: 'outline' },
        { id: 'new', label: 'Start a new report', sendText: 'Start a new report', variant: 'primary' },
        { id: 'status', label: 'Check status', sendText: 'Check status', variant: 'outline' },
      ]);
    } else {
      setQuickReplies([
        { id: 'new', label: 'Start a new report', sendText: 'Start a new report', variant: 'primary' },
        { id: 'status', label: 'Check status', sendText: 'Check status', variant: 'outline' },
      ]);
    }
  };

  const cancelV2ActiveDraft = async (turnToken?: number): Promise<boolean> => {
    const hasScope = Boolean(agentK.snapshotIdentifiers().v2ReportScopeId);
    if (!hasScope) {
      v2MediaRef.current = [];
      v2RetryTargetRef.current = 'analysis';
      v2CollectingReporterRef.current = false;
      void agentK.reset();
      addBotMessage('Report cancelled. Nothing was sent. You can start a new report anytime.');
      resetChat();
      return true;
    }
    const cancelled = await agentK.cancelDraft();
    if (turnToken !== undefined && v2TurnTokenRef.current !== turnToken) return false;
    if (!cancelled) {
      const failureCategory = agentK.latestFailure()?.category;
      const online = await isOnline();
      if (turnToken !== undefined && v2TurnTokenRef.current !== turnToken) return false;
      if (!online || failureCategory === 'offline' || failureCategory === 'not_found' || failureCategory === 'timeout') {
        v2MediaRef.current = [];
        v2RetryTargetRef.current = 'analysis';
        v2CollectingReporterRef.current = false;
        void agentK.reset();
        addBotMessage('Report cancelled. Nothing was sent. You can start a new report anytime.');
        resetChat();
        return true;
      }
      renderV2Failure();
      return false;
    }
    v2MediaRef.current = [];
    v2RetryTargetRef.current = 'analysis';
    v2CollectingReporterRef.current = false;
    addBotMessage('Report cancelled. Nothing was sent. You can start a new report anytime.');
    resetChat();
    return true;
  };

  const isQueuedTurnForCurrentScope = (
    queued: PersistedV2Turn,
    identity: { v2ConversationId: string | null; v2ReportScopeId: string | null },
  ): boolean => {
    const queuedEpoch = v2QueuedTurnEpochRef.current.get(queued);
    if (queuedEpoch !== undefined && queuedEpoch !== v2ReportEpochRef.current) {
      return false;
    }
    if (queued.reportScopeId === null) {
      // Queued while Turn 1 was still creating the initial report scope in this
      // same session epoch — valid once Turn 1 establishes the scope.
      return queuedEpoch === v2ReportEpochRef.current;
    }
    return (
      queued.conversationId === identity.v2ConversationId
      && queued.reportScopeId === identity.v2ReportScopeId
    );
  };

  /**
   * One resident turn on Agent K v2.
   *
   * Images are uploaded through the app's existing Supabase storage path, then
   * every uploaded image keeps the media id it was assigned at selection time —
   * all of them, not just the first.
   */
  const runV2Turn = async (
    text: string,
    imageUris: string[],
    fromQueue = false,
    expectedReportScopeId: string | null = null,
    preparedVideo?: SelectedMedia,
    expectedEpoch: number | null = null,
  ) => {
    if (fromQueue) {
      if (expectedEpoch !== null && expectedEpoch !== v2ReportEpochRef.current) {
        return;
      }
      const currentScopeId = agentK.snapshotIdentifiers().v2ReportScopeId;
      if (expectedReportScopeId !== null && expectedReportScopeId !== currentScopeId) {
        return;
      }
      if (expectedReportScopeId === null && expectedEpoch === null) {
        return;
      }
    }
    if ((v2TurnPending || v2TurnPendingRef.current) && !fromQueue) {
      // Steering is ordered and scope-bound: wait for the current coordinator
      // operation to reach its boundary instead of dropping the resident turn or
      // opening a second report.
      const identity = agentK.snapshotIdentifiers();
      const queuedTurn: PersistedV2Turn = {
        text,
        imageUris,
        conversationId: identity.v2ConversationId,
        reportScopeId: identity.v2ReportScopeId,
      };
      v2QueuedTurnEpochRef.current.set(queuedTurn, v2ReportEpochRef.current);
      v2QueuedTurnsRef.current.push(queuedTurn);
      setV2QueueRevision((revision) => revision + 1);
      return;
    }
    const turnToken = v2TurnTokenRef.current + 1;
    v2TurnTokenRef.current = turnToken;
    setStep('thinking');
    setInputDisabled(true);
    // Covers upload, reverse geocoding, and the complete coordinator request.
    // The row is transient UI rather than a synthetic chat message.
    v2TurnPendingRef.current = true;
    setV2TurnPending(true);
    // A failure from here is an analysis failure, so Retry re-runs this turn.
    v2RetryTargetRef.current = 'analysis';
    const hasText = text.trim().length > 0;
    const currentPhase = agentK.latestView()?.phase ?? null;

    try {
    // Cancellation is a deterministic authority-boundary command. Handle it
    // before upload or clarification routing so "Cancel" can never become a
    // clarification fact or trigger a new incident.
    if (hasText && isExplicitCancelText(text)) {
      if (pendingModelAppendRef.current || v2AppendTarget) {
        cancelV2PendingAppendLocally();
        return;
      }
      if (!currentPhase && !lastUnreachableV2DraftRef.current && !agentK.snapshotIdentifiers().v2ReportScopeId) {
        addBotMessage(
          'There is no active report to cancel. You can start a new report when you are ready.',
          undefined,
          undefined,
          'text',
        );
        setStep('idle');
        setQuickReplies([{ id: 'new', label: 'Start a new report', sendText: 'Start a new report', variant: 'primary' }]);
        return;
      }
      if (currentPhase === 'submitted') {
        addBotMessage(
          'This report has already been sent and cannot be cancelled. You can add a correction or check its status.',
          undefined,
          undefined,
          'text',
        );
        renderV2View();
        return;
      }
      await cancelV2ActiveDraft(turnToken);
      return;
    }

      // Give the first free-typed message to Agent K's brain before opening a
      // report.  Idle text is not automatically an incident: greetings,
      // capability questions, and ordinary conversation must remain outside
      // report state.  Only an incident-like interpretation continues into
      // the normal start_report flow below.  Photo-only input remains a report
      // candidate because there is no text to interpret at this boundary.
      const idleEntry = currentPhase == null
        || currentPhase === 'idle'
        || currentPhase === 'cancelled';
      if (idleEntry && hasText && imageUris.length === 0 && !preparedVideo) {
        let interpretation: Awaited<ReturnType<ReturnType<typeof getAgentKV2Client>['askResidentHelp']>>;
        try {
          interpretation = await getAgentKV2Client().askResidentHelp(text.trim());
        } catch (error) {
          if (v2TurnTokenRef.current !== turnToken) return;
          const category = error instanceof AgentKV2Error ? error.category : 'unknown';
          if (category === 'aborted') return;
          const errorCopy = category === 'offline'
            ? 'I could not reach the report service. Please check your connection and try again.'
            : category === 'timeout'
              ? 'That took longer than expected. You can try again.'
              : category === 'unauthorized'
                ? 'Please sign in to continue with this report.'
                : 'I could not reach the report assistant right now. Please try again.';
          addV2ErrorOnce(errorCopy);
          setStep('idle');
          setQuickReplies([
            ...(category === 'unauthorized' ? [{ id: 'sign_in', label: 'Sign in', variant: 'primary' as const }] : []),
            ...(category !== 'unauthorized' ? [{ id: 'v2_retry', label: 'Retry', variant: 'primary' as const }] : []),
          ]);
          return;
        }
        if (v2TurnTokenRef.current !== turnToken) return;
        // An intention such as "I want to report something" is still ordinary
        // conversation. Start a draft only once the resident supplies actual
        // incident detail; media-only turns already bypass this idle text path.
        const reportLike = interpretation.turn_intent === 'report_detail';
        if (!reportLike) {
          addBotMessage(
            interpretation.chat_response || 'How can I help?',
            undefined,
            undefined,
            'text',
          );
          setStep('idle');
          setQuickReplies([
            { id: 'new', label: 'Start a new report', sendText: 'Start a new report', variant: 'primary' },
          ]);
          return;
        }
      }

      let media: SelectedMedia[] = preparedVideo ? [preparedVideo] : [];
      if (imageUris.length > 0) {
        const selected = assignMediaIds(
          imageUris,
          undefined,
          photoProvenanceByUriRef.current,
        );
        const uploaded = await Promise.all(selected.map(async (item) => ({ ...item, remoteUrl: await uploadImageForClassification(item.localUri) })));
        if (v2TurnTokenRef.current !== turnToken) return;
        const successful = uploaded.filter((item) => Boolean(item.remoteUrl));
        if (successful.length !== selected.length) {
          addBotMessage(
            'I could not upload your photo. Please try again, or send a text description instead.',
            undefined,
            undefined,
            'error',
          );
          setStep('idle');
          setQuickReplies([{ id: 'v2_retry', label: 'Retry', variant: 'primary' }]);
          return;
        }
        media = successful;
      }

      const commitAuthorizedMedia = () => {
        const committedIds = new Set(agentK.snapshotIdentifiers().v2MediaIds);
        const authorized = media.filter((item) => committedIds.has(item.mediaId));
        if (authorized.length === 0) return;
        const existingIds = new Set(v2MediaRef.current.map((item) => item.mediaId));
        // Display an accepted resident clip before rendering the coordinator's
        // updated draft. The committed media IDs also make retries idempotent.
        if (preparedVideo && authorized.some((item) => item.mediaId === preparedVideo.mediaId)
          && !existingIds.has(preparedVideo.mediaId)) {
          addUserMessage(text || 'Video attached', undefined, preparedVideo.remoteUrl || preparedVideo.localUri);
        }
        v2MediaRef.current = [
          ...v2MediaRef.current,
          ...authorized.filter((item) => !existingIds.has(item.mediaId)),
        ];
        const existingUrls = new Set(classifiedMediaUrlsRef.current);
        classifiedMediaUrlsRef.current = [
          ...classifiedMediaUrlsRef.current,
          ...authorized
            .map((item) => item.remoteUrl)
            .filter((url): url is string => {
              if (!url) return false;
              return !existingUrls.has(url);
            }),
        ];
      };

      // Which event this turn may become is decided by the coordinator's own
      // phase, not by "have we started". An event sent in the wrong state is
      // `_ignored(...)` server-side — HTTP 200 with an unchanged state — so a
      // blind dispatch would look accepted and record nothing.
      const route = resolveV2TurnRoute(agentK.latestView()?.phase ?? null);
      if (route === 'not_accepted') {
        // Model-first interpretation: a free-typed message in a phase the old
        // client used to drop (ready_for_review, final_confirmation,
        // recoverable_error) is still interpreted by the coordinator, which
        // applies deterministic policy and answers. Photo-only turns use a
        // neutral description so the coordinator can decide whether the media
        // belongs to this report, an earlier report, or a new incident.
        const interpretationText = hasText
          ? text
          : currentPhase === 'ready_for_review' || currentPhase === 'final_confirmation'
            ? ''
            : 'The resident attached additional photo evidence.';
        const ok = await agentK.residentTurn(interpretationText, media);
        if (v2TurnTokenRef.current !== turnToken) return;
        if (!ok) {
          renderV2Failure();
          return;
        }
        commitAuthorizedMedia();
        const handledSubmitted = await handleSubmittedTurnInterpretation(interpretationText);
        if (v2TurnTokenRef.current !== turnToken) return;
        if (handledSubmitted) return;
        // `renderV2View` owns rendering the coordinator response. Appending the
        // reply here as well creates duplicate bubbles for the same turn.
        renderV2View();
        return;
      }
      let location: { latitude: number; longitude: number; address: string } | null = null;
      let reportLocation = effectiveLocation;
      if (route === 'start_report') {
        if (reportLocation?.coords.latitude == null || reportLocation?.coords.longitude == null) {
          const refreshedLocation = await refreshLocation();
          if (v2TurnTokenRef.current !== turnToken) return;
          reportLocation = computeOverrideLocation(Platform.OS as string, simState, refreshedLocation);
        }
        const latitude = reportLocation?.coords.latitude;
        const longitude = reportLocation?.coords.longitude;
        let address = '';
        if (latitude != null && longitude != null && isInsideCamarinesNorte(latitude, longitude)) {
          try {
            const geoResult = await reverseGeocodeWithOSM(latitude, longitude);
            if (v2TurnTokenRef.current !== turnToken) return;
            address = formatPhilippineAddress(geoResult.formattedAddress);
          } catch {
            if (v2TurnTokenRef.current !== turnToken) return;
            /* Resident can set address in the editor. */
          }
        }
        location = { latitude: latitude ?? NaN, longitude: longitude ?? NaN, address };

      }
      // A photo-only first turn is immediately sendable: the persisted incident
      // still receives a neutral description, which later resident text may
      // replace as an append-only draft correction before confirmation. Unlike
      // the v1 prose blob, location is NOT embedded here; latitude, longitude,
      // and address travel as structured facts.
      const photoOnly = route === 'start_report' && text.trim() === '' && media.length > 0;
      const description = photoOnly
        ? preparedVideo ? 'Video report with one short clip and no written description.' : `Photo report with ${media.length} photo${media.length > 1 ? 's' : ''} and no written description.`
        : text;
      const sessionHistoryForContext = route === 'start_report'
        ? await loadChatSessionHistory(draftScope)
        : [];
      if (v2TurnTokenRef.current !== turnToken) return;
      const reportContext: V2ReportContextInput | undefined = route === 'start_report'
        ? {
            reportTime: new Date().toISOString(),
            ...(globalLocation ? { reporterDevice: {
              latitude: globalLocation.coords.latitude, longitude: globalLocation.coords.longitude,
              capturedAt: new Date(globalLocation.timestamp).toISOString(), accuracy: globalLocation.coords.accuracy,
            } } : {}),
            reporterToIncidentDistanceMeters:
              globalLocation && reportLocation
                ? distanceMeters(
                    globalLocation.coords.latitude,
                    globalLocation.coords.longitude,
                    reportLocation.coords.latitude,
                    reportLocation.coords.longitude,
                  )
                : null,
            history: conversationHistoryRef.current.slice(-12).map((entry) => ({
                  event: entry.role,
                  occurredAt: entry.occurredAt ?? null,
                  detail: entry.content,
                  source: 'resident_app',
                })),
            relatedReports: sessionHistoryForContext
                  .filter((item) => Boolean(item.incidentReference))
                  .slice(0, 8)
                  .map((item) => ({
                    reference: item.incidentReference!,
                    relationship: 'previous resident report',
                    summary: item.title,
                    incidentType: item.incidentType,
                    status: item.status,
                    reportedAt: item.createdAt ? new Date(item.createdAt).toISOString() : null,
                  })),
          }
        : undefined;
      if (route === 'start_report') {
        const detectedLocation = normalizeLocationDetails(location!);
        const usableLocation = detectedLocation && !isCoordinateAddress(detectedLocation.address)
          && detectedLocation.address !== 'Address not found' && isInsideCamarinesNorte(detectedLocation.latitude, detectedLocation.longitude)
          ? detectedLocation : null;
        const ok = await agentK.start(description, media, usableLocation, false,
          { ...reportContext, incidentLocationConfirmed: Boolean(usableLocation) }, true, true);
        if (v2TurnTokenRef.current !== turnToken) return;
        if (!ok) { renderV2Failure(); return; }
        v2MediaRef.current = []; classifiedMediaUrlsRef.current = [];
        commitAuthorizedMedia();
        setHighlightDraftLocation(false);
        renderV2View();
        return;
      }
      const ok = await agentK.residentTurn(
        text.trim() || (preparedVideo ? 'The resident attached video evidence.' : media.length > 0 ? 'The resident attached additional photo evidence.' : text), media);
      if (v2TurnTokenRef.current !== turnToken) return;
      if (!ok) {
        renderV2Failure();
        return;
      }
      commitAuthorizedMedia();
      const handledSubmitted = await handleSubmittedTurnInterpretation(
        text.trim() || (media.length > 0 ? 'The resident attached additional photo evidence.' : text),
      );
      if (v2TurnTokenRef.current !== turnToken) return;
      if (handledSubmitted) return;
      renderV2View();
    } finally {
      if (v2TurnTokenRef.current === turnToken) {
        v2TurnPendingRef.current = false;
        setV2TurnPending(false);
        setInputDisabled(false);
        // Keep post-submission photos attached until the resident chooses
        // Add evidence or Add correction; otherwise a photo-only update
        // would be interpreted but could not be appended afterward.
        if (!preparedVideo) setPendingImages(
          agentK.latestView()?.phase === 'submitted' ? imageUris : [],
        );
      }
      if (v2TurnTokenRef.current === turnToken) {
        const identity = agentK.snapshotIdentifiers();
        const queuedIndex = v2QueuedTurnsRef.current.findIndex((queued) =>
          isQueuedTurnForCurrentScope(queued, identity),
        );
        const queued = queuedIndex >= 0
          ? v2QueuedTurnsRef.current.splice(queuedIndex, 1)[0]
          : null;
        if (queued) {
          const queuedEpoch = v2QueuedTurnEpochRef.current.get(queued) ?? null;
          setV2QueueRevision((revision) => revision + 1);
          setTimeout(
            () => void runV2Turn(queued.text, queued.imageUris, true, queued.reportScopeId, undefined, queuedEpoch),
            0,
          );
        }
      }
    }
  };

  // ── Agent K v2 review boundary ────────────────────────────────────────

  const handleVideoSend = async (text: string, video: VideoAttachment): Promise<boolean> => {
    if (!agentK.isV2 || v2TurnPending || videoSendPendingRef.current || dispatcherFollowUp || agentK.latestView()?.phase === 'submitted') return false;
    if (v2MediaRef.current.some((item) => /\.(mp4|mov|webm)(?:\?|$)/i.test(item.remoteUrl || '') && item.mediaId !== video.mediaId)) {
      Alert.alert('One video per report', 'This report already has a video. You can add photos or a description.');
      return false;
    }
    videoSendPendingRef.current = true;
    setVideoUploadStatus('Preparing video…');
    setInputDisabled(true);
    const scopeAtStart = agentK.snapshotIdentifiers().v2ReportScopeId;
    const tokenAtStart = v2TurnTokenRef.current;
    try {
      let media = videoUploadsRef.current.get(video.mediaId);
      if (!media) {
        const { data } = await supabase.auth.getSession();
        if (!data.session) await signInAnonymously();
        const { data: authenticated } = await supabase.auth.getSession();
        if (!authenticated.session) throw new Error('Please reconnect and retry the upload.');
        const path = `incidents/${video.mediaId}.${video.extension}`;
        const { data: uploaded } = supabase.storage.from('incident-media').getPublicUrl(path);
        await uploadVideo(video, uploaded.publicUrl, authenticated.session.access_token, process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '',
          (percent) => setVideoUploadStatus(percent === 100 ? 'Uploaded. Preparing report…' : `Uploading video… ${percent}%`));
        media = {
          mediaId: video.mediaId,
          localUri: video.uri,
          remoteUrl: uploaded.publicUrl,
          ...(video.photoProvenance ? { photoProvenance: video.photoProvenance } : {}),
        };
        videoUploadsRef.current.set(video.mediaId, media);
      }
      // A reset/cancellation during upload must never attach to a new report.
      if (scopeAtStart !== agentK.snapshotIdentifiers().v2ReportScopeId || tokenAtStart !== v2TurnTokenRef.current) return false;
      setVideoUploadStatus('Uploaded. Preparing report…');
      if (!agentK.snapshotIdentifiers().v2MediaIds.includes(media.mediaId)) {
        await runV2Turn(text, [], false, null, media);
      }
      const accepted = agentK.snapshotIdentifiers().v2MediaIds.includes(media.mediaId);
      if (!accepted) Alert.alert('Video not added yet', 'Your clip and message are still attached. Retry sending, or remove the clip and continue with text or photos.');
      return accepted;
    } catch (error) {
      Alert.alert('Video not sent', error instanceof Error ? error.message : 'Please retry. Your draft and clip are still here.');
      return false;
    } finally {
      videoSendPendingRef.current = false;
      setVideoUploadStatus('');
      setInputDisabled(false);
    }
  };

  /**
   * Move a v2 report from `ready_for_review` to `final_confirmation`, carrying
   * the resident's validated reporter details with it.
   *
   * Ordering is dictated by the coordinator, not chosen here. `transition.py`
   * accepts `ApplyCorrection` ONLY while the status is `ready_for_review`, and
   * `request_final_confirmation` leaves that status — so the reporter facts must
   * go in first, in the same call. Skipping them would still return HTTP 200 and
   * then persist the backend's own "Fast report user" / age-30 placeholders.
   */
  // resume steering turns persisted with the draft after an app restart. A
  // lost coordinator session deliberately does not replay them: the restored
  // screen stays recoverable instead of silently creating a new scope.
  useEffect(() => {
    if (!draftReady || !agentK.isV2 || v2TurnPending || v2TurnPendingRef.current) return;
    const view = agentK.latestView();
    if (!view) return;
    const identity = agentK.snapshotIdentifiers();
    const queuedIndex = v2QueuedTurnsRef.current.findIndex((queued) =>
      isQueuedTurnForCurrentScope(queued, identity),
    );
    if (queuedIndex < 0) return;
    const queued = v2QueuedTurnsRef.current.splice(queuedIndex, 1)[0];
    const queuedEpoch = v2QueuedTurnEpochRef.current.get(queued) ?? null;
    setV2QueueRevision((revision) => revision + 1);
    setTimeout(
      () => void runV2Turn(queued.text, queued.imageUris, true, queued.reportScopeId, undefined, queuedEpoch),
      0,
    );
    // runV2Turn is intentionally a render-local command; the queue revision is
    // the stable trigger for this one-shot drain.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentK, draftReady, v2QueueRevision, v2TurnPending]);

  const showV2Validation = (missing: readonly string[]) => {
    addBotMessage(reportValidationMessage(missing, appLanguage), undefined, undefined, 'error');
    setStep('has_report');
    setQuickReplies([
      missing.some(key => key.startsWith('reporter_'))
        ? { id: 'v2_review', label: appLanguage === 'tl' ? 'Suriin ang detalye mo' : 'Check your details', variant: 'primary' }
        : { id: 'v2_edit_location_address', label: appLanguage === 'tl' ? 'I-edit ang detalye' : 'Edit details', variant: 'primary' },
      { id: 'cancel', label: 'Cancel', variant: 'danger' },
    ]);
  };

  const executeV2Review = async (reporter: V2ReporterDetails, submitAfterReview = false) => {
    v2CollectingReporterRef.current = false;
    v2RetryTargetRef.current = 'analysis';
    agentK.setContext('none');
    setQuickReplies([]);
    setInputDisabled(true);
    setReviewingReportMedia(agentK.needsMediaReview());
    try {
      const ok = await agentK.review(reporter);
      setReviewingReportMedia(false);
      if (!ok) {
        renderV2Failure();
        if (agentK.latestFailure()?.canRetry) {
          setQuickReplies([submitAfterReview
            ? { id: 'v2_send', label: 'Send report', variant: 'primary' }
            : { id: 'v2_review', label: 'Review report', variant: 'primary' }]);
        }
        return;
      }
      // The coordinator's own fact list is the authority on completeness. A gap
      // here would be rejected by the deployed in-province CHECK constraint, so
      // the report is held back with resident-safe copy instead of being sent.
      const missing = agentK.missingRequiredFacts();
      if (missing.length > 0) {
        showV2Validation(missing);
        return;
      }
      if (submitAfterReview && agentK.latestView()?.phase === 'ready_for_review') {
        renderV2View();
        return;
      }
      if (submitAfterReview) {
        await submitV2Report();
      } else {
        renderV2View();
      }
    } finally {
      v2SubmitAfterReviewRef.current = false;
      setReviewingReportMedia(false);
      setInputDisabled(false);
    }
  };

  const runV2Review = async (reporter: V2ReporterDetails, submitAfterReview = false) => {
    if (reviewV2LockRef.current) return;
    reviewV2LockRef.current = true;
    try {
      await executeV2Review(reporter, submitAfterReview);
    } finally {
      reviewV2LockRef.current = false;
    }
  };

  /**
   * Ask for the reporter details a v2 review needs.
   *
   * Reuses the SAME form and the SAME validation the v1 path uses. The flag
   * routes the form's submit handler to the coordinator instead of a direct
   * Supabase write — v2 never inserts an incident row from the app.
   */
  const collectV2ReporterInfo = (
    initialValues?: Partial<GuestInfoValues>,
    submitAfterReview = false,
  ) => {
    v2CollectingReporterRef.current = true;
    v2SubmitAfterReviewRef.current = submitAfterReview;
    agentK.setContext('collecting_reporter_info');
    showGuestInfoForm(initialValues);
  };

  /**
   * Entry point behind the "Review report" control.
   *
   * A registered resident's profile is looked up and used silently when it is
   * complete; anything missing or invalid falls through to the form rather than
   * being substituted. A guest always fills the form.
   */
  const startV2Review = async ({ submitAfterReview = false }: { submitAfterReview?: boolean } = {}) => {
    if (reviewV2LockRef.current) return;
    if (!requireConfirmedDraftLocation()) return;
    reviewV2LockRef.current = true;
    try {
      v2SubmitAfterReviewRef.current = submitAfterReview;
      if (isGuest || !session?.user?.id) {
        collectV2ReporterInfo(reporterInfo || undefined, submitAfterReview);
        return;
      }
      let info: ReporterInfo;
      try {
        info = await loadRegisteredReporterInfo();
      } catch {
        addBotMessage('I could not retrieve your profile. Please tell me your name, age, and phone number.');
        collectV2ReporterInfo(reporterInfo || undefined, submitAfterReview);
        return;
      }
      setReporterInfo(info);
      const normalizedPhone = normalizePhilippineMobileNumber(info.phone);
      const reporter = normalizeReporterDetails({
        name: info.name,
        age: info.age,
        phone: normalizedPhone,
      });
      // `normalizeReporterDetails` returns null rather than a best guess, which is
      // what forces the form to open instead of a placeholder reaching the report.
      if (!reporter || !isReporterInfoComplete({ ...info, phone: normalizedPhone })) {
        collectV2ReporterInfo({ ...info, phone: normalizedPhone }, submitAfterReview);
        return;
      }
      await executeV2Review(reporter, submitAfterReview);
    } finally {
      reviewV2LockRef.current = false;
    }
  };

  // ── Main send handler ─────────────────────────────────────────────────

  const screenFollowUpAttachments = async (reference: string, urls: string[], imageUris: string[]) => {
    setReviewingReportMedia(true);
    try {
      const provenance = Object.fromEntries(urls.flatMap(url => {
        const photo = photoProvenanceByUriRef.current[url];
        return photo ? [[url, photo] as const] : [];
      }));
      if (await reviewIncidentAttachments(reference, urls, appLanguage === 'tl', provenance)) return true;
    } catch {
      addBotMessage(
        appLanguage === 'tl' ? 'Hindi masuri ang naka-attach na media. Pakisubukan ulit.' : 'The attachments could not be reviewed. Please try again.',
        undefined, undefined, 'error',
      );
    } finally {
      setReviewingReportMedia(false);
    }
    setPendingImages(imageUris);
    setStep('idle');
    return false;
  };

  const handleSend = async (text: string, options: SendOptions = {}) => {
    if (followUpSubmittingRef.current) return;
    const queueV2SteeringTurn = () => {
      const queuedText = text.trim();
      const queuedImages = options.imageUris || pendingImages;
      if (agentK.isV2 && (v2TurnPending || v2TurnPendingRef.current) && (queuedText || queuedImages.length > 0)) {
        const identity = agentK.snapshotIdentifiers();
        const queuedTurn: PersistedV2Turn = {
          text,
          imageUris: queuedImages,
          conversationId: identity.v2ConversationId,
          reportScopeId: identity.v2ReportScopeId,
        };
        v2QueuedTurnEpochRef.current.set(queuedTurn, v2ReportEpochRef.current);
        v2QueuedTurnsRef.current.push(queuedTurn);
        setV2QueueRevision((revision) => revision + 1);
        setPendingImages([]);
        if (!options.isRetry && !options.skipUserMessage) {
          addUserMessage(text, queuedImages.length > 0 ? queuedImages : undefined);
        }
      }
    };
    if (inputDisabled) {
      queueV2SteeringTurn();
      return;
    }
    if (handleSendLockRef.current) {
      queueV2SteeringTurn();
      return;
    }

    handleSendLockRef.current = true;
    try {
    // If the resident typed into ChatInput while GuestInfoCard was open,
    // clear reporter-collection state so the card does not intercept later turns.
    if (v2CollectingReporterRef.current) {
      v2CollectingReporterRef.current = false;
      v2SubmitAfterReviewRef.current = false;
      agentK.setContext('none');
    }

    // Once a report has been submitted, later chat turns must not reuse its
    // classification and resurrect the Review & send card. Explicit new
    // report flows already set startFresh; a post-receipt turn is equivalent.
    const startFreshForTurn = options.startFresh || step === 'done';
    const turnClassification = startFreshForTurn ? null : classification;
    const hasText = text.trim().length > 0;
    const rawImageUris = options.imageUris || pendingImages;
    const hasAttachedMedia = rawImageUris.length > 0;
    // If the user actually attached a photo/video, treat it as a report or
    // follow-up turn — never strip attached media as a general question.
    const genericQuestionTurn = hasText && !hasAttachedMedia && isLikelyGeneralQuestion(text);
    // A bare greeting (hi/hello/kamusta) is conversational, not report
    // evidence. It must never trigger the v2 start_report route, which would
    // use the greeting text as the incident description and jump straight to
    // "ready to review".
    const greetingTurn = hasText && !hasAttachedMedia && detectIntent(text).intent === 'greeting';
    const conversationalTurn = genericQuestionTurn || greetingTurn;
    const imageUris = conversationalTurn ? [] : rawImageUris;
    const hasImage = hasAttachedMedia;
    if (!hasText && !hasImage) return;
    const currentV2PhaseForHelp = agentK.latestView()?.phase ?? null;
    const hasActiveV2DraftForHelp = Boolean(
      agentK.isV2
      && currentV2PhaseForHelp
      && !['idle', 'cancelled', 'submitted', 'queued_locally'].includes(currentV2PhaseForHelp),
    );
    const hasActiveV1DraftForHelp = Boolean(
      !agentK.isV2
      && step !== 'done'
      && (turnClassification || awaitingDetails || userDescription.trim()),
    );
    const previousModeForHelp = mode;
    // Conversational turns must not inherit the active incident transcript.
    // The model can still answer from the current message; sending the report
    // evidence/history here makes it prone to treating a question as another
    // detail and replying that it was added to the report.
    const historyForRequest = conversationalTurn
      ? []
      : (options.history || conversationHistoryRef.current);
    const turnCorrectionIncidentId = options.startFresh || conversationalTurn ? null : correctionIncidentId;
    if (hasText) {
      conversationLanguageRef.current = detectConversationLanguage(text, conversationLanguageRef.current);
    }
    userInteractedRef.current = true;

    if (activeOperationRef.current) {
      if (activeOperationRef.current.operationType === 'report_submission') return;
      cancelActiveOperation(false);
    }

    setPendingImages([]);
    if (!options.isRetry && !options.skipUserMessage) {
      addUserMessage(text, imageUris.length > 0 ? imageUris : undefined);
    } else {
      setMessages((previous) => {
        const errorIndex = previous.findLastIndex(
          (message) => message.role === 'bot' && message.type === 'error',
        );
        return errorIndex === -1
          ? previous
          : previous.filter((_, index) => index !== errorIndex);
      });
    }
    setInputDisabled(false);
    setQuickReplies([]);

    // Explicit cancel exits dispatcher follow-up cleanly instead of appending "Cancel".
    if (dispatcherFollowUp && hasText && isExplicitCancelText(text)) {
      cancelDispatcherFollowUp();
      return;
    }

    // A typed request to start over is an explicit report-boundary choice, just
    // like the quick-reply action. Do not let the active coordinator interpret
    // it as another detail for the previous draft.
    const currentV2Phase = agentK.latestView()?.phase;
    if (
      agentK.isV2
      && currentV2Phase
      && currentV2Phase !== 'idle'
      && currentV2Phase !== 'cancelled'
      && isExplicitNewReportRequest(text)
    ) {
      startNewReport();
      return;
    }

    // A dispatcher follow-up is an explicit continuation of a submitted
    // report. Keep it in chat, but append the resident's answer to that exact
    // report instead of letting the new-report classifier reinterpret it.
    if (dispatcherFollowUp && (hasText || hasImage)) {
      followUpSubmittingRef.current = true;
      setFollowUpPending(true);
      setInputDisabled(true);
      setStep('thinking');
      v2RetryTargetRef.current = 'append';
      setV2AppendTarget({ reference: dispatcherFollowUp.reference, kind: 'evidence' });
      try {
        let replyText = text.trim();
        if (hasImage) {
          const attachmentUrls = await uploadImagesForClassification(imageUris);
          if (attachmentUrls.length === 0) {
            addBotMessage('Hindi na-upload ang photo. Pakisubukan ulit.', undefined, undefined, 'error');
            setStep('idle');
            setQuickReplies([
              { id: 'cancel_dispatcher_followup', label: conversationLanguageRef.current === 'fil' ? 'Kanselahin' : 'Cancel', variant: 'danger' },
            ]);
            return;
          }
          if (!await screenFollowUpAttachments(dispatcherFollowUp.incidentId, attachmentUrls, imageUris)) return;
          replyText = [replyText, `Attached follow-up evidence: ${attachmentUrls.join(', ')}`]
            .filter(Boolean)
            .join('\n');
        }
        const appendResult = await agentK.evidence(dispatcherFollowUp.reference, replyText);
        if (!appendResult) {
          renderV2Failure();
          setStep('idle');
          return;
        }
        const answeredIncidentId = dispatcherFollowUp.incidentId;
        setDispatcherFollowUp(null);
        setV2AppendTarget(null);
        v2RetryTargetRef.current = 'analysis';
        router.setParams({
          clarificationIncidentId: undefined,
          clarificationReference: undefined,
          clarificationRequestId: undefined,
          clarificationQuestion: undefined,
        });
        setMode('showing_status');
        setStep('done');
        addBotMessage(
          conversationLanguageRef.current === 'fil'
            ? 'Salamat. Naidagdag ko ang sagot mo sa report at ina-assess na ulit ito ng Agent K.'
            : 'Thanks. I added your answer to the report, and Agent K is reassessing it now.',
          undefined,
          undefined,
          'success',
        );
        setQuickReplies([
          { id: `view_${answeredIncidentId}`, label: 'View report', variant: 'primary' },
          { id: 'new', label: 'Start a new report', sendText: 'Start a new report', variant: 'outline' },
        ]);
        return;
      } finally {
        followUpSubmittingRef.current = false;
        setFollowUpPending(false);
        setInputDisabled(false);
      }
    }

    const currentReportMessages = getCurrentReportMessages(messages);
    const hasCompletedReportContext = Boolean(
      step === 'done' ||
      currentReportMessages.some((message) => message.card?.kind === 'submission_receipt'),
    );
    const boundaryDecision = decideReportBoundary({
      hasCompletedReport: hasCompletedReportContext,
      hasActiveScope: !hasCompletedReportContext && Boolean(turnCorrectionIncidentId || turnClassification),
      input: hasImage ? 'photo' : 'text',
    });

    // Status requests are typed read operations, including after a v2 report
    // has been submitted. Keep them out of the post-submission interpretation
    // path so "Check status" followed by a canonical reference cannot be
    // mistaken for new report evidence by the model.
    const statusLikeTurn = hasCompletedReportContext && hasText && !hasImage && (
      /\b(check|status|track|where is|update on|earlier report|my report)\b/i.test(text)
      || Boolean(extractReferenceId(text.trim()))
    );
    if (statusLikeTurn) {
      await handleNaturalStatusLookup(text);
      return;
    }

    // Submitted v2 turns still belong to the coordinator's post-submission
    // policy. Keep this before local status/boundary heuristics, including when
    // `step === 'done'`, so text and photo-only updates are interpreted first.
    if (
      agentK.isV2
      && agentK.latestView()?.phase === 'submitted'
      && !v2AppendTarget
      && !options.startFresh
      && (hasText || hasImage)
    ) {
      await runV2Turn(text, imageUris);
      return;
    }

    // Status questions and canonical references are already supported local
    // operations. They must bypass the new-vs-existing report guard, otherwise
    // every status turn after submission is incorrectly presented as a new
    // report decision and the same hardcoded prompt accumulates in the chat.
    // ── Agent K v2: append to a selected, already-accepted report ────────
    // Runs before everything else so an append can never fall through to the
    // new-report classifier and create a second incident.
    if (agentK.isV2 && v2AppendTarget) {
      if (hasText && isExplicitCancelText(text)) {
        cancelV2PendingAppendLocally();
        return;
      }
      const target = v2AppendTarget;
      followUpSubmittingRef.current = true;
      setFollowUpPending(true);
      setInputDisabled(true);
      setStep('thinking');
      try {
        let updateText = text.trim();
        if (hasImage) {
          const urls = await uploadImagesForClassification(imageUris);
          if (urls.length === 0) {
            addBotMessage(
              'I could not upload your photo. Please try again.',
              undefined,
              undefined,
              'error',
            );
            setStep('idle');
            setQuickReplies([{ id: 'cancel', label: 'Cancel', variant: 'danger' }]);
            return;
          }
          if (!await screenFollowUpAttachments(target.reference, urls, imageUris)) {
            return;
          }
          updateText = [updateText, `Attached photo evidence: ${urls.join(', ')}`]
            .filter(Boolean)
            .join('\n');
        }
        if (updateText === '') {
          setStep('idle');
          return;
        }
        const accepted =
          target.kind === 'evidence'
            ? await agentK.evidence(target.reference, updateText)
            : await agentK.correction(target.reference, updateText);
        if (!accepted) {
          v2RetryTargetRef.current = 'append';
          const failedAppend = agentK.latestPendingAppend();
          if (failedAppend) {
            const pending: PendingModelAppend = {
              reference: failedAppend.targetReference,
              kind: failedAppend.kind,
              text: failedAppend.text,
              operationKey: failedAppend.operationKey,
              createdAt: failedAppend.createdAt,
            };
            pendingModelAppendRef.current = pending;
            setPendingModelAppend(pending);
          }
          // The pending append keeps its durable operation key, so tapping retry
          // replays the same append instead of adding a second update.
          renderV2Failure();
          return;
        }
        setV2AppendTarget(null);
        pendingModelAppendRef.current = null;
        setPendingModelAppend(null);
        agentK.setContext('none');
        setMode('showing_status');
        setStep('done');
        addBotMessage(
          target.kind === 'evidence'
            ? `Added to report ${accepted.incident_reference}.`
            : `Correction added to report ${accepted.incident_reference}. The original details are kept.`,
          undefined,
          undefined,
          'success',
        );
        setQuickReplies([
          { id: 'status', label: 'Check status', sendText: 'Check status', variant: 'outline' },
          { id: 'new', label: 'Start a new report', sendText: 'Start a new report', variant: 'primary' },
        ]);
        return;
      } finally {
        followUpSubmittingRef.current = false;
        setFollowUpPending(false);
        setInputDisabled(false);
      }
    }

    // Every unscoped turn after a completed report is ambiguous, whether it is
    // text, a photo, or both.  Never infer "new report" from a photo and never
    // infer "append" from wording alone: require the resident to choose the
    // report boundary before analysis or mutation.
    if (
      (hasImage || (agentK.isV2 && hasText)) &&
      boundaryDecision.kind === 'ask_new_or_existing' &&
      !turnCorrectionIncidentId &&
      !options.startFresh
    ) {
      setPendingImageTurn({ text, imageUris });
      setMode('clarifying_intent');
      setStep('idle');
      addBotMessage(
        conversationLanguageRef.current === 'fil'
          ? 'Idadagdag ba ito sa naunang report, o bagong insidente ito?'
          : 'Should I add this to your earlier report, or is this a new incident?',
        undefined,
        undefined,
        'clarification',
      );
      setQuickReplies(conversationLanguageRef.current === 'fil'
        ? [
            { id: 'image_additional', label: 'Idagdag sa naunang report', variant: 'primary' },
            { id: 'image_new', label: 'Bagong report', variant: 'outline' },
          ]
        : [
            { id: 'image_additional', label: 'Add to earlier report', variant: 'primary' },
            { id: 'image_new', label: 'New report', variant: 'outline' },
          ]);
      return;
    }

    // A typed correction request should behave like the receipt action and
    // never fall through to the report submission classifier.
    if (!turnCorrectionIncidentId && hasText && /\b(add|make)\s+(a\s+)?correction\b|\bcorrect\s+(my|the)\s+report\b/i.test(text)) {
      const latestReceipt = [...messages].reverse().find((message) => message.card?.incidentId || message.card?.referenceId);
      // v2 appends are addressed by canonical reference only. A raw incident
      // UUID is never sent to the coordinator and never shown to the resident.
      if (agentK.isV2) {
        const targetReference = latestReceipt?.card?.referenceId || null;
        if (targetReference) {
          setV2AppendTarget({ reference: targetReference, kind: 'correction' });
          agentK.setContext('adding_correction');
          setMode('general_help');
          setStep('idle');
          setQuickReplies([{ id: 'cancel', label: 'Cancel', variant: 'danger' }]);
          addBotMessage(
            `What needs correcting on report ${targetReference}? Your correction is added to the report and the original details are kept.`,
          );
          return;
        }
      }
      const latestIncidentId = latestReceipt?.card?.incidentId || latestReceipt?.card?.referenceId || null;

      if (latestIncidentId) {
        setCorrectionIncidentId(latestIncidentId);
        setMode('general_help');
        setStep('idle');
        setQuickReplies([{ id: 'cancel_correction', label: 'Cancel', variant: 'danger' }]);
        addBotMessage(
          conversationLanguageRef.current === 'fil'
            ? 'Ano ang kailangang itama? Idadagdag ko ang note mo sa history ng report.'
            : 'What needs correcting? I will add your note to the report history.',
        );
        return;
      }
    }

    // Corrections append to the existing report history. They must never enter
    // the new-report submission path or create a second incident.
    if (turnCorrectionIncidentId && (hasText || hasImage)) {
      if (hasText && isExplicitCancelText(text)) {
        setCorrectionIncidentId(null);
        setMode('showing_status');
        setStep('done');
        addBotMessage('Correction cancelled. Your submitted report is unchanged.');
        setQuickReplies([
          { id: 'status', label: 'Check status', sendText: 'Check status', variant: 'outline' },
          { id: 'new', label: 'Start a new report', sendText: 'Start a new report', variant: 'primary' },
        ]);
        return;
      }
      followUpSubmittingRef.current = true;
      setFollowUpPending(true);
      setInputDisabled(true);
      setStep('thinking');
      try {
        let updateText = text.trim();
        let attachmentUrls: string[] = [];
        if (hasImage) {
          attachmentUrls = await uploadImagesForClassification(imageUris);
          if (attachmentUrls.length === 0) throw new Error('The attached photo could not be uploaded.');
          if (!await screenFollowUpAttachments(turnCorrectionIncidentId, attachmentUrls, imageUris)) return;
          updateText = [
            updateText,
            `Attached photo evidence: ${attachmentUrls.join(', ')}`,
          ].filter(Boolean).join('\n');
        }
        const { error } = await supabase.from('incident_updates').insert({
          incident_id: turnCorrectionIncidentId,
          author_id: session?.user?.id || null,
          update_text: updateText,
          update_type: hasImage ? 'attachment' : 'correction',
          source: 'citizen',
          visible_to_reporter: true,
        });
        if (error) throw error;
        setCorrectionIncidentId(null);
        setMode('showing_status');
        setStep('done');
        addBotMessage('Thanks. I added that correction to the report history.');
        setQuickReplies([{ id: 'status', label: 'See status', sendText: 'Check status', variant: 'outline' }]);
      } catch (error: any) {
        setStep('idle');
        addBotMessage(`I could not save that correction: ${error?.message || 'Please try again.'}`, undefined, undefined, 'error');
        setQuickReplies([{ id: 'cancel_correction', label: 'Cancel', variant: 'danger' }]);
      } finally {
        followUpSubmittingRef.current = false;
        setFollowUpPending(false);
        setInputDisabled(false);
      }
      return;
    }

    // Phase 6: Progressive timeout handles (hoisted so catch can clear them)

    let classificationOperation: ActiveChatOperation | null = null;
    try {
      // ── Fast path 1: UUID or short ID status lookup ─────────────────
      const referenceId = hasText ? extractReferenceId(text.trim()) : null;
      const activeV2Phase = agentK.isV2 && [
        'needs_clarification', 'ready_for_review', 'final_confirmation', 'recoverable_error', 'submitted',
      ].includes(agentK.latestView()?.phase ?? '');
      if (referenceId && !activeV2Phase && (isUUID(referenceId) || isShortId(referenceId) || isIncidentReference(referenceId))) {
        await handleStatusLookup(referenceId);
        return;
      }

      // A v2 conversation with no settled report has no semantic reason to run
      // the legacy classifier. Start the coordinator-owned draft path directly;
      // the coordinator/model then interprets subsequent turns.
      const v2UnscopedTurn = agentK.isV2
        && !activeV2Phase
        && [null, 'idle', 'cancelled'].includes(agentK.latestView()?.phase ?? null)
        && (hasText || hasImage)
        // A text-only general/help question or bare greeting is conversational,
        // not report evidence. Do not let the v2 start_report route create a
        // draft for messages such as "paano po mag report" or "hello".
        // Those turns continue through the normal help/AI path below.
        && !conversationalTurn
        && !startFreshForTurn;
      if (v2UnscopedTurn) {
        await runV2Turn(text, imageUris);
        return;
      }

      // Once a v2 draft is active, semantic meaning belongs to the coordinator.
      // Do not even run the legacy client classifier for this turn.
      if (activeV2Phase && (hasText || hasImage) && !conversationalTurn) {
        await runV2Turn(text, imageUris);
        return;
      }

      const conversationIntent = classifyCitizenIntent(text);
      const treatAsGeneralHelp = conversationalTurn || conversationIntent.intent === 'general_help';
      // ── Agent K v2: report evidence goes to the coordinator ─────────────
      // A status lookup above and a general question below stay on the local
      // paths; everything that is report evidence is handled by v2. The v1
      // classifier is never called for a v2 conversation, so v1 behavior is
      // unchanged for v1 conversations.
      if (
        conversationIntent.intent === 'new_report'
        && !treatAsGeneralHelp
        && !conversationIntent.incidentType
        && !turnClassification
      ) {
        setMode('creating_report');
        setStep('idle');
        addBotMessage(
          conversationLanguageRef.current === 'fil'
            ? 'Sige. Ano ang nangyari at saan ito nangyayari? Sabihin din agad kung may taong nasa panganib.'
            : 'Okay. What happened and where is it happening? Tell me right away if anyone is in danger.',
        );
        return;
      }
      if (conversationIntent.intent === 'status_lookup') {
        setCorrectionIncidentId(null);
        setClassification(null);
        setStep('idle');
        await handleNaturalStatusLookup(text);
        return;
      }

      if (conversationIntent.intent === 'unclear' && conversationIntent.incidentType) {
        setMode('clarifying_intent');
        setStep('idle');
        addBotMessage('Are you reporting a new fire or checking an earlier report?');
        setQuickReplies([
          { id: 'clarify_new', label: 'Report a new incident', variant: 'primary' },
          { id: 'clarify_status', label: 'Check an earlier report', variant: 'outline' },
        ]);
        return;
      }

      // v2 conversational questions go to the same Agent K reasoning provider
      // (Mimo) through a stateless help endpoint. They must not fall back to the
      // legacy port-8000 classifier or create a coordinator report scope.
      if (agentK.isV2 && treatAsGeneralHelp) {
        setStep('thinking');
        const helpOperation = startOperation(
          'classification',
          hasActiveV2DraftForHelp ? previousModeForHelp : 'general_help',
        );
        const deviceLocation = globalLocation || (permissionDenied ? null : await refreshLocation());
        let residentLocation: { latitude: number; longitude: number; address?: string } | undefined;
        if (deviceLocation && Number.isFinite(deviceLocation.coords.latitude) && Number.isFinite(deviceLocation.coords.longitude)) {
          residentLocation = {
            latitude: deviceLocation.coords.latitude,
            longitude: deviceLocation.coords.longitude,
          };
          try {
            const geo = await reverseGeocodeWithOSM(residentLocation.latitude, residentLocation.longitude);
            const address = formatPhilippineAddress(geo.formattedAddress);
            if (!isCoordinateAddress(address) && address !== 'Address not found') residentLocation.address = address;
          } catch {
            // GPS remains useful context even if a readable address is unavailable.
          }
        }
        const reply = await agentK.help(text.trim(), residentLocation);
        if (!finishOperation(helpOperation.requestId)) return;
        if (!reply) {
          if (hasActiveV2DraftForHelp) {
            addV2ErrorOnce(
              agentK.latestFailure()?.message || 'I could not answer that right now. Your report draft is still here.',
            );
            setMode(previousModeForHelp);
            renderV2View();
          } else {
            renderV2Failure();
            setStep('idle');
          }
          return;
        }
        addBotMessage(reply);
        if (hasActiveV2DraftForHelp) {
          setMode(previousModeForHelp);
          renderV2View();
        } else {
          setMode('general_help');
          setStep('idle');
          setAwaitingDetails(false);
          setQuickReplies([]);
        }
        return;
      }

      if (treatAsGeneralHelp) {
        if (!hasActiveV1DraftForHelp) {
          setMode('general_help');
          setStep('idle');
          setAwaitingDetails(false);
        }
      } else if (conversationIntent.intent === 'new_report') {
        setMode('creating_report');
      } else if (conversationIntent.intent === 'current_emergency') {
        setMode('emergency_guidance');
        addBotMessage('Move to safety, avoid the hazard, and call 911 if anyone is in immediate danger. Continue the report only when it is safe.', undefined, undefined, 'text', {
          kind: 'safety',
          agency: 'EMERGENCY',
          agencyKey: 'bfp',
          incidentType: 'Immediate safety actions',
          severity: 5,
        });
        setQuickReplies([{ id: 'call_911', label: 'Call 911', variant: 'danger' }]);
      }

      const intent = detectIntent(text);
      if (intent.intent === 'cancel') {
        const submittedReceipt = [...messages].reverse().find(
          (message) => message.card?.kind === 'submission_receipt' && message.card.referenceId,
        );
        const submittedId = submittedReceipt?.card?.incidentId || submittedReceipt?.card?.referenceId;
        if (step === 'done' && submittedId) {
          setMode('showing_status');
          setStep('done');
          addBotMessage(
            conversationLanguageRef.current === 'fil'
              ? 'Naipadala na ang report na ito at hindi na ito makakansela rito. Maaari kang magdagdag ng correction o tingnan ang status.'
              : 'This report has already been sent and cannot be cancelled here. You can add a correction or check its status.',
          );
          setQuickReplies([
            { id: `correct_${submittedId}`, label: 'Add correction', variant: 'primary' },
            { id: 'status', label: 'Check status', sendText: 'Check status', variant: 'outline' },
            { id: `view_${submittedId}`, label: 'View details', variant: 'outline' },
          ]);
          setInputDisabled(false);
          return;
        }
        if (classification) {
          addBotMessage('Report cancelled. You can start a new report anytime.');
          resetChat();
        } else {
          addBotMessage('Nothing to cancel right now. Describe an emergency or ask me anything!');
          setInputDisabled(false);
        }
        return;
      }

      // ── Fast path 3: Field edit during confirming ────────────────────
      if (intent.intent === 'change_field' && step === 'confirming') {
        handleFieldEdit(intent.field!, intent.value!);
        return;
      }

      // ── AI path: send everything to the AI with full context ──────────
      setStep('thinking');
      const operation = startOperation(
        'classification',
        conversationIntent.possibleDanger
          ? 'emergency_guidance'
          : treatAsGeneralHelp
            ? (hasActiveV1DraftForHelp ? previousModeForHelp : 'general_help')
            : 'creating_report',
      );
      classificationOperation = operation;
      classifyStartTimeRef.current = Date.now();

      // Upload images if provided
      let mediaUrls: string[] = [];
      if (imageUris.length > 0) {
        mediaUrls = await uploadImagesForClassification(imageUris);
        if (mediaUrls.length === 0) {
          finishOperation(operation.requestId);
          addBotMessage(
            'I could not upload your photo. Please try again, or send a text description instead.',
            undefined,
            undefined,
            'error'
          );
            setStep(turnClassification ? 'has_report' : 'idle');
            setQuickReplies(turnClassification ? getReportQuickReplies() : []);
          setInputDisabled(false);
          return;
        }
        classifiedMediaUrlsRef.current = mediaUrls;
      }

      // Build effective text — for photo-only sends, add metadata
      let effectiveText = text;
      if (!text.trim() && (imageUris.length > 0 || mediaUrls.length > 0)) {
        const lat = effectiveLocation?.coords.latitude;
        const lon = effectiveLocation?.coords.longitude;
        const now = new Date();
        const dateTimeStr = now.toLocaleString('en-PH', {
          weekday: 'short', year: 'numeric', month: 'short', day: 'numeric',
          hour: '2-digit', minute: '2-digit',
        });
        let locationStr = 'Location unavailable';
        if (lat && lon) {
          try {
            const geo = await reverseGeocodeWithOSM(lat, lon);
            const addr = formatPhilippineAddress(geo.formattedAddress);
            locationStr = addr || `Coordinates: ${lat.toFixed(4)}, ${lon.toFixed(4)}`;
          } catch {
            locationStr = `Coordinates: ${lat.toFixed(4)}, ${lon.toFixed(4)}`;
          }
        }
        const photoCount = mediaUrls.length || imageUris.length;
        effectiveText = `Photo report with no text description (${photoCount} photo${photoCount > 1 ? 's' : ''}). Taken on ${dateTimeStr} at ${locationStr}.`;
      }

      // Rate limit: minimum 3s between classification requests
      const now = Date.now();
      if (!options.isRetry && step === 'idle' && now - lastClassifyAttemptRef.current < 3000) {
        finishOperation(operation.requestId);
        addBotMessage('Please wait a moment before retrying.', undefined, undefined, 'error');
        setStep('idle');
        return;
      }
      lastClassifyAttemptRef.current = now;

      // Call AI with full context
      const result = await classifyChatInput({
        text: effectiveText,
        mediaUrls: mediaUrls.length > 0 ? mediaUrls : undefined,
        context: treatAsGeneralHelp
          ? 'The resident is asking a general conversational or safety question. Answer it directly. Do not treat this message as report evidence, a clarification answer, or a request to submit or update a report.'
          : undefined,
        current_step: treatAsGeneralHelp
          ? 'idle'
          : step === 'thinking'
            ? (classification ? 'has_report' : 'idle')
            : step,
        active_classification: options.startFresh || treatAsGeneralHelp ? undefined : buildActiveClassification(),
        history: historyForRequest.slice(-12),
      });
      if (!finishOperation(operation.requestId)) return;

      const responseTimeMs = classifyStartTimeRef.current ? Date.now() - classifyStartTimeRef.current : undefined;
      classifyStartTimeRef.current = null;

      if (result.status === 'error') {
        throw new Error(result.reason || 'Classification failed');
      }

      // Inform user if media failed to analyze
      if (result.media_failed) {
        addBotMessage('I could not analyze your photo. I classified based on available context only.', undefined, responseTimeMs);
      }

      applyClassificationResult(result, effectiveText, responseTimeMs, startFreshForTurn, treatAsGeneralHelp);
    } catch (err: any) {
      console.error('Chat error:', err?.message || err);
      if (classificationOperation && !isCurrentOperation(activeOperationRef.current, classificationOperation.requestId)) {
        return;
      }
      const failedOperation = activeOperationRef.current;
      if (failedOperation?.operationType === 'classification') finishOperation(failedOperation.requestId);

      // Never let a v2 error fall back into the legacy v1 keyword/card UI.
      if (agentK.isV2) {
        addV2ErrorOnce('Something went wrong while contacting the report service. Please try again.');
        setStep('idle');
        setQuickReplies([
          { id: 'v2_retry', label: 'Retry', variant: 'primary' },
          ...(agentK.snapshotIdentifiers().v2ReportScopeId
            ? [{ id: 'cancel', label: 'Cancel', variant: 'danger' as const }]
            : []),
        ]);
        return;
      }

      // ── Phase 6: Enhanced offline fallback with keyword classification ──
      const fallbackIntent = detectIntent(text);
      if (fallbackIntent.intent === 'emergency' && hasText && !hasImage) {
        // Generate a basic classification from keywords so the user can still report
        const lower = text.toLowerCase();
        let fallbackAgency: 'pnp' | 'bfp' | 'mdrrmo' | 'unknown' = 'unknown';
        let fallbackType = 'unknown';
        let fallbackSeverity: number | null = null;

        if (['sunog', 'fire', 'apoy', 'nasusunog', 'burning', 'smoke', 'usok'].some(kw => lower.includes(kw))) {
          fallbackAgency = 'bfp'; fallbackType = 'fire'; fallbackSeverity = 4;
        } else if (['holdap', 'nakawan', 'crime', 'baril', 'saksak', 'patay', 'magnanakaw'].some(kw => lower.includes(kw))) {
          fallbackAgency = 'pnp'; fallbackType = 'crime'; fallbackSeverity = 4;
        } else if (['baha', 'flood', 'tubig', 'lumulubog'].some(kw => lower.includes(kw))) {
          fallbackAgency = 'mdrrmo'; fallbackType = 'flood'; fallbackSeverity = 3;
        } else if (['aksidente', 'bangga', 'crash', 'accident', 'nabangga', 'hit and run', 'hit-and-run', 'nahit and run'].some(kw => lower.includes(kw))) {
          fallbackAgency = 'pnp'; fallbackType = 'accident'; fallbackSeverity = 3;
        } else if (['lindol', 'earthquake', 'bagyo', 'typhoon', 'landslide', 'guho'].some(kw => lower.includes(kw))) {
          fallbackAgency = 'mdrrmo'; fallbackType = 'disaster'; fallbackSeverity = 4;
        } else if (['nasaktan', 'injured', 'sugatan', 'ambulansya', 'dugo'].some(kw => lower.includes(kw))) {
          fallbackAgency = 'mdrrmo'; fallbackType = 'medical'; fallbackSeverity = 3;
        }

        const fallbackClassification: ClassificationResult = {
          recommended_agency: fallbackAgency,
          severity: fallbackSeverity,
          incident_type: fallbackType,
          summary: text.substring(0, 100),
          suggested_description: text,
          is_emergency: true,
        };
        setClassification(fallbackClassification);
        setUserDescription(text);

        const agencyLabel = AGENCY_LABELS[fallbackAgency] || RESIDENT_UNKNOWN_AGENCY;
        const card: ChatCardData = {
          agency: fallbackAgency === 'unknown' ? 'ASSIGNMENT PENDING' : fallbackAgency.toUpperCase(),
          agencyKey: fallbackAgency,
          incidentType: fallbackType,
          severity: fallbackSeverity,
        };
        addBotMessage(
          `I'm having trouble connecting to the AI assistant, but I recognized this as a ${fallbackType} emergency. I've routed it to ${agencyLabel} based on keywords. You can submit now or wait for the AI to reconnect for a more accurate classification.`,
          undefined, undefined, 'text', card
        );
        setStep('has_report');
        setQuickReplies(getReportQuickReplies());
      } else {
        addBotMessage(
          hasImage
            ? "Sorry, I couldn't analyze the photo right now. Tap retry, or add a text description."
            : "Sorry, I couldn't process that right now. The assistant may be busy — tap retry or try again in a moment.",
          undefined, undefined, 'error'
        );
        setStep(classification ? 'has_report' : 'idle');
        setQuickReplies([
          { id: 'retry_classify', label: 'Retry', variant: 'primary' },
          ...(classification ? getReportQuickReplies() : []),
        ]);
      }
    } finally {
      setInputDisabled(false);
      setPendingImages([]);
    }
    } finally {
      handleSendLockRef.current = false;
    }
  };

  // ── Field edit (during confirmation) ──────────────────────────────────

  const handleFieldEdit = (field: string, value: string) => {
    setReporterInfo((prev) => {
      const updated = { ...prev } as ReporterInfo;
      if (field === 'name') updated.name = value;
      else if (field === 'age') updated.age = value;
      else if (field === 'phone' || field === 'contact') updated.phone = value;
      if (isReporterInfoComplete(updated)) {
        setQuickReplies([]);
        showFinalConfirmation(updated);
      } else {
        addBotMessage(`Updated ${field}. I still need your ${!updated.name ? 'name' : !updated.age ? 'age' : 'phone'}.`);
      }
      return updated;
    });
    setInputDisabled(false);
  };

  const finishVideoContextPrompt = (choice: 'details' | 'send' | 'cancel') => {
    const resolve = videoContextDecision.current;
    if (!resolve) return;
    videoContextDecision.current = null;
    setVideoContextPromptOpen(false);
    resolve(choice);
  };

  const confirmVideoContext = async (): Promise<boolean> => {
    if (!agentK.mediaNeedsContext()) return true;
    if (videoContextDecision.current) return false;
    const scope = agentK.snapshotIdentifiers().v2ReportScopeId;
    const token = v2TurnTokenRef.current;
    const choice = await new Promise<'details' | 'send' | 'cancel'>(resolve => {
      videoContextDecision.current = resolve;
      setVideoContextPromptOpen(true);
    });
    if (token !== v2TurnTokenRef.current || scope !== agentK.snapshotIdentifiers().v2ReportScopeId) return false;
    if (choice === 'send') return true;
    renderV2View();
    if (choice === 'details') setDraftEditor('description');
    return false;
  };

  /**
   * Explicit resident submission on Agent K v2.
   *
   * Only reachable from the Send report control, which exists only in
   * `final_confirmation`. Offline, the confirmed report is persisted with its
   * ORIGINAL submission idempotency key and the wording stays truthful — it is
   * never described as sent without a canonical receipt.
   */
  const submitV2Report = async () => {
    if (submitV2LockRef.current || step === 'submitting' || mediaWarningOpen.current) return;
    if (!reportAcknowledged) {
      addBotMessage(
        appLanguage === 'tl'
          ? 'Lagyan muna ng tsek ang kahon ng pagpapatunay sa ibaba bago ipadala ang report.'
          : 'Please check the confirmation box below before sending your report.',
        undefined,
        undefined,
        'clarification',
      );
      if (v2RetryTargetRef.current === 'submission') {
        setStep('idle');
        setQuickReplies([
          { id: 'v2_retry', label: 'Try sending again', variant: 'primary' },
          { id: 'cancel', label: 'Cancel', variant: 'danger' },
        ]);
      } else {
        renderV2View();
      }
      return;
    }
    if (!requireConfirmedDraftLocation()) return;

    submitV2LockRef.current = true;
    const submitTurnToken = v2TurnTokenRef.current;
    let settled = false;
    try {
      if (agentK.needsMediaReview()) {
        const onlineBeforeReview = await isOnline();
        if (!onlineBeforeReview) {
          const missingOffline = agentK.missingRequiredFacts();
          if (missingOffline.length > 0) {
            showV2Validation(missingOffline);
            settled = true;
            return;
          }
          if (!await confirmVideoContext()) {
            settled = true;
            return;
          }
          setStep('submitting');
          setInputDisabled(true);
          setQuickReplies([]);
          v2RetryTargetRef.current = 'submission';
          const queued = await enqueueAndConfirmOfflineV2(agentK.mediaReviewWarning());
          if (queued) {
            settled = true;
            return;
          }
          addV2ErrorOnce('I could not save your report on this device right now. Please try sending again.');
          setStep('idle');
          setQuickReplies([
            { id: 'v2_retry', label: 'Try sending again', variant: 'primary' },
            { id: 'cancel', label: 'Cancel', variant: 'danger' },
          ]);
          settled = true;
          return;
        }
        v2RetryTargetRef.current = 'analysis';
        mediaWarningOpen.current = true;
        setInputDisabled(true);
        setReviewingReportMedia(true);
        try {
          if (!await agentK.review()) {
            const failure = agentK.latestFailure();
            if (failure?.category === 'offline' || failure?.category === 'timeout') {
              const missingOffline = agentK.missingRequiredFacts();
              if (missingOffline.length === 0) {
                if (!await confirmVideoContext()) {
                  settled = true;
                  return;
                }
                v2RetryTargetRef.current = 'submission';
                if (await enqueueAndConfirmOfflineV2(agentK.mediaReviewWarning())) {
                  settled = true;
                  return;
                }
              }
            }
            renderV2Failure();
            if (agentK.latestFailure()?.canRetry) {
              setQuickReplies([
                { id: 'v2_send', label: 'Send report', variant: 'primary' },
                { id: 'cancel', label: 'Cancel', variant: 'danger' },
              ]);
            }
            settled = true;
            return;
          }
          if (agentK.needsMediaReview()) {
            renderV2View();
            settled = true;
            return;
          }
        } finally {
          mediaWarningOpen.current = false;
          setReviewingReportMedia(false);
          setInputDisabled(false);
        }
      }

      const phase = agentK.latestView()?.phase;
      if (phase !== 'final_confirmation' && phase !== 'recoverable_error') {
        renderV2View();
        settled = true;
        return;
      }
      const warning = agentK.mediaReviewWarning();
      if (!warning && !await confirmVideoContext()) {
        settled = true;
        return;
      }
      if (warning) {
        const scope = agentK.snapshotIdentifiers().v2ReportScopeId;
        const turn = v2TurnTokenRef.current;
        const fil = appLanguage === 'tl';
        const warningTitle = fil ? 'Suriin ang naka-attach na media' : 'Review the attached media';
        const warningBody = (warning === 'credibility'
          ? (fil ? 'Na-flag ng Agent K ang media bilang posibleng gawa-gawa o mapanlinlang.' : 'Agent K flagged the media as possibly staged, synthetic, or misleading.')
          : warning === 'unavailable'
            ? (fil ? 'Hindi natapos ng Agent K ang pagsusuri sa lahat ng naka-attach na media.' : 'Agent K could not finish reviewing the attached media.')
            : (fil ? 'Maaaring walang emergency na ipinapakita sa media, ayon sa Agent K.' : 'Agent K flagged the media as possibly unrelated to an emergency.'))
          + (fil
            ? ' Puwedeng magkamali ang AI. Maaaring maparusahan sa ilalim ng naaangkop na batas ang sadyang maling pag-uulat. Ipapadala mo pa rin ba ang report?'
            : ' AI can make mistakes. Knowingly filing a false report may be punishable under applicable law. Do you still want to send this report?');
        mediaWarningOpen.current = true;
        const confirmed = Platform.OS === 'web'
          ? (typeof window !== 'undefined' && typeof window.confirm === 'function'
              ? window.confirm(`${warningTitle}\n\n${warningBody}`)
              : true)
          : await new Promise<boolean>((resolve) => Alert.alert(
              warningTitle,
              warningBody,
              [
                { text: fil ? 'Bumalik' : 'Go back', style: 'cancel', onPress: () => resolve(false) },
                { text: fil ? 'Ipadala pa rin' : 'Send anyway', onPress: () => resolve(true) },
              ],
              { cancelable: false },
            ));
        mediaWarningOpen.current = false;
        if (turn !== v2TurnTokenRef.current || scope !== agentK.snapshotIdentifiers().v2ReportScopeId) return;
        if (!confirmed) {
          renderV2View();
          settled = true;
          return;
        }
      }
      setStep('submitting');
      setInputDisabled(true);
      setQuickReplies([]);
      // From here on a failure is a SUBMISSION failure. Retry must re-issue the
      // confirmation on this same scope and idempotency key, never start a turn.
      v2RetryTargetRef.current = 'submission';
      const missing = agentK.missingRequiredFacts();
      if (missing.length > 0) {
        showV2Validation(missing);
        settled = true;
        return;
      }
      const online = await isOnline();
      if (!online) {
        const queued = await enqueueAndConfirmOfflineV2(warning);
        if (queued) {
          settled = true;
          return;
        }
        addV2ErrorOnce('I could not save your report on this device right now. Please try sending again.');
        setStep('idle');
        setQuickReplies([
          { id: 'v2_retry', label: 'Try sending again', variant: 'primary' },
          { id: 'cancel', label: 'Cancel', variant: 'danger' },
        ]);
        settled = true;
        return;
      }
      const ok = await agentK.send(online, Boolean(warning));
      if (!ok) {
        const failure = agentK.latestFailure();
        if (failure?.category === 'offline' || failure?.category === 'timeout') {
          const queued = await enqueueAndConfirmOfflineV2(warning);
          if (queued) {
            settled = true;
            return;
          }
          addV2ErrorOnce('I could not reach the report service or save your report locally right now. Please try sending again.');
          setStep('idle');
          setQuickReplies([
            { id: 'v2_retry', label: 'Try sending again', variant: 'primary' },
            { id: 'cancel', label: 'Cancel', variant: 'danger' },
          ]);
          settled = true;
          return;
        }
        if (failure?.category === 'aborted') {
          if (submitTurnToken === v2TurnTokenRef.current) {
            setStep('idle');
            if (agentK.latestView()) {
              renderV2View();
            } else {
              setQuickReplies([
                { id: 'v2_retry', label: 'Try sending again', variant: 'primary' },
                { id: 'cancel', label: 'Cancel', variant: 'danger' },
              ]);
            }
          }
          settled = true;
          return;
        }
        renderV2Failure();
        settled = true;
        return;
      }
      renderV2View();
      settled = true;
    } catch (error) {
      console.error('v2 submission error:', error);
      if (submitTurnToken === v2TurnTokenRef.current) {
        addV2ErrorOnce('Something went wrong while sending your report. Please try sending again.');
        setStep('idle');
        setQuickReplies([
          { id: 'v2_retry', label: 'Try sending again', variant: 'primary' },
          { id: 'cancel', label: 'Cancel', variant: 'danger' },
        ]);
      }
      settled = true;
    } finally {
      submitV2LockRef.current = false;
      setInputDisabled(false);
      if (!settled) {
        setStep((previous) => (previous === 'submitting' ? 'idle' : previous));
      }
    }
  };

  const enqueueAndConfirmOfflineV2 = async (
    warning: 'credibility' | 'non_emergency' | 'unavailable' | null,
  ): Promise<boolean> => {
    try {
      const identity = agentK.snapshotIdentifiers();
      await enqueueV2Operation({
        backendVersion: 'v2',
        operationType: 'submit_report',
        requiresAuthenticatedResident: true,
        ownerScope: draftScope,
        conversationId: identity.v2ConversationId,
        reportScopeId: identity.v2ReportScopeId,
        submissionIdempotencyKey: identity.v2SubmissionIdempotencyKey,
        targetReference: null,
        operationKey: null,
        updateText: null,
        facts: agentK.snapshotConfirmedFacts(),
        mediaIds: identity.v2MediaIds,
        acceptedMediaWarning: warning,
        mediaUrls: v2MediaRef.current.reduce<Record<string, string>>((urls, item) => {
          if (item.remoteUrl) urls[item.mediaId] = item.remoteUrl;
          return urls;
        }, {}),
      });
      const isFilipino = appLanguage === 'tl';
      clearPendingDraftSave();
      clearDraft(draftScope);
      setMode('offline');
      addBotMessage(
        isFilipino
          ? 'Naka-save na ang report sa device na ito. Hindi pa ito naipapadala at awtomatikong isusumite kapag bumalik ang koneksyon.'
          : 'Report saved on this device. It has not been submitted yet and will be sent automatically when you are back online.',
        undefined,
        undefined,
        'success',
      );
      setStep('done');
      setQuickReplies([
        { id: 'new', label: isFilipino ? 'Bagong report' : 'New report', sendText: 'New report', variant: 'primary' },
        { id: 'status', label: isFilipino ? 'Tingnan ang status' : 'Check status', sendText: 'Check status', variant: 'outline' },
      ]);
      return true;
    } catch (error) {
      console.error('Failed to enqueue offline v2 report:', error);
      return false;
    }
  };

  /**
   * Retry a v2 `recoverable_error`.
   *
   * The coordinator reaches `recoverable_error` from a failed analysis and from a
   * failed submission, and the two need opposite actions. A submission failure
   * already has a resident-confirmed report: re-running the last turn would
   * dispatch a clarification answer into a report that is past review, or start a
   * second report. So it re-issues `confirm_submission` on the SAME scope and the
   * SAME idempotency key, which the server deduplicates.
   */
  const retryV2 = async () => {
    if (v2RetryTargetRef.current === 'append') {
      const target = v2AppendTarget;
      const accepted = await agentK.retryAppend();
      if (!accepted || !target) {
        renderV2Failure();
        return;
      }
      const answeredFollowUp = dispatcherFollowUp;
      setV2AppendTarget(null);
      pendingModelAppendRef.current = null;
      setPendingModelAppend(null);
      v2RetryTargetRef.current = 'analysis';
      agentK.setContext('none');
      setMode('showing_status');
      setStep('done');
      if (answeredFollowUp) {
        setDispatcherFollowUp(null);
        router.setParams({
          clarificationIncidentId: undefined,
          clarificationReference: undefined,
          clarificationRequestId: undefined,
          clarificationQuestion: undefined,
        });
      }
      addBotMessage(
        answeredFollowUp
          ? conversationLanguageRef.current === 'fil'
            ? 'Salamat. Naidagdag ko ang sagot mo sa report at ina-assess na ulit ito ng Agent K.'
            : 'Thanks. I added your answer to the report, and Agent K is reassessing it now.'
          : target.kind === 'evidence'
          ? `Added to report ${accepted.incident_reference}.`
          : `Correction added to report ${accepted.incident_reference}. The original details are kept.`,
        undefined,
        undefined,
        'success',
      );
      setQuickReplies(answeredFollowUp
        ? [{ id: `view_${answeredFollowUp.incidentId}`, label: 'View report', variant: 'primary' }]
        : [
            { id: 'status', label: 'Check status', sendText: 'Check status', variant: 'outline' },
            { id: 'new', label: 'Start a new report', sendText: 'Start a new report', variant: 'primary' },
          ]);
      return;
    }
    if (v2RetryTargetRef.current === 'submission') {
      await submitV2Report();
      return;
    }
    const lastUserMessage = [...messages].reverse().find((message) => message.role === 'user');
    await runV2Turn(
      lastUserMessage?.text || '',
      lastUserMessage?.imageUris && lastUserMessage.imageUris.length > 0
        ? lastUserMessage.imageUris
        : [],
    );
  };

  // ── Quick reply handler ───────────────────────────────────────────────

  const handleQuickReply = async (reply: QuickReply) => {
    // ── Agent K v2 controls ────────────────────────────────────────────
    if (reply.id === 'v2_edit_location_address') {
      if (!v2TurnPending) setDraftEditor('details');
      return;
    }
    if (reply.id === 'v2_send') {
      if (v2TurnPending || v2TurnPendingRef.current || mediaWarningOpen.current || submitV2LockRef.current || reviewV2LockRef.current) return;
      if (!reportAcknowledged) {
        addBotMessage(
          appLanguage === 'tl'
            ? 'Lagyan muna ng tsek ang kahon ng pagpapatunay sa ibaba bago ipadala ang report.'
            : 'Please check the confirmation box below before sending your report.',
          undefined,
          undefined,
          'clarification',
        );
        renderV2View();
        return;
      }
      if (!requireConfirmedDraftLocation()) return;
      userInteractedRef.current = true;
      setQuickReplies([]);
      if (agentK.latestView()?.phase === 'ready_for_review') {
        const online = await isOnline();
        if (!online) {
          const missing = agentK.missingRequiredFacts();
          if (missing.length > 0) {
            showV2Validation(missing);
            return;
          }
          submitV2LockRef.current = true;
          try {
            if (!await confirmVideoContext()) return;
            setStep('submitting');
            setInputDisabled(true);
            v2RetryTargetRef.current = 'submission';
            const queued = await enqueueAndConfirmOfflineV2(agentK.mediaReviewWarning());
            if (!queued) {
              addV2ErrorOnce('I could not save your report on this device right now. Please try sending again.');
              setStep('idle');
              setQuickReplies([
                { id: 'v2_retry', label: 'Try sending again', variant: 'primary' },
                { id: 'cancel', label: 'Cancel', variant: 'danger' },
              ]);
            }
          } finally {
            submitV2LockRef.current = false;
            setInputDisabled(false);
          }
          return;
        }
        await startV2Review({ submitAfterReview: true });
      } else {
        await submitV2Report();
      }
      return;
    }
    if (reply.id === 'v2_review') {
      userInteractedRef.current = true;
      setQuickReplies([]);
      await startV2Review();
      return;
    }
    if (reply.id === 'v2_retry_resume') {
      userInteractedRef.current = true;
      setQuickReplies([]);
      const savedDraft = lastUnreachableV2DraftRef.current;
      if (savedDraft) {
        setInputDisabled(true);
        try {
          const resumed = await resumeV2Draft(savedDraft);
          if (!resumed) setStep('idle');
        } finally {
          setInputDisabled(false);
        }
      } else {
        setStep('idle');
      }
      return;
    }
    if (reply.id === 'cancel_dispatcher_followup') {
      userInteractedRef.current = true;
      setQuickReplies([]);
      cancelDispatcherFollowUp();
      return;
    }
    if (reply.id === 'cancel_correction') {
      userInteractedRef.current = true;
      setCorrectionIncidentId(null);
      setMode('showing_status');
      setStep('done');
      addBotMessage('Correction cancelled. Your submitted report is unchanged.');
      setQuickReplies([
        { id: 'status', label: 'Check status', sendText: 'Check status', variant: 'outline' },
        { id: 'new', label: 'Start a new report', sendText: 'Start a new report', variant: 'primary' },
      ]);
      return;
    }
    if (reply.id === 'v2_continue') {
      userInteractedRef.current = true;
      agentK.setContext('none');
      setStep('has_report');
      setMode('creating_report');
      setInputDisabled(false);
      setQuickReplies([
        { id: 'v2_send', label: 'Send report', variant: 'primary' },
        { id: 'cancel', label: 'Cancel', variant: 'danger' },
      ]);
      return;
    }
    if (reply.id === 'v2_retry') {
      userInteractedRef.current = true;
      setQuickReplies([]);
      await retryV2();
      return;
    }

    if (reply.id === 'confirm_append') {
      userInteractedRef.current = true;
      const pending = pendingModelAppendRef.current;
      if (!pending) {
        addBotMessage('There is no pending update to add. Please select the report again.', undefined, undefined, 'error');
        return;
      }
      setQuickReplies([]);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await handleSend(pending.text, { skipUserMessage: true });
      return;
    }

    if (reply.id === 'v2_add_evidence' || reply.id === 'v2_add_correction') {
      const reference = agentK.latestView()?.reference;
      if (!reference) {
        addBotMessage('I could not identify the submitted report. Please check its status first.', undefined, undefined, 'error');
        return;
      }
      const kind = reply.id === 'v2_add_evidence' ? 'evidence' : 'correction';
      setV2AppendTarget({ reference, kind });
      agentK.setContext(kind === 'evidence' ? 'adding_evidence' : 'adding_correction');
      setMode('general_help');
      setStep('idle');
      setQuickReplies([{ id: 'cancel', label: 'Cancel', variant: 'danger' }]);
      addBotMessage(
        kind === 'evidence'
          ? 'What evidence would you like to add to this report?'
          : 'What would you like to correct? The original report will be kept in history.',
      );
      setInputDisabled(false);
      return;
    }

    if (
      reply.id === 'submit' &&
      (step === 'submitting' || activeOperationRef.current?.operationType === 'report_submission')
    ) {
      return;
    }

    if (reply.id === 'keep_waiting') {
      // Keep the request alive, but remove the one-time timeout controls so
      // the user cannot accidentally trigger several actions for one request.
      userInteractedRef.current = true;
      setQuickReplies([]);
      return;
    }

    if (reply.id === 'cancel_operation') {
      userInteractedRef.current = true;
      setQuickReplies([]);
      cancelActiveOperation(true);
      return;
    }

    if (reply.id === 'retry_operation' || reply.id === 'retry_classify') {
      userInteractedRef.current = true;
      setQuickReplies([]);
      cancelActiveOperation(false);

      const lastUserMessage = [...messages].reverse().find(
        (message) => message.role === 'user' &&
          !/^(retry|keep waiting|maghintay|subukan ulit)$/i.test(message.text.trim()),
      );
      if (lastUserMessage) {
        const retryHistory = [...conversationHistoryRef.current];
        const currentTurnIndex = retryHistory.findLastIndex(
          (entry) => entry.role === 'user' && entry.content === lastUserMessage.text,
        );
        const priorHistory = currentTurnIndex >= 0
          ? retryHistory.slice(0, currentTurnIndex)
          : retryHistory;
        const retryImages = lastUserMessage.imageUris && lastUserMessage.imageUris.length > 0
          ? lastUserMessage.imageUris
          : lastUserMessage.imageUri
            ? [lastUserMessage.imageUri]
            : [];
        await handleSend(lastUserMessage.text || '', {
          isRetry: true,
          imageUris: retryImages,
          history: priorHistory,
        });
      }
      return;
    }

    if (reply.id === 'retry') {
      userInteractedRef.current = true;
      setQuickReplies([]);
      await submitReport();
      return;
    }

    if (reply.id === 'image_additional' || reply.id === 'image_new') {
      const pending = pendingImageTurn;
      setPendingImageTurn(null);
      setQuickReplies([]);
      if (!pending) return;
      if (reply.id === 'image_new') {
        startNewReport(false, pending);
        const freshContext = createFreshReportContext();
        setClassification(null);
        setCorrectionIncidentId(null);
        setV2AppendTarget(null);
        setUserDescription('');
        setReporterInfo(null);
        setConversationHistory(freshContext.conversationHistory);
        conversationHistoryRef.current = freshContext.conversationHistory;
        classifiedMediaUrlsRef.current = freshContext.classifiedMediaUrls;
        submissionIdempotencyKeyRef.current = freshContext.submissionIdempotencyKey;
        setStep('idle');
        setMode('creating_report');
        clearDraft(draftScope);
      } else if (agentK.isV2) {
        // "Add to earlier report" on v2 becomes an owner-bound evidence append
        // against the canonical reference. No new incident, no send card.
        const latestReceipt = [...messages]
          .reverse()
          .find((message) => message.card?.referenceId);
        const targetReference = latestReceipt?.card?.referenceId || null;
        if (!targetReference) {
          addBotMessage(
            'Tell me the reference of the report you want to add this to.',
            undefined,
            undefined,
            'clarification',
          );
          return;
        }
        setV2AppendTarget({ reference: targetReference, kind: 'evidence' });
        agentK.setContext('adding_evidence');
        setMode('general_help');
        setStep('idle');
        await new Promise((resolve) => setTimeout(resolve, 0));
        await handleSend(pending.text, {
          imageUris: pending.imageUris,
          skipUserMessage: true,
        });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
      await handleSend(pending.text, {
        imageUris: pending.imageUris,
        skipUserMessage: true,
        startFresh: reply.id === 'image_new',
      });
      return;
    }

    userInteractedRef.current = true;
    setQuickReplies([]);
    addUserMessage(reply.sendText || reply.label);

    if (reply.id === 'camera_new_report' || reply.id === 'camera_keep_current') {
      const pendingPhotos = pendingCameraEntryPhotosRef.current;
      pendingCameraEntryPhotosRef.current = [];
      setCameraPromptOpen(false);

      if (reply.id === 'camera_new_report') {
        const photos = pendingPhotos.map(uri => ({ uri, provenance: photoProvenanceByUriRef.current[uri] }));
        startNewReport();
        if (pendingPhotos.length > 0) {
          photos.forEach(({ uri, provenance }) => {
            if (provenance) photoProvenanceByUriRef.current[uri] = provenance;
          });
          setPendingImages(pendingPhotos.slice(0, 4));
        }
      } else {
        pendingPhotos.forEach((uri) => {
          if (!pendingImages.includes(uri)) {
            delete photoProvenanceByUriRef.current[uri];
          }
        });
        setInputDisabled(false);
        addBotMessage(
          conversationLanguageRef.current === 'fil'
            ? 'Sige, itinuloy natin ang kasalukuyang draft.'
            : 'Okay, we will keep your current draft.',
        );
        restoreActiveDraftControlsAfterInterrupt();
      }
      return;
    }

    if (reply.id === 'clarify_new') {
      setMode('creating_report');
      setStep('idle');
      addBotMessage(
        'Describe what is happening and where it is. I will ask only for required missing information.',
        undefined,
        undefined,
        'clarification',
      );
      return;
    }

    if (reply.id === 'clarify_status') {
      await handleNaturalStatusLookup('Check my earlier report');
      return;
    }

    if (reply.id === 'call_911') {
      await Linking.openURL('tel:911');
      return;
    }

    if (reply.id === 'sign_in') {
      router.push('/welcome');
      return;
    }

    if (reply.id === 'report_history') {
      router.push('/my-reports');
      return;
    }

    if (reply.id.startsWith('status_select_')) {
      const incidentId = reply.id.replace('status_select_', '');
      if (agentK.isV2) {
        const selected = [...messages].reverse().find(
          (message) => message.card?.incidentId === incidentId && message.card.referenceId,
        );
        const reference = selected?.card?.referenceId;
        if (reference) {
          await handleStatusLookup(reference);
          return;
        }
      }
      await handleStatusLookup(incidentId);
      return;
    }

    if (reply.id.startsWith('view_')) {
      const incidentId = reply.id.replace(/^view_/, '');
      router.push({ pathname: '/incident-details', params: { incidentId } });
      return;
    }

    if (reply.id.startsWith('correct_')) {
      const incidentId = reply.id.replace(/^correct_/, '');
      if (agentK.isV2) {
        const selected = [...messages].reverse().find(
          (message) => message.card?.incidentId === incidentId && message.card.referenceId,
        );
        const reference = selected?.card?.referenceId;
        if (reference) {
          setV2AppendTarget({ reference, kind: 'correction' });
          agentK.setContext('adding_correction');
          setMode('general_help');
          setStep('idle');
          setQuickReplies([{ id: 'cancel', label: 'Cancel', variant: 'danger' }]);
          addBotMessage(
            conversationLanguageRef.current === 'fil'
              ? 'Ano ang kailangang itama? Idadagdag ko ang correction sa history ng report.'
              : 'What needs correcting? I will add your correction to the report history.',
          );
          setInputDisabled(false);
          return;
        }
      }
      setCorrectionIncidentId(incidentId);
      setMode('general_help');
      setStep('idle');
      setQuickReplies([{ id: 'cancel_correction', label: 'Cancel', variant: 'danger' }]);
      addBotMessage(
        conversationLanguageRef.current === 'fil'
          ? 'Ano ang kailangang itama? Idadagdag ko ang note mo sa history ng report.'
          : 'What needs correcting? I will add your note to the report history.',
      );
      setInputDisabled(false);
      return;
    }

    if (reply.id === 'submit') {
      if (!reportAcknowledged) {
        if (classification) {
          addBotMessage(
            conversationLanguageRef.current === 'fil'
              ? 'Bago ipadala ang report, lagyan muna ng tsek ang kahon ng pagpapatunay sa ibaba at pindutin ang Send report.'
              : 'Before sending your report, please check the acknowledgment box below and tap Send report.',
            undefined,
            undefined,
            'clarification',
          );
          setStep('has_report');
          setMode('creating_report');
          setQuickReplies(getReportQuickReplies());
        }
        return;
      }
      if (step === 'confirming') {
        await submitReport();
      } else if (classification) {
        // Go to submit flow
        if (isGuest) {
          if (isReporterInfoComplete(reporterInfo)) {
            await submitReport(reporterInfo!);
          } else {
            showGuestInfoForm(reporterInfo || undefined);
          }
        } else {
          await fetchProfileAndSubmit();
        }
      }
      return;
    }

    if (reply.id === 'details') {
      addBotMessage(
        conversationLanguageRef.current === 'fil'
          ? 'Ano pa ang gusto mong idagdag? Maaari kang magbigay ng detalye o mag attach ng litrato.'
          : 'What else would you like to add? You can describe more details or attach a photo.',
        undefined,
        undefined,
        'clarification',
      );
      setStep('has_report');
      setAwaitingDetails(true);
      setInputDisabled(false);
      return;
    }

    if (reply.id === 'cancel') {
      if (dispatcherFollowUp) {
        cancelDispatcherFollowUp();
        return;
      }
      if (agentK.isV2) {
        if (pendingModelAppendRef.current || v2AppendTarget) {
          cancelV2PendingAppendLocally();
          return;
        }
        if (agentK.latestView()?.phase === 'submitted') {
          addBotMessage(
            'This report has already been sent and cannot be cancelled. You can add a correction or check its status.',
          );
          renderV2View();
          return;
        }
        await cancelV2ActiveDraft();
        return;
      }
      const submittedReceipt = [...messages].reverse().find(
        (message) => message.card?.kind === 'submission_receipt' && message.card.referenceId,
      );
      const submittedId = submittedReceipt?.card?.incidentId || submittedReceipt?.card?.referenceId;
      if (step === 'done' && submittedId) {
        addBotMessage('This report has already been sent, so it cannot be cancelled here. You can add a correction or check its status.');
        setQuickReplies([
          { id: `correct_${submittedId}`, label: 'Add correction', variant: 'primary' },
          { id: 'status', label: 'Check status', sendText: 'Check status', variant: 'outline' },
          { id: `view_${submittedId}`, label: 'View details', variant: 'outline' },
        ]);
        return;
      }
      addBotMessage('Report cancelled. You can start a new report anytime.');
      resetChat();
      return;
    }

    if (reply.id === 'new') {
      startNewReport();
      return;
    }

    if (reply.id === 'status') {
      setCorrectionIncidentId(null);
      setClassification(null);
      setStep('idle');
      addBotMessage('Tap the copy icon on your receipt, then send the Reference ID here and I\'ll look up its status.');
      setInputDisabled(false);
      return;
    }

  };

  // ── Fetch profile and submit (registered users) ───────────────────────

  /**
   * Read the registered resident's reporter details from their session metadata,
   * falling back to the `profiles` row for anything missing.
   *
   * Extracted so the v1 submit path and the v2 review boundary use ONE lookup.
   * It reads only; validation and what to do about a gap belong to the caller.
   * Throws when the profile cannot be read at all.
   */
  const loadRegisteredReporterInfo = async (): Promise<ReporterInfo> => {
    const metadata = session?.user?.user_metadata;
    let name = metadata?.display_name || metadata?.full_name || 'Registered user';
    let age = '';
    let phone = metadata?.phone_number || metadata?.phone || '';

    if (metadata?.date_of_birth) {
      const dob = new Date(metadata.date_of_birth);
      const today = new Date();
      const ageVal = today.getFullYear() - dob.getFullYear();
      const monthDiff = today.getMonth() - dob.getMonth();
      const actualAge = monthDiff < 0 || (monthDiff === 0 && today.getDate() < dob.getDate()) ? ageVal - 1 : ageVal;
      age = String(actualAge);
    }

    if (!age || !phone) {
      const { data: profile } = await supabase
        .from('profiles')
        .select('display_name, date_of_birth, phone_number, age')
        .eq('id', session!.user.id)
        .single();

      if (profile) {
        if (!age) {
          if (profile.date_of_birth) {
            const dob = new Date(profile.date_of_birth);
            const today = new Date();
            const ageVal = today.getFullYear() - dob.getFullYear();
            const monthDiff = today.getMonth() - dob.getMonth();
            const actualAge = monthDiff < 0 || (monthDiff === 0 && today.getDate() < dob.getDate()) ? ageVal - 1 : ageVal;
            age = String(actualAge);
          } else if (profile.age) {
            age = String(profile.age);
          }
        }
        if (!phone && profile.phone_number) {
          phone = profile.phone_number;
        }
        if (name === 'Registered user' && profile.display_name) {
          name = profile.display_name;
        }
      }
    }

    return { name, age, phone };
  };

  const fetchProfileAndSubmit = async () => {
    if (!session?.user?.id) {
      showFinalConfirmation(null);
      return;
    }

    try {
      const info = await loadRegisteredReporterInfo();
      setReporterInfo(info);

      const age = info.age;
      const ageNum = parseInt(age, 10);
      if (!age || isNaN(ageNum) || ageNum < 13 || ageNum > 120) {
        showGuestInfoForm(info);
        return;
      }

      const normalizedPhone = normalizePhilippineMobileNumber(info.phone);
      if (!isValidPhilippineMobileNumber(normalizedPhone)) {
        showGuestInfoForm({ ...info, phone: normalizedPhone });
        return;
      }

      await submitReport({ ...info, phone: normalizedPhone });
    } catch {
      addBotMessage('I could not retrieve your profile. Please tell me your name, age, and phone number.');
      setStep('collecting_info');
      setInputDisabled(false);
    }
  };

  // ── Show final confirmation ───────────────────────────────────────────

  const showFinalConfirmation = (info: ReporterInfo | null) => {
    if (!classification) return;
    if (!reportAcknowledged) {
      addBotMessage(
        conversationLanguageRef.current === 'fil'
          ? 'Bago ipadala ang report, lagyan muna ng tsek ang kahon ng pagpapatunay sa ibaba at pindutin ang Send report.'
          : 'Before sending your report, please check the acknowledgment box below and tap Send report.',
        undefined,
        undefined,
        'clarification',
      );
      setStep('has_report');
      setMode('creating_report');
      setQuickReplies(getReportQuickReplies());
      setInputDisabled(false);
      return;
    }

    const name = info?.name || session?.user?.user_metadata?.display_name || session?.user?.user_metadata?.full_name || 'Registered user';

    addBotMessage(
      conversationLanguageRef.current === 'fil'
        ? `Salamat, ${name}. Handa nang ipadala ang report mo.`
        : `Thanks, ${name}. Your report is ready to send.`,
    );
    setStep('confirming');
      setQuickReplies([
        { id: 'submit', label: 'Submit report', sendText: 'Submit report', variant: 'primary' },
        { id: 'cancel', label: 'Cancel', sendText: 'Cancel', variant: 'danger' },
      ]);
  };

  // ── Submit report ─────────────────────────────────────────────────────

  const submitReport = async (infoOverride?: ReporterInfo) => {
    if (!classification) return;
    if (!reportAcknowledged) {
      addBotMessage(
        conversationLanguageRef.current === 'fil'
          ? 'Bago ipadala ang report, lagyan muna ng tsek ang kahon ng pagpapatunay sa ibaba at pindutin ang Send report.'
          : 'Before sending your report, please check the acknowledgment box below and tap Send report.',
        undefined,
        undefined,
        'clarification',
      );
      setStep('has_report');
      setMode('creating_report');
      setQuickReplies(getReportQuickReplies());
      setInputDisabled(false);
      return;
    }
    if (activeOperationRef.current?.operationType === 'report_submission') return;

    const description = getSubmissionDescription({
      userDescription,
      suggestedDescription: classification.suggested_description,
      summary: classification.summary,
    });
    if (!description) {
      userInteractedRef.current = true;
      setMode('creating_report');
      setStep('has_report');
      setInputDisabled(false);
      setQuickReplies([
        { id: 'details', label: 'Add details', variant: 'primary' },
        { id: 'cancel', label: 'Cancel', variant: 'danger' },
      ]);
      addBotMessage('Before sending, please describe what is happening and where it is (at least 10 characters).');
      return;
    }

    const idempotencyKey = submissionIdempotencyKeyRef.current || createChatOperation('report_submission').idempotencyKey;
    submissionIdempotencyKeyRef.current = idempotencyKey;
    const operation = startOperation('report_submission', 'submitting_report', idempotencyKey);
    setStep('submitting');
    setInputDisabled(true);

    try {
      const online = await isOnline();
      let submitLocation = effectiveLocation;
      if (!submitLocation?.coords.latitude || !submitLocation?.coords.longitude) {
        const refreshed = await refreshLocation();
        submitLocation = computeOverrideLocation(Platform.OS as string, simState, refreshed);
      }
      const lat = submitLocation?.coords.latitude;
      const lon = submitLocation?.coords.longitude;

      if (!lat || !lon) {
        throw new Error('Location is required. Please enable location access and try again.');
      }

      assertInsideCamarinesNorte(lat, lon);

      let address = '';
      if (online) {
        try {
          const geo = await reverseGeocodeWithOSM(lat, lon);
          address = formatPhilippineAddress(geo.formattedAddress);
        } catch {
          // ignore
        }
      }
      if (!address || !hasUsableLocationText(address)) {
        address = online
          ? 'Address unavailable'
          : `Camarines Norte (${lat.toFixed(5)}, ${lon.toFixed(5)})`;
      }

      if (online && !hasUsableLocationText(address)) {
        throw new Error('Could not determine a usable location. Please check your location settings.');
      }

      const mediaUrls: string[] = Array.from(new Set([
        ...classifiedMediaUrlsRef.current,
        ...(!online ? pendingImages : []),
      ].filter(Boolean)));

      const info = infoOverride || reporterInfo;
      const name = info?.name || session?.user?.user_metadata?.display_name || session?.user?.user_metadata?.full_name || 'Anonymous';
      const age = info?.age || '';
      const phone = info?.phone || '';

      if (isGuest && (!name || !isValidPersonName(name))) {
        throw new Error('A name or Anonymous is required.');
      }
      if (!isValidPhilippineMobileNumber(phone)) {
        throw new Error('The phone number must have 11 digits and start with 09.');
      }

      const ageNum = parseInt(age, 10);
      const validAge = (!isNaN(ageNum) && ageNum >= 13 && ageNum <= 120) ? ageNum : 0;
      if (validAge === 0) {
        throw new Error('A valid age is required.');
      }

      if (!online) {
        await addToQueue({
          agency: classification.recommended_agency,
          name: sanitizeName(name),
          age: validAge > 0 ? String(validAge) : '',
          description,
          latitude: lat.toString(),
          longitude: lon.toString(),
          reporterLatitude: lat.toString(),
          reporterLongitude: lon.toString(),
          address,
          mediaUris: JSON.stringify(mediaUrls.map(uri => {
            const photoProvenance = photoProvenanceByUriRef.current[uri];
            return photoProvenance ? { uri, photoProvenance } : uri;
          })),
          isFastReport: true,
          reporterPhone: phone.trim() ? normalizePhilippineMobileNumber(phone) : undefined,
          idempotencyKey,
        });

        // Report is safely queued for sync — discard the local chat draft.
        clearPendingDraftSave();
        clearDraft(draftScope);

        finishOperation(operation.requestId);
        setMode('offline');
        addBotMessage(
          'Draft saved on this device. It has not been submitted yet and will be retried when you are online.',
          undefined,
          undefined,
          'success'
        );
        setStep('done');
        setQuickReplies([
          { id: 'new', label: 'New report', sendText: 'New report', variant: 'primary' },
          { id: 'status', label: 'Check status', sendText: 'Check status', variant: 'outline' },
        ]);
        setInputDisabled(false);
        return;
      }

      let reporterId = session?.user?.id || null;
      if (!reporterId) {
        const { data: existingSession } = await supabase.auth.getSession();
        if (existingSession.session?.user?.id) {
          reporterId = existingSession.session.user.id;
        } else {
          await signInAnonymously();
          await new Promise((resolve) => setTimeout(resolve, 500));
          const { data: newSessionData } = await supabase.auth.getSession();
          if (!newSessionData.session?.user?.id) {
            throw new Error('Anonymous sign-in failed');
          }
          reporterId = newSessionData.session.user.id;
        }
      }

      const incidentData: any = {
        // The classifier recommends an agency, but assignment is authoritative
        // only after dispatch accepts the report.
        agency_type: 'unknown',
        reporter_id: reporterId,
        reporter_name: sanitizeName(name),
        reporter_age: validAge > 0 ? validAge : 0,
        reporter_phone: phone.trim() ? normalizePhilippineMobileNumber(phone) : null,
        description,
        latitude: lat,
        longitude: lon,
        reporter_latitude: lat,
        reporter_longitude: lon,
        location_address: address,
        media_urls: mediaUrls,
        ...(mediaUrls.some(url => photoProvenanceByUriRef.current[url]) ? {
          report_context: photoReportContext(mediaUrls.map(url => ({ url, provenance: photoProvenanceByUriRef.current[url] }))),
        } : {}),
        status: 'ai_routing',
        is_fast_report: true,
        created_at: new Date().toISOString(),
        idempotency_key: idempotencyKey,
      };

      let { data: incident, error: incidentError } = await supabase
        .from('incidents')
        .upsert(incidentData, { onConflict: 'idempotency_key' })
        .select()
        .single();

      // Older deployments do not have the idempotency column yet. Submit once
      // without that optional field instead of surfacing a schema error.
      if (
        (incidentError?.code === 'PGRST204' && /idempotency_key/.test(incidentError.message || '')) ||
        incidentError?.code === '42P10'
      ) {
        const legacyData = { ...incidentData };
        delete legacyData.idempotency_key;
        const fallback = await supabase.from('incidents').insert(legacyData).select().single();
        incident = fallback.data;
        incidentError = fallback.error;
      }

      if (incidentError) throw incidentError;

      // Report is safely server-side now — discard the local draft.
      clearPendingDraftSave();
      clearDraft(draftScope);

      if (!agentK.isV2) {
        try {
          void uploadAcceptedV1Transcript(
            getAgentKV2Client(),
            incident.id,
            messages,
            true,
          );
        } catch {
          console.warn('Could not save consented incident conversation:', 'unknown');
        }
      }

      const publicReference = getIncidentReference(incident);
      const isFilipino = conversationLanguageRef.current === 'fil';
      const publicStatus = isFilipino ? 'Natanggap ang report' : 'Report received';
      if (isGuest) {
        await saveGuestReportHistory({
          referenceId: incident.id,
          incidentReference: publicReference,
          submittedAt: incident.created_at || new Date().toISOString(),
          incidentType: residentIncidentType(classification.incident_type),
          status: publicStatus,
        });
      }
      await saveCompletedChatSession(draftScope, {
        reportId: incident.id,
        incidentReference: publicReference,
          title: `${residentIncidentType(classification.incident_type)} report`,
          incidentType: residentIncidentType(classification.incident_type),
        status: publicStatus,
        createdAt: messages.find((message) => message.timestamp)?.timestamp || Date.now(),
        completedAt: Date.now(),
        messages,
        conversationHistory: conversationHistoryRef.current,
      }, true);
      finishOperation(operation.requestId);
      addBotMessage(
        isFilipino
          ? `Naipadala na ang report.\n\n` +
            `Reference: ${publicReference}\n` +
            `Oras ng pagpapadala: ${new Date(incident.created_at || Date.now()).toLocaleString('fil-PH')}\n\n` +
            `Status: ${publicStatus}\n\n` +
            `Nasa review queue na ito. Aabisuhan ka kapag tinanggap na ito ng isang agency.`
          : `Report sent.\n\n` +
            `Reference: ${publicReference}\n` +
            `Submitted: ${new Date(incident.created_at || Date.now()).toLocaleString('en-PH')}\n\n` +
            `Status: ${publicStatus}\n\n` +
            `It is now in the review queue. We will notify you when an agency accepts it.`,
        undefined,
        undefined,
        'success',
        {
          kind: 'submission_receipt',
          agency: 'ASSIGNMENT PENDING',
          agencyKey: 'unknown',
          incidentType: residentIncidentType(classification.incident_type),
          severity: classification.severity,
          referenceId: publicReference,
          incidentId: incident.id,
          status: publicStatus,
        },
      );
      setMode('showing_status');
      setStep('done');
      setQuickReplies(isFilipino
        ? [
            { id: 'new', label: 'Bagong report', sendText: 'Bagong report', variant: 'primary' },
            { id: `correct_${incident.id}`, label: 'Magdagdag ng correction', variant: 'outline' },
            { id: 'status', label: 'Tingnan ang status', sendText: 'Tingnan ang status', variant: 'outline' },
            { id: `view_${incident.id}`, label: 'Tingnan ang detalye', variant: 'outline' },
          ]
        : [
            { id: 'new', label: 'Start a new report', sendText: 'Start a new report', variant: 'primary' },
            { id: `correct_${incident.id}`, label: 'Add correction', variant: 'outline' },
            { id: 'status', label: 'Check status', sendText: 'Check status', variant: 'outline' },
            { id: `view_${incident.id}`, label: 'View details', variant: 'outline' },
          ]);
      setInputDisabled(false);
    } catch (error: any) {
      console.error('Chat report submission error:', error);
      finishOperation(operation.requestId);
      setMode('recoverable_error');
      setStep('has_report');
      addBotMessage(`Sorry, I could not submit the report: ${error?.message || 'Unknown error'}`, undefined, undefined, 'error');
      setQuickReplies([
        { id: 'retry', label: 'Try again', sendText: 'Try again', variant: 'primary' },
        { id: 'cancel', label: 'Cancel', sendText: 'Cancel', variant: 'danger' },
      ]);
      setInputDisabled(false);
    }
  };

  // ── Render ────────────────────────────────────────────────────────────

  const visibleQuickReplies = filterVisibleQuickReplies(quickReplies, {
    activeLoadingStage: activeOperation?.loadingStage ?? null,
    mode,
    isAgentKV2: agentK.isV2,
  });

  const allImageUris = collectUniqueImageUris(
    getCurrentReportMessages(messages),
    pendingImages,
    classifiedMediaUrlsRef.current,
  );
  const hasLocation = Boolean(effectiveLocation?.coords.latitude && effectiveLocation?.coords.longitude);
  const submissionDescription = classification
    ? getSubmissionDescription({
      userDescription,
      suggestedDescription: classification.suggested_description,
      summary: classification.summary,
    })
    : null;
  const hasDescription = Boolean(submissionDescription);
  const guidedMessages = selectGuidedIntakeMessages(messages, {
    preserveBotReplies: agentK.isV2,
    acceptedVideoUrls: agentK.isV2 && agentK.latestView()?.canSend
      ? v2MediaRef.current.flatMap((item) => item.remoteUrl ? [item.remoteUrl] : [])
      : [],
  });
  const lastGuidedMessage = guidedMessages[guidedMessages.length - 1];
  // Actions belong to the latest coordinator reply, including restored chats
  // from older builds where a clip could have been placed after that reply.
  const actionMessage = [...guidedMessages].reverse().find((message) => message.role === 'bot');
  const v2SendReply = visibleQuickReplies.find((reply) => reply.id === 'v2_send');
  const v2SubmissionRetryReply = v2RetryTargetRef.current === 'submission'
    ? visibleQuickReplies.find((reply) => reply.id === 'v2_retry')
    : undefined;
  const inlineQuickReplies = visibleQuickReplies.filter((reply) =>
    !['submit', 'details', 'v2_send'].includes(reply.id)
    && !(v2SubmissionRetryReply && reply.id === 'v2_retry'),
  );
  const currentReportMessages = getCurrentReportMessages(messages);
  const hasSubmittedReceipt = currentReportMessages.some((message) => message.card?.kind === 'submission_receipt');
  const reviewReady = Boolean(
    !hasSubmittedReceipt &&
    !activeOperation &&
    !awaitingDetails &&
    quickReplies.length > 0 &&
    classification &&
    isKnownIncidentType(classification.incident_type) &&
    hasDescription &&
    hasLocation,
  );
  const locationLabel = hasLocation ? 'Location auto-attached' : 'Location needed';
  const inlineDraftConfirmed = agentK.isV2 && [...agentK.snapshotConfirmedFacts()].reverse()
    .find(fact => fact.key === 'incident_location_status')?.value === 'confirmed';
  const showDraftLocation = agentK.isV2 && ['ready_for_review', 'final_confirmation', 'needs_clarification', 'recoverable_error']
    .includes(agentK.latestView()?.phase || '') && Boolean(agentK.snapshotIdentifiers().v2ReportScopeId);



  const handleEmergencyCall = () => {
    Alert.alert(
      'Call emergency services?',
      'For immediate danger or a life-threatening emergency, call 911 now.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Call 911', onPress: () => Linking.openURL('tel:911') },
      ],
    );
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="dark-content" />

      <WebChatSimulator value={simState} onChange={setSimState} />

      <View
        testID="guided-intake-header"
        style={{
          paddingTop: insets.top + value(6),
          paddingHorizontal: value(16),
          paddingBottom: value(10),
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          backgroundColor: Design.phone,
        }}
      >
        <Pressable
          style={{ width: touch(16, 44), height: touch(16, 44), alignItems: 'center', justifyContent: 'center' }}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Back to report start"
        >
          <ArrowLeft size={value(16)} color={Design.muted} />
        </Pressable>
        <View style={{ alignItems: 'center' }}>
          <Text style={{ fontSize: font(15), lineHeight: font(20), fontWeight: '600', color: Design.ink }}>
            Report an incident
          </Text>
          <View
            style={{
              marginTop: value(2),
              paddingHorizontal: value(8),
              paddingVertical: value(1.5),
              borderRadius: 999,
              backgroundColor: DesignStatus.teal.bg,
            }}
          >
            <Text style={{ fontSize: font(9.5), lineHeight: font(12), fontWeight: '700', color: Design.brand }}>
              Agent K · AI Assistant
            </Text>
          </View>
        </View>
        <Pressable
          style={{
            minWidth: touch(46, 44),
            minHeight: touch(24, 44),
            paddingHorizontal: value(10),
            borderRadius: 999,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: value(4),
            borderWidth: 1.5,
            borderColor: DesignStatus.red.fg,
          }}
          onPress={handleEmergencyCall}
          accessibilityRole="button"
          accessibilityLabel="Call 911 for immediate danger"
        >
          <PhoneCall size={value(13)} color={DesignStatus.red.fg} />
          <Text style={{ fontSize: font(10), fontWeight: '700', color: DesignStatus.red.fg }}>911</Text>
        </Pressable>
      </View>

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? insets.top + value(56) : 0}
      >
        <FlatList
          ref={flatListRef}
          data={guidedMessages}
          keyExtractor={(item) => item.id}
          extraData={{ lastMessageId: lastGuidedMessage?.id, actionMessageId: actionMessage?.id, quickReplies: inlineQuickReplies, inputDisabled }}
          renderItem={({ item }) => (
            <ChatMessage
              message={item}
              onGuestInfoSubmit={handleGuestInfoSubmit}
              onGuestInfoCancel={handleGuestInfoCancel}
              guestInfoEnabled={step === 'collecting_info'}
              quickReplies={item.id === actionMessage?.id ? inlineQuickReplies : []}
              onQuickReply={handleQuickReply}
              quickRepliesDisabled={inputDisabled}
            />
          )}
          ListHeaderComponent={(
            <View style={{ paddingHorizontal: value(14) }}>
              <Text style={{ fontSize: font(11), lineHeight: font(16), color: Design.muted, marginBottom: value(10) }}>
                {appLanguage === 'tl'
                  ? 'Awtomatikong sine-save ang history ng chat. Maaaring makita ng awtorisadong staff ang usapang naka-link sa report.'
                  : 'Chat history is saved automatically. Authorized staff may review conversations linked to a report.'}
              </Text>
              <View accessibilityRole="text" style={{ alignSelf: 'flex-start', maxWidth: '92%', backgroundColor: Design.card, borderWidth: 1, borderColor: Design.line, borderRadius: value(14), borderTopLeftRadius: value(4), paddingVertical: value(10), paddingHorizontal: value(12), marginBottom: value(10) }}>
                <Text style={{ fontSize: font(11.5), lineHeight: font(17), color: Design.ink }}>
                  I&apos;ll help you report this step by step. Send a photo or describe what happened, and I&apos;ll ask only for the details needed to make your report clear. You can review everything before sending. If anyone is in immediate danger, call 911.
                </Text>
              </View>
            </View>
          )}
          contentContainerStyle={[
            styles.messagesContainer,
            // Leave enough scroll space above the reply controls so a long
            // final-confirmation summary is not visually cut off at the bottom.
            { paddingTop: 0, paddingBottom: value(72) },
          ]}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => flatListRef.current?.scrollToEnd({ animated: true })}
          onLayout={() => flatListRef.current?.scrollToEnd({ animated: false })}
          ListFooterComponent={<View>
            {reviewingReportMedia && (
              <Text accessibilityLiveRegion="polite" style={{ margin: value(14), fontSize: font(12), color: Design.muted }}>
                {appLanguage === 'tl' ? 'Sinusuri ang naka-attach na media…' : 'Reviewing the attached media…'}
              </Text>
            )}
            {showDraftLocation && highlightDraftLocation && <Text
              accessibilityRole="alert" accessibilityLiveRegion="polite"
              style={{ marginHorizontal: value(14), marginVertical: value(10), fontSize: font(13), lineHeight: font(20), color: DesignStatus.red.fg }}
            >{appLanguage === 'tl' ? 'Piliin ang Edit details para itakda ang lugar ng insidente bago ipadala.' : 'Open Edit details to set the incident location before sending.'}</Text>}
            {(v2SendReply || v2SubmissionRetryReply || reviewReady) && !v2TurnPending && !followUpPending && step !== 'done' && (
              <View style={{ marginHorizontal: value(14), marginVertical: value(8), gap: value(6) }}>
                <Text style={{ fontSize: font(11), lineHeight: font(16), color: Design.muted }}>
                  {appLanguage === 'tl'
                    ? 'Mag-ulat ng totoong emergency. Maaaring maparusahan ang sadyang mali, prank, o iskandalosong pag-uulat sa ilalim ng naaangkop na batas ng Pilipinas, kabilang ang Revised Penal Code, P.D. 1727 para sa malisyosong maling ulat tungkol sa bomba o pampasabog, at ang Cybercrime Prevention Act (R.A. 10175) sa mga paglabag na ginawa gamit ang computer o ICT. Ang personal na datos ay pinangangasiwaan alinsunod sa Data Privacy Act (R.A. 10173).'
                    : 'Report a real emergency. Knowingly filing a false, prank, or scandalous report may be punishable under applicable Philippine law, including the Revised Penal Code, P.D. 1727 for malicious false bomb or explosive information, and the Cybercrime Prevention Act (R.A. 10175) for offenses committed through computers or ICT. Personal data is handled under the Data Privacy Act (R.A. 10173).'}
                </Text>
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: reportAcknowledged }}
                  testID="report-acknowledgment"
                  onPress={() => setReportAcknowledged((checked) => !checked)}
                  style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: value(9) }}
                >
                  <Text style={{ fontSize: font(18), color: Design.accent }}>{reportAcknowledged ? '☑' : '☐'}</Text>
                  <Text style={{ flex: 1, fontSize: font(12), color: Design.ink }}>
                    {appLanguage === 'tl' ? 'Nabasa ko ito at tapat ang ulat ko sa abot ng aking kaalaman.' : 'I have read this and confirm that my report is accurate to the best of my knowledge.'}
                  </Text>
                </Pressable>
                {v2SendReply && <Pressable
                  accessibilityRole="button"
                  disabled={inputDisabled || !reportAcknowledged}
                  accessibilityState={{ disabled: inputDisabled || !reportAcknowledged }}
                  onPress={() => void handleQuickReply(v2SendReply)}
                  style={{ minHeight: 48, borderRadius: value(12), backgroundColor: Design.accent, alignItems: 'center', justifyContent: 'center', opacity: inputDisabled || !reportAcknowledged ? 0.45 : 1 }}
                >
                  <Text style={{ color: '#fff', fontSize: font(13.5), fontWeight: '600' }}>{appLanguage === 'tl' ? 'Ipadala ang report' : 'Send report'}</Text>
                </Pressable>}
                {v2SubmissionRetryReply && !v2SendReply && <Pressable
                  accessibilityRole="button"
                  disabled={inputDisabled || !reportAcknowledged}
                  accessibilityState={{ disabled: inputDisabled || !reportAcknowledged }}
                  onPress={() => void handleQuickReply(v2SubmissionRetryReply)}
                  style={{ minHeight: 48, borderRadius: value(12), backgroundColor: Design.accent, alignItems: 'center', justifyContent: 'center', opacity: inputDisabled || !reportAcknowledged ? 0.45 : 1 }}
                >
                  <Text style={{ color: '#fff', fontSize: font(13.5), fontWeight: '600' }}>{v2SubmissionRetryReply.label}</Text>
                </Pressable>}
              </View>
            )}
            {v2TurnPending || followUpPending ? (
            <AgentKTypingIndicator />
          ) : !agentK.isV2 && reviewReady && step !== 'done' ? (
            <View style={{ paddingHorizontal: value(14) }}>
              <MiniCard accentRule testID="guided-review-card">
                <Text style={{ fontSize: font(11), lineHeight: font(15), fontWeight: '700', color: Design.brand, marginBottom: value(6) }}>Review & send</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: value(8) }}>
                  {allImageUris[0] ? (
                    <Image
                      testID="guided-review-thumbnail"
                      source={{ uri: allImageUris[0] }}
                      style={{ width: value(44), height: value(44), borderRadius: value(9), backgroundColor: Design.evidence }}
                      accessibilityLabel="Attached incident photo"
                    />
                  ) : (
                    <View
                      testID="guided-review-no-photo"
                      style={{ width: value(44), height: value(44), borderRadius: value(9), backgroundColor: Design.input, borderWidth: 1, borderColor: Design.line, alignItems: 'center', justifyContent: 'center' }}
                      accessible
                      accessibilityLabel="No photo attached"
                    >
                      <ImageIcon size={value(17)} color={Design.muted} accessibilityElementsHidden />
                    </View>
                  )}
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: font(11.5), fontWeight: '600', color: Design.ink }} numberOfLines={1}>{residentIncidentType(classification?.incident_type)}</Text>
                    <Text style={{ fontSize: font(10), color: Design.muted, marginTop: value(2) }}>Today · {locationLabel}</Text>
                  </View>
                </View>
                <Pressable
                  testID="guided-send-report"
                  style={{ minHeight: 48, marginTop: value(9), paddingVertical: value(10), backgroundColor: Design.accent, borderRadius: value(12), alignItems: 'center', justifyContent: 'center' }}
                  onPress={() => handleQuickReply({ id: 'submit', label: 'Send report', variant: 'primary' })}
                  disabled={inputDisabled || !reportAcknowledged}
                  accessibilityState={{ disabled: inputDisabled || !reportAcknowledged }}
                  accessibilityRole="button"
                >
                  <Text style={{ color: '#fff', fontSize: font(13.5), fontWeight: '600' }}>Send report</Text>
                </Pressable>
              </MiniCard>
            </View>
          ) : null}</View>}
          showsVerticalScrollIndicator={false}
          keyboardDismissMode="interactive"
          removeClippedSubviews={false}
        />


        <ChatInput
          onSend={handleSend}
          language={appLanguage}
          videoStatus={videoUploadStatus}
          onVideoSend={agentK.isV2 && !dispatcherFollowUp ? handleVideoSend : undefined}
          videoDisabled={cameraPromptOpen || v2TurnPending || agentK.latestView()?.phase === 'submitted' || step === 'collecting_info' || step === 'submitting'}
          onImagesAdded={handleImagesAdded}
          onImageRemoved={handleImageRemoved}
          disabled={followUpPending || (inputDisabled && !(agentK.isV2 && v2TurnPending))}
          promptLocked={cameraPromptOpen}
          pendingImages={pendingImages}
          placeholder={step === 'done' ? 'New report or status…' : 'Add a detail…'}
        />
      </KeyboardAvoidingView>
      {videoContextPromptOpen && (
        <Modal transparent animationType="fade" onRequestClose={() => finishVideoContextPrompt('cancel')}>
          <View style={styles.videoContextOverlay}>
            <View testID="video-context-prompt" style={styles.videoContextCard} accessibilityViewIsModal>
              <Text accessibilityRole="header" style={styles.videoContextTitle}>
                {appLanguage === 'tl' ? 'Kailangan ng detalye tungkol sa video' : 'Video needs more context'}
              </Text>
              <Text style={styles.videoContextBody}>
                {appLanguage === 'tl'
                  ? 'Hindi malinaw sa video kung ano ang nangyari. Ilarawan ang insidente at sabihin kung may nangangailangan ng tulong para masuri ng dispatcher ang report.'
                  : 'We couldn’t tell what happened from this video. A short description of what happened and whether anyone needs help can help the dispatcher review your report.'}
              </Text>
              <Pressable accessibilityRole="button" style={[styles.videoContextButton, styles.videoContextPrimary]} onPress={() => finishVideoContextPrompt('details')}>
                <ActionLabel style={styles.videoContextPrimaryLabel}>{appLanguage === 'tl' ? 'Magdagdag ng detalye' : 'Add details'}</ActionLabel>
              </Pressable>
              <Pressable accessibilityRole="button" style={styles.videoContextButton} onPress={() => finishVideoContextPrompt('send')}>
                <ActionLabel style={styles.videoContextButtonLabel}>{appLanguage === 'tl' ? 'Ipadala pa rin' : 'Send anyway'}</ActionLabel>
              </Pressable>
              <Pressable accessibilityRole="button" style={styles.videoContextButton} onPress={() => finishVideoContextPrompt('cancel')}>
                <ActionLabel style={styles.videoContextButtonLabel}>{appLanguage === 'tl' ? 'Kanselahin' : 'Cancel'}</ActionLabel>
              </Pressable>
            </View>
          </View>
        </Modal>
      )}
      {draftEditor && (
        <DraftDetailsEditor
          initial={readV2DraftDetails()}
          initialPinConfirmed={inlineDraftConfirmed}
          focusDescription={draftEditor === 'description'}
          onCancel={() => setDraftEditor(null)}
          onSave={async (details) => {
            const media = await Promise.all(details.media.map(async item => {
              if (item.remoteUrl) return item;
              const remoteUrl = await uploadImageForClassification(item.localUri);
              if (!remoteUrl) throw new Error('Photo upload failed');
              return { ...item, remoteUrl };
            }));
            const updated = await agentK.editDraft({ ...details, media });
            if (!updated) throw new Error('Draft update failed');
            v2MediaRef.current = [...media];
            classifiedMediaUrlsRef.current = media.flatMap(item => item.remoteUrl ? [item.remoteUrl] : []);
            setDraftEditor(null); setHighlightDraftLocation(false);
            renderV2View();
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  videoContextOverlay: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: Spacing.lg, backgroundColor: Design.evidence },
  videoContextCard: { width: '100%', maxWidth: 440, borderRadius: Radius.lg, padding: Spacing.lg, gap: Spacing.sm, backgroundColor: Design.card },
  videoContextTitle: { fontSize: 20, fontWeight: '700', color: Design.ink },
  videoContextBody: { fontSize: 16, lineHeight: 23, color: Design.muted, marginBottom: Spacing.xs },
  videoContextButton: { minHeight: 44, borderRadius: Radius.md, justifyContent: 'center', alignItems: 'center', paddingVertical: Spacing.xs, paddingHorizontal: Spacing.sm },
  videoContextPrimary: { backgroundColor: Design.accent },
  videoContextPrimaryLabel: { fontSize: 16, fontWeight: '700', color: Design.card },
  videoContextButtonLabel: { fontSize: 16, fontWeight: '600', color: Design.accent },
  container: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  flex: {
    flex: 1,
  },
  header: {
    paddingHorizontal: Spacing.lg,
    paddingBottom: Spacing.sm,
    backgroundColor: Colors.white,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: Separator,
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
    gap: Spacing.xs,
  },
  headerTitleGroup: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  backButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.full,
  },
  backButtonPressed: {
    backgroundColor: '#EEF3F1',
  },
  headerTitle: {
    ...Type.pageTitle,
    color: Label.primary,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  emergencyButton: {
    minWidth: 58,
    minHeight: 44,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radius.full,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: '#FFF1F2',
    borderWidth: 1,
    borderColor: '#F4B4B4',
  },
  emergencyButtonPressed: {
    backgroundColor: '#FFE1E4',
  },
  emergencyButtonText: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '800',
    color: '#A61B1B',
  },
  messagesContainer: {
    paddingTop: Spacing.md,
    paddingBottom: Spacing.lg,
    flexGrow: 1,
  },
});
