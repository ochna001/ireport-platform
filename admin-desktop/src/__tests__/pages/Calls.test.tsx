import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Calls from '../../renderer/pages/Calls';

const mocks = vi.hoisted(() => ({ useCallSession: vi.fn(), transcriber: vi.fn() }));
vi.mock('../../renderer/contexts/CallSessionContext', () => ({ useCallSession: mocks.useCallSession }));
vi.mock('../../renderer/utils/sessionScope', () => ({ getSessionScope: () => ({ role: 'Desk Officer', userId: 'renderer-id' }) }));
vi.mock('../../renderer/utils/chunkedTranscriber', () => ({ ChunkedTranscriber: mocks.transcriber }));

const actor = 'authenticated-dispatcher';
const callA = {
  id: 'call-a', room: 'room-a', caller_user_id: 'resident-a', receiver_user_id: actor,
  status: 'active', started_at: '2026-10-28T01:00:00Z', created_at: '2026-10-28T00:59:00Z',
  metadata: { reporter_name: 'Caller A', reporter_phone: '09170000001', incident_location: 'Daet market' },
};
const callB = {
  ...callA, id: 'call-b', room: 'room-b', caller_user_id: 'resident-b', status: 'ended',
  metadata: { reporter_name: 'Caller B', reporter_phone: '09170000002', incident_location: 'Basud' },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function IncidentDestination() {
  return <div>Incident destination {useParams().incidentId}</div>;
}

function renderCalls() {
  return render(<MemoryRouter initialEntries={['/calls?session=call-a']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes>
      <Route path="/calls" element={<Calls />} />
      <Route path="/incidents/:incidentId" element={<IncidentDestination />} />
    </Routes>
  </MemoryRouter>);
}

function fillIntake(description = 'May sunog sa palengke. Two people need assistance.') {
  fireEvent.change(screen.getByRole('textbox', { name: 'Incident notes' }), { target: { value: description } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Caller age' }), { target: { value: '29' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Incident latitude' }), { target: { value: '14.1124' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Incident longitude' }), { target: { value: '122.955' } });
}

async function selectCaller(name: string) {
  await act(async () => fireEvent.click(screen.getByRole('button', { name: new RegExp(name) })));
}

describe('Calls dispatcher workflow', () => {
  let api: {
    getCallActor: ReturnType<typeof vi.fn>;
    listCallSessions: ReturnType<typeof vi.fn>;
    listCallTranscripts: ReturnType<typeof vi.fn>;
    updateCallSessionStatus: ReturnType<typeof vi.fn>;
    createIncidentFromCallDraft: ReturnType<typeof vi.fn>;
    getCallTranscriptText: ReturnType<typeof vi.fn>;
    summarizeCallTranscriptV2: ReturnType<typeof vi.fn>;
    addCallTranscriptLine: ReturnType<typeof vi.fn>;
  };
  let context: any;

  beforeEach(() => {
    localStorage.clear();
    api = {
      getCallActor: vi.fn().mockResolvedValue(actor),
      listCallSessions: vi.fn().mockResolvedValue([callA, callB]),
      listCallTranscripts: vi.fn().mockResolvedValue([]),
      updateCallSessionStatus: vi.fn().mockResolvedValue(callA),
      createIncidentFromCallDraft: vi.fn().mockResolvedValue({ incident: { id: 'created-incident' } }),
      getCallTranscriptText: vi.fn().mockResolvedValue({ transcript: 'caller: May sunog sa palengke.' }),
      summarizeCallTranscriptV2: vi.fn().mockResolvedValue({ summary: { description: 'Fire reported at the market.' } }),
      addCallTranscriptLine: vi.fn().mockResolvedValue({}),
    };
    Object.assign(window.api, api);
    context = {
      activeSession: { id: callA.id, room: callA.room, receiverUserId: actor },
      voice: {
        connect: vi.fn().mockResolvedValue(true), disconnect: vi.fn(),
        connected: true, connecting: false, reconnecting: false, participants: 1,
        error: null, isMuted: false, remoteAudioTrack: { id: 'remote-audio' }, localAudioTrack: null,
        audioInputs: [], audioOutputs: [], selectedInput: '', selectedOutput: '', volume: 1,
        toggleMute: vi.fn(), setInputDevice: vi.fn(), setOutputDevice: vi.fn(), refreshDevices: vi.fn(), changeVolume: vi.fn(),
      },
      recorder: { room: callA.room, recording: false, recordingUrl: null, recordingSize: 0, error: null },
      joinSession: vi.fn().mockResolvedValue(true), endSession: vi.fn().mockResolvedValue(undefined), disconnectSession: vi.fn(),
      sessionError: null, clearSessionError: vi.fn(),
    };
    mocks.useCallSession.mockReturnValue(context);
  });

  afterEach(cleanup);

  it('creates a linked incident from dispatcher notes without requiring transcription or AI', async () => {
    renderCalls();
    await screen.findByRole('textbox', { name: 'Incident notes' });
    fillIntake();
    const create = screen.getByRole('button', { name: 'Create incident' });
    await waitFor(() => expect(create).toBeEnabled());
    fireEvent.click(create);

    await screen.findByText('Incident destination created-incident');
    expect(api.createIncidentFromCallDraft).toHaveBeenCalledWith({
      callSessionId: callA.id,
      summary: { description: 'May sunog sa palengke. Two people need assistance.' },
      reporter_name: 'Caller A', reporter_phone: '09170000001', reporter_age: 29,
      incident_latitude: 14.1124, incident_longitude: 122.955, location_address: 'Daet market',
    });
    expect(api.summarizeCallTranscriptV2).not.toHaveBeenCalled();
    expect(api.getCallTranscriptText).not.toHaveBeenCalled();
    expect(mocks.transcriber).not.toHaveBeenCalled();
    expect(context.voice.disconnect).not.toHaveBeenCalled();
  });

  it('keeps each caller’s notes, age and confirmed coordinates in that caller’s draft', async () => {
    renderCalls();
    await screen.findByRole('textbox', { name: 'Incident notes' });
    fillIntake('Caller A reports a boat in trouble.');
    await selectCaller('Caller B');
    expect(screen.getByRole('textbox', { name: 'Incident notes' })).toHaveValue('');
    expect(screen.getByRole('spinbutton', { name: 'Caller age' })).toHaveValue(null);
    expect(screen.getByRole('spinbutton', { name: 'Incident latitude' })).toHaveValue(null);
    expect(screen.getByRole('spinbutton', { name: 'Incident longitude' })).toHaveValue(null);
    fireEvent.change(screen.getByRole('textbox', { name: 'Incident notes' }), { target: { value: 'Caller B reports a road crash.' } });

    await selectCaller('Caller A');
    expect(screen.getByRole('textbox', { name: 'Incident notes' })).toHaveValue('Caller A reports a boat in trouble.');
    expect(screen.getByRole('spinbutton', { name: 'Caller age' })).toHaveValue(29);
    expect(screen.getByRole('spinbutton', { name: 'Incident latitude' })).toHaveValue(14.1124);
    expect(screen.getByRole('spinbutton', { name: 'Incident longitude' })).toHaveValue(122.955);
    expect(context.voice.disconnect).not.toHaveBeenCalled();
    expect(context.disconnectSession).not.toHaveBeenCalled();
  });

  it('keeps experimental transcription off even with an active caller audio track', async () => {
    renderCalls();
    const toggle = await screen.findByRole('checkbox', { name: 'Enable experimental transcription (optional)' });
    expect(toggle).not.toBeChecked();
    expect(screen.getByText(/You can speak in Tagalog or Bicol and type notes/)).toBeInTheDocument();
    expect(mocks.transcriber).not.toHaveBeenCalled();
  });

  it('waits for the server claim before joining voice and uses the server actor identity', async () => {
    const claim = deferred<typeof callA>();
    api.listCallSessions.mockResolvedValue([{ ...callA, status: 'ringing', receiver_user_id: null }]);
    api.updateCallSessionStatus.mockReturnValue(claim.promise);
    context.activeSession = null;
    renderCalls();
    const answer = await screen.findByRole('button', { name: 'Answer' });
    await waitFor(() => expect(answer).toBeEnabled());
    fireEvent.click(answer);

    await waitFor(() => expect(api.updateCallSessionStatus).toHaveBeenCalledWith({ sessionId: callA.id, status: 'active' }));
    expect(context.joinSession).not.toHaveBeenCalled();
    await act(async () => claim.resolve({ ...callA, receiver_user_id: 'server-resolved-dispatcher' }));
    await waitFor(() => expect(context.joinSession).toHaveBeenCalledWith({
      id: callA.id, room: callA.room, receiverUserId: 'server-resolved-dispatcher', callerLabel: 'Caller A',
    }));
    expect(context.voice.connect).not.toHaveBeenCalled();
  });

  it('keeps audio connected when Open incident unmounts the Calls page', async () => {
    api.listCallSessions.mockResolvedValue([{ ...callA, incident_id: 'linked-incident' }]);
    renderCalls();
    fireEvent.click(await screen.findByRole('button', { name: 'Open incident' }));
    await screen.findByText('Incident destination linked-incident');
    expect(context.voice.disconnect).not.toHaveBeenCalled();
    expect(context.disconnectSession).not.toHaveBeenCalled();
    expect(context.endSession).not.toHaveBeenCalled();
    expect(api.updateCallSessionStatus).not.toHaveBeenCalled();
  });

  it('does not join audio when another dispatcher wins the server claim', async () => {
    api.listCallSessions.mockResolvedValue([{ ...callA, status: 'ringing', receiver_user_id: null }]);
    api.updateCallSessionStatus.mockRejectedValue(new Error('Call state changed by another dispatcher. Refresh and retry.'));
    context.activeSession = null;
    renderCalls();
    const answer = await screen.findByRole('button', { name: 'Answer' });
    await waitFor(() => expect(answer).toBeEnabled());
    fireEvent.click(answer);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Call state changed by another dispatcher'));
    expect(context.joinSession).not.toHaveBeenCalled();
    expect(context.voice.connect).not.toHaveBeenCalled();
  });

  it('keeps unknown intake values blank and blocks creation instead of inventing an age or location', async () => {
    renderCalls();
    const notes = await screen.findByRole('textbox', { name: 'Incident notes' });
    fireEvent.change(notes, { target: { value: 'The caller reports a fire near the market.' } });
    const create = screen.getByRole('button', { name: 'Create incident' });
    await waitFor(() => expect(create).toBeEnabled());
    fireEvent.click(create);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('actual age'));
    expect(screen.getByRole('spinbutton', { name: 'Caller age' })).toHaveValue(null);
    expect(api.createIncidentFromCallDraft).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('spinbutton', { name: 'Caller age' }), { target: { value: '29' } });
    fireEvent.click(create);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Confirm the emergency’s map coordinates'));
    expect(screen.getByRole('spinbutton', { name: 'Incident latitude' })).toHaveValue(null);
    expect(screen.getByRole('spinbutton', { name: 'Incident longitude' })).toHaveValue(null);
    expect(api.createIncidentFromCallDraft).not.toHaveBeenCalled();
  });

  it('attaches a late AI summary to its original caller after the dispatcher selects another call', async () => {
    const summary = deferred<{ summary: { description: string } }>();
    api.listCallTranscripts.mockResolvedValue([{ id: 1, session_id: callA.id, speaker: 'caller', text: 'May sunog sa palengke.' }]);
    api.summarizeCallTranscriptV2.mockReturnValue(summary.promise);
    renderCalls();
    const draft = await screen.findByRole('button', { name: 'Draft from transcript (optional)' });
    await waitFor(() => expect(draft).toBeEnabled());
    fireEvent.click(draft);
    await waitFor(() => expect(api.summarizeCallTranscriptV2).toHaveBeenCalled());

    await selectCaller('Caller B');
    await act(async () => summary.resolve({ summary: { description: 'Caller A reported a fire at the market.' } }));
    expect(screen.getByRole('textbox', { name: 'Incident notes' })).toHaveValue('');
    expect(screen.queryByText('AI draft added. Check and edit the notes before creating the incident.')).not.toBeInTheDocument();
    await selectCaller('Caller A');
    expect(screen.getByRole('textbox', { name: 'Incident notes' })).toHaveValue('Caller A reported a fire at the market.');
  });
});
