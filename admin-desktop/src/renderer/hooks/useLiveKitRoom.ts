import { useCallback, useEffect, useRef, useState } from 'react';
import { LocalAudioTrack, LocalTrackPublication, RemoteAudioTrack, Room, RoomEvent, Track } from 'livekit-client';

interface AudioDevice { deviceId: string; label: string }
export interface UseLiveKitRoomOptions {
  serverUrl: string;
  tokenUrl: string;
  roomName: string;
  role: 'caller' | 'receiver';
}

function closeRoom(room: Room | null) {
  if (!room) return;
  try { void Promise.resolve(room.disconnect()).catch(() => undefined); } catch {}
}

function microphoneMessage(error: unknown) {
  const name = (error as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone access is blocked. Allow microphone access, then select Unmute. The caller cannot hear you yet.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was found. Connect a microphone, then select Unmute. The caller cannot hear you yet.';
  }
  return 'Your microphone could not start. Check the microphone device, then select Unmute. The caller cannot hear you yet.';
}

export function useLiveKitRoom(options: UseLiveKitRoomOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const roomRef = useRef<Room | null>(null);
  const roomNameRef = useRef('');
  const generation = useRef(0);
  const pending = useRef<{ roomName: string; promise: Promise<boolean> } | null>(null);
  const tokenAbort = useRef<AbortController | null>(null);
  const audioElements = useRef(new Map<RemoteAudioTrack, HTMLMediaElement>());
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const [remoteAudioTrack, setRemoteAudioTrack] = useState<MediaStreamTrack | null>(null);
  const [localAudioTrack, setLocalAudioTrack] = useState<MediaStreamTrack | null>(null);
  const [isMuted, setIsMuted] = useState(true);
  const mutedRef = useRef(true);
  const mutePending = useRef(false);
  const [participants, setParticipants] = useState(0);
  const [audioInputs, setAudioInputs] = useState<AudioDevice[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<AudioDevice[]>([]);
  const [selectedInput, setSelectedInput] = useState(() => localStorage.getItem('lk_mic_device') || '');
  const [selectedOutput, setSelectedOutput] = useState(() => localStorage.getItem('lk_speaker_device') || '');
  const [volume, setVolume] = useState(() => {
    const stored = Number.parseFloat(localStorage.getItem('lk_volume') || '1');
    return Number.isFinite(stored) ? Math.max(0, Math.min(1, stored)) : 1;
  });
  const preferences = useRef({ selectedInput, selectedOutput, volume });
  preferences.current = { selectedInput, selectedOutput, volume };

  const refreshDevices = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices?.enumerateDevices();
      if (!devices) return;
      setAudioInputs(devices.filter(d => d.kind === 'audioinput').map(d => ({ deviceId: d.deviceId, label: d.label || 'Microphone' })));
      setAudioOutputs(devices.filter(d => d.kind === 'audiooutput').map(d => ({ deviceId: d.deviceId, label: d.label || 'Speaker' })));
    } catch {}
  }, []);

  useEffect(() => {
    void refreshDevices();
    navigator.mediaDevices?.addEventListener('devicechange', refreshDevices);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', refreshDevices);
  }, [refreshDevices]);

  const detachAudio = useCallback((track?: RemoteAudioTrack) => {
    for (const [audioTrack, element] of audioElements.current) {
      if (track && track !== audioTrack) continue;
      try { audioTrack.detach(element); } catch {}
      element.remove();
      audioElements.current.delete(audioTrack);
    }
  }, []);

  const disconnect = useCallback(() => {
    generation.current += 1;
    tokenAbort.current?.abort();
    tokenAbort.current = null;
    pending.current = null;
    const room = roomRef.current;
    roomRef.current = null;
    roomNameRef.current = '';
    detachAudio();
    closeRoom(room);
    setConnected(false);
    setConnecting(false);
    setReconnecting(false);
    setRemoteAudioTrack(null);
    setLocalAudioTrack(null);
    setParticipants(0);
    setIsMuted(true);
    mutedRef.current = true;
    setPlaybackBlocked(false);
    setError(null);
  }, [detachAudio]);

  // An explicit room override avoids connecting a previously selected caller.
  const connect = useCallback((overrides: Partial<UseLiveKitRoomOptions> = {}): Promise<boolean> => {
    const config = { ...optionsRef.current, ...overrides };
    if (!config.roomName) {
      setError('Choose a call before connecting voice.');
      return Promise.resolve(false);
    }
    if (pending.current?.roomName === config.roomName) return pending.current.promise;
    if (roomRef.current?.state === 'connected' && roomNameRef.current === config.roomName) return Promise.resolve(true);
    disconnect();
    const attempt = generation.current;
    const abort = new AbortController();
    tokenAbort.current = abort;
    setConnecting(true);
    const promise = (async () => {
      let room: Room | null = null;
      const current = () => generation.current === attempt && roomRef.current === room;
      try {
        const separator = config.tokenUrl.includes('?') ? '&' : '?';
        const response = await fetch(`${config.tokenUrl}${separator}room=${encodeURIComponent(config.roomName)}&role=${config.role}`, { signal: abort.signal });
        if (!response.ok) throw new Error(`The voice service could not authorize this call (${response.status}). Try connecting again.`);
        const data = await response.json();
        if (generation.current !== attempt) return false;
        if (!data?.token) throw new Error('The voice service did not return a call token. Try connecting again.');
        room = new Room({
          adaptiveStream: true,
          dynacast: true,
          audioCaptureDefaults: {
            noiseSuppression: true,
            echoCancellation: true,
            ...(preferences.current.selectedInput ? { deviceId: preferences.current.selectedInput } : {}),
          },
        });
        const activeRoom = room;
        roomRef.current = activeRoom;
        roomNameRef.current = config.roomName;
        const refreshLocalTrack = () => {
          if (!current()) return;
          const publication = activeRoom.localParticipant.getTrackPublication(Track.Source.Microphone) as LocalTrackPublication | undefined;
          const track = publication?.track as LocalAudioTrack | undefined;
          const muted = !track || Boolean(publication?.isMuted);
          mutedRef.current = muted;
          setIsMuted(muted);
          setLocalAudioTrack(track?.mediaStreamTrack ?? null);
        };
        const refreshParticipants = () => {
          if (current()) setParticipants(activeRoom.remoteParticipants.size);
        };
        activeRoom.on(RoomEvent.TrackSubscribed, (track, publication) => {
          if (!current() || publication.kind !== Track.Kind.Audio) return;
          const audioTrack = track as RemoteAudioTrack;
          if (audioElements.current.has(audioTrack)) return;
          const element = audioTrack.attach();
          element.setAttribute('lk-remote', 'true');
          element.setAttribute('playsinline', 'true');
          element.autoplay = true;
          element.style.display = 'none';
          element.volume = preferences.current.volume;
          document.body.appendChild(element);
          audioElements.current.set(audioTrack, element);
          const output = preferences.current.selectedOutput;
          if (output && 'setSinkId' in element) {
            void (element as HTMLAudioElement & { setSinkId(id: string): Promise<void> }).setSinkId(output).catch(() => {
              if (current()) setError('The selected speaker could not be used. Choose another speaker.');
            });
          }
          setRemoteAudioTrack(audioTrack.mediaStreamTrack);
        });
        activeRoom.on(RoomEvent.TrackUnsubscribed, (track, publication) => {
          if (!current() || publication.kind !== Track.Kind.Audio) return;
          detachAudio(track as RemoteAudioTrack);
          setRemoteAudioTrack(audioElements.current.keys().next().value?.mediaStreamTrack ?? null);
        });
        activeRoom.on(RoomEvent.ParticipantConnected, refreshParticipants);
        activeRoom.on(RoomEvent.ParticipantDisconnected, refreshParticipants);
        activeRoom.on(RoomEvent.Reconnecting, () => {
          if (!current()) return;
          setConnected(false);
          setReconnecting(true);
        });
        activeRoom.on(RoomEvent.Reconnected, () => {
          if (!current()) return;
          setConnected(true);
          setReconnecting(false);
          refreshParticipants();
          refreshLocalTrack();
        });
        activeRoom.on(RoomEvent.AudioPlaybackStatusChanged, () => {
          if (current()) setPlaybackBlocked(!activeRoom.canPlaybackAudio);
        });
        activeRoom.on(RoomEvent.Disconnected, () => {
          if (!current()) return;
          detachAudio();
          roomRef.current = null;
          setConnected(false);
          setConnecting(false);
          setReconnecting(false);
          setRemoteAudioTrack(null);
          setLocalAudioTrack(null);
          setIsMuted(true);
          mutedRef.current = true;
          setParticipants(0);
          setError('Voice disconnected. Check your connection and reconnect to this call.');
        });
        activeRoom.on(RoomEvent.LocalTrackPublished, refreshLocalTrack);
        activeRoom.on(RoomEvent.LocalTrackUnpublished, refreshLocalTrack);
        activeRoom.on(RoomEvent.TrackMuted, refreshLocalTrack);
        activeRoom.on(RoomEvent.TrackUnmuted, refreshLocalTrack);
        await activeRoom.connect(config.serverUrl, data.token);
        if (!current()) { closeRoom(activeRoom); return false; }
        // Answer enables both sides of the conversation; mic failures are visible
        // while keeping incoming audio available.
        try {
          await activeRoom.localParticipant.setMicrophoneEnabled(true);
        } catch (micError) {
          if (current()) setError(microphoneMessage(micError));
        }
        if (!current()) { closeRoom(activeRoom); return false; }
        refreshLocalTrack();
        refreshParticipants();
        setPlaybackBlocked(!activeRoom.canPlaybackAudio);
        setConnected(true);
        void refreshDevices();
        return true;
      } catch (connectionError) {
        if (generation.current !== attempt) { closeRoom(room); return false; }
        detachAudio();
        roomRef.current = null;
        closeRoom(room);
        setConnected(false);
        setRemoteAudioTrack(null);
        setLocalAudioTrack(null);
        setError((connectionError as Error)?.message || 'Voice could not connect. Check your connection and try again.');
        return false;
      } finally {
        if (generation.current === attempt) {
          setConnecting(false);
          pending.current = null;
          tokenAbort.current = null;
        }
      }
    })();
    pending.current = { roomName: config.roomName, promise };
    return promise;
  }, [detachAudio, disconnect, refreshDevices]);

  const toggleMute = useCallback(async () => {
    const room = roomRef.current;
    if (!room || mutePending.current) return;
    const enabled = mutedRef.current;
    mutePending.current = true;
    try {
      await room.localParticipant.setMicrophoneEnabled(enabled);
      if (roomRef.current !== room) return;
      mutedRef.current = !enabled;
      setIsMuted(!enabled);
      const publication = room.localParticipant.getTrackPublication(Track.Source.Microphone) as LocalTrackPublication | undefined;
      setLocalAudioTrack((publication?.track as LocalAudioTrack | undefined)?.mediaStreamTrack ?? null);
      setError(null);
    } catch (micError) {
      if (roomRef.current === room) setError(enabled ? microphoneMessage(micError) : 'Your microphone could not be muted. The caller may still hear you. Try Mute again or end the call.');
    } finally {
      mutePending.current = false;
    }
  }, []);

  const setInputDevice = useCallback(async (deviceId: string) => {
    try {
      if (roomRef.current) await roomRef.current.switchActiveDevice('audioinput', deviceId || 'default');
      preferences.current.selectedInput = deviceId;
      setSelectedInput(deviceId);
      localStorage.setItem('lk_mic_device', deviceId);
    } catch { setError('The selected microphone could not be used. Choose another microphone.'); }
  }, []);

  const setOutputDevice = useCallback(async (deviceId: string) => {
    try {
      if (roomRef.current) await roomRef.current.switchActiveDevice('audiooutput', deviceId || 'default');
      preferences.current.selectedOutput = deviceId;
      setSelectedOutput(deviceId);
      localStorage.setItem('lk_speaker_device', deviceId);
    } catch { setError('The selected speaker could not be used. Choose another speaker.'); }
  }, []);

  const changeVolume = useCallback((value: number) => {
    const clamped = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
    preferences.current.volume = clamped;
    setVolume(clamped);
    localStorage.setItem('lk_volume', String(clamped));
    for (const element of audioElements.current.values()) element.volume = clamped;
  }, []);

  const retryPlayback = useCallback(async () => {
    const room = roomRef.current;
    if (!room) return;
    try {
      await room.startAudio();
      if (roomRef.current === room) setPlaybackBlocked(!room.canPlaybackAudio);
    } catch { setError('Call audio could not play. Check your speaker and try Enable call audio again.'); }
  }, []);

  useEffect(() => () => { disconnect(); }, [disconnect]);

  return {
    connected, connecting, reconnecting, error, playbackBlocked, remoteAudioTrack, localAudioTrack,
    isMuted, participants, connect, disconnect, toggleMute, retryPlayback, audioInputs, audioOutputs,
    selectedInput, selectedOutput, volume, setInputDevice, setOutputDevice, changeVolume, refreshDevices,
  };
}
