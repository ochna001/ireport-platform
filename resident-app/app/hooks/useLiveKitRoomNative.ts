import { useCallback, useEffect, useRef, useState } from 'react';
import { PermissionsAndroid, Platform } from 'react-native';
import { Room, RoomEvent } from 'livekit-client';
import { isSupabaseConfigured, supabase } from '../../lib/supabase';

const TOKEN_FETCH_TIMEOUT_MS = 10000;

async function ensureMicrophonePermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    const alreadyGranted = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
    if (alreadyGranted) return true;
    const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO, {
      title: 'Microphone Permission',
      message: 'iReport needs microphone access so you can speak with the emergency dispatcher.',
      buttonPositive: 'Allow',
      buttonNegative: 'Deny',
    });
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

let AudioSession: typeof import('@livekit/react-native').AudioSession | null = null;
try {
  AudioSession = require('@livekit/react-native').AudioSession;
} catch {
  // Native audio routing is unavailable on web.
}

interface UseLiveKitRoomNativeOptions {
  serverUrl: string;
  tokenUrl: string;
  roomName: string;
  role: 'caller' | 'receiver';
}

const stopAudio = () => {
  try { void AudioSession?.stopAudioSession().catch(() => {}); } catch {}
};

const closeRoom = (room: Room | null) => {
  try { void room?.disconnect().catch(() => {}); } catch {}
};

export function useLiveKitRoomNative({ serverUrl, tokenUrl, roomName, role }: UseLiveKitRoomNativeOptions) {
  const roomRef = useRef<Room | null>(null);
  const attemptRef = useRef(0);
  const mountedRef = useRef(true);
  const connectingRef = useRef(false);
  const tokenAbortRef = useRef<AbortController | null>(null);
  const speakerRef = useRef(false);
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [microphoneError, setMicrophoneError] = useState<string | null>(null);
  const [isMuted, setIsMuted] = useState(true);
  const [speakerEnabled, setSpeakerEnabled] = useState(false);
  const [participants, setParticipants] = useState(0);
  const [remoteAudioReady, setRemoteAudioReady] = useState(false);

  const release = useCallback(() => {
    // Invalidates token requests, room.connect(), microphone publication and event handlers.
    attemptRef.current += 1;
    connectingRef.current = false;
    tokenAbortRef.current?.abort();
    tokenAbortRef.current = null;
    const room = roomRef.current;
    roomRef.current = null;
    closeRoom(room);
    stopAudio();
  }, []);

  const disconnect = useCallback(() => {
    release();
    if (!mountedRef.current) return;
    setConnected(false);
    setConnecting(false);
    setReconnecting(false);
    setParticipants(0);
    setRemoteAudioReady(false);
    setIsMuted(true);
    setError(null);
    setMicrophoneError(null);
  }, [release]);

  const connect = useCallback(async () => {
    if (!mountedRef.current || connectingRef.current || roomRef.current?.state === 'connected') return;
    if (!roomName) {
      setError('The call room is unavailable. End this call and try again.');
      return;
    }
    release();
    const attempt = attemptRef.current;
    const current = () => mountedRef.current && attemptRef.current === attempt;
    const abort = new AbortController();
    tokenAbortRef.current = abort;
    connectingRef.current = true;
    setConnecting(true);
    setConnected(false);
    setReconnecting(false);
    setRemoteAudioReady(false);
    setParticipants(0);
    setError(null);
    setMicrophoneError(null);
    let room: Room | null = null;

    let tokenTimeout: ReturnType<typeof setTimeout> | null = null;
    try {
      const headers: Record<string, string> = {};
      if (isSupabaseConfigured) {
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          if (sessionData?.session?.access_token) {
            headers.Authorization = `Bearer ${sessionData.session.access_token}`;
          }
        } catch {
          // Proceed without Bearer token if session lookup fails.
        }
      }
      tokenTimeout = setTimeout(() => abort.abort(), TOKEN_FETCH_TIMEOUT_MS);
      const tokenRes = await fetch(`${tokenUrl}?room=${encodeURIComponent(roomName)}&role=${role}`, {
        signal: abort.signal,
        headers,
      });
      clearTimeout(tokenTimeout);
      tokenTimeout = null;
      if (!current()) return;
      if (!tokenRes.ok) throw new Error(`Voice service returned ${tokenRes.status}. Try connecting again.`);
      const tokenData = await tokenRes.json();
      if (!current()) return;
      if (!tokenData?.token) throw new Error('The voice service did not authorize this call. Try again.');

      if (AudioSession) {
        await AudioSession.startAudioSession();
        if (!current()) {
          if (!roomRef.current) stopAudio();
          return;
        }
        // The installed native SDK returns string IDs, not device objects.
        try {
          const outputs = await AudioSession.getAudioOutputs();
          if (!current()) return;
          const normal = outputs.find((output) => output === 'earpiece' || output === 'default');
          if (normal) await AudioSession.selectAudioOutput(normal);
        } catch {
          // Keep the native default route if output selection is unavailable.
        }
        speakerRef.current = false;
        if (current()) setSpeakerEnabled(false);
      }
      if (!current()) return;
      room = new Room({ adaptiveStream: true, dynacast: true });
      roomRef.current = room;
      const activeRoom = room;
      const updateRemoteAudio = () => {
        if (!current() || roomRef.current !== activeRoom) return;
        setParticipants(activeRoom.remoteParticipants.size);
        setRemoteAudioReady(Array.from(activeRoom.remoteParticipants.values()).some((participant) =>
          Array.from(participant.audioTrackPublications.values()).some((publication) =>
            publication.isSubscribed && !!publication.track && !publication.isMuted,
          ),
        ));
      };
      for (const event of [RoomEvent.ParticipantConnected, RoomEvent.ParticipantDisconnected,
        RoomEvent.TrackSubscribed, RoomEvent.TrackUnsubscribed, RoomEvent.TrackMuted, RoomEvent.TrackUnmuted]) {
        activeRoom.on(event, updateRemoteAudio);
      }
      activeRoom.on(RoomEvent.Reconnecting, () => {
        if (!current()) return;
        setReconnecting(true);
        setConnected(false);
        setRemoteAudioReady(false);
      });
      activeRoom.on(RoomEvent.Reconnected, () => {
        if (!current()) return;
        setReconnecting(false);
        setConnected(true);
        updateRemoteAudio();
      });
      activeRoom.on(RoomEvent.Disconnected, () => {
        if (!current()) return;
        roomRef.current = null;
        setConnected(false);
        setReconnecting(false);
        setRemoteAudioReady(false);
        setParticipants(0);
        setIsMuted(true);
        setError('Voice disconnected. Try connecting again or end this call.');
        stopAudio();
      });
      await activeRoom.connect(serverUrl, tokenData.token);
      if (!current()) {
        closeRoom(activeRoom);
        return;
      }
      setConnected(true);
      updateRemoteAudio(); // The dispatcher may have joined before this caller.
      try {
        const hasMicPermission = await ensureMicrophonePermission();
        if (!current()) {
          closeRoom(activeRoom);
          return;
        }
        if (!hasMicPermission) {
          setIsMuted(true);
          setMicrophoneError('Microphone permission is required to speak. Allow microphone access, then tap Unmute.');
        } else {
          await activeRoom.localParticipant.setMicrophoneEnabled(true);
          if (!current()) {
            closeRoom(activeRoom);
            return;
          }
          setIsMuted(false);
        }
      } catch {
        if (!current()) return;
        setIsMuted(true);
        setMicrophoneError('Your microphone is unavailable. Allow microphone access in phone settings, then tap Unmute.');
      }
    } catch (err) {
      if (tokenTimeout) clearTimeout(tokenTimeout);
      if (!current()) return;
      roomRef.current = null;
      closeRoom(room);
      stopAudio();
      setConnected(false);
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      setError(
        isTimeout
          ? 'Voice server timed out. Check your connection and try again.'
          : (err instanceof Error ? err.message : 'Unable to connect voice. Try again.'),
      );
    } finally {
      if (tokenTimeout) clearTimeout(tokenTimeout);
      if (current()) {
        connectingRef.current = false;
        tokenAbortRef.current = null;
        setConnecting(false);
      }
    }
  }, [serverUrl, tokenUrl, roomName, role, release]);

  const toggleMute = useCallback(async () => {
    const room = roomRef.current;
    const attempt = attemptRef.current;
    if (!room || room.state !== 'connected') return;
    try {
      const nextEnabled = !room.localParticipant.isMicrophoneEnabled;
      if (nextEnabled) {
        const hasMicPermission = await ensureMicrophonePermission();
        if (!mountedRef.current || attemptRef.current !== attempt) return;
        if (!hasMicPermission) {
          setMicrophoneError('Microphone permission denied. Allow microphone access in phone settings, then tap Unmute.');
          return;
        }
      }
      await room.localParticipant.setMicrophoneEnabled(nextEnabled);
      if (!mountedRef.current || attemptRef.current !== attempt) return;
      setIsMuted(!nextEnabled);
      setMicrophoneError(null);
    } catch {
      if (!mountedRef.current || attemptRef.current !== attempt) return;
      setMicrophoneError('Unable to change your microphone. Check microphone permission and try again.');
    }
  }, []);

  const toggleSpeaker = useCallback(async () => {
    if (!AudioSession || !roomRef.current) return;
    const attempt = attemptRef.current;
    try {
      const outputs = await AudioSession.getAudioOutputs();
      if (!mountedRef.current || attemptRef.current !== attempt) return;
      const next = speakerRef.current
        ? outputs.find((output) => output === 'earpiece' || output === 'default')
        : outputs.find((output) => output === 'speaker' || output === 'force_speaker');
      if (!next) return;
      await AudioSession.selectAudioOutput(next);
      if (!mountedRef.current || attemptRef.current !== attempt) return;
      speakerRef.current = next === 'speaker' || next === 'force_speaker';
      setSpeakerEnabled(speakerRef.current);
    } catch {
      // Route failure does not interrupt a working call.
      console.warn('[LiveKit] Unable to change the audio output');
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      release();
    };
  }, [release]);

  // A changed call room must never retain the previous call's microphone.
  useEffect(() => disconnect(), [roomName, disconnect]);

  return { connected, connecting, reconnecting, error, microphoneError, isMuted, speakerEnabled,
    participants, remoteAudioReady, connect, disconnect, toggleMute, toggleSpeaker };
}
