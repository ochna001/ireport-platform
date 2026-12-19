export const BFP_ENGINE_NUMBERS = [1, 2, 3] as const;
export const MIN_BFP_ENGINE_CREW = 2;

export type BfpEngineNumber = typeof BFP_ENGINE_NUMBERS[number];

export interface BfpEngine {
  station_id: number;
  engine_number: BfpEngineNumber;
  vehicle_id: number;
  officer_ids: string[];
  lead_officer_id: string | null;
  revision: number;
}

export interface BfpEngineSelection {
  number: BfpEngineNumber;
  revision: number;
}

export interface SaveBfpEngineInput {
  stationId: number;
  number: BfpEngineNumber;
  vehicleId: number;
  officerIds: string[];
  leadOfficerId: string | null;
  expectedRevision: number;
}

export interface ClearBfpEngineInput {
  stationId: number;
  number: BfpEngineNumber;
  expectedRevision: number;
}
