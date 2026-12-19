import { useEffect, useState } from 'react';
import BfpEngineSupportPicker from './BfpEngineSupportPicker';
import { getSessionScope, isStationScoped } from '../utils/sessionScope';

interface Station { id: number; name: string; agencies?: { short_name?: string } }
interface Officer { id: string; display_name?: string; email: string; station_id?: number | null; status?: string; role: string }
interface Resource { id: number; name: string; station_id?: number | null; type?: string; status: string }
interface Props {
  incidentId: string; agency: string; primaryStationId?: number; acknowledged: boolean;
  stations: Station[]; officers: Officer[]; resources: Resource[]; locked: boolean;
  assignments: {
    id?: number;
    incident_id?: string;
    station_id: number;
    role?: string;
    status: string;
    operational_released_at?: string | null;
    bfp_engine_number?: number | null;
    assigned_officer_ids: string[];
    completed_officer_ids?: string[] | null;
    assigned_resource_ids: number[];
  }[];
  otherStationAssignments?: any[];
  onDispatched: () => Promise<void>;
}
export default function JoinedAgencyDispatch(props: Props) {
  const scope = getSessionScope();
  const normalize = (value?: string) => value?.toLowerCase() === 'pdrrmo' ? 'mdrrmo' : value?.toLowerCase();
  const isBfp = normalize(props.agency) === 'bfp';
  const stations = props.stations.filter(station => station.id !== props.primaryStationId &&
    normalize(station.agencies?.short_name) === normalize(props.agency) &&
    (!isStationScoped(scope) || station.id === scope.stationId));
  const [stationId, setStationId] = useState<number | null>(null);
  const [officerIds, setOfficerIds] = useState<string[]>([]);
  const [resourceIds, setResourceIds] = useState<number[]>([]);
  const [onlyAvailable, setOnlyAvailable] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    setStationId(stations.length === 1 ? stations[0].id : null);
    setOfficerIds([]); setResourceIds([]); setError(''); setMessage('');
  }, [props.agency, props.primaryStationId]);
  useEffect(() => {
    if (stationId === null && stations.length === 1) setStationId(stations[0].id);
  }, [props.stations, stationId]);
  const existing = props.assignments.find(assignment => assignment.station_id === stationId && assignment.status !== 'released');
  const activeBfpEngineCount = props.assignments.filter(assignment =>
    assignment.station_id === stationId &&
    assignment.status !== 'released' &&
    !assignment.operational_released_at &&
    assignment.bfp_engine_number != null
  ).length;
  const available = (officer: Officer) => ['available','on_duty'].includes(officer.status?.toLowerCase() || '');
  const officers = props.officers.filter(officer => officer.station_id === stationId && (!onlyAvailable || available(officer)));
  const resources = props.resources.filter(resource => resource.station_id === stationId && resource.status === 'available');
  const disabled = props.locked || busy || (!isBfp && !!existing);
  const dispatch = async () => {
    if (!stationId || !officerIds.length) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await window.api.dispatchJoinedAgencyTeam({ incidentId: props.incidentId, stationId,
        officerIds, resourceIds, handledById: scope.userId });
      if (!result?.assignment?.id) throw new Error('Supporting team dispatch was not confirmed. Reload before retrying.');
      setMessage(`${props.agency.toUpperCase()} supporting team dispatched. The primary team was preserved.`);
      setOfficerIds([]); setResourceIds([]);
      await props.onDispatched();
    } catch (err: any) { setError(err.message || 'Could not dispatch supporting team.'); }
    finally { setBusy(false); }
  };
  return <div className="rounded-xl border border-purple-200 dark:border-purple-800 bg-purple-50/40 dark:bg-purple-900/10 p-3 space-y-3">
    <h3 className="text-sm font-semibold text-purple-800 dark:text-purple-300">{props.agency.toUpperCase()} supporting team</h3>
    <p className="text-xs text-slate-600 dark:text-slate-400">
      {isBfp
        ? 'Choose this BFP station and preset Engine team (Engine 1–3). This dispatch leaves the primary station and team in place.'
        : 'Choose this agency’s station, officers and resources. This dispatch leaves the primary station and team in place.'}
    </p>
    {!props.acknowledged && <p className="text-xs text-amber-700 dark:text-amber-300">This agency must accept its invitation before dispatch.</p>}
    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Supporting station
      <select value={stationId || ''} disabled={props.locked || busy} onChange={event => { setStationId(Number(event.target.value) || null); setOfficerIds([]); setResourceIds([]); setError(''); }} className="mt-1 block w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 p-2">
        <option value="">Choose supporting station</option>{stations.map(station => <option key={station.id} value={station.id}>{station.name}</option>)}
      </select>
    </label>
    {stations.length === 0 && <p className="text-xs text-slate-600 dark:text-slate-400">No station for this supporting agency is available in your account’s scope.</p>}
    {isBfp ? (
      stationId ? (
        activeBfpEngineCount >= 3 ? (
          <p className="text-xs text-slate-600 dark:text-slate-400">All 3 BFP engines for this station are already active on this incident.</p>
        ) : (
          <BfpEngineSupportPicker
            stationId={stationId}
            incidentId={props.incidentId}
            officers={props.officers}
            resources={props.resources}
            stationAssignments={props.assignments}
            otherStationAssignments={props.otherStationAssignments}
            disabled={props.locked || busy || !props.acknowledged}
            submitLabel="Dispatch BFP supporting engine"
            onDispatch={async (engine) => {
              setError('');
              setMessage('');
              const result = await window.api.dispatchBfpEngineSupport({
                incidentId: props.incidentId,
                stationId,
                engineNumber: engine.engine_number,
                engineRevision: engine.revision,
                handledById: scope.userId,
              });
              if (!result?.assignment?.id) throw new Error('Supporting BFP engine dispatch was not confirmed. Reload before retrying.');
              setMessage(`BFP Engine ${engine.engine_number} dispatched. The primary team was preserved.`);
              await props.onDispatched();
            }}
          />
        )
      ) : null
    ) : (
      <>
        {existing && <p className="text-xs text-slate-600 dark:text-slate-400">This station already has a {existing.status} team ({existing.assigned_officer_ids.length} officers). Review it under Participating station teams.</p>}
        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300"><input type="checkbox" checked={onlyAvailable} onChange={event => setOnlyAvailable(event.target.checked)} />Show only available supporting officers</label>
        <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 divide-y divide-slate-100 dark:divide-slate-700">
          {officers.map(officer => <label key={officer.id} className="flex items-center gap-2 p-3 text-sm text-slate-700 dark:text-slate-300">
            <input type="checkbox" disabled={disabled || !available(officer)} checked={officerIds.includes(officer.id)} onChange={event => setOfficerIds(current => event.target.checked ? [...current,officer.id] : current.filter(id => id !== officer.id))} />
            <span>{officer.display_name || officer.email}<span className="block text-xs text-slate-500">{officer.role} · {officer.status || 'No status'}</span></span>
          </label>)}
          {!officers.length && <p className="p-3 text-xs text-slate-500">{stationId ? 'No matching officers at this supporting station.' : 'Select a supporting station to view officers.'}</p>}
        </div>
        {officerIds.length>0 && <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Station team lead · Records arrival and submits the team report
          <select value={officerIds[0]} disabled={disabled} onChange={e=>setOfficerIds(ids=>[e.target.value,...ids.filter(id=>id!==e.target.value)])} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2 dark:border-slate-600 dark:bg-slate-800">
            {officerIds.map(id=><option key={id} value={id}>{props.officers.find(o=>o.id===id)?.display_name||id}</option>)}
          </select>
        </label>}
        <div><h4 className="text-xs font-medium text-slate-700 dark:text-slate-300">Supporting resources</h4>
          {resources.map(resource => <label key={resource.id} className="mt-2 flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300"><input type="checkbox" disabled={disabled} checked={resourceIds.includes(resource.id)} onChange={event => setResourceIds(current => event.target.checked ? [...current,resource.id] : current.filter(id => id !== resource.id))} />{resource.name}</label>)}
          {!resources.length && <p className="mt-1 text-xs text-slate-500">No available resources at this station. You can dispatch officers without resources.</p>}
        </div>
        {error && <p role="alert" className="text-xs text-red-600 dark:text-red-300">{error}</p>}
        <button type="button" disabled={disabled || !props.acknowledged || !stationId || !officerIds.length} onClick={() => void dispatch()} className="rounded-lg bg-purple-700 px-3 py-2 text-sm text-white disabled:opacity-50">{busy ? 'Dispatching…' : `Dispatch ${props.agency.toUpperCase()} supporting team`}</button>
      </>
    )}
    {message && <p role="status" className="text-xs text-green-700 dark:text-green-300">{message}</p>}
  </div>;
}
