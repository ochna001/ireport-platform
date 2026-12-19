import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useLiveKitRoom } from '../../renderer/hooks/useLiveKitRoom';

const test = vi.hoisted(() => ({ rooms: [] as any[], connect: null as null | (() => Promise<void>), micError: null as Error | null }));
vi.mock('livekit-client', () => {
  class Room {
    state = 'disconnected';
    canPlaybackAudio = true;
    remoteParticipants = new Map();
    handlers = new Map<string, ((...args: any[]) => void)[]>();
    publication: any;
    localParticipant = {
      getTrackPublication: vi.fn(() => this.publication),
      setMicrophoneEnabled: vi.fn(async (enabled: boolean) => {
        if (test.micError) throw test.micError;
        this.publication = { isMuted: !enabled, track: { mediaStreamTrack: { id: 'dispatcher-mic' } } };
      }),
    };
    constructor() { test.rooms.push(this); }
    on(event: string, fn: (...args: any[]) => void) { this.handlers.set(event, [...(this.handlers.get(event) || []), fn]); return this; }
    emit(event: string, ...args: any[]) { for (const fn of this.handlers.get(event) || []) fn(...args); }
    connect = vi.fn(async () => { if (test.connect) await test.connect(); this.state = 'connected'; });
    disconnect = vi.fn(async () => { this.state = 'disconnected'; this.emit('disconnected'); });
    switchActiveDevice = vi.fn(async () => true);
    startAudio = vi.fn(async () => { this.canPlaybackAudio = true; });
  }
  const events = ['TrackSubscribed', 'TrackUnsubscribed', 'ParticipantConnected', 'ParticipantDisconnected', 'Reconnecting', 'Reconnected', 'AudioPlaybackStatusChanged', 'Disconnected', 'LocalTrackPublished', 'LocalTrackUnpublished', 'TrackMuted', 'TrackUnmuted'];
  return { Room, RoomEvent: Object.fromEntries(events.map(name => [name, name === 'Disconnected' ? 'disconnected' : name])), Track: { Kind: { Audio: 'audio' }, Source: { Microphone: 'microphone' } } };
});

const options = { serverUrl: 'wss://voice.test', tokenUrl: 'https://token.test/token', roomName: 'call-a', role: 'receiver' as const };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(res => { resolve = res; }); return { promise, resolve }; }

beforeEach(() => {
  test.rooms.length = 0;
  test.connect = null;
  test.micError = null;
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ token: 'token' }) }));
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices: vi.fn().mockResolvedValue([]), addEventListener: vi.fn(), removeEventListener: vi.fn() } });
});

describe('dispatcher voice lifecycle', () => {
  it('enables the dispatcher microphone on Answer and counts already present callers', async () => {
    const { result } = renderHook(() => useLiveKitRoom(options));
    await act(async () => { expect(await result.current.connect()).toBe(true); });
    expect(test.rooms[0].localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(true);
    expect(result.current.connected).toBe(true);
    expect(result.current.isMuted).toBe(false);
    expect(result.current.localAudioTrack?.id).toBe('dispatcher-mic');
  });

  it('keeps incoming voice available and explains microphone permission failures', async () => {
    test.micError = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    const { result } = renderHook(() => useLiveKitRoom(options));
    await act(async () => { await result.current.connect(); });
    expect(result.current.connected).toBe(true);
    expect(result.current.isMuted).toBe(true);
    expect(result.current.error).toContain('caller cannot hear you');
    test.micError = null;
    await act(async () => { await result.current.toggleMute(); });
    expect(result.current.isMuted).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('coalesces double Answer clicks while requesting the token', async () => {
    const token = deferred<any>();
    vi.mocked(fetch).mockReturnValue(token.promise);
    const { result } = renderHook(() => useLiveKitRoom(options));
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => { first = result.current.connect(); second = result.current.connect(); });
    expect(first).toBe(second);
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => { token.resolve({ ok: true, json: async () => ({ token: 'token' }) }); await first; });
    expect(test.rooms).toHaveLength(1);
  });

  it('cannot reconnect after a user hangs up during a delayed room connection', async () => {
    const connection = deferred<void>();
    test.connect = () => connection.promise;
    const { result } = renderHook(() => useLiveKitRoom(options));
    let promise!: Promise<boolean>;
    await act(async () => { promise = result.current.connect(); await Promise.resolve(); await Promise.resolve(); });
    act(() => result.current.disconnect());
    await act(async () => { connection.resolve(); expect(await promise).toBe(false); });
    expect(result.current.connected).toBe(false);
    expect(result.current.connecting).toBe(false);
    expect(test.rooms[0].disconnect).toHaveBeenCalled();
    expect(test.rooms[0].localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
  });

  it('cancels a delayed token when its owner unmounts', async () => {
    const token = deferred<any>();
    vi.mocked(fetch).mockReturnValue(token.promise);
    const { result, unmount } = renderHook(() => useLiveKitRoom(options));
    let promise!: Promise<boolean>;
    act(() => { promise = result.current.connect(); });
    const signal = (vi.mocked(fetch).mock.calls[0][1] as RequestInit).signal;
    unmount();
    expect(signal?.aborted).toBe(true);
    token.resolve({ ok: true, json: async () => ({ token: 'token' }) });
    expect(await promise).toBe(false);
    expect(test.rooms).toHaveLength(0);
  });

  it('shows reconnecting and ignores an old room disconnect after switching rooms', async () => {
    const { result } = renderHook(() => useLiveKitRoom(options));
    await act(async () => { await result.current.connect(); });
    const oldRoom = test.rooms[0];
    act(() => oldRoom.emit('Reconnecting'));
    expect(result.current.reconnecting).toBe(true);
    expect(result.current.connected).toBe(false);
    act(() => oldRoom.emit('Reconnected'));
    expect(result.current.connected).toBe(true);
    await act(async () => { await result.current.connect({ roomName: 'call-b' }); });
    act(() => oldRoom.emit('disconnected'));
    expect(result.current.connected).toBe(true);
    expect(result.current.error).toBeNull();
    expect(vi.mocked(fetch).mock.calls[1][0]).toContain('room=call-b');
  });

  it('does not remove a newer audio subscription when an older one unsubscribes', async () => {
    const { result } = renderHook(() => useLiveKitRoom(options));
    await act(async () => { await result.current.connect(); });
    const audio = (id: string) => ({ mediaStreamTrack: { id }, attach: () => document.createElement('audio'), detach: vi.fn() });
    const first = audio('first');
    const second = audio('second');
    act(() => { test.rooms[0].emit('TrackSubscribed', first, { kind: 'audio' }); test.rooms[0].emit('TrackSubscribed', second, { kind: 'audio' }); });
    act(() => test.rooms[0].emit('TrackUnsubscribed', first, { kind: 'audio' }));
    expect(result.current.remoteAudioTrack?.id).toBe('second');
    expect(document.querySelectorAll('audio[lk-remote]')).toHaveLength(1);
    act(() => result.current.disconnect());
    expect(document.querySelectorAll('audio[lk-remote]')).toHaveLength(0);
  });
});
