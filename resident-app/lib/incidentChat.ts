import type { SupabaseClient } from '@supabase/supabase-js';

export interface IncidentChatMessage {
  id: string;
  body: string;
  media_urls: string[];
  sender_role: 'resident' | 'dispatcher' | 'responder' | 'agent_k';
  sender_id: string | null;
  created_at: string;
  legacy: boolean;
}

export function createIncidentChatClient(client: Pick<SupabaseClient, 'rpc'>) {
  return {
    async list(incidentId: string): Promise<IncidentChatMessage[]> {
      const { data, error } = await client.rpc('get_incident_messages', { p_incident_id: incidentId });
      if (error) throw new Error(error.message);
      return data || [];
    },
    async send(incidentId: string, clientMessageId: string, body: string, mediaUrls: string[] = []): Promise<IncidentChatMessage> {
      if ((!body.trim() && !mediaUrls.length) || body.length > 2000) throw new Error('Enter a message of up to 2000 characters or attach a photo.');
      const { data, error } = await client.rpc('send_incident_message', {
        p_incident_id: incidentId, p_client_message_id: clientMessageId, p_body: body.trim(), p_media_urls: mediaUrls,
      });
      if (error) throw new Error(error.message);
      return data as IncidentChatMessage;
    },
  };
}
