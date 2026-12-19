export interface IntakeStation { id: number; name: string; agency: string }
export interface IncidentIntake {
  incident_id: string;
  owner_station_id: number | null;
  target_station_id: number | null;
  owner_station: IntakeStation | null;
  target_station: IntakeStation | null;
  state: 'awaiting_acceptance' | 'accepted' | 'transfer_pending' | 'main_dispatcher';
  revision: number;
  updated_at: string;
  accepted_at?: string | null;
  chief_review?: ChiefIncidentReview | null;
  routed_at: string;
  basis?: { reason?: string; routing_mode?: 'general_intake' | 'agency_intake'; supporting_agencies?: string[]; fallback_reason?: string; acceptance_authority?: 'station' | 'main_dispatcher' | 'main_dispatcher_override'; accepted_by?: string; override_reason?: string };
  history?: { revision: number; action: string; notes?: string | null; created_at: string }[];
}
export interface IntakeAction {
  incidentId: string; actorId: string; expectedRevision: number;
  action: 'route' | 'accept' | 'decline' | 'cancel_transfer' | 'override_accept';
  targetStationId?: number | null; notes?: string;
}
// acknowledgment_minutes is retained for old settings clients; routing has no acceptance deadline.
export interface DispatchReviewSettings { general_station_id: number | null; acknowledgment_minutes: number }
export interface DispatchReviewQueue {
  total: number; overdue: number;
  items: { id: string; reference: string | null; desk: string | null; state: string; waiting_since: string; due_at: string; overdue: boolean }[];
}

export interface ChiefIncidentReview {
  incident_id: string; station_id: number | null; lead_chief_id: string | null; lead_name?: string | null;
  status: 'pending' | 'acknowledged' | 'admin_fallback' | 'completed'; revision: number;
  raised_at: string; due_at: string; acknowledged_at: string | null; fallback_reason?: string | null;
}
export interface ChiefReviewAction {
  incidentId: string; actorId: string; expectedRevision: number;
  action: 'acknowledge' | 'complete'; notes?: string;
}
export interface ChiefSupervisionDashboard {
  urgent_cases: Array<ChiefIncidentReview & { id: string; reference: string; description: string; station: string | null; overdue: boolean }>;
  delayed_responses: Array<{ id: string; reference: string; description: string; status: string; assigned_at: string }>;
  assistance_requests: Array<{ id: number; incident_id: string; reference: string; status: string; created_at: string; overdue: boolean }>;
  capacity: Array<{ id: number; name: string; available_responders: number; available_resources: number; waiting_reports: number; active_teams: number }>;
  resource_conflicts: Array<{ kind: string; item_id: string; name: string; incident_id: string; incident_count: number }>;
  acknowledgment_minutes: number; generated_at: string;
}

export type ReviewPriority = 'immediate_review' | 'urgent_review' | 'review_needed' | 'routine_review' | 'undetermined';
export interface IncidentPriority {
  revision: number; selection: ReviewPriority | 'use_ai'; effective_priority: ReviewPriority;
  ai_priority: ReviewPriority; source: 'staff' | 'ai'; reason: string | null; actor_name: string | null; updated_at: string | null;
}
export interface PriorityDecisionInput {
  incidentId: string; actorId: string; expectedRevision: number;
  priority: Exclude<ReviewPriority, 'undetermined'> | 'use_ai'; reason: string;
}
