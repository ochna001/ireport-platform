import { useEffect, useState } from 'react';
import type { IncidentArrivalEta as ArrivalEta } from '../../shared/incidentArrivalEta';

export default function IncidentArrivalEta({ incidentId }: { incidentId: string }) {
  const [eta, setEta] = useState<ArrivalEta | null>(null);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (!window.api.getIncidentArrivalEta) return;
    let active = true;
    let busy = false;
    const refresh = async () => {
      setNow(Date.now());
      if (busy) return;
      busy = true;
      try {
        const next = await window.api.getIncidentArrivalEta(incidentId);
        if (active) setEta(next);
      } catch {
        // The last successful estimate still expires if refreshes fail.
      } finally {
        busy = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 10_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [incidentId]);

  if (!eta) return null;
  if (eta.state === 'arrived') {
    return <div><dt className="text-xs text-slate-500 dark:text-slate-400">Arrival</dt>
      <dd className="mt-1 font-medium text-slate-900 dark:text-white">Team arrived{eta.arrived_at && ` · ${new Date(eta.arrived_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`}</dd></div>;
  }
  const ageSeconds = Math.max(0, (now - Date.parse(eta.updated_at)) / 1000);
  const fresh = Number.isFinite(ageSeconds) && ageSeconds < 90 && eta.duration_seconds != null;
  const minutes = fresh ? Math.max(1, Math.ceil(((eta.duration_seconds ?? 0) - ageSeconds) / 60)) : null;

  return <div>
    <dt className="text-xs text-slate-500 dark:text-slate-400">Estimated arrival</dt>
    <dd className="mt-1 font-medium text-slate-900 dark:text-white">{minutes == null ? 'ETA unavailable' : `About ${minutes} min`}</dd>
    {eta.duration_seconds != null && Number.isFinite(ageSeconds) && <dd className="text-xs text-slate-500 dark:text-slate-400">
      {ageSeconds < 60 ? 'Updated less than a minute ago' : `Updated ${Math.floor(ageSeconds / 60)} min ago`}
    </dd>}
  </div>;
}
