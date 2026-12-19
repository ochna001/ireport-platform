import { ShieldCheck, Truck, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BFP_ENGINE_NUMBERS, MIN_BFP_ENGINE_CREW, type BfpEngine, type BfpEngineNumber } from '../../shared/bfpEngines';
import { normalizeUpdateError } from '../utils/incidentWorkflowError';

interface Officer {
  id: string;
  display_name?: string;
  email?: string;
  station_id?: number | null;
  role?: string;
  status?: string;
}

interface Resource {
  id: number;
  name: string;
  station_id?: number | null;
  type?: string;
  status: string;
}

interface StationAssignment {
  id?: number;
  incident_id?: string;
  station_id: number;
  role?: string;
  status: string;
  operational_released_at?: string | null;
  bfp_engine_number?: number | null;
  assigned_officer_ids?: string[] | null;
  completed_officer_ids?: string[] | null;
  assigned_resource_ids?: number[] | null;
}

export interface BfpEngineSupportPickerProps {
  stationId: number;
  incidentId: string;
  officers: Officer[];
  resources: Resource[];
  stationAssignments: StationAssignment[];
  otherStationAssignments?: StationAssignment[];
  disabled?: boolean;
  submitLabel?: string;
  onDispatch: (engine: BfpEngine) => Promise<void>;
}

const isActiveAssignment = (assignment: StationAssignment) =>
  ['pending', 'accepted', 'assigned', 'in_progress'].includes(assignment.status) && !assignment.operational_released_at;

/**
 * Station-team picker for BFP supporting / backup dispatches.
 * Selects a preset Engine 1-3 unit with its bundled vehicle, crew, and Team Lead.
 */
export default function BfpEngineSupportPicker({
  stationId,
  incidentId,
  officers,
  resources,
  stationAssignments,
  otherStationAssignments = [],
  disabled = false,
  submitLabel = 'Dispatch BFP backup engine',
  onDispatch,
}: BfpEngineSupportPickerProps) {
  const [engines, setEngines] = useState<BfpEngine[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  const [selectedNumber, setSelectedNumber] = useState<BfpEngineNumber | null>(null);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');

  useEffect(() => {
    setSelectedNumber(null);
    setSubmitError('');
  }, [stationId, incidentId]);

  useEffect(() => {
    if (!stationId) {
      setEngines([]);
      return;
    }
    let active = true;
    setLoadError(false);
    Promise.resolve(window.api.getBfpEngines?.(stationId) ?? [])
      .then((data) => {
        if (!active) return;
        setEngines(data || []);
      })
      .catch(() => {
        if (!active) return;
        setLoadError(true);
      });
    return () => {
      active = false;
    };
  }, [stationId, reloadCount, stationAssignments.length]);

  const activeAllAssignments = [...stationAssignments, ...otherStationAssignments.filter((item) => item.incident_id !== incidentId)]
    .filter(isActiveAssignment);

  const unavailableReason = (team: BfpEngine, allTeams: BfpEngine[]): { reason: string; badge: string } => {
    const alreadyOnIncident = stationAssignments.some(
      (assignment) =>
        isActiveAssignment(assignment) &&
        assignment.station_id === team.station_id &&
        assignment.bfp_engine_number === team.engine_number,
    );
    if (alreadyOnIncident) {
      return { reason: `Engine ${team.engine_number} is already assigned to this incident`, badge: 'Already on incident' };
    }

    const vehicle = resources.find((resource) => resource.id === team.vehicle_id);
    if (!vehicle || vehicle.station_id !== team.station_id || (vehicle.type || '').toLowerCase() !== 'vehicle') {
      return { reason: 'Vehicle unavailable', badge: 'Unavailable' };
    }
    if (vehicle.status === 'maintenance') {
      return { reason: 'Vehicle in maintenance', badge: 'Unavailable' };
    }
    const vehicleHeld = activeAllAssignments.some((assignment) =>
      (assignment.assigned_resource_ids || []).map(Number).includes(Number(vehicle.id)),
    );
    if (vehicleHeld || vehicle.status !== 'available') {
      return { reason: 'Vehicle already deployed', badge: 'Unavailable' };
    }

    if (team.officer_ids.length < MIN_BFP_ENGINE_CREW) {
      return { reason: 'Needs at least 2 responders', badge: 'Incomplete' };
    }
    if (!team.lead_officer_id || !team.officer_ids.includes(team.lead_officer_id)) {
      return { reason: 'Needs a team lead', badge: 'Incomplete' };
    }

    for (const officerId of team.officer_ids) {
      const officer = officers.find((person) => person.id === officerId);
      if (!officer || officer.station_id !== team.station_id) {
        return { reason: 'Crew member unavailable', badge: 'Unavailable' };
      }
      const held = activeAllAssignments.some(
        (assignment) =>
          (assignment.assigned_officer_ids || []).includes(officerId) &&
          !(assignment.completed_officer_ids || []).includes(officerId),
      );
      if (held || !['available', 'on_duty'].includes((officer.status || '').toLowerCase())) {
        return { reason: `${officer.display_name || officer.email || 'Crew member'} is unavailable`, badge: 'Unavailable' };
      }
      const sharedEngine = allTeams.find((other) => other.engine_number < team.engine_number && other.officer_ids.includes(officerId));
      if (sharedEngine) {
        return {
          reason: `${officer.display_name || 'Crew member'} is already on Engine ${sharedEngine.engine_number}`,
          badge: 'Unavailable',
        };
      }
    }

    return { reason: '', badge: 'Ready' };
  };

  const selectedEngine = selectedNumber
    ? (engines ?? []).find((item) => item.engine_number === selectedNumber) || null
    : null;
  const selectedStatus = selectedEngine && engines ? unavailableReason(selectedEngine, engines) : null;
  const canDispatch = !disabled && !busy && Boolean(selectedEngine) && !selectedStatus?.reason;

  const handleDispatch = async () => {
    if (!selectedEngine || !canDispatch) return;
    setBusy(true);
    setSubmitError('');
    try {
      await onDispatch(selectedEngine);
      setSelectedNumber(null);
      setReloadCount((count) => count + 1);
    } catch (error: unknown) {
      const raw = error instanceof Error ? error.message : String(error ?? '');
      if (/bfp_engine_changed/i.test(raw)) {
        setReloadCount((count) => count + 1);
        setSelectedNumber(null);
      }
      setSubmitError(normalizeUpdateError(error));
    } finally {
      setBusy(false);
    }
  };

  if (loadError) {
    return (
      <p role="alert" className="text-xs text-red-700 dark:text-red-300">
        Could not load BFP engines.{' '}
        <button type="button" onClick={() => setReloadCount((count) => count + 1)} className="font-semibold underline">
          Try again
        </button>
      </p>
    );
  }

  if (!engines) {
    return <p role="status" className="text-xs text-fg-muted">Loading BFP engine teams…</p>;
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-xs font-semibold text-fg-strong">
        <Truck size={14} className="text-red-600 dark:text-red-400" aria-hidden="true" />
        <span>Select backup BFP engine team (Engine 1–3)</span>
      </div>

      <ul aria-label="Backup BFP engine teams" className="space-y-2">
        {BFP_ENGINE_NUMBERS.map((number) => {
          const engine = engines.find((item) => item.engine_number === number);
          if (!engine) {
            return (
              <li key={number} className="rounded-lg border border-dashed border-border-token bg-surface px-3 py-2">
                <p className="text-xs font-semibold text-fg-strong">Engine {number}</p>
                <p className="text-xs text-fg-muted">Not set up yet</p>
              </li>
            );
          }

          const { reason, badge } = unavailableReason(engine, engines);
          const isSelected = selectedNumber === engine.engine_number;
          const vehicleName = resources.find((resource) => resource.id === engine.vehicle_id)?.name || 'Vehicle unavailable';
          const leadName = engine.lead_officer_id
            ? officers.find((officer) => officer.id === engine.lead_officer_id)?.display_name || 'Responder unavailable'
            : null;
          const crewCountLabel = `${engine.officer_ids.length} ${engine.officer_ids.length === 1 ? 'responder' : 'responders'}`;

          return (
            <li
              key={number}
              className={`rounded-lg border p-2.5 transition-colors ${
                isSelected
                  ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500 dark:border-blue-400 dark:bg-blue-950/30 dark:ring-blue-400'
                  : 'border-border-token bg-surface'
              }`}
            >
              <button
                type="button"
                disabled={disabled || busy || Boolean(reason)}
                onClick={() => {
                  setSelectedNumber(engine.engine_number);
                  setSubmitError('');
                }}
                className="w-full rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-75"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-fg-strong">Engine {engine.engine_number}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                      badge === 'Already on incident'
                        ? 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-200'
                        : reason
                          ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300'
                          : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                    }`}
                  >
                    {badge}
                  </span>
                  {isSelected && (
                    <span className="rounded-full bg-blue-600 px-2 py-0.5 text-[11px] font-semibold text-white">Selected</span>
                  )}
                </div>
                <p className="mt-1 text-xs text-fg-muted">
                  {vehicleName} · {crewCountLabel}
                  {leadName ? ` · Lead: ${leadName}` : ''}
                </p>
                {reason && <p className="mt-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">{reason}</p>}
              </button>
            </li>
          );
        })}
      </ul>

      {selectedEngine && (
        <div className="space-y-1.5 rounded-lg border border-blue-200 bg-surface p-2.5 text-xs dark:border-blue-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold text-fg-strong">Engine {selectedEngine.engine_number} lineup</p>
            <span className="text-fg-muted">
              {resources.find((resource) => resource.id === selectedEngine.vehicle_id)?.name || 'Vehicle unavailable'} ·{' '}
              {selectedEngine.officer_ids.length} responders
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 rounded bg-blue-50 px-2.5 py-1.5 text-blue-900 dark:bg-blue-950/60 dark:text-blue-200">
            <ShieldCheck size={14} aria-hidden="true" />
            <strong>
              {selectedEngine.lead_officer_id
                ? officers.find((officer) => officer.id === selectedEngine.lead_officer_id)?.display_name || 'Responder unavailable'
                : 'No lead selected'}
            </strong>
            <span>Team lead · Receives assignment</span>
          </div>
          <div className="flex items-start gap-1.5 px-1 text-fg-muted">
            <Users size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
            <p>
              {selectedEngine.officer_ids
                .filter((id) => id !== selectedEngine.lead_officer_id)
                .map((id) => officers.find((officer) => officer.id === id)?.display_name || 'Responder unavailable')
                .join(', ')}
            </p>
          </div>
        </div>
      )}

      {submitError && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-300">
          {submitError}
        </p>
      )}

      <button
        type="button"
        disabled={!canDispatch}
        onClick={() => void handleDispatch()}
        className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
      >
        {busy ? 'Dispatching…' : submitLabel}
      </button>
    </div>
  );
}
