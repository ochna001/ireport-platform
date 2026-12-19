// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { IncidentChatStore } from '../../main/incidentChatStore';

// Node's SQLite uses the same prepared-statement operations as the Electron
// database and avoids loading Electron's native binary into the test runner.
const { DatabaseSync } = require('node:sqlite');
const request = { incidentId: 'incident-a', actorId: 'dispatcher-a', clientMessageId: 'stable-id', body: 'Please confirm the landmark.' };
const delivered = { id: 'chat:server-id', body: request.body, media_urls: [], sender_role: 'dispatcher' as const,
  sender_id: request.actorId, created_at: '2026-10-17T04:00:00Z', legacy: false, client_message_id: request.clientMessageId };

describe('durable incident chat outbox', () => {
  it('preserves a queued message through reload and retries with its original key', async () => {
    const db = new DatabaseSync(':memory:');
    const store = new IncidentChatStore(db);
    expect(store.queue(request).delivery_state).toBe('queued_locally');
    await store.flush(request.actorId, vi.fn().mockRejectedValue(new Error('Network unavailable')));
    const reloaded = new IncidentChatStore(db);
    expect(reloaded.list(request)[0].client_message_id).toBe('stable-id');
    const send = vi.fn().mockResolvedValue(delivered);
    await reloaded.flush(request.actorId, send);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ clientMessageId: 'stable-id' }));
    expect(reloaded.list(request)).toEqual([delivered]);
    expect(reloaded.pending(request)).toEqual([]);
    db.close();
  });

  it('keeps caches and queued messages isolated by incident and dispatcher', () => {
    const db = new DatabaseSync(':memory:');
    const store = new IncidentChatStore(db);
    store.queue(request); store.cache(request, [delivered]);
    expect(store.list({ ...request, incidentId: 'incident-b' })).toEqual([]);
    expect(store.list({ ...request, actorId: 'dispatcher-b' })).toEqual([]);
    db.close();
  });

  it('retains permanent denials as failed and does not keep auto-sending them', async () => {
    const db = new DatabaseSync(':memory:');
    const store = new IncidentChatStore(db); store.queue(request);
    const send = vi.fn().mockRejectedValue(new Error('Conversation is not available to this account'));
    await store.flush(request.actorId, send); await store.flush(request.actorId, send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(store.list(request)[0].delivery_state).toBe('failed');
    expect(store.failure(request)).toContain('not available');
    db.close();
  });

  it('rejects changing the contents of a queued idempotency key', () => {
    const db = new DatabaseSync(':memory:');
    const store = new IncidentChatStore(db); store.queue(request);
    expect(() => store.queue({ ...request, body: 'Different message' })).toThrow('different content');
    expect(store.list(request)[0].body).toBe(request.body);
    db.close();
  });
});
