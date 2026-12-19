import type { ChatMessageData } from '../components/chat/ChatMessage';
import { AgentKV2Error, type AgentKV2Client, type ResidentIncidentConversationMessage } from './agentKV2Client';

/** Upload a v1 transcript only after report acceptance and explicit consent. */
export async function uploadAcceptedV1Transcript(
  client: Pick<AgentKV2Client, 'uploadResidentIncidentConversation'>,
  incidentId: string,
  chatMessages: readonly ChatMessageData[],
  consent: boolean,
): Promise<void> {
  if (!consent) return;

  try {
    const messages: ResidentIncidentConversationMessage[] = chatMessages
      .filter((message) =>
        Boolean(message.text.trim())
        && message.type !== 'error'
        && message.type !== 'progress'
        && message.type !== 'separator',
      )
      .map((message) => ({
        message_id: message.id,
        role: message.role === 'user' ? 'resident' : 'assistant',
        content: message.text,
        created_at: new Date(message.timestamp ?? Date.now()).toISOString(),
      }));

    if (messages.length === 0) return;
    await client.uploadResidentIncidentConversation(incidentId, messages);
  } catch (error) {
    const category = error instanceof AgentKV2Error ? error.category : 'unknown';
    console.warn('Could not save consented incident conversation:', category);
  }
}
