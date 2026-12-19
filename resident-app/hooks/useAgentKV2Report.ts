/**
 * Agent K v2 report flow for the resident chat screen.
 *
 * The chat screen keeps its existing structure and redesign. This hook adds the
 * v2 path beside the v1 path instead of replacing it:
 *
 *   - `isV2` tells the screen which backend the CURRENT conversation uses. It is
 *     decided once, when the conversation is created, and never re-read from the
 *     environment afterwards.
 *   - `start`, `answer`, `review`, `send`, `evidence`, `correction`, `status`
 *     wrap `AgentKV2Session` and return already-sanitized resident copy.
 *   - Nothing here decides a workflow status. Every returned view comes from the
 *     coordinator's authoritative state through `presentCoordinatorState`.
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import {
  AGENT_K_V1,
  getConfiguredAgentKVersion,
  type AgentKVersion,
} from '../lib/agentKConfig';
import { AgentKV2Error, type AppendAccepted, type ResidentFact, type ResidentDeviceLocation } from '../lib/agentKV2Client';
import {
  connectivityCopy,
  createPendingAppend,
  serializeFacts,
  type PendingAppend,
  type SelectedMedia,
  type SerializedV2Fact,
  type V2LocationDetails,
  type V2ReportContextInput,
  type V2ReporterDetails,
} from '../lib/agentKV2Controller';
import {
  buildReviewView,
  presentCoordinatorState,
  presentStatusLookup,
  type ResidentClientContext,
  type ResidentPresentation,
  type ResidentReviewView,
  type ResidentStatusView,
} from '../lib/agentKV2Presentation';
import { getAgentKV2Client, hasResidentIdentityForV2 } from '../lib/agentKV2Runtime';
import { logAgentKDebug } from '../lib/agentKConfig';
import { AgentKV2Session, type PersistedV2Scope, type DraftDetails } from '../lib/agentKV2Session';

export interface V2Failure {
  readonly category: AgentKV2Error['category'];
  /** Fixed, resident-safe copy. Never derived from a server message. */
  readonly message: string;
  readonly canRetry: boolean;
  readonly needsSignIn: boolean;
}

export interface V2TurnInterpretation {
  readonly intent: string | null;
  readonly target: string | null;
}

const FAILURE_COPY: Record<AgentKV2Error['category'], string> = {
  aborted: '',
  offline: 'I could not reach the report service. Your details are saved on this device.',
  timeout: 'That took longer than expected. You can try again.',
  unauthorized: 'Please sign in to continue with this report.',
  not_found: 'I could not find that report.',
  rejected: 'I could not process that. Please try again.',
  unavailable: 'The service is busy right now. Please try again in a moment.',
  unknown: 'Something went wrong. Please try again.',
};

const toFailure = (error: unknown): V2Failure => {
  const category = error instanceof AgentKV2Error ? error.category : 'unknown';
  logAgentKDebug('failure', {
    category,
    status: error instanceof AgentKV2Error ? error.status : undefined,
  });
  return {
    category,
    message: FAILURE_COPY[category],
    canRetry: category !== 'unauthorized' && category !== 'not_found',
    needsSignIn: category === 'unauthorized',
  };
};

/**
 * What the chat draft persists for a v2 conversation. Storing these lets a
 * restored draft keep talking to the same report scope with the same submission
 * idempotency key instead of silently starting a second report.
 */
export interface V2DraftIdentifiers {
  readonly backendVersion: AgentKVersion;
  readonly v2ConversationId: string | null;
  readonly v2ReportScopeId: string | null;
  readonly v2OperationId: string | null;
  readonly v2SubmissionIdempotencyKey: string | null;
  readonly v2MediaIds: string[];
  readonly v2RequiresResidentDescription: boolean;
}

export interface UseAgentKV2ReportResult {
  /** True when this conversation runs on v2. Stable for the conversation's life. */
  readonly isV2: boolean;
  /** True once this conversation has been bound to a backend. */
  readonly bound: boolean;
  readonly version: AgentKVersion;
  readonly view: ResidentPresentation | null;
  readonly failure: V2Failure | null;
  readonly context: ResidentClientContext;
  readonly reference: string | null;

  /**
   * The current presentation, readable immediately after an awaited call.
   *
   * `view` is React state, so a caller that awaits `start`/`review`/`send` and
   * then reads `view` in the SAME closure still sees the value from the render it
   * was called in — null on a first turn. Every screen decision that follows an
   * awaited step must therefore read this instead.
   */
  latestView(): ResidentPresentation | null;
  /** Resident-owned facts for the review/final-confirmation summary. */
  latestReview(): ResidentReviewView | null;
  mediaReviewWarning(): 'credibility' | 'non_emergency' | 'unavailable' | null;
  mediaNeedsContext(): boolean;
  needsMediaReview(): boolean;
  latestReceipt(): { incident_id: string; reference: string; accepted_at: string } | null;
  /** The current failure, for the same reason `latestView` exists. */
  latestFailure(): V2Failure | null;
  /** Advisory intent metadata from the last completed model-first turn. */
  latestTurnInterpretation(): V2TurnInterpretation | null;

  bindNewConversation(): AgentKVersion;
  adoptPersistedVersion(version: AgentKVersion): void;
  setContext(context: ResidentClientContext): void;
  /** Draft-persistable v2 identity. `null` fields when no report is active. */
  snapshotIdentifiers(): V2DraftIdentifiers;
  /**
   * Confirmed resident facts needed to reconstruct an offline submission,
   * WITH their provenance. Provenance is persisted rather than re-derived on
   * replay, so a `resident_reported` value cannot be promoted to
   * `resident_confirmed` just by surviving a restart.
   */
  snapshotConfirmedFacts(): readonly SerializedV2Fact[];
  /**
   * Required fact keys the coordinator is still missing. Non-empty means the
   * report must be held back rather than submitted, because the deployed
   * `incidents` table would reject it on its in-province CHECK constraint.
   */
  missingRequiredFacts(): readonly string[];
  /**
   * Resume a persisted v2 report instead of starting a second one.
   * `lost` means the server no longer holds it; the original idempotency key is
   * kept so a later send still collapses onto one incident.
   * `unreachable` means a transient network/server error prevented checking the
   * coordinator — the local draft must remain intact so the resident can retry.
   */
  resumeScope(persisted: PersistedV2Scope): Promise<'resumed' | 'lost' | 'unusable' | 'unreachable'>;

  start(
    description: string,
    media: readonly SelectedMedia[],
    location: V2LocationDetails | null,
    requiresResidentDescription?: boolean,
    reportContext?: V2ReportContextInput,
    deferAnalysis?: boolean,
    transcriptConsent?: boolean,
  ): Promise<boolean>;
  /** Conversational Agent K/Mimo answer without creating a report scope. */
  help(text: string, residentLocation?: ResidentDeviceLocation): Promise<string | null>;
  answer(text: string): Promise<boolean>;
  /**
   * Send a free-typed turn to the coordinator for model-first interpretation.
   * The coordinator decides the meaning and applies deterministic policy.
   */
  residentTurn(text: string, media?: readonly SelectedMedia[]): Promise<boolean>;
  cancelDraft(): Promise<boolean>;
  editDraft(details: DraftDetails): Promise<boolean>;
  updateDraftDescription(text: string): Promise<boolean>;
  updateDraftLocationAddress(text: string): Promise<boolean>;
  review(reporter?: V2ReporterDetails): Promise<boolean>;
  send(online: boolean, acceptMediaWarning?: boolean): Promise<boolean>;
  replay(): Promise<boolean>;
  evidence(reference: string, text: string): Promise<AppendAccepted | null>;
  correction(reference: string, text: string): Promise<AppendAccepted | null>;
  /** Retry the last failed append with its original durable operation key. */
  retryAppend(): Promise<AppendAccepted | null>;
  /** Prepare an append intent before asking the resident to confirm it. */
  prepareAppend(kind: 'evidence' | 'correction', reference: string, text: string): PendingAppend;
  /** Restore a prepared/failed append so retry reuses its durable operation key. */
  restorePendingAppend(pending: PendingAppend): void;
  /** Read the pending append after a failed side effect. */
  latestPendingAppend(): PendingAppend | null;
  status(reference: string): Promise<ResidentStatusView | null>;
  offlineCopy(phase: 'queued' | 'syncing' | 'accepted'): string;
  reset(): Promise<void>;
}

export function useAgentKV2Report(): UseAgentKV2ReportResult {
  // The conversation's backend, decided at creation. `null` = not bound yet.
  const [version, setVersion] = useState<AgentKVersion | null>(null);
  const [view, setView] = useState<ResidentPresentation | null>(null);
  const [failure, setFailure] = useState<V2Failure | null>(null);
  const [context, setContext] = useState<ResidentClientContext>('none');
  const appendRef = useRef<PendingAppend | null>(null);
  // Mirrors of the two pieces of state a caller reads right after awaiting a
  // step. `useState` values are captured per render, so a screen that awaits
  // `start(...)` and then reads `view` in the same closure would see the
  // pre-call value and render nothing at all on a first turn.
  const viewRef = useRef<ResidentPresentation | null>(null);
  const failureRef = useRef<V2Failure | null>(null);

  const publishView = useCallback((next: ResidentPresentation | null) => {
    viewRef.current = next;
    setView(next);
  }, []);

  const publishFailure = useCallback((next: V2Failure | null) => {
    failureRef.current = next;
    setFailure(next);
  }, []);

  const session = useMemo(
    () => new AgentKV2Session({ client: getAgentKV2Client() }),
    [],
  );

  const mediaReviewWarning = useCallback(
    () => session.currentState?.media_review_warning ?? null,
    [session],
  );
  const mediaNeedsContext = useCallback(() => session.currentState?.media_needs_context === true, [session]);

  const needsMediaReview = useCallback(() => {
    const state = session.currentState;
    return Boolean(state?.media_ids.length && !state.submission_media_reviewed);
  }, [session]);

  const latestReceipt = useCallback(() => session.currentState?.receipt ?? null, [session]);

  const latestView = useCallback(() => viewRef.current, []);
  const latestFailure = useCallback(() => failureRef.current, []);
  const latestTurnInterpretation = useCallback((): V2TurnInterpretation | null => {
    const state = session.currentState;
    if (!state || !state.last_turn_intent) return null;
    return {
      intent: state.last_turn_intent,
      target: state.last_turn_target ?? null,
    };
  }, [session]);

  const prepareAppend = useCallback(
    (kind: 'evidence' | 'correction', reference: string, text: string): PendingAppend => {
      if (
        appendRef.current
        && appendRef.current.kind === kind
        && appendRef.current.targetReference === reference
        && appendRef.current.text === text
      ) {
        return appendRef.current;
      }
      const pending = createPendingAppend(kind, reference, text, Date.now());
      appendRef.current = pending;
      return pending;
    },
    [],
  );

  const restorePendingAppend = useCallback((pending: PendingAppend) => {
    appendRef.current = pending;
  }, []);

  const latestPendingAppend = useCallback(() => appendRef.current, []);

  const latestReview = useCallback(
    (): ResidentReviewView | null =>
      session.currentState ? buildReviewView(session.currentState) : null,
    [session],
  );

  /**
   * Bind a NEW conversation to the currently configured backend.
   * This is the only place the environment flag is consulted.
   */
  const bindNewConversation = useCallback((): AgentKVersion => {
    const configured = getConfiguredAgentKVersion();
    setVersion(configured);
    publishView(null);
    publishFailure(null);
    return configured;
  }, [publishFailure, publishView]);

  /** Restore the backend a persisted draft was created on. Never re-decided. */
  const adoptPersistedVersion = useCallback((persisted: AgentKVersion) => {
    setVersion(persisted);
  }, []);

  /**
   * Identity for the draft store. Read from the live session, so it always
   * matches the report the coordinator currently holds.
   */
  const snapshotIdentifiers = useCallback((): V2DraftIdentifiers => {
    const scope = session.currentScope;
    return {
      backendVersion: version ?? AGENT_K_V1,
      v2ConversationId: scope?.conversationId ?? null,
      v2ReportScopeId: scope?.reportScopeId ?? null,
      v2OperationId: scope?.operationId ?? null,
      v2SubmissionIdempotencyKey: scope?.submissionIdempotencyKey ?? null,
      v2MediaIds: [...(session.currentState?.media_ids ?? [])],
      v2RequiresResidentDescription: session.currentState?.requires_resident_description ?? false,
    };
  }, [session, version]);

  const snapshotConfirmedFacts = useCallback((): readonly SerializedV2Fact[] =>
    serializeFacts(
      (session.currentState?.facts ?? []).filter(
        (fact): fact is ResidentFact =>
          fact.confirmation_state === 'resident_reported' ||
          fact.confirmation_state === 'resident_confirmed',
      ),
    ), [session]);

  const missingRequiredFacts = useCallback(
    (): readonly string[] => session.missingRequiredFacts(),
    [session],
  );

  const applyStep = useCallback(
    (state: Parameters<typeof presentCoordinatorState>[0], discarded: boolean, ctx: ResidentClientContext) => {
      // A superseded result is dropped: it belongs to a report the resident has
      // already moved past, so applying it would show stale copy. Still publish
      // an `aborted` failure so callers never see `false` with `failure === null`.
      if (discarded) {
        publishFailure(toFailure(new AgentKV2Error('aborted')));
        return false;
      }
      publishView(presentCoordinatorState(state, ctx));
      publishFailure(null);
      return true;
    },
    [publishFailure, publishView],
  );

  const guard = useCallback(async (): Promise<boolean> => {
    try {
      if (await hasResidentIdentityForV2()) return true;
      publishFailure(toFailure(new AgentKV2Error('unauthorized')));
    } catch (error) {
      publishFailure(toFailure(error));
    }
    return false;
  }, [publishFailure]);

  const resumeScope = useCallback(
    async (persisted: PersistedV2Scope): Promise<'resumed' | 'lost' | 'unusable' | 'unreachable'> => {
      if (!(await guard())) return 'unusable';
      try {
        const outcome = await session.adoptScope(persisted);
        if (outcome.kind === 'resumed') {
          publishView(presentCoordinatorState(outcome.state, context));
          publishFailure(null);
        }
        return outcome.kind;
      } catch (error) {
        const nextFailure = toFailure(error);
        publishFailure(nextFailure);
        if (nextFailure.category === 'not_found') return 'lost';
        return 'unreachable';
      }
    },
    [context, guard, publishFailure, publishView, session],
  );

  const start = useCallback(
    async (
      description: string,
      media: readonly SelectedMedia[],
      location: V2LocationDetails | null,
      requiresResidentDescription = false,
      reportContext?: V2ReportContextInput,
      deferAnalysis?: boolean,
      transcriptConsent = false,
    ) => {
      if (!(await guard())) return false;
      try {
        const step = await session.startReport({
          description,
          media,
          location,
          requiresResidentDescription,
          reportContext,
          deferAnalysis,
          transcriptConsent,
        });
        return applyStep(step.state, step.discarded, context);
      } catch (error) {
        publishFailure(toFailure(error));
        return false;
      }
    },
    [applyStep, context, guard, publishFailure, session],
  );

  const help = useCallback(
    async (text: string, residentLocation?: ResidentDeviceLocation): Promise<string | null> => {
      if (!(await guard())) return null;
      try {
        const response = await getAgentKV2Client().askResidentHelp(text, { residentLocation });
        publishFailure(null);
        return response.chat_response;
      } catch (error) {
        publishFailure(toFailure(error));
        return null;
      }
    },
    [guard, publishFailure],
  );

  const answer = useCallback(
    async (text: string) => {
      try {
        const step = await session.answerQuestion(text);
        return applyStep(step.state, step.discarded, context);
      } catch (error) {
        publishFailure(toFailure(error));
        return false;
      }
    },
    [applyStep, context, publishFailure, session],
  );

  /**
   * Send a free-typed turn to the coordinator for model-first interpretation.
   *
   * The coordinator decides the meaning and applies deterministic policy; the
   * resulting reply is surfaced through the authoritative `help_response`.
   */
  const residentTurn = useCallback(
    async (text: string, media: readonly SelectedMedia[] = []) => {
      try {
        const step = await session.residentTurn(text, media);
        return applyStep(step.state, step.discarded, context);
      } catch (error) {
        publishFailure(toFailure(error));
        return false;
      }
    },
    [applyStep, context, publishFailure, session],
  );

  const cancelDraft = useCallback(async () => {
    try {
      const step = await session.cancelDraft();
      return applyStep(step.state, step.discarded, context);
    } catch (error) {
      publishFailure(toFailure(error));
      return false;
    }
  }, [applyStep, context, publishFailure, session]);

  const editDraft = useCallback(async (details: DraftDetails) => {
    try {
      const result = await session.editDraft(details);
      return applyStep(result.state, result.discarded, context);
    } catch (error) { publishFailure(toFailure(error)); return false; }
  }, [applyStep, context, publishFailure, session]);

  const updateDraftDescription = useCallback(
    async (text: string) => {
      try {
        const step = await session.updateDraftDescription(text);
        return applyStep(step.state, step.discarded, context);
      } catch (error) {
        publishFailure(toFailure(error));
        return false;
      }
    },
    [applyStep, context, publishFailure, session],
  );

  const updateDraftLocationAddress = useCallback(
    async (text: string) => {
      try {
        const step = await session.updateDraftLocationAddress(text);
        return applyStep(step.state, step.discarded, context);
      } catch (error) {
        publishFailure(toFailure(error));
        return false;
      }
    },
    [applyStep, context, publishFailure, session],
  );

  /**
   * Move the report to the send boundary.
   *
   * Order is load-bearing: reporter facts go in FIRST, while the coordinator is
   * still `ready_for_review`, because `request_final_confirmation` leaves that
   * state and `apply_correction` is ignored outside it. Passing no reporter is
   * only correct when the profile is already among the coordinator's facts.
   */
  const review = useCallback(async (reporter?: V2ReporterDetails) => {
    try {
      if (reporter) {
        const profileStep = await session.confirmReporter(reporter);
        if (!applyStep(profileStep.state, profileStep.discarded, context)) return false;
      }
      const step = await session.requestReview(true);
      return applyStep(step.state, step.discarded, context);
    } catch (error) {
      publishFailure(toFailure(error));
      return false;
    }
  }, [applyStep, context, publishFailure, session]);

  const send = useCallback(
    async (online: boolean, acceptMediaWarning = false) => {
      try {
        const step = await session.confirmSend(online, acceptMediaWarning);
        return applyStep(step.state, step.discarded, context);
      } catch (error) {
        publishFailure(toFailure(error));
        return false;
      }
    },
    [applyStep, context, publishFailure, session],
  );

  const replay = useCallback(async () => {
    try {
      const step = await session.replayQueued();
      return applyStep(step.state, step.discarded, context);
    } catch (error) {
      publishFailure(toFailure(error));
      return false;
    }
  }, [applyStep, context, publishFailure, session]);

  const runAppend = useCallback(
    async (kind: 'evidence' | 'correction', reference: string, text: string) => {
      // A retry reuses the pending append so its durable key is unchanged.
      const pending = prepareAppend(kind, reference, text);
      try {
        const outcome =
          kind === 'evidence'
            ? await session.appendEvidence(reference, text, pending)
            : await session.appendCorrection(reference, text, pending);
        appendRef.current = null;
        publishFailure(null);
        return outcome.result;
      } catch (error) {
        publishFailure(toFailure(error));
        return null;
      }
    },
    [prepareAppend, publishFailure, session],
  );

  const evidence = useCallback(
    (reference: string, text: string) => runAppend('evidence', reference, text),
    [runAppend],
  );

  const correction = useCallback(
    (reference: string, text: string) => runAppend('correction', reference, text),
    [runAppend],
  );

  const retryAppend = useCallback(async () => {
    const pending = appendRef.current;
    if (!pending) return null;
    try {
      const outcome = pending.kind === 'evidence'
        ? await session.appendEvidence(pending.targetReference, pending.text, pending)
        : await session.appendCorrection(pending.targetReference, pending.text, pending);
      appendRef.current = null;
      publishFailure(null);
      return outcome.result;
    } catch (error) {
      publishFailure(toFailure(error));
      return null;
    }
  }, [publishFailure, session]);

  const status = useCallback(
    async (reference: string) => {
      try {
        const result = await session.lookupStatus(reference);
        publishFailure(null);
        return presentStatusLookup(result);
      } catch (error) {
        publishFailure(toFailure(error));
        return null;
      }
    },
    [publishFailure, session],
  );

  const reset = useCallback(async () => {
    appendRef.current = null;
    publishView(null);
    publishFailure(null);
    setContext('none');
    await session.supersede();
  }, [publishFailure, publishView, session]);

  const offlineCopy = useCallback(
    (phase: 'queued' | 'syncing' | 'accepted') =>
      connectivityCopy(phase, Boolean(session.currentState?.receipt)),
    [session],
  );

  return {
    isV2: version === 'v2',
    bound: version !== null,
    version: version ?? AGENT_K_V1,
    view,
    failure,
    context,
    reference: session.currentState?.receipt?.reference ?? null,
    latestView,
    latestReview,
    mediaReviewWarning,
    mediaNeedsContext,
    needsMediaReview,
    latestReceipt,
    latestFailure,
    latestTurnInterpretation,
    prepareAppend,
    restorePendingAppend,
    latestPendingAppend,
    bindNewConversation,
    adoptPersistedVersion,
    setContext,
    snapshotIdentifiers,
    snapshotConfirmedFacts,
    missingRequiredFacts,
    resumeScope,
    start,
    help,
    answer,
    residentTurn,
    cancelDraft,
    editDraft,
    updateDraftDescription,
    updateDraftLocationAddress,
    review,
    send,
    replay,
    evidence,
    correction,
    retryAppend,
    status,
    offlineCopy,
    reset,
  };
}
