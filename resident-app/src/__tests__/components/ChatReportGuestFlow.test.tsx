/**
 * Real component test (RNTL + jest-expo) for the guest onboarding flow.
 *
 * Modified to match the new AI-driven conversational flow where:
 * 1. The original emergency is classified immediately (calls mockClassify).
 * 2. The bot renders the card and asks if they want to submit.
 * 3. The guest taps "Submit now" -> the bot asks for contact details.
 * 4. Guest provides Name, Age, Phone -> report moves to final confirmation/submit.
 */
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import { clearDraft, loadDraft, saveDraft } from '../../../lib/chatDraft';

// ── Mocks for external dependencies ──────────────────────────────────
jest.mock('../../../contexts/LanguageProvider', () => ({ useLanguage: () => ({ language: 'en' }) }));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

jest.mock('../../../contexts/AuthProvider', () => ({
  useAuth: () => ({
    session: null,          // guest
    isAnonymous: false,
    isGuestMode: true,
    signInAnonymously: jest.fn().mockResolvedValue(undefined),
  }),
}));

jest.mock('../../../contexts/LocationProvider', () => ({
  useLocation: () => ({
    location: { coords: { latitude: 14.11, longitude: 122.95 } },
    permissionDenied: false,
    refreshLocation: jest.fn(),
  }),
}));

jest.mock('../../../lib/chatClassifier', () => ({ classifyChatInput: jest.fn() }));
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
  launchCameraAsync: jest.fn(),
}));
jest.mock('../../../lib/imageCompression', () => ({
  compressImageForUpload: async (uri: string) => ({ uri }),
}));

jest.mock('../../../lib/geocoding', () => ({
  reverseGeocodeWithOSM: jest.fn().mockResolvedValue({ formattedAddress: 'Daet, Camarines Norte' }),
  formatPhilippineAddress: (x: any) => (typeof x === 'string' ? x : 'Daet, Camarines Norte'),
}));

jest.mock('../../../lib/offlineQueue', () => ({
  addToQueue: jest.fn().mockResolvedValue(undefined),
  isOnline: jest.fn().mockResolvedValue(true),
}));

jest.mock('../../../lib/supabase', () => ({
  supabase: {
    auth: { getSession: jest.fn().mockResolvedValue({ data: { session: null } }) },
    from: jest.fn().mockReturnValue({
      insert: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          single: jest.fn().mockResolvedValue({ data: { id: 'test-uuid-value' }, error: null }),
        }),
      }),
    }),
  },
}));

import ChatReportScreen from '../../../app/(tabs)/chat-report';
import { classifyChatInput } from '../../../lib/chatClassifier';

const mockClassify = classifyChatInput as jest.Mock;

const REPORT = 'may sunog sa bahay namin tulong';

beforeEach(() => {
  mockClassify.mockReset();
  mockClassify.mockResolvedValue({
    status: 'ok',
    recommended_agency: 'bfp',
    severity: 4,
    incident_type: 'fire',
    summary: 'House fire reported.',
    suggested_description: REPORT,
    is_emergency: true,
    source: 'vlm',
  });
});

describe('chat-report guest onboarding flow', () => {
  it('saves a live photo with its capture timestamp before the first message and restores it', async () => {
    await clearDraft('guest');
    const uri = 'file:///audit-live.jpg';
    jest.mocked(ImagePicker.launchCameraAsync).mockResolvedValue({
      canceled: false, assets: [{ uri, width: 100, height: 100 }],
    });
    const screen = render(<ChatReportScreen />);
    fireEvent.press(await screen.findByRole('button', { name: 'Take live photo' }));
    await screen.findByRole('button', { name: 'Remove photo 1' });
    await waitFor(async () => expect(await loadDraft('guest')).toMatchObject({
      pendingImages: [uri],
      photoProvenanceByUri: { [uri]: { photoSource: 'live_capture', capturedAt: expect.any(String) } },
    }), { timeout: 3000 });
    screen.unmount();

    const restored = render(<ChatReportScreen />);
    expect(await restored.findByRole('button', { name: 'Remove photo 1' })).toBeTruthy();
    restored.unmount();
    await clearDraft('guest');
  });

  it('shows concise guidance instead of an internal intake checklist', async () => {
    const screen = render(<ChatReportScreen />);

    expect(await screen.findByText(/I'll help you report this step by step/i)).toBeTruthy();
    expect(screen.queryByTestId('guided-intake-checklist')).toBeNull();
    expect(screen.queryByText('Photo attached')).toBeNull();
    expect(screen.queryByText('What is happening?')).toBeNull();
    expect(screen.queryByText('Anyone hurt or trapped?')).toBeNull();
    expect(screen.queryByText('Vehicle fire')).toBeNull();
    expect(screen.queryByText('Fallen tree')).toBeNull();
    expect(screen.queryByText('Flood')).toBeNull();
  });

  it('asks for incident details before showing report actions and mirrors Filipino', async () => {
    mockClassify.mockResolvedValue({
      status: 'ok',
      recommended_agency: 'pnp',
      severity: 3,
      incident_type: 'accident',
      summary: 'Hit and run report.',
      suggested_description: 'May hit and run po.',
      is_emergency: true,
      source: 'vlm',
    });
    const screen = render(<ChatReportScreen />);

    fireEvent.changeText(screen.getByTestId('chat-input-field'), 'May ireport po ako');
    fireEvent.press(screen.getByTestId('chat-send-button'));
    await screen.findByText(/Ano ang nangyari at saan ito nangyayari/i);
    expect(mockClassify).not.toHaveBeenCalled();

    fireEvent.changeText(screen.getByTestId('chat-input-field'), 'May hit and run po, sino ang dapat reportan?');
    fireEvent.press(screen.getByTestId('chat-send-button'));
    await screen.findByText(/Tutulungan kitang ipadala ito sa Philippine National Police/i);
    expect(screen.queryByText('Ipadala ngayon')).toBeNull();

    fireEvent.changeText(screen.getByTestId('chat-input-field'), 'Sa Bagasbas Road po nangyari at walang nasaktan.');
    fireEvent.press(screen.getByTestId('chat-send-button'));
    await screen.findByText(/Idinagdag ko iyon sa report/i);
    expect(await screen.findByText('Review & send')).toBeTruthy();
    expect(screen.getByText('Send report')).toBeTruthy();

    // The literal reference uses the composer, rather than three legacy
    // quick-reply buttons, for adding details or cancelling a draft.
    fireEvent.changeText(screen.getByTestId('chat-input-field'), 'Magdagdag pa ng detalye');
    fireEvent.press(screen.getByTestId('chat-send-button'));
    await screen.findByText(/Idinagdag ko iyon sa report|Ano pa ang gusto mong idagdag/i);

    fireEvent.changeText(screen.getByTestId('chat-input-field'), 'Kanselahin');
    fireEvent.press(screen.getByTestId('chat-send-button'));
    await screen.findByText(/Report cancelled/i);
  });

  it('renders the resident report turn only once', async () => {
    const screen = render(<ChatReportScreen />);

    fireEvent.changeText(screen.getByTestId('chat-input-field'), REPORT);
    fireEvent.press(screen.getByTestId('chat-send-button'));

    await waitFor(() => expect(mockClassify).toHaveBeenCalled());
    expect(screen.getAllByText(REPORT)).toHaveLength(1);
  });

  it('classifies first, then asks for contact details upon submit, then accepts valid inputs', async () => {
    const { getByTestId, findByText } = render(<ChatReportScreen />);

    // 1. Guest sends an emergency report -> must classify immediately
    fireEvent.changeText(getByTestId('chat-input-field'), REPORT);
    fireEvent.press(getByTestId('chat-send-button'));

    // Verify classification was called
    await waitFor(() => expect(mockClassify).toHaveBeenCalled());
    expect(mockClassify).toHaveBeenCalledWith(expect.objectContaining({ text: REPORT }));

    // Bot shows calm classification copy without exposing routing metadata
    await findByText(/Naitala ko na ang mga detalye/i);
    await findByText('Review & send');

    // 2. Press the literal review-card action -> bot asks for contact details
    fireEvent.press(getByTestId('report-acknowledgment'));
    fireEvent.press(getByTestId('guided-send-report'));
    fireEvent.changeText(getByTestId('guest-name-input'), 'Juan Dela Cruz');
    fireEvent.changeText(getByTestId('guest-age-input'), '34');
    fireEvent.changeText(getByTestId('guest-phone-input'), '09171234567');
    fireEvent.press(getByTestId('guest-continue-button'));

    // 3. The form moves to the literal final review state.
    await findByText(/Handa nang ipadala ang report mo/i);
    expect(getByTestId('guided-send-report')).toBeTruthy();
  });

  it('answers a general question without reusing the active report context', async () => {
    mockClassify
      .mockResolvedValueOnce({
        status: 'ok',
        recommended_agency: 'bfp',
        severity: 4,
        incident_type: 'fire',
        summary: 'House fire reported.',
        suggested_description: REPORT,
        is_emergency: true,
      })
      .mockResolvedValueOnce({
        status: 'ok',
        chat_response: 'I am Agent K. I can help with safety questions and reports.',
        is_emergency: false,
      });

    const screen = render(<ChatReportScreen />);
    fireEvent.changeText(screen.getByTestId('chat-input-field'), REPORT);
    fireEvent.press(screen.getByTestId('chat-send-button'));
    await screen.findByText('Review & send');

    fireEvent.changeText(screen.getByTestId('chat-input-field'), 'sino ka');
    fireEvent.press(screen.getByTestId('chat-send-button'));
    await screen.findByText(/I am Agent K/i);

    expect(mockClassify).toHaveBeenLastCalledWith(expect.objectContaining({
      text: 'sino ka',
      current_step: 'idle',
      active_classification: undefined,
      history: [],
      context: expect.stringContaining('general conversational'),
    }));
    expect(screen.queryByText('Thanks. I added that to the report.')).toBeNull();
  });

  it('respects an explicit non-emergency result while an older report is open', async () => {
    mockClassify
      .mockResolvedValueOnce({
        status: 'ok',
        recommended_agency: 'bfp',
        severity: 4,
        incident_type: 'fire',
        summary: 'House fire reported.',
        suggested_description: REPORT,
        is_emergency: true,
      })
      .mockResolvedValueOnce({
        status: 'ok',
        recommended_agency: 'unknown',
        severity: 1,
        incident_type: 'normal',
        summary: 'No visible emergency.',
        suggested_description: 'A normal street scene.',
        is_emergency: false,
        emergency_state: 'non_emergency',
        chat_response: 'This photo does not show a clear emergency.',
      });

    const screen = render(<ChatReportScreen />);
    fireEvent.changeText(screen.getByTestId('chat-input-field'), REPORT);
    fireEvent.press(screen.getByTestId('chat-send-button'));
    await screen.findByText('Review & send');

    fireEvent.changeText(screen.getByTestId('chat-input-field'), 'The photo shows a normal street.');
    fireEvent.press(screen.getByTestId('chat-send-button'));
    await screen.findByText(/does not show a clear emergency/i);

    expect(screen.queryByText('Thanks. I added that to the report.')).toBeNull();
    // The older report remains available; the non-emergency answer must not
    // mutate it or force the new message through emergency classification.
    expect(screen.getByText('Review & send')).toBeTruthy();
  });

  it('silently restores structured draft progress without stale status or restore presentation', async () => {
    await saveDraft({
      messages: [
        { id: 'user_saved', role: 'user', text: REPORT, timestamp: 1 },
        { id: 'restore_guest', role: 'bot', text: 'Welcome back. I restored your report in progress.', timestamp: 2 },
        {
          id: 'stale_status',
          role: 'bot',
          text: '',
          timestamp: 3,
          card: { kind: 'report_status', agency: 'BFP', agencyKey: 'bfp', incidentType: 'fire', severity: 4, status: 'assigned' },
        },
      ],
      conversationHistory: [{ role: 'user', content: REPORT }],
      classification: {
        status: 'ok',
        recommended_agency: 'bfp',
        severity: 4,
        incident_type: 'fire',
        summary: 'House fire reported.',
        suggested_description: REPORT,
        is_emergency: true,
        source: 'vlm',
      },
      reporterInfo: null,
      userDescription: REPORT,
      step: 'has_report',
      pendingImages: ['file:///incident.jpg'],
      classifiedMediaUrls: [],
      mode: 'creating_report',
      activeOperation: null,
      submissionIdempotencyKey: 'draft-key',
    }, 'guest');

    const screen = render(<ChatReportScreen />);
    await screen.findByText('Review & send');

    expect(screen.queryByText(/Welcome back/i)).toBeNull();
    expect(screen.queryByText('Responder assigned')).toBeNull();
    expect(screen.queryByText('History')).toBeNull();
    expect(screen.getByTestId('guided-review-thumbnail').props.source).toEqual({ uri: 'file:///incident.jpg' });
    expect(screen.queryByText('PHOTO')).toBeNull();
  });

  it('renders an accessible no-photo fallback instead of a literal placeholder', async () => {
    const screen = render(<ChatReportScreen />);
    fireEvent.changeText(screen.getByTestId('chat-input-field'), REPORT);
    fireEvent.press(screen.getByTestId('chat-send-button'));
    await screen.findByText('Review & send');

    expect(screen.getByTestId('guided-review-no-photo')).toBeTruthy();
    expect(screen.queryByText('PHOTO')).toBeNull();
  });

  it('rejects invalid contact info (stays in collect step)', async () => {
    const { getByTestId, findByText } = render(<ChatReportScreen />);

    // 1. Classify the report first
    fireEvent.changeText(getByTestId('chat-input-field'), REPORT);
    fireEvent.press(getByTestId('chat-send-button'));
    await findByText(/Naitala ko na ang mga detalye/i);

    // 2. Press the review-card action to prompt for contact details
    await findByText('Review & send');
    fireEvent.press(getByTestId('report-acknowledgment'));
    fireEvent.press(getByTestId('guided-send-report'));
    // 3. Invalid phone is reported on the form without restarting the flow
    fireEvent.changeText(getByTestId('guest-name-input'), 'Kenji');
    fireEvent.changeText(getByTestId('guest-age-input'), '20');
    fireEvent.changeText(getByTestId('guest-phone-input'), '091010101010');
    fireEvent.press(getByTestId('guest-continue-button'));

    await findByText(/11 digit na phone number/i);
  });
});
