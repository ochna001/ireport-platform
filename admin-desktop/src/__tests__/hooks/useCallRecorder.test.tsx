import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCallRecorder } from '../../renderer/hooks/useCallRecorder';

let recorders: Recorder[];
let graphs: Graph[];
class Recorder {
  static isTypeSupported() { return true; }
  state = 'inactive';
  ondataavailable?: (event: { data: Blob }) => void;
  onstop?: () => void;
  onerror?: () => void;
  constructor() { recorders.push(this); }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; }
  finish() { this.ondataavailable?.({ data: new Blob(['call audio']) }); this.onstop?.(); }
}
class Stream {
  constructor(public tracks: any[]) {}
}
class Graph {
  sources: { track: any; connected: boolean; connect: () => void; disconnect: () => void }[] = [];
  constructor() { graphs.push(this); }
  createMediaStreamDestination() { return { stream: new Stream([]), disconnect: vi.fn() }; }
  createMediaStreamSource(stream: Stream) {
    const source = { track: stream.tracks[0], connected: false, connect: () => { source.connected = true; }, disconnect: () => { source.connected = false; } };
    this.sources.push(source);
    return source;
  }
  close = vi.fn().mockResolvedValue(undefined);
}

beforeEach(() => {
  recorders = [];
  graphs = [];
  localStorage.clear();
  vi.stubGlobal('MediaRecorder', Recorder);
  vi.stubGlobal('MediaStream', Stream);
  vi.stubGlobal('AudioContext', Graph);
  URL.createObjectURL = vi.fn(() => 'blob:call-a');
  URL.revokeObjectURL = vi.fn();
});

describe('both sides of a call recording', () => {
  it('adds the caller when their track arrives after the dispatcher mic without restarting', () => {
    const local = { id: 'dispatcher' } as MediaStreamTrack;
    const remote = { id: 'caller' } as MediaStreamTrack;
    const { rerender } = renderHook(({ remoteTrack }) => useCallRecorder({ room: 'a', active: true, localTrack: local, remoteTrack }), { initialProps: { remoteTrack: null as MediaStreamTrack | null } });
    rerender({ remoteTrack: remote });
    expect(recorders).toHaveLength(1);
    expect(graphs[0].sources.filter(source => source.connected).map(source => source.track.id).sort()).toEqual(['caller', 'dispatcher']);
  });

  it('finishes the previous room before starting another and keeps its playback separate', () => {
    const local = { id: 'dispatcher' } as MediaStreamTrack;
    const { result, rerender } = renderHook(({ room }) => useCallRecorder({ room, active: true, localTrack: local, remoteTrack: null }), { initialProps: { room: 'a' } });
    rerender({ room: 'b' });
    expect(recorders).toHaveLength(1);
    expect(recorders[0].state).toBe('inactive');
    act(() => recorders[0].finish());
    expect(recorders).toHaveLength(2);
    expect(result.current.recordingUrl).toBeNull();
    expect(result.current.recording).toBe(true);
    expect(graphs[0].close).toHaveBeenCalledTimes(1);
    expect(graphs[1].close).not.toHaveBeenCalled();
  });
});
