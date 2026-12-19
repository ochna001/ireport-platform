import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

jest.mock('../../../contexts/AuthProvider', () => ({
  useAuth: () => ({
    session: { user: { id: 'citizen-1', user_metadata: {} } },
    isAnonymous: false,
    isGuestMode: false,
    signInAnonymously: jest.fn(),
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
jest.mock('../../../lib/offlineQueue', () => ({
  addToQueue: jest.fn(),
  isOnline: jest.fn().mockResolvedValue(true),
}));

let resolveReports: (value: unknown) => void;
const mockReportsPromise = new Promise((resolve) => { resolveReports = resolve; });
const mockQuery: Record<string, jest.Mock> = {};
mockQuery.select = jest.fn(() => mockQuery);
mockQuery.eq = jest.fn(() => mockQuery);
mockQuery.order = jest.fn(() => mockQuery);
mockQuery.limit = jest.fn(() => mockReportsPromise);

jest.mock('../../../lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: jest.fn().mockResolvedValue({
        data: { session: { user: { id: 'citizen-1' } } },
      }),
    },
    from: jest.fn(() => mockQuery),
  },
}));

import ChatReportScreen from '../../../app/(tabs)/chat-report';

describe('chat report status flow', () => {
  it('uses one replaceable progress message and hides unrelated report actions', async () => {
    const screen = render(<ChatReportScreen />);
    fireEvent.changeText(screen.getByTestId('chat-input-field'), 'What happened to the fire I reported earlier?');
    fireEvent.press(screen.getByTestId('chat-send-button'));

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 550));
    });

    expect(screen.getAllByText('Checking your reports...')).toHaveLength(1);
    expect(screen.queryByText('Submit now')).toBeNull();
    expect(screen.queryByText('Add details')).toBeNull();

    await act(async () => {
      resolveReports({
        data: [{
          id: '11111111-1111-4111-8111-111111111111',
          status: 'assigned',
          agency_type: 'bfp',
          incident_type: 'fire',
          created_at: '2026-07-16T01:00:00.000Z',
          updated_at: '2026-07-16T02:00:00.000Z',
          description: 'House fire',
          location_address: 'Daet, Camarines Norte',
        }],
        error: null,
      });
      await mockReportsPromise;
    });

    await waitFor(() => expect(screen.getByText('Responder assigned')).toBeTruthy());
    expect(screen.queryByText('Checking your reports...')).toBeNull();
    expect(screen.queryByText('Submit now')).toBeNull();
  });
});
