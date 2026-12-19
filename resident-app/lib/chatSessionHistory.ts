import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ChatMessageData } from '../components/chat/ChatMessage';

const HISTORY_KEY_PREFIX = '@chat_session_history:';
const MAX_SESSIONS = 20;
const MAX_MESSAGES_PER_SESSION = 100;

export interface ArchivedChatSession {
  id: string;
  reportId: string;
  incidentReference?: string;
  title: string;
  incidentType: string;
  status: string;
  createdAt: number;
  completedAt: number;
  messages: ChatMessageData[];
  conversationHistory: { role: string; content: string }[];
}

const historyKey = (scope: string) => `${HISTORY_KEY_PREFIX}${scope}`;

function compactMessages(messages: ChatMessageData[]): ChatMessageData[] {
  return messages
    .filter((message) => message.type !== 'progress')
    .slice(-MAX_MESSAGES_PER_SESSION)
    .map((message) => ({
      ...message,
      imageUri: undefined,
      imageUris: undefined,
      guestInfo: undefined,
    }));
}

export async function loadChatSessionHistory(scope = 'guest'): Promise<ArchivedChatSession[]> {
  try {
    const raw = await AsyncStorage.getItem(historyKey(scope));
    if (!raw) return [];
    const sessions = JSON.parse(raw) as ArchivedChatSession[];
    return Array.isArray(sessions)
      ? sessions.sort((a, b) => b.completedAt - a.completedAt)
      : [];
  } catch (error) {
    console.warn('Could not load chat session history:', error);
    return [];
  }
}

export async function saveCompletedChatSession(
  scope: string,
  session: Omit<ArchivedChatSession, 'id'>,
  transcriptConsent = false,
): Promise<void> {
  if (!transcriptConsent) return;
  try {
    const existing = await loadChatSessionHistory(scope);
    const next: ArchivedChatSession[] = [
      {
        ...session,
        id: `chat_${session.reportId}`,
        messages: compactMessages(session.messages),
      },
      ...existing.filter((item) => item.reportId !== session.reportId),
    ].slice(0, MAX_SESSIONS);
    await AsyncStorage.setItem(historyKey(scope), JSON.stringify(next));
  } catch (error) {
    console.warn('Could not save completed chat session:', error);
  }
}
