import type Database from 'better-sqlite3';
import type { IncidentChatMessage, IncidentChatRequest, SendIncidentChatRequest } from '../shared/incidentChat';

export class IncidentChatStore {
  constructor(private db: Pick<Database.Database, 'exec' | 'prepare'>) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS incident_chat_cache (
        actor_id TEXT NOT NULL, incident_id TEXT NOT NULL, messages TEXT NOT NULL,
        PRIMARY KEY(actor_id,incident_id)
      );
      CREATE TABLE IF NOT EXISTS incident_chat_outbox (
        actor_id TEXT NOT NULL,incident_id TEXT NOT NULL,client_id TEXT NOT NULL,
        payload TEXT NOT NULL,created_at TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'queued_locally',
        last_error TEXT,PRIMARY KEY(actor_id,incident_id,client_id)
      );
    `);
  }

  queue(request: SendIncidentChatRequest): IncidentChatMessage {
    const body = String(request.body || '').trim();
    if ((!body && !request.mediaUrls?.length) || body.length > 2000) throw new Error('Enter a message of up to 2000 characters.');
    const payload = JSON.stringify({ incidentId: request.incidentId, actorId: request.actorId,
      clientMessageId: request.clientMessageId, body, mediaUrls: request.mediaUrls || [] });
    const existing = this.db.prepare('SELECT payload FROM incident_chat_outbox WHERE actor_id=? AND incident_id=? AND client_id=?')
      .get(request.actorId, request.incidentId, request.clientMessageId) as { payload: string } | undefined;
    if (existing && existing.payload !== payload) throw new Error('This message identifier is already used for different content.');
    this.db.prepare(`INSERT INTO incident_chat_outbox(actor_id,incident_id,client_id,payload,created_at) VALUES(?,?,?,?,?)
      ON CONFLICT(actor_id,incident_id,client_id) DO UPDATE SET state='queued_locally',last_error=NULL`)
      .run(request.actorId, request.incidentId, request.clientMessageId, payload, new Date().toISOString());
    return this.pending(request).find(item => item.id === `local:${request.clientMessageId}`)!;
  }

  pending(request: IncidentChatRequest): IncidentChatMessage[] {
    const rows = this.db.prepare('SELECT * FROM incident_chat_outbox WHERE actor_id=? AND incident_id=? ORDER BY created_at,client_id')
      .all(request.actorId, request.incidentId) as Array<{ payload: string; created_at: string; state: 'queued_locally' | 'failed' }>;
    return rows.map(row => {
      const payload = JSON.parse(row.payload) as SendIncidentChatRequest;
      return { id: `local:${payload.clientMessageId}`, body: payload.body, media_urls: payload.mediaUrls || [],
        sender_id: payload.actorId, sender_role: 'dispatcher', created_at: row.created_at, legacy: false,
        delivery_state: row.state, client_message_id: payload.clientMessageId };
    });
  }

  cache(request: IncidentChatRequest, messages: IncidentChatMessage[]) {
    this.db.prepare('INSERT INTO incident_chat_cache(actor_id,incident_id,messages) VALUES(?,?,?) ON CONFLICT(actor_id,incident_id) DO UPDATE SET messages=excluded.messages')
      .run(request.actorId, request.incidentId, JSON.stringify(messages));
  }

  list(request: IncidentChatRequest): IncidentChatMessage[] {
    const cache = this.db.prepare('SELECT messages FROM incident_chat_cache WHERE actor_id=? AND incident_id=?')
      .get(request.actorId, request.incidentId) as { messages: string } | undefined;
    const messages: IncidentChatMessage[] = cache ? JSON.parse(cache.messages) : [];
    const acknowledged = new Set(messages.filter(item => item.sender_role === 'dispatcher').map(item => item.client_message_id));
    return [...messages, ...this.pending(request).filter(item => !acknowledged.has(item.client_message_id))]
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  }

  async flush(actorId: string, send: (request: SendIncidentChatRequest) => Promise<IncidentChatMessage>) {
    const rows = this.db.prepare("SELECT payload FROM incident_chat_outbox WHERE actor_id=? AND state='queued_locally' ORDER BY created_at,client_id")
      .all(actorId) as Array<{ payload: string }>;
    for (const row of rows) {
      const request = JSON.parse(row.payload) as SendIncidentChatRequest;
      try {
        const message = await send(request);
        const history = this.list(request).filter(item => item.id !== `local:${request.clientMessageId}` && item.id !== message.id && !item.delivery_state);
        this.cache(request, [...history, message]);
        this.db.prepare('DELETE FROM incident_chat_outbox WHERE actor_id=? AND incident_id=? AND client_id=?')
          .run(actorId, request.incidentId, request.clientMessageId);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        const transient = /fetch|network|offline|timeout|timed out|ECONN|ENOTFOUND|socket|503|504|original dispatcher/i.test(detail);
        this.db.prepare('UPDATE incident_chat_outbox SET state=?,last_error=? WHERE actor_id=? AND incident_id=? AND client_id=?')
          .run(transient ? 'queued_locally' : 'failed', detail, actorId, request.incidentId, request.clientMessageId);
        // Retry network failures on the next sync rather than issuing every
        // queued message against an unavailable connection.
        if (transient) break;
      }
    }
  }

  failure(request: SendIncidentChatRequest): string | undefined {
    const row = this.db.prepare("SELECT last_error FROM incident_chat_outbox WHERE actor_id=? AND incident_id=? AND client_id=? AND state='failed'")
      .get(request.actorId, request.incidentId, request.clientMessageId) as { last_error: string } | undefined;
    return row?.last_error;
  }

  discardCache(request: IncidentChatRequest) {
    this.db.prepare('DELETE FROM incident_chat_cache WHERE actor_id=? AND incident_id=?').run(request.actorId, request.incidentId);
  }
}
