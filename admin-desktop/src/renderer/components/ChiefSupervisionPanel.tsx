import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowRight, CheckCircle2, RefreshCw, Shield, Users } from 'lucide-react';
import type { ChiefSupervisionDashboard } from '../../shared/incidentIntake';

const time = (value: string) => new Date(value).toLocaleString('en-PH', {
  timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

export default function ChiefSupervisionPanel({ actorId }: { actorId?: string }) {
  const [data, setData] = useState<ChiefSupervisionDashboard | null>(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(false);
  const request = useRef(false);
  const refresh = async () => {
    if (!actorId || request.current) return;
    request.current = true; setRefreshing(true);
    try {
      const next = await window.api.getChiefSupervisionDashboard(actorId);
      if (mounted.current) { setData(next); setError(''); }
    } catch { if (mounted.current) setError('Chief supervision could not refresh. Existing data may be out of date.'); }
    finally { request.current = false; if (mounted.current) setRefreshing(false); }
  };
  useEffect(() => {
    mounted.current = true;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15000);
    const changed = () => void refresh();
    window.addEventListener('chief-review-changed', changed);
    const unsubscribe = window.api.onIncidentUpdated(changed);
    return () => { mounted.current = false; window.clearInterval(timer); window.removeEventListener('chief-review-changed', changed); unsubscribe(); };
  }, [actorId]);
  const shortages = data?.capacity.filter(station => station.waiting_reports > 0 && station.available_responders === 0) || [];
  return <section aria-label="Chief supervision" className="mb-6 space-y-4 rounded-2xl border border-slate-300 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 sm:p-5">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="flex items-center gap-2 text-lg font-bold text-slate-950 dark:text-white"><Shield size={21} className="text-blue-700 dark:text-blue-300" />Chief supervision</h2>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-600 dark:text-slate-300">Lead urgent reviews, monitor delayed responses, and coordinate your station's teams and assistance.</p></div>
      <button type="button" disabled={refreshing} onClick={() => void refresh()} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-medium disabled:opacity-50 dark:border-slate-600 dark:text-white"><RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} />Refresh</button>
    </header>
    {error && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">{error}</p>}
    {!data ? <p role="status" className="text-sm text-slate-600 dark:text-slate-300">{error ? 'Use the Incidents screen while supervision is unavailable.' : 'Loading Chief responsibilities…'}</p> : <>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[['Chief reviews', data.urgent_cases.length], ['Delayed responses', data.delayed_responses.length], ['Assistance requests', data.assistance_requests.length], ['Capacity alerts', shortages.length + data.resource_conflicts.length]].map(([label, count]) => <div key={String(label)} className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800"><p className="text-xs font-semibold text-slate-600 dark:text-slate-300">{label}</p><p className="mt-1 text-2xl font-bold tabular-nums text-slate-950 dark:text-white">{count}</p></div>)}
      </div>
      <div className="grid min-w-0 gap-4 xl:grid-cols-2">
        <section aria-label="Urgent Chief review queue" className="min-w-0 rounded-xl border border-red-200 dark:border-red-900">
          <h3 className="flex items-center gap-2 border-b border-red-200 px-4 py-3 font-semibold text-red-950 dark:border-red-900 dark:text-red-100"><AlertTriangle size={17} />Urgent reviews</h3>
          <div className="max-h-[28rem] space-y-3 overflow-y-auto p-3" tabIndex={0} aria-label="Urgent review cases">
            {!data.urgent_cases.length && <p className="p-2 text-sm text-slate-600 dark:text-slate-300">No urgent Chief reviews are open.</p>}
            {data.urgent_cases.map(item => <article key={item.id} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
              <div className="flex flex-wrap items-center justify-between gap-2"><Link to={`/incidents/${item.id}?tab=management`} className="font-semibold text-blue-700 underline dark:text-blue-300">{item.reference || 'Open incident'}</Link>
                <span className={`rounded-md px-2 py-1 text-xs font-semibold ${item.status === 'acknowledged' ? 'bg-emerald-100 text-emerald-950' : 'bg-red-100 text-red-950'}`}>{item.status === 'admin_fallback' ? 'Admin follow-up' : 'Chief assigned'}</span></div>
              <p className="mt-2 line-clamp-2 break-words text-sm text-slate-900 dark:text-slate-100">{item.description || 'Report details available in the incident record.'}</p>
              <p className="mt-2 text-xs leading-5 text-slate-600 dark:text-slate-300">{item.station || 'No receiving station'} · Lead: {item.lead_name || 'Chief unavailable'}<br />{`Escalated ${time(item.raised_at)}`}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link to={`/incidents/${item.id}?tab=management`} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-medium text-slate-800 dark:border-slate-600 dark:text-white">Open incident<ArrowRight size={14} /></Link></div>
            </article>)}
          </div>
          <p className="border-t border-red-200 px-4 py-3 text-xs leading-5 text-slate-600 dark:border-red-900 dark:text-slate-300">The assigned Chief can act immediately. The Desk Officer remains able to assist. Responders are selected explicitly in the incident record.</p>
        </section>
        <section aria-label="Teams and station capacity" className="min-w-0 rounded-xl border border-slate-200 dark:border-slate-700">
          <h3 className="flex items-center gap-2 border-b border-slate-200 px-4 py-3 font-semibold text-slate-950 dark:border-slate-700 dark:text-white"><Users size={17} />Teams and resources</h3>
          <div className="space-y-3 p-3">{data.capacity.map(station => <div key={station.id} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700"><h4 className="font-semibold text-slate-950 dark:text-white">{station.name}</h4>
            <dl className="mt-3 grid grid-cols-2 gap-3 text-sm"><div><dt className="text-slate-600 dark:text-slate-300">Available responders</dt><dd className="font-bold text-slate-950 dark:text-white">{station.available_responders}</dd></div><div><dt className="text-slate-600 dark:text-slate-300">Available resources</dt><dd className="font-bold text-slate-950 dark:text-white">{station.available_resources}</dd></div><div><dt className="text-slate-600 dark:text-slate-300">Active teams</dt><dd className="font-bold text-slate-950 dark:text-white">{station.active_teams}</dd></div><div><dt className="text-slate-600 dark:text-slate-300">Reports awaiting dispatch</dt><dd className="font-bold text-slate-950 dark:text-white">{station.waiting_reports}</dd></div></dl>
            {station.waiting_reports > 0 && station.available_responders === 0 && <p className="mt-3 text-sm font-semibold text-amber-900 dark:text-amber-200">Reports are waiting with no available responders. Review allocation or request assistance.</p>}</div>)}
            {data.resource_conflicts.map(item => <Link key={`${item.kind}:${item.item_id}`} to={`/incidents/${item.incident_id}?tab=management`} className="block rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-950">{item.name || item.kind} is held by {item.incident_count} active incidents. Review the assignments.</Link>)}
            <Link to="/agencies" className="inline-flex min-h-10 items-center gap-2 text-sm font-semibold text-blue-700 underline dark:text-blue-300">Manage station resources<ArrowRight size={14} /></Link>
          </div>
        </section>
        <section className="rounded-xl border border-slate-200 p-4 dark:border-slate-700"><h3 className="font-semibold text-slate-950 dark:text-white">Delayed response starts</h3><p className="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">Assigned for at least 15 minutes without a recorded response start.</p>
          <ul className="mt-3 max-h-60 space-y-2 overflow-y-auto">{data.delayed_responses.map(item => <li key={item.id}><Link to={`/incidents/${item.id}?tab=management`} className="block rounded-lg border border-amber-200 p-3 text-sm text-slate-900 hover:bg-amber-50 dark:text-white"><strong>{item.reference || 'Incident'}</strong><span className="mt-1 block text-xs text-slate-600 dark:text-slate-300">Assigned {time(item.assigned_at)}</span></Link></li>)}</ul>
          {!data.delayed_responses.length && <p className="mt-3 flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300"><CheckCircle2 size={15} />No delayed response starts recorded.</p>}
        </section>
        <section className="rounded-xl border border-slate-200 p-4 dark:border-slate-700"><h3 className="font-semibold text-slate-950 dark:text-white">Assistance needing coordination</h3>
          <ul className="mt-3 max-h-60 space-y-2 overflow-y-auto">{data.assistance_requests.map(item => <li key={item.id}><Link to={`/incidents/${item.incident_id}?tab=backups`} className="block rounded-lg border border-slate-200 p-3 text-sm text-slate-900 dark:border-slate-700 dark:text-white"><strong>{item.reference || 'Incident'} · Request #{item.id}</strong><span className="mt-1 block text-xs capitalize text-slate-600 dark:text-slate-300">{item.status}{item.overdue ? ' · Follow-up needed' : ''} · {time(item.created_at)}</span></Link></li>)}</ul>
          {!data.assistance_requests.length && <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">No open assistance requests in your scope.</p>}
        </section>
      </div>
    </>}
  </section>;
}
