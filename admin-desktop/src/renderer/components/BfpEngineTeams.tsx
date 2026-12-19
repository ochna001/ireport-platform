import { Pencil, Plus, Shield, ShieldCheck, Shuffle, Trash2, Truck, Users, X, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BFP_ENGINE_NUMBERS, MIN_BFP_ENGINE_CREW, type BfpEngine, type BfpEngineNumber } from '../../shared/bfpEngines';
import { MIN_PNP_PATROL_CREW, PNP_PATROL_TEAM_NUMBERS, type PnpPatrolTeam } from '../../shared/pnpPatrolTeams';
import { Modal } from './ui';

export interface BfpRosterOfficer {
  id: string;
  display_name?: string;
  email?: string;
  station_id?: number | null;
  role?: string;
  status?: string;
}
export interface BfpVehicleResource {
  id: number;
  name: string;
  type: string;
  status: string;
}

/** Agency-neutral view of a saved station team (BFP engine or PNP patrol team). */
export interface StationTeam {
  station_id: number;
  number: BfpEngineNumber;
  vehicle_id: number;
  officer_ids: string[];
  lead_officer_id: string | null;
  revision: number;
}

interface TeamConfig {
  agency: 'bfp' | 'pnp';
  unit: string;
  teamNoun: string;
  teamsNoun: string;
  heading: string;
  ariaLabel: string;
  formId: string;
  changedToken: string;
  numbers: readonly BfpEngineNumber[];
  minCrew: number;
  Icon: LucideIcon;
  iconClass: string;
  list(stationId: number): Promise<StationTeam[]>;
  save(input: { stationId: number; number: BfpEngineNumber; vehicleId: number; officerIds: string[]; leadOfficerId: string | null; expectedRevision: number }): Promise<StationTeam>;
  clear(input: { stationId: number; number: BfpEngineNumber; expectedRevision: number }): Promise<unknown>;
}

const bfpToTeam = (team: BfpEngine): StationTeam => ({
  station_id: team.station_id, number: team.engine_number, vehicle_id: team.vehicle_id,
  officer_ids: team.officer_ids, lead_officer_id: team.lead_officer_id, revision: team.revision,
});
const bfpFromTeam = (team: StationTeam): BfpEngine => ({
  station_id: team.station_id, engine_number: team.number, vehicle_id: team.vehicle_id,
  officer_ids: team.officer_ids, lead_officer_id: team.lead_officer_id, revision: team.revision,
});
const pnpToTeam = (team: PnpPatrolTeam): StationTeam => ({
  station_id: team.station_id, number: team.team_number, vehicle_id: team.vehicle_id,
  officer_ids: team.officer_ids, lead_officer_id: team.lead_officer_id, revision: team.revision,
});
const pnpFromTeam = (team: StationTeam): PnpPatrolTeam => ({
  station_id: team.station_id, team_number: team.number, vehicle_id: team.vehicle_id,
  officer_ids: team.officer_ids, lead_officer_id: team.lead_officer_id, revision: team.revision,
});

const bfpConfig: TeamConfig = {
  agency: 'bfp', unit: 'Engine', teamNoun: 'engine team', teamsNoun: 'engine teams',
  heading: 'Engine teams', ariaLabel: 'BFP engine teams', formId: 'bfp-engine-form',
  changedToken: 'bfp_engine_changed', numbers: BFP_ENGINE_NUMBERS, minCrew: MIN_BFP_ENGINE_CREW,
  Icon: Truck, iconClass: 'text-red-600 dark:text-red-400',
  list: async (stationId) => (await window.api.getBfpEngines(stationId)).map(bfpToTeam),
  save: async (input) => bfpToTeam(await window.api.saveBfpEngine(input)),
  clear: (input) => window.api.clearBfpEngine(input),
};
const pnpConfig: TeamConfig = {
  agency: 'pnp', unit: 'Patrol Team', teamNoun: 'patrol team', teamsNoun: 'patrol teams',
  heading: 'Patrol teams', ariaLabel: 'PNP patrol teams', formId: 'pnp-patrol-form',
  changedToken: 'pnp_patrol_changed', numbers: PNP_PATROL_TEAM_NUMBERS, minCrew: MIN_PNP_PATROL_CREW,
  Icon: Shield, iconClass: 'text-blue-600 dark:text-blue-400',
  list: async (stationId) => (await window.api.getPnpPatrolTeams(stationId)).map(pnpToTeam),
  save: async (input) => pnpToTeam(await window.api.savePnpPatrolTeam(input)),
  clear: (input) => window.api.clearPnpPatrolTeam(input),
};

const fieldClass = 'mt-1 block min-h-10 w-full rounded-lg border border-border-token bg-surface px-3 text-sm text-fg-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500';
const buttonClass = 'inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border-token px-3 text-sm font-semibold text-fg-strong hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500';

const isReady = (officer?: BfpRosterOfficer) => officer?.status === 'available' || officer?.status === 'on_duty';

function shuffled<T>(items: T[]): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const swap = Math.floor(Math.random() * (index + 1));
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}

function StationTeamEditorModal({
  config,
  stationId,
  teamNumber,
  teams,
  officers,
  resources,
  onClose,
  onSaved,
  onCleared,
}: {
  config: TeamConfig;
  stationId: number;
  teamNumber: BfpEngineNumber | null;
  teams: StationTeam[];
  officers: BfpRosterOfficer[];
  resources: BfpVehicleResource[];
  onClose: () => void;
  onSaved: (saved: StationTeam) => void;
  onCleared: (teamNumber: BfpEngineNumber) => void;
}) {
  const { unit, minCrew } = config;
  const [vehicleId, setVehicleId] = useState(0);
  const [crew, setCrew] = useState<string[]>([]);
  const [lead, setLead] = useState('');
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    if (teamNumber === null) return;
    const team = teams.find((item) => item.number === teamNumber);
    setVehicleId(team?.vehicle_id ?? 0);
    setCrew(team ? team.officer_ids : Array<string>(minCrew).fill(''));
    setLead(team?.lead_officer_id ?? '');
    setSaveError('');
  }, [teamNumber, stationId]);

  const vehicles = resources.filter((resource) => resource.type.toLowerCase() === 'vehicle');
  const officerName = (id: string) => {
    const officer = officers.find((person) => person.id === id);
    return officer?.display_name || officer?.email || 'Responder unavailable';
  };
  const editingTeam = teams.find((team) => team.number === teamNumber);
  const busy = saving || clearing;
  const otherTeams = teams
    .filter((team) => team.number !== teamNumber)
    .sort((a, b) => a.number - b.number);
  const assignedTeamByVehicleId = new Map<number, BfpEngineNumber>();
  const assignedTeamByOfficerId = new Map<string, BfpEngineNumber>();
  for (const team of otherTeams) {
    if (!assignedTeamByVehicleId.has(team.vehicle_id)) {
      assignedTeamByVehicleId.set(team.vehicle_id, team.number);
    }
    for (const officerId of team.officer_ids) {
      if (!assignedTeamByOfficerId.has(officerId)) {
        assignedTeamByOfficerId.set(officerId, team.number);
      }
    }
  }
  const randomVehicles = vehicles.filter((vehicle) => vehicle.status === 'available' && !assignedTeamByVehicleId.has(vehicle.id));
  const availableOfficersForTeam = officers.filter((officer) => !assignedTeamByOfficerId.has(officer.id));
  const selectedCrew = crew.filter(Boolean);
  const conflictingOfficerIds = [...new Set(selectedCrew.filter((id) => assignedTeamByOfficerId.has(id)))];
  const hasVehicleConflict = assignedTeamByVehicleId.has(vehicleId);
  const targetRandomCount = Math.max(minCrew, crew.length);
  const canRandomize = randomVehicles.length > 0 && availableOfficersForTeam.length >= targetRandomCount;
  const hasValidLead = selectedCrew.length >= minCrew
    ? selectedCrew.includes(lead)
    : (!lead || selectedCrew.includes(lead));
  const canSave = (Boolean(editingTeam) || selectedCrew.length >= minCrew) &&
    vehicles.some((vehicle) => vehicle.id === vehicleId) && !hasVehicleConflict &&
    selectedCrew.every((id) => officers.some((officer) => officer.id === id)) &&
    new Set(selectedCrew).size === selectedCrew.length && conflictingOfficerIds.length === 0 && hasValidLead;

  function updateCrew(nextCrew: string[]) {
    setCrew(nextCrew);
    if (!nextCrew.includes(lead)) setLead('');
  }

  function randomizeTeam() {
    if (!canRandomize) return;
    const nextCrew = [
      ...shuffled(availableOfficersForTeam.filter(isReady)),
      ...shuffled(availableOfficersForTeam.filter((officer) => !isReady(officer))),
    ].slice(0, targetRandomCount);
    setVehicleId(shuffled(randomVehicles)[0].id);
    setCrew(nextCrew.map((officer) => officer.id));
    setLead(shuffled(nextCrew.filter(isReady))[0]?.id ?? shuffled(nextCrew)[0].id);
    setSaveError('');
  }

  async function save() {
    if (teamNumber === null || busy || !canSave) return;
    setSaving(true);
    setSaveError('');
    try {
      const saved = await config.save({
        stationId,
        number: teamNumber,
        vehicleId,
        officerIds: selectedCrew,
        leadOfficerId: lead && selectedCrew.includes(lead) ? lead : null,
        expectedRevision: editingTeam?.revision ?? 0,
      });
      onSaved(saved);
    } catch (error) {
      const message = error instanceof Error ? error.message.replace(/^.*?: Error: /, '') : '';
      setSaveError(message.includes(config.changedToken)
        ? `This team was updated elsewhere. Close this editor and reload the ${config.teamsNoun}.`
        : message || `Could not save the ${config.teamNoun}.`);
    } finally {
      setSaving(false);
    }
  }

  async function clearTeam() {
    if (teamNumber === null || !editingTeam || busy) return;
    setClearing(true);
    setSaveError('');
    try {
      await config.clear({
        stationId,
        number: teamNumber,
        expectedRevision: editingTeam.revision,
      });
      onCleared(teamNumber);
    } catch (error) {
      const message = error instanceof Error ? error.message.replace(/^.*?: Error: /, '') : '';
      setSaveError(message.includes(config.changedToken)
        ? `This team was updated elsewhere. Close this editor and reload the ${config.teamsNoun}.`
        : message || `Could not clear the ${config.teamNoun}.`);
    } finally {
      setClearing(false);
    }
  }

  const leadFieldId = `${config.formId}-lead`;
  return (
    <Modal isOpen={teamNumber !== null} title={`${editingTeam ? 'Edit' : 'Set up'} ${unit} ${teamNumber}`}
      busy={busy} onClose={onClose} footer={<>
        {editingTeam && (
          <button type="button" disabled={busy} onClick={() => void clearTeam()}
            className="mr-auto inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg border border-red-300 px-3 text-sm font-semibold text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950/50">
            <Trash2 size={14} aria-hidden="true" />
            {clearing ? 'Clearing…' : 'Clear team'}
          </button>
        )}
        <button type="button" className={buttonClass} disabled={busy} onClick={onClose}>Cancel</button>
        <button type="submit" form={config.formId} disabled={!canSave || busy}
          className="min-h-9 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50">
          {saving ? 'Saving…' : 'Save team'}
        </button>
      </>}>
      <form id={config.formId} onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <fieldset className="space-y-4" disabled={busy}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-fg-muted">
            {editingTeam
              ? `Unassign responders to free them for other ${config.agency === 'bfp' ? 'engines' : 'patrol teams'}, or save ${minCrew}+ with a lead to dispatch.`
              : `Choose a vehicle and at least ${minCrew === 2 ? 'two' : minCrew} responders.`}
          </p>
          <button type="button" className={`${buttonClass} disabled:opacity-50`} onClick={randomizeTeam} disabled={!canRandomize}
            title={canRandomize ? undefined : `Needs a ready vehicle and enough responders outside other ${config.unit.toLowerCase()} rosters.`}>
            <Shuffle size={15} aria-hidden="true" /> Randomize team
          </button>
        </div>
        <label className="block text-sm font-medium text-fg-strong">Vehicle
          <select className={fieldClass} value={vehicleId} required onChange={(event) => setVehicleId(Number(event.target.value))}>
            <option value={0}>Select a station vehicle</option>
            {vehicleId !== 0 && !vehicles.some((vehicle) => vehicle.id === vehicleId) && <option value={vehicleId} disabled>Vehicle unavailable</option>}
            {vehicles.map((vehicle) => {
              const assignedTeam = assignedTeamByVehicleId.get(vehicle.id);
              return (
                <option key={vehicle.id} value={vehicle.id} disabled={assignedTeam !== undefined}>
                  {vehicle.name}{vehicle.status === 'available' ? '' : ` · ${vehicle.status}`}{assignedTeam !== undefined ? ` · ${unit} ${assignedTeam}` : ''}
                </option>
              );
            })}
          </select>
        </label>
        <div className="space-y-3 rounded-xl border border-border-token bg-surface-subtle p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-fg-strong">Crew · {selectedCrew.length} selected</h3>
            <button type="button" className={`${buttonClass} disabled:opacity-50`} disabled={crew.length >= availableOfficersForTeam.length}
              onClick={() => setCrew([...crew, ''])}><Plus size={15} aria-hidden="true" /> Add responder</button>
          </div>
        {crew.length === 0 && (
          <p className="text-xs text-fg-muted">
            No responders assigned. Click &ldquo;Add responder&rdquo; or save to keep this {config.unit.toLowerCase()} unassigned.
          </p>
        )}
        {crew.map((id, index) => (
          <div key={index} className="flex items-end gap-2">
          <label className="block min-w-0 flex-1 text-sm font-medium text-fg-strong">Responder {index + 1}
            {id && id === lead && <span aria-hidden="true" className="ml-2 text-xs font-semibold text-blue-700 dark:text-blue-300">Lead</span>}
            <select className={fieldClass} value={id} required={!editingTeam} onChange={(event) => {
              updateCrew(crew.map((person, slot) => slot === index ? event.target.value : person));
            }}>
              <option value="">{editingTeam ? 'Unassigned' : 'Select a station responder'}</option>
              {id && !officers.some((officer) => officer.id === id) && <option value={id} disabled>Responder unavailable</option>}
              {officers.map((officer) => {
                const assignedTeam = assignedTeamByOfficerId.get(officer.id);
                return (
                  <option key={officer.id} value={officer.id}
                    disabled={crew.some((selected, slot) => selected === officer.id && slot !== index) || assignedTeam !== undefined}>
                    {officerName(officer.id)}{officer.status && !isReady(officer) ? ` · ${officer.status.replace(/_/g, ' ')}` : ''}{assignedTeam !== undefined ? ` · ${unit} ${assignedTeam}` : ''}
                  </option>
                );
              })}
            </select>
          </label>
          {(Boolean(editingTeam) || crew.length > minCrew) && <button type="button" className={`${buttonClass} min-h-10`}
            title="Unassign responder" aria-label={`Remove responder ${index + 1}`} onClick={() => updateCrew(crew.filter((_, slot) => slot !== index))}>
            <X size={16} aria-hidden="true" />
          </button>}
          </div>
        ))}
        {conflictingOfficerIds.length > 0 && (
          <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-300">
            {conflictingOfficerIds.map((id) => `${officerName(id)} (${unit} ${assignedTeamByOfficerId.get(id)})`).join(', ')} already assigned to another {config.unit.toLowerCase()}. Choose different responders before saving.
          </p>
        )}
        {conflictingOfficerIds.length === 0 && editingTeam && selectedCrew.length < minCrew && (
          <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
            Needs at least {minCrew} responders to dispatch. Saving now frees removed responders for other {config.agency === 'bfp' ? 'engines' : 'patrol teams'}.
          </p>
        )}
        {conflictingOfficerIds.length === 0 && (!editingTeam || selectedCrew.length >= minCrew) && availableOfficersForTeam.length < crew.length && (
          <p className="text-xs text-fg-muted">
            Not enough unassigned responders remain at this station for all {crew.length} slots.
          </p>
        )}
        </div>
        <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm font-semibold text-blue-900 dark:border-blue-900 dark:bg-blue-950/60 dark:text-blue-200">
          <label htmlFor={leadFieldId} className="flex items-center gap-2"><ShieldCheck size={17} aria-hidden="true" />Team lead</label>
          <select id={leadFieldId} aria-describedby={`${leadFieldId}-role`} className={fieldClass} value={lead}
            required={selectedCrew.length >= minCrew} disabled={selectedCrew.length === 0}
            onChange={(event) => setLead(event.target.value)}>
            <option value="">{selectedCrew.length === 0 ? 'Assign responders first' : 'Select the lead from this crew'}</option>
            {selectedCrew.map((id) => <option key={id} value={id}>{officerName(id)}</option>)}
          </select>
          <p id={`${leadFieldId}-role`} className="mt-2 text-xs font-normal">Receives the assignment in the Responder app.</p>
        </div>
        {saveError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{saveError}</p>}
        </fieldset>
      </form>
    </Modal>
  );
}

function StationTeamManager({ config, stationId, resources }: { config: TeamConfig; stationId: number; resources: BfpVehicleResource[] }) {
  const { unit, minCrew, Icon } = config;
  const [teams, setTeams] = useState<StationTeam[] | null>(null);
  const [officers, setOfficers] = useState<BfpRosterOfficer[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState<BfpEngineNumber | null>(null);

  useEffect(() => {
    let current = true;
    setLoadError(false);
    async function load() {
      try {
        const [saved, responders] = await Promise.all([
          config.list(stationId),
          window.api.getOfficersByAgency(config.agency),
        ]);
        if (current) {
          setTeams(saved);
          setOfficers(responders.filter((officer) => officer.station_id === stationId && officer.role === 'Field Officer'));
        }
      } catch {
        if (current) setLoadError(true);
      }
    }
    void load();
    return () => { current = false; };
  }, [stationId, reload]);

  const vehicles = resources.filter((resource) => resource.type.toLowerCase() === 'vehicle');
  const officerName = (id: string) => {
    const officer = officers.find((person) => person.id === id);
    return officer?.display_name || officer?.email || 'Responder unavailable';
  };

  return (
    <section aria-label={config.ariaLabel} className="rounded-xl border border-border-token bg-surface p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-base font-semibold text-fg-strong"><Icon size={18} className={config.iconClass} aria-hidden="true" />{config.heading}</h3>
        <button type="button" className={buttonClass} onClick={() => { setTeams(null); setReload((value) => value + 1); }}>
          Reload teams
        </button>
      </div>
      {loadError ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">Could not load {config.teamsNoun}.</p>
        : !teams ? <p role="status" className="text-sm text-fg-muted">Loading {config.teamsNoun}…</p>
        : <ul className="space-y-3">
          {config.numbers.map((number) => {
            const team = teams.find((item) => item.number === number);
            const vehicle = vehicles.find((item) => item.id === team?.vehicle_id);
            const overlapTeam = team && teams.find((other) => other.number !== team.number && other.officer_ids.some((id) => team.officer_ids.includes(id)));
            const missingLead = Boolean(team && (!team.lead_officer_id || !team.officer_ids.includes(team.lead_officer_id)));
            const needsResponders = Boolean(team && team.officer_ids.length < minCrew);
            const incomplete = needsResponders || missingLead;
            const ready = !incomplete && !overlapTeam && vehicle?.status === 'available' && team?.officer_ids.every((id) => isReady(officers.find((officer) => officer.id === id)));
            const otherMembers = team ? team.officer_ids.filter((id) => id !== team.lead_officer_id) : [];
            const crewCountLabel = team ? `${team.officer_ids.length} ${team.officer_ids.length === 1 ? 'responder' : 'responders'}` : '';
            return (
              <li key={number} className="rounded-xl border border-border-token bg-surface-subtle p-3 sm:p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-sm font-semibold text-fg-strong">{unit} {number}</h4>
                      {team && <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${ready ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300'}`}>{incomplete ? 'Incomplete' : ready ? 'Ready' : 'Unavailable'}</span>}
                    </div>
                    <p className="mt-1 text-sm text-fg-muted">{team ? `${vehicle?.name || 'Vehicle unavailable'} · ${crewCountLabel}` : 'Team needs setup'}</p>
                  </div>
                  <button type="button" className={buttonClass} onClick={() => setEditing(number)}
                    aria-label={`${team ? 'Edit' : 'Set up'} ${unit} ${number}`}>
                    {team ? <Pencil size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
                    {team ? 'Edit team' : 'Set up'}
                  </button>
                </div>
                {team && <div className="mt-3 space-y-2">
                  {overlapTeam && <p className="text-xs font-medium text-amber-800 dark:text-amber-300">Shares responder with {unit} {overlapTeam.number}</p>}
                  {incomplete && <p className="text-xs font-medium text-amber-800 dark:text-amber-300">{needsResponders ? `Needs at least ${minCrew} responders to dispatch` : 'Select a team lead to dispatch'}</p>}
                  {team.lead_officer_id && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-900 dark:bg-blue-950/60 dark:text-blue-200">
                      <ShieldCheck size={16} aria-hidden="true" />
                      <strong>{officerName(team.lead_officer_id)}</strong>
                      <span className="text-xs">Team lead · Receives assignment</span>
                    </div>
                  )}
                  {otherMembers.length > 0 && (
                    <p className="flex items-start gap-2 px-1 text-sm text-fg-muted">
                      <Users size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                      {otherMembers.map(officerName).join(', ')}
                    </p>
                  )}
                </div>}
              </li>
            );
          })}
        </ul>}
      <StationTeamEditorModal
        config={config}
        stationId={stationId}
        teamNumber={editing}
        teams={teams ?? []}
        officers={officers}
        resources={resources}
        onClose={() => setEditing(null)}
        onSaved={(saved) => {
          setTeams((current) => [...(current ?? []).filter((team) => team.number !== saved.number), saved]);
          setEditing(null);
        }}
        onCleared={(clearedNumber) => {
          setTeams((current) => (current ?? []).filter((team) => team.number !== clearedNumber));
          setEditing(null);
        }}
      />
    </section>
  );
}

export function BfpEngineEditorModal({
  stationId,
  engineNumber,
  teams,
  officers,
  resources,
  onClose,
  onSaved,
  onCleared,
}: {
  stationId: number;
  engineNumber: BfpEngineNumber | null;
  teams: BfpEngine[];
  officers: BfpRosterOfficer[];
  resources: BfpVehicleResource[];
  onClose: () => void;
  onSaved: (saved: BfpEngine) => void;
  onCleared: (engineNumber: BfpEngineNumber) => void;
}) {
  return (
    <StationTeamEditorModal config={bfpConfig} stationId={stationId} teamNumber={engineNumber}
      teams={teams.map(bfpToTeam)} officers={officers} resources={resources} onClose={onClose}
      onSaved={(saved) => onSaved(bfpFromTeam(saved))} onCleared={onCleared} />
  );
}

export function PnpPatrolTeamEditorModal({
  stationId,
  teamNumber,
  teams,
  officers,
  resources,
  onClose,
  onSaved,
  onCleared,
}: {
  stationId: number;
  teamNumber: BfpEngineNumber | null;
  teams: PnpPatrolTeam[];
  officers: BfpRosterOfficer[];
  resources: BfpVehicleResource[];
  onClose: () => void;
  onSaved: (saved: PnpPatrolTeam) => void;
  onCleared: (teamNumber: BfpEngineNumber) => void;
}) {
  return (
    <StationTeamEditorModal config={pnpConfig} stationId={stationId} teamNumber={teamNumber}
      teams={teams.map(pnpToTeam)} officers={officers} resources={resources} onClose={onClose}
      onSaved={(saved) => onSaved(pnpFromTeam(saved))} onCleared={onCleared} />
  );
}

export function PnpPatrolTeams({ stationId, resources }: { stationId: number; resources: BfpVehicleResource[] }) {
  return <StationTeamManager config={pnpConfig} stationId={stationId} resources={resources} />;
}

export default function BfpEngineTeams({ stationId, resources }: { stationId: number; resources: BfpVehicleResource[] }) {
  return <StationTeamManager config={bfpConfig} stationId={stationId} resources={resources} />;
}
