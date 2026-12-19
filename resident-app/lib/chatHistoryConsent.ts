import AsyncStorage from '@react-native-async-storage/async-storage';

const CONSENT_KEY = '@chat_history_transcript_consent_v1';

/** Returns null when the resident has not chosen or local storage is unavailable. */
export async function loadChatHistoryConsent(): Promise<boolean | null> {
  try {
    const value = await AsyncStorage.getItem(CONSENT_KEY);
    if (value === 'true') return true;
    if (value === 'false') return false;
    return null;
  } catch (error) {
    console.warn('Could not load chat history consent:', error);
    return null;
  }
}

/** Best-effort preference storage; callers apply the choice in memory immediately. */
export async function saveChatHistoryConsent(consent: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(CONSENT_KEY, String(consent));
  } catch (error) {
    console.warn('Could not save chat history consent:', error);
  }
}
