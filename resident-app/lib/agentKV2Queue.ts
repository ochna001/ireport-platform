/**
 * Offline queue for Agent K v2 operations.
 *
 * Why this is separate from `lib/offlineQueue.ts`:
 * The existing queue stores a fully-formed Supabase `incidents` row and replays
 * it by writing to the database directly. A v2 operation cannot be represented
 * that way — it must be replayed *through the coordinator*, so it needs the
 * conversation id, report scope id, submission idempotency key, and (for an
 * append) the canonical target reference plus a durable operation key. Forcing
 * those into `QueuedIncident` would either lose them or let the client bypass
 * the coordinator and fabricate an incident, which is exactly what Phase 4
 * forbids. The v1 queue is left untouched and keeps working for v1 reports.
 *
 * Wording rules this module owns:
 *   queued  -> "Saved on this device and waiting to send"
 *   syncing -> "Sending saved report"
 *   sent    -> "Report sent"  (only after a canonical receipt)
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { SerializedV2Fact } from './agentKV2Controller';

const QUEUE_KEY = '@agent_k_v2_queue';
const QUEUE_VERSION = 2;
const MAX_RETRIES = 3;

export type V2QueuedOperationType = 'submit_report' | 'append_evidence' | 'append_correction';

export type V2QueueState = 'queued' | 'syncing' | 'failed';

export interface V2QueuedOperation {
  readonly id: string;
  readonly version: number;
  /** Always 'v2'. Recorded so a replay can never be handed to the v1 path. */
  readonly backendVersion: 'v2';
  readonly operationType: V2QueuedOperationType;
  /** Replay requires an authenticated resident session; it is never anonymous. */
  readonly requiresAuthenticatedResident: true;
  /** Owner scope of the queue entry (`user_<uid>`), so another account cannot replay it. */
  readonly ownerScope: string;

  // Report submission fields
  readonly conversationId: string | null;
  readonly reportScopeId: string | null;
  /** Preserved verbatim across every replay so no second incident is created. */
  readonly submissionIdempotencyKey: string | null;

  // Append fields
  readonly targetReference: string | null;
  readonly operationKey: string | null;
  readonly updateText: string | null;

  /** Resident facts with their original provenance; never re-derived on replay. */
  readonly facts: readonly SerializedV2Fact[];
  readonly mediaIds: readonly string[];
  readonly acceptedMediaWarning?: 'credibility' | 'non_emergency' | 'unavailable' | null;
  /** Uploaded URLs keyed by their stable media id. */
  readonly mediaUrls: Readonly<Record<string, string>>;

  readonly state: V2QueueState;
  readonly createdAt: number;
  readonly retryCount: number;
  readonly lastAttemptAt: number | null;
}

export type V2QueuedOperationInput = Omit<
  V2QueuedOperation,
  'id' | 'version' | 'state' | 'createdAt' | 'retryCount' | 'lastAttemptAt'
>;

const newId = (): string =>
  `v2op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

export async function getV2Queue(): Promise<V2QueuedOperation[]> {
  try {
    const json = await AsyncStorage.getItem(QUEUE_KEY);
    if (!json) return [];
    const parsed = JSON.parse(json) as V2QueuedOperation[];
    if (!Array.isArray(parsed)) return [];
    // Retain old entries for honest resident-visible review. Dropping a report
    // after telling the resident it was saved is worse than leaving it queued;
    // the replayability check below prevents unsafe v1 shapes from being sent.
    return parsed.filter((item) => item && typeof item.version === 'number');
  } catch (error) {
    console.error('Error reading Agent K v2 queue:', error);
    return [];
  }
}

async function writeQueue(queue: readonly V2QueuedOperation[]): Promise<void> {
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
}

let queueWriteChain: Promise<void> = Promise.resolve();

function serializeQueueMutation<T>(fn: () => Promise<T>): Promise<T> {
  const run = queueWriteChain.then(fn, fn);
  queueWriteChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Enqueue a confirmed-but-unsent operation.
 *
 * Enqueueing a submission twice with the same idempotency key is a no-op: the
 * resident confirmed one report, so the queue holds one entry for it.
 */
export async function enqueueV2Operation(
  input: V2QueuedOperationInput,
  now: number = Date.now(),
): Promise<V2QueuedOperation> {
  return serializeQueueMutation(async () => {
    const queue = await getV2Queue();

    const existing = queue.find((item) =>
      input.operationType === 'submit_report'
        ? item.operationType === 'submit_report' &&
          item.submissionIdempotencyKey === input.submissionIdempotencyKey
        : item.operationType === input.operationType &&
          item.targetReference === input.targetReference &&
          item.operationKey === input.operationKey,
    );
    if (existing) return existing;

    const operation: V2QueuedOperation = {
      ...input,
      id: newId(),
      version: QUEUE_VERSION,
      state: 'queued',
      createdAt: now,
      retryCount: 0,
      lastAttemptAt: null,
    };
    await writeQueue([...queue, operation]);
    return operation;
  });
}

export async function markV2OperationSyncing(
  id: string,
  now: number = Date.now(),
): Promise<void> {
  await serializeQueueMutation(async () => {
    const queue = await getV2Queue();
    await writeQueue(
      queue.map((item) =>
        item.id === id ? { ...item, state: 'syncing' as const, lastAttemptAt: now } : item,
      ),
    );
  });
}

/**
 * Return an operation to queued without burning a retry attempt (used for
 * transient offline, timeout, or sign-in-required replay outcomes).
 */
export async function markV2OperationQueued(id: string): Promise<void> {
  await serializeQueueMutation(async () => {
    const queue = await getV2Queue();
    await writeQueue(
      queue.map((item) =>
        item.id === id ? { ...item, state: 'queued' as const } : item,
      ),
    );
  });
}

/**
 * A failed attempt keeps the entry — and its identifiers — intact. The
 * idempotency key and operation key are never regenerated, so the next attempt
 * is a replay the server deduplicates rather than a second report.
 */
export async function markV2OperationFailed(id: string): Promise<void> {
  await serializeQueueMutation(async () => {
    const queue = await getV2Queue();
    await writeQueue(
      queue.map((item) =>
        item.id === id
          ? {
              ...item,
              state: item.retryCount + 1 >= MAX_RETRIES ? ('failed' as const) : ('queued' as const),
              retryCount: item.retryCount + 1,
            }
          : item,
      ),
    );
  });
}

/**
 * Reset failed (or partially retried) operations back to queued with retryCount 0
 * so a manual retry or connectivity recovery can replay them.
 */
export async function resetFailedV2Operations(ownerScope?: string): Promise<void> {
  await serializeQueueMutation(async () => {
    const queue = await getV2Queue();
    let changed = false;
    const next = queue.map((item) => {
      if (ownerScope !== undefined && item.ownerScope !== ownerScope) return item;
      if (item.state !== 'failed' && item.retryCount === 0) return item;
      changed = true;
      return {
        ...item,
        state: 'queued' as const,
        retryCount: 0,
      };
    });
    if (changed) {
      await writeQueue(next);
    }
  });
}

/**
 * Reassign any guest-owned queued operations to a newly established resident
 * ownerScope so queued guest reports are not orphaned after sign-in.
 */
export async function adoptGuestV2Operations(newOwnerScope: string): Promise<number> {
  const trimmedScope = newOwnerScope?.trim();
  if (!trimmedScope || trimmedScope === 'guest') return 0;
  return serializeQueueMutation(async () => {
    const queue = await getV2Queue();
    let adopted = 0;
    const next = queue.map((item) => {
      if (item.ownerScope !== 'guest') return item;
      adopted += 1;
      return {
        ...item,
        ownerScope: trimmedScope,
      };
    });
    if (adopted > 0) {
      await writeQueue(next);
    }
    return adopted;
  });
}

/** Called only after a canonical receipt. Until then the entry stays queued. */
export async function removeV2Operation(id: string): Promise<void> {
  await serializeQueueMutation(async () => {
    const queue = await getV2Queue();
    await writeQueue(queue.filter((item) => item.id !== id));
  });
}

export async function clearV2Queue(): Promise<void> {
  await serializeQueueMutation(async () => {
    await AsyncStorage.removeItem(QUEUE_KEY);
  });
}

export function isV2OperationReplayable(operation: V2QueuedOperation): boolean {
  if (operation.version !== QUEUE_VERSION) return false;
  if (operation.state === 'failed') return false;
  if (operation.retryCount >= MAX_RETRIES) return false;
  if (operation.operationType === 'submit_report') {
    return Boolean(operation.submissionIdempotencyKey);
  }
  return Boolean(operation.targetReference && operation.operationKey);
}

/**
 * Operations the resident owns and that may be replayed now.
 * Entries belonging to another account are ignored, not replayed.
 */
export async function getReplayableV2Operations(
  ownerScope: string,
): Promise<V2QueuedOperation[]> {
  const queue = await getV2Queue();
  return queue.filter(
    (item) => item.ownerScope === ownerScope && isV2OperationReplayable(item),
  );
}

/**
 * Whether a v2 submission can be replayed after the API restarted and lost its
 * in-memory conversation.
 *
 * Deterministic reconstruction needs the confirmed facts and the original
 * idempotency key. When both are present the client can create a fresh
 * conversation, replay the facts, and confirm with the SAME key — the server's
 * unique index then guarantees one incident. When they are not present, the
 * entry stays queued and the resident sees a recoverable message; the client
 * never claims a submission it cannot prove.
 */
export function canReconstructV2Submission(operation: V2QueuedOperation): boolean {
  if (operation.operationType !== 'submit_report') return false;
  if (operation.version !== QUEUE_VERSION) return false;
  if (!operation.submissionIdempotencyKey) return false;
  if (!operation.reportScopeId) return false;
  if (!Array.isArray(operation.facts)) return false;
  if (!operation.facts.every((fact) => (
    typeof fact?.key === 'string' &&
    typeof fact.value === 'string' &&
    typeof fact.source_type === 'string' &&
    typeof fact.source_id === 'string' &&
    (fact.confirmation_state === 'resident_reported' ||
      fact.confirmation_state === 'resident_confirmed')
  ))) return false;
  const required = new Set(['latitude', 'longitude', 'location_address', 'description']);
  if (![...required].every((key) => operation.facts.some((fact) => fact.key === key && fact.value.trim() !== ''))) {
    return false;
  }
  if (!operation.mediaUrls || typeof operation.mediaUrls !== 'object') return false;
  return operation.mediaIds.every((mediaId) => typeof operation.mediaUrls[mediaId] === 'string' && operation.mediaUrls[mediaId].trim() !== '');
}
