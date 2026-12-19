import { act, renderHook } from '@testing-library/react-native';
import { useLiveKitRoomNative } from '../../../app/hooks/useLiveKitRoomNative';

jest.mock('@livekit/react-native', () => ({
  AudioSession: {
    startAudioSession: jest.fn(async () => {}),
    stopAudioSession: jest.fn(async () => {}),
    getAudioOutputs: jest.fn(async () => ['earpiece', 'speaker', 'bluetooth']),
    selectAudioOutput: jest.fn(async () => {}),
  },
}));

jest.mock('livekit-client', () => {
  const rooms: any[] = [];
  return {
    __rooms: rooms,
    RoomEvent: Object.fromEntries(['ParticipantConnected', 'ParticipantDisconnected', 'TrackSubscribed',
      'TrackUnsubscribed', 'TrackMuted', 'TrackUnmuted', 'Reconnecting', 'Reconnected', 'Disconnected'].map((key) => [key, key])),
    Room: jest.fn().mockImplementation(() => {
      const handlers = new Map<string, () => void>();
      const room: any = {
        state: 'disconnected', remoteParticipants: new Map(),
        on: jest.fn((event: string, listener: () => void) => { handlers.set(event, listener); return room; }),
        emit: (event: string) => handlers.get(event)?.(),
        connect: jest.fn(async () => { room.state = 'connected'; }),
        disconnect: jest.fn(async () => { room.state = 'disconnected'; }),
        localParticipant: { isMicrophoneEnabled: false, setMicrophoneEnabled: jest.fn(async (enabled: boolean) => {
          room.localParticipant.isMicrophoneEnabled = enabled;
        }) },
      };
      rooms.push(room);
      return room;
    }),
  };
});

const { __rooms: rooms, Room } = require('livekit-client');
const { AudioSession } = require('@livekit/react-native');
const options = { serverUrl: 'wss://voice.test', tokenUrl: 'https://voice.test/token', roomName: 'room-one', role: 'caller' as const };
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};
const remote = () => ({ audioTrackPublications: new Map([['audio', { isSubscribed: true, isMuted: false, track: {} }]]) });

describe('resident native call lifecycle', () => {
  let fetchMock: jest.Mock;
  beforeEach(() => {
    jest.clearAllMocks();
    rooms.length = 0;
    fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({ token: 'test-call-token' }) }));
    global.fetch = fetchMock;
  });

  it('counts a dispatcher who joined before the caller and enables the microphone', async () => {
    const { result } = renderHook(() => useLiveKitRoomNative(options));
    const original = (Room as jest.Mock).getMockImplementation()!;
    (Room as jest.Mock).mockImplementationOnce(() => {
      const room = original();
      room.remoteParticipants.set('dispatcher', remote());
      return room;
    });
    await act(async () => { await result.current.connect(); });
    expect(result.current.connected).toBe(true);
    expect(result.current.participants).toBe(1);
    expect(result.current.remoteAudioReady).toBe(true);
    expect(result.current.isMuted).toBe(false);
    expect(rooms[0].localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(true);
  });

  it('does not treat an empty connected room as dispatcher audio', async () => {
    const { result } = renderHook(() => useLiveKitRoomNative(options));
    await act(async () => { await result.current.connect(); });
    expect(result.current.connected).toBe(true);
    expect(result.current.participants).toBe(0);
    expect(result.current.remoteAudioReady).toBe(false);
    rooms[0].remoteParticipants.set('dispatcher', remote());
    act(() => rooms[0].emit('TrackSubscribed'));
    expect(result.current.remoteAudioReady).toBe(true);
    rooms[0].remoteParticipants.clear();
    act(() => rooms[0].emit('ParticipantDisconnected'));
    expect(result.current.participants).toBe(0);
    expect(result.current.remoteAudioReady).toBe(false);
  });

  it('routes speaker on/off using the installed SDK string IDs', async () => {
    const { result } = renderHook(() => useLiveKitRoomNative(options));
    await act(async () => { await result.current.connect(); });
    expect(AudioSession.selectAudioOutput).toHaveBeenLastCalledWith('earpiece');
    await act(async () => { await result.current.toggleSpeaker(); });
    expect(AudioSession.selectAudioOutput).toHaveBeenLastCalledWith('speaker');
    expect(result.current.speakerEnabled).toBe(true);
    await act(async () => { await result.current.toggleSpeaker(); });
    expect(AudioSession.selectAudioOutput).toHaveBeenLastCalledWith('earpiece');
    expect(result.current.speakerEnabled).toBe(false);
  });

  it('reports a denied microphone while retaining incoming voice and permits retry', async () => {
    const { result } = renderHook(() => useLiveKitRoomNative(options));
    const original = (Room as jest.Mock).getMockImplementation()!;
    (Room as jest.Mock).mockImplementationOnce(() => {
      const room = original();
      room.localParticipant.setMicrophoneEnabled.mockRejectedValueOnce(new Error('NotAllowedError'));
      return room;
    });
    await act(async () => { await result.current.connect(); });
    expect(result.current.connected).toBe(true);
    expect(result.current.isMuted).toBe(true);
    expect(result.current.microphoneError).toContain('Allow microphone access');
    await act(async () => { await result.current.toggleMute(); });
    expect(result.current.isMuted).toBe(false);
    expect(result.current.microphoneError).toBeNull();
  });

  it('exposes reconnecting instead of advertising audio as connected', async () => {
    const { result } = renderHook(() => useLiveKitRoomNative(options));
    await act(async () => { await result.current.connect(); });
    act(() => rooms[0].emit('Reconnecting'));
    expect(result.current.reconnecting).toBe(true);
    expect(result.current.connected).toBe(false);
    act(() => rooms[0].emit('Reconnected'));
    expect(result.current.reconnecting).toBe(false);
    expect(result.current.connected).toBe(true);
    act(() => rooms[0].emit('Disconnected'));
    expect(result.current.connected).toBe(false);
    expect(result.current.error).toContain('Voice disconnected');
  });

  it('cancels a pending token request and never creates a late room', async () => {
    const token = deferred<any>();
    fetchMock.mockReturnValueOnce(token.promise);
    const { result } = renderHook(() => useLiveKitRoomNative(options));
    let connection!: Promise<void>;
    act(() => { connection = result.current.connect(); });
    act(() => result.current.disconnect());
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { token.resolve({ ok: true, json: async () => ({ token: 'late' }) }); await connection; });
    expect(rooms).toHaveLength(0);
    expect(result.current.connected).toBe(false);
    expect(result.current.connecting).toBe(false);
  });

  it('disconnects even while room.connect is pending and does not publish a late microphone', async () => {
    const pending = deferred<void>();
    const original = (Room as jest.Mock).getMockImplementation()!;
    (Room as jest.Mock).mockImplementationOnce(() => {
      const room = original();
      room.connect.mockImplementation(() => pending.promise);
      return room;
    });
    const { result } = renderHook(() => useLiveKitRoomNative(options));
    let connection!: Promise<void>;
    await act(async () => { connection = result.current.connect(); });
    act(() => result.current.disconnect());
    expect(rooms[0].disconnect).toHaveBeenCalled();
    await act(async () => { pending.resolve(); await connection; });
    expect(rooms[0].localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(result.current.connected).toBe(false);
  });

  it('prevents overlapping connect attempts and releases the room on unmount', async () => {
    const { result, unmount } = renderHook(() => useLiveKitRoomNative(options));
    await act(async () => { await Promise.all([result.current.connect(), result.current.connect()]); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    unmount();
    expect(rooms[0].disconnect).toHaveBeenCalled();
    expect(AudioSession.stopAudioSession).toHaveBeenCalled();
  });

  it('does not connect after unmount while authorization is pending', async () => {
    const token = deferred<any>();
    fetchMock.mockReturnValueOnce(token.promise);
    const { result, unmount } = renderHook(() => useLiveKitRoomNative(options));
    let connection!: Promise<void>;
    act(() => { connection = result.current.connect(); });
    unmount();
    await act(async () => { token.resolve({ ok: true, json: async () => ({ token: 'late' }) }); await connection; });
    expect(rooms).toHaveLength(0);
  });

  it('releases the previous room when a new call room is selected', async () => {
    const { result, rerender } = renderHook(({ roomName }: { roomName: string }) => useLiveKitRoomNative({ ...options, roomName }), {
      initialProps: { roomName: 'first-call' },
    });
    await act(async () => { await result.current.connect(); });
    const firstRoom = rooms[0];
    rerender({ roomName: 'second-call' });
    expect(firstRoom.disconnect).toHaveBeenCalled();
    expect(result.current.connected).toBe(false);
    await act(async () => { await result.current.connect(); });
    expect(fetchMock.mock.calls[1][0]).toContain('room=second-call');
    act(() => firstRoom.emit('Reconnected'));
    expect(result.current.participants).toBe(0);
  });

  it('reports connection failure and releases its native audio resources', async () => {
    const original = (Room as jest.Mock).getMockImplementation()!;
    (Room as jest.Mock).mockImplementationOnce(() => {
      const room = original();
      room.connect.mockRejectedValueOnce(new Error('Network unavailable'));
      return room;
    });
    const { result } = renderHook(() => useLiveKitRoomNative(options));
    await act(async () => { await result.current.connect(); });
    expect(result.current.connected).toBe(false);
    expect(result.current.connecting).toBe(false);
    expect(result.current.error).toContain('Network unavailable');
    expect(rooms[0].disconnect).toHaveBeenCalled();
  });
});
