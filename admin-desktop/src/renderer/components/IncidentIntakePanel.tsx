import { formatAdminLabel } from '../utils/sessionScope';
import { useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle, ArrowRightLeft, Building2, ChevronDown, History, Info, MessageSquare, Users } from 'lucide-react';
import type { IncidentIntake, IntakeStation } from '../../shared/incidentIntake';

export default function IncidentIntakePanel({ incidentId, actorId, stationId, isMain, accountRole, operationallyAssigned, teamAssigned = false, assignedTeamLabel, assignedStationName, operationallyReleased = false, actionsDisabled = false, stations, onChanged, onAssign, onCollaborate, onChat, onLoaded, children }: {
  incidentId: string; actorId?: string; stationId?: number; isMain: boolean; accountRole?: string;
  operationallyAssigned: boolean; teamAssigned?: boolean; operationallyReleased?: boolean; actionsDisabled?: boolean;
  assignedTeamLabel?: string; assignedStationName?: string;
  stations: { id: number; name: string; intake_enabled?: boolean; agencies?: { short_name: string } }[];
  onChanged: () => void; onAssign: (station: IntakeStation, acceptRevision?: number, overrideReason?: string) => void;
  onCollaborate: () => void; onChat?: () => void; onLoaded?: (route: IncidentIntake | null) => void;
  children?: ReactNode;
}) {
  const [route, setRoute] = useState<IncidentIntake | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [target, setTarget] = useState('');
  const [notes, setNotes] = useState('');
  const [chiefNotes, setChiefNotes] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    const load = async () => {
      if (!actorId) return;
      try {
        const result = await window.api.getIncidentIntake({ incidentId, actorId });
        if (active) { setRoute(result); setError(''); onLoaded?.(result); }
      } catch { if (active) setError('Could not refresh routing. Reconnect and try again.'); }
      finally { if (active) setLoading(false); }
    };
    void load(); const timer = window.setInterval(() => void load(), 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [incidentId, actorId, refresh, onLoaded]);
  const responsibleStation = route?.owner_station || route?.target_station;
  const responsibleStationName = assignedStationName || responsibleStation?.name;
  const owns = isMain || (!!stationId && (route?.owner_station_id === stationId || route?.target_station_id === stationId));
  const chiefReview = route?.chief_review;
  const changed = () => { setRefresh(value => value + 1); onChanged(); window.dispatchEvent(new Event('dispatch-review-changed')); };
  const routeReport = async () => {
    if (!actorId || busy || !target) return;
    setBusy(true); setError('');
    try {
      await window.api.manageIncidentIntake({ incidentId, actorId, expectedRevision: route?.revision || 0,
        action: 'route', targetStationId: target === 'main' ? null : Number(target), notes: notes.trim() || undefined });
      setTarget(''); setNotes(''); changed();
    } catch (failure: any) { setError(failure?.message || 'Could not route the report. Refresh and retry.'); }
    finally { setBusy(false); }
  };
  const completeChiefReview = async () => {
    if (!actorId || !chiefReview || busy) return;
    setBusy(true); setError('');
    try {
      await window.api.manageChiefIncidentReview({ incidentId, actorId, action: 'complete',
        expectedRevision: chiefReview.revision, notes: chiefNotes.trim() });
      setChiefNotes(''); changed(); window.dispatchEvent(new Event('chief-review-changed'));
    } catch (failure: any) { setError(failure?.message || 'Could not save the Chief review. Refresh and retry.'); }
    finally { setBusy(false); }
  };
  const teamStatus = operationallyReleased ? 'Team released' : teamAssigned
    ? assignedTeamLabel ? `Assigned: ${assignedTeamLabel}` : 'Team assigned'
    : operationallyAssigned || responsibleStation ? 'Station assigned · Awaiting team' : 'Needs routing';
  if (loading) return <p role="status" className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">Loading report routing…</p>;
  return <section aria-label="Report routing" className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
    <div className="space-y-4 p-4 sm:p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300"><Building2 size={21} aria-hidden="true" /></span>
          <div className="min-w-0"><h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{responsibleStationName ? 'Responsible station' : 'Report routing'}</h2>
            <p className="mt-1 break-words text-base font-semibold text-slate-950 dark:text-white">{responsibleStationName || (operationallyAssigned ? 'Assigned station details unavailable' : 'Admin review queue')}</p>
          </div>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs font-semibold ${operationallyAssigned ? 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200' : 'bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'}`}>{teamStatus}</span>
      </header>
      <p className="text-sm leading-6 text-slate-600 dark:text-slate-300">{operationallyAssigned
        ? operationallyReleased ? 'The team is available for another incident. Previous assignments remain in the history.' : teamAssigned ? 'Manage the assigned team using the response controls.' : 'This station is assigned. Select responders and resources to build the response team.'
        : responsibleStation ? 'This station is responsible for the report. Select responders and resources to dispatch a team.' : 'Choose a station to handle this report.'}</p>
      {children}
      {!operationallyAssigned && route?.basis?.routing_mode === 'general_intake' && <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
        <AlertTriangle size={17} className="mt-0.5 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
        <div><p className="text-sm font-semibold text-amber-950 dark:text-amber-100">Response agency needs confirmation</p><p className="mt-1 text-sm leading-5 text-amber-900 dark:text-amber-200">Ask the resident for details, then dispatch from this station or transfer the report.</p></div>
      </div>}
      {!!route?.basis?.supporting_agencies?.length && <p className="text-sm text-slate-600 dark:text-slate-300"><span className="font-medium">Suggested assistance:</span> {route.basis.supporting_agencies.join(', ').toUpperCase()}</p>}
    {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">{error} <button type="button" className="font-semibold underline" onClick={() => setRefresh(value => value + 1)}>Refresh</button></p>}
    {chiefReview && chiefReview.status !== 'completed' && <section aria-label="Chief-led urgent review" className="space-y-2 rounded-xl border border-red-200 bg-red-50 p-4 dark:border-red-800 dark:bg-red-950/30">
      <h3 className="font-semibold text-red-950 dark:text-red-100">Urgent report · Chief supervision</h3>
      <p className="text-sm text-red-900 dark:text-red-200">{chiefReview.status === 'admin_fallback' ? 'No available Chief or receiving station. Admin follow-up is required; station staff can continue handling the report.' : `Assigned Chief: ${chiefReview.lead_name || 'Station Chief'}.`}</p>
      <p className="text-xs text-red-900 dark:text-red-200">Escalated for highest urgency. Work can proceed immediately; the Chief records a review outcome when appropriate.</p>
      {accountRole === 'Chief' && <><label className="block text-sm text-red-950 dark:text-red-100">Chief review outcome<textarea value={chiefNotes} maxLength={1000} onChange={event => setChiefNotes(event.target.value)} rows={2} className="mt-1 block w-full rounded-lg border border-red-300 bg-white p-2 text-slate-950 dark:bg-slate-900 dark:text-white" placeholder="Record decisions, resource coordination, or follow-up" /></label>
        <button type="button" disabled={busy || !chiefNotes.trim()} onClick={() => void completeChiefReview()} className="min-h-10 rounded-lg border border-red-500 bg-white px-3 text-sm font-semibold text-red-900 disabled:opacity-50 dark:bg-slate-900 dark:text-red-100">Save review outcome</button>
        <p className="text-xs text-red-900 dark:text-red-200">Saving a supervisory outcome does not resolve the incident or publish a report.</p></>}
    </section>}
    {owns && !actionsDisabled && <div className="flex flex-wrap gap-2">
      {!teamAssigned && !operationallyReleased && responsibleStation && <button type="button" disabled={busy} onClick={() => onAssign(responsibleStation)} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-50"><Users size={16} aria-hidden="true" />Assign team</button>}
      {onChat && <button type="button" onClick={onChat} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"><MessageSquare size={16} aria-hidden="true" />Message resident</button>}
      <button type="button" onClick={onCollaborate} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"><Users size={16} aria-hidden="true" />Request assistance</button>
    </div>}
    </div>
    {(!operationallyAssigned || !teamAssigned) && !operationallyReleased && !actionsDisabled && owns && <details className="group border-t border-slate-200 dark:border-slate-700" open={!responsibleStation}>
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800 sm:px-5 [&::-webkit-details-marker]:hidden"><ArrowRightLeft size={16} aria-hidden="true" />{responsibleStation ? 'Transfer report' : 'Choose responsible station'}<ChevronDown size={16} aria-hidden="true" className="ml-auto shrink-0 transition-transform group-open:rotate-180" /></summary>
      <div className="space-y-3 px-4 pb-4 sm:px-5">
      <p className="text-xs leading-5 text-slate-500 dark:text-slate-400">{responsibleStation ? 'Move responsibility to another station or return the report to Admin.' : 'Select the station that should handle this report.'}</p>
      <label className="block text-sm font-medium text-slate-800 dark:text-slate-100">Destination<select aria-label="Routing destination" value={target} onChange={event => setTarget(event.target.value)} className="mt-1 block min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white">
        <option value="">Choose destination</option><option value="main">Admin</option>{stations.filter(station => station.intake_enabled !== false && station.id !== responsibleStation?.id).map(station => <option key={station.id} value={station.id}>{station.agencies?.short_name?.toUpperCase()} · {station.name}</option>)}
      </select></label>
      <label className="block text-sm font-medium text-slate-800 dark:text-slate-100">Reason <span className="font-normal text-slate-500 dark:text-slate-400">({isMain ? 'optional' : 'required'})</span><textarea placeholder="Why should this report be handled elsewhere?" maxLength={1000} value={notes} onChange={event => setNotes(event.target.value)} className="mt-1 block min-h-20 w-full rounded-lg border border-slate-300 bg-white p-3 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white" /></label>
      <button type="button" disabled={busy || !target || (!isMain && !notes.trim())} onClick={() => void routeReport()} className="min-h-10 rounded-lg bg-sky-700 px-3 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Route report'}</button>
      </div>
    </details>}
    {(route?.basis?.reason || !!route?.history?.length) && <div className="divide-y divide-slate-200 border-t border-slate-200 bg-slate-50/70 dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-950/30">
      {route?.basis?.reason && <details className="group"><summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 py-3 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 sm:px-5 [&::-webkit-details-marker]:hidden"><Info size={15} aria-hidden="true" />Why it was routed here<ChevronDown size={15} aria-hidden="true" className="ml-auto shrink-0 transition-transform group-open:rotate-180" /></summary><div className="space-y-1 px-4 pb-4 text-sm leading-6 text-slate-600 dark:text-slate-300 sm:px-5"><p>{formatAdminLabel(route.basis.reason)}</p>{route.basis.fallback_reason && <p>{formatAdminLabel(route.basis.fallback_reason)}</p>}</div></details>}
      {!!route?.history?.length && <details className="group"><summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 py-3 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 sm:px-5 [&::-webkit-details-marker]:hidden"><History size={15} aria-hidden="true" />Routing history<span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs text-slate-700 dark:bg-slate-700 dark:text-slate-200">{route.history.length}</span><ChevronDown size={15} aria-hidden="true" className="ml-auto shrink-0 transition-transform group-open:rotate-180" /></summary><ol className="max-h-64 space-y-3 overflow-y-auto px-4 pb-4 sm:px-5">{route.history.map(item => <li key={item.revision} className="border-l-2 border-slate-300 pl-3 dark:border-slate-600"><p className="text-sm font-medium text-slate-800 dark:text-slate-100">{formatAdminLabel(item.action.replace(/_/g, ' '))}</p><time dateTime={item.created_at} className="mt-1 block text-xs text-slate-500 dark:text-slate-400">{new Date(item.created_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' })}</time>{item.notes && <p className="mt-1 break-words text-sm leading-5 text-slate-600 dark:text-slate-300">{formatAdminLabel(item.notes)}</p>}</li>)}</ol></details>}
    </div>}
  </section>;
}
