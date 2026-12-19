import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Agencies from '../../renderer/pages/Agencies';
import { mockApi } from '../setup';

vi.mock('../../renderer/utils/sessionScope', () => ({
  getSessionScope: () => ({ role: 'Admin' }),
  isStationScoped: () => false,
}));

const agencies = [
  { id: 1, name: 'Philippine National Police', short_name: 'PNP' },
  { id: 2, name: 'Bureau of Fire Protection', short_name: 'BFP' },
  { id: 3, name: 'Municipal Disaster Risk Reduction and Management Office', short_name: 'MDRRMO' },
];

describe('Agency management workspace', () => {
  beforeEach(() => {
    mockApi.createAgency.mockResolvedValue({ id: 4, name: 'Philippine Coast Guard', short_name: 'PCG' });
    mockApi.updateAgency.mockResolvedValue({ success: true });
    mockApi.deleteAgency.mockResolvedValue({ success: true });
    mockApi.createStation.mockResolvedValue({ id: 2 });
    mockApi.updateStation.mockResolvedValue({ success: true });
    mockApi.createResource.mockResolvedValue({ id: 3 });
    mockApi.updateResource.mockResolvedValue({ success: true });
    mockApi.getAgencies.mockResolvedValue(agencies);
    mockApi.getAgencyStations.mockResolvedValue([
      {
        id: 1,
        agency_id: 1,
        name: 'Daet Municipal Police Station',
        latitude: 14.1,
        longitude: 122.9,
        contact_number: null,
        address: 'Daet, Camarines Norte',
      },
    ]);
    mockApi.getResources.mockResolvedValue([
      {
        id: 1,
        station_id: 1,
        name: 'Patrol Vehicle 1',
        type: 'vehicle',
        status: 'available',
        description: null,
      },
      {
        id: 2,
        station_id: 1,
        name: 'Patrol Vehicle 2',
        type: 'vehicle',
        status: 'deployed',
        description: null,
      },
    ]);
  });

  it('renders shared operations context and accessible tabs', async () => {
    render(<Agencies />);

    expect(await screen.findByText('Operations directory')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Agencies/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Stations/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Resources/ })).toBeTruthy();
    expect(screen.getByText('Philippine National Police')).toBeTruthy();
  });

  it('sets up a BFP engine and reopens the saved team for editing', async () => {
    mockApi.getAgencyStations.mockResolvedValueOnce([{ id: 2, agency_id: 2, name: 'BFP Test Station' }]);
    mockApi.getResources.mockResolvedValueOnce([
      { id: 8, station_id: 2, name: 'BFP Vehicle', type: 'vehicle', status: 'available' },
    ]);
    mockApi.getOfficersByAgency.mockResolvedValueOnce(['Ana', 'Ben', 'Cris'].map((name) => ({
      id: name, display_name: name, station_id: 2, role: 'Field Officer',
    })));
    mockApi.getBfpEngines.mockResolvedValueOnce([]);
    mockApi.saveBfpEngine.mockResolvedValueOnce({
      station_id: 2, engine_number: 1, vehicle_id: 8, officer_ids: ['Ana', 'Ben', 'Cris'], lead_officer_id: 'Ben', revision: 1,
    }).mockResolvedValueOnce({
      station_id: 2, engine_number: 1, vehicle_id: 8, officer_ids: ['Ana', 'Ben', 'Cris'], lead_officer_id: 'Ana', revision: 2,
    });

    render(<MemoryRouter initialEntries={['/agencies?tab=stations']}><Agencies /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /BFP Test Station/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Set up Engine 1' }));
    const setup = within(screen.getByRole('dialog', { name: 'Set up Engine 1' }));
    fireEvent.change(setup.getByLabelText('Vehicle'), { target: { value: '8' } });
    expect(setup.queryByLabelText('Responder 3')).toBeNull();
    fireEvent.click(setup.getByRole('button', { name: 'Add responder' }));
    ['Ana', 'Ben', 'Cris'].forEach((name, index) =>
      fireEvent.change(setup.getByLabelText(`Responder ${index + 1}`), { target: { value: name } }));
    fireEvent.change(setup.getByLabelText('Team lead'), { target: { value: 'Ben' } });
    fireEvent.click(setup.getByRole('button', { name: 'Save team' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Edit Engine 1' }));
    expect(mockApi.saveBfpEngine).toHaveBeenCalledWith({
      stationId: 2, number: 1, vehicleId: 8, officerIds: ['Ana', 'Ben', 'Cris'], leadOfficerId: 'Ben', expectedRevision: 0,
    });
    const editor = within(screen.getByRole('dialog', { name: 'Edit Engine 1' }));
    expect((editor.getByLabelText('Team lead') as HTMLSelectElement).value).toBe('Ben');
    fireEvent.change(editor.getByLabelText('Team lead'), { target: { value: 'Ana' } });
    fireEvent.click(editor.getByRole('button', { name: 'Save team' }));
    expect(await screen.findByText('Ana')).toBeTruthy();
    expect(screen.getByText('Team lead · Receives assignment')).toBeTruthy();
    expect(screen.getByText('Ben, Cris')).toBeTruthy();
    expect(mockApi.saveBfpEngine).toHaveBeenLastCalledWith(expect.objectContaining({
      number: 1, leadOfficerId: 'Ana', expectedRevision: 1,
    }));
  });

  it('sets up a PNP patrol team, saves it, and clears it back to setup', async () => {
    mockApi.getAgencyStations.mockResolvedValueOnce([{ id: 6, agency_id: 1, name: 'PNP Test Station' }]);
    mockApi.getResources.mockResolvedValueOnce([
      { id: 12, station_id: 6, name: 'Patrol Car 3', type: 'vehicle', status: 'available' },
    ]);
    mockApi.getOfficersByAgency.mockResolvedValueOnce(['Ana', 'Ben'].map((name) => ({
      id: name, display_name: name, station_id: 6, role: 'Field Officer', status: 'available',
    })));
    mockApi.getPnpPatrolTeams.mockResolvedValueOnce([]);
    const saved = { station_id: 6, team_number: 1, vehicle_id: 12, officer_ids: ['Ana', 'Ben'], lead_officer_id: 'Ben', revision: 1 };
    mockApi.savePnpPatrolTeam.mockResolvedValueOnce(saved);

    render(<MemoryRouter initialEntries={['/agencies?tab=stations']}><Agencies /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /PNP Test Station/ }));
    expect(await screen.findByRole('heading', { name: 'Patrol teams' })).toBeTruthy();
    expect(mockApi.getPnpPatrolTeams).toHaveBeenCalledWith(6);
    expect(mockApi.getBfpEngines).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Set up Patrol Team 1' }));
    const setup = within(screen.getByRole('dialog', { name: 'Set up Patrol Team 1' }));
    fireEvent.change(setup.getByLabelText('Vehicle'), { target: { value: '12' } });
    ['Ana', 'Ben'].forEach((name, index) =>
      fireEvent.change(setup.getByLabelText(`Responder ${index + 1}`), { target: { value: name } }));
    fireEvent.change(setup.getByLabelText('Team lead'), { target: { value: 'Ben' } });
    fireEvent.click(setup.getByRole('button', { name: 'Save team' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Edit Patrol Team 1' }));
    expect(mockApi.savePnpPatrolTeam).toHaveBeenCalledWith({
      stationId: 6, number: 1, vehicleId: 12, officerIds: ['Ana', 'Ben'], leadOfficerId: 'Ben', expectedRevision: 0,
    });
    const editor = within(screen.getByRole('dialog', { name: 'Edit Patrol Team 1' }));
    fireEvent.click(editor.getByRole('button', { name: 'Clear team' }));
    await waitFor(() => expect(mockApi.clearPnpPatrolTeam).toHaveBeenCalledWith({ stationId: 6, number: 1, expectedRevision: 1 }));
    expect(await screen.findByRole('button', { name: 'Set up Patrol Team 1' })).toBeTruthy();
  });

  it('randomizes a two-person BFP team using a ready vehicle and highlights its assignment receiver', async () => {
    mockApi.getAgencyStations.mockResolvedValueOnce([{ id: 2, agency_id: 2, name: 'BFP Test Station' }]);
    mockApi.getResources.mockResolvedValueOnce([
      { id: 8, station_id: 2, name: 'Ready Vehicle', type: 'vehicle', status: 'available' },
      { id: 9, station_id: 2, name: 'Vehicle Under Repair', type: 'vehicle', status: 'maintenance' },
    ]);
    mockApi.getOfficersByAgency.mockResolvedValueOnce(['Ana', 'Ben', 'Cris'].map((name) => ({
      id: name, display_name: name, station_id: 2, role: 'Field Officer', status: name === 'Cris' ? 'busy' : 'available',
    })));
    mockApi.getBfpEngines.mockResolvedValueOnce([]);
    mockApi.saveBfpEngine.mockImplementationOnce(async ({ vehicleId, officerIds, leadOfficerId }) => ({
      station_id: 2, engine_number: 1, vehicle_id: vehicleId, officer_ids: officerIds, lead_officer_id: leadOfficerId, revision: 1,
    }));

    render(<MemoryRouter initialEntries={['/agencies?tab=stations']}><Agencies /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /BFP Test Station/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Set up Engine 1' }));
    const setup = within(screen.getByRole('dialog', { name: 'Set up Engine 1' }));
    fireEvent.click(setup.getByRole('button', { name: 'Randomize team' }));
    fireEvent.click(setup.getByRole('button', { name: 'Save team' }));
    expect(await screen.findByText('Ready Vehicle · 2 responders')).toBeTruthy();
    expect(screen.getByText('Team lead · Receives assignment')).toBeTruthy();
    const saved = mockApi.saveBfpEngine.mock.lastCall?.[0];
    expect(saved.vehicleId).toBe(8);
    expect([...saved.officerIds].sort()).toEqual(['Ana', 'Ben']);
    expect(saved.officerIds).toContain(saved.leadOfficerId);
  });

  it('disables responders already assigned to another BFP engine when setting up Engine 2', async () => {
    mockApi.getAgencyStations.mockResolvedValueOnce([{ id: 2, agency_id: 2, name: 'BFP Test Station' }]);
    mockApi.getResources.mockResolvedValueOnce([
      { id: 8, station_id: 2, name: 'BFP Vehicle 1', type: 'vehicle', status: 'available' },
      { id: 9, station_id: 2, name: 'BFP Vehicle 2', type: 'vehicle', status: 'available' },
    ]);
    mockApi.getOfficersByAgency.mockResolvedValueOnce(['Ana', 'Ben', 'Cris', 'Dina'].map((name) => ({
      id: name, display_name: name, station_id: 2, role: 'Field Officer', status: 'available',
    })));
    mockApi.getBfpEngines.mockResolvedValueOnce([
      { station_id: 2, engine_number: 1, vehicle_id: 8, officer_ids: ['Ana', 'Ben'], lead_officer_id: 'Ana', revision: 1 },
    ]);
    mockApi.saveBfpEngine.mockResolvedValueOnce({
      station_id: 2, engine_number: 2, vehicle_id: 9, officer_ids: ['Cris', 'Dina'], lead_officer_id: 'Cris', revision: 1,
    });

    render(<MemoryRouter initialEntries={['/agencies?tab=stations']}><Agencies /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /BFP Test Station/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Set up Engine 2' }));
    const setup = within(screen.getByRole('dialog', { name: 'Set up Engine 2' }));

    const vehicleSelect = setup.getByLabelText('Vehicle');
    expect((within(vehicleSelect).getByRole('option', { name: 'BFP Vehicle 1 · Engine 1' }) as HTMLOptionElement).disabled).toBe(true);
    const responder1 = setup.getByLabelText('Responder 1');
    expect((within(responder1).getByRole('option', { name: 'Ana · Engine 1' }) as HTMLOptionElement).disabled).toBe(true);
    expect((within(responder1).getByRole('option', { name: 'Ben · Engine 1' }) as HTMLOptionElement).disabled).toBe(true);
    expect((setup.getByRole('button', { name: 'Add responder' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(vehicleSelect, { target: { value: '9' } });
    fireEvent.change(responder1, { target: { value: 'Cris' } });
    fireEvent.change(setup.getByLabelText('Responder 2'), { target: { value: 'Dina' } });
    fireEvent.change(setup.getByLabelText('Team lead'), { target: { value: 'Cris' } });
    fireEvent.click(setup.getByRole('button', { name: 'Save team' }));

    await waitFor(() => expect(mockApi.saveBfpEngine).toHaveBeenCalledWith({
      stationId: 2, number: 2, vehicleId: 9, officerIds: ['Cris', 'Dina'], leadOfficerId: 'Cris', expectedRevision: 0,
    }));
  });

  it('clears a saved BFP engine team back to setup state', async () => {
    mockApi.getAgencyStations.mockResolvedValueOnce([{ id: 2, agency_id: 2, name: 'BFP Test Station' }]);
    mockApi.getResources.mockResolvedValueOnce([
      { id: 8, station_id: 2, name: 'BFP Vehicle 1', type: 'vehicle', status: 'available' },
    ]);
    mockApi.getOfficersByAgency.mockResolvedValueOnce(['Ana', 'Ben'].map((name) => ({
      id: name, display_name: name, station_id: 2, role: 'Field Officer', status: 'available',
    })));
    mockApi.getBfpEngines.mockResolvedValueOnce([
      { station_id: 2, engine_number: 1, vehicle_id: 8, officer_ids: ['Ana', 'Ben'], lead_officer_id: 'Ana', revision: 1 },
    ]);

    render(<MemoryRouter initialEntries={['/agencies?tab=stations']}><Agencies /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /BFP Test Station/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Engine 1' }));
    const editor = within(screen.getByRole('dialog', { name: 'Edit Engine 1' }));
    fireEvent.click(editor.getByRole('button', { name: 'Clear team' }));

    await waitFor(() => expect(mockApi.clearBfpEngine).toHaveBeenCalledWith({
      stationId: 2, number: 1, expectedRevision: 1,
    }));
    expect(await screen.findByRole('button', { name: 'Set up Engine 1' })).toBeTruthy();
  });

  it('switches to stations and resources with labeled controls', async () => {
    render(<Agencies />);

    fireEvent.click(await screen.findByRole('tab', { name: /Stations/ }));
    expect(screen.getByRole('textbox', { name: 'Search stations' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Filter stations by agency' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add Station' })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /Resources/ }));
    expect(screen.getByRole('textbox', { name: 'Search resources' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Filter resources by agency' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add Resource' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit resource Patrol Vehicle 1' })).toBeTruthy();
  });

  it('connects an agency summary card to filtered station operations', async () => {
    render(<Agencies />);

    fireEvent.click(await screen.findByRole('button', { name: /Philippine National Police.*View stations/i }));

    expect(screen.getByText(/scope active/)).toBeTruthy();
    expect((screen.getByRole('combobox', { name: 'Filter stations by agency' }) as HTMLSelectElement).value).toBe('1');
    expect(screen.getByRole('button', { name: 'Clear scope' })).toBeTruthy();
  });

  it('makes batch import unavailable until an agency is selected', async () => {
    render(<Agencies />);
    fireEvent.click(await screen.findByRole('tab', { name: /Resources/ }));

    const importInput = screen.getByLabelText('Batch Import') as HTMLInputElement;
    expect(importInput.disabled).toBe(true);

    fireEvent.change(screen.getByRole('combobox', { name: 'Filter resources by agency' }), { target: { value: '1' } });
    expect(importInput.disabled).toBe(false);
  });

  it('uses an in-app confirmation modal before deleting a resource', async () => {
    render(<Agencies />);
    fireEvent.click(await screen.findByRole('tab', { name: /Resources/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit resource Patrol Vehicle 1' }).nextElementSibling as HTMLElement);

    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Delete resource?')).toBeTruthy();
    expect(screen.getAllByText('Patrol Vehicle 1').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(mockApi.deleteResource).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('groups resources by station by default and preserves the flat view', async () => {
    render(<Agencies />);
    fireEvent.click(await screen.findByRole('tab', { name: /Resources/ }));

    expect(screen.getByRole('button', { name: /Daet Municipal Police Station/ })).toBeTruthy();
    expect(screen.getByText('1 available')).toBeTruthy();
    expect(screen.getByText('1 deployed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All resources' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'All resources' }));
    expect(screen.getByRole('columnheader', { name: 'Resource' })).toBeTruthy();
    expect(screen.getByText('Patrol Vehicle 1')).toBeTruthy();
  });

  it('filters grouped resources by status', async () => {
    render(<Agencies />);
    fireEvent.click(await screen.findByRole('tab', { name: /Resources/ }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter resources by status' }), { target: { value: 'deployed' } });

    expect(screen.getByText('Patrol Vehicle 2')).toBeTruthy();
    expect(screen.queryByText('Patrol Vehicle 1')).toBeNull();
  });

  it('creates an agency from an accessible modal', async () => {
    render(<Agencies />);

    fireEvent.click(await screen.findByRole('button', { name: 'Add Agency' }));
    const dialog = screen.getByRole('dialog', { name: 'Add Agency' });
    fireEvent.change(within(dialog).getByLabelText(/Agency name/), { target: { value: 'Philippine Coast Guard' } });
    fireEvent.change(within(dialog).getByLabelText(/Agency code/), { target: { value: 'pcg' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add Agency' }));

    await waitFor(() => expect(mockApi.createAgency).toHaveBeenCalledWith({
      name: 'Philippine Coast Guard',
      short_name: 'PCG',
    }));
  });

  it('locks the dispatch code while editing an agency', async () => {
    render(<Agencies />);

    fireEvent.click(await screen.findByRole('button', { name: 'Edit agency Bureau of Fire Protection' }));
    const codeInput = within(screen.getByRole('dialog', { name: 'Edit Agency' })).getByLabelText(/Agency code/) as HTMLInputElement;

    expect(codeInput.readOnly).toBe(true);
    expect(screen.getByText(/dispatch and historical records depend on it/i)).toBeTruthy();
  });

  it('blocks deleting an agency that still owns stations', async () => {
    render(<Agencies />);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete agency Philippine National Police' }));

    expect(screen.getByText(/Cannot delete PNP while it has 1 station/)).toBeTruthy();
    expect(mockApi.deleteAgency).not.toHaveBeenCalled();
  });

  it('blocks deleting a deployed resource before confirmation', async () => {
    render(<Agencies />);
    fireEvent.click(await screen.findByRole('tab', { name: /Resources/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete resource Patrol Vehicle 2' }));

    expect(screen.getByText(/Cannot delete Patrol Vehicle 2 while it is deployed/)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mockApi.deleteResource).not.toHaveBeenCalled();
  });

  it('opens the active incident from the resource actions', async () => {
    mockApi.getActiveStationAssignments.mockResolvedValueOnce([
      { incident_id: 'unrelated', assigned_resource_ids: [1] },
      { incident_id: 'active-incident', assigned_resource_ids: [2] },
    ]);
    render(
      <MemoryRouter initialEntries={['/agencies?tab=resources']}>
        <Routes>
          <Route path="/agencies" element={<Agencies />} />
          <Route path="/incidents/active-incident" element={<h1>Assigned incident</h1>} />
        </Routes>
      </MemoryRouter>,
    );

    const actions = await screen.findByRole('button', { name: 'Actions for Patrol Vehicle 2' });
    fireEvent.click(actions);
    expect(actions.getAttribute('aria-expanded')).toBe('true');
    expect(mockApi.getActiveStationAssignments).toHaveBeenCalledWith(1);

    fireEvent.click(await screen.findByRole('link', { name: 'View incident' }));
    expect(screen.getByRole('heading', { name: 'Assigned incident' })).toBeTruthy();
  });

  it('edits and closes resource actions when a deployed resource has no active assignment', async () => {
    mockApi.getActiveStationAssignments.mockResolvedValue([]);
    render(<MemoryRouter initialEntries={['/agencies?tab=resources']}><Agencies /></MemoryRouter>);

    const actions = await screen.findByRole('button', { name: 'Actions for Patrol Vehicle 2' });
    fireEvent.click(actions);
    expect(await screen.findByText('No active incident assignment recorded.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'View incident' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Edit resource' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit Resource' });
    fireEvent.change(within(dialog).getByLabelText(/Resource Name/), { target: { value: 'Patrol Vehicle 2 Updated' } });
    const updatedResource = {
      id: 2, station_id: 1, name: 'Patrol Vehicle 2 Updated', type: 'vehicle', status: 'deployed', description: null,
    };
    mockApi.getResources.mockResolvedValueOnce([updatedResource]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update Resource' }));

    const { id, ...updates } = updatedResource;
    await waitFor(() => expect(mockApi.updateResource).toHaveBeenCalledWith({ id, updates }));
    expect(await screen.findByRole('heading', { name: updatedResource.name })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Close resource details' }));
    expect(screen.queryByRole('complementary', { name: `${updatedResource.name} details` })).toBeNull();
    expect(screen.getByRole('button', { name: `Actions for ${updatedResource.name}` }).getAttribute('aria-expanded')).toBe('false');
  });
});
