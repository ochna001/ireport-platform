/**
 * Renderer integration test for Agent K's full assessment panel in the
 * IncidentDetail page. Renders the actual page through react-router with a
 * mocked window.api and asserts the full assessment (overview, conclusion,
 * photo-by-photo findings, reasoning, verification flags, recommendations,
 * remaining questions, and version history) is actually displayed.
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import IncidentDetail from '../../renderer/pages/IncidentDetail';
import { mockApi } from '../setup';

const sessionScope = vi.hoisted(() => vi.fn());

vi.mock('../../renderer/components/RouteMap', () => ({
  RouteMap: () => <div data-testid="route-map">Map placeholder</div>,
}));

vi.mock('../../renderer/utils/sessionScope', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../renderer/utils/sessionScope')>(),
  getSessionScope: sessionScope,
  isStationScoped: () => false,
}));

const incident = {
  id: 'incident-agentk-1',
  reporter_id: 'resident-1',
  short_code: 'AK1',
  agency_type: 'unknown',
  reporter_name: 'Marin',
  reporter_age: 34,
  reporter_phone: '09170000000',
  description: 'Smoke reported coming from a house across the street.',
  status: 'pending',
  location_address: 'Daet',
  created_at: '2026-08-05T00:00:00.000Z',
  latitude: 14.11,
  longitude: 122.95,
  media_urls: [],
  assigned_station_id: null,
  assigned_officer_id: null,
  assigned_officer_ids: [],
  assigned_resource_ids: [],
};

const assessmentResponse = {
  incident_id: 'incident-agentk-1',
  advisory_only: true,
  assessments: [
    {
      incident_id: 'incident-agentk-1',
      assessment_version: 1,
      created_at: '2026-08-05T01:00:00.000Z',
      is_current: true,
    },
  ],
  views: {
    admin: {
      version: 1,
      is_current: true,
      accepted: true,
      source: 'coordinator',
      overview: 'All three photographs show clear, active structure fire evidence with extensive smoke.',
      likely_incident_type: 'fire',
      emergency_state: 'confirmed_emergency',
      severity: 4,
      urgency: 'urgent',
      confidence: 'high',
      alternative_interpretations: ['Exact fire origin is not visible in any photo'],
      people_potentially_affected: ['Residents of the two residential structures'],
      visible_hazards: ['downed power line', 'collapsing roof'],
      supporting_context: ['The building is a mixed-use structure with commercial stalls at the ground floor'],
      contradictions: [],
      missing_information: ['Current number of occupants'],
      questions_to_improve_confidence: ['Has the fire reached the roof yet?'],
      recommended_admin_actions: ['Dispatch the nearest BFP unit immediately', 'Notify MDRRMO for fire line support'],
      responder_considerations: ['Keep a 15m isolation radius and stage upwind'],
      verification_flags: [
        {
          code: 'slow_motion',
          message: 'Fire appears live but footage lacks a timestamp to confirm onset time',
          confidence: 'high',
          evidence: [],
        },
      ],
      reasoning: [
        {
          conclusion: 'Active structure fire',
          evidence: ['visible_flames', 'smoke_plume'],
          explanation: 'Flames are visible on two distinct structures across three photographs.',
        },
      ],
      photo_findings: [
        {
          media_id: 'photo-1',
          order: 1,
          accepted: true,
          headline: 'Visible smoke and high flames',
          grounded_description: 'The photograph shows flames rising above the roofline.',
          image_quality: 'good',
          incident_signals: [['fire', 0.98]],
        },
      ],
      related_reports: [],
    },
    responder: {
      version: 1,
      likely_incident_type: 'fire',
      emergency_state: 'confirmed_emergency',
      important_uncertainties: ['exact fire origin'],
    },
    resident: {
      version: 1,
      likely_incident_type: 'fire',
      status_text: 'fire reported',
      clarification_questions: ['Has the fire reached the roof yet?'],
    },
  },
  related_reports: [],
};

describe('IncidentDetail full Agent K assessment display', () => {
  beforeEach(() => {
    sessionScope.mockReturnValue({ role: 'Admin', userId: 'admin-1' });
    mockApi.getIncident.mockResolvedValue(incident);
    mockApi.getIncidentAssessmentV2.mockResolvedValue(assessmentResponse);
    mockApi.getAgentKConversationTranscript.mockResolvedValue({ incident_id: incident.id, transcript: null });
    mockApi.getResidentConversation.mockResolvedValue([]);
    mockApi.getAgencies.mockResolvedValue([]);
    mockApi.getAgencyStations.mockResolvedValue([{id:10,name:'BFP station',agency_id:1,latitude:14.11,longitude:122.95,agencies:{short_name:'bfp'}}]);
    Object.assign(window.api,{getIncidentIntake:vi.fn().mockResolvedValue(null)});
    mockApi.getNearbyServices.mockResolvedValue([]);
    mockApi.getIncidents.mockResolvedValue({ data: [], total: 0 });
    mockApi.getIncidentTriageV2.mockResolvedValue(null);
    mockApi.getFinalReport.mockResolvedValue(null);
    mockApi.getFinalReportDraft.mockResolvedValue(null);
    mockApi.getAuditLog.mockResolvedValue([]);
    mockApi.getResources.mockResolvedValue([]);
    mockApi.getOfficersByAgency.mockResolvedValue([]);
    mockApi.getIncidentStationAssignments.mockResolvedValue([]);
    mockApi.getBackupRequestsByIncident.mockResolvedValue([]);
    Object.assign(window.api, { releaseStationOperationalTeam: vi.fn().mockResolvedValue({ success: true }) });
    mockApi.onIncidentUpdated.mockReturnValue(() => undefined);
  });


  const openIncident = () => render(<MemoryRouter initialEntries={['/incidents/incident-agentk-1']}><Routes><Route path="/incidents/:id" element={<IncidentDetail />} /></Routes></MemoryRouter>);

  it('refreshes a saved engine assignment and distinguishes it from available teams', async () => {
    const routed = { ...incident, agency_type: 'bfp', status: 'assigned', assigned_station_id: 10 };
    const roster = ['lead', 'crew'];
    mockApi.getIncident.mockResolvedValue(routed);
    mockApi.getResources.mockResolvedValue([{ id: 4, name: 'Fire Truck 1', type: 'vehicle', station_id: 10, status: 'in_use' }]);
    mockApi.getOfficersByAgency.mockResolvedValue(roster.map(id => ({ id, station_id: 10, status: 'busy', display_name: id })));
    mockApi.getBfpEngines.mockResolvedValue([{ station_id: 10, engine_number: 1, vehicle_id: 4, officer_ids: roster, lead_officer_id: 'lead', revision: 1 }]);
    const previousVisibility = Object.getOwnPropertyDescriptor(document, 'hidden');
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    try {
      openIncident();
      expect(await screen.findByRole('button', { name: /Explain Station assigned · Awaiting team/ })).toBeVisible();
      mockApi.getIncident.mockResolvedValue({ ...routed, assigned_officer_id: 'lead', assigned_officer_ids: roster, assigned_resource_ids: [4] });
      mockApi.getIncidentStationAssignments.mockResolvedValue([
        { incident_id: incident.id, station_id: 10, role: 'lead', status: 'assigned', bfp_engine_number: 1 },
      ]);
      const [onIncidentUpdated] = mockApi.onIncidentUpdated.mock.lastCall!;
      onIncidentUpdated({ id: incident.id });
      expect(await screen.findByRole('button', { name: 'Explain Team assigned status' })).toBeVisible();
      fireEvent.click(screen.getByRole('tab', { name: 'Review and dispatch' }));
      const teams = await screen.findByRole('list', { name: 'BFP engine options' });
      expect(within(teams).getByText('Assigned to this incident')).toBeVisible();
      expect(screen.getByLabelText('Change engine')).toHaveDisplayValue('Keep Engine 1');
    } finally {
      if (previousVisibility) Object.defineProperty(document, 'hidden', previousVisibility);
      else Reflect.deleteProperty(document, 'hidden');
    }
  });

  it('shows per-photo provenance and gallery reasons in the evidence viewer', async () => {
    const live = 'https://example.test/live.jpg';
    const recent = 'https://example.test/recent.jpg';
    const forwarded = 'https://example.test/forwarded.jpg';
    mockApi.getIncident.mockResolvedValue({
      ...incident, media_urls: [live, recent, forwarded],
      created_at: '2026-11-28T02:30:00Z',
      report_context: {
        media_sources_by_url: { [live]: 'live_capture', [recent]: 'gallery', [forwarded]: 'gallery' },
        capture_times_by_url: { [live]: '2026-11-28T02:29:00Z', [recent]: '2026-11-28T02:00:00Z' },
        gallery_upload_reason: { [recent]: 'taken_earlier', [forwarded]: 'witness' },
      },
    });
    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: 'Review and dispatch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open evidence, 3 attachments' }));
    const first = within(screen.getByRole('dialog', { name: 'Evidence 1 of 3' }));
    expect(first.getByText('Live capture')).toBeVisible();
    fireEvent.click(first.getByRole('button', { name: 'Next evidence' }));
    const second = within(screen.getByRole('dialog', { name: 'Evidence 2 of 3' }));
    expect(second.getByText('Gallery · Recent')).toBeVisible();
    expect(second.getByText(/Taken earlier on my phone/)).toBeVisible();
    fireEvent.click(second.getByRole('button', { name: 'Next evidence' }));
    const third = within(screen.getByRole('dialog', { name: 'Evidence 3 of 3' }));
    expect(third.getByText('Gallery · Old / No metadata')).toBeVisible();
    expect(third.getByText(/From a witness or family member/)).toBeVisible();
  });

  it('shows the BFP report receipt on original photos and videos and keeps photo capture time separate', async () => {
    const original = 'https://example.test/first.jpg';
    const video = 'https://example.test/clip.mp4?download=1';
    const addedLater = 'https://example.test/field.jpg';
    const receivedAt = '2026-11-22T00:30:00+00:00';
    const capturedAt = '2026-11-22T00:15:00Z';
    mockApi.getIncident.mockResolvedValue({
      ...incident, agency_type: 'bfp', media_urls: [original, video, addedLater],
      report_media_receipt: { received_at: receivedAt, media_urls: [original, video] },
      report_context: { capture_times_by_url: { [original]: capturedAt } },
    });

    openIncident();
    const thumbnail = await screen.findByRole('button', { name: 'Open evidence 1 of 3' });
    const thumbnailImage = within(thumbnail).getByRole('img', { name: 'Photo attachment 1' });
    const thumbnailTimestamp = within(thumbnail).getByText('Report received');
    expect(thumbnailImage.parentElement?.nextElementSibling).toContainElement(thumbnailTimestamp);
    expect(thumbnailTimestamp.nextElementSibling).toHaveAttribute('datetime', receivedAt);
    fireEvent.click(await screen.findByRole('tab', { name: 'Review and dispatch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open evidence, 3 attachments' }));
    const firstPhoto = within(screen.getByRole('dialog', { name: 'Evidence 1 of 3' }));
    const stamp = firstPhoto.getByText('Report received').closest('figcaption');
    expect(stamp).toContainElement(firstPhoto.getByText('Photo captured'));
    expect(firstPhoto.getByText('Report received').nextElementSibling).toHaveAttribute('datetime', receivedAt);
    expect(firstPhoto.getByText('Photo captured').nextElementSibling).toHaveAttribute('datetime', capturedAt);
    expect(firstPhoto.getByText('Report received').nextElementSibling).toHaveTextContent(/8:30:00.*PHT/);

    fireEvent.click(firstPhoto.getByRole('button', { name: 'Next evidence' }));
    const videoEvidence = within(screen.getByRole('dialog', { name: 'Evidence 2 of 3' }));
    expect(videoEvidence.getByText(/Video · Attachment/)).toBeVisible();
    const videoTimestamp = videoEvidence.getByText('Report received').nextElementSibling;
    expect(videoTimestamp).toHaveAttribute('datetime', receivedAt);
    expect(videoTimestamp).toHaveTextContent(/8:30:00.*PHT/);
    expect(videoEvidence.queryByText('Photo captured')).toBeNull();
    expect(videoTimestamp?.closest('.pointer-events-none')?.parentElement?.querySelector('video')).toHaveAttribute('controls');
    fireEvent.click(videoEvidence.getByRole('button', { name: 'Next evidence' }));
    expect(within(screen.getByRole('dialog', { name: 'Evidence 3 of 3' })).queryByText('Report received')).toBeNull();
  });

  it('assigns a BFP engine from its saved roster and marks a vehicle in maintenance unavailable', async () => {
    mockApi.getIncident.mockResolvedValue({
      ...incident, agency_type: 'bfp', status: 'assigned', assigned_station_id: 10, updated_at: incident.created_at,
    });
    const crew = ['Ana', 'Ben', 'Cris'];
    mockApi.getOfficersByAgency.mockResolvedValue(crew.map((name) => ({
      id: name, display_name: name, station_id: 10, role: 'Field Officer', status: 'available',
    })));
    mockApi.getResources.mockResolvedValue([
      { id: 4, station_id: 10, name: 'BFP Vehicle A', type: 'vehicle', status: 'available' },
      { id: 5, station_id: 10, name: 'BFP Vehicle B', type: 'vehicle', status: 'maintenance' },
    ]);
    const engine = { station_id: 10, engine_number: 1, vehicle_id: 4, officer_ids: crew, lead_officer_id: 'Ana', revision: 2 };
    mockApi.getBfpEngines.mockResolvedValueOnce([engine, { ...engine, engine_number: 2, vehicle_id: 5 }]);

    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: 'Review and dispatch' }));
    const picker = screen.getByRole('combobox', { name: 'Select engine' });
    expect(await within(picker).findByRole('option', { name: /Engine 2.*maintenance/ })).toBeDisabled();
    await vi.waitFor(() => expect(within(picker).getByRole('option', { name: 'Engine 1' })).toBeEnabled());
    fireEvent.change(picker, { target: { value: '1' } });
    const assignmentReceiver = screen.getByText('Team lead · Receives assignment');
    expect(assignmentReceiver.parentElement).toHaveTextContent('Ana');
    expect(screen.getByText('Ben, Cris')).toBeVisible();
    fireEvent.click(screen.getAllByRole('button', { name: 'Assign team' })[0]);
    const confirmation = within(screen.getByRole('dialog', { name: 'Confirm response team' }));
    expect(confirmation.getByText('Engine 1')).toBeVisible();
    fireEvent.click(confirmation.getByRole('button', { name: 'Save team assignment' }));

    await vi.waitFor(() => expect(mockApi.updateIncidentStatus).toHaveBeenCalledWith(expect.objectContaining({
      bfpEngine: { number: 1, revision: 2 }, stationId: 10, officerIds: crew, primaryOfficerId: 'Ana', resourceIds: [4],
    })));
  });

  it('assigns a PNP patrol team from its saved roster and marks a vehicle in maintenance unavailable', async () => {
    mockApi.getIncident.mockResolvedValue({
      ...incident, agency_type: 'pnp', status: 'assigned', assigned_station_id: 10, updated_at: incident.created_at,
    });
    const crew = ['Ana', 'Ben', 'Cris'];
    mockApi.getOfficersByAgency.mockResolvedValue(crew.map((name) => ({
      id: name, display_name: name, station_id: 10, role: 'Field Officer', status: 'available',
    })));
    mockApi.getResources.mockResolvedValue([
      { id: 4, station_id: 10, name: 'Patrol Car 1', type: 'vehicle', status: 'available' },
      { id: 5, station_id: 10, name: 'Patrol Car 2', type: 'vehicle', status: 'maintenance' },
    ]);
    const team = { station_id: 10, team_number: 1, vehicle_id: 4, officer_ids: crew, lead_officer_id: 'Ana', revision: 2 };
    mockApi.getPnpPatrolTeams.mockResolvedValueOnce([team, { ...team, team_number: 2, vehicle_id: 5 }]);

    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: 'Review and dispatch' }));
    const picker = screen.getByRole('combobox', { name: 'Select patrol team' });
    expect(await within(picker).findByRole('option', { name: /Patrol Team 2.*maintenance/ })).toBeDisabled();
    await vi.waitFor(() => expect(within(picker).getByRole('option', { name: 'Patrol Team 1' })).toBeEnabled());
    fireEvent.change(picker, { target: { value: '1' } });
    const assignmentReceiver = screen.getByText('Team lead · Receives assignment');
    expect(assignmentReceiver.parentElement).toHaveTextContent('Ana');
    expect(screen.getByText('Ben, Cris')).toBeVisible();
    fireEvent.click(screen.getAllByRole('button', { name: 'Assign team' })[0]);
    const confirmation = within(screen.getByRole('dialog', { name: 'Confirm response team' }));
    expect(confirmation.getByText('Patrol Team 1')).toBeVisible();
    fireEvent.click(confirmation.getByRole('button', { name: 'Save team assignment' }));

    await vi.waitFor(() => expect(mockApi.updateIncidentStatus).toHaveBeenCalledWith(expect.objectContaining({
      pnpPatrolTeam: { number: 1, revision: 2 }, stationId: 10, officerIds: crew, primaryOfficerId: 'Ana', resourceIds: [4],
    })));
    expect(mockApi.updateIncidentStatus).not.toHaveBeenCalledWith(expect.objectContaining({ bfpEngine: expect.anything() }));
  });

  it('edits an unavailable PNP patrol team on the spot and selects the saved crew for dispatch', async () => {
    mockApi.getIncident.mockResolvedValue({
      ...incident, agency_type: 'pnp', status: 'assigned', assigned_station_id: 10, updated_at: incident.created_at,
    });
    mockApi.getOfficersByAgency.mockResolvedValue([
      { id: 'Ana', display_name: 'Ana', station_id: 10, role: 'Field Officer', status: 'available' },
      { id: 'Ben', display_name: 'Ben', station_id: 10, role: 'Field Officer', status: 'available' },
      { id: 'Cara', display_name: 'Cara', station_id: 10, role: 'Field Officer', status: 'available' },
      { id: 'Peter', display_name: 'Peter', station_id: 10, role: 'Field Officer', status: 'busy' },
      { id: 'Dina', display_name: 'Dina', station_id: 10, role: 'Field Officer', status: 'available' },
    ]);
    mockApi.getResources.mockResolvedValue([
      { id: 4, station_id: 10, name: 'Patrol Car 1', type: 'vehicle', status: 'available' },
      { id: 5, station_id: 10, name: 'Patrol Car 2', type: 'vehicle', status: 'available' },
    ]);
    const team1 = { station_id: 10, team_number: 1, vehicle_id: 4, officer_ids: ['Ana', 'Cara'], lead_officer_id: 'Ana', revision: 1 };
    const team2 = { station_id: 10, team_number: 2, vehicle_id: 5, officer_ids: ['Ben', 'Peter'], lead_officer_id: 'Ben', revision: 3 };
    const updatedTeam2 = { ...team2, officer_ids: ['Ben', 'Dina'], revision: 4 };
    mockApi.getPnpPatrolTeams.mockResolvedValueOnce([team1, team2]);
    mockApi.savePnpPatrolTeam.mockResolvedValueOnce(updatedTeam2);

    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: 'Review and dispatch' }));
    expect(await screen.findByText('Peter is unavailable')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Set up Patrol Team 3' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Patrol Team 2' }));
    const editor = within(screen.getByRole('dialog', { name: 'Edit Patrol Team 2' }));
    const responder2 = editor.getByLabelText(/^Responder 2/);
    expect(within(responder2).getByRole('option', { name: 'Ana · Patrol Team 1' })).toBeDisabled();
    fireEvent.change(responder2, { target: { value: 'Dina' } });
    fireEvent.click(editor.getByRole('button', { name: 'Save team' }));

    await vi.waitFor(() => expect(mockApi.savePnpPatrolTeam).toHaveBeenCalledWith({
      stationId: 10, number: 2, vehicleId: 5, officerIds: ['Ben', 'Dina'], leadOfficerId: 'Ben', expectedRevision: 3,
    }));
    expect(await screen.findByText('Patrol Team 2 lineup')).toBeVisible();

    fireEvent.click(screen.getAllByRole('button', { name: 'Assign team' })[0]);
    const confirmation = within(screen.getByRole('dialog', { name: 'Confirm response team' }));
    expect(confirmation.getByText('Patrol Team 2')).toBeVisible();
    fireEvent.click(confirmation.getByRole('button', { name: 'Save team assignment' }));

    await vi.waitFor(() => expect(mockApi.updateIncidentStatus).toHaveBeenCalledWith(expect.objectContaining({
      pnpPatrolTeam: { number: 2, revision: 4 }, stationId: 10, officerIds: ['Ben', 'Dina'], primaryOfficerId: 'Ben', resourceIds: [5],
    })));
  });

  it('edits an unavailable BFP engine team on the spot and selects the saved crew for dispatch', async () => {
    mockApi.getIncident.mockResolvedValue({
      ...incident, agency_type: 'bfp', status: 'assigned', assigned_station_id: 10, updated_at: incident.created_at,
    });
    mockApi.getOfficersByAgency.mockResolvedValue([
      { id: 'Ana', display_name: 'Ana', station_id: 10, role: 'Field Officer', status: 'available' },
      { id: 'Ben', display_name: 'Ben', station_id: 10, role: 'Field Officer', status: 'available' },
      { id: 'Cara', display_name: 'Cara', station_id: 10, role: 'Field Officer', status: 'available' },
      { id: 'Peter', display_name: 'Peter', station_id: 10, role: 'Field Officer', status: 'busy' },
      { id: 'Dina', display_name: 'Dina', station_id: 10, role: 'Field Officer', status: 'available' },
    ]);
    mockApi.getResources.mockResolvedValue([
      { id: 4, station_id: 10, name: 'BFP Vehicle A', type: 'vehicle', status: 'available' },
      { id: 5, station_id: 10, name: 'BFP Vehicle B', type: 'vehicle', status: 'available' },
    ]);
    const engine1 = { station_id: 10, engine_number: 1, vehicle_id: 4, officer_ids: ['Ana', 'Cara'], lead_officer_id: 'Ana', revision: 1 };
    const engine2 = { station_id: 10, engine_number: 2, vehicle_id: 5, officer_ids: ['Ben', 'Peter'], lead_officer_id: 'Ben', revision: 3 };
    const updatedEngine2 = { ...engine2, officer_ids: ['Ben', 'Dina'], revision: 4 };
    mockApi.getBfpEngines.mockResolvedValueOnce([engine1, engine2]);
    mockApi.saveBfpEngine.mockResolvedValueOnce(updatedEngine2);

    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: 'Review and dispatch' }));
    expect(await screen.findByText('Peter is unavailable')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Set up Engine 3' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Engine 2' }));
    const editor = within(screen.getByRole('dialog', { name: 'Edit Engine 2' }));
    const responder2 = editor.getByLabelText(/^Responder 2/);
    expect(within(responder2).getByRole('option', { name: 'Ana · Engine 1' })).toBeDisabled();
    expect(within(responder2).getByRole('option', { name: 'Cara · Engine 1' })).toBeDisabled();
    fireEvent.change(responder2, { target: { value: 'Dina' } });
    fireEvent.click(editor.getByRole('button', { name: 'Save team' }));

    await vi.waitFor(() => expect(mockApi.saveBfpEngine).toHaveBeenCalledWith({
      stationId: 10, number: 2, vehicleId: 5, officerIds: ['Ben', 'Dina'], leadOfficerId: 'Ben', expectedRevision: 3,
    }));
    expect(await screen.findByText('Engine 2 lineup')).toBeVisible();
    expect(screen.getByText('Dina')).toBeVisible();

    fireEvent.click(screen.getAllByRole('button', { name: 'Assign team' })[0]);
    const confirmation = within(screen.getByRole('dialog', { name: 'Confirm response team' }));
    expect(confirmation.getByText('Engine 2')).toBeVisible();
    fireEvent.click(confirmation.getByRole('button', { name: 'Save team assignment' }));

    await vi.waitFor(() => expect(mockApi.updateIncidentStatus).toHaveBeenCalledWith(expect.objectContaining({
      bfpEngine: { number: 2, revision: 4 }, stationId: 10, officerIds: ['Ben', 'Dina'], primaryOfficerId: 'Ben', resourceIds: [5],
    })));
  });

  it('flags an engine that shares a responder with another engine and blocks saving until replaced', async () => {
    mockApi.getIncident.mockResolvedValue({
      ...incident, agency_type: 'bfp', status: 'assigned', assigned_station_id: 10, updated_at: incident.created_at,
    });
    mockApi.getOfficersByAgency.mockResolvedValue([
      { id: 'Ana', display_name: 'Ana', station_id: 10, role: 'Field Officer', status: 'available' },
      { id: 'Ben', display_name: 'Ben', station_id: 10, role: 'Field Officer', status: 'available' },
      { id: 'Cara', display_name: 'Cara', station_id: 10, role: 'Field Officer', status: 'available' },
      { id: 'Dina', display_name: 'Dina', station_id: 10, role: 'Field Officer', status: 'available' },
    ]);
    mockApi.getResources.mockResolvedValue([
      { id: 4, station_id: 10, name: 'BFP Vehicle A', type: 'vehicle', status: 'available' },
      { id: 5, station_id: 10, name: 'BFP Vehicle B', type: 'vehicle', status: 'available' },
    ]);
    const engine1 = { station_id: 10, engine_number: 1, vehicle_id: 4, officer_ids: ['Ana', 'Ben'], lead_officer_id: 'Ana', revision: 1 };
    const engine2 = { station_id: 10, engine_number: 2, vehicle_id: 5, officer_ids: ['Ana', 'Cara'], lead_officer_id: 'Cara', revision: 2 };
    const fixedEngine2 = { ...engine2, officer_ids: ['Dina', 'Cara'], revision: 3 };
    mockApi.getBfpEngines.mockResolvedValueOnce([engine1, engine2]);
    mockApi.saveBfpEngine.mockResolvedValueOnce(fixedEngine2);

    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: 'Review and dispatch' }));
    expect(await screen.findByText('Ana is already on Engine 1')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Engine 2' }));
    const editor = within(screen.getByRole('dialog', { name: 'Edit Engine 2' }));
    expect(editor.getByRole('alert')).toHaveTextContent(/Ana \(Engine 1\) already assigned to another engine/);
    expect(editor.getByRole('button', { name: 'Save team' })).toBeDisabled();

    fireEvent.change(editor.getByLabelText(/^Responder 1/), { target: { value: 'Dina' } });
    expect(editor.getByRole('button', { name: 'Save team' })).toBeEnabled();
    fireEvent.click(editor.getByRole('button', { name: 'Save team' }));

    await vi.waitFor(() => expect(mockApi.saveBfpEngine).toHaveBeenCalledWith({
      stationId: 10, number: 2, vehicleId: 5, officerIds: ['Dina', 'Cara'], leadOfficerId: 'Cara', expectedRevision: 2,
    }));
  });

  it('unassigns a responder from an engine so they can be assigned to another engine', async () => {
    mockApi.getIncident.mockResolvedValue({
      ...incident, agency_type: 'bfp', status: 'assigned', assigned_station_id: 10, updated_at: incident.created_at,
    });
    mockApi.getOfficersByAgency.mockResolvedValue([
      { id: 'Ana', display_name: 'Ana', station_id: 10, role: 'Field Officer', status: 'available' },
      { id: 'Cara', display_name: 'Cara', station_id: 10, role: 'Field Officer', status: 'available' },
      { id: 'Ben', display_name: 'Ben', station_id: 10, role: 'Field Officer', status: 'available' },
      { id: 'Peter', display_name: 'Peter', station_id: 10, role: 'Field Officer', status: 'busy' },
    ]);
    mockApi.getResources.mockResolvedValue([
      { id: 4, station_id: 10, name: 'BFP Vehicle A', type: 'vehicle', status: 'available' },
      { id: 5, station_id: 10, name: 'BFP Vehicle B', type: 'vehicle', status: 'available' },
    ]);
    const engine1 = { station_id: 10, engine_number: 1, vehicle_id: 4, officer_ids: ['Ana', 'Cara'], lead_officer_id: 'Ana', revision: 1 };
    const engine2 = { station_id: 10, engine_number: 2, vehicle_id: 5, officer_ids: ['Ben', 'Peter'], lead_officer_id: 'Ben', revision: 3 };
    const partialEngine1 = { ...engine1, officer_ids: ['Ana'], revision: 2 };
    const updatedEngine2 = { ...engine2, officer_ids: ['Ben', 'Cara'], revision: 4 };
    mockApi.getBfpEngines.mockResolvedValueOnce([engine1, engine2]);
    mockApi.saveBfpEngine.mockResolvedValueOnce(partialEngine1).mockResolvedValueOnce(updatedEngine2);

    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: 'Review and dispatch' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Engine 1' }));

    const engine1Editor = within(screen.getByRole('dialog', { name: 'Edit Engine 1' }));
    fireEvent.click(engine1Editor.getByRole('button', { name: 'Remove responder 2' }));
    expect(engine1Editor.getByText(/Needs at least 2 responders to dispatch/)).toBeVisible();
    fireEvent.click(engine1Editor.getByRole('button', { name: 'Save team' }));

    await vi.waitFor(() => expect(mockApi.saveBfpEngine).toHaveBeenNthCalledWith(1, {
      stationId: 10, number: 1, vehicleId: 4, officerIds: ['Ana'], leadOfficerId: 'Ana', expectedRevision: 1,
    }));
    expect(await screen.findByText('Incomplete')).toBeVisible();
    expect(screen.getByText('Needs at least 2 responders')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Engine 2' }));
    const engine2Editor = within(screen.getByRole('dialog', { name: 'Edit Engine 2' }));
    const responder2 = engine2Editor.getByLabelText(/^Responder 2/);
    expect(within(responder2).getByRole('option', { name: 'Cara' })).toBeEnabled();
    fireEvent.change(responder2, { target: { value: 'Cara' } });
    fireEvent.click(engine2Editor.getByRole('button', { name: 'Save team' }));

    await vi.waitFor(() => expect(mockApi.saveBfpEngine).toHaveBeenNthCalledWith(2, {
      stationId: 10, number: 2, vehicleId: 5, officerIds: ['Ben', 'Cara'], leadOfficerId: 'Ben', expectedRevision: 3,
    }));
  });

  it('clears a BFP engine team on the spot and returns it to setup state', async () => {
    mockApi.getIncident.mockResolvedValue({
      ...incident, agency_type: 'bfp', status: 'assigned', assigned_station_id: 10, updated_at: incident.created_at,
    });
    mockApi.getOfficersByAgency.mockResolvedValue([
      { id: 'Ana', display_name: 'Ana', station_id: 10, role: 'Field Officer', status: 'available' },
      { id: 'Cara', display_name: 'Cara', station_id: 10, role: 'Field Officer', status: 'available' },
      { id: 'Ben', display_name: 'Ben', station_id: 10, role: 'Field Officer', status: 'available' },
      { id: 'Dina', display_name: 'Dina', station_id: 10, role: 'Field Officer', status: 'available' },
    ]);
    mockApi.getResources.mockResolvedValue([
      { id: 4, station_id: 10, name: 'BFP Vehicle A', type: 'vehicle', status: 'available' },
      { id: 5, station_id: 10, name: 'BFP Vehicle B', type: 'vehicle', status: 'available' },
    ]);
    const engine1 = { station_id: 10, engine_number: 1, vehicle_id: 4, officer_ids: ['Ana', 'Cara'], lead_officer_id: 'Ana', revision: 1 };
    const engine2 = { station_id: 10, engine_number: 2, vehicle_id: 5, officer_ids: ['Ben', 'Dina'], lead_officer_id: 'Ben', revision: 3 };
    mockApi.getBfpEngines.mockResolvedValueOnce([engine1, engine2]);

    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: 'Review and dispatch' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Engine 2' }));
    const editor = within(screen.getByRole('dialog', { name: 'Edit Engine 2' }));
    fireEvent.click(editor.getByRole('button', { name: 'Clear team' }));

    await vi.waitFor(() => expect(mockApi.clearBfpEngine).toHaveBeenCalledWith({
      stationId: 10, number: 2, expectedRevision: 3,
    }));
    expect(await screen.findByRole('button', { name: 'Set up Engine 2' })).toBeVisible();
  });
  const openHistory = async () => fireEvent.click(await screen.findByText('Resident report history'));

  it.each([
    { stationId: 10, allowed: true },
    { stationId: 12, allowed: false },
  ])('enables backup acceptance for the receiving desk only ($stationId)', async ({ stationId, allowed }) => {
    sessionScope.mockReturnValue({ role: 'Desk Officer', userId: 'desk-1', stationId, agencyId: 1 });
    const backup = {
      id: 7, status: 'pending', created_at: incident.created_at, target_station_id: 10, target_station: { name: 'BFP station' },
    };
    mockApi.getBackupRequestsByIncident.mockResolvedValue([backup]);
    mockApi.respondToBackupRequest.mockResolvedValue({ status: 'acknowledged' });
    render(<MemoryRouter initialEntries={[`/incidents/${incident.id}?tab=backups`]}>
      <Routes><Route path="/incidents/:id" element={<IncidentDetail />} /></Routes>
    </MemoryRouter>);

    const accept = await screen.findByRole('button', { name: 'Accept for station' });
    expect(screen.getByText(/Receiving station · BFP station/)).toBeVisible();
    if (allowed) {
      expect(screen.getByText('Your station was asked for backup')).toBeVisible();
      expect(accept).toBeEnabled();
      mockApi.getBackupRequestsByIncident.mockResolvedValue([{ ...backup, status: 'acknowledged' }]);
      fireEvent.click(accept);
      expect(await screen.findByText('acknowledged', { exact: true })).toBeVisible();
      expect(mockApi.respondToBackupRequest).toHaveBeenCalledWith(expect.objectContaining({ id: 7, decision: 'accepted', targetStationId: 10 }));
    } else {
      expect(accept).toBeDisabled();
      expect(screen.getByText('A Chief or Desk Officer from the receiving station can accept this request.')).toBeVisible();
    }
  });

  it('shows one advisory and keeps the full assessment and version history reachable', async () => {
    openIncident();
    expect(await screen.findByRole('heading', { name: 'Agent K advisory' })).toBeVisible();
    const disclosure = await screen.findByText('Evidence and assessment details');
    const details = disclosure.closest('details')!;
    expect(details).not.toHaveAttribute('open');
    expect(within(details).getByText('Evidence for each attachment')).not.toBeVisible();
    fireEvent.click(disclosure);
    expect(details).toHaveAttribute('open');
    expect(within(details).getByText('Evidence for each attachment')).toBeVisible();
    expect(within(details).getByText('Visible smoke and high flames')).toBeVisible();
    expect(within(details).getByText('Alternative interpretations')).not.toBeVisible();
    fireEvent.click(within(details).getByText('Additional Agent K notes'));
    expect(within(details).getByText('Flames are visible on two distinct structures across three photographs.')).toBeVisible();
    expect(within(details).getByText('Alternative interpretations')).toBeVisible();
    expect(within(details).getByText('Assessment version history')).toBeVisible();
    expect(within(details).getByText('v1')).toBeVisible();
    expect(screen.queryByText('Estimated impact')).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'ETA' })).not.toBeInTheDocument();
    expect(screen.getByTestId('route-map')).toBeInTheDocument();
  });

  it('shows an approximate device address while preserving the device coordinates and incident pin', async () => {
    mockApi.getIncident.mockResolvedValue({ ...incident, reporter_latitude: 14.2, reporter_longitude: 122.9 });
    mockApi.getDeviceLocationAddress.mockResolvedValueOnce({ address: 'Near Recorded Device Road, Talisay, Camarines Norte', source: 'osm' });
    openIncident();
    expect(await screen.findByText('Near Recorded Device Road, Talisay, Camarines Norte')).toBeVisible();
    expect(mockApi.getDeviceLocationAddress).toHaveBeenCalledWith({ latitude: 14.2, longitude: 122.9 });
    expect(screen.getByText('14.200000, 122.900000')).toBeVisible();
    expect(screen.getByRole('link', { name: '© OpenStreetMap contributors' })).toBeVisible();
    expect(screen.queryByText('Reported address')).not.toBeInTheDocument();
    expect(screen.getByText('Recorded reporter position; navigation uses the incident pin.')).toBeVisible();
  });

  it('keeps device coordinates visible when the address lookup fails', async () => {
    mockApi.getIncident.mockResolvedValue({ ...incident, reporter_latitude: 14.2, reporter_longitude: 122.9 });
    mockApi.getDeviceLocationAddress.mockRejectedValueOnce(new Error('Offline'));
    openIncident();
    expect(await screen.findByText('Address unavailable')).toBeVisible();
    expect(screen.getByText('14.200000, 122.900000')).toBeVisible();
    expect(screen.queryByRole('link', { name: '© OpenStreetMap contributors' })).not.toBeInTheDocument();
  });

  it('keeps resident history collapsed and preserves scrollable attachment previews', async () => {
    const url='https://files.example.test/follow-up.jpg';
    mockApi.getResidentConversation.mockResolvedValue([{id:'resident-image',source:'resident',update_text:`Attached follow-up evidence: ${url}`,created_at:'2026-08-05T02:00:00Z'}]);
    openIncident();
    await openHistory();
    const history=await screen.findByLabelText('Resident clarification history');
    expect(history).toHaveClass('overflow-y-auto');
    expect(within(history).getByRole('img',{name:'Resident attachment preview'})).toHaveAttribute('src',url);
    expect(within(history).getByRole('link',{name:'Open full-size image'})).toHaveAttribute('href',url);
  });

  it('opens human conversation directly from the review workspace', async () => {
    Object.assign(window.api,{getIncidentMessages:vi.fn().mockResolvedValue([])});
    openIncident();
    const narrative = await screen.findByRole('region', { name: 'Incident narrative' });
    expect(screen.getAllByText(incident.description, { exact: true })).toHaveLength(1);
    expect(within(narrative).getByText('Resident report history')).toBeVisible();
    fireEvent.click(within(narrative).getByRole('button', { name: 'Open conversation' }));
    expect(await screen.findByRole('heading',{name:'Resident conversation'})).toBeVisible();
    expect(screen.getByRole('tab',{name:'Conversation'})).toHaveAttribute('aria-selected','true');
  });

  it('keeps quick incident details open across conversation, dispatch and final report', async () => {
    mockApi.getIncident.mockResolvedValue({ ...incident, media_urls: ['https://files.example.test/evidence.jpg'] });
    openIncident();
    const card = await screen.findByRole('region', { name: 'Incident reference card' });
    const toggle = within(card).getByRole('button', { name: 'Quick incident details' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(within(card).getByText(incident.description)).toBeVisible();
    expect(within(card).getByText(incident.location_address)).toBeVisible();
    expect(within(card).getByText(incident.reporter_name, { exact: false })).toBeVisible();

    for (const name of ['Conversation', 'Review and dispatch', 'Coordination', 'Final Report']) {
      fireEvent.click(screen.getByRole('tab', { name }));
      expect(screen.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(within(card).getByRole('button', { name: 'Preview photo 1' })).toBeVisible();
    }
    fireEvent.click(within(card).getByRole('button', { name: 'Preview photo 1' }));
    expect(screen.getByRole('dialog', { name: 'Evidence 1 of 1' })).toBeVisible();
  });

  it('opens dispatch review from the advisory without applying an assignment', async () => {
    openIncident();
    const advisory = await screen.findByRole('region', { name: 'Response requirements' });
    fireEvent.click(within(advisory).getByRole('button', { name: 'Review dispatch plan' }));
    expect(screen.getByRole('tab', { name: 'Review and dispatch' })).toHaveAttribute('aria-selected', 'true');
    expect(mockApi.updateIncidentStatus).not.toHaveBeenCalled();
  });

  it('prepares advisory questions in Conversation, preserves an existing draft across tabs, and never sends automatically', async () => {
    const sendMessage = vi.fn();
    Object.assign(window.api, { getIncidentMessages: vi.fn().mockResolvedValue([]), sendIncidentMessage: sendMessage });
    openIncident();
    const question = 'Has the fire reached the roof yet?';
    fireEvent.click(await screen.findByRole('button', { name: `Prepare question: ${question}` }));
    const composer = await screen.findByLabelText('Message to resident');
    await vi.waitFor(() => expect(composer).toHaveFocus());
    expect(composer).toHaveValue(question);
    fireEvent.change(composer, { target: { value: 'We are reviewing your report.' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    fireEvent.click(await screen.findByRole('button', { name: `Prepare question: ${question}` }));
    expect(await screen.findByLabelText('Message to resident')).toHaveValue(`We are reviewing your report.\n\n${question}`);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('opens and focuses the composer from Ask reporter without resetting an existing draft', async () => {
    Object.assign(window.api, { getIncidentMessages: vi.fn().mockResolvedValue([]) });
    openIncident();
    fireEvent.click(await screen.findByRole('button', { name: 'Open conversation' }));
    const composer = await screen.findByLabelText('Message to resident');
    await vi.waitFor(() => expect(composer).toHaveFocus());
    fireEvent.change(composer, { target: { value: 'Please confirm your location.' } });
    const ask = screen.getByRole('button', { name: 'Ask reporter' });
    ask.focus(); fireEvent.click(ask);
    await vi.waitFor(() => expect(composer).toHaveFocus());
    expect(composer).toHaveValue('Please confirm your location.');
    expect(screen.getByRole('tab', { name: 'Conversation' })).toHaveAttribute('aria-selected', 'true');
  });

  const openTeamRelease = async (tab = 'Coordination') => {
    mockApi.getIncident.mockResolvedValue({ ...incident, status: 'assigned', assigned_station_id: 10 });
    mockApi.getIncidentStationAssignments.mockResolvedValue([{ id: 77, revision: 3, station_id: 10, role: 'lead', status: 'assigned', assigned_officer_ids: ['officer-1'], assigned_resource_ids: [] }]);
    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: tab }));
    fireEvent.click(await screen.findByRole('button', { name: 'Release team' }));
    return screen.findByRole('dialog', { name: 'Release station team?' });
  };

  it('uses an in-app release confirmation and cancels without releasing anyone', async () => {
    const nativeConfirm = vi.spyOn(window, 'confirm');
    try {
      const dialog = await openTeamRelease();
      expect(within(dialog).getByText('BFP station')).toBeVisible();
      expect(within(dialog).getByText(/Reports and roster history will be kept/)).toBeVisible();
      expect(within(dialog).getByText(/Releasing the last active team marks the incident Resolved/)).toBeVisible();
      expect(window.api.releaseStationOperationalTeam).not.toHaveBeenCalled();
      expect(nativeConfirm).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(window.api.releaseStationOperationalTeam).not.toHaveBeenCalled();
    } finally { nativeConfirm.mockRestore(); }
  });

  it('keeps a failed release visible inside its confirmation dialog', async () => {
    vi.mocked(window.api.releaseStationOperationalTeam).mockRejectedValue(new Error('Team revision changed. Refresh and retry.'));
    const dialog = await openTeamRelease();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Release team' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Team revision changed');
    expect(within(dialog).getByRole('button', { name: 'Release team' })).toBeEnabled();
    expect(screen.getByRole('dialog', { name: 'Release station team?' })).toBeVisible();
  });

  it('releases the confirmed team with its revision and closes after success', async () => {
    const dialog = await openTeamRelease('Final Report');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Release team' }));
    await vi.waitFor(() => expect(window.api.releaseStationOperationalTeam).toHaveBeenCalledWith({ assignmentId: 77, expectedRevision: 3, actorId: 'admin-1' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows readable status transitions using the recorded previous state', async () => {
    mockApi.getIncident.mockResolvedValue({ ...incident, status: 'in_progress' });
    mockApi.getAuditLog.mockResolvedValue([
      { id: 2, previous_status: 'closed', status: 'in_progress', changed_by: 'Admin (PIN)', changed_at: '2026-11-09T12:27:00Z', notes: 'Incident explicitly re-opened by Admin.' },
      { id: 1, status: 'assigned', changed_by: 'System', changed_at: '2026-11-09T11:28:00Z' },
    ]);
    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: 'Review and dispatch' }));
    const activity = (await screen.findByRole('heading', { name: 'Recent status activity' })).parentElement!;
    expect(within(activity).getByText('Closed → In progress')).toBeVisible();
    expect(within(activity).getByText('Status set to Station assigned')).toBeVisible();
    expect(within(activity).queryByText(/IN_PROGRESS|ASSIGNED/)).not.toBeInTheDocument();
  });

  it('refreshes release history and shows a retained, read-only roster rather than a deployed officer', async () => {
    const dialog = await openTeamRelease();
    const historyReads = mockApi.getAuditLog.mock.calls.length;
    mockApi.getIncident.mockResolvedValue({ ...incident, agency_type: 'bfp', status: 'resolved', assigned_station_id: 10,
      assigned_officer_id: 'officer-1', assigned_officer_ids: ['officer-1'] });
    mockApi.getIncidentStationAssignments.mockResolvedValue([{ id: 77, revision: 4, station_id: 10, role: 'lead', status: 'released', operational_released_at: '2026-10-18T09:13:00Z', assigned_officer_ids: ['officer-1'], assigned_resource_ids: [] }]);
    mockApi.getOfficersByAgency.mockResolvedValue([{ id: 'officer-1', display_name: 'Released officer', role: 'Field Officer', station_id: 10, status: 'available' }]);
    mockApi.getAuditLog.mockResolvedValue([{ id: 'resolved-event', status: 'resolved', previous_status: 'assigned', changed_at: '2026-10-18T09:13:00Z', notes: 'All stations explicitly released their teams', changed_by: 'admin-1' }]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Release team' }));
    await vi.waitFor(() => expect(mockApi.getAuditLog.mock.calls.length).toBeGreaterThan(historyReads));
    fireEvent.click(screen.getByRole('tab', { name: 'Review and dispatch' }));
    expect(await screen.findByText('Team released — response roster retained')).toBeVisible();
    await screen.findAllByText('Released officer');
    const rosterRow = screen.getAllByText('Released officer').map(node => node.closest('label')).find(Boolean)!;
    expect(within(rosterRow).getByRole('checkbox')).toBeChecked();
    expect(within(rosterRow).getByRole('checkbox')).toBeDisabled();
    expect(within(rosterRow).getByText('Released roster')).toBeVisible();
    expect(within(rosterRow).getByText('Available')).toBeVisible();
    expect(screen.queryByText('Keep the team attached for follow-up')).not.toBeInTheDocument();
    expect(screen.queryByText(/Current incident status differs/)).not.toBeInTheDocument();
    expect(screen.getByText(/Operational record \(optional\)/)).toBeVisible();
  });

  it('still requires a resolution note when making a new transition to Resolved', async () => {
    mockApi.getIncident.mockResolvedValue({ ...incident, status: 'in_progress', assigned_station_id: 10 });
    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: 'Review and dispatch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Resolve incident' }));
    expect(await screen.findByText('Add a resolution note before resolving the incident.')).toBeVisible();
  });

  it('retains response and coordination controls under clearer tab names', async () => {
    openIncident();
    fireEvent.click(await screen.findByRole('tab',{name:'Review and dispatch'}));
    expect(await screen.findByRole('heading',{name:'Assign responders and resources'})).toBeVisible();
    fireEvent.click(screen.getByRole('tab',{name:'Coordination'}));
    expect(screen.getByRole('tab',{name:'Coordination'})).toHaveAttribute('aria-selected','true');
    expect(await screen.findByRole('region',{name:'Report routing'})).toBeInTheDocument();
  });

  it('opens team selection for a routed station without accepting or saving an assignment', async () => {
    const station = { id: 10, name: 'BFP station', agency: 'bfp' };
    Object.assign(window.api, { getIncidentIntake: vi.fn().mockResolvedValue({ incident_id: incident.id,
      owner_station_id: 10, target_station_id: null, owner_station: station, target_station: null,
      state: 'accepted', revision: 4, routed_at: '2026-10-18T00:00:00Z', updated_at: '2026-10-18T00:00:00Z' }) });
    mockApi.getIncident.mockResolvedValue({ ...incident, status:'assigned', agency_type:'bfp', assigned_station_id:10 });
    openIncident();
    fireEvent.click(await screen.findByRole('button', { name: 'Assign team' }));
    expect(screen.getByRole('tab',{name:'Review and dispatch'})).toHaveAttribute('aria-selected','true');
    expect(mockApi.updateIncidentStatus).not.toHaveBeenCalled();
  });

  it('keeps explicit reanalysis available after new resident information', async () => {
    mockApi.reanalyzeIncidentV2.mockResolvedValue({success:true});
    openIncident();
    fireEvent.click(await screen.findByRole('button',{name:'Reanalyze report'}));
    await vi.waitFor(()=>expect(mockApi.reanalyzeIncidentV2).toHaveBeenCalledWith(incident.id));
    expect(await screen.findByRole('heading',{name:'Agent K advisory'})).toBeInTheDocument();
  });

  it('shows a sign-in action instead of the raw IPC error when reanalysis has no session', async () => {
    mockApi.reanalyzeIncidentV2.mockRejectedValueOnce(new Error("Error invoking remote method 'ai:v2:reanalyzeIncident': Error: An authenticated Admin session or Agent K service key is required"));
    openIncident();
    fireEvent.click(await screen.findByRole('button', { name: 'Reanalyze report' }));
    expect((await screen.findAllByText(/Sign out, sign in again, then retry analysis/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Error invoking remote method/)).not.toBeInTheDocument();
  });

  it.each(['resolved', 'closed'])('lets the Admin explicitly reopen a %s report', async status => {
    mockApi.getIncident.mockResolvedValue({ ...incident, status });
    openIncident();
    fireEvent.click(await screen.findByRole('button', { name: 'Re-open' }));
    expect(await screen.findByRole('dialog', { name: 'Re-open incident?' })).toBeVisible();
    expect(screen.getByText(/If none are available, it returns to Pending/)).toBeVisible();
  });

  it('disables response assignment editing on a finished report with no historical team', async () => {
    mockApi.getIncident.mockResolvedValue({ ...incident, status: 'resolved' });
    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: 'Review and dispatch' }));
    expect(screen.getByLabelText('Response agency')).toBeDisabled();
    expect(screen.getByLabelText('Receiving station')).toBeDisabled();
  });

  it('routes Closed through report publication even when an older report exists', async () => {
    mockApi.getIncident.mockResolvedValue({ ...incident, agency_type: 'bfp', status: 'resolved' });
    mockApi.getFinalReport.mockResolvedValue({ id: 12, report_details: { summary: 'Earlier official report' } });
    mockApi.getFinalReportDraft.mockResolvedValue({ revision: 2, status: 'published', draft_details: { summary: 'Earlier official report' } });
    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: 'Review and dispatch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Complete final report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'View draft' }));
    expect(await screen.findByRole('dialog', { name: /BFP final report/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Approve and publish' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Review response changes' })).not.toBeInTheDocument();
    expect(mockApi.updateIncidentStatus).not.toHaveBeenCalled();
  });

  it('opens a reviewed draft for Chief approval from the final report tab', async () => {
    sessionScope.mockReturnValue({ role: 'Chief', userId: 'chief-1', stationId: 10 });
    mockApi.getIncident.mockResolvedValue({ ...incident, agency_type: 'bfp', status: 'resolved', assigned_station_id: 10 });
    mockApi.getFinalReportDraft.mockResolvedValue({
      revision: 5, status: 'ready_for_review', reviewed_by_user_id: 'desk-1',
      reviewed_at: '2026-11-09T12:00:00Z', reviewed_revision: 5,
      draft_details: { fireLocation: 'Daet', classOfFire: 'Class A' },
    });
    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: 'Final Report' }));
    expect(await screen.findByText('Ready to approve')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Open draft to approve' }));
    const dialog = await screen.findByRole('dialog', { name: /BFP final report/ });
    expect(await within(dialog).findByRole('button', { name: 'Approve and publish' })).toBeVisible();
  });

  it('keeps rejected reports out of the next dispatch action', async () => {
    mockApi.getIncident.mockResolvedValue({...incident,status:'rejected',reporter_id:'resident-1'});
    openIncident();
    expect(await screen.findByText('Saved assessment for this incident.')).toBeVisible();
    expect(screen.queryByRole('button',{name:'Review desk intake'})).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'Reanalyze report'})).not.toBeInTheDocument();
  });

  it('allows reasoned rejection of a station-only report without dispatching a team', async () => {
    mockApi.getIncident.mockResolvedValue({...incident,status:'assigned',agency_type:'bfp',assigned_station_id:10});
    openIncident();
    expect((await screen.findAllByText('Station assigned · Awaiting team')).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('tab',{name:'Review and dispatch'}));
    fireEvent.click(await screen.findByText('Reject report'));
    fireEvent.change(screen.getByPlaceholderText('Explain why this report cannot proceed'),{target:{value:'Confirmed duplicate; original report is being handled.'}});
    fireEvent.click(screen.getByRole('button',{name:'Review rejection'}));
    const dialog = await screen.findByRole('dialog',{name:'Reject this report?'});
    expect(mockApi.updateIncidentStatus).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button',{name:'Confirm rejection'}));
    await vi.waitFor(() => expect(mockApi.updateIncidentStatus).toHaveBeenCalledWith(expect.objectContaining({status:'rejected',stationId:10,officerIds:[],resourceIds:[],notes:'Confirmed duplicate; original report is being handled.'})));
  });

  it('does not offer rejection once responders are assigned', async () => {
    mockApi.getIncident.mockResolvedValue({...incident,status:'assigned',agency_type:'bfp',assigned_station_id:10,assigned_officer_ids:['officer-1']});
    openIncident();
    await screen.findByRole('heading',{name:'Agent K advisory'});
    fireEvent.click(screen.getByRole('tab',{name:'Review and dispatch'}));
    expect(screen.queryByText('Reject report')).not.toBeInTheDocument();
  });

  it('shows an honest empty state when no assessment is available', async () => {
    mockApi.getIncidentAssessmentV2.mockResolvedValue(null);
    openIncident();
    expect(await screen.findByText(/No Agent K assessment is available for this incident yet/)).toBeVisible();
    expect(screen.getByRole('button',{name:'Open conversation'})).toBeVisible();
  });

  it.each([
    { result: { success: true, opened: true, path: 'C:\\Reports\\AK1.pdf' }, notice: true },
    { result: { success: false, canceled: true }, notice: false },
  ])('exports a published report through the native PDF bridge: $result', async ({ result, notice }) => {
    const savePdfBytes = vi.fn().mockResolvedValue(result);
    Object.assign(window.api, { savePdfBytes });
    mockApi.getFinalReport.mockResolvedValue({ id: 12, completed_at: '2026-10-25T00:00:00Z', report_details: { narrative: 'Published field findings.' } });
    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: 'Final Report' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Export PDF' }));
    await vi.waitFor(() => expect(savePdfBytes).toHaveBeenCalledOnce());
    const request = savePdfBytes.mock.calls[0][0];
    expect(request.filename).toMatch(/\.pdf$/);
    expect(request.bytes).toBeInstanceOf(Uint8Array);
    expect(String.fromCharCode(...request.bytes.subarray(0, 5))).toBe('%PDF-');
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Export PDF' })).toBeEnabled());
    expect(Boolean(screen.queryByText(/PDF saved and opened/))).toBe(notice);
    expect(screen.queryByText(/could not be exported/)).not.toBeInTheDocument();
  });

  it('shows same-station BFP in the backup receiving station dropdown and renders the requested agency badge', async () => {
    mockApi.getIncident.mockResolvedValue({
      ...incident, agency_type: 'bfp', status: 'assigned', assigned_station_id: 5, assigned_officer_id: 'Ana', assigned_officer_ids: ['Ana', 'Cara'], updated_at: incident.created_at,
    });
    mockApi.getAgencyStations.mockResolvedValue([
      { id: 5, name: 'BFP Daet Central Fire Station', agency_id: 2, latitude: 14.11, longitude: 122.95, agencies: { short_name: 'bfp' } },
      { id: 6, name: 'Daet Municipal Police Station', agency_id: 1, latitude: 14.11, longitude: 122.95, agencies: { short_name: 'pnp' } },
    ]);
    mockApi.getIncidentStationAssignments.mockResolvedValue([
      { id: 101, incident_id: incident.id, station_id: 5, agency_id: 2, role: 'lead', status: 'assigned', bfp_engine_number: 1, assigned_officer_ids: ['Ana', 'Cara'], assigned_resource_ids: [4], completed_officer_ids: [] },
    ]);
    mockApi.getBackupRequestsByIncident.mockResolvedValue([
      {
        id: 77,
        incident_id: incident.id,
        requested_by: 'Ana',
        status: 'pending',
        reason: 'Another fire truck needed',
        request_details: { display_type: 'BFP', location: 'Daet', requested_agency: 'bfp' },
        created_at: '2026-11-23T00:00:00Z',
        requester: { display_name: 'Ana' },
      },
    ]);

    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: /Coordination/ }));
    expect(await screen.findByText('Requested: BFP (Another fire truck)')).toBeVisible();

    const receivingSelect = screen.getByLabelText('Receiving station');
    const sameBfpOption = within(receivingSelect).getByRole('option', { name: /BFP Daet Central Fire Station.*Additional engine \/ fire truck/ });
    expect(sameBfpOption).toBeEnabled();
  });

  it('dispatches an accepted BFP backup request via Engine 1-3 picker instead of individual checkboxes and labels Station teams', async () => {
    mockApi.getIncident.mockResolvedValue({
      ...incident, agency_type: 'bfp', status: 'in_progress', assigned_station_id: 5, assigned_officer_id: 'Ana', assigned_officer_ids: ['Ana', 'Cara'], updated_at: incident.created_at,
    });
    mockApi.getAgencyStations.mockResolvedValue([
      { id: 5, name: 'BFP Daet Central Fire Station', agency_id: 2, latitude: 14.11, longitude: 122.95, agencies: { short_name: 'bfp' } },
    ]);
    mockApi.getOfficersByAgency.mockResolvedValue([
      { id: 'Ana', display_name: 'Ana', station_id: 5, role: 'Field Officer', status: 'busy' },
      { id: 'Cara', display_name: 'Cara', station_id: 5, role: 'Field Officer', status: 'busy' },
      { id: 'Ben', display_name: 'Ben', station_id: 5, role: 'Field Officer', status: 'available' },
      { id: 'Dina', display_name: 'Dina', station_id: 5, role: 'Field Officer', status: 'available' },
    ]);
    mockApi.getResources.mockResolvedValue([
      { id: 4, station_id: 5, name: 'Fire Truck 8', type: 'vehicle', status: 'deployed' },
      { id: 5, station_id: 5, name: 'Mt. Labo V1', type: 'vehicle', status: 'available' },
    ]);
    const engine1 = { station_id: 5, engine_number: 1, vehicle_id: 4, officer_ids: ['Ana', 'Cara'], lead_officer_id: 'Ana', revision: 1 };
    const engine2 = { station_id: 5, engine_number: 2, vehicle_id: 5, officer_ids: ['Ben', 'Dina'], lead_officer_id: 'Ben', revision: 4 };
    mockApi.getBfpEngines.mockResolvedValue([engine1, engine2]);
    mockApi.getIncidentStationAssignments.mockResolvedValue([
      { id: 101, incident_id: incident.id, station_id: 5, agency_id: 2, role: 'lead', status: 'in_progress', bfp_engine_number: 1, assigned_officer_ids: ['Ana', 'Cara'], assigned_resource_ids: [4], completed_officer_ids: [] },
      { id: 102, incident_id: incident.id, station_id: 5, agency_id: 2, role: 'supporting', status: 'assigned', bfp_engine_number: 2, assigned_officer_ids: ['Ben', 'Dina'], assigned_resource_ids: [5], completed_officer_ids: [] },
    ]);
    // Override second assignment scenario where only Engine 1 is assigned so Engine 2 can be dispatched from accepted request:
    mockApi.getIncidentStationAssignments
      .mockResolvedValueOnce([
        { id: 101, incident_id: incident.id, station_id: 5, agency_id: 2, role: 'lead', status: 'in_progress', bfp_engine_number: 1, assigned_officer_ids: ['Ana', 'Cara'], assigned_resource_ids: [4], completed_officer_ids: [] },
      ])
      .mockResolvedValue([
        { id: 101, incident_id: incident.id, station_id: 5, agency_id: 2, role: 'lead', status: 'in_progress', bfp_engine_number: 1, assigned_officer_ids: ['Ana', 'Cara'], assigned_resource_ids: [4], completed_officer_ids: [] },
        { id: 102, incident_id: incident.id, station_id: 5, agency_id: 2, role: 'supporting', status: 'assigned', bfp_engine_number: 2, assigned_officer_ids: ['Ben', 'Dina'], assigned_resource_ids: [5], completed_officer_ids: [] },
      ]);
    mockApi.getBackupRequestsByIncident.mockResolvedValue([
      {
        id: 88,
        incident_id: incident.id,
        requested_by: 'Ana',
        status: 'acknowledged',
        target_station_id: 5,
        target_agency: { short_name: 'bfp', name: 'Bureau of Fire Protection' },
        target_station: { name: 'BFP Daet Central Fire Station' },
        created_at: '2026-11-23T00:00:00Z',
        requester: { display_name: 'Ana' },
      },
    ]);
    mockApi.dispatchBfpEngineBackup.mockResolvedValue({ request: { id: 88, status: 'assigned' }, assignment: { id: 102, bfp_engine_number: 2 } });

    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: /Coordination/ }));

    expect(await screen.findByText(/Lead station · BFP Daet Central Fire Station · Engine 1/)).toBeVisible();
    expect(screen.getByText(/Primary · Engine 1 · 2 officers/)).toBeVisible();

    const engineLists = await screen.findAllByRole('list', { name: 'Backup BFP engine teams' });
    const acceptedPicker = within(engineLists[engineLists.length - 1].parentElement!);
    const engine1Button = acceptedPicker.getByRole('button', { name: /Engine 1/ });
    expect(engine1Button).toBeDisabled();
    expect(acceptedPicker.getByText('Already on incident')).toBeVisible();

    const engine2Button = acceptedPicker.getByRole('button', { name: /Engine 2/ });
    expect(engine2Button).toBeEnabled();
    fireEvent.click(engine2Button);
    fireEvent.click(acceptedPicker.getByRole('button', { name: 'Dispatch BFP backup engine' }));

    await vi.waitFor(() => expect(mockApi.dispatchBfpEngineBackup).toHaveBeenCalledWith({
      id: 88,
      stationId: 5,
      engineNumber: 2,
      engineRevision: 4,
      handledById: 'admin-1',
    }));
    expect(await screen.findByText(/Supporting station · BFP Daet Central Fire Station · Engine 2/)).toBeVisible();
  });

  it('uses the BFP Engine picker inside JoinedAgencyDispatch when BFP is added as supporting agency', async () => {
    mockApi.getIncident.mockResolvedValue({
      ...incident, agency_type: 'pnp', status: 'assigned', assigned_station_id: 6, updated_at: incident.created_at,
    });
    mockApi.getAgencyStations.mockResolvedValue([
      { id: 6, name: 'Daet Municipal Police Station', agency_id: 1, latitude: 14.11, longitude: 122.95, agencies: { short_name: 'pnp' } },
      { id: 5, name: 'BFP Daet Central Fire Station', agency_id: 2, latitude: 14.11, longitude: 122.95, agencies: { short_name: 'bfp' } },
    ]);
    mockApi.getIncidentAgencies.mockResolvedValue([
      { id: 1, incident_id: incident.id, agency_id: 1, role: 'primary', agencies: { short_name: 'pnp', name: 'Philippine National Police' } },
      { id: 2, incident_id: incident.id, agency_id: 2, role: 'supporting', acknowledged_at: '2026-11-23T00:05:00Z', agencies: { short_name: 'bfp', name: 'Bureau of Fire Protection' } },
    ]);
    mockApi.getOfficersByAgency.mockResolvedValue([
      { id: 'Ana', display_name: 'Ana', station_id: 5, role: 'Field Officer', status: 'available' },
      { id: 'Cara', display_name: 'Cara', station_id: 5, role: 'Field Officer', status: 'available' },
    ]);
    mockApi.getResources.mockResolvedValue([
      { id: 4, station_id: 5, name: 'Fire Truck 8', type: 'vehicle', status: 'available' },
    ]);
    mockApi.getBfpEngines.mockResolvedValue([
      { station_id: 5, engine_number: 1, vehicle_id: 4, officer_ids: ['Ana', 'Cara'], lead_officer_id: 'Ana', revision: 1 },
    ]);
    mockApi.dispatchBfpEngineSupport.mockResolvedValue({ assignment: { id: 205, bfp_engine_number: 1 } });

    openIncident();
    fireEvent.click(await screen.findByRole('tab', { name: 'Review and dispatch' }));
    const agencySelect = await screen.findByDisplayValue('All Agencies');
    fireEvent.change(agencySelect, { target: { value: 'bfp' } });

    expect(await screen.findByText('BFP supporting team')).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: /Engine 1/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Dispatch BFP supporting engine' }));

    await vi.waitFor(() => expect(mockApi.dispatchBfpEngineSupport).toHaveBeenCalledWith({
      incidentId: incident.id,
      stationId: 5,
      engineNumber: 1,
      engineRevision: 1,
      handledById: 'admin-1',
    }));
  });
});
