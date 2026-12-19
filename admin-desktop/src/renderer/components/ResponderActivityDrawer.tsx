import { Activity, ArrowRight, ChevronLeft, ChevronRight, Loader2, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ResponderActivity } from '../../shared/responderActivity';
import { Drawer } from './ui/Drawer';
import { getIncidentStatus } from '../utils/incidentStatus';

interface Props { responderId: string; name: string; actorId: string; onClose: () => void }
const dateLabel = (value: string) => new Date(value).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' });
const initialFilters = { from: '', to: '', search: '', kind: '' };
const fieldClass = 'min-h-10 w-full min-w-0 rounded-lg border border-border-token bg-surface px-3 text-sm text-fg-default focus:outline-none focus:ring-2 focus:ring-blue-500';

export default function ResponderActivityDrawer({ responderId, name, actorId, onClose }: Props) {
  const navigate = useNavigate();
  const [data, setData] = useState<ResponderActivity | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState(initialFilters);
  const [filters, setFilters] = useState(initialFilters);
  const [tab, setTab] = useState<'activity' | 'incidents'>('activity');
  const [page, setPage] = useState(0);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);
    const from = filters.from ? new Date(`${filters.from}T00:00:00`).toISOString() : undefined;
    const end = filters.to ? new Date(`${filters.to}T00:00:00`) : null;
    if (end) end.setDate(end.getDate() + 1);
    window.api.getResponderActivity({ actorId, responderId, from, to: end?.toISOString(), search: filters.search, kind: tab === 'activity' ? filters.kind : undefined, offset: page * 25 })
      .then(result => { if (!cancelled) setData(result); })
      .catch(err => { if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load responder history.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [actorId, responderId, filters, page, refresh, tab]);

  const openIncident = (id: string) => { onClose(); navigate(`/incidents/${id}`); };
  const total = tab === 'activity' ? data?.events_total || 0 : data?.incidents_total || 0;
  const pageCount = Math.max(1, Math.ceil(total / 25));

  return <Drawer isOpen onClose={onClose} title={`${name || 'Responder'} · Activity`} description="Assignments and recorded individual / team actions" icon={<Activity className="h-5 w-5 text-blue-600 dark:text-blue-300" />} size="lg">
    <div className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 text-sm text-fg-muted">
          <p className="break-words font-semibold text-fg-strong">{data?.profile.agency || 'Responder'}{data?.profile.station ? ` · ${data.profile.station}` : ''}</p>
          {data && <p className="mt-1">Roster status: <span className="capitalize">{data.profile.status || 'Not recorded'}</span>{data.profile.disabled ? ' · Account disabled' : ''}</p>}
        </div>
        <button type="button" disabled={loading} onClick={() => setRefresh(value => value + 1)} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border-token px-3 text-sm font-semibold text-fg-default hover:bg-surface-subtle disabled:opacity-50"><RefreshCw size={15} className={loading ? 'animate-spin' : ''} />Refresh</button>
      </div>

      {data && <section aria-labelledby="responder-current-title" className="rounded-xl border border-blue-200 bg-blue-50/50 p-4 dark:border-blue-900 dark:bg-blue-950/20">
        <h2 id="responder-current-title" className="text-sm font-semibold text-fg-strong">Current assignments <span className="ml-1 text-fg-muted">({data.current.length})</span></h2>
        {data.current.length ? <ul className="mt-3 space-y-3">{data.current.map(item => <li key={item.incident_id} className="rounded-lg border border-border-token bg-surface p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><button type="button" onClick={() => openIncident(item.incident_id)} className="break-all text-left text-sm font-semibold text-blue-700 hover:underline dark:text-blue-300">{item.reference || item.incident_id}</button><span className="text-xs font-medium text-fg-muted">{getIncidentStatus(item.incident_status).label}</span></div>
          <p className="mt-1 break-words text-xs leading-5 text-fg-muted">{item.station || 'Station not recorded'} · {item.role === 'lead' ? 'Primary team' : 'Supporting team'}</p>
          <p className="mt-2 text-xs font-medium text-fg-default">{item.report_completed ? 'Individual accomplishment recorded · Awaiting team release' : item.arrived ? 'Individual arrival recorded' : 'Individual arrival not recorded'}</p>
        </li>)}</ul> : <p className="mt-2 text-sm text-fg-muted">No active response assignments recorded.</p>}
      </section>}

      <div className="flex flex-wrap gap-1 rounded-lg border border-border-token p-1" aria-label="Responder history view">
        {([{ id: 'activity', label: 'Activity timeline' }, { id: 'incidents', label: 'Past incidents' }] as const).map(item => <button key={item.id} type="button" aria-pressed={tab === item.id} onClick={() => { setTab(item.id); setPage(0); }} className={`min-h-10 flex-1 rounded-md px-3 text-sm font-semibold ${tab === item.id ? 'bg-blue-600 text-white' : 'text-fg-muted hover:bg-surface-subtle'}`}>{item.label}</button>)}
      </div>

      <form onSubmit={event => { event.preventDefault(); if (draft.from && draft.to && draft.from > draft.to) { setError('The end date must be on or after the start date.'); return; } setFilters({ ...draft }); setPage(0); }} className="grid min-w-0 gap-3 rounded-xl border border-border-token bg-surface-subtle p-3 sm:grid-cols-2">
        <label className="min-w-0 text-xs font-medium text-fg-muted">{tab === 'activity' ? 'Activity from' : 'Last activity from'}<input aria-label="Activity from date" type="date" value={draft.from} onChange={event => setDraft({ ...draft, from: event.target.value })} className={`mt-1 ${fieldClass}`} /></label>
        <label className="min-w-0 text-xs font-medium text-fg-muted">Through<input aria-label="Activity through date" type="date" min={draft.from || undefined} value={draft.to} onChange={event => setDraft({ ...draft, to: event.target.value })} className={`mt-1 ${fieldClass}`} /></label>
        <label className="min-w-0 text-xs font-medium text-fg-muted">Incident reference<input type="search" value={draft.search} maxLength={100} onChange={event => setDraft({ ...draft, search: event.target.value })} placeholder="Search INC-…" className={`mt-1 ${fieldClass}`} /></label>
        {tab === 'activity' && <label className="min-w-0 text-xs font-medium text-fg-muted">Activity type<select value={draft.kind} onChange={event => setDraft({ ...draft, kind: event.target.value })} className={`mt-1 ${fieldClass}`}><option value="">All activities</option><option value="assignment">Assignments</option><option value="arrival">Individual progress / arrival</option><option value="report">Accomplishment reports</option><option value="release">Releases / removal</option><option value="team">Other team changes</option></select></label>}
        <div className="flex flex-wrap gap-2 sm:col-span-2"><button type="submit" className="min-h-10 rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white hover:bg-blue-700">Apply filters</button><button type="button" onClick={() => { setDraft(initialFilters); setFilters(initialFilters); setPage(0); setRefresh(value => value + 1); }} className="min-h-10 rounded-lg border border-border-token px-3 text-sm font-medium text-fg-default hover:bg-surface">Clear</button></div>
      </form>

      <p className="text-xs leading-5 text-fg-muted">Individual events describe this responder’s recorded actions. Team events describe roster or operational changes. Older records may lack an actor, station, or individual arrival. Current assignments are shown independently of these filters.</p>
      {loading && <p role="status" className="flex items-center justify-center gap-2 py-8 text-sm text-fg-muted"><Loader2 size={18} className="animate-spin" />Loading recorded activity…</p>}
      {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">{error}</p>}
      {!loading && data && <>
        {tab === 'activity' ? <ol aria-label="Responder activity timeline" className="space-y-3">{data.events.map(item => <li key={item.id} className="min-w-0 rounded-xl border border-border-token bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><span className={`rounded-md px-2 py-1 text-xs font-semibold ${item.scope === 'individual' ? 'bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'}`}>{item.scope === 'individual' ? 'Individual action' : 'Team event'}</span><time dateTime={item.created_at} className="text-xs text-fg-muted">{dateLabel(item.created_at)}</time></div>
          <h3 className="mt-3 break-words text-sm font-semibold text-fg-strong">{item.label}</h3>
          <p className="mt-1 break-words text-xs leading-5 text-fg-muted">Recorded by {item.actor_label}{item.station ? ` · ${item.station}` : ''}</p>
          {item.notes && <p className="mt-2 whitespace-pre-line break-words text-sm leading-6 text-fg-default">{item.notes}</p>}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border-token pt-3"><button type="button" onClick={() => openIncident(item.incident_id)} className="inline-flex min-h-10 items-center gap-2 break-all text-left text-xs font-semibold text-blue-700 hover:underline dark:text-blue-300">{item.reference || 'Open incident'}<ArrowRight size={14} className="shrink-0" /></button><span className="text-xs text-fg-muted">Current incident: {getIncidentStatus(item.incident_status).label}</span></div>
        </li>)}</ol> : <ul aria-label="Responder incident history" className="space-y-3">{data.incidents.map(item => <li key={item.incident_id} className="min-w-0 rounded-xl border border-border-token p-4"><div className="flex flex-wrap items-center justify-between gap-2"><button type="button" onClick={() => openIncident(item.incident_id)} className="inline-flex min-h-10 items-center gap-2 break-all text-left text-sm font-semibold text-blue-700 hover:underline dark:text-blue-300">{item.reference || 'Open incident'}<ArrowRight size={14} /></button><span className={`rounded-md px-2 py-1 text-xs font-semibold ${getIncidentStatus(item.status).badge}`}>{getIncidentStatus(item.status).label}</span></div><p className="mt-2 break-words text-sm leading-6 text-fg-default">{item.description || 'No description recorded.'}</p><p className="mt-2 break-words text-xs leading-5 text-fg-muted">{item.stations || 'Station not recorded'} · {item.roles ? item.roles.split(', ').map(role => role === 'lead' ? 'Primary team' : role === 'supporting' ? 'Supporting team' : role).join(', ') : 'Team role not recorded'}</p><p className="mt-2 text-xs leading-5 text-fg-muted">First recorded: {dateLabel(item.first_recorded_at)}<br />Last activity: {dateLabel(item.last_activity_at)}</p></li>)}</ul>}
        {!total && <p className="rounded-xl border border-dashed border-border-token p-8 text-center text-sm text-fg-muted">No {tab === 'activity' ? 'recorded activities' : 'recorded incidents'} match these filters.</p>}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-token pt-4"><p className="text-xs text-fg-muted">{total} {tab === 'activity' ? 'events' : 'incidents'} · Page {page + 1} of {pageCount}</p><div className="flex gap-2"><button type="button" aria-label="Previous history page" disabled={page === 0} onClick={() => setPage(value => value - 1)} className="rounded-lg border border-border-token p-2.5 text-fg-default disabled:opacity-40"><ChevronLeft size={18} /></button><button type="button" aria-label="Next history page" disabled={page + 1 >= pageCount} onClick={() => setPage(value => value + 1)} className="rounded-lg border border-border-token p-2.5 text-fg-default disabled:opacity-40"><ChevronRight size={18} /></button></div></div>
      </>}
    </div>
  </Drawer>;
}
