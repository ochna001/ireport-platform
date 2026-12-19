/**
 * Typed client for the Agent K v2 coordinator API.
 *
 * Scope: only the operations the resident app actually performs.
 *   createConversation  -> POST /v1/conversations
 *   getConversation     -> GET  /v1/conversations/{id}
 *   dispatchEvent       -> POST /v1/conversations/{id}/events   (allowlisted events only)
 *   lookupStatus        -> GET  /v1/incidents/{reference}/status
 *   getIncidentAssessment -> GET /v1/incidents/{id}/assessment
 *   appendEvidence      -> POST /v1/incidents/{reference}/evidence
 *   appendCorrection    -> POST /v1/incidents/{reference}/corrections
 *
 * Design rules:
 * - Authentication is the resident's own Supabase access token as a bearer
 *   token. The coordinator's internal API key and the Supabase service-role key
 *   are never present in this app.
 * - The resident owner is never sent. The server derives it from the token.
 * - Types mirror the generated Agent K JSON Schemas. This file does NOT
 *   reimplement the Python state machine: it transports events and reads the
 *   authoritative state back.
 * - Every request is bounded by a timeout and cancellable through an
 *   AbortController. Aborted and superseded results are reported as such so the
 *   caller can discard them instead of applying them to a newer report.
 * - Errors are normalized into a small set of resident-safe categories. Python
 *   tracebacks, provider names, database errors, and credentials never surface.
 * - Non-idempotent operations are never blindly retried. Only replay-protected
 *   operations (submission confirmation, evidence/correction appends carrying a
 *   durable operation key) may be retried, and only through `replaySafe: true`.
 */

import { getAgentKV2BaseUrl, logAgentKDebug } from './agentKConfig';
import type { PhotoProvenance } from './photoProvenance';

// ---------------------------------------------------------------------------
// Generated-contract mirrors (agent_k_core / agent_k_api schemas)
// ---------------------------------------------------------------------------

export type WorkflowStatus =
  | 'idle'
  | 'analyzing'
  | 'needs_clarification'
  | 'ready_for_review'
  | 'final_confirmation'
  | 'submitting'
  | 'queued_locally'
  | 'syncing'
  | 'submitted'
  | 'cancelled'
  | 'recoverable_error';

export type FactProvenance =
  | 'candidate_observation'
  | 'resident_reported'
  | 'resident_confirmed'
  | 'deterministically_verified'
  | 'authoritative';

export type ConfidenceBand = 'low' | 'medium' | 'high';

/** Only these two provenances are accepted from a client (server enforces it). */
export type ResidentProvenance = Extract<
  FactProvenance,
  'resident_reported' | 'resident_confirmed'
>;

export interface CoordinatorFact {
  readonly key: string;
  readonly value: string;
  readonly source_type: string;
  readonly source_id: string;
  readonly confirmation_state: FactProvenance;
  readonly confidence_band?: ConfidenceBand | null;
}

export interface ResidentFact extends CoordinatorFact {
  readonly confirmation_state: ResidentProvenance;
}

export interface CoordinatorOperation {
  readonly operation_id: string;
  readonly expected_state: WorkflowStatus;
  readonly cancelled: boolean;
}

export interface CoordinatorReceipt {
  readonly incident_id: string;
  readonly reference: string;
  readonly accepted_at: string;
}

export interface CoordinatorState {
  readonly conversation_id: string;
  readonly status: WorkflowStatus;
  readonly report_scope_id: string | null;
  readonly idempotency_key: string | null;
  readonly media_ids: readonly string[];
  readonly facts: readonly CoordinatorFact[];
  readonly classification: string | null;
  readonly recommended_agency: string | null;
  readonly clarification_question: string | null;
  readonly safety_guidance: string | null;
  readonly help_response: string | null;
  readonly error_message: string | null;
  readonly resident_confirmed: boolean;
  readonly receipt: CoordinatorReceipt | null;
  readonly active_operation: CoordinatorOperation | null;
  readonly cancelled_operation_ids: readonly string[];
  readonly pending_help_operation_ids: readonly string[];
  readonly requires_resident_description?: boolean;
  readonly last_turn_intent?: string | null;
  readonly last_turn_target?: string | null;
  readonly media_review_warning?: 'credibility' | 'non_emergency' | 'unavailable';
  readonly media_needs_context?: boolean;
  readonly submission_media_reviewed?: boolean;
  readonly assessment_requires_resident_input?: boolean;
  /** Secret-safe diagnostic metadata returned by the coordinator. */
  readonly vision_advisory?: {
    readonly image_quality?: string;
    readonly photo_observations?: readonly unknown[];
    readonly provider_provenance?: readonly {
      readonly provider?: string;
      readonly model?: string;
      readonly latency_ms?: number | null;
      readonly retry_count?: number;
      readonly validation_errors?: readonly string[];
      readonly notes?: readonly string[];
    }[];
    readonly uncertainty_reasons?: readonly {
      readonly code?: string;
      readonly reason?: string;
    }[];
    readonly incident_assessment?: {
      readonly accepted?: boolean;
      readonly emergency_state?: string;
      readonly likely_incident_type?: string | null;
      readonly uncertainty_reasons?: readonly {
        readonly code?: string;
        readonly reason?: string;
      }[];
      readonly provider?: {
        readonly provider?: string;
        readonly model?: string;
        readonly latency_ms?: number | null;
        readonly retry_count?: number;
      } | null;
    } | null;
  } | null;
}

export interface StatusLookupResult {
  readonly incident_id: string;
  readonly incident_reference: string;
  readonly status: string;
  readonly agency_type: string | null;
  readonly ai_status: string | null;
  readonly created_at: string;
  readonly updated_at: string | null;
}

/** Resident-safe projection of the current canonical Agent K assessment. */
export interface ResidentAssessmentView {
  readonly version: number;
  readonly overview: string | null;
  readonly determined: readonly string[];
  readonly contextual_findings: readonly string[];
  readonly not_determined: readonly string[];
  readonly uncertainty_explanations: readonly string[];
  readonly clarification_questions: readonly string[];
  readonly photo_quality: string | null;
  readonly advisory_disclaimer: string;
}

export interface ResidentAssessmentResponse {
  readonly incident_id: string;
  readonly assessment: ResidentAssessmentView | null;
  readonly advisory_only: boolean;
  readonly source: string;
}

export interface AppendAccepted {
  readonly incident_reference: string;
  readonly update_type: 'attachment' | 'correction';
  readonly appended_at: string;
  /** false when the server recognized a replay of the same operation key. */
  readonly created: boolean;
}

export interface ResidentHelpResponse {
  readonly chat_response: string;
  readonly is_emergency: false;
  readonly incident_type: 'normal';
  readonly recommended_agency: 'unknown';
  readonly severity: null;
  /** Agent K's advisory interpretation of an idle resident message. */
  readonly turn_intent?:
    | 'report_detail'
    | 'append_evidence'
    | 'append_correction'
    | 'answer_clarification'
    | 'general_question'
    | 'status_lookup'
    | 'request_review'
    | 'decline_review'
    | 'confirm_send'
    | 'new_report'
    | 'cancel'
    | 'unsure'
    | null;
  readonly target?:
    | 'active_draft'
    | 'previous_report'
    | 'selected_reference'
    | 'new_incident'
    | 'ambiguous'
    | 'none'
    | null;
}

export interface ResidentDeviceLocation {
  readonly latitude: number;
  readonly longitude: number;
  readonly address?: string | null;
}

export interface TransitionSummary {
  readonly effects: readonly { readonly kind: string }[];
  readonly ignored: boolean;
  readonly reason: string | null;
}

export interface ConversationSnapshot {
  readonly conversation_id: string;
  readonly state: CoordinatorState;
  readonly transition?: TransitionSummary;
}

// ---------------------------------------------------------------------------
// Allowlisted external events (mirrors EXTERNAL_EVENT_TYPES on the server)
// ---------------------------------------------------------------------------

interface EventBase {
  readonly event_id: string;
  readonly conversation_id: string;
  readonly created_at: string;
}

export interface StartReportEvent extends EventBase {
  readonly kind: 'start_report';
  readonly report_scope_id: string;
  readonly idempotency_key: string;
  readonly operation_id: string;
  readonly media_ids: readonly string[];
  readonly initial_facts: readonly ResidentFact[];
  readonly requires_resident_description?: boolean;
  readonly defer_analysis?: boolean;
}

export interface ClarificationAnsweredEvent extends EventBase {
  readonly kind: 'clarification_answered';
  readonly report_scope_id: string;
  readonly fact: ResidentFact;
}

export interface ApplyCorrectionEvent extends EventBase {
  readonly kind: 'apply_correction';
  readonly report_scope_id: string;
  readonly fact: ResidentFact;
}

export interface EditDraftEvent extends EventBase {
  readonly kind: 'edit_draft';
  readonly report_scope_id: string;
  readonly description: string;
  readonly location_address: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly occurred_at_text: string;
  readonly media_ids: readonly string[];
  readonly evidence_facts: readonly ResidentFact[];
}

export interface RequestFinalConfirmationEvent extends EventBase {
  readonly kind: 'request_final_confirmation';
  readonly report_scope_id: string;
  readonly review_media?: boolean;
}

export interface ConfirmSubmissionEvent extends EventBase {
  readonly kind: 'confirm_submission';
  readonly report_scope_id: string;
  readonly operation_id: string;
  readonly online: boolean;
  readonly accept_media_warning?: boolean;
}

export interface ConnectivityRestoredEvent extends EventBase {
  readonly kind: 'connectivity_restored';
  readonly report_scope_id: string;
  readonly operation_id: string;
}

export interface CancelOperationEvent extends EventBase {
  readonly kind: 'cancel_operation';
  readonly report_scope_id: string;
  readonly operation_id: string;
}

export interface CancelDraftEvent extends EventBase {
  readonly kind: 'cancel_draft';
  readonly report_scope_id: string;
}

export interface GeneralQuestionEvent extends EventBase {
  readonly kind: 'general_question';
  readonly report_scope_id: string;
  readonly operation_id: string;
  readonly question: string;
}

export interface ResidentTurnEvent extends EventBase {
  readonly conversational_editing?: boolean;
  readonly kind: 'resident_turn';
  readonly report_scope_id: string;
  readonly operation_id: string;
  readonly text: string;
  /** Opaque IDs; their scoped URL facts are carried separately for the adapter. */
  readonly media_ids?: readonly string[];
  readonly evidence_facts?: readonly ResidentFact[];
}

export type ExternalEvent =
  | StartReportEvent
  | ClarificationAnsweredEvent
  | ApplyCorrectionEvent
  | EditDraftEvent
  | RequestFinalConfirmationEvent
  | ConfirmSubmissionEvent
  | ConnectivityRestoredEvent
  | CancelOperationEvent
  | CancelDraftEvent
  | GeneralQuestionEvent
  | ResidentTurnEvent;

/** Events whose replay is protected by a durable key on the server. */
const REPLAY_SAFE_EVENT_KINDS: ReadonlySet<ExternalEvent['kind']> = new Set([
  'confirm_submission',
  'connectivity_restored',
]);

// ---------------------------------------------------------------------------
// Resident-safe error categories
// ---------------------------------------------------------------------------

/**
 * `aborted`      — the caller cancelled it; discard, do not show an error.
 * `offline`      — no usable network path to the coordinator.
 * `timeout`      — the coordinator did not answer within the bound.
 * `unauthorized` — no valid resident session; the resident must sign in again.
 * `not_found`    — the report does not exist, or is not this resident's.
 * `rejected`     — the coordinator refused the request (validation/state).
 * `unavailable`  — the coordinator is reachable but failing.
 * `unknown`      — anything else. Never shown verbatim to a resident.
 */
export type AgentKErrorCategory =
  | 'aborted'
  | 'offline'
  | 'timeout'
  | 'unauthorized'
  | 'not_found'
  | 'rejected'
  | 'unavailable'
  | 'unknown';

export class AgentKV2Error extends Error {
  readonly category: AgentKErrorCategory;
  readonly status?: number;
  /** True when the same request may safely be sent again as-is. */
  readonly retryable: boolean;

  constructor(category: AgentKErrorCategory, status?: number) {
    super(category);
    this.name = 'AgentKV2Error';
    this.category = category;
    this.status = status;
    this.retryable = category === 'timeout' || category === 'offline' || category === 'unavailable';
  }
}

const categoryForStatus = (status: number): AgentKErrorCategory => {
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 404) return 'not_found';
  if (status === 408 || status === 504) return 'timeout';
  if (status === 413 || status === 422) return 'rejected';
  if (status === 429 || status >= 500) return 'unavailable';
  return 'unknown';
};

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

/**
 * Supplies the resident's Supabase access token.
 *
 * `forceRefresh` is used exactly once after a 401 so an expired token is retried
 * with a refreshed one. Returning null means "no authenticated resident", which
 * becomes an `unauthorized` category so the UI can guide the resident to sign in
 * rather than inventing an owner identity.
 */
export type ResidentTokenProvider = (forceRefresh: boolean) => Promise<string | null>;

export interface AgentKV2ClientOptions {
  readonly baseUrl?: string;
  readonly getAccessToken: ResidentTokenProvider;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface RequestOptions {
  /** Caller-owned signal. Aborting it yields the `aborted` category. */
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface CreateConversationOptions extends RequestOptions {
  /** Explicit opt-in to server-side chat transcript retention. Defaults to false. */
  readonly transcriptConsent?: boolean;
}

export interface ResidentIncidentConversationMessage {
  readonly message_id: string;
  readonly role: 'resident' | 'assistant';
  readonly content: string;
  readonly created_at: string;
}

const DEFAULT_TIMEOUT_MS = 20000;
// Local Gemini fallback plus CPU SigLIP can legitimately cross two minutes on
// the first request. Keep one truthful progress state instead of showing a
// timeout immediately before the server returns a successful result.
const ANALYSIS_TIMEOUT_MS = 180000;
const MODEL_TURN_TIMEOUT_MS = 180000;

const isAbortError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  ((error as { name?: string }).name === 'AbortError' ||
    (error as { name?: string }).name === 'CanceledError');

/**
 * A late response must never be applied to a newer report.
 *
 * The client cannot know which report the UI is showing now, so the caller
 * passes what it expects. A snapshot is superseded when it belongs to another
 * conversation, another report scope, or an operation the coordinator has
 * already cancelled.
 */
export const isSupersededSnapshot = (
  snapshot: ConversationSnapshot,
  expected: { conversationId: string; reportScopeId?: string | null; operationId?: string | null },
): boolean => {
  if (snapshot.conversation_id !== expected.conversationId) return true;
  const scope = expected.reportScopeId;
  if (scope != null && snapshot.state.report_scope_id != null && snapshot.state.report_scope_id !== scope) {
    return true;
  }
  const operationId = expected.operationId;
  if (operationId != null && snapshot.state.cancelled_operation_ids.includes(operationId)) {
    return true;
  }
  return false;
};

export class AgentKV2Client {
  private readonly baseUrl: string;
  private readonly getAccessToken: ResidentTokenProvider;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: AgentKV2ClientOptions) {
    this.baseUrl = (options.baseUrl ?? getAgentKV2BaseUrl()).replace(/\/+$/, '');
    this.getAccessToken = options.getAccessToken;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  // -- public operations ---------------------------------------------------

  async createConversation(options: CreateConversationOptions = {}): Promise<{ conversation_id: string }> {
    const { transcriptConsent = false, ...requestOptions } = options;
    return this.request<{ conversation_id: string; status: string }>({
      method: 'POST',
      path: '/v1/conversations',
      body: { transcript_consent: transcriptConsent },
      options: requestOptions,
    });
  }

  /** Store an explicitly consented transcript for an accepted resident incident. */
  async uploadResidentIncidentConversation(
    incidentId: string,
    messages: readonly ResidentIncidentConversationMessage[],
    options: RequestOptions = {},
  ): Promise<unknown> {
    return this.request<unknown>({
      method: 'POST',
      path: `/v1/resident/incidents/${encodeURIComponent(incidentId)}/conversation`,
      body: { consent: true, messages },
      options,
    });
  }

  /** Conversational help through Agent K/Mimo without creating report state. */
  async askResidentHelp(
    text: string,
    options: RequestOptions & { residentLocation?: ResidentDeviceLocation } = {},
  ): Promise<ResidentHelpResponse> {
    return this.request<ResidentHelpResponse>({
      method: 'POST',
      path: '/v1/resident/help',
      body: { text, ...(options.residentLocation ? { resident_location: options.residentLocation } : {}) },
      options: { ...options, timeoutMs: options.timeoutMs ?? MODEL_TURN_TIMEOUT_MS },
    });
  }

  async getConversation(
    conversationId: string,
    options: RequestOptions = {},
  ): Promise<ConversationSnapshot> {
    return this.request<ConversationSnapshot>({
      method: 'GET',
      path: `/v1/conversations/${encodeURIComponent(conversationId)}`,
      options,
    });
  }

  /**
   * Dispatch one allowlisted external event.
   *
   * The event carries the conversation id, report scope id, operation id and —
   * for a submission — the idempotency key. The server validates all of them, so
   * a late or cross-report event is rejected rather than applied.
   */
  async dispatchEvent(
    event: ExternalEvent,
    options: RequestOptions = {},
  ): Promise<ConversationSnapshot> {
    const timeoutMs =
      options.timeoutMs ??
      (event.kind === 'start_report' || (event.kind === 'request_final_confirmation' && event.review_media)
        ? ANALYSIS_TIMEOUT_MS
        : event.kind === 'resident_turn'
          || event.kind === 'general_question'
          || event.kind === 'clarification_answered'
          || event.kind === 'apply_correction'
          ? MODEL_TURN_TIMEOUT_MS
          : this.timeoutMs);
    return this.request<ConversationSnapshot>({
      method: 'POST',
      path: `/v1/conversations/${encodeURIComponent(event.conversation_id)}/events`,
      body: event,
      replaySafe: REPLAY_SAFE_EVENT_KINDS.has(event.kind),
      options: { ...options, timeoutMs },
    });
  }

  async lookupStatus(
    reference: string,
    options: RequestOptions = {},
  ): Promise<StatusLookupResult> {
    return this.request<StatusLookupResult>({
      method: 'GET',
      path: `/v1/incidents/${encodeURIComponent(reference)}/status`,
      options,
    });
  }

  async getIncidentAssessment(
    incidentId: string,
    options: RequestOptions = {},
  ): Promise<ResidentAssessmentResponse> {
    return this.request<ResidentAssessmentResponse>({
      method: 'GET',
      path: `/v1/incidents/${encodeURIComponent(incidentId)}/assessment`,
      options,
    });
  }

  /**
   * Append evidence to an already-accepted, resident-owned report.
   * `operationKey` must be stable across retries of the SAME append.
   */
  async appendEvidence(
    reference: string,
    input: { operationKey: string; updateText: string },
    options: RequestOptions = {},
  ): Promise<AppendAccepted> {
    return this.request<AppendAccepted>({
      method: 'POST',
      path: `/v1/incidents/${encodeURIComponent(reference)}/evidence`,
      body: { operation_key: input.operationKey, update_text: input.updateText },
      replaySafe: true,
      options,
    });
  }

  async reviewIncidentMedia(
    reference: string,
    mediaUrls: readonly string[],
    acknowledge = false,
    photoProvenance: Readonly<Record<string, PhotoProvenance>> = {},
  ) {
    const byUrl = Object.fromEntries(Object.entries(photoProvenance).map(([url, photo]) => [
      url, { photo_source: photo.photoSource, captured_at: photo.capturedAt, gallery_upload_reason: photo.galleryReason },
    ]));
    return this.request<{ warning: CoordinatorState['media_review_warning'] | null }>({
      method: 'POST',
      path: '/v1/incidents/' + encodeURIComponent(reference) + '/media-review',
      body: { media_urls: mediaUrls, acknowledge, ...(Object.keys(byUrl).length ? { photo_provenance_by_url: byUrl } : {}) },
      options: { timeoutMs: ANALYSIS_TIMEOUT_MS },
    });
  }

  async refreshIncident(reference: string): Promise<void> {
    await this.request({ method: 'POST', path: `/v1/incidents/${encodeURIComponent(reference)}/refresh`, body: {}, options: {} });
  }

  /** Append a correction. Append-only; the original report is never rewritten. */
  async appendCorrection(
    reference: string,
    input: { operationKey: string; updateText: string },
    options: RequestOptions = {},
  ): Promise<AppendAccepted> {
    return this.request<AppendAccepted>({
      method: 'POST',
      path: `/v1/incidents/${encodeURIComponent(reference)}/corrections`,
      body: { operation_key: input.operationKey, update_text: input.updateText },
      replaySafe: true,
      options,
    });
  }

  // -- transport -----------------------------------------------------------

  /**
   * The single place where a network call happens.
   *
   * Guarantees:
   * - The resident's bearer token is attached. It is never logged, never placed
   *   in a URL, and never copied into a thrown error.
   * - Every attempt is bounded by a timeout and linked to the caller's signal,
   *   so a superseded report can cancel its in-flight work.
   * - A caller-triggered abort yields `aborted`; a timeout yields `timeout`.
   *   The caller discards `aborted` results instead of applying them.
   * - Exactly one extra attempt is allowed, and only for a reason that cannot
   *   duplicate work: an expired token (401 -> refresh once). Transport
   *   failures are retried only when `replaySafe` is true, i.e. when the server
   *   deduplicates the operation by a durable key.
   * - Error bodies are never parsed into resident-facing text. Only the status
   *   code is used, so a Python traceback, provider name, or database message
   *   cannot escape.
   */
  private async request<T>(spec: {
    method: 'GET' | 'POST';
    path: string;
    body?: unknown;
    replaySafe?: boolean;
    options: RequestOptions;
  }): Promise<T> {
    const replaySafe = spec.replaySafe === true;
    let refreshed = false;
    let transportRetried = false;

    for (;;) {
      const token = await this.getAccessToken(refreshed);
      if (token === null || token.trim() === '') {
        // No authenticated resident. Do not invent an owner identity.
        throw new AgentKV2Error('unauthorized');
      }

      let response: Response;
      try {
        logAgentKDebug('coordinator-request', { method: spec.method, path: spec.path });
        response = await this.send(spec, token);
      } catch (error) {
        const category = this.transportCategory(error, spec.options.signal);
        if (category === 'aborted') throw new AgentKV2Error('aborted');
        // A non-replay-safe write may have reached the server. Never resend it.
        if (replaySafe && !transportRetried && category !== 'unauthorized') {
          transportRetried = true;
          await this.waitForRetryBackoff(700, spec.options.signal);
          continue;
        }
        throw new AgentKV2Error(category);
      }

      if (response.status === 401 && !refreshed) {
        // Most likely an expired access token. Refresh once, then re-send.
        refreshed = true;
        continue;
      }

      if (!response.ok) {
        logAgentKDebug('coordinator-response', { path: spec.path, status: response.status });
        throw new AgentKV2Error(categoryForStatus(response.status), response.status);
      }

      logAgentKDebug('coordinator-response', { path: spec.path, status: response.status });
      const payload = await this.readJson<T>(response);
      const snapshot = payload as unknown as ConversationSnapshot;
      if (snapshot?.state) {
        const advisory = snapshot.state.vision_advisory;
        const assessment = advisory?.incident_assessment;
        logAgentKDebug('coordinator-state', {
          path: spec.path,
          workflowStatus: snapshot.state.status,
          classification: snapshot.state.classification ?? 'unknown',
          clarification: snapshot.state.clarification_question ?? null,
          error: snapshot.state.error_message ?? null,
          ignored: snapshot.transition?.ignored ?? false,
          ignoreReason: snapshot.transition?.reason ?? null,
          effects: snapshot.transition?.effects?.map((effect) => effect.kind) ?? [],
          hasVisionAdvisory: Boolean(advisory),
          imageQuality: advisory?.image_quality ?? null,
          photoObservationCount: advisory?.photo_observations?.length ?? 0,
          providers: advisory?.provider_provenance?.map((provider) => ({
            provider: provider.provider ?? 'unknown',
            model: provider.model ?? 'unknown',
            latencyMs: provider.latency_ms ?? null,
            retryCount: provider.retry_count ?? 0,
            validationErrors: provider.validation_errors ?? [],
            notes: provider.notes ?? [],
          })) ?? [],
          uncertainty: advisory?.uncertainty_reasons?.map((reason) => ({
            code: reason.code ?? 'unknown',
            reason: reason.reason ?? '',
          })) ?? [],
          assessment: assessment
            ? {
                accepted: assessment.accepted ?? false,
                emergencyState: assessment.emergency_state ?? 'unknown',
                likelyIncidentType: assessment.likely_incident_type ?? 'unknown',
                provider: assessment.provider?.provider ?? 'unknown',
                model: assessment.provider?.model ?? 'unknown',
                latencyMs: assessment.provider?.latency_ms ?? null,
                retryCount: assessment.provider?.retry_count ?? 0,
                uncertainty: assessment.uncertainty_reasons?.map((reason) => ({
                  code: reason.code ?? 'unknown',
                  reason: reason.reason ?? '',
                })) ?? [],
              }
            : null,
        });
      }
      return payload;
    }
  }

  private async send(
    spec: { method: 'GET' | 'POST'; path: string; body?: unknown; options: RequestOptions },
    token: string,
  ): Promise<Response> {
    const controller = new AbortController();
    const timeoutMs = spec.options.timeoutMs ?? this.timeoutMs;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const callerSignal = spec.options.signal;
    const onCallerAbort = () => controller.abort();
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort();
      else callerSignal.addEventListener('abort', onCallerAbort);
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    };
    if (spec.body !== undefined) headers['Content-Type'] = 'application/json';

    try {
      return await this.fetchImpl(`${this.baseUrl}${spec.path}`, {
        method: spec.method,
        headers,
        body: spec.body === undefined ? undefined : JSON.stringify(spec.body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
    }
  }

  /**
   * Distinguish "the caller cancelled" from "we ran out of time" from "there is
   * no network". Only the shape of the failure is inspected; the message is
   * discarded so provider or platform text cannot leak.
   */
  private transportCategory(error: unknown, callerSignal?: AbortSignal): AgentKErrorCategory {
    if (isAbortError(error)) {
      return callerSignal?.aborted ? 'aborted' : 'timeout';
    }
    if (error instanceof TypeError) {
      // React Native / fetch surfaces an unreachable host as a TypeError.
      return 'offline';
    }
    return 'unknown';
  }

  private waitForRetryBackoff(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(new AgentKV2Error('aborted'));
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(new AgentKV2Error('aborted'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async readJson<T>(response: Response): Promise<T> {
    try {
      return (await response.json()) as T;
    } catch {
      // A 2xx that is not JSON means the contract was broken, not that the
      // resident did something wrong.
      throw new AgentKV2Error('unavailable', response.status);
    }
  }
}
