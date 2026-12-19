import { fireEvent, render, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import IncidentConversation from '../../../app/incident-conversation';
import { reviewIncidentAttachments } from '../../../lib/reviewIncidentAttachments';

const mockSend = jest.fn();
const mockUrl = 'https://example.test/storage/v1/object/public/incident-media/followup.jpg';
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ incidentId: 'incident-1' }),
  useRouter: () => ({ back: jest.fn() }),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'followup-test-id' }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
  launchCameraAsync: jest.fn(),
}));
jest.mock('../../../contexts/LanguageProvider', () => ({ useLanguage: () => ({ language: 'en' }) }));
jest.mock('../../../lib/imageCompression', () => ({ compressImageForUpload: async (uri: string) => ({ uri }) }));
jest.mock('../../../lib/incidentChat', () => ({
  createIncidentChatClient: () => ({ list: async () => [], send: (...args: unknown[]) => mockSend(...args) }),
}));
jest.mock('../../../lib/reviewIncidentAttachments', () => ({ reviewIncidentAttachments: jest.fn() }));
jest.mock('../../../lib/agentKV2Runtime', () => ({
  getAgentKV2Client: () => ({
    getIncidentAssessment: async () => null,
    refreshIncident: async () => undefined,
  }),
}));
jest.mock('../../../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel };
  return {
    isSupabaseConfigured: true,
    supabase: {
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { status: 'pending' } }) }) }) }),
      rpc: async () => ({}),
      channel: () => channel,
      removeChannel: jest.fn(),
      auth: { getSession: async () => ({ data: { session: { user: { id: 'resident' } } } }) },
      storage: { from: () => ({
        upload: async () => ({ error: null }),
        getPublicUrl: () => ({ data: { publicUrl: mockUrl } }),
      }) },
    },
  };
});

afterEach(() => jest.restoreAllMocks());

it('captures a live photo, retains it after a failed review, and sends its provenance on retry', async () => {
  jest.mocked(ImagePicker.launchCameraAsync).mockResolvedValue({
    canceled: false, assets: [{ uri: 'file:///follow-up.jpg', width: 100, height: 100,
      exif: { DateTimeOriginal: '2026:11:28 10:00:00' } }],
  });
  jest.spyOn(global, 'fetch').mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(2) } as Response);
  jest.mocked(reviewIncidentAttachments)
    .mockRejectedValueOnce(new Error('Could not save the photo source.'))
    .mockResolvedValueOnce(true);
  mockSend.mockResolvedValue({ id: 'chat:1', body: '', media_urls: [mockUrl],
    created_at: '2026-11-28T02:10:00Z', sender_role: 'resident' });
  const screen = render(<IncidentConversation />);
  await screen.findByText(/No messages yet/);
  expect(screen.queryByRole('button', { name: /gallery/i })).toBeNull();
  fireEvent.press(screen.getByRole('button', { name: 'Take live photo' }));
  await screen.findByRole('button', { name: 'Remove photo' });
  expect(ImagePicker.launchCameraAsync).toHaveBeenCalledWith(expect.objectContaining({ exif: true }));
  fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  await screen.findByText(/Could not save the photo source/);
  expect(mockSend).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
  fireEvent.press(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(mockSend).toHaveBeenCalledWith('incident-1', expect.any(String), '', [mockUrl]));
  expect(reviewIncidentAttachments).toHaveBeenLastCalledWith('incident-1', [mockUrl], false, {
    [mockUrl]: { photoSource: 'live_capture', capturedAt: expect.any(String) },
  });
});
