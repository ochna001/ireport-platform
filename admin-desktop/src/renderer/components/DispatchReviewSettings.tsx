import { useEffect, useState } from 'react';
import type { DispatchReviewSettings as Policy } from '../../shared/incidentIntake';

export default function DispatchReviewSettings({ actorId, stations }: { actorId?: string; stations: { id: number; name: string; intake_enabled?: boolean }[] }) {
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!actorId || !window.api.getDispatchReviewSettings) return;
    let active = true;
    window.api.getDispatchReviewSettings(actorId).then(value => { if (active) setPolicy(value); }).catch(() => { if (active) { setFailed(true); setMessage('Could not load dispatch review settings.'); } });
    return () => { active = false; };
  }, [actorId]);
  const save = async () => {
    if (!actorId || !policy || busy) return;
    setBusy(true); setMessage(''); setFailed(false);
    try { setPolicy(await window.api.saveDispatchReviewSettings({ ...policy, actorId })); setMessage('Review settings saved.'); window.dispatchEvent(new Event('dispatch-review-changed')); }
    catch (error: any) { setFailed(true); setMessage(error?.message || 'Could not save review settings.'); }
    finally { setBusy(false); }
  };
  return <section aria-label="Dispatch review settings" className="mb-5 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
    <h2 className="font-semibold text-slate-900 dark:text-white">Dispatch review settings</h2>
    <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Clear reports go to the nearest eligible agency desk within its configured coverage. Unclear reports go to the general review desk below.</p>
    {policy && <div className="mt-4 flex flex-wrap items-end gap-4">
      <label className="flex min-w-64 flex-1 flex-col gap-1 text-sm dark:text-slate-100">General review desk
        <select value={policy.general_station_id ?? ''} onChange={e => setPolicy({ ...policy, general_station_id: e.target.value ? Number(e.target.value) : null })} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-600 dark:bg-slate-900">
          <option value="">Admin</option>{stations.filter(s => s.intake_enabled !== false || s.id === policy.general_station_id).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      <button onClick={() => void save()} disabled={busy} className="min-h-11 rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Save review settings'}</button>
    </div>}
    <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">Routing sets responsibility immediately. Highest-urgency reports go to Chief supervision; staff can work directly without an acceptance step. Unavailable Chiefs or reviewing stations are referred to Admin.</p>
    {message && <p role={failed ? 'alert' : 'status'} className={`mt-2 text-sm ${failed ? 'text-red-700 dark:text-red-300' : 'text-green-700 dark:text-green-300'}`}>{message}</p>}
  </section>;
}
