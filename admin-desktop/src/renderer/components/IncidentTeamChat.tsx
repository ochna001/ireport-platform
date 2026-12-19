import { useEffect, useRef, useState } from 'react';
import { MessagesSquare, Send } from 'lucide-react';
import type { TeamChatMessage } from '../../shared/incidentChat';

function chatError(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : String(error);
  if (/not assigned to your team|permission denied/i.test(message)) {
    return { denied: true, message: 'Team chat is available to Admin and staff assigned to this incident.' };
  }
  if (/sign in|account unavailable/i.test(message)) {
    return { denied: true, message: 'Sign in again to open team chat.' };
  }
  if (/read only|team has been released/i.test(message)) {
    return { denied: false, message: 'Team chat is read only for this incident.' };
  }
  return { denied: false, message: fallback };
}

export default function IncidentTeamChat({ incidentId, readOnly }: {
  incidentId: string; readOnly: boolean;
}) {
  const [rows, setRows] = useState<TeamChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [loadError, setLoadError] = useState<ReturnType<typeof chatError> | null>(null);
  const [sendError, setSendError] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const pending = useRef<{ body: string; key: string } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const followBottom = useRef(true);

  useEffect(() => {
    let active = true;
    let busy = false;
    const load = async () => {
      if (busy) return;
      busy = true;
      try {
        const data = await window.api.getTeamMessages(incidentId);
        if (active) { setRows(data); setLoadError(null); }
      } catch (error) {
        if (active) {
          const failure = chatError(error, 'Could not load team chat. Check your connection and try again.');
          if (failure.denied) setRows([]);
          setLoadError(failure);
        }
      } finally {
        busy = false;
        if (active) setLoading(false);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [incidentId, refreshKey]);

  useEffect(() => {
    if (followBottom.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [rows]);

  async function send(body: string, clientMessageId?: string) {
    if (!body || sending || readOnly || loadError?.denied) return;
    if (!clientMessageId && pending.current?.body !== body) pending.current = { body, key: crypto.randomUUID() };
    setSending(true);
    setSendError('');
    try {
      await window.api.sendTeamMessage({ incidentId, body, clientMessageId: clientMessageId ?? pending.current!.key });
      if (!clientMessageId) { pending.current = null; setDraft(''); }
      followBottom.current = true;
      setRefreshKey(key => key + 1);
    } catch (error) {
      setSendError(chatError(error, 'Could not confirm delivery. Try sending again.').message);
    } finally {
      setSending(false);
    }
  }

  const content = <>
    <div ref={list} role="log" aria-label="Team messages" onScroll={() => {
      if (list.current) followBottom.current = list.current.scrollHeight - list.current.scrollTop - list.current.clientHeight < 80;
    }} className="min-h-80 max-h-[60vh] flex-1 space-y-3 overflow-y-auto bg-slate-50/70 p-5 dark:bg-slate-950/30">
      {loading && <p className="text-sm text-slate-500">Loading team chat…</p>}
      {loadError && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">{loadError.message}</p>}
      {!loading && !loadError && rows.length === 0 && <p className="py-16 text-center text-sm text-slate-500">No team messages yet.</p>}
      {rows.map(message => <article key={message.id} className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-800">
        <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">{message.sender_name}{message.was_lead && <span className="rounded bg-blue-100 px-2 text-blue-800 dark:bg-blue-900 dark:text-blue-100">Lead</span>}<span className="font-normal text-slate-500 dark:text-slate-400">{message.sender_role} · {message.station_name || 'Admin'}</span></div>
        {message.delivery_state && <p className="text-xs text-amber-700 dark:text-amber-300">{message.delivery_state === 'queued_locally' ? 'Saved on this PC · Waiting to send' : 'Could not send · Check your assignment and retry'}</p>}
        {message.delivery_state === 'failed' && message.client_message_id && !readOnly && <button type="button" disabled={sending} onClick={() => void send(message.body, message.client_message_id!)} className="text-sm font-semibold text-blue-600 dark:text-blue-300">Retry message</button>}
        <p className="whitespace-pre-wrap break-words py-1 text-sm">{message.body}</p>
        <time dateTime={message.created_at} className="text-xs text-slate-500 dark:text-slate-400">{new Date(message.created_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>
      </article>)}
    </div>
    {sendError && <p role="alert" className="px-4 py-2 text-sm text-red-700 dark:text-red-300">{sendError}</p>}
    {readOnly
      ? <p className="border-t border-slate-200 p-4 text-sm text-slate-500 dark:border-slate-700">Team chat is read only for this incident.</p>
      : !loadError?.denied && <form onSubmit={event => { event.preventDefault(); void send(draft.trim()); }} className="border-t border-slate-200 p-4 dark:border-slate-700">
        <label htmlFor="team-chat-message" className="mb-2 block text-sm font-medium">Message the incident team</label>
        <div className="flex items-end gap-3">
          <textarea id="team-chat-message" placeholder="Message the team…" maxLength={2000} rows={3} value={draft} disabled={sending} onChange={event => setDraft(event.target.value)} className="min-w-0 flex-1 resize-y rounded-xl border border-slate-300 bg-transparent p-3 text-sm focus:ring-2 focus:ring-blue-500 dark:border-slate-600" />
          <button type="submit" disabled={loading || sending || !draft.trim()} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-blue-700 px-4 py-3 text-sm font-semibold text-white focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50"><Send size={16} aria-hidden="true" />{sending ? 'Sending…' : 'Send'}</button>
        </div>
      </form>}
  </>;

  return <section aria-label="Team chat" className="flex min-h-[520px] min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
    <header className="flex gap-3 border-b border-slate-200 p-5 dark:border-slate-700">
      <MessagesSquare className="mt-1 shrink-0 text-blue-600" size={22} aria-hidden="true" />
      <div><h2 className="font-semibold text-slate-900 dark:text-white">Team chat</h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Staff only. Dispatch, assigned responders and backup teams share this conversation.</p></div>
    </header>
    {content}
  </section>;

}
