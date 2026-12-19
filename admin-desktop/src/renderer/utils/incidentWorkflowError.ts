/** Explain analysis failures without exposing IPC wrappers or server payloads. */
export function normalizeAnalysisError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (/sign-in session|authenticated.*session|\b401\b|token.*expired/i.test(raw)) return 'Your sign-in session is unavailable or expired. Sign out, sign in again, then retry analysis.';
  if (/PIN Admin|not configured/i.test(raw)) return 'Admin online access could not be connected. Check your connection and retry. Contact the system administrator if this continues.';
  if (/\b403\b|not authorized|forbidden/i.test(raw)) return 'Your account cannot analyze this report. Use the responsible station account or contact the Admin.';
  if (/network|fetch|timeout|offline|econn|\b50[234]\b/i.test(raw)) return 'AI analysis could not reach the server. Check your connection and try again.';
  return 'AI analysis could not be completed. Try again in a moment. You can still review the report and response plan.';
}

/** Convert known workflow denials into the action the dispatcher can take. */
export function normalizeUpdateError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (/rejection_reason_required/i.test(raw)) return 'Add a reason explaining why this report is being rejected.';
  if (/rejection_status_conflict/i.test(raw)) return 'Only a report awaiting a response team can be rejected. Refresh the incident to review its current status.';
  if (/rejection_assignment_conflict/i.test(raw)) return 'This report has a recorded response team or open assistance request. Review its response workflow instead of rejecting it.';
  if (/bfp_engine_changed/i.test(raw)) return 'The engine team changed. Review the refreshed crew and select the engine again.';
  if (/bfp_engine_routing/i.test(raw)) return 'Save the BFP station routing before assigning an engine.';
  if (/all 3 bfp engines/i.test(raw)) return 'All 3 BFP engines (Engine 1–3) are already assigned to this incident.';
  if (/bfp_engine_unavailable/i.test(raw)) return 'The engine’s crew or vehicle is unavailable. Review the lineup or choose another engine.';
  if (/pnp_patrol_changed/i.test(raw)) return 'The patrol team changed. Review the refreshed crew and select the patrol team again.';
  if (/pnp_patrol_routing/i.test(raw)) return 'Save the PNP station routing before assigning a patrol team.';
  if (/pnp_patrol_unavailable/i.test(raw)) return 'The patrol team’s crew or vehicle is unavailable. Review the lineup or choose another patrol team.';
  if (/incident_revision_conflict|incident_revision_required|team changed/i.test(raw)) return 'This incident changed since you opened it. Refresh it, review the latest details, and try again.';
  if (/terminal_incident|terminal_assignment_locked|cannot dispatch a terminal/i.test(raw)) return 'This report is already finished. Reopen it before assigning responders or requesting support.';
  if (/operational_note_required/i.test(raw)) return 'Enter an operational note before saving.';
  if (/review_note_assignment_conflict/i.test(raw)) return 'Choose Assigned and review the response plan before selecting a station or responders.';
  if (/intake_acceptance_required/i.test(raw)) return 'Refresh the report routing, select its responsible station, and choose the responders.';
  if (/responder_required|select at least one responder/i.test(raw)) return 'Select at least one named responder before assigning this incident.';
  if (/dispatch_plan_required/i.test(raw)) return 'Select a response agency and assigned station before applying an active assignment.';
  if (/agency_required/i.test(raw)) return 'Select a configured response agency before assigning this incident.';
  if (/station_agency_mismatch/i.test(raw)) return 'The selected station does not belong to the response agency. Choose a matching station.';
  if (/officer_ownership_mismatch/i.test(raw)) return 'Every selected responder must belong to the assigned station. Review the responder selection.';
  if (/resource_ownership_mismatch/i.test(raw)) return 'Every selected resource must belong to the assigned station. Review the resource selection.';
  if (/officer_unavailable|selected officers are no longer available/i.test(raw)) return 'A selected responder is no longer available. Refresh availability and choose an available responder.';
  if (/resource_unavailable|selected resources are no longer available/i.test(raw)) return 'A selected resource is no longer available. Refresh availability and choose an available resource.';
  if (/assignment_conflict/i.test(raw)) return 'A selected responder or resource is held by another active team. Refresh availability and review your selections.';
  if (/transfer_confirmation_required/i.test(raw)) return 'Changing the primary station requires an explicit lead transfer. Review the station change before saving.';
  if (/status_assignment_conflict/i.test(raw)) return 'Pending incidents cannot have a station, responders, or resources assigned. Change the status to Assigned or clear the assignment first.';
  if (/unfinished_assignments.*documentation/i.test(raw)) return 'Required responder documentation is still incomplete. Review the responder reports before resolving this incident.';
  if (/unfinished_assignments.*assistance requests/i.test(raw)) return 'Route or reject the open assistance requests before returning this incident to Pending.';
  if (/unfinished_assignments/i.test(raw)) return 'Participating teams or assistance requests are still active. Complete or release them before finishing this change.';
  if (/final_report_required/i.test(raw)) return 'Complete the final report before closing this incident.';
  if (/incident_is_locked|already .*cannot be modified/i.test(raw)) return 'This incident is locked and can no longer be modified.';
  if (/expired/i.test(raw)) return 'The dispatch recommendation expired. Refresh it, review the new recommendation, then try again.';
  if (/not awaiting approval|recommendation not found/i.test(raw)) return 'This dispatch recommendation is no longer current. Refresh and review the latest recommendation.';
  if (/permission|not authorized|forbidden|rls|verified dispatcher|dispatcher .*required|identity.*match/i.test(raw)) return 'You do not have permission to make this update. Contact the Admin if access is incorrect.';
  if (/network|fetch|timeout|offline|econn/i.test(raw)) return 'The update could not reach the server. Check your connection and try again.';
  if (/Unsupported incident status/i.test(raw)) return 'This status is not supported by the current workflow. Refresh the incident and choose an available status.';
  return 'We could not save these changes. Review the fields and try again.';
}
