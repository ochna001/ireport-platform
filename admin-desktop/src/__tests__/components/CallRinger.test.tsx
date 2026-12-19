import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CallRinger from '../../renderer/components/CallRinger';

const contexts: MockAudioContext[] = [];
let initialState: AudioContextState = 'running';
class MockAudioContext {
  state: AudioContextState = initialState;
  destination = {};
  onstatechange: (() => void) | null = null;
  gain = { gain: { value: 0, setValueCurveAtTime: vi.fn(), cancelScheduledValues: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() };
  oscillators: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
  get currentTime() { return Date.now() / 1000; }
  createGain = vi.fn(() => this.gain);
  createOscillator = vi.fn(() => {
    const oscillator = { type: 'sine', frequency: { value: 0 }, connect: vi.fn(), start: vi.fn(), stop: vi.fn(), disconnect: vi.fn() };
    this.oscillators.push(oscillator);
    return oscillator;
  });
  resume = vi.fn(async () => {});
  close = vi.fn(async () => { this.state = 'closed'; });
  constructor() { contexts.push(this); }
}
const ringer = (active: boolean, muted = false, onUnmute = vi.fn()) => <MemoryRouter><CallRinger active={active} muted={muted} onUnmute={onUnmute} /></MemoryRouter>;

describe('incoming call ringer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    contexts.length = 0;
    initialState = 'running';
    vi.stubGlobal('AudioContext', MockAudioContext);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('continues scheduling short ringing bursts after two minutes while calls are waiting', () => {
    render(ringer(true));
    const ctx = contexts[0];
    expect(ctx.gain.gain.setValueCurveAtTime).toHaveBeenCalledTimes(2);
    act(() => { vi.advanceTimersByTime(125000); });
    expect(ctx.gain.gain.setValueCurveAtTime.mock.calls.length).toBeGreaterThan(90);
    const calls = ctx.gain.gain.setValueCurveAtTime.mock.calls;
    expect(calls[calls.length - 1]?.[1]).toBeGreaterThan(120);
    expect(ctx.close).not.toHaveBeenCalled();
  });

  it('stops the queue alert and clears scheduled audio as soon as no calls are waiting', () => {
    const view = render(ringer(true));
    const ctx = contexts[0];
    view.rerender(ringer(false));
    const count = ctx.gain.gain.setValueCurveAtTime.mock.calls.length;
    act(() => { vi.advanceTimersByTime(10000); });
    expect(ctx.gain.gain.setValueCurveAtTime).toHaveBeenCalledTimes(count);
    expect(ctx.gain.gain.cancelScheduledValues).toHaveBeenCalledWith(0);
    expect(ctx.close).toHaveBeenCalledTimes(1);
    expect(ctx.oscillators.every((oscillator) => oscillator.stop.mock.calls.length === 1)).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('releases the old audio session on mute and starts a fresh alert on unmute', () => {
    const view = render(ringer(true));
    const first = contexts[0];
    view.rerender(ringer(true, true));
    expect(first.close).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Enable sound' })).toBeVisible();
    view.rerender(ringer(true));
    expect(contexts).toHaveLength(2);
    expect(contexts[1].gain.gain.setValueCurveAtTime).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'Enable sound' })).toBeNull();
  });

  it('retries blocked audio directly without toggling an already unmuted setting', async () => {
    initialState = 'suspended';
    const onUnmute = vi.fn();
    render(ringer(true, false, onUnmute));
    await act(async () => {});
    const ctx = contexts[0];
    ctx.resume.mockImplementation(async () => { ctx.state = 'running'; });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enable sound' })); });
    expect(onUnmute).not.toHaveBeenCalled();
    expect(contexts).toHaveLength(1);
    expect(ctx.oscillators).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Enable sound' })).toBeNull();
  });

  it('lets a user gesture resume audio even while automatic resume is still pending', async () => {
    initialState = 'suspended';
    let finishAutomaticResume!: () => void;
    class PendingContext extends MockAudioContext {
      constructor() {
        super();
        this.resume.mockImplementationOnce(() => new Promise<void>((resolve) => { finishAutomaticResume = resolve; }));
      }
    }
    vi.stubGlobal('AudioContext', PendingContext);
    const onUnmute = vi.fn();
    render(ringer(true, false, onUnmute));
    const ctx = contexts[0];
    ctx.resume.mockImplementation(async () => { ctx.state = 'running'; finishAutomaticResume(); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enable sound' })); });
    expect(ctx.oscillators).toHaveLength(2);
    expect(onUnmute).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Enable sound' })).toBeNull();
  });

  it('only asks the parent to unmute when the queue alert is actually muted', () => {
    const onUnmute = vi.fn();
    render(ringer(true, true, onUnmute));
    fireEvent.click(screen.getByRole('button', { name: 'Enable sound' }));
    expect(onUnmute).toHaveBeenCalledTimes(1);
    expect(contexts).toHaveLength(0);
  });

  it('does not start a late oscillator after unmount during audio permission wait', async () => {
    initialState = 'suspended';
    let finish!: () => void;
    class PendingContext extends MockAudioContext {
      constructor() {
        super();
        this.resume.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
      }
    }
    vi.stubGlobal('AudioContext', PendingContext);
    const view = render(ringer(true));
    const ctx = contexts[0];
    view.unmount();
    await act(async () => { finish(); });
    expect(ctx.close).toHaveBeenCalled();
    expect(ctx.createOscillator).not.toHaveBeenCalled();
    expect(ctx.gain.gain.setValueCurveAtTime).not.toHaveBeenCalled();
  });
});
