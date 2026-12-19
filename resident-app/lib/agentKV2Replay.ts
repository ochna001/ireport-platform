/**
 * Replay of locally queued Agent K v2 operations.
 *
 * The rules this module exists to enforce:
 *
 *  - A queued submission is replayed through the coordinator, never by writing
 *    an incident row from the client.
 *  - The ORIGINAL submission idempotency key is reused on every attempt, so a
 *    replay collapses onto the same incident instead of creating a second one.
 *  - An append is replayed with its original durable operation key.
 *  - If the API restarted and lost the in-memory conversation, the submission is
 *    rebuilt deterministically from the persisted confirmed facts — still with
 *    the same key. When it cannot be rebuilt safely, the entry STAYS queued and
 *    the caller reports a recoverable state. It is never described as sent.
 *  - Nothing here ever falls back to Agent K v1.
 */

import { AgentKV2Error, type AgentKV2Client, type ResidentFact } from './agentKV2Client';
import {
  deserializeFacts,
  mediaUrlFactKey,
  V2_FACT_KEYS,
} from './agentKV2Controller';
import { AgentKV2Session } from './agentKV2Session';
import {
  canReconstructV2Submission,
  getV2Queue,
  getReplayableV2Operations,
  markV2OperationFailed,
  markV2OperationQueued,
  markV2OperationSyncing,
  removeV2Operation,
  type V2QueuedOperation,
} from './agentKV2Queue';

export type V2ReplayOutcome =
  /** The server returned a canonical receipt (or recognized a replay). */
  | { readonly kind: 'sent'; readonly reference: string }
  /** Still local. Wording must remain "saved"/"sending", never "sent". */
  | { readonly kind: 'still_queued'; readonly reason: 'offline' | 'unavailable' | 'needs_review' }
  | { readonly kind: 'needs_sign_in' }
  | { readonly kind: 'failed' };

export interface V2ReplayReport {
  readonly sent: readonly string[];
  readonly stillQueued: number;
  readonly failed: number;
  readonly needsSignIn: boolean;
  readonly needsReview: number;
}

const categoryOf = (error: unknown): AgentKV2Error['category'] =>
  error instanceof AgentKV2Error ? error.category : 'unknown';

function reconstructableFacts(operation: V2QueuedOperation): readonly ResidentFact[] | null {
  if (!canReconstructV2Submission(operation)) return null;
  const stored = deserializeFacts(operation.facts);
  if (stored.length !== operation.facts.length) return null;

  // Media URLs are persisted separately by stable media id. Rebuild the exact
  // per-image and aggregate facts the backend runner consumes, never inventing
  // provenance for ordinary resident facts.
  const nonMedia = stored.filter(
    (fact) => fact.key !== V2_FACT_KEYS.mediaUrls && !fact.key.startsWith('media_url:'),
  );
  const mediaFacts: ResidentFact[] = operation.mediaIds.map((mediaId) => ({
    key: mediaUrlFactKey(mediaId),
    value: operation.mediaUrls[mediaId],
    source_type: 'resident_media',
    source_id: operation.reportScopeId as string,
    confirmation_state: 'resident_reported',
  }));
  if (mediaFacts.length === 0) return nonMedia;
  return [
    ...nonMedia,
    ...mediaFacts,
    {
      key: V2_FACT_KEYS.mediaUrls,
      value: mediaFacts.map((fact) => fact.value).join(','),
      source_type: 'resident_media',
      source_id: operation.reportScopeId as string,
      confirmation_state: 'resident_reported',
    },
  ];
}

async function replaySubmission(
  operation: V2QueuedOperation,
  client: AgentKV2Client,
): Promise<V2ReplayOutcome> {
  const facts = reconstructableFacts(operation);
  if (!facts) {
    // No confirmed facts to rebuild from: keep it queued rather than claim it
    // was submitted.
    return { kind: 'still_queued', reason: 'needs_review' };
  }
  const session = new AgentKV2Session({ client });
  try {
    await session.reconstruct({
      submissionIdempotencyKey: operation.submissionIdempotencyKey as string,
       facts,
       mediaIds: operation.mediaIds,
     });
     if (session.currentState?.status !== 'ready_for_review') {
       return { kind: 'still_queued', reason: 'needs_review' };
     }
     const review = await session.requestReview(true);
     const warning = review.state.media_review_warning;
     if (review.discarded || review.state.status !== 'final_confirmation' ||
         (warning && warning !== operation.acceptedMediaWarning)) {
       return { kind: 'still_queued', reason: 'needs_review' };
     }
     const step = await session.confirmSend(true, Boolean(warning));
     if (step.state.status !== 'submitted') {
       return { kind: 'still_queued', reason: 'unavailable' };
     }
    const reference = step.state.receipt?.reference ?? null;
    if (reference === null) {
      // Accepted nothing yet — the coordinator is still working or the response
      // was lost. The same key makes another attempt safe.
      return { kind: 'still_queued', reason: 'unavailable' };
    }
    return { kind: 'sent', reference };
  } catch (error) {
    const category = categoryOf(error);
    if (category === 'unauthorized') return { kind: 'needs_sign_in' };
    if (category === 'offline' || category === 'timeout') {
      return { kind: 'still_queued', reason: 'offline' };
    }
    return { kind: 'still_queued', reason: 'unavailable' };
  }
}

async function replayAppend(
  operation: V2QueuedOperation,
  client: AgentKV2Client,
): Promise<V2ReplayOutcome> {
  const reference = operation.targetReference;
  const operationKey = operation.operationKey;
  const updateText = operation.updateText;
  if (!reference || !operationKey || !updateText) return { kind: 'failed' };
  try {
    const result =
      operation.operationType === 'append_evidence'
        ? await client.appendEvidence(reference, { operationKey, updateText })
        : await client.appendCorrection(reference, { operationKey, updateText });
    // `created: false` is a recognized replay of the same operation key — the
    // same successful outcome, not a second update.
    return { kind: 'sent', reference: result.incident_reference };
  } catch (error) {
    const category = categoryOf(error);
    if (category === 'unauthorized') return { kind: 'needs_sign_in' };
    if (category === 'offline' || category === 'timeout') {
      return { kind: 'still_queued', reason: 'offline' };
    }
    if (category === 'not_found' || category === 'rejected') return { kind: 'failed' };
    return { kind: 'still_queued', reason: 'unavailable' };
  }
}

const inFlightReplayByScope = new Map<string, Promise<V2ReplayReport>>();

async function runReplayV2Queue(
  ownerScope: string,
  client: AgentKV2Client,
): Promise<V2ReplayReport> {
  const operations = await getReplayableV2Operations(ownerScope);
  const sent: string[] = [];
  let stillQueued = 0;
  let failed = 0;
  let needsSignIn = false;
  const allOwned = (await getV2Queue()).filter((operation) => operation.ownerScope === ownerScope);
  let needsReview = allOwned.filter((operation) => operation.version !== 2).length;
  stillQueued = needsReview;

  for (const operation of operations) {
    await markV2OperationSyncing(operation.id);
    const outcome =
      operation.operationType === 'submit_report'
        ? await replaySubmission(operation, client)
        : await replayAppend(operation, client);

    if (outcome.kind === 'sent') {
      sent.push(outcome.reference);
      // Removed only now: a canonical receipt is the single proof of delivery.
      await removeV2Operation(operation.id);
      continue;
    }
    if (outcome.kind === 'needs_sign_in') {
      needsSignIn = true;
      stillQueued += 1;
      await markV2OperationQueued(operation.id);
      continue;
    }
    if (outcome.kind === 'failed') {
      failed += 1;
      await markV2OperationFailed(operation.id);
      continue;
    }
    if (outcome.reason === 'offline') {
      stillQueued += 1;
      await markV2OperationQueued(operation.id);
      continue;
    }
    if (outcome.reason === 'needs_review') needsReview += 1;
    stillQueued += 1;
    await markV2OperationFailed(operation.id);
  }

  return { sent, stillQueued, failed, needsSignIn, needsReview };
}

/**
 * Replay everything the given resident owns and that is still replayable.
 *
 * `ownerScope` is the draft scope (`user_<uid>`), so a queue entry created by a
 * different account is left alone rather than replayed under the wrong owner.
 */
export async function replayV2Queue(
  ownerScope: string,
  client: AgentKV2Client,
): Promise<V2ReplayReport> {
  const existing = inFlightReplayByScope.get(ownerScope);
  if (existing) return existing;

  const promise = runReplayV2Queue(ownerScope, client).finally(() => {
    if (inFlightReplayByScope.get(ownerScope) === promise) {
      inFlightReplayByScope.delete(ownerScope);
    }
  });
  inFlightReplayByScope.set(ownerScope, promise);
  return promise;
}
