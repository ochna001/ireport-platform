export const PNP_PATROL_TEAM_NUMBERS = [1, 2, 3] as const;
export const MIN_PNP_PATROL_CREW = 2;

export type PnpPatrolTeamNumber = typeof PNP_PATROL_TEAM_NUMBERS[number];

export interface PnpPatrolTeam {
  station_id: number;
  team_number: PnpPatrolTeamNumber;
  vehicle_id: number;
  officer_ids: string[];
  lead_officer_id: string | null;
  revision: number;
}

export interface PnpPatrolTeamSelection {
  number: PnpPatrolTeamNumber;
  revision: number;
}

export interface SavePnpPatrolTeamInput {
  stationId: number;
  number: PnpPatrolTeamNumber;
  vehicleId: number;
  officerIds: string[];
  leadOfficerId: string | null;
  expectedRevision: number;
}

export interface ClearPnpPatrolTeamInput {
  stationId: number;
  number: PnpPatrolTeamNumber;
  expectedRevision: number;
}
