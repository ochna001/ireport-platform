/**
 * Agent K v2 report session.
 *
 * Sits between the chat screen and `agentKV2Client`. It owns the sequencing that
 * would otherwise be duplicated in the UI:
 *
 *   startReport      -> create conversation, upload-aware start_report, analysis
 *   answerQuestion   -> clarification_answered
 *   requestReview    -> request_final_confirmation
 *   confirmSend      -> confirm_submission (online) / queue (offline)
 *   replayQueued     -> connectivity_restored or deterministic reconstruction
 *   appendEvidence   -> owner-bound evidence append with a durable key
 *   appendCorrection -> owner-bound correction append with a durable key
 *
 * It is deliberately free of React and React Native so the node Jest project can
 * drive it with a fake client. The coordinator remains authoritative: this class
 * never decides a status, never fabricates a receipt, and never promotes a model
 * observation to a confirmed fact.
 */

import {
  AgentKV2Error,
  isSupersededSnapshot,
  type AgentKV2Client,
  type AppendAccepted,
  type ConversationSnapshot,
  type CoordinatorState,
  type ResidentFact,
  type StatusLookupResult,
} from './agentKV2Client';
import {
  buildReportFacts,
  buildMediaPayload,
  createPendingAppend,
  createReportScope,
  defaultIdFactory,
  missingSubmissionFactKeys,
  reporterFacts,
  V2_FACT_KEYS,
  type IdFactory,
  type PendingAppend,
  type SelectedMedia,
  type V2ReportContextInput,
  type V2LocationDetails,
  type V2ReporterDetails,
  type V2ReportScope,
} from './agentKV2Controller';

export interface DraftDetails {
  description: string;
  address: string;
  latitude: number;
  longitude: number;
  occurredAtText: string;
  media: readonly SelectedMedia[];
}

export interface AgentKV2SessionDeps {
  readonly client: AgentKV2Client;
  readonly idFactory?: IdFactory;
  readonly now?: () => number;
}

/**
 * What starting a report requires.
 *
 * `reporter` is deliberately absent: the resident's profile is confirmed at the
 * review boundary, and the coordinator's `ApplyCorrection` only runs while the
 * state is `ready_for_review`, so reporter facts cannot be part of the initial
 * event.
 */
export interface StartReportInput {
  readonly description: string;
  readonly media: readonly SelectedMedia[];
  readonly location: V2LocationDetails | null;
  readonly requiresResidentDescription?: boolean;
  readonly reportContext?: V2ReportContextInput;
  /** Chat drafts submit first; Agent K reassesses the canonical incident later. */
  readonly deferAnalysis?: boolean;
  /** Explicit opt-in to retaining the conversation transcript; defaults to false. */
  readonly transcriptConsent?: boolean;
}

/**
 * A v2 report scope recovered from the draft store.
 *
 * Adopting one is how a restored draft keeps talking to the SAME report instead
 * of quietly starting a second one under a fresh idempotency key.
 */
export interface PersistedV2Scope {
  readonly conversationId: string;
  readonly reportScopeId: string;
  readonly submissionIdempotencyKey: string;
  readonly operationId: string;
  readonly createdAt: number;
}

/** What the session hands back after every step. Never partially applied. */
export interface SessionStep {
  readonly state: CoordinatorState;
  readonly scope: V2ReportScope;
  /** True when the result arrived too late to matter and was discarded. */
  readonly discarded: boolean;
}

/** Result of trying to resume a persisted v2 scope. */
export type AdoptScopeOutcome =
  /** The coordinator still holds this report; `state` is authoritative. */
  | { readonly kind: 'resumed'; readonly state: CoordinatorState; readonly scope: V2ReportScope }
  /**
   * The scope is adopted locally but the server no longer has it (API restart).
   * The original idempotency key is retained, so a later submission still
   * collapses onto one incident. The caller must not describe this as sent.
   */
  | { readonly kind: 'lost'; readonly scope: V2ReportScope }
  /** The stored identifiers were incomplete; nothing was adopted. */
  | { readonly kind: 'unusable' };

const iso = (ms: number): string => new Date(ms).toISOString();

export class AgentKV2Session {
  private readonly client: AgentKV2Client;
  private readonly idFactory: IdFactory;
  private readonly now: () => number;

  private scope: V2ReportScope | null = null;
  private latest: CoordinatorState | null = null;
  private controller: AbortController | null = null;

  constructor(deps: AgentKV2SessionDeps) {
    this.client = deps.client;
    this.idFactory = deps.idFactory ?? defaultIdFactory;
    this.now = deps.now ?? (() => Date.now());
  }

  get currentScope(): V2ReportScope | null {
    return this.scope;
  }

  get currentState(): CoordinatorState | null {
    return this.latest;
  }

  /**
   * Abort whatever is in flight and forget the scope.
   *
   * Called when the resident starts a new report. The in-flight analysis is
   * cancelled locally AND the coordinator is told to cancel the operation, so a
   * late worker result cannot land on the new report.
   */
  async supersede(): Promise<void> {
    const previous = this.scope;
    this.controller?.abort();
    this.controller = null;
    this.scope = null;
    this.latest = null;
    if (!previous) return;
    try {
      await this.client.dispatchEvent({
        kind: 'cancel_operation',
        event_id: this.idFactory('evt'),
        conversation_id: previous.conversationId,
        created_at: iso(this.now()),
        report_scope_id: previous.reportScopeId,
        operation_id: previous.operationId,
      });
    } catch {
      // Cancelling is best-effort. The scope check below is the real guard: a
      // result for the old scope is discarded whether or not this call landed.
    }
  }

  /**
   * Begin a brand-new report.
   *
   * A fresh conversation, report scope, submission idempotency key, and operation
   * id are created every time. Nothing is carried over from a previous report,
   * so a second report can never overwrite the first one's incident.
   */
  async startReport(input: StartReportInput): Promise<SessionStep> {
    await this.supersede();

    const { conversation_id } = await this.client.createConversation({
      transcriptConsent: input.transcriptConsent ?? false,
    });
    const scope = createReportScope(conversation_id, this.now(), this.idFactory);
    this.scope = scope;

    // One assembler builds media, location and description facts together, so a
    // key can no longer be forgotten on one path and present on another.
    const { mediaIds, facts } = buildReportFacts(
      {
        description: input.description,
        location: input.location,
        reporter: null,
        media: input.media,
        reportContext: input.reportContext,
      },
      scope.reportScopeId,
    );

    this.controller = new AbortController();
    const snapshot = await this.client.dispatchEvent(
      {
        kind: 'start_report',
        event_id: this.idFactory('evt'),
        conversation_id: scope.conversationId,
        created_at: iso(this.now()),
        report_scope_id: scope.reportScopeId,
        idempotency_key: scope.submissionIdempotencyKey,
        operation_id: scope.operationId,
          media_ids: mediaIds,
          initial_facts: facts,
          requires_resident_description: input.requiresResidentDescription ?? false,
          defer_analysis: input.deferAnalysis ?? false,
       },
      { signal: this.controller.signal },
    );
    return this.accept(snapshot, scope);
  }

  /** Cancel a settled draft through the coordinator, not as an operation abort. */
  async cancelDraft(): Promise<SessionStep> {
    const scope = this.requireScope();
    const snapshot = await this.client.dispatchEvent({
      kind: 'cancel_draft',
      event_id: this.idFactory('evt'),
      conversation_id: scope.conversationId,
      created_at: iso(this.now()),
      report_scope_id: scope.reportScopeId,
    });
    const accepted = this.accept(snapshot, scope);
    if (
      !accepted.discarded
      && snapshot.transition?.ignored
      && snapshot.state.status !== 'submitted'
      && snapshot.state.status !== 'cancelled'
    ) {
      throw new AgentKV2Error('rejected');
    }
    return accepted;
  }

  /** Record the resident's answer to the coordinator's clarification question. */
  async answerQuestion(answer: string): Promise<SessionStep> {
    const scope = this.requireScope();
    const snapshot = await this.client.dispatchEvent({
      kind: 'clarification_answered',
      event_id: this.idFactory('evt'),
      conversation_id: scope.conversationId,
      created_at: iso(this.now()),
      report_scope_id: scope.reportScopeId,
      fact: {
        key: 'clarification',
        value: answer,
        source_type: 'resident_message',
        source_id: scope.reportScopeId,
        confirmation_state: 'resident_confirmed',
      },
    });
    return this.accept(snapshot, scope);
  }

  /**
   * Send a free-typed resident turn to the coordinator for model-first
   * interpretation.
   *
   * The coordinator, not this client, decides what the message means
   * (`report_detail`, `general_question`, `request_review`, ...) and then applies
   * its deterministic policy. A message that used to be dropped because the phase
   * did not match a pre-typed event now reaches the coordinator, which answers
   * through `state.help_response`. The interpretation operation gets a fresh id so
   * it never collides with the report's submit/analysis operation.
   */
  async residentTurn(text: string, media: readonly SelectedMedia[] = []): Promise<SessionStep> {
    const scope = this.requireScope();
    const evidence = buildMediaPayload(media, scope.reportScopeId);
    const snapshot = await this.client.dispatchEvent({
      kind: 'resident_turn',
      conversational_editing: true,
      event_id: this.idFactory('evt'),
      conversation_id: scope.conversationId,
      created_at: iso(this.now()),
      report_scope_id: scope.reportScopeId,
      operation_id: this.idFactory('op'),
      text,
      media_ids: evidence.mediaIds,
      evidence_facts: evidence.facts,
    });
    return this.accept(snapshot, scope);
  }

  async editDraft(details: DraftDetails): Promise<SessionStep> {
    const scope = this.requireScope();
    const evidence = buildMediaPayload(details.media, scope.reportScopeId);
    const snapshot = await this.client.dispatchEvent({
      kind: 'edit_draft', event_id: this.idFactory('evt'), conversation_id: scope.conversationId,
      created_at: iso(this.now()), report_scope_id: scope.reportScopeId,
      description: details.description.trim(), location_address: details.address.trim(),
      latitude: details.latitude, longitude: details.longitude,
      occurred_at_text: details.occurredAtText.trim() || 'Not specified',
      media_ids: evidence.mediaIds, evidence_facts: evidence.facts,
    });
    if (snapshot.transition?.ignored) throw new AgentKV2Error('rejected');
    return this.accept(snapshot, scope);
  }

  /** Replace the synthetic photo-only description before final review. */
  async updateDraftDescription(description: string): Promise<SessionStep> {
    const scope = this.requireScope();
    if (this.latest !== null && this.latest.status !== 'ready_for_review') {
      throw new AgentKV2Error('rejected');
    }
    const snapshot = await this.client.dispatchEvent({
      kind: 'apply_correction',
      event_id: this.idFactory('evt'),
      conversation_id: scope.conversationId,
      created_at: iso(this.now()),
      report_scope_id: scope.reportScopeId,
      fact: {
        key: 'description',
        value: description.trim(),
        source_type: 'resident_message',
        source_id: scope.reportScopeId,
        confirmation_state: 'resident_reported',
      },
    });
    return this.accept(snapshot, scope);
  }

  /** Correct only the incident's written address; coordinates are untouched. */
  async updateDraftLocationAddress(address: string): Promise<SessionStep> {
    const scope = this.requireScope();
    const value = address.trim();
    if (!value) throw new AgentKV2Error('rejected');
    if (
      this.latest !== null
      && this.latest.status !== 'ready_for_review'
      && this.latest.status !== 'final_confirmation'
    ) {
      throw new AgentKV2Error('rejected');
    }
    const snapshot = await this.client.dispatchEvent({
      kind: 'apply_correction',
      event_id: this.idFactory('evt'),
      conversation_id: scope.conversationId,
      created_at: iso(this.now()),
      report_scope_id: scope.reportScopeId,
      fact: {
        key: V2_FACT_KEYS.locationAddressOverride,
        value,
        source_type: 'resident_message',
        source_id: scope.reportScopeId,
        confirmation_state: 'resident_reported',
      },
    });
    return this.accept(snapshot, scope);
  }

  /**
   * Add the resident's validated profile fields while the report is in review.
   *
   * These are ordinary coordinator facts, not caller-selected ownership: the
   * server still derives `reporter_id` exclusively from the authenticated JWT.
   *
    * The state guard matters. `transition.py` accepts `ApplyCorrection` while
    * the status is `ready_for_review` or `final_confirmation` and otherwise returns
    * `_ignored(...)` — a
   * successful HTTP response carrying an unchanged state. Dispatching blindly
   * would therefore look like it worked and then submit the backend's
   * "Fast report user"/age-30 placeholders. So the state is checked first, and
   * the returned snapshot is verified to actually contain the fact.
   */
  async confirmReporter(reporter: V2ReporterDetails): Promise<SessionStep> {
    const scope = this.requireScope();
    if (
      this.latest !== null
      && this.latest.status !== 'ready_for_review'
      && this.latest.status !== 'final_confirmation'
    ) {
      // Out of order. Surfaced as recoverable rather than silently dropped.
      throw new AgentKV2Error('rejected');
    }
    const facts = reporterFacts(reporter, scope.reportScopeId);
    const factsToApply = facts.filter(
      (fact) => !this.latest?.facts.some(
        (current) => (
          current.key === fact.key
          && current.value === fact.value
          && (
            current.confirmation_state === 'resident_reported'
            || current.confirmation_state === 'resident_confirmed'
          )
        ),
      ),
    );
    if (factsToApply.length === 0) {
      if (!this.latest) throw new AgentKV2Error('rejected');
      return { state: this.latest, scope, discarded: false };
    }
    let latest: ConversationSnapshot | null = null;
    for (const fact of factsToApply) {
      latest = await this.client.dispatchEvent({
        kind: 'apply_correction',
        event_id: this.idFactory('evt'),
        conversation_id: scope.conversationId,
        created_at: iso(this.now()),
        report_scope_id: scope.reportScopeId,
        fact,
      });
      const accepted = this.accept(latest, scope);
      if (accepted.discarded) return accepted;
      const recorded = accepted.state.facts.some(
        (candidate) => candidate.key === fact.key && candidate.value === fact.value,
      );
      if (!recorded) {
        // The coordinator ignored the event. Treating this as success is how a
        // placeholder reporter would reach the incident row.
        throw new AgentKV2Error('rejected');
      }
    }
    if (!latest) throw new AgentKV2Error('rejected');
    return this.accept(latest, scope);
  }

  /** Move to the review/final-confirmation phase. Does NOT submit. */
  async requestReview(reviewMedia = false): Promise<SessionStep> {
    const scope = this.requireScope();
    if (this.latest?.status === 'final_confirmation' &&
      (!reviewMedia || !this.latest.media_ids.length || this.latest.submission_media_reviewed)) {
      return { state: this.latest, scope, discarded: false };
    }
    const snapshot = await this.client.dispatchEvent({
      kind: 'request_final_confirmation',
      event_id: this.idFactory('evt'),
      conversation_id: scope.conversationId,
      created_at: iso(this.now()),
      report_scope_id: scope.reportScopeId,
      ...(reviewMedia ? { review_media: true } : {}),
    });
    const accepted = this.accept(snapshot, scope);
    if (!accepted.discarded && snapshot.transition?.ignored) {
      throw new AgentKV2Error('rejected');
    }
    return accepted;
  }

  /**
   * Explicit resident submission.
   *
   * `online` is passed through so the coordinator itself decides between the
   * submitting/submitted path and the queued_locally/syncing path. The
   * idempotency key is the scope's original key on every attempt, including a
   * retry after a timeout, so a lost response can never create a second report.
   */
  async confirmSend(online: boolean, acceptMediaWarning = false): Promise<SessionStep> {
    const scope = this.requireScope();
    const snapshot = await this.client.dispatchEvent({
      kind: 'confirm_submission',
      event_id: this.idFactory('evt'),
      conversation_id: scope.conversationId,
      created_at: iso(this.now()),
      report_scope_id: scope.reportScopeId,
      operation_id: scope.operationId,
      online,
      ...(acceptMediaWarning ? { accept_media_warning: true } : {}),
    });
    const accepted = this.accept(snapshot, scope);
    if (!accepted.discarded && snapshot.transition?.ignored) {
      throw new AgentKV2Error('rejected');
    }
    return accepted;
  }

  /** Replay a locally queued submission once connectivity is back. */
  async replayQueued(): Promise<SessionStep> {
    const scope = this.requireScope();
    const snapshot = await this.client.dispatchEvent({
      kind: 'connectivity_restored',
      event_id: this.idFactory('evt'),
      conversation_id: scope.conversationId,
      created_at: iso(this.now()),
      report_scope_id: scope.reportScopeId,
      operation_id: scope.operationId,
    });
    return this.accept(snapshot, scope);
  }

  /**
   * Required fact keys this report is still missing, read from the coordinator's
   * own authoritative fact list rather than from anything the client remembers.
   *
   * A caller uses this to hold a report back with honest copy instead of sending
   * it and having the deployed geofence CHECK constraint reject it — a database
   * error the resident must never see.
   */
  missingRequiredFacts(): readonly string[] {
    const facts = this.latest?.facts ?? [];
    const resident = facts.filter(
      (fact): fact is ResidentFact =>
        fact.confirmation_state === 'resident_reported' ||
        fact.confirmation_state === 'resident_confirmed',
    );
    return missingSubmissionFactKeys(resident);
  }

  /**
   * Resume a persisted v2 scope instead of starting a new report.
   *
   * The stored identifiers are adopted verbatim — above all the original
   * submission idempotency key — and the server is then asked for the
   * authoritative state. A `not_found` means the API restarted and lost the
   * in-memory conversation; the scope is still adopted so a later reconstruction
   * reuses the same key, and the caller is told the server side is `lost`.
   */
  async adoptScope(persisted: PersistedV2Scope): Promise<AdoptScopeOutcome> {
    const usable =
      persisted.conversationId.trim() !== '' &&
      persisted.reportScopeId.trim() !== '' &&
      persisted.submissionIdempotencyKey.trim() !== '' &&
      persisted.operationId.trim() !== '';
    if (!usable) return { kind: 'unusable' };

    const scope: V2ReportScope = {
      conversationId: persisted.conversationId,
      reportScopeId: persisted.reportScopeId,
      submissionIdempotencyKey: persisted.submissionIdempotencyKey,
      operationId: persisted.operationId,
      createdAt: persisted.createdAt,
    };
    this.controller?.abort();
    this.controller = null;
    this.scope = scope;
    this.latest = null;

    try {
      const snapshot = await this.client.getConversation(scope.conversationId);
      if (snapshot.state.report_scope_id !== scope.reportScopeId) {
        // The conversation exists but holds a different report. Adopting its
        // state would show another report's details under this draft.
        return { kind: 'lost', scope };
      }
      this.latest = snapshot.state;
      return { kind: 'resumed', state: snapshot.state, scope };
    } catch (error) {
      if (error instanceof AgentKV2Error && error.category === 'not_found') {
        return { kind: 'lost', scope };
      }
      throw error;
    }
  }

  /**
   * Rebuild a v2 conversation whose server-side state was lost (API restart),
   * reusing the ORIGINAL submission idempotency key.
   *
   * This is the only place a scope is adopted rather than created. It keeps the
   * key so the server's unique index collapses the replay onto the same
   * incident. If the caller cannot supply confirmed facts, it must keep the item
   * queued instead of calling this.
   */
  async reconstruct(input: {
    submissionIdempotencyKey: string;
    facts: readonly ResidentFact[];
    mediaIds: readonly string[];
  }): Promise<SessionStep> {
    if (input.facts.length === 0) {
      throw new AgentKV2Error('rejected');
    }
    const { conversation_id } = await this.client.createConversation();
    const scope: V2ReportScope = {
      conversationId: conversation_id,
      reportScopeId: this.idFactory('scope'),
      submissionIdempotencyKey: input.submissionIdempotencyKey,
      operationId: this.idFactory('op'),
      createdAt: this.now(),
    };
    this.scope = scope;

    const snapshot = await this.client.dispatchEvent({
      kind: 'start_report',
      event_id: this.idFactory('evt'),
      conversation_id: scope.conversationId,
      created_at: iso(this.now()),
      report_scope_id: scope.reportScopeId,
      idempotency_key: scope.submissionIdempotencyKey,
      operation_id: scope.operationId,
      media_ids: input.mediaIds,
      initial_facts: input.facts,
      defer_analysis: true,
    });
    return this.accept(snapshot, scope);
  }

  /** Ask a conversational question without adding it to the report facts. */
  async askGeneralQuestion(question: string): Promise<SessionStep> {
    const scope = this.requireScope();
    const snapshot = await this.client.dispatchEvent({
      kind: 'general_question',
      event_id: this.idFactory('evt'),
      conversation_id: scope.conversationId,
      created_at: iso(this.now()),
      report_scope_id: scope.reportScopeId,
      operation_id: this.idFactory('op'),
      question,
    });
    return this.accept(snapshot, scope);
  }

  // -- appends against an existing, accepted report ------------------------

  /**
   * Attach evidence to a report the resident already submitted.
   * Creates no incident and no report scope, so no send card can appear.
   */
  async appendEvidence(
    reference: string,
    text: string,
    existing?: PendingAppend,
  ): Promise<{ append: PendingAppend; result: AppendAccepted }> {
    const append =
      existing ?? createPendingAppend('evidence', reference, text, this.now(), this.idFactory);
    const result = await this.client.appendEvidence(append.targetReference, {
      operationKey: append.operationKey,
      updateText: append.text,
    });
    return { append, result };
  }

  /** Append a correction. Append-only; the original report is preserved. */
  async appendCorrection(
    reference: string,
    text: string,
    existing?: PendingAppend,
  ): Promise<{ append: PendingAppend; result: AppendAccepted }> {
    const append =
      existing ?? createPendingAppend('correction', reference, text, this.now(), this.idFactory);
    const result = await this.client.appendCorrection(append.targetReference, {
      operationKey: append.operationKey,
      updateText: append.text,
    });
    return { append, result };
  }

  /** Owner-bound status lookup. A foreign reference is simply not found. */
  async lookupStatus(reference: string): Promise<StatusLookupResult> {
    return this.client.lookupStatus(reference);
  }

  /** Re-read authoritative state, e.g. after returning to the screen. */
  async refresh(): Promise<SessionStep> {
    const scope = this.requireScope();
    const snapshot = await this.client.getConversation(scope.conversationId);
    return this.accept(snapshot, scope);
  }

  // -- internals -----------------------------------------------------------

  private requireScope(): V2ReportScope {
    if (!this.scope) {
      // No silent v1 fallback: a v2 flow without a scope is a programming error,
      // surfaced as a recoverable error rather than a different backend.
      throw new AgentKV2Error('rejected');
    }
    return this.scope;
  }

  /**
   * Apply a snapshot only if it still belongs to the current report.
   *
   * A late or cross-scope result is reported as `discarded` and the cached state
   * is left untouched, which is what stops an old analysis from overwriting a
   * newly started report.
   */
  private accept(snapshot: ConversationSnapshot, scope: V2ReportScope): SessionStep {
    const stale =
      this.scope === null ||
      this.scope.reportScopeId !== scope.reportScopeId ||
      isSupersededSnapshot(snapshot, {
        conversationId: scope.conversationId,
        reportScopeId: scope.reportScopeId,
        operationId: scope.operationId,
      });
    if (stale) {
      return { state: this.latest ?? snapshot.state, scope, discarded: true };
    }
    this.latest = snapshot.state;
    return { state: snapshot.state, scope, discarded: false };
  }
}
