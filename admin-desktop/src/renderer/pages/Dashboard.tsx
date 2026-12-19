import ChiefSupervisionPanel from '../components/ChiefSupervisionPanel';
import { getAssessmentUrgency } from '../../shared/assessmentPresentation';
import {
  AlertTriangle, ArrowRight, CheckCircle2, ChevronDown, CloudSun, Flame, MapPin, RefreshCw,
  Shield, Siren, Timer, Waves, Clock3,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { DashboardMap } from '../components/DashboardMap';
import { municipalities, municipalityBounds } from '../data/camarinesNorteLocations';
import { getAgencyPresentation } from '../utils/agencyPresentation';
import { getIncidentStatus } from '../utils/incidentStatus';
import { getIncidentReference } from '../utils/incidentReference';
import { getSessionScope, isStationScoped, SessionScope } from '../utils/sessionScope';

interface QueueIncident {
  id: string;
  short_code?: string;
  incident_reference?: string | null;
  reference_year?: number | null;
  reference_number?: number | null;
  agency_type: string;
  status: string;
  description?: string;
  location_address?: string;
  created_at: string;
  age_minutes: number;
  is_unassigned: boolean;
  is_overdue: boolean;
  assigned_station_id?: number;
  casualties_count?: number;
  casualties_category?: string;
  ai_severity?: number;
  recommended_agency_type?: string | null;
  intake?: {
    state: 'awaiting_acceptance' | 'accepted' | 'transfer_pending' | 'main_dispatcher';
    routing_source?: string | null;
    routing_mode?: string | null;
    owner_station?: { agency?: { short_name: string } | null } | null;
    target_station?: { agency?: { short_name: string } | null } | null;
  } | null;
  triage_severity?: number | null;
  triage_urgency?: string | null;
  triage_evidence_confidence?: 'low' | 'medium' | 'high' | null;
  dispatch_priority?: number | null;
}

interface SeverityStat {
  level: number | null;
  count: number;
}

interface Stats {
  total: number;
  pending: number;
  responding: number;
  resolved: number;
  active?: number;
  attentionCount?: number;
  unassigned?: number;
  overdue?: number;
  casualtyAlerts?: number;
  awaitingDispatchDecision?: number;
  activeQueue?: QueueIncident[];
  byAgency: Array<{ agency_type: string; count: number }>;
  bySeverity?: SeverityStat[];
  recentActivity: Array<{ incident_id: string; incident_reference?: string | null; status: string; changed_by: string; changed_at: string; agency_type?: string | null }>;
  avgResponseTime?: number | null;
  multiAgencyCount?: number;
  _offline?: boolean;
  _error?: string;
}

interface WeatherSnapshot {
  temperature: number;
  apparentTemperature?: number;
  humidity?: number;
  windSpeed?: number;
  weatherCode: number;
}

const WEATHER_TOWN_STORAGE_KEY = 'ireport.dashboard.weatherTown';
const DEFAULT_WEATHER_TOWN = 'Daet';

const formatAge = (minutes: number) => minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${Math.floor(minutes / 1440)}d`;
const formatDuration = (minutes?: number | null) => minutes == null ? 'No data' : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
const formatReportAge = (minutes?: number | null) => {
  const totalMinutes = Math.max(0, Math.floor(minutes ?? 0));
  if (totalMinutes < 60) return `${totalMinutes} min ago`;
  const hours = Math.floor(totalMinutes / 60);
  const remainingMinutes = totalMinutes % 60;
  if (hours < 24) return remainingMinutes ? `${hours}h ${remainingMinutes}m ago` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return remainingHours ? `${days}d ${remainingHours}h ago` : `${days}d ago`;
};

const formatUrgency = (value?: string | null) => getAssessmentUrgency(value).label;
const urgencyBadgeClass = (urgency?: string | null, _severity?: number | null) => getAssessmentUrgency(urgency).badge;

const weatherDescription = (code: number) => {
  if (code === 0) return 'Clear sky';
  if ([1, 2].includes(code)) return 'Partly cloudy';
  if (code === 3) return 'Overcast';
  if ([45, 48].includes(code)) return 'Misty';
  if ([51, 53, 55, 56, 57].includes(code)) return 'Drizzle';
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return 'Rain showers';
  if ([71, 73, 75, 77, 85, 86].includes(code)) return 'Snow';
  if ([95, 96, 99].includes(code)) return 'Thunderstorms';
  return 'Conditions unavailable';
};

function Dashboard() {
  const navigate = useNavigate();
  const [stats, setStats] = useState<Stats | null>(null);
  const [latestReports, setLatestReports] = useState<QueueIncident[]>([]);
  const [latestError, setLatestError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scope, setScope] = useState<SessionScope>({});
  const [now, setNow] = useState(() => new Date());
  const [weather, setWeather] = useState<WeatherSnapshot | null>(null);
  const [weatherLoading, setWeatherLoading] = useState(true);
  const [weatherTown, setWeatherTown] = useState(() => {
    const savedTown = localStorage.getItem(WEATHER_TOWN_STORAGE_KEY);
    return savedTown && municipalities.includes(savedTown) ? savedTown : DEFAULT_WEATHER_TOWN;
  });

  const loadStats = async (manual = false) => {
    manual ? setRefreshing(true) : setLoading(true);
    try {
      const sessionScope = getSessionScope();
      setScope(sessionScope);
      const filters: Record<string, unknown> = {};
      if (sessionScope.role !== 'Admin') {
        if (sessionScope.stationId) filters.stationId = sessionScope.stationId;
        if (sessionScope.agencyShortName) filters.agency = sessionScope.agencyShortName.toLowerCase();
      }
      const latestRequest = window.api.getIncidents({ ...filters, limit: 30, sortBy: 'created_at', sortDirection: 'desc' })
        .then((result: any) => {
          setLatestReports(Array.isArray(result) ? result : (result?.data || []));
          setLatestError(null);
        })
        .catch(() => setLatestError('Latest reports could not be refreshed.'));
      const data = await window.api.getStats(Object.keys(filters).length ? filters : undefined);
      await latestRequest;
      setStats(data);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Unable to load operations data.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadStats();
    const unsubscribe = window.api.onIncidentUpdated(() => loadStats(true));
    const poll = window.setInterval(() => loadStats(true), 5000);
    return () => {
      unsubscribe();
      window.clearInterval(poll);
    };
  }, []);

  useEffect(() => {
    const clock = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(clock);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const loadWeather = async () => {
      const bounds = municipalityBounds[weatherTown] ?? municipalityBounds[DEFAULT_WEATHER_TOWN];
      const latitude = (bounds.minLat + bounds.maxLat) / 2;
      const longitude = (bounds.minLng + bounds.maxLng) / 2;
      setWeatherLoading(true);
      setWeather(null);
      try {
        const params = new URLSearchParams({
          latitude: String(latitude),
          longitude: String(longitude),
          current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m',
          timezone: 'Asia/Manila',
        });
        const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, { signal: controller.signal });
        if (!response.ok) throw new Error('Weather request failed');
        const payload = await response.json();
        const current = payload.current;
        if (current) {
          setWeather({
            temperature: current.temperature_2m,
            apparentTemperature: current.apparent_temperature,
            humidity: current.relative_humidity_2m,
            windSpeed: current.wind_speed_10m,
            weatherCode: current.weather_code,
          });
        }
      } catch {
        if (!controller.signal.aborted) setWeather(null);
      } finally {
        if (!controller.signal.aborted) setWeatherLoading(false);
      }
    };
    loadWeather();
    return () => controller.abort();
  }, [weatherTown]);

  const selectWeatherTown = (town: string) => {
    setWeatherTown(town);
    localStorage.setItem(WEATHER_TOWN_STORAGE_KEY, town);
  };

  if (loading) {
    return (
      <div className="min-h-full p-6" aria-label="Loading operations dashboard">
        <div className="mb-5 h-16 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{[1, 2, 3, 4].map(i => <div key={i} className="h-28 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />)}</div>
        <div className="mt-5 h-80 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      </div>
    );
  }

  const queue = (stats?.activeQueue || []).slice(0, 8);
  const attentionCount = stats?.attentionCount ?? Math.min(stats?.active ?? 0, (stats?.unassigned || 0) + (stats?.overdue || 0) + (stats?.casualtyAlerts || 0));
  const isDeskOfficer = scope.role === 'Desk Officer';
  const scopeLabel = isDeskOfficer ? 'Dispatch workspace' : isStationScoped(scope) ? `${scope.stationName || 'Station'} operations` : 'Provincial operations';
  const dateLabel = new Intl.DateTimeFormat('en-PH', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila' }).format(now);
  const timeLabel = new Intl.DateTimeFormat('en-PH', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Manila' }).format(now);

  return (
    <div className="dashboard-readable min-h-full bg-slate-50 p-4 dark:bg-slate-950 2xl:p-6">
      <header className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="mb-1 flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.14em] text-slate-600 dark:text-slate-300">
            <span className={`h-2 w-2 rounded-full ${stats?._offline ? 'bg-amber-500' : 'bg-emerald-500'}`} />
            {stats?._offline ? 'Last available snapshot' : 'Live operations'}
          </div>
          <h1 className="text-[28px] font-bold tracking-tight text-slate-950 dark:text-white">Map &amp; Coordination</h1>
          <p className="mt-1 text-[15px] text-slate-600 dark:text-slate-300">
            Live situational awareness and resource coordination <span className="text-slate-600 dark:text-slate-300">· {scopeLabel}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-stretch justify-end gap-2">
          <div className="inline-flex min-h-12 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
            <Clock3 size={19} className="text-slate-600 dark:text-slate-300" />
            <div className="leading-tight">
              <p className="text-[13px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">Local time</p>
              <p className="text-base font-bold tabular-nums text-slate-900 dark:text-slate-100">{timeLabel} PHT</p>
              <p className="text-[13px] font-medium text-slate-600 dark:text-slate-300">{dateLabel}</p>
            </div>
          </div>
          <div className="inline-flex min-h-12 min-w-[250px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 transition-colors hover:border-sky-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-sky-700">
            <CloudSun size={18} className="text-sky-600 dark:text-sky-400" />
            <div className="min-w-0 flex-1 leading-tight">
              <div className="relative inline-flex max-w-full items-center">
                <label htmlFor="dashboard-weather-town" className="sr-only">Weather municipality</label>
                <select
                  id="dashboard-weather-town"
                  value={weatherTown}
                  onChange={(event) => selectWeatherTown(event.target.value)}
                  title="Choose a Camarines Norte municipality"
                  className="max-w-[220px] cursor-pointer appearance-none truncate bg-transparent pr-5 text-[13px] font-semibold uppercase tracking-wide text-slate-600 outline-none hover:text-sky-700 focus:text-sky-700 dark:text-slate-300 dark:hover:text-sky-300 dark:focus:text-sky-300"
                >
                  {municipalities.map((town) => <option key={town} value={town}>{town} weather</option>)}
                </select>
                <ChevronDown size={12} className="pointer-events-none absolute right-0 text-slate-600 dark:text-slate-300" />
              </div>
              {weatherLoading ? <p className="text-sm font-medium text-slate-600 dark:text-slate-300">Loading…</p> : weather ? <><p className="text-[15px] font-semibold text-slate-800 dark:text-slate-100">{Math.round(weather.temperature)}°C · {weatherDescription(weather.weatherCode)}</p><p className="text-[13px] text-slate-600 dark:text-slate-300">{weather.humidity != null ? `${weather.humidity}% humidity` : 'Humidity unavailable'}{weather.windSpeed != null ? ` · Wind ${Math.round(weather.windSpeed)} km/h` : ''}</p></> : <p className="text-sm font-medium text-slate-600 dark:text-slate-300">Unavailable</p>}
            </div>
            {weather && <span className="hidden text-[13px] text-slate-600 xl:inline dark:text-slate-300">Feels {Math.round(weather.apparentTemperature ?? weather.temperature)}°</span>}
          </div>
          <button type="button" onClick={() => loadStats(true)} disabled={refreshing} className="inline-flex min-h-12 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-[15px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </header>

      {scope.role === 'Chief' && <ChiefSupervisionPanel key={scope.userId} actorId={scope.userId} />}

      {(error || stats?._offline) && (
        <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
          <div><p className="font-semibold">Live data is unavailable</p><p className="text-[15px]">Do not treat displayed values as current. {error || stats?._error}</p></div>
          <button type="button" onClick={() => loadStats(true)} className="rounded-lg border border-amber-400 px-3 py-2 text-[15px] font-medium hover:bg-amber-100">Retry</button>
        </div>
      )}

      <div className="mt-4 grid items-stretch gap-4 2xl:grid-cols-[minmax(0,7fr)_minmax(320px,3fr)]">
        <PriorityQueue queue={queue} hidden="" onOpen={id => navigate(`/incidents/${id}`)} />
        <LatestReports reports={latestReports} error={latestError} now={now} onOpen={id => navigate(`/incidents/${id}`)} onViewAll={() => navigate('/incidents?sortBy=created_at&sortDirection=desc')} />
      </div>

      <section aria-labelledby="map-heading" className="mt-5 min-w-0">
        <DashboardMap showReportList reportListInitiallyOpen={false} tall header={
          <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 id="map-heading" className="text-lg font-semibold text-slate-950 dark:text-white">Live incident map</h2><p className="mt-1 text-[15px] text-slate-600 dark:text-slate-300">Review locations, agency coverage, and response context.</p></div><span className="whitespace-nowrap text-sm font-semibold text-slate-600 dark:text-slate-300">{stats?.active ?? 0} active</span></div>
        } />
      </section>

      <div className="mt-4 space-y-4">
        <SummaryRail stats={stats} attentionCount={attentionCount} />
        <AgencyWorkload stats={stats} onOpen={agency => navigate(`/incidents?agency=${agency}`)} />
      </div>
    </div>
  );
}

function SummaryRail({ stats, attentionCount }: { stats: Stats | null; attentionCount: number }) {
  return (
    <section className="rounded-xl border border-slate-300 bg-white p-2.5 shadow-sm dark:border-slate-800 dark:bg-slate-900" aria-labelledby="summary-heading">
      <div className="mb-2 flex items-center justify-between"><h2 id="summary-heading" className="text-sm font-bold uppercase tracking-[0.12em] text-slate-600 dark:text-slate-300">Summary</h2><span className="text-sm font-medium text-slate-600 dark:text-slate-300">Current scope</span></div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <CompactMetric label="Open reports" value={stats?.active ?? 0} icon={<AlertTriangle size={15} />} tone="blue" />
          <CompactMetric label="Needs attention" value={attentionCount} icon={<Siren size={15} />} tone="red" />
          <CompactMetric label="Overdue reports" value={stats?.overdue ?? 0} icon={<Timer size={15} />} tone="amber" />
          <CompactMetric label="Resolved reports" value={stats?.resolved ?? 0} icon={<CheckCircle2 size={15} />} tone="green" />
      </div>
    </section>
  );
}

function CompactMetric({ label, value, icon, tone }: { label: string; value: string | number; icon: ReactNode; tone: 'blue' | 'red' | 'amber' | 'green' }) {
  const tones = {
    blue: 'bg-blue-50 text-blue-700 dark:bg-blue-950/30 dark:text-blue-300',
    red: 'bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300',
    amber: 'bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300',
    green: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300',
  };
  return <div className="rounded-lg border border-slate-300 p-2 dark:border-slate-800"><span className={`mb-1 flex h-6 w-6 items-center justify-center rounded-md ${tones[tone]}`}>{icon}</span><span className="block text-2xl font-bold tabular-nums text-slate-950 dark:text-white">{value}</span><span className="mt-0.5 block text-[13px] font-medium leading-5 text-slate-600 dark:text-slate-300">{label}</span></div>;
}

function PriorityQueue({ queue, hidden, onOpen }: { queue: QueueIncident[]; hidden?: string; onOpen: (id: string) => void }) {
  return (
    <section className={`min-w-0 overflow-hidden rounded-xl border border-slate-300 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 ${hidden || ''}`} aria-labelledby="queue-heading">
      <div className="flex items-center justify-between border-b border-slate-300 px-4 py-3 dark:border-slate-800"><div><h2 id="queue-heading" className="text-lg font-semibold text-slate-950 dark:text-white">Priority response queue</h2><p className="text-sm font-medium text-slate-600 dark:text-slate-300">Unassigned, overdue, and high-priority incidents first</p></div><span className="text-sm font-semibold text-slate-600 dark:text-slate-300">{queue.length} shown</span></div>
      {queue.length ? <div className="h-[280px] overflow-auto overscroll-contain focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500" tabIndex={0} role="region" aria-label="Scrollable priority response queue"><table className="w-full min-w-[940px] table-fixed border-collapse text-left"><colgroup><col className="w-[15%]" /><col className="w-[20%]" /><col className="w-[16%]" /><col className="w-[13%]" /><col className="w-[15%]" /><col className="w-[9%]" /><col className="w-[12%]" /></colgroup><thead className="sticky top-0 z-[1] bg-white dark:bg-slate-900"><tr className="border-b border-slate-300 text-[13px] uppercase tracking-wide text-slate-600 dark:border-slate-800 dark:text-slate-300"><th className="whitespace-nowrap px-2 py-2 font-semibold">Ref. No.</th><th className="whitespace-nowrap px-2 py-2 font-semibold">Overview</th><th className="whitespace-nowrap px-2 py-2 font-semibold">Location</th><th className="whitespace-nowrap px-1.5 py-2 font-semibold">Urgency</th><th className="px-1.5 py-2 text-left font-semibold leading-5">Suggested agency / route</th><th className="whitespace-nowrap px-2 py-2 font-semibold">Report age</th><th className="whitespace-nowrap px-2 py-2 font-semibold">Review</th></tr></thead><tbody>{queue.map(incident => <QueueRow key={incident.id} incident={incident} onOpen={() => onOpen(incident.id)} />)}</tbody></table></div> : <div className="p-10 text-center"><CheckCircle2 className="mx-auto mb-3 text-emerald-600" /><p className="font-medium text-slate-800 dark:text-slate-100">No active incidents in this scope</p><p className="mt-1 text-[15px] text-slate-600 dark:text-slate-300">New reports will appear here automatically.</p></div>}
    </section>
  );
}

function QueueRow({ incident, onOpen }: { incident: QueueIncident; onOpen: () => void }) {
  const status = getIncidentStatus(incident.status, incident);
  const recommendation = getAgencyPresentation(incident.recommended_agency_type);
  const intake = incident.intake;
  const reviewStation = intake?.state === 'awaiting_acceptance' ? intake.target_station : intake?.owner_station;
  const reviewAgency = getAgencyPresentation(reviewStation?.agency?.short_name);
  const autoReview = intake?.routing_source === 'agent_k' && intake.routing_mode === 'general_intake';
  let routingLabel = 'No agency suggestion';
  if (reviewAgency.isApproved) {
    routingLabel = autoReview
      ? `Auto-routed to ${reviewAgency.shortLabel} for manual review`
      : `Routed to ${reviewAgency.shortLabel} for review`;
  }
  const urgency = incident.triage_urgency;

  const severity = incident.triage_severity ?? incident.ai_severity ?? null;
  const urgencyLabel = formatUrgency(urgency);
  const primaryLabel = urgencyLabel || 'Review needed';
  return <tr className="border-b border-slate-200 align-top last:border-b-0 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/60"><td className="px-2 py-3"><button type="button" onClick={onOpen} className="text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"><span className="block truncate whitespace-nowrap font-mono text-sm font-semibold text-slate-600 dark:text-slate-300">{getIncidentReference(incident)}</span><span className={`mt-1 inline-flex max-w-full items-center gap-1 rounded px-1.5 py-1 text-[13px] font-medium ${status.badge}`}><span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />{status.label}</span></button></td><td className="max-w-0 px-2 py-3"><button type="button" onClick={onOpen} className="block w-full max-w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"><span className="line-clamp-2 break-words text-[15px] font-semibold leading-6 text-slate-900 dark:text-white">{incident.description || 'No description provided'}</span><span className="mt-1 block truncate text-[13px] text-slate-600 dark:text-slate-300">{incident.is_unassigned ? 'Unassigned' : incident.is_overdue ? 'Overdue' : `${formatAge(incident.age_minutes)} old`}</span></button></td><td className="max-w-0 px-2 py-3 text-sm leading-6 text-slate-600 dark:text-slate-300"><span className="flex max-w-full items-start gap-1"><MapPin size={14} className="mt-0.5 shrink-0" /><span className="line-clamp-2 break-words">{incident.location_address || 'Location unavailable'}</span></span></td><td className="px-1.5 py-3"><span className={`inline-flex max-w-full rounded px-1.5 py-1 text-[13px] font-semibold leading-5 ${urgencyBadgeClass(urgency, severity)}`}>{primaryLabel}</span></td><td className="max-w-0 px-1.5 py-3">{recommendation.isApproved ? <span className={`inline-flex rounded px-1.5 py-1 text-[13px] font-semibold ${recommendation.badgeClass}`}>{recommendation.shortLabel}</span> : <span className="block break-words text-[13px] leading-5 text-slate-600 dark:text-slate-300">{routingLabel}</span>}</td><td className="px-2 py-3 text-[13px] text-slate-600 dark:text-slate-300">{formatReportAge(incident.age_minutes)}</td><td className="px-2 py-3"><button type="button" onClick={onOpen} aria-label={`Review incident ${getIncidentReference(incident).replace(/^#/, '')}`} className="inline-flex min-h-11 whitespace-nowrap items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-sm font-semibold text-slate-700 hover:border-blue-400 hover:text-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700 dark:text-slate-200">Review <ArrowRight size={16} /></button></td></tr>;
}

function LatestReports({ reports, error, now, onOpen, onViewAll }: {
  reports: QueueIncident[]; error: string | null; now: Date;
  onOpen: (id: string) => void; onViewAll: () => void;
}) {
  return <section className="overflow-hidden rounded-xl border border-slate-300 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900" aria-labelledby="latest-reports-heading">
    <div className="flex items-center justify-between gap-3 border-b border-slate-300 px-4 py-3 dark:border-slate-800">
      <div><h2 id="latest-reports-heading" className="text-lg font-semibold text-slate-950 dark:text-white">Latest reports</h2><p className="text-sm text-slate-600 dark:text-slate-300">Newest submissions in your current scope</p></div>
      <button type="button" onClick={onViewAll} className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md px-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-300 dark:hover:bg-blue-950/40">View all <ArrowRight size={16} /></button>
    </div>
    <div className="h-[280px] overflow-y-auto overscroll-contain focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500" tabIndex={0} role="region" aria-label="Scrollable latest reports">
      {error && <p role="status" className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-[15px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">{error}</p>}
      {reports.length ? <ul className="divide-y divide-slate-100 dark:divide-slate-800">{reports.map(report => {
        const status = getIncidentStatus(report.status, report);
        const age = (now.getTime() - new Date(report.created_at).getTime()) / 60000;
        return <li key={report.id}><button type="button" onClick={() => onOpen(report.id)} className="block w-full px-4 py-3 text-left hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 dark:hover:bg-slate-800/60">
          <span className="flex flex-wrap items-center justify-between gap-2"><span className="font-mono text-sm font-semibold text-slate-600 dark:text-slate-300">{getIncidentReference(report)}</span><span className={`rounded px-2 py-1 text-[13px] font-medium ${status.badge}`}>{status.label}</span></span>
          <span className="mt-1.5 line-clamp-2 block text-[15px] font-semibold leading-6 text-slate-900 dark:text-white">{report.description || 'No description provided'}</span>
          <span className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600 dark:text-slate-300"><span className="flex min-w-0 items-center gap-1"><MapPin size={14} className="shrink-0" /><span className="line-clamp-1">{report.location_address || 'Location unavailable'}</span></span><span className="shrink-0">{Number.isFinite(age) ? formatReportAge(age) : 'Time unavailable'}</span></span>
        </button></li>;
      })}</ul> : !error && <p className="px-4 py-10 text-center text-[15px] text-slate-600 dark:text-slate-300">No reports in this scope yet.</p>}
    </div>
  </section>;
}

function AgencyWorkload({ stats, onOpen }: { stats: Stats | null; onOpen: (agency: string) => void }) {
  const agencies = [{ id: 'pnp', label: 'PNP', icon: Shield, color: 'text-blue-700 bg-blue-50 dark:bg-blue-950/30' }, { id: 'bfp', label: 'BFP', icon: Flame, color: 'text-red-700 bg-red-50 dark:bg-red-950/30' }, { id: 'mdrrmo', label: 'MDRRMO', icon: Waves, color: 'text-cyan-700 bg-cyan-50 dark:bg-cyan-950/30' }];
  return <section className="rounded-xl border border-slate-300 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900" aria-labelledby="agency-heading"><div className="mb-3 flex items-center justify-between"><div><h2 id="agency-heading" className="text-lg font-semibold text-slate-950 dark:text-white">Agency workload</h2><p className="text-sm text-slate-600 dark:text-slate-300">Incidents currently assigned or routed in this scope.</p></div>{(stats?.multiAgencyCount || 0) > 0 && <span className="text-sm font-medium text-purple-700 dark:text-purple-300">{stats?.multiAgencyCount} multi-agency</span>}</div><div className="grid gap-2 md:grid-cols-3">{agencies.map(a => { const Icon = a.icon; const count = stats?.byAgency.find(x => x.agency_type === a.id)?.count || 0; return <button key={a.id} type="button" onClick={() => onOpen(a.id)} className="flex min-h-16 items-center justify-between rounded-lg border border-slate-300 p-3 text-left hover:border-blue-300 hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700"><span className="flex items-center gap-3"><span className={`flex h-9 w-9 items-center justify-center rounded-lg ${a.color}`}><Icon size={17} /></span><span><span className="block font-medium text-slate-800 dark:text-slate-100">{a.label}</span><span className="block text-[13px] text-slate-600 dark:text-slate-300">Incidents in scope</span></span></span><span className="text-xl font-bold tabular-nums text-slate-950 dark:text-white">{count}</span></button>; })}</div></section>;
}

export default Dashboard;
