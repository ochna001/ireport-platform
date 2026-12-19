import { supabase } from './supabase';

export type CallSessionStatus = 'initiated' | 'ringing' | 'active' | 'ended' | 'cancelled' | 'failed';

export type CallSession = {
  id: string;
  room: string;
  caller_user_id?: string | null;
  receiver_user_id?: string | null;
  incident_id?: string | null;
  status: CallSessionStatus;
  started_at?: string | null;
  ended_at?: string | null;
  metadata?: Record<string, any> | null;
  created_at?: string;
  updated_at?: string;
};

export type TranscriptSpeaker = 'caller' | 'receiver' | 'dispatcher' | 'system';

export const getAuthenticatedCallUserId = async (
  currentUserId: string | undefined,
  isGuestMode: boolean,
  signInAnonymously: () => Promise<void>,
): Promise<string> => {
  if (currentUserId) return currentUserId;
  if (!isGuestMode) throw new Error('Please sign in or continue as guest before starting a call');
  await signInAnonymously();
  // React context still holds the previous render here. Read the session created by sign-in.
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (!data.session?.user.id) throw new Error('Guest sign-in did not create a call session. Please try again.');
  return data.session.user.id;
};

const normalizeRoom = (raw?: string): string => {
  const value = String(raw || '').trim().toLowerCase();
  if (value) {
    const compact = value.replace(/[^a-z0-9-_]/g, '-').replace(/-+/g, '-').slice(0, 96);
    if (compact) return compact;
  }
  return `call-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
};

export const createCallSession = async (params: {
  callerUserId?: string | null;
  room?: string;
  metadata?: Record<string, any>;
}): Promise<CallSession> => {
  const metadata =
    params.metadata && typeof params.metadata === 'object' && !Array.isArray(params.metadata)
      ? params.metadata
      : {};

  const payload = {
    room: normalizeRoom(params.room),
    caller_user_id: params.callerUserId || null,
    status: 'ringing' as CallSessionStatus,
    metadata,
  };

  const { data, error } = await supabase
    .from('call_sessions')
    .insert(payload)
    .select('*')
    .single();

  if (error) throw error;
  return data as CallSession;
};

export const getCallSessionById = async (sessionId: string): Promise<CallSession | null> => {
  const id = String(sessionId || '').trim();
  if (!id) return null;

  const { data, error } = await supabase
    .from('call_sessions')
    .select('*')
    .eq('id', id)
    .single();

  if (error) throw error;
  return (data || null) as CallSession | null;
};

export const updateCallSessionStatus = async (params: {
  sessionId: string;
  status: CallSessionStatus;
}): Promise<CallSession> => {
  const sessionId = String(params.sessionId || '').trim();
  if (!sessionId) throw new Error('Missing sessionId');

  const updates: any = {
    status: params.status,
    updated_at: new Date().toISOString(),
  };
  if (params.status === 'ended' || params.status === 'cancelled' || params.status === 'failed') {
    updates.ended_at = new Date().toISOString();
  }

  const { data, error } = await supabase
    .from('call_sessions')
    .update(updates)
    .eq('id', sessionId)
    .select('*')
    .single();

  if (error) throw error;
  return data as CallSession;
};

export const addTranscriptLine = async (params: {
  sessionId: string;
  room: string;
  speaker: TranscriptSpeaker;
  text: string;
  isFinal?: boolean;
}) => {
  const sessionId = String(params.sessionId || '').trim();
  const room = String(params.room || '').trim();
  const text = String(params.text || '').trim();
  if (!sessionId) throw new Error('Missing sessionId');
  if (!room) throw new Error('Missing room');
  if (!text) throw new Error('Missing text');
  if (text.length > 3000) throw new Error('Transcript line exceeds 3000 characters');

  const { data, error } = await supabase
    .from('call_transcripts')
    .insert({
      session_id: sessionId,
      room,
      speaker: params.speaker,
      text,
      is_final: params.isFinal !== false,
    })
    .select('*')
    .single();

  if (error) throw error;
  return data;
};

export const listTranscriptLines = async (sessionId: string) => {
  const id = String(sessionId || '').trim();
  if (!id) return [];

  const { data, error } = await supabase
    .from('call_transcripts')
    .select('*')
    .eq('session_id', id)
    .order('created_at', { ascending: true })
    .limit(2000);

  if (error) throw error;
  return data || [];
};
