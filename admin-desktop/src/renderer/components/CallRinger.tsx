import { useEffect, useRef, useState } from 'react';
import { ArrowRight, PhoneIncoming, Volume2, VolumeX } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

interface Props {
  active: boolean;
  muted: boolean;
  onUnmute: () => void;
}

export default function CallRinger({ active, muted, onUnmute }: Props) {
  const navigate = useNavigate();
  const retryRef = useRef<() => Promise<void>>(async () => {});
  const [playing, setPlaying] = useState(false);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (!active || muted) {
      setBlocked(false);
      setPlaying(false);
      return;
    }

    let cancelled = false;
    let ctx: AudioContext | null = null;
    let osc1: OscillatorNode | null = null;
    let osc2: OscillatorNode | null = null;
    let gain: GainNode | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let starting = false;
    let started = false;
    let nextCycleAt = 0;

    const scheduleCycle = () => {
      if (cancelled || !ctx || ctx.state !== 'running' || !gain) return;
      const base = Math.max(ctx.currentTime + 0.03, nextCycleAt);
      gain.gain.setValueCurveAtTime(new Float32Array([0, 0.10, 0.10, 0]), base, 0.5);
      gain.gain.setValueCurveAtTime(new Float32Array([0, 0.10, 0.10, 0]), base + 0.75, 0.5);
      nextCycleAt = base + 2.5;
    };

    const start = async () => {
      if (cancelled || starting) return;
      starting = true;
      try {
        if (!ctx || ctx.state === 'closed') ctx = new AudioContext();
        if (ctx.state !== 'running') {
          setBlocked(true);
          setPlaying(false);
          // Retried directly from Enable sound, so resume keeps the user gesture.
          await ctx.resume();
        }
        if (cancelled) return;
        if (ctx.state !== 'running') {
          setBlocked(true);
          setPlaying(false);
          return;
        }
        if (started) {
          setBlocked(false);
          setPlaying(true);
          return;
        }

        gain = ctx.createGain();
        gain.gain.value = 0;
        gain.connect(ctx.destination);

        osc1 = ctx.createOscillator();
        osc1.type = 'sine';
        osc1.frequency.value = 880;
        osc1.connect(gain);

        osc2 = ctx.createOscillator();
        osc2.type = 'sine';
        osc2.frequency.value = 1100;
        osc2.connect(gain);

        scheduleCycle();
        osc1.start();
        osc2.start();
        // Keep only the next short burst scheduled; a waiting queue has no time limit.
        timer = setInterval(scheduleCycle, 2500);
        started = true;
        ctx.onstatechange = () => {
          if (cancelled || !ctx) return;
          setPlaying(ctx.state === 'running');
          setBlocked(ctx.state !== 'running');
        };
        setBlocked(false);
        setPlaying(true);
      } catch {
        if (!cancelled) {
          setBlocked(true);
          setPlaying(false);
        }
      } finally {
        starting = false;
      }
    };

    retryRef.current = async () => {
      // A browser may leave the automatic resume pending until a user gesture.
      // Resume here even when that first start is still awaiting permission.
      if (ctx && ctx.state !== 'running') {
        try { await ctx.resume(); } catch {}
      }
      await start();
    };
    void start();

    return () => {
      cancelled = true;
      retryRef.current = async () => {};
      if (timer) clearInterval(timer);
      try { gain?.gain.cancelScheduledValues(0); if (gain) gain.gain.value = 0; } catch {}
      try { osc1?.stop(); osc1?.disconnect(); } catch {}
      try { osc2?.stop(); osc2?.disconnect(); } catch {}
      try { gain?.disconnect(); } catch {}
      if (ctx) ctx.onstatechange = null;
      try { void ctx?.close().catch(() => {}); } catch {}
    };
  }, [active, muted]);

  if (!active) return null;

  const audioUnavailable = blocked || !playing || muted;

  return (
    <section
      role="alert"
      aria-live="assertive"
      className="sticky top-0 z-50 flex min-h-16 items-center justify-between gap-4 border-b border-red-800 bg-red-700 px-5 py-3 text-white shadow-lg"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/15">
          <PhoneIncoming className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="font-semibold">Incoming emergency call</p>
          <p className="text-sm text-red-100">
            Open the call queue to review caller details and respond.
            {audioUnavailable ? ' Audio alert is unavailable.' : ''}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {audioUnavailable && (
          <button
            type="button"
            onClick={() => {
              if (muted) onUnmute();
              else void retryRef.current();
            }}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-white/35 px-3 py-2 text-sm font-medium hover:bg-white/10"
          >
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            Enable sound
          </button>
        )}
        <button
          type="button"
          onClick={() => navigate('/calls')}
          className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-white px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50"
        >
          Open calls
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </section>
  );
}
