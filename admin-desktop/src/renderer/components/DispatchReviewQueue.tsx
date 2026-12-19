import { formatAdminLabel } from '../utils/sessionScope';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { DispatchReviewQueue as Queue } from '../../shared/incidentIntake';

export default function DispatchReviewQueue({ actorId }: { actorId?: string }) {
  const [queue, setQueue] = useState<Queue | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!actorId || !window.api.getDispatchReviewQueue) return;
    let active = true; let busy = false;
    const load = async () => {
      if (busy) return;
      busy = true;
      try { const result = await window.api.getDispatchReviewQueue(actorId); if (active) { setQueue(result); setError(false); } }
      catch { if (active) setError(true); }
      finally { busy = false; }
    };
    void load(); const timer = window.setInterval(() => void load(), 30000);
    window.addEventListener('dispatch-review-changed', load);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('dispatch-review-changed', load); };
  }, [actorId]);
  if (error) return <p role="status" className="mx-6 mt-3 text-sm text-amber-800 dark:text-amber-200">Review queue could not refresh. Check Pending incidents; retrying automatically.</p>;
  if (!queue?.total) return null;
  return <aside aria-label="Reports ready for review" className={`mx-6 mt-4 rounded-xl border px-4 py-3 text-sm ${queue.overdue ? 'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100' : 'border-blue-200 bg-blue-50 text-blue-950 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-100'}`}>
    <details>
      <summary className="cursor-pointer font-semibold">{queue.total} report{queue.total === 1 ? '' : 's'} ready for review</summary>
      <ul className="mt-2 space-y-2">{queue.items.map(item => <li key={item.id}>
        <Link to={`/incidents/${item.id}?tab=management`} className="inline-flex min-h-9 items-center gap-2 underline underline-offset-2">{item.reference || 'Report'} · {formatAdminLabel(item.desk || 'Admin')}</Link>
      </li>)}</ul>
      <p className="mt-2 text-xs">Showing the oldest {queue.items.length}. Routing establishes responsibility immediately. Open a report to review its details and assign responders.</p>
    </details>
  </aside>;
}
