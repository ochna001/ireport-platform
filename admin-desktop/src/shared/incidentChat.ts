export interface IncidentChatMessage {
  id: string;
  body: string;
  media_urls: string[];
  photo_provenance_by_url?: Record<string, {
    photo_source: string;
    captured_at?: string | null;
    gallery_upload_reason?: string | null;
  }>;
  sender_role: 'resident' | 'dispatcher' | 'responder' | 'agent_k';
  sender_id: string | null;
  created_at: string;
  legacy: boolean;
  client_message_id?: string | null;
  delivery_state?: 'queued_locally' | 'failed';
}

export interface IncidentChatRequest {
  incidentId: string;
  actorId: string;
}

export interface SendIncidentChatRequest extends IncidentChatRequest {
  clientMessageId: string;
  body: string;
  mediaUrls?: string[];
}

export interface TeamChatMessage {
 client_message_id?: string; delivery_state?: "queued_locally" | "failed";
 id: string; incident_id: string; sender_id: string | null; sender_name: string;
 sender_role: string; station_name: string | null; was_lead: boolean; body: string; created_at: string;
}
