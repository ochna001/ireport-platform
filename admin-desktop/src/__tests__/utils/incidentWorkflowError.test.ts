import { describe, expect, it } from 'vitest';
import { normalizeUpdateError } from '../../renderer/utils/incidentWorkflowError';

describe('incident workflow failures give a usable next action', () => {
  it.each([
    ['intake_acceptance_required: The responsible desk must accept intake', 'acknowledge'],
    ['responder_required: Assign a named responder', 'named responder'],
    ['officer_unavailable: already assigned', 'Refresh availability'],
    ['resource_unavailable: already deployed', 'Refresh availability'],
    ['officer_ownership_mismatch', 'assigned station'],
    ['resource_ownership_mismatch', 'assigned station'],
    ['station_agency_mismatch', 'matching station'],
    ['assignment_conflict: held by another team', 'another active team'],
    ['incident_revision_conflict', 'Refresh it'],
    ['incident_revision_required', 'Refresh it'],
    ['terminal_incident', 'Reopen'],
    ['terminal_assignment_locked', 'Reopen'],
    ['operational_note_required', 'Enter an operational note'],
    ['unfinished_assignments: Lead responders have not all submitted documentation', 'documentation'],
    ['unfinished_assignments: Route or reject open assistance requests before returning to pending', 'assistance requests'],
    ['unfinished_assignments: Complete all participating station assignments', 'Complete or release'],
    ['transfer_confirmation_required', 'lead transfer'],
    ['A verified dispatcher is required', 'permission'],
    ['Dispatch recommendation is not awaiting approval', 'latest recommendation'],
    ['Dispatch recommendation has expired', 'expired'],
    ['rejection_reason_required', 'reason'],
    ['final_report_required', 'final report'],
  ])('explains %s even through an Electron IPC wrapper', (message, action) => {
    expect(normalizeUpdateError(new Error(`Error invoking remote method 'db:updateIncidentStatus': Error: ${message}`))).toContain(action);
  });
  it('does not display unknown internal database details', () => {
    expect(normalizeUpdateError(new Error('internal unexpected constraint details'))).toBe('We could not save these changes. Review the fields and try again.');
  });
});
