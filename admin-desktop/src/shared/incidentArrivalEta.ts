export type IncidentArrivalEta =
  | { state: 'en_route'; duration_seconds: number | null; updated_at: string }
  | { state: 'arrived'; arrived_at: string | null };
