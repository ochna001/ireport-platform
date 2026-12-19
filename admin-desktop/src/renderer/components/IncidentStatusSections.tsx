import { ArrowRight, CheckCircle2, ChevronLeft, ChevronRight, Clock3, MapPin, Route } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { getAssessmentUrgency } from '../../shared/assessmentPresentation';
import { getAgencyPresentation } from '../utils/agencyPresentation';
import { getIncidentReference } from '../utils/incidentReference';
import { getIncidentStatus } from '../utils/incidentStatus';
import { isInIncidentWorkQueue, type IncidentWorkQueue } from '../../shared/incidentAssignment';

export interface SectionIncident {
  id: string;
  short_code?: string;
  agency_type: string;
  reporter_name: string;
  description: string;
  status: string;
  location_address: string;
  created_at: string;
  intake?: { state: string; owner_station_id: number | null; target_station_id: number | null; owner_station?: { name: string } | null; target_station?: { name: string } | null };
  assigned_station_id?: number;
  assigned_officer_id?: string;
  assigned_officer_ids?: string[];
  is_multi_agency?: boolean;
  recommended_agency_type?: string | null;
  triage_severity?: number | null;
  triage_urgency?: string | null;
}

export interface IncidentSectionFilters {
  sortDirection?: 'asc' | 'desc';
  agency?: string;
  status?: string;
  stationId?: number;
  municipality?: string;
  barangay?: string;
  from?: string;
  to?: string;
  search?: string;
  multiAgency?: boolean;
}

const SECTIONS = [
  { key: 'pending', title: 'Pending', statuses: ['pending', 'received', 'ai_routing', 'assigned'], description: 'Needs review or awaits a response team', icon: Clock3, accent: 'border-t-amber-500 dark:border-t-amber-500', tone: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200' },
  { key: 'assigned', title: 'Responder assigned', statuses: ['assigned', 'responding', 'in_progress'], description: 'Named responders assigned or response in progress', icon: Route, accent: 'border-t-blue-500 dark:border-t-blue-500', tone: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200' },
  { key: 'resolved', title: 'Resolved', statuses: ['resolved', 'closed'], description: 'Completed reports', icon: CheckCircle2, accent: 'border-t-emerald-500 dark:border-t-emerald-500', tone: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200' },
] as const;

type SectionKey = typeof SECTIONS[number]['key'];
interface SectionData {
  incidents: SectionIncident[];
  total: number | null;
  totalPages: number;
  loading: boolean;
  error: string | null;
}
const PAGE_SIZE = 20;

export default function IncidentStatusSections({ filters, onOpen }: {
  filters: IncidentSectionFilters;
  onOpen: (id: string) => void;
}) {
  const [pages, setPages] = useState<Record<SectionKey, number>>({ pending: 1, assigned: 1, resolved: 1 });
  const [sections, setSections] = useState<Record<SectionKey, SectionData>>(() => Object.fromEntries(
    SECTIONS.map(({ key }) => [key, { incidents: [], total: null, totalPages: 1, loading: true, error: null }]),
  ) as Record<SectionKey, SectionData>);
  const [refresh, setRefresh] = useState(0);
  const requestRef = useRef(0);
  const previousLoadRef = useRef<{ pages: typeof pages; refresh: number } | null>(null);

  useEffect(() => {
    let active = true;
    const previous = previousLoadRef.current;
    const changedSections = !previous || previous.refresh !== refresh ? SECTIONS
      : SECTIONS.filter(({ key }) => previous.pages[key] !== pages[key]);
    previousLoadRef.current = { pages, refresh };
    const load = async (silent = false) => {
      const requestedSections = silent || !changedSections.length ? SECTIONS : changedSections;
      const requestId = ++requestRef.current;
      if (!silent) setSections(current => ({ ...current, ...Object.fromEntries(requestedSections.map(({ key }) => [
        key, { ...current[key], loading: true },
      ])) }));

      const results = await Promise.allSettled(requestedSections.map(async section => {
        // An exact status filter only applies to the corresponding section.
        const awaitingOnly = filters.status === 'awaiting_team';
        if (filters.status && (awaitingOnly ? section.key !== 'pending' : !(section.statuses as readonly string[]).includes(filters.status) || (filters.status === 'assigned' && section.key !== 'assigned'))) {
          return { data: [], total: 0, totalPages: 1 };
        }
        const response: any = await window.api.getIncidents({
          ...filters, statuses: [...section.statuses], page: pages[section.key], pageSize: PAGE_SIZE,
          status: awaitingOnly || filters.status === 'pending' || (filters.status === 'resolved' && section.key === 'resolved') ? undefined : filters.status,
          workQueue: awaitingOnly ? 'awaiting_team' : section.key === 'resolved' ? undefined : section.key,
          sortBy: 'created_at', sortDirection: filters.sortDirection ?? (section.key === 'resolved' ? 'desc' : 'asc'),
        });
        // Keep compatibility with older test/local APIs that return an array.
        if (Array.isArray(response)) {
          const direction = filters.sortDirection ?? (section.key === 'resolved' ? 'desc' : 'asc');
          const data = response.filter(item => section.key === 'resolved' ? (section.statuses as readonly string[]).includes(item.status) : isInIncidentWorkQueue(item, section.key as IncidentWorkQueue))
            .sort((left, right) => {
              const leftTime = Date.parse(left.created_at) || 0;
              const rightTime = Date.parse(right.created_at) || 0;
              return direction === 'asc' ? leftTime - rightTime : rightTime - leftTime;
            });
          return { data: data.slice((pages[section.key] - 1) * PAGE_SIZE, pages[section.key] * PAGE_SIZE), total: data.length, totalPages: Math.ceil(data.length / PAGE_SIZE) };
        }
        if (!response || !Array.isArray(response.data) || !Number.isFinite(response.total)) {
          throw new Error('Invalid incident response');
        }
        return response;
      }));
      if (!active || requestId !== requestRef.current) return;
      setSections(current => ({ ...current, ...Object.fromEntries(requestedSections.map((section, index) => {
        const result = results[index];
        if (result.status === 'rejected') {
          return [section.key, { ...current[section.key], loading: false, total: null, error: 'Reports could not be refreshed. Try again.' }];
        }
        const response = result.value;
        const incidents = Array.from(new Map<string, SectionIncident>(
          (response.data || []).filter((item: SectionIncident) => item?.id)
            .map((item: SectionIncident) => [item.id, item]),
        ).values());
        return [section.key, { incidents, total: response.total || 0, totalPages: Math.max(1, response.totalPages || 1), loading: false, error: null }];
      })) }));
    };
    void load();
    const unsubscribe = window.api.onIncidentUpdated(() => { void load(true); });
    const poll = window.setInterval(() => { void load(true); }, 5000);
    return () => { active = false; unsubscribe(); window.clearInterval(poll); };
  }, [filters, pages, refresh]);

  // If a status change removes the last report on a page, return to a valid page.
  useEffect(() => {
    if (SECTIONS.some(({ key }) => !sections[key].loading && !sections[key].error && pages[key] > sections[key].totalPages)) {
      setPages(current => Object.fromEntries(SECTIONS.map(({ key }) => [key,
        sections[key].error ? current[key] : Math.min(current[key], sections[key].totalPages),
      ])) as Record<SectionKey, number>);
    }
  }, [sections, pages]);

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_minmax(0,1fr)]">
      {SECTIONS.map(section => {
        const state = sections[section.key];
        const Icon = section.icon;
        const compact = section.key === 'resolved';
        return (
          <section key={section.key} aria-labelledby={`incidents-${section.key}-heading`}
            className={`flex min-w-0 flex-col overflow-hidden rounded-xl border border-t-4 border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 ${section.accent}`}>
            <header className="flex items-start justify-between gap-2 border-b border-slate-200 px-4 py-4 dark:border-slate-800">
              <div className="min-w-0">
                <h2 id={`incidents-${section.key}-heading`} className="flex items-center gap-2 text-lg font-bold leading-6 text-slate-950 dark:text-white">
                  <Icon size={20} className="shrink-0" aria-hidden="true" />{section.title}
                </h2>
                <p className="mt-1 text-sm leading-5 text-slate-600 dark:text-slate-300">{section.description}</p>
              </div>
              <span aria-label={`${section.title} count`} className={`shrink-0 rounded-lg px-3 py-1.5 text-base font-bold tabular-nums ${section.tone}`}>
                {state.loading ? '…' : state.total ?? '—'}
              </span>
            </header>
            <div key={`${section.key}-${pages[section.key]}`} role="region" aria-label={`${section.title} reports`} aria-busy={state.loading} tabIndex={0}
              className="h-[clamp(320px,calc(100dvh-460px),760px)] overflow-y-auto overscroll-contain bg-slate-100/80 p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 dark:bg-slate-950/60">
              {state.error && <div role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">
                <p>{state.error}</p>
                <button type="button" onClick={() => setRefresh(value => value + 1)} className="mt-2 min-h-9 rounded border border-red-300 px-3 font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500">Retry {section.title.toLowerCase()}</button>
              </div>}
              {state.loading ? <p role="status" className="p-6 text-center text-sm text-slate-500">Loading {section.title.toLowerCase()} reports…</p>
                : state.incidents.length ? <ul className="space-y-3">{state.incidents.map(incident => {
                  const agency = getAgencyPresentation(incident.agency_type);
                  const status = getIncidentStatus(incident.status, incident);
                  const urgency = getAssessmentUrgency(incident.triage_urgency);
                  const desk = incident.intake;
                  const stationName = desk?.owner_station_id === incident.assigned_station_id ? desk?.owner_station?.name : undefined;
                  const reviewDesk = desk?.state === 'awaiting_acceptance' || desk?.state === 'transfer_pending'
                    ? desk.target_station?.name || (desk.target_station_id ? `Station #${desk.target_station_id}` : 'Admin')
                    : desk?.owner_station?.name || 'Admin';
                  return <li key={incident.id}>
                    <button type="button" onClick={() => onOpen(incident.id)} aria-label={`Open incident ${getIncidentReference(incident)}`}
                      className="group block w-full rounded-xl border border-slate-300 bg-white p-4 text-left shadow-sm transition-colors hover:border-blue-500 hover:bg-blue-50/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-blue-400 dark:hover:bg-slate-800">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="break-words font-mono text-sm font-bold tracking-tight text-slate-800 dark:text-slate-100">{getIncidentReference(incident)}</span>
                        <span className={`rounded-md px-2 py-1 text-xs font-semibold leading-5 ${status.badge}`}>{status.label}</span>
                      </div>
                      <p title={incident.description || undefined} className="mt-3 line-clamp-2 break-words text-[15px] font-semibold leading-6 text-slate-950 dark:text-white">{incident.description || 'No description provided'}</p>
                      <p className="mt-2.5 flex items-start gap-2 text-sm leading-[1.45rem] text-slate-700 dark:text-slate-200"><MapPin size={16} className="mt-1 shrink-0" aria-hidden="true" /><span title={incident.location_address || undefined} className="line-clamp-2 break-words">{incident.location_address || 'Location not provided'}</span></p>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <span className={`rounded-md px-2 py-1 text-xs font-semibold leading-5 ${agency.badgeClass}`}>{agency.shortLabel}</span>
                        {!agency.isApproved && incident.recommended_agency_type && <span title="Agent K agency suggestion; awaiting dispatcher confirmation" className="rounded-md bg-slate-100 px-2 py-1 text-xs font-medium leading-5 text-slate-700 dark:bg-slate-800 dark:text-slate-200">Agent K: {getAgencyPresentation(incident.recommended_agency_type).shortLabel}</span>}
                        {!compact && incident.triage_urgency && <span title={urgency.description} className={`rounded-md px-2 py-1 text-xs font-semibold leading-5 ${urgency.badge}`}>{urgency.label}</span>}
                        {incident.is_multi_agency && <span className="text-xs font-semibold text-purple-800 dark:text-purple-200">Multi-agency</span>}
                      </div>
                      {!compact && <dl className="mt-3 space-y-1.5 border-t border-slate-200 pt-3 text-sm leading-5 dark:border-slate-700">
                        <div className="grid grid-cols-[5rem_minmax(0,1fr)] gap-2"><dt className="text-slate-600 dark:text-slate-300">Reporter</dt><dd className="break-words font-medium text-slate-900 dark:text-slate-100">{incident.reporter_name || 'Anonymous'}</dd></div>
                        <div className="grid grid-cols-[5rem_minmax(0,1fr)] gap-2"><dt className="text-slate-600 dark:text-slate-300">{incident.assigned_station_id ? 'Response' : desk?.state === 'awaiting_acceptance' || desk?.state === 'transfer_pending' ? 'Routed to' : 'Review desk'}</dt><dd className="break-words font-medium text-slate-900 dark:text-slate-100">{incident.assigned_station_id ? stationName || `Station #${incident.assigned_station_id}` : reviewDesk}</dd></div>
                        {!incident.assigned_station_id && desk && <div className="grid grid-cols-[5rem_minmax(0,1fr)] gap-2"><dt className="text-slate-600 dark:text-slate-300">Handoff</dt><dd className="font-medium text-slate-800 dark:text-slate-200">{desk.state === 'awaiting_acceptance' ? 'Routed for review' : desk.state === 'transfer_pending' ? 'Routed transfer' : desk.state === 'accepted' ? 'Responsible station' : 'Admin review'}</dd></div>}
                      </dl>}
                      <div className="mt-3 flex items-start justify-between gap-2 border-t border-slate-200 pt-3 text-[13px] leading-5 text-slate-600 dark:border-slate-700 dark:text-slate-300">
                        <time dateTime={incident.created_at}>Reported {new Date(incident.created_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
                        <ArrowRight size={17} className="mt-0.5 shrink-0 text-blue-700 transition-transform group-hover:translate-x-0.5 dark:text-blue-300" aria-hidden="true" />
                      </div>
                    </button>
                  </li>;
                })}</ul>
                  : !state.error && <div className="p-6 text-center"><Icon size={24} className="mx-auto mb-2 text-slate-400" aria-hidden="true" /><p className="text-sm font-medium text-slate-600 dark:text-slate-300">No {section.title.toLowerCase()} reports</p><p className="mt-1 text-xs text-slate-500">For the current search and filters.</p></div>}
            </div>
            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-3 py-3 dark:border-slate-800">
              <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{state.error ? 'Count unavailable' : `Page ${pages[section.key]} of ${state.totalPages}`}</span>
              <div className="flex gap-1">
                <button type="button" aria-label={`Previous ${section.title.toLowerCase()} page`} disabled={state.loading || !!state.error || pages[section.key] <= 1}
                  onClick={() => setPages(current => ({ ...current, [section.key]: current[section.key] - 1 }))}
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"><ChevronLeft size={16} /></button>
                <button type="button" aria-label={`Next ${section.title.toLowerCase()} page`} disabled={state.loading || !!state.error || pages[section.key] >= state.totalPages}
                  onClick={() => setPages(current => ({ ...current, [section.key]: current[section.key] + 1 }))}
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"><ChevronRight size={16} /></button>
              </div>
            </footer>
          </section>
        );
      })}
    </div>
  );
}
