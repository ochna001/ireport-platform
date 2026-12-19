import { Mic, MicOff, PhoneCall, PhoneOff } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useOptionalCallSession } from '../contexts/CallSessionContext';

export default function ActiveCallBar() {
  const call = useOptionalCallSession();
  const [ending, setEnding] = useState(false);
  if (!call || (!call.activeSession && !call.sessionError)) return null;
  const { activeSession, voice } = call;
  const status = voice.error || voice.playbackBlocked ? 'Audio needs attention'
    : voice.reconnecting ? 'Reconnecting voice…' : voice.connecting ? 'Connecting voice…'
      : voice.connected ? voice.remoteAudioTrack ? 'Voice connected' : 'Waiting for caller audio' : 'Voice disconnected';
  return <section aria-label="Current call" className="shrink-0 border-b border-blue-200 bg-blue-50 px-4 py-3 dark:border-blue-900 dark:bg-slate-900">
    {activeSession && <div className="flex flex-wrap items-center gap-3 text-sm">
      <PhoneCall size={18} className="text-blue-700 dark:text-blue-300" />
      <div className="min-w-0 flex-1"><p className="font-semibold text-slate-900 dark:text-white">{activeSession.callerLabel || 'Current caller'}</p><p role="status" className="text-xs text-slate-600 dark:text-slate-300">{status}{voice.isMuted && voice.connected ? ' · Your microphone is off' : ''}</p></div>
      <Link to={`/calls?session=${encodeURIComponent(activeSession.id)}`} className="rounded-lg border border-blue-200 bg-white px-3 py-2 font-medium text-blue-800 dark:bg-slate-800 dark:text-blue-200">Return to call</Link>
      {voice.connected && <button type="button" onClick={() => void voice.toggleMute()} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 dark:border-slate-600 dark:bg-slate-800 dark:text-white">{voice.isMuted ? <MicOff size={16} /> : <Mic size={16} />}{voice.isMuted ? 'Unmute' : 'Mute'}</button>}
      {!voice.connected && !voice.connecting && !voice.reconnecting && <button type="button" onClick={() => void call.joinSession(activeSession)} className="rounded-lg border border-blue-300 bg-white px-3 py-2 text-blue-800 dark:bg-slate-800 dark:text-blue-200">Reconnect voice</button>}
      <button type="button" disabled={ending} onClick={async () => {
        setEnding(true);
        try { await call.endSession(); } catch { /* Persistent error is shown below. */ }
        finally { setEnding(false); }
      }} className="inline-flex items-center gap-2 rounded-lg bg-red-700 px-3 py-2 font-medium text-white disabled:opacity-50"><PhoneOff size={16} />{ending ? 'Ending…' : 'End call'}</button>
    </div>}
    {activeSession && voice.error && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">{voice.error}</p>}
    {activeSession && voice.playbackBlocked && <button type="button" onClick={() => void voice.retryPlayback()} className="mt-2 rounded-lg border border-amber-400 bg-white px-3 py-2 text-sm font-medium text-amber-900 dark:bg-slate-800 dark:text-amber-200">Enable call audio</button>}
    {call.sessionError && <div role="alert" className="mt-2 flex items-center gap-3 text-sm text-red-700 dark:text-red-300"><p>{call.sessionError}</p><button type="button" onClick={call.clearSessionError} className="underline">Dismiss</button></div>}
  </section>;
}
