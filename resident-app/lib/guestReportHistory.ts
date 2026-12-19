import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = '@guest_report_history';
export interface GuestReportHistoryItem {
  referenceId: string;
  incidentReference?: string;
  submittedAt: string;
  incidentType?: string;
  status?: string;
}

export async function saveGuestReportHistory(item: GuestReportHistoryItem): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const existing = raw ? (JSON.parse(raw) as GuestReportHistoryItem[]) : [];
    const next = [item, ...existing.filter((entry) => entry.referenceId !== item.referenceId)].slice(0, 20);
    await AsyncStorage.setItem(KEY, JSON.stringify(next));
  } catch (error) {
    console.warn('Could not save guest report history:', error);
  }
}

export async function loadGuestReportHistory(): Promise<GuestReportHistoryItem[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}
