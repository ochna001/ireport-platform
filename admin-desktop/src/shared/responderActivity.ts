export interface ResponderActivityRequest {
  actorId: string; responderId: string; from?: string; to?: string;
  search?: string; kind?: string; offset?: number;
}

export interface ResponderActivity {
  profile: { id: string; name: string; status: string | null; disabled: boolean; station: string | null; agency: string | null };
  current: Array<{ incident_id: string; reference: string | null; incident_status: string; station: string | null; role: string; arrived: boolean; report_completed: boolean }>;
  events_total: number;
  events: Array<{ id: string; incident_id: string; reference: string | null; incident_status: string; created_at: string; action: string; kind: string; scope: string; recorded_status: string | null; notes: string | null; station: string | null; label: string; actor_label: string }>;
  incidents_total: number;
  incidents: Array<{ incident_id: string; reference: string | null; description: string | null; status: string; first_recorded_at: string; last_activity_at: string; stations: string | null; roles: string | null }>;
}
