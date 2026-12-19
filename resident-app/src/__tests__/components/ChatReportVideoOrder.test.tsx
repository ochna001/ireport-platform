import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { Alert, FlatList } from 'react-native';
import ChatReportScreen from '../../../app/(tabs)/chat-report';
import { uploadVideo } from '../../../lib/uploadVideo';
import { reverseGeocodeWithOSM } from '../../../lib/geocoding';

let mockMediaIds: string[] = [];
let mockFacts: { key: string; value: string }[] = [];
const mockVideo = { mediaId: 'clip-1', uri: 'file:///clip.mp4', extension: 'mp4', mimeType: 'video/mp4', durationMs: 1000 };
const mockView = { phase: 'ready_for_review', headline: 'Draft updated', detail: 'Review before sending.', canSend: true };
const mockAgentK = {
  isV2: true, view: mockView, bindNewConversation: jest.fn(), setContext: jest.fn(),
  snapshotIdentifiers: () => ({ v2ConversationId: 'conversation', v2ReportScopeId: 'scope', v2MediaIds: mockMediaIds }),
  snapshotConfirmedFacts: () => mockFacts, latestView: () => mockView,
  latestReview: () => ({ confirmedDetails: [], suggestions: [], location: null, mediaCount: mockMediaIds.length }),
  mediaReviewWarning: jest.fn((): "credibility" | "non_emergency" | null => null),
  mediaNeedsContext: jest.fn(() => false),
  needsMediaReview: () => false,
  latestReceipt: () => null,
  latestTurnInterpretation: () => null, latestPendingAppend: () => null,
  latestFailure: () => ({ category: 'unavailable', message: 'Try again.', canRetry: true }),
  residentTurn: jest.fn(),
  missingRequiredFacts: jest.fn((): string[] => []), send: jest.fn(),
  start: jest.fn(), editDraft: jest.fn(),
};

jest.mock('../../../hooks/useAgentKV2Report', () => ({ useAgentKV2Report: () => mockAgentK }));
jest.mock('../../../contexts/LanguageProvider', () => ({ useLanguage: () => ({ language: 'en' }) }));
jest.mock('../../../contexts/AuthProvider', () => ({ useAuth: () => ({
  session: { user: { id: 'resident-1' } }, loading: false, isAnonymous: false, isGuestMode: false,
  signInAnonymously: jest.fn(),
}) }));
jest.mock('../../../contexts/LocationProvider', () => ({ useLocation: () => ({
  location: { coords: { latitude: 14.11, longitude: 122.95 }, timestamp: 1792713600000 }, permissionDenied: false, refreshLocation: jest.fn(),
}) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({ useLocalSearchParams: () => ({}), router: { push: jest.fn(), back: jest.fn() } }));
jest.mock('../../../lib/uploadVideo', () => ({ uploadVideo: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../../lib/imageCompression', () => ({ compressImageForUpload: async (uri: string) => ({ uri }) }));
jest.mock('../../../lib/geocoding', () => ({ ...jest.requireActual('../../../lib/geocoding'), reverseGeocodeWithOSM: jest.fn() }));
jest.mock('react-native-maps', () => ({ __esModule: true, default: require('react-native').View, Marker: require('react-native').View }));
jest.mock('../../../lib/offlineQueue', () => ({ isOnline: async () => true, addToQueue: jest.fn() }));
jest.mock('../../../lib/supabase', () => ({ supabase: {
  auth: { getSession: async () => ({ data: { session: { access_token: 'test-session' } } }) },
  storage: { from: () => ({ upload: async () => ({ error:null }), getPublicUrl: (path: string) => ({ data: { publicUrl: `https://example.test/${path}` } }) }) },
} }));
jest.mock('../../../components/chat/ChatInput', () => {
  const { Pressable, Text } = require('react-native');
  return { __esModule: true, default: (props: any) => <>
    <Pressable testID="send-test-video" onPress={() => props.onVideoSend('', mockVideo)}><Text>Upload clip</Text></Pressable>
    <Pressable testID="send-test-photo" onPress={() => props.onSend('', { imageUris:['file:///extra.jpg'] })}><Text>Add photo</Text></Pressable>
  </> };
});

beforeEach(() => {
  jest.clearAllMocks();
  mockMediaIds = [];
  mockFacts = [{ key: 'description', value: 'Smoke near the market' }, { key: 'latitude', value: '14.11' },
    { key: 'longitude', value: '122.95' }, { key: 'location_address', value: 'Daet market, Camarines Norte' },
    { key: 'incident_location_status', value: 'confirmed' }];
  mockView.phase = 'ready_for_review';
  (reverseGeocodeWithOSM as jest.Mock).mockResolvedValue({ formattedAddress: 'Daet market, Camarines Norte' });
  mockAgentK.missingRequiredFacts.mockReturnValue([]);
  mockAgentK.mediaReviewWarning.mockReturnValue(null);
  mockAgentK.mediaNeedsContext.mockReturnValue(false);
  mockAgentK.residentTurn.mockImplementation(async (_text, media) => {
    mockMediaIds = [...new Set([...mockMediaIds, ...media.map((item: { mediaId: string }) => item.mediaId)])];
    return true;
  });
  mockAgentK.start.mockImplementation(async (description, media, location, _requiresDescription, context) => {
    mockMediaIds = media.map((item: { mediaId: string }) => item.mediaId);
    mockFacts = [{ key:'description', value:description }, { key:'latitude', value:String(location?.latitude ?? '') },
      { key:'longitude', value:String(location?.longitude ?? '') }, { key:'location_address', value:location?.address ?? '' },
      { key:'incident_location_status', value:context.incidentLocationConfirmed ? 'confirmed' : 'unconfirmed' }];
    mockView.phase = 'ready_for_review';
    return true;
  });
  mockAgentK.editDraft.mockImplementation(async (details) => {
    mockFacts = [{ key:'description', value:details.description }, { key:'latitude', value:String(details.latitude) },
      { key:'longitude', value:String(details.longitude) }, { key:'location_address', value:details.address },
      { key:'incident_location_status', value:'confirmed' }];
    return true;
  });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(global, 'fetch').mockResolvedValue({ arrayBuffer:async () => new ArrayBuffer(3) } as Response);
});
afterEach(() => jest.restoreAllMocks());

it('places an accepted clip before the updated draft and does not duplicate it on retry', async () => {
  const screen = render(<ChatReportScreen />);
  await waitFor(() => expect(mockAgentK.bindNewConversation).toHaveBeenCalled());
  await act(async () => fireEvent.press(screen.getByTestId('send-test-video')));
  const messages = screen.UNSAFE_getByType(FlatList).props.data;
  const clipIndex = messages.findIndex((item: any) => item.videoUri);
  const draftIndex = messages.findIndex((item: any) => item.text.includes('Draft updated'));
  expect(clipIndex).toBeGreaterThanOrEqual(0);
  expect(draftIndex).toBeGreaterThan(clipIndex);
  await act(async () => fireEvent.press(screen.getByTestId('send-test-video')));
  expect(screen.UNSAFE_getByType(FlatList).props.data.filter((item: any) => item.videoUri)).toHaveLength(1);
  expect(uploadVideo).toHaveBeenCalledTimes(1);
  expect(mockAgentK.residentTurn).toHaveBeenCalledTimes(1);
});

it('does not display a rejected clip as accepted evidence', async () => {
  mockAgentK.residentTurn.mockResolvedValue(false);
  const screen = render(<ChatReportScreen />);
  await waitFor(() => expect(mockAgentK.bindNewConversation).toHaveBeenCalled());
  await act(async () => fireEvent.press(screen.getByTestId('send-test-video')));
  expect(screen.UNSAFE_getByType(FlatList).props.data.some((item: any) => item.videoUri)).toBe(false);
  expect(Alert.alert).toHaveBeenCalledWith('Video not added yet', expect.any(String));
});

it('blocks an invalid online send and offers editing instead of submitting or discarding the draft', async () => {
  mockView.phase = 'final_confirmation';
  mockAgentK.missingRequiredFacts.mockReturnValue(['description']);
  const screen = render(<ChatReportScreen />);
  await waitFor(() => expect(mockAgentK.bindNewConversation).toHaveBeenCalled());
  await act(async () => fireEvent.press(screen.getByTestId('send-test-video')));
  fireEvent.press(screen.getByTestId('report-acknowledgment'));
  await act(async () => fireEvent.press(screen.getByText('Send report')));
  expect(mockAgentK.send).not.toHaveBeenCalled();
  expect(screen.getByText(/Describe what happened using 10/)).toBeTruthy();
  expect(screen.getByText('Edit details')).toBeTruthy();
});

it('keeps the detected location for another image and edits it through Edit details only', async () => {
  mockView.phase = 'idle'; mockFacts = [];
  const screen = render(<ChatReportScreen />);
  await waitFor(() => expect(mockAgentK.bindNewConversation).toHaveBeenCalled());
  await act(async () => fireEvent.press(screen.getByTestId('send-test-video')));
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(mockAgentK.start).toHaveBeenCalledWith(expect.any(String), expect.any(Array),
    expect.objectContaining({ address:'Daet market, Camarines Norte' }), false,
    expect.objectContaining({ incidentLocationConfirmed:true }), true, true);
  expect(screen.queryByTestId('draft-details-editor')).toBeNull();
  expect(screen.queryByRole('button', { name:'Use this location' })).toBeNull();
  expect(screen.queryByTestId('draft-location-card')).toBeNull();
  expect(screen.queryByRole('button', { name:'Change incident location' })).toBeNull();
  await act(async () => fireEvent.press(screen.getByTestId('send-test-photo')));
  expect(mockAgentK.start).toHaveBeenCalledTimes(1);
  expect(mockMediaIds).toHaveLength(2);
  expect(mockFacts.find(fact => fact.key==='incident_location_status')?.value).toBe('confirmed');
  expect(mockAgentK.editDraft).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name:'Use this location' })).toBeNull();
  expect(screen.queryByTestId('draft-details-editor')).toBeNull();
  await act(async () => fireEvent.press(screen.getByText('Edit details')));
  expect(screen.getByTestId('draft-details-editor')).toBeTruthy();
  expect(screen.getByText('Where it happened')).toBeTruthy();
  await act(async () => fireEvent.press(screen.getByText('Change')));
  expect(screen.getByLabelText('Address or nearby landmark')).toBeTruthy();
});

it('highlights an unusable detected location on Send without opening a modal', async () => {
  mockView.phase = 'idle'; mockFacts = [];
  (reverseGeocodeWithOSM as jest.Mock).mockResolvedValue({ formattedAddress:'14.110000, 122.950000' });
  const screen = render(<ChatReportScreen />);
  await waitFor(() => expect(mockAgentK.bindNewConversation).toHaveBeenCalled());
  await act(async () => fireEvent.press(screen.getByTestId('send-test-video')));
  expect(mockAgentK.start).toHaveBeenCalledWith(expect.any(String), expect.any(Array), null, false,
    expect.objectContaining({ incidentLocationConfirmed:false }), true, true);
  fireEvent.press(screen.getByTestId('report-acknowledgment'));
  await act(async () => fireEvent.press(screen.getByText('Send report')));
  expect(screen.getByText('Open Edit details to set the incident location before sending.')).toBeTruthy();
  expect(mockAgentK.send).not.toHaveBeenCalled();
  expect(screen.queryByTestId('draft-details-editor')).toBeNull();
  expect(screen.queryByRole('button', { name:'Change incident location' })).toBeNull();
  await act(async () => fireEvent.press(screen.getByText('Edit details')));
  expect(screen.getByLabelText('Address or nearby landmark')).toBeTruthy();
});

it.each([
  ['credibility', /possibly staged/],
  ['non_emergency', /possibly unrelated to an emergency/],
] as const)('requires a second confirmation for the %s warning', async (warningKind, copy) => {
  mockView.phase = 'final_confirmation';
  mockAgentK.mediaReviewWarning.mockReturnValue(warningKind);
  mockAgentK.mediaNeedsContext.mockReturnValue(true);
  mockAgentK.send.mockResolvedValue(true);
  const screen = render(<ChatReportScreen />);
  await waitFor(() => expect(mockAgentK.bindNewConversation).toHaveBeenCalled());
  await act(async () => fireEvent.press(screen.getByTestId('send-test-video')));

  expect(screen.getByRole('button', { name: 'Send report', disabled: true })).toBeTruthy();
  expect(screen.queryByText('Save this chat history?')).toBeNull();
  fireEvent.press(screen.getByTestId('report-acknowledgment'));
  fireEvent.press(screen.getByText('Send report'));

  const warning = jest.mocked(Alert.alert).mock.calls.at(-1);
  expect(warning?.[1]).toMatch(copy);
  expect(screen.queryByTestId('video-context-prompt')).toBeNull();
  expect(mockAgentK.send).not.toHaveBeenCalled();
  await act(async () => warning?.[2]?.find(button => button.style === 'cancel')?.onPress?.());
  expect(mockAgentK.send).not.toHaveBeenCalled();

  fireEvent.press(screen.getByText('Send report'));
  const retry = jest.mocked(Alert.alert).mock.calls.at(-1);
  await act(async () => retry?.[2]?.find(button => button.text === 'Send anyway')?.onPress?.());
  expect(mockAgentK.send).toHaveBeenCalledWith(true, true);
});

it('offers to add a description, cancel with the draft intact, or send an unclear clip', async () => {
  mockView.phase = 'final_confirmation';
  mockFacts[0].value = 'Video report with one short clip and no written description.';
  mockAgentK.mediaNeedsContext.mockReturnValue(true);
  mockAgentK.send.mockResolvedValue(true);
  const screen = render(<ChatReportScreen />);
  await waitFor(() => expect(mockAgentK.bindNewConversation).toHaveBeenCalled());
  await act(async () => fireEvent.press(screen.getByTestId('send-test-video')));
  fireEvent.press(screen.getByTestId('report-acknowledgment'));

  const openPrompt = async () => {
    fireEvent.press(screen.getByText('Send report'));
    return within(await screen.findByTestId('video-context-prompt'));
  };
  const first = await openPrompt();
  expect(first.getByText('Video needs more context')).toBeTruthy();
  await act(async () => fireEvent.press(first.getByRole('button', { name: 'Cancel' })));
  expect(mockAgentK.send).not.toHaveBeenCalled();
  expect(mockMediaIds).toEqual(['clip-1']);
  expect(screen.queryByTestId('draft-details-editor')).toBeNull();

  const second = await openPrompt();
  await act(async () => fireEvent.press(second.getByRole('button', { name: 'Add details' })));
  const editor = within(await screen.findByTestId('draft-details-editor'));
  expect(editor.getByLabelText('What happened?').props).toMatchObject({ autoFocus: true, value: '' });
  expect(mockAgentK.send).not.toHaveBeenCalled();
  await act(async () => fireEvent.press(editor.getByRole('button', { name: 'Cancel' })));

  const third = await openPrompt();
  await act(async () => fireEvent.press(third.getByRole('button', { name: 'Send anyway' })));
  expect(mockAgentK.send).toHaveBeenCalledTimes(1);
  expect(mockAgentK.send).toHaveBeenCalledWith(true, false);
  expect(Alert.alert).not.toHaveBeenCalled();
});
