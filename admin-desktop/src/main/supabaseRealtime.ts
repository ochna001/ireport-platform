import type { SupabaseClientOptions } from '@supabase/supabase-js';
import WebSocket from 'ws';

type RealtimeOptions = NonNullable<SupabaseClientOptions<'public'>['realtime']>;

// Electron 28's main process uses Node 18, which has no native WebSocket.
// Supabase supports ws at runtime, but the event types differ from its interface.
export const supabaseRealtime: RealtimeOptions = {
  transport: WebSocket as unknown as RealtimeOptions['transport'],
};
