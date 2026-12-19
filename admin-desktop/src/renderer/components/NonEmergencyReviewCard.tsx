import { AlertTriangle, ArrowRight, X } from 'lucide-react';

interface NonEmergencyAssessment {
  is_current: boolean;
  accepted?: boolean | null;
  analysis_unavailable?: boolean;
  likely_incident_type?: string | null;
  emergency_state?: string | null;
  overview?: string | null;
  missing_information?: unknown[];
  contradictions?: unknown[];
  visible_hazards?: string[];
  photo_findings?: Array<{ accepted: boolean; analysis_unavailable?: boolean }>;
}

// Only a completed contextual assessment can recommend this review. A coarse
// classifier score, unknown outcome or provider failure is never a rejection.
export function canFlagNonEmergency(assessment: NonEmergencyAssessment | null): boolean {
  return Boolean(assessment?.is_current && assessment.accepted === true
    && !assessment.analysis_unavailable && assessment.overview?.trim()
    && assessment.likely_incident_type === 'normal_or_non_emergency'
    && ['normal_non_emergency', 'non_emergency'].includes(assessment.emergency_state || '')
    && !assessment.missing_information?.length && !assessment.contradictions?.length
    && !assessment.visible_hazards?.length
    && (assessment.photo_findings || []).every(photo => photo.accepted === true && !photo.analysis_unavailable));
}

interface Props {
  reason: string;
  canReject: boolean;
  busy: boolean;
  onReview: () => void;
  onReject: () => void;
  onDismiss: () => void;
}

export default function NonEmergencyReviewCard({ reason, canReject, busy, onReview, onReject, onDismiss }: Props) {
  return <section aria-labelledby="non-emergency-review-title" className="rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/30">
    <div className="flex items-start gap-3">
      <AlertTriangle size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-amber-700 dark:text-amber-300" />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-300">Staff review required</p>
        <h2 id="non-emergency-review-title" className="mt-1 font-semibold text-slate-900 dark:text-slate-100">AI flagged: Possibly non-emergency</h2>
        <p className="mt-2 whitespace-pre-line break-words text-sm leading-6 text-slate-800 dark:text-slate-200">{reason}</p>
        <p className="mt-2 text-xs leading-5 text-slate-600 dark:text-slate-300">This is an AI recommendation. Review the resident’s description and attachments before deciding. The report stays active until staff confirms a decision.</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" onClick={onReview} className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">Review report <ArrowRight size={15} aria-hidden="true" /></button>
          {canReject && <button type="button" disabled={busy} onClick={onReject} className="min-h-10 rounded-lg border border-red-300 bg-white px-3 text-sm font-semibold text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50 dark:border-red-800 dark:bg-slate-900 dark:text-red-300 dark:hover:bg-red-950/40">Confirm rejection…</button>}
        </div>
        {!canReject && <p className="mt-3 text-xs leading-5 text-amber-900 dark:text-amber-200">A response team or assistance request is already recorded. Review the response workflow; this flag cannot reject the report.</p>}
      </div>
      <button type="button" onClick={onDismiss} aria-label="Dismiss AI flag for this assessment" title="Dismiss flag and continue normally" className="rounded-lg p-2 text-slate-600 hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 dark:text-slate-300 dark:hover:bg-amber-900/40"><X size={17} /></button>
    </div>
  </section>;
}
