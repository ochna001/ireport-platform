import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { SyncStatus } from '../../main/sync';

export default function SyncIndicator() {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [error, setError] = useState('');
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const next = await window.api.getSyncStatus();
        if (active) { setStatus(next); setError(''); }
      } catch { if (active) setError('Connection status unavailable'); }
    };
    void refresh();
    const unsubscribe = window.api.onSyncStatus?.(next => { if (active) setStatus(next); });
    const timer = window.setInterval(() => void refresh(), 30000);
    return () => { active = false; window.clearInterval(timer); unsubscribe?.(); };
  }, []);
  const retry = async () => {
    if (retrying) return;
    setRetrying(true); setError('');
    try {
      const result = await window.api.syncNow();
      setStatus(await window.api.getSyncStatus());
      if (!result.success) setError('Sync was not confirmed. Click to retry.');
    } catch { setError('Sync was not confirmed. Click to retry.'); }
    finally { setRetrying(false); }
  };
  const syncing = Boolean(status?.syncing || retrying);
  const syncLabel = !status ? 'Checking sync' : status.connected ? 'Synced' : 'Sync issue';
  const liveUpdatesUnavailable = status?.realtime === 'unavailable';
  const realtimeLabel = liveUpdatesUnavailable ? ' · live updates unavailable' : '';
  const queueLabel = status?.pending ? ` · ${status.pending} queued` : '';
  const label = `${error || (syncing ? 'Syncing…' : syncLabel + realtimeLabel)}${queueLabel}`;
  const lastSyncLabel = status?.lastSync ? `Last sync: ${new Date(status.lastSync).toLocaleString()}.` : '';
  const help = [`${label}.`, status?.syncFailure, lastSyncLabel, 'Click to retry sync.'].filter(Boolean).join(' ');
  return <div className="min-w-0 max-w-[240px]">
    <button type="button" onClick={() => void retry()} disabled={syncing}
      title={help} aria-description={status?.syncFailure ?? undefined}
      aria-label={`${label}. Retry sync`} className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-lg px-2 text-xs text-fg-muted hover:bg-surface-subtle disabled:opacity-60">
      <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${!error && status?.connected && !liveUpdatesUnavailable ? 'bg-emerald-500' : 'bg-amber-500'}`} />
      <span role={error ? 'alert' : 'status'} className="truncate">{label}</span>
      <RefreshCw size={12} aria-hidden="true" className={syncing ? 'animate-spin shrink-0' : 'shrink-0'} />
    </button>
  </div>;
}
