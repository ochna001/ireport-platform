import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { FinalReportModal } from '../../renderer/components/FinalReportModal';
const save=vi.fn();
beforeEach(()=>{vi.clearAllMocks();Object.assign(window.api,{saveFinalReportDraft:save.mockResolvedValue({draft:null})});});
afterEach(cleanup);
function open(details:any,agency='mdrrmo'){
  window.api.getFinalReportDraft=vi.fn().mockResolvedValue({revision:3,status:'draft',draft_details:details});
  render(<MemoryRouter><FinalReportModal isOpen onClose={vi.fn()} incident={{id:'i1',agency_type:agency,status:'resolved'}} existingFinalReport={null} onReportPublished={vi.fn()} canPrepareDraft canSubmitForChiefReview /></MemoryRouter>);
}
it('keeps invalid imported counts in an editable draft and blocks review until corrected',async()=>{
  open({fireLocation:'Scene address',classOfFire:'Class A',victims_count:'2147483648'},'bfp');
  await screen.findByDisplayValue('Scene address');
  fireEvent.click(screen.getByRole('button',{name:'Send to Chief for approval'}));
  expect(await screen.findByText(/Persons affected: enter a non-negative whole number/)).toBeTruthy();expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Save draft'}));await waitFor(()=>expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0].draftDetails.victims_count).toBe('2147483648');
});
it('preserves casualty ranges through consolidation without inventing an exact total',async()=>{
  open({report_type:'DISASTER',disaster_type:'Flooding',affected_area:'Daet',narrative:'Recorded flood response findings.',casualties_category:'3-6'});
  const band=await screen.findByRole('combobox',{name:/Casualty count range/});expect(band).toHaveValue('3-6');expect(screen.getByLabelText('Number of Casualties')).toHaveValue(null);
  fireEvent.click(screen.getByRole('button',{name:'Save draft'}));await waitFor(()=>expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0].draftDetails).toMatchObject({casualties_category:'3-6',casualties_count:null});
  await waitFor(()=>expect(screen.getByRole('button',{name:'Save draft'})).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Number of Casualties'),{target:{value:'10'}});expect(screen.getByRole('combobox',{name:/Casualty count range/})).toHaveValue('10+');
});
it('blocks malformed patient readings while allowing incomplete draft saving',async()=>{
  open({natureOfCall:'Emergency',emergencyType:'Medical',incidentLocation:'Daet',narrative:'Recorded response and patient care.',patients:[{name:'Patient One',vitals:{spo2:'abc'}}]});
  await screen.findByDisplayValue('Daet');
  fireEvent.click(screen.getByRole('button',{name:'Send to Chief for approval'}));
  expect(await screen.findByText(/Patient 1: spo2: enter a number/)).toBeTruthy();expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Save draft'}));await waitFor(()=>expect(save).toHaveBeenCalled());
});

it('retains all medical observation rounds while the desk edits the displayed reading',async()=>{
  open({natureOfCall:'Emergency',emergencyType:'Medical',incidentLocation:'TEST STATION',narrative:'Synthetic medical response for complete pass.',patients:[{name:'TEST PATIENT',bp:{t1:'120/80',t2:'118/80',t3:'116/78'},obs_time:{t1:'10:00',t2:'10:05',t3:'10:10'},source_note:'DEVICE TEST'}]});
  const bp=await screen.findByDisplayValue('120/80');fireEvent.change(bp,{target:{value:'122/80'}});
  fireEvent.click(screen.getByRole('button',{name:'Save draft'}));await waitFor(()=>expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0].draftDetails.patients[0]).toMatchObject({bp:{t1:'122/80',t2:'118/80',t3:'116/78'},obs_time:{t1:'10:00',t2:'10:05',t3:'10:10'},source_note:'DEVICE TEST'});
});

it('edits the first recorded observation without inventing a missing first round',async()=>{
  open({natureOfCall:'Emergency',emergencyType:'Medical',incidentLocation:'TEST STATION',patients:[{name:'TEST PATIENT',bp:{t1:'',t2:'118/80',t3:'116/78'}}]});
  const bp=await screen.findByDisplayValue('118/80');fireEvent.change(bp,{target:{value:'120/80'}});
  fireEvent.click(screen.getByRole('button',{name:'Save draft'}));await waitFor(()=>expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0].draftDetails.patients[0].bp).toEqual({t1:'',t2:'120/80',t3:'116/78'});
});


it('auto-prefills only from the lead agency unit report and smartly fills incident fields without overwriting edits', async () => {
  window.api.getFinalReportDraft = vi.fn().mockResolvedValue(null);
  render(
    <MemoryRouter>
      <FinalReportModal
        isOpen
        onClose={vi.fn()}
        incident={{
          id: 'i-pnp',
          incident_reference: 'INC-2026-009',
          agency_type: 'pnp',
          assigned_station_id: 22,
          status: 'resolved',
          description: 'Reported theft at market',
        }}
        unitReports={[
          { id: 'r-bfp', agency: 'bfp', created_at: '2026-11-27T02:00:00Z', details: { narrative: 'Supporting BFP hose crew narrative' } },
          { id: 'r-pnp', agency: 'pnp', created_at: '2026-11-27T01:00:00Z', details: { narrative: 'Lead PNP investigator findings at the market.', incident_type: 'Theft, Trespassing', actions_taken: 'Secured scene', outcome: 'Suspect detained' } },
        ]}
        latestUnitReport={{ id: 'r-bfp', agency: 'bfp', created_at: '2026-11-27T02:00:00Z', details: { narrative: 'Supporting BFP hose crew narrative' } }}
        existingFinalReport={null}
        onReportPublished={vi.fn()}
        canPrepareDraft
        canSubmitForChiefReview
      />
    </MemoryRouter>
  );
  expect(await screen.findByDisplayValue('Lead PNP investigator findings at the market.')).toBeInTheDocument();
  expect(screen.getByDisplayValue('PNP-INC-2026-009')).toBeInTheDocument();
  expect(screen.getByDisplayValue('Secured scene')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0].draftDetails).toMatchObject({
    caseNumber: 'PNP-INC-2026-009',
    incident_type: 'Theft, Trespassing',
    incident_types: ['Theft', 'Trespassing'],
    actions_taken: 'Secured scene',
    outcome: 'Suspect detained',
    published_station_id: 22,
  });
});

it('allows BFP Technical Rescue without Class of Fire or Alarm Type and requires rescueType', async () => {
  window.api.getFinalReportDraft = vi.fn().mockResolvedValue(null);
  render(
    <MemoryRouter>
      <FinalReportModal
        isOpen
        onClose={vi.fn()}
        incident={{
          id: 'i-bfp',
          agency_type: 'bfp',
          status: 'resolved',
          location_address: 'Daet Bridge',
          description: 'Trapped driver rescue after crash',
          created_at: '2026-11-27T01:00:00Z',
        }}
        existingFinalReport={null}
        onReportPublished={vi.fn()}
        canPrepareDraft
        canSubmitForChiefReview
      />
    </MemoryRouter>
  );
  const op = await screen.findByLabelText('Operation performed');
  expect(op).toHaveValue('Technical rescue');
  expect(screen.queryByText(/Class of Fire/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Send to Chief for approval' }));
  expect((await screen.findAllByText(/Select the technical rescue type/)).length).toBeGreaterThan(0);
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Technical rescue type'), { target: { value: 'Road traffic accident' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send to Chief for approval' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
    status: 'ready_for_review',
    draftDetails: expect.objectContaining({
      bfp_statistics: expect.objectContaining({ operation: 'Technical rescue', rescueType: 'Road traffic accident' }),
    }),
  })));
});

it('distinguishes unknown patients from confirmed zero in MDRRMO EMS and blocks disaster casualty mismatch', async () => {
  open({ natureOfCall: 'Emergency', emergencyType: 'Medical', incidentLocation: 'Daet', narrative: 'Scene checked.', tally_category: 'medical_attention', patients: [] }, 'mdrrmo');
  await screen.findByDisplayValue('Daet');
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0].draftDetails.patients_count).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: /Confirmed zero \(0\) patients/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[1][0].draftDetails.patients_count).toBe('0');
  cleanup();
  save.mockClear();
  open({ report_type: 'DISASTER', disaster_type: 'Flood', affected_area: 'Daet', narrative: 'Flood assessment.', casualties_count: '2', casualties_dead: 1, casualties_injured: 2, casualties_missing: 1 }, 'mdrrmo');
  await screen.findByDisplayValue('Flood assessment.');
  fireEvent.click(screen.getByRole('button', { name: 'Send to Chief for approval' }));
  expect((await screen.findAllByText(/cannot be less than dead \+ injured \+ missing/)).length).toBeGreaterThan(0);
  expect(save).not.toHaveBeenCalled();
});

it('validates live Desk Officer edits on imported MDRRMO responder patients and clears stale snake_case duplicates', async () => {
  open({
    natureOfCall: 'Emergency',
    emergencyType: 'Medical',
    incidentLocation: 'Daet',
    narrative: 'Patient stabilized on scene.',
    tally_category: 'medical_attention',
    patients: [{
      name: 'Juan Dela Cruz',
      bp: 'bad-bp',
      spo2: 'abc',
      gcs_eye: '9',
      gcs_verbal: '5',
      gcs_motor: '6',
      gcs_total: '15',
      c_spine: 'Applied',
      avpu: 'Alert',
      meds: 'Aspirin',
      patient_narrative: 'Initial note',
    }],
  }, 'mdrrmo');

  const bpInput = await screen.findByDisplayValue('bad-bp');
  const spo2Input = screen.getByDisplayValue('abc');
  const gcsEyeInput = screen.getByDisplayValue('9');
  fireEvent.change(bpInput, { target: { value: '120/80' } });
  fireEvent.change(spo2Input, { target: { value: '98' } });
  fireEvent.change(gcsEyeInput, { target: { value: '4' } });

  fireEvent.click(screen.getByRole('button', { name: 'Send to Chief for approval' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ status: 'ready_for_review' })));
  const savedPatient = save.mock.calls[0][0].draftDetails.patients[0];
  expect(savedPatient.vitals).toMatchObject({ bp: '120/80', spo2: '98' });
  expect(savedPatient).toMatchObject({ gcsEye: '4', cSpine: 'Applied', consciousness: 'Alert', medications: 'Aspirin', patientNarrative: 'Initial note' });
  expect(savedPatient).not.toHaveProperty('bp');
  expect(savedPatient).not.toHaveProperty('spo2');
  expect(savedPatient).not.toHaveProperty('gcs_eye');
  expect(savedPatient).not.toHaveProperty('c_spine');
  expect(savedPatient).not.toHaveProperty('avpu');
  expect(savedPatient).not.toHaveProperty('meds');
  expect(savedPatient).not.toHaveProperty('patient_narrative');
});

it('keeps MDRRMO Disaster tab selected when reloading an incomplete disaster draft and does not auto-fill tally_category', async () => {
  open({
    report_type: 'DISASTER',
    disaster_type: '',
    affected_area: 'Brgy. VIII, Daet',
    narrative: 'Preliminary flood observation.',
  }, 'mdrrmo');

  expect(await screen.findByDisplayValue('Preliminary flood observation.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Disaster Report' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: 'Emergency Report' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByRole('combobox', { name: 'MDRRMO tally category' })).toHaveValue('');

  cleanup();
  window.api.getFinalReportDraft = vi.fn().mockResolvedValue(null);
  render(
    <MemoryRouter>
      <FinalReportModal
        isOpen
        onClose={vi.fn()}
        incident={{ id: 'i-dis', agency_type: 'mdrrmo_disaster', status: 'resolved', location_address: 'Daet' }}
        unitReports={[{ id: 'u-dis', agency: 'mdrrmo', created_at: '2026-11-27T01:00:00Z', details: { report_type: 'DISASTER', disaster_type: 'Flood', affected_area: 'Daet', narrative: 'Flooding recorded.' } }]}
        existingFinalReport={null}
        onReportPublished={vi.fn()}
        canPrepareDraft
        canSubmitForChiefReview
      />
    </MemoryRouter>
  );
  expect(await screen.findByDisplayValue('Flooding recorded.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Disaster Report' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('combobox', { name: 'MDRRMO tally category' })).toHaveValue('');
});

it('renders and edits PNP PersonCard status field for suspects and victims', async () => {
  open({
    caseNumber: 'PNP-2026-77',
    incident_type: 'Theft',
    narrative: 'Investigator documented suspect and victim status.',
    suspects_data: [{ firstName: 'John', middleName: '', lastName: 'Doe', address: 'Daet', occupation: 'None', status: 'At large' }],
    victims_data: [{ firstName: 'Jane', middleName: '', lastName: 'Roe', address: 'Daet', occupation: 'Vendor', status: 'Safe' }],
  }, 'pnp');

  const suspectStatus = await screen.findByRole('textbox', { name: 'Suspect 1 Status' });
  const victimStatus = screen.getByRole('textbox', { name: 'Victim 1 Status' });
  expect(suspectStatus).toHaveValue('At large');
  expect(victimStatus).toHaveValue('Safe');

  fireEvent.change(suspectStatus, { target: { value: 'Arrested' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][0].draftDetails.suspects_data[0].status).toBe('Arrested');
  expect(save.mock.calls[0][0].draftDetails.victims_data[0].status).toBe('Safe');
});
