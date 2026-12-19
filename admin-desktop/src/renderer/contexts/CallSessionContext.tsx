import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useLiveKitRoom } from '../hooks/useLiveKitRoom';
import { useCallRecorder } from '../hooks/useCallRecorder';

export interface ActiveCallSession {
  id: string;
  room: string;
  receiverUserId?: string;
  callerLabel?: string;
}

interface CallSessionValue {
  activeSession: ActiveCallSession | null;
  voice: ReturnType<typeof useLiveKitRoom>;
  recorder: ReturnType<typeof useCallRecorder> & { room: string };
  sessionError: string | null;
  clearSessionError: () => void;
  joinSession: (session: ActiveCallSession) => Promise<boolean>;
  endSession: () => Promise<void>;
  disconnectSession: () => void;
}

const CallSessionContext = createContext<CallSessionValue | null>(null);

/** Lives above the route outlet, so browsing another incident keeps voice alive. */
export function CallSessionProvider({ children }: { children: ReactNode }) {
  const [activeSession, setActiveSession] = useState<ActiveCallSession | null>(null);
  const activeRef = useRef<ActiveCallSession | null>(null);
  const [recordingRoom, setRecordingRoom] = useState('');
  const [sessionError, setSessionError] = useState<string | null>(null);
  const voice = useLiveKitRoom({
    serverUrl: 'wss://ireport-call-lxjaryqm.livekit.cloud',
    tokenUrl: 'https://call.example.com/token',
    roomName: '',
    role: 'receiver',
  });
  const recorder = useCallRecorder({
    remoteTrack: voice.remoteAudioTrack,
    localTrack: voice.localAudioTrack,
    room: recordingRoom,
    active: Boolean(activeSession),
  });

  const disconnectSession = useCallback(() => {
    activeRef.current = null;
    setActiveSession(null);
    voice.disconnect();
  }, [voice.disconnect]);

  const joinSession = useCallback(async (session: ActiveCallSession) => {
    if (!session.id || !session.room) {
      setSessionError('This call is missing its voice room. Refresh the call list and try again.');
      return false;
    }
    if (activeRef.current && activeRef.current.id !== session.id) {
      setSessionError('Finish the current call before answering another caller.');
      return false;
    }
    setSessionError(null);
    activeRef.current = session;
    setActiveSession(session);
    setRecordingRoom(session.room);
    return voice.connect({ roomName: session.room });
  }, [voice.connect]);

  const endSession = useCallback(async () => {
    const session = activeRef.current;
    if (!session) return;
    // Hang up locally immediately, even if the call service is slow or offline.
    disconnectSession();
    try {
      await window.api.updateCallSessionStatus({
        sessionId: session.id,
        status: 'ended',
        receiverUserId: session.receiverUserId,
      });
      setSessionError(null);
    } catch (error) {
      setSessionError('Audio has stopped, but the call status could not be saved. Open Calls and try End call again.');
      throw error;
    }
  }, [disconnectSession]);

  useEffect(() => {
    if (!activeSession) return;
    let cancelled = false;
    let pending = false;
    const poll = async () => {
      if (pending || !window.api.listCallSessions) return;
      pending = true;
      try {
        const rows = await window.api.listCallSessions({ limit: 200 });
        if (cancelled || activeRef.current?.id !== activeSession.id) return;
        const row = Array.isArray(rows) ? rows.find(item => item.id === activeSession.id) : null;
        if (!row) return;
        const transferred = row.receiver_user_id && activeSession.receiverUserId && String(row.receiver_user_id) !== activeSession.receiverUserId;
        if (['ended', 'cancelled', 'failed'].includes(row.status) || transferred) {
          disconnectSession();
          if (transferred) setSessionError('This call is now assigned to another dispatcher. Your audio has been disconnected.');
        }
      } catch { /* Keep the live audio available during a status-service outage. */ }
      finally { pending = false; }
    };
    void poll();
    const timer = window.setInterval(poll, 4000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [activeSession?.id, activeSession?.receiverUserId, disconnectSession]);

  useEffect(() => {
    const close = () => voice.disconnect();
    window.addEventListener('beforeunload', close);
    return () => window.removeEventListener('beforeunload', close);
  }, [voice.disconnect]);

  return <CallSessionContext.Provider value={{
    activeSession, voice, recorder: { ...recorder, room: recordingRoom }, sessionError,
    clearSessionError: () => setSessionError(null), joinSession, endSession, disconnectSession,
  }}>{children}</CallSessionContext.Provider>;
}

export function useCallSession() {
  const context = useContext(CallSessionContext);
  if (!context) throw new Error('Calls must be rendered inside CallSessionProvider.');
  return context;
}

export function useOptionalCallSession() {
  return useContext(CallSessionContext);
}
