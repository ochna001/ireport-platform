import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import IncidentIntakePanel from '../../renderer/components/IncidentIntakePanel';
import type { IncidentIntake } from '../../shared/incidentIntake';

const route: IncidentIntake = { incident_id:'i1', owner_station_id:null,target_station_id:10,
  owner_station:null,target_station:{id:10,name:'Fire desk',agency:'bfp'},state:'awaiting_acceptance',
  revision:1,updated_at:'2026-10-17T00:00:00Z',routed_at:'2026-10-17T00:00:00Z' };
const getIntake=vi.fn();const manage=vi.fn();
const props={incidentId:'i1',actorId:'desk-1',stationId:10,isMain:false,operationallyAssigned:false,
  stations:[{id:10,name:'Fire desk'},{id:20,name:'Medical desk'}],onChanged:vi.fn(),onAssign:vi.fn(),onCollaborate:vi.fn()};
beforeEach(()=>{vi.clearAllMocks();getIntake.mockResolvedValue(route);manage.mockResolvedValue({success:true});
  Object.assign(window.api,{getIncidentIntake:getIntake,manageIncidentIntake:manage});});
afterEach(cleanup);
describe('station intake',()=>{
  it('shows main-dispatcher oversight and requires a reason for an explicit override',async()=>{
    render(<IncidentIntakePanel {...props} isMain stationId={undefined}/>);
    expect(await screen.findByText(/Awaiting Fire desk acknowledgment/)).toBeVisible();
    expect(screen.queryByRole('button',{name:'Acknowledge & review'})).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'Choose responders'})).not.toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'Return to reviewing desk'})).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Admin override'));
    const accept=screen.getByRole('button',{name:'Accept on behalf of station'});
    expect(accept).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Override reason'),{target:{value:'BFP confirmed readiness by radio.'}});
    fireEvent.click(accept);
    await waitFor(()=>expect(manage).toHaveBeenCalledWith(expect.objectContaining({action:'override_accept',expectedRevision:1,notes:'BFP confirmed readiness by radio.'})));
  });
  it('lets the Admin acknowledge reports in its own review queue',async()=>{
    getIntake.mockResolvedValue({...route,state:'main_dispatcher',target_station_id:null,target_station:null});
    render(<IncidentIntakePanel {...props} isMain stationId={undefined}/>);
    fireEvent.click(await screen.findByRole('button',{name:'Acknowledge & review'}));
    await waitFor(()=>expect(manage).toHaveBeenCalledWith(expect.objectContaining({action:'accept'})));
    expect(screen.queryByText('Admin override')).not.toBeInTheDocument();
  });
  it('identifies an accepted override rather than claiming a station acknowledgment',async()=>{
    getIntake.mockResolvedValue({...route,state:'accepted',owner_station_id:10,owner_station:route.target_station,target_station:null,target_station_id:null,
      basis:{acceptance_authority:'main_dispatcher_override',override_reason:'Radio confirmation.'}});
    render(<IncidentIntakePanel {...props}/>);
    expect(await screen.findByText('Admin accepted on behalf of Fire desk. Reason: Radio confirmation.')).toBeVisible();
  });
  it('explains general intake without claiming an agency or responder assignment',async()=>{
    getIntake.mockResolvedValue({...route,basis:{routing_mode:'general_intake'}});
    render(<IncidentIntakePanel {...props}/>);
    expect(await screen.findByText(/General review desk/)).toHaveTextContent('appropriate agency is undetermined');
    expect(screen.getByText(/Pending until named responders/)).toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'Assign responders'})).not.toBeInTheDocument();
  });
  it('keeps incoming desk review separate from responder assignment',async()=>{
    render(<IncidentIntakePanel {...props}/>);
    expect(await screen.findByText(/awaiting acknowledgment/)).toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'Assign responders'})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Acknowledge & review'}));
    await waitFor(()=>expect(manage).toHaveBeenCalledWith(expect.objectContaining({action:'accept',expectedRevision:1,actorId:'desk-1'})));
  });
  it('prepares acknowledgment and assignment together without accepting early',async()=>{
    render(<IncidentIntakePanel {...props}/>);
    fireEvent.click(await screen.findByRole('button',{name:'Choose responders'}));
    expect(props.onAssign).toHaveBeenCalledWith(route.target_station,1);
    expect(manage).not.toHaveBeenCalled();
  });
  it('shows retained responsibility while transfer waits for acceptance',async()=>{
    getIntake.mockResolvedValue({...route,owner_station_id:10,owner_station:route.target_station,
      target_station_id:20,target_station:{id:20,name:'Medical desk',agency:'mdrrmo'},state:'transfer_pending',revision:3});
    render(<IncidentIntakePanel {...props}/>);
    expect(await screen.findByText(/Fire desk remains responsible/)).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'Cancel transfer request'})).toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'Acknowledge & review'})).not.toBeInTheDocument();
  });
  it('keeps an unsuccessful acceptance pending and displays the server error',async()=>{
    manage.mockRejectedValue(new Error('intake_revision_conflict'));
    render(<IncidentIntakePanel {...props}/>);
    fireEvent.click(await screen.findByRole('button',{name:'Acknowledge & review'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('intake_revision_conflict');
    expect(props.onChanged).not.toHaveBeenCalled();
  });
});
