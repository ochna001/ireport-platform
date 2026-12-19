import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';

const mockBack = jest.fn();
const mockRefreshLocation = jest.fn();
let mockLocation: { coords: { latitude: number; longitude: number } } | null = null;
let mockAuth = { session: { user: { id: 'resident-id' } } as { user: { id: string } } | null, isGuestMode: false, isOffline: false, signInAnonymously: jest.fn() };
const mockVoice = {
  connected: false, connecting: false, reconnecting: false, error: null,
  microphoneError: null, isMuted: false, speakerEnabled: false, participants: 0,
  remoteAudioReady: false, connect: jest.fn(async () => {}), disconnect: jest.fn(),
  toggleMute: jest.fn(), toggleSpeaker: jest.fn(),
};
jest.mock('expo-router', () => ({ useRouter: () => ({ back: mockBack }) }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('expo-location', () => ({}));
jest.mock('expo-av', () => ({ Audio: null }));
jest.mock('expo-haptics', () => ({}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('../../../app/hooks/useLiveKitRoomNative', () => ({ useLiveKitRoomNative: () => mockVoice }));
jest.mock('../../../contexts/AuthProvider', () => ({ useAuth: () => mockAuth }));
jest.mock('../../../contexts/LocationProvider', () => ({ useLocation: () => ({ location: mockLocation, refreshLocation: mockRefreshLocation }) }));
jest.mock('../../../lib/geocoding', () => ({ reverseGeocodeWithOSM: jest.fn(), formatPhilippineAddress: (value: string) => value }));
jest.mock('../../../lib/callSessions', () => ({
  createCallSession: jest.fn(), addTranscriptLine: jest.fn(), listTranscriptLines: jest.fn(),
  getCallSessionById: jest.fn(), updateCallSessionStatus: jest.fn(),
  getAuthenticatedCallUserId: jest.fn(async () => 'resident-id'),
}));

import CallCenterScreen from '../../../app/call-center';
import { addTranscriptLine, createCallSession, getCallSessionById, listTranscriptLines, updateCallSessionStatus } from '../../../lib/callSessions';

const session = { id: 'call-1', room: 'room-one', status: 'ringing' };

describe('resident call screen failure isolation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLocation = null;
    mockAuth = { session: { user: { id: 'resident-id' } }, isGuestMode: false, isOffline: false, signInAnonymously: jest.fn() };
    (createCallSession as jest.Mock).mockResolvedValue(session);
    (listTranscriptLines as jest.Mock).mockResolvedValue([]);
    (getCallSessionById as jest.Mock).mockResolvedValue({ ...session, status: 'active' });
    (updateCallSessionStatus as jest.Mock).mockResolvedValue({ ...session, status: 'ended' });
  });

  const start = async (note?: string) => {
    const screen = render(<CallCenterScreen />);
    await act(async () => {});
    fireEvent.changeText(screen.getByPlaceholderText('Incident location or landmark (optional)'), 'Daet, Camarines Norte');
    if (note) fireEvent.changeText(screen.getByPlaceholderText('Tell dispatch what happened (optional)'), note);
    fireEvent.press(screen.getAllByText('Call Emergency Dispatch')[1]);
    await waitFor(() => expect(screen.getByText('Cancel Call')).toBeTruthy());
    return screen;
  };

  it('keeps the successful ringing session when optional notes and transcript loading fail', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    (addTranscriptLine as jest.Mock).mockRejectedValue(new Error('transcript offline'));
    (listTranscriptLines as jest.Mock).mockRejectedValue(new Error('transcript offline'));
    const screen = await start('May sunog');
    await waitFor(() => expect(screen.getByText(/Your call has started, but your text note was not sent/)).toBeTruthy());
    expect(createCallSession).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Cancel Call')).toBeTruthy();
    expect(alert).not.toHaveBeenCalledWith('Call failed', expect.anything());
    alert.mockRestore();
  });

  it('releases voice immediately even if ending the database call is still pending and then fails', async () => {
    let rejectEnd!: (reason: Error) => void;
    (updateCallSessionStatus as jest.Mock).mockImplementation(() => new Promise((_, reject) => { rejectEnd = reject; }));
    const screen = await start();
    fireEvent.press(screen.getByText('Cancel Call'));
    expect(mockVoice.disconnect).toHaveBeenCalled();
    expect(screen.getByText('Call Ended')).toBeTruthy();
    await act(async () => { rejectEnd(new Error('database offline')); });
    expect(screen.getByText(/Voice has ended on this phone/)).toBeTruthy();
    expect(screen.queryByText('Cancel Call')).toBeNull();
  });

  it('does not announce a working voice connection just because dispatch marked the call active', async () => {
    (createCallSession as jest.Mock).mockResolvedValue({ ...session, status: 'active' });
    const screen = render(<CallCenterScreen />);
    await act(async () => {});
    fireEvent.changeText(screen.getByPlaceholderText('Incident location or landmark (optional)'), 'Daet, Camarines Norte');
    fireEvent.press(screen.getAllByText('Call Emergency Dispatch')[1]);
    await waitFor(() => expect(screen.getByText('Dispatcher accepted your call')).toBeTruthy());
    expect(screen.getByText('Wait for voice to connect before speaking.')).toBeTruthy();
    expect(screen.queryByText('Dispatcher audio connected')).toBeNull();
    expect(mockVoice.connect).toHaveBeenCalled();
  });

  it('starts ringing with no location when GPS is denied or unavailable, without waiting for a fix', async () => {
    mockRefreshLocation.mockImplementation(() => new Promise(() => {}));
    const screen = render(<CallCenterScreen />);
    await act(async () => {});
    fireEvent.press(screen.getAllByText('Call Emergency Dispatch')[1]);
    await waitFor(() => expect(screen.getByText('Cancel Call')).toBeTruthy());
    expect(createCallSession).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({
      incident_location: undefined, reporter_latitude: undefined, reporter_longitude: undefined,
    }) }));
    expect(mockRefreshLocation).not.toHaveBeenCalled();
    expect(screen.getByText('Incident location not yet confirmed. Tell the dispatcher where help is needed.')).toBeTruthy();
  });

  it('sends an existing device fix separately without inventing an incident address', async () => {
    mockLocation = { coords: { latitude: 14.111, longitude: 122.958 } };
    const screen = render(<CallCenterScreen />);
    await act(async () => {});
    expect(screen.getByPlaceholderText('Incident location or landmark (optional)').props.value).toBe('');
    fireEvent.press(screen.getAllByText('Call Emergency Dispatch')[1]);
    await waitFor(() => expect(screen.getByText('Cancel Call')).toBeTruthy());
    expect(createCallSession).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({
      incident_location: undefined, reporter_latitude: 14.111, reporter_longitude: 122.958,
    }) }));
    expect(mockRefreshLocation).not.toHaveBeenCalled();
  });

  it.each(['name', 'callback'])('still validates the guest %s when incident location is unknown', async (missing) => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockAuth = { ...mockAuth, session: null, isGuestMode: true };
    const screen = render(<CallCenterScreen />);
    await act(async () => {});
    if (missing === 'callback') fireEvent.changeText(screen.getByPlaceholderText('Your name'), 'Test Resident');
    fireEvent.press(screen.getAllByText('Call Emergency Dispatch')[1]);
    await waitFor(() => expect(alert).toHaveBeenCalledWith(missing === 'name' ? 'Name required' : 'Invalid phone number', expect.any(String)));
    expect(createCallSession).not.toHaveBeenCalled();
    alert.mockRestore();
  });
});
