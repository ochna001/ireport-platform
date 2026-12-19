import { AlertTriangle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

type Queue = Awaited<ReturnType<typeof window.api.getIncomingStationBackupRequests>>;

export default function IncomingStationBackup({ stationName }: { stationName?: string }) {
  const [queue, setQueue] = useState<Queue | null>(null);

  useEffect(() => {
    if (!window.api.getIncomingStationBackupRequests) return;
    let active = true;
    let revision = 0;
    const refresh = async () => {
      const request = ++revision;
      try {
        const next = await window.api.getIncomingStationBackupRequests();
        if (active && request === revision) setQueue(next);
      } catch {
        // Keep the last confirmed queue and retry on the next refresh.
      }
    };
    void refresh();
    const unsubscribe = window.api.onNewNotification?.(refresh);
    const timer = window.setInterval(refresh, 15_000);
    window.addEventListener('backup-requests-changed', refresh);
    return () => {
      active = false;
      unsubscribe?.();
      window.clearInterval(timer);
      window.removeEventListener('backup-requests-changed', refresh);
    };
  }, []);

  if (!queue?.total) return null;
  return (
    <aside aria-label="Incoming backup requests" className="mx-6 mt-4 rounded-xl border border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
      <h2 className="flex items-center gap-2 font-semibold"><AlertTriangle size={18} aria-hidden="true" />
        Backup requested for {stationName || 'your station'}
      </h2>
      <p className="mt-1">{queue.total} {queue.total === 1 ? 'request needs' : 'requests need'} a decision from your station.</p>
      <ul className="mt-2 max-h-36 overflow-y-auto">
        {queue.items.map(item => <li key={item.id}>
          <Link to={`/incidents/${item.incidentId}?tab=backups`} className="inline-flex min-h-9 items-center font-semibold underline underline-offset-2">
            {item.reference || 'Review incident'}{item.requestingStation && ` · From ${item.requestingStation}`}
          </Link>
        </li>)}
      </ul>
      {queue.total > queue.items.length && <p className="mt-1 text-xs">Showing the {queue.items.length} oldest requests.</p>}
    </aside>
  );
}
