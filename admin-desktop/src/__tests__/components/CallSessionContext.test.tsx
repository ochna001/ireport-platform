import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CallSessionProvider, useCallSession } from '../../renderer/contexts/CallSessionContext';

const test = vi.hoisted(() => ({ voice: { connect: vi.fn(), disconnect: vi.fn(), connected: false, remoteAudioTrack: null, localAudioTrack: null }, recorder: { recording: false, recordingUrl: null, stop: vi.fn() } }));
vi.mock('../../renderer/hooks/useLiveKitRoom', () => ({ useLiveKitRoom: () => test.voice }));
vi.mock('../../renderer/hooks/useCallRecorder', () => ({ useCallRecorder: () => test.recorder }));

let context: ReturnType<typeof useCallSession>;
function Consumer({ page }: { page: string }) { context = useCallSession(); return <p>{page}: {context.activeSession?.id || 'no call'}</p>; }
const session = { id: 'a', room: 'room-a', receiverUserId: 'dispatcher-1' };

beforeEach(() => {
  test.voice.connect.mockResolvedValue(true);
  (window.api as any).listCallSessions = vi.fn().mockResolvedValue([]);
  (window.api as any).updateCallSessionStatus = vi.fn().mockResolvedValue({});
});

describe('persistent dispatcher call', () => {
  it('keeps the current voice room when a routed child is replaced', async () => {
    const { rerender } = render(<CallSessionProvider><Consumer key="calls" page="Calls" /></CallSessionProvider>);
    await act(async () => { expect(await context.joinSession(session)).toBe(true); });
    rerender(<CallSessionProvider><Consumer key="incident" page="Incident" /></CallSessionProvider>);
    expect(screen.getByText('Incident: a')).toBeTruthy();
    expect(test.voice.connect).toHaveBeenCalledTimes(1);
    expect(test.voice.disconnect).not.toHaveBeenCalled();
    expect(context.recorder.room).toBe('room-a');
  });

  it('refuses to replace an active caller with a second caller', async () => {
    render(<CallSessionProvider><Consumer page="Calls" /></CallSessionProvider>);
    await act(async () => { await context.joinSession(session); });
    await act(async () => { expect(await context.joinSession({ id: 'b', room: 'room-b' })).toBe(false); });
    expect(context.activeSession?.id).toBe('a');
    expect(test.voice.connect).toHaveBeenCalledTimes(1);
    expect(context.sessionError).toContain('Finish the current call');
  });

  it('stops media immediately while the server end request is still pending', async () => {
    (window.api as any).updateCallSessionStatus.mockReturnValue(new Promise(() => undefined));
    render(<CallSessionProvider><Consumer page="Calls" /></CallSessionProvider>);
    await act(async () => { await context.joinSession(session); });
    act(() => { void context.endSession(); });
    expect(test.voice.disconnect).toHaveBeenCalledTimes(1);
    expect(context.activeSession).toBeNull();
    expect(window.api.updateCallSessionStatus).toHaveBeenCalledWith({ sessionId: 'a', status: 'ended', receiverUserId: 'dispatcher-1' });
    expect(context.recorder.room).toBe('room-a');
  });

  it('disconnects when the caller has ended, even outside the Calls page', async () => {
    (window.api as any).listCallSessions.mockResolvedValue([{ id: 'a', status: 'ended' }]);
    render(<CallSessionProvider><Consumer page="Incident" /></CallSessionProvider>);
    await act(async () => { await context.joinSession(session); });
    await waitFor(() => expect(context.activeSession).toBeNull());
    expect(test.voice.disconnect).toHaveBeenCalledTimes(1);
  });
});
