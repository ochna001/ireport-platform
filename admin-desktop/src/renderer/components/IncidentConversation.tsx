import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MessageCircle, RefreshCcw, Send } from 'lucide-react';
import type { IncidentChatMessage } from '../../shared/incidentChat';
import { readMediaTimestamp } from './ReportMediaTimestamp';
import { readReportPhotoProvenance, ReportPhotoProvenance } from './ReportPhotoProvenance';

export default function IncidentConversation({ incidentId, actorId, reporterId, readOnly = false, focusRequest = 0, draft, onDraftChange }: {
  incidentId: string; actorId?: string | null; reporterId?: string | null; focusRequest?: number;
  readOnly?: boolean; draft?: string; onDraftChange?: (value: string) => void;
}) {
  const [messages, setMessages] = useState<IncidentChatMessage[]>([]);
  const [localBody, setLocalBody] = useState('');
  const body = draft ?? localBody;
  const setBody = (value: string) => { setLocalBody(value); onDraftChange?.(value); };
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [sendError, setSendError] = useState('');
  const [closedOnServer, setClosedOnServer] = useState(false);
  const conversationClosed = readOnly || closedOnServer;
  const [refreshKey, setRefreshKey] = useState(0);
  const attempt = useRef<{ id: string; body: string } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const followBottom = useRef(true);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    setClosedOnServer(false);
  }, [incidentId, readOnly]);

  useEffect(() => {
    if (focusRequest > 0 && actorId && reporterId && !conversationClosed) {
      composer.current?.focus();
      composer.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    }
  }, [focusRequest, actorId, reporterId, conversationClosed]);

  useEffect(() => {
    if (!actorId || !reporterId) { setLoading(false); return; }
    let active = true;
    let busy = false;
    const load = async () => {
      if (busy) return;
      busy = true;
      try {
        const data = await window.api.getIncidentMessages({ incidentId, actorId });
        if (active) { setMessages(data); setError(''); }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Could not refresh messages. Your draft is preserved.');
      } finally {
        busy = false;
        if (active) setLoading(false);
      }
    };
    void load();
    // Electron keeps the database client in the main process. Poll independently
    // of AI so messages remain usable when the model worker is unavailable.
    const timer = window.setInterval(() => void load(), 4000);
    const focus = () => void load();
    window.addEventListener('focus', focus);
    return () => { active = false; clearInterval(timer); window.removeEventListener('focus', focus); };
  }, [incidentId, actorId, reporterId, refreshKey]);

  useEffect(() => {
    if (followBottom.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [messages]);

  const handleSendError = (err: unknown, fallback: string) => {
    if (!mounted.current) return;
    const message = err instanceof Error ? err.message : fallback;
    if (/this conversation is closed/i.test(message)) {
      setClosedOnServer(true);
      setSendError('');
    } else {
      setSendError(message);
    }
  };

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const text = body.trim();
    if (conversationClosed || !actorId || !reporterId || !text || sending || text.length > 2000) return;
    if (!attempt.current || attempt.current.body !== text) attempt.current = { id: crypto.randomUUID(), body: text };
    setSending(true); setSendError('');
    try {
      const message = await window.api.sendIncidentMessage({
        incidentId, actorId, clientMessageId: attempt.current.id, body: text,
      });
      if (!mounted.current) return;
      setMessages(current => [...current.filter(item => item.id !== message.id), message]
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)));
      setBody(''); attempt.current = null; followBottom.current = true;
      setRefreshKey(key => key + 1);
    } catch (err) {
      handleSendError(err, 'Could not confirm delivery. Retry with your preserved draft.');
    } finally {
      if (mounted.current) setSending(false);
    }
  };

  const renderAttachment = (message: IncidentChatMessage, url: string) => {
    const photo = message.photo_provenance_by_url?.[url];
    const provenance = message.sender_role === 'resident' && photo
      ? readReportPhotoProvenance(photo.photo_source, photo.gallery_upload_reason, readMediaTimestamp(photo.captured_at), message.created_at)
      : undefined;
    return <a key={url} href={url} target="_blank" rel="noreferrer" aria-label="Open conversation attachment" className="block w-fit">
      <img src={url} alt="Conversation attachment" loading="lazy" className="mt-2 max-h-64 max-w-full rounded-lg object-contain" />
      {provenance && <span className="mt-1 block"><ReportPhotoProvenance provenance={provenance} showReason /></span>}
    </a>;
  };

  const renderBody = (message: IncidentChatMessage) => message.body.split(/(https?:\/\/[^\s<>"']+)/gi).map((part, index) => {
    if (!/^https?:\/\//i.test(part)) return <span key={index}>{part}</span>;
    const url = part.replace(/[.,!?;:)\]]+$/g, '');
    const punctuation = part.slice(url.length);
    let image = false;
    try { image = /\.(?:avif|bmp|gif|jpe?g|png|webp)$/i.test(new URL(url).pathname); } catch { /* Keep other URLs as links. */ }
    return <span key={index} className={image ? 'block' : undefined}>
      {image ? !message.media_urls?.includes(url) && renderAttachment(message, url)
        : <a href={url} target="_blank" rel="noreferrer" className="break-all underline">{url}</a>}
      {punctuation}
    </span>;
  });

  const retryMessage = async (message: IncidentChatMessage) => {
    if (conversationClosed || !actorId || !message.client_message_id || sending) return;
    setSending(true); setSendError('');
    try {
      await window.api.sendIncidentMessage({ incidentId, actorId,
        clientMessageId: message.client_message_id, body: message.body, mediaUrls: message.media_urls });
      if (mounted.current) setRefreshKey(key => key + 1);
    } catch (err) {
      handleSendError(err, 'Message could not be sent.');
    } finally { if (mounted.current) setSending(false); }
  };

  return (
    <section className="flex min-h-[520px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900" aria-label="Resident conversation">
      <header className="flex items-start justify-between gap-3 border-b border-slate-200 p-5 dark:border-slate-700">
        <div className="flex gap-3">
          <MessageCircle className="mt-1 text-teal-600" size={22} aria-hidden="true" />
          <div><h2 className="font-semibold text-slate-900 dark:text-white">Resident conversation</h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{conversationClosed ? 'Review messages exchanged with the resident.' : 'Message the resident directly about this incident. Agent K does not reply in this conversation.'}</p></div>
        </div>
        <button type="button" aria-label="Refresh messages" onClick={() => setRefreshKey(key => key + 1)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-teal-500 dark:hover:bg-slate-800"><RefreshCcw size={18} /></button>
      </header>
      {!reporterId || !actorId ? <p className="p-6 text-sm text-slate-500">{!reporterId ? 'This report has no linked resident account to contact.' : 'Sign in to open this conversation.'}</p> : <>
        <div ref={list} role="log" aria-label="Messages" aria-live="polite" aria-relevant="additions" onScroll={() => {
          const node = list.current;
          if (node) followBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
        }} className="max-h-[60vh] min-h-80 flex-1 space-y-4 overflow-y-auto bg-slate-50/70 p-5 dark:bg-slate-950/30">
          {loading && <p className="text-sm text-slate-500">Loading conversation…</p>}
          {!loading && messages.length === 0 && <p className="py-16 text-center text-sm text-slate-500">{conversationClosed ? 'No messages were recorded.' : 'No messages yet. Send an update or ask the resident a question.'}</p>}
          {messages.map(message => <article key={message.id} className={`flex ${message.sender_role === 'dispatcher' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] rounded-2xl px-4 py-3 ${message.sender_role === 'dispatcher' ? 'bg-teal-700 text-white' : 'border border-slate-200 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100'}`}>
              <p className="mb-1 text-xs font-semibold opacity-80">{message.sender_role === 'dispatcher' ? 'Dispatch team' : message.sender_role === 'resident' ? 'Resident' : message.sender_role === 'responder' ? 'Field responder' : 'Agent K'}{message.legacy ? ' · Earlier report update' : ''}</p>
              <div className="whitespace-pre-wrap break-words text-sm leading-relaxed">{renderBody(message)}</div>
              {[...new Set(message.media_urls || [])].map(url => renderAttachment(message, url))}
              <time dateTime={message.created_at} className="mt-2 block text-[11px] opacity-70">{new Date(message.created_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>
              {message.delivery_state && <p className="mt-1 text-xs font-semibold">{conversationClosed ? 'Not sent · conversation closed' : message.delivery_state === 'queued_locally' ? 'Queued locally · waiting for connection' : 'Not sent · check the error and retry'}</p>}
              {!conversationClosed && message.delivery_state === 'failed' && <button type="button" disabled={sending} onClick={() => void retryMessage(message)} className="mt-2 rounded-md border border-white/50 px-3 py-1 text-xs font-semibold focus-visible:ring-2 focus-visible:ring-white">Retry message</button>}
            </div>
          </article>)}
        </div>
        {((!conversationClosed && sendError) || error) && <p role="alert" className="border-t border-amber-200 bg-amber-50 px-5 py-3 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-200">{(!conversationClosed && sendError) || error}</p>}
        {conversationClosed ? <p role="status" className="border-t border-slate-200 p-4 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">This conversation is closed. You can review previously sent messages.</p> : <form onSubmit={send} className="border-t border-slate-200 p-4 dark:border-slate-700">
          <label htmlFor="incident-chat-message" className="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-200">Message to resident</label>
          <div className="flex items-end gap-3"><textarea ref={composer} id="incident-chat-message" value={body} onChange={event => setBody(event.target.value)} disabled={sending} maxLength={2000} rows={3} placeholder="Type an update or question…" className="min-w-0 flex-1 resize-y rounded-xl border border-slate-300 bg-transparent p-3 text-sm dark:border-slate-600 dark:text-white focus:ring-2 focus:ring-teal-500" />
            <button type="submit" disabled={!body.trim() || body.trim().length > 2000 || sending || loading} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-teal-700 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-teal-500"><Send size={16} />{sending ? 'Sending…' : 'Send'}</button></div>
          {body.trim().length > 2000 && <p role="alert" className="mt-2 text-sm text-amber-800 dark:text-amber-200">Your draft is preserved. Shorten it to 2,000 characters before sending.</p>}
          <p className="mt-2 text-xs text-slate-500">{body.length}/2000 · Conversation messages do not automatically change report facts or dispatch decisions.</p>
        </form>}
      </>}
    </section>
  );
}
