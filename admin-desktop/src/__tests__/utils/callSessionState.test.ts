import { describe, expect, it } from 'vitest';
import {
  assertDispatcherAvailable,
  getCallSessionOwner,
  prepareCallSessionTransition,
  type CallSessionState,
} from '../../main/callSessionState';

const now = '2026-10-28T03:00:00.000Z';
const waiting: CallSessionState = { id: 'call-a', status: 'ringing', receiver_user_id: null, metadata: { reporter_name: 'Caller A' } };
const active: CallSessionState = { ...waiting, status: 'active', receiver_user_id: 'dispatcher-a', started_at: '2026-10-28T02:59:00.000Z' };

describe('call ownership', () => {
  it('uses the canonical receiver before legacy metadata', () => {
    expect(getCallSessionOwner({ ...active, metadata: { dispatcher_id: 'old-renderer-id' } })).toBe('dispatcher-a');
  });

  it('recognizes a legacy PIN claim stored only in metadata', () => {
    const pinCall = { ...active, receiver_user_id: null, metadata: { dispatcher_id: 'pin-a', dispatcher_role: 'Admin PIN' } };
    expect(getCallSessionOwner(pinCall)).toBe('pin-a');
    expect(() => prepareCallSessionTransition(pinCall, 'ended', 'dispatcher-b', now)).toThrow('another dispatcher');
    expect(prepareCallSessionTransition(pinCall, 'ended', 'pin-a', now).updates.ended_at).toBe(now);
  });

  it('does not treat blank or non-string metadata as an owner', () => {
    expect(getCallSessionOwner({ ...waiting, receiver_user_id: ' ', metadata: { dispatcher_id: true } })).toBeNull();
  });

  it('requires a trusted nonblank actor, including for terminal no-ops', () => {
    expect(() => prepareCallSessionTransition(waiting, 'active', '', now)).toThrow('Sign in');
    expect(() => prepareCallSessionTransition({ ...waiting, status: 'ended' }, 'ended', ' ', now)).toThrow('Sign in');
  });
});

describe('call lifecycle', () => {
  it('claims a waiting call with canonical identity and retains caller metadata', () => {
    const result = prepareCallSessionTransition({ ...waiting, started_at: 'old-created-at' }, 'active', ' dispatcher-a ', now);
    expect(result).toEqual({
      noOp: false,
      updates: {
        status: 'active', updated_at: now, receiver_user_id: 'dispatcher-a', started_at: now,
        metadata: { reporter_name: 'Caller A', dispatcher_id: 'dispatcher-a', claimed_at: now },
      },
    });
    expect(waiting.receiver_user_id).toBeNull();
  });

  it('allows the owner to repeat acceptance without resetting the start time', () => {
    expect(prepareCallSessionTransition(active, 'active', 'dispatcher-a', now)).toEqual({ noOp: true, updates: {} });
  });

  it('prevents another dispatcher from claiming or ending a claimed call', () => {
    for (const status of ['active', 'ended', 'failed']) {
      expect(() => prepareCallSessionTransition(active, status, 'dispatcher-b', now)).toThrow('another dispatcher');
    }
  });

  it('ends an answered call without rewriting the claim or start time', () => {
    expect(prepareCallSessionTransition(active, 'ended', 'dispatcher-a', now)).toEqual({
      noOp: false, updates: { status: 'ended', updated_at: now, ended_at: now },
    });
  });

  it('cancels a waiting call instead of pretending a conversation ended', () => {
    expect(prepareCallSessionTransition(waiting, 'cancelled', 'dispatcher-a', now).updates.ended_at).toBe(now);
    expect(() => prepareCallSessionTransition(waiting, 'ended', 'dispatcher-a', now)).toThrow('Cannot change');
  });

  it.each(['ended', 'cancelled', 'failed'])('does not reopen a %s call', status => {
    expect(() => prepareCallSessionTransition({ ...active, status }, 'active', 'dispatcher-a', now)).toThrow('Cannot change');
    expect(() => prepareCallSessionTransition({ ...active, status }, 'ringing', 'dispatcher-a', now)).toThrow('Cannot change');
    expect(prepareCallSessionTransition({ ...active, status }, status, 'dispatcher-a', now).noOp).toBe(true);
  });

  it('does not move an active call back to waiting or cancellation', () => {
    for (const status of ['initiated', 'ringing', 'cancelled']) {
      expect(() => prepareCallSessionTransition(active, status, 'dispatcher-a', now)).toThrow('Cannot change');
    }
  });

  it('rejects invalid statuses and unowned active calls instead of silently claiming them', () => {
    expect(() => prepareCallSessionTransition(waiting, 'unknown', 'dispatcher-a', now)).toThrow('Invalid call status');
    expect(() => prepareCallSessionTransition({ ...waiting, status: 'broken' }, 'active', 'dispatcher-a', now)).toThrow('current call status');
    expect(() => prepareCallSessionTransition({ ...waiting, status: 'active' }, 'active', 'dispatcher-a', now)).toThrow('no assigned dispatcher');
    expect(() => prepareCallSessionTransition({ ...waiting, status: 'active' }, 'ended', 'dispatcher-a', now)).toThrow('no assigned dispatcher');
  });
});

describe('one active call per dispatcher', () => {
  it('blocks a second call, including metadata-only PIN ownership', () => {
    expect(() => assertDispatcherAvailable([active], 'dispatcher-a', 'call-b')).toThrow('Finish your current call');
    expect(() => assertDispatcherAvailable([{ ...active, receiver_user_id: null, metadata: { dispatcher_id: 'dispatcher-a' } }], 'dispatcher-a', 'call-b')).toThrow('Finish your current call');
  });

  it('permits retries on the same call and calls owned by other dispatchers', () => {
    expect(() => assertDispatcherAvailable([active], 'dispatcher-a', 'call-a')).not.toThrow();
    expect(() => assertDispatcherAvailable([active], 'dispatcher-b', 'call-b')).not.toThrow();
    expect(() => assertDispatcherAvailable([{ ...active, status: 'ended' }], 'dispatcher-a', 'call-b')).not.toThrow();
  });
});
