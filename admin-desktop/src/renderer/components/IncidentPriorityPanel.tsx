import { useEffect, useState } from 'react';
import type { IncidentPriority, PriorityDecisionInput } from '../../shared/incidentIntake';
import { getAssessmentUrgency } from '../../shared/assessmentPresentation';

export default function IncidentPriorityPanel({ incidentId, actorId, disabled, onChanged }: {
  incidentId: string; actorId?: string; disabled: boolean; onChanged: () => void;
}) {
  const [data, setData] = useState<IncidentPriority | null>(null);
  const [selection, setSelection] = useState<PriorityDecisionInput['priority']>('use_ai');
  const [reason, setReason] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [reload, setReload] = useState(0);
  const alertChief = selection === 'immediate_review';
  const reviewSelection = alertChief ? 'urgent_review' : selection;
  useEffect(() => {
    let active = true;
    if (!actorId) return;
    const load = async () => {
      try {
        const next = await window.api.getIncidentPriority({ incidentId, actorId });
        if (active) { setData(next); setError(''); }
      } catch { if (active) setError('Could not load priority. Reconnect and retry.'); }
    };
    void load();
    const timer = window.setInterval(() => void load(), 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, [incidentId, actorId, reload]);
  const save = async () => {
    if (!data || !actorId || busy || reason.trim().length < 5) return;
    setBusy(true); setError('');
    try {
      const next = await window.api.setIncidentPriority({ incidentId, actorId, expectedRevision: revision,
        priority: selection, reason: reason.trim() });
      setData(next); setEditing(false); setReason('');
      window.dispatchEvent(new Event('chief-review-changed')); onChanged();
    } catch (failure: any) { setError(failure?.message || 'Could not save priority. Refresh and review the latest decision.'); }
    finally { setBusy(false); }
  };
  return <section aria-label="Response priority" className="border-t border-slate-200 pt-4 dark:border-slate-700">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h3 className="font-semibold text-slate-950 dark:text-white">Response priority</h3>
        <p className="mt-1 text-sm font-medium text-slate-700 dark:text-slate-200">
          {data ? (disabled && data.effective_priority === 'undetermined' ? 'No priority recorded' : getAssessmentUrgency(data.effective_priority).label) : error ? 'Unavailable' : 'Loading…'}
          {data?.effective_priority === 'immediate_review' && ' · Chief review'}
        </p>
      </div>
      {disabled ? <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 dark:bg-slate-700 dark:text-slate-200">Read only</span>
        : !editing && <button type="button" disabled={!data} onClick={() => { setSelection(data?.selection === 'undetermined' ? 'use_ai' : data?.selection || 'use_ai'); setRevision(data?.revision || 0); setEditing(true); }} className="min-h-10 rounded-lg border border-slate-300 px-3 text-sm font-semibold disabled:opacity-50 dark:border-slate-600 dark:text-slate-100">Set priority</button>}
    </div>
    {data?.source === 'staff' && <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Staff decision by {data.actor_name || 'station staff'}{data.reason && ' · ' + data.reason}</p>}
    {data?.source === 'ai' && data.effective_priority !== 'undetermined' && <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">Agent K suggestion</p>}
    {!disabled && data?.effective_priority === 'undetermined' && <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Review the report and set a response priority.</p>}
    {!disabled && editing && <div className="mt-4 space-y-3">
      <div>
        <label className="block text-sm font-medium dark:text-slate-200">Priority<select disabled={busy || disabled} value={reviewSelection} onChange={event => setSelection(event.target.value as PriorityDecisionInput['priority'])} className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-600 dark:bg-slate-800">
          <option value="use_ai">Use Agent K suggestion</option>
          {(['urgent_review', 'review_needed', 'routine_review'] as const).map(priority => (
            <option value={priority} key={priority}>{getAssessmentUrgency(priority).label}</option>
          ))}
        </select></label>
        <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">P1 = highest priority · P2 = verify quickly · P3 = routine</p>
      </div>
      {reviewSelection === 'urgent_review' && <label className="flex min-h-11 items-center gap-2 text-sm font-medium dark:text-slate-200">
        <input type="checkbox" checked={alertChief} disabled={busy} onChange={event => setSelection(event.target.checked ? 'immediate_review' : 'urgent_review')} />
        Alert Chief
      </label>}
      <label className="block text-sm font-medium dark:text-slate-200">Reason for this decision<textarea disabled={busy || disabled} rows={2} value={reason} maxLength={1000} onChange={event => setReason(event.target.value)} placeholder="Record the danger signs, resident clarification, or staff observations" className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-3 dark:border-slate-600 dark:bg-slate-800" /></label>
      <div className="flex flex-wrap gap-2"><button type="button" onClick={() => void save()} disabled={busy || disabled || reason.trim().length < 5} className="min-h-11 rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Save priority'}</button><button type="button" disabled={busy} onClick={() => setEditing(false)} className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm dark:text-slate-100">Cancel</button></div>
    </div>}
    {error && <div role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300"><p>{error}</p><button type="button" disabled={busy} onClick={() => { setEditing(false); setReload(value => value + 1); }} className="mt-2 min-h-10 underline">Reload priority</button></div>}
  </section>;
}
