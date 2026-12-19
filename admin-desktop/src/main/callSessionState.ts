export type CallSessionStatus = 'initiated' | 'ringing' | 'active' | 'ended' | 'cancelled' | 'failed';

export interface CallSessionState {
  id: string;
  status: string;
  receiver_user_id?: string | null;
  metadata?: Record<string, unknown> | null;
  started_at?: string | null;
  ended_at?: string | null;
}

export interface CallSessionTransition {
  noOp: boolean;
  updates: {
    status?: CallSessionStatus;
    updated_at?: string;
    receiver_user_id?: string;
    metadata?: Record<string, unknown>;
    started_at?: string;
    ended_at?: string;
  };
}

const transitions: Record<CallSessionStatus, readonly CallSessionStatus[]> = {
  initiated: ['ringing', 'active', 'cancelled', 'failed'],
  ringing: ['active', 'cancelled', 'failed'],
  active: ['ended', 'failed'],
  ended: [],
  cancelled: [],
  failed: [],
};

function identity(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Legacy PIN claims used metadata because their generated renderer ID had no Auth row. */
export function getCallSessionOwner(session: CallSessionState): string | null {
  return identity(session.receiver_user_id) || identity(session.metadata?.dispatcher_id);
}

/** actorId must come from the authenticated main-process session, never the renderer. */
export function prepareCallSessionTransition(
  session: CallSessionState,
  nextStatus: string,
  actorId: string,
  now = new Date().toISOString(),
): CallSessionTransition {
  const actor = identity(actorId);
  if (!actor) throw new Error('Sign in as a dispatcher before changing a call.');
  const owner = getCallSessionOwner(session);
  if (owner && owner !== actor) throw new Error('This call is assigned to another dispatcher.');
  if (!Object.prototype.hasOwnProperty.call(transitions, nextStatus)) throw new Error('Invalid call status.');
  if (!Object.prototype.hasOwnProperty.call(transitions, session.status)) throw new Error('The current call status is invalid.');

  const current = session.status as CallSessionStatus;
  const next = nextStatus as CallSessionStatus;
  if (current === next) {
    if (current === 'active' && !owner) throw new Error('This active call has no assigned dispatcher.');
    return { noOp: true, updates: {} };
  }
  if (!transitions[current].includes(next)) {
    throw new Error(`Cannot change a ${current} call to ${next}.`);
  }
  if (current === 'active' && !owner) throw new Error('This active call has no assigned dispatcher.');

  const updates: CallSessionTransition['updates'] = { status: next, updated_at: now };
  if (next === 'active') {
    updates.receiver_user_id = actor;
    updates.metadata = { ...session.metadata, dispatcher_id: actor, claimed_at: now };
    // Older rows default started_at to creation time. Acceptance starts the call duration.
    updates.started_at = now;
  }
  if (next === 'ended' || next === 'cancelled' || next === 'failed') updates.ended_at = now;
  return { noOp: false, updates };
}

/** Check before claiming; the caller still needs an atomic/serialized write boundary. */
export function assertDispatcherAvailable(
  sessions: readonly CallSessionState[],
  actorId: string,
  targetSessionId?: string,
): void {
  const actor = identity(actorId);
  if (!actor) throw new Error('Sign in as a dispatcher before answering a call.');
  if (sessions.some(session => session.id !== targetSessionId && session.status === 'active' && getCallSessionOwner(session) === actor)) {
    throw new Error('Finish your current call before answering another call.');
  }
}
