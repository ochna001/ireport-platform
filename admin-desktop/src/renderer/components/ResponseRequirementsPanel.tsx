import { ArrowRight, Check, HelpCircle, ShieldAlert } from 'lucide-react';
import { getProvisionalMediaRule, isProvisionalStructureFire, isResidentReportedFact, type ResponseRequirements } from '../../shared/responseRequirements';
import { formatAssessmentText, getAssessmentUrgency, getIncidentReviewSummary, photoCategorySummary } from '../../shared/assessmentPresentation';
import { selectAdvisoryQuestions } from '../../shared/advisoryQuestions';

interface EvidenceSummary {
  likely_incident_type?: string | null;
  accepted?: boolean | null;
  analysis_unavailable?: boolean;
  visible_hazards?: string[];
  people_potentially_affected?: string[];
  contradictions?: string[];
  responder_considerations?: string[];
  questions_to_improve_confidence?: string[];
  verification_flags?: { code: string; message: string; confidence?: string; evidence?: string[] }[];
  photo_findings?: { media_id: string; accepted: boolean; headline?: string | null; grounded_description?: string | null; incident_signals?: Array<[string, number]>; analysis_unavailable?: boolean }[];
}
interface Props {
  assessment?: ResponseRequirements | null;
  evidence?: EvidenceSummary | null;
  residentDescription?: string | null;
  historical?: boolean;
  onAskQuestion?: (question: string) => void;
  onReviewResponse?: () => void;
  onViewEvidence?: () => void;
}

const fieldLabels: Record<string, string> = {
  current_fire: 'Fire happening now', people_at_risk: 'People currently in danger',
  entrapment: 'Someone trapped', injured: 'Injuries', unresponsive: 'Someone unresponsive',
  abnormal_breathing: 'Abnormal breathing', severe_bleeding: 'Severe bleeding',
  electrical_hazard: 'Electrical hazard', active_violence: 'Ongoing violence', mechanical_help: 'Mechanical help needed',
  water_distress: 'Someone needs help in the water', vessel_distress: 'Boat or vessel in distress',
  emergency_transport: 'Urgent medical transport needed', hazardous_exposure: 'Hazardous substance exposure',
  public_safety_threat: 'Possible crime or conflict reported',
};
const capabilityLabels: Record<string, string> = {
  ems: 'Medical response', medical_transport: 'Medical transport', fire_suppression: 'Fire suppression',
  rescue: 'Rescue', extrication: 'Help freeing someone trapped', water_rescue: 'Water rescue', evacuation: 'Evacuation',
  scene_security: 'Scene security', law_enforcement: 'Police response', traffic_control: 'Traffic control',
  utility_isolation: 'Electrical or utility hazard response', hazmat: 'Hazardous materials response',
  disaster_coordination: 'Disaster coordination', debris_clearance: 'Debris clearance',
  mechanical_assistance_referral: 'Mechanical assistance',
};
const checks: Record<string, { title: string; action: string; question: string }> = {
  night_photo_during_day: { title: 'Photo timing needs checking', action: 'The photo appears to show night or dark outdoor lighting during a daytime report.', question: 'When was this photo taken, and is the incident still happening at the reported location?' },
  daylight_photo_at_night: { title: 'Photo timing needs checking', action: 'The photo appears to show daylight during a nighttime report.', question: 'When was this photo taken, and is the incident still happening at the reported location?' },
  photo_timestamp_inconsistent: { title: 'Capture time needs checking', action: 'The photo metadata and report time differ. An older supporting photo may be valid.', question: 'When was this photo taken, and what is happening at the location now?' },
  weather_inconsistent_with_flood: { title: 'Local weather conflicts with flooding', action: 'Local weather has been clear with minimal rain. Confirm whether this is localized drainage/pipe runoff or an older photo.', question: 'Local weather has been clear with little rain in the past 24 hours. Is this flooding happening there right now, or is it from a burst pipe/drainage or an earlier storm?' },
  uncorroborated_earthquake_report: { title: 'No earthquake recorded or corroborated nearby', action: 'No recent earthquake was recorded in seismic data and no other nearby residents reported shaking. Confirm when this damage occurred.', question: 'No recent earthquake or other local reports were recorded nearby. When did this damage happen, and is anyone trapped or in danger now?' },
  photo_has_limited_scene_context: { title: 'The attachment does not show the whole scene', action: 'Confirm what is outside the frame and whether anyone is at risk.', question: 'What else is happening outside the area shown here?' },
  photo_shows_media_playback: { title: 'The image may show a screen or recording', action: 'Confirm whether the resident witnessed a current incident.', question: 'Did you witness this happening at the reported location, or is it from a recording?' },
  photo_may_show_staged_scene: { title: 'Possible drill or staged scene', action: 'Confirm whether a real emergency is happening there now.', question: 'Is this a current incident, or does the image show acting or a drill?' },
  photo_may_be_synthetic: { title: 'Image source needs checking', action: 'Visible image anomalies need review; they do not establish a false report.', question: 'Did you witness this incident, and where did this image come from?' },
  reported_location_far_from_device: { title: 'Incident location needs confirming', action: 'The device is away from the reported incident location.', question: 'What is the exact incident location or nearest landmark?' },
  description_may_conflict_with_reported_location: { title: 'The stated locations differ', action: 'Confirm which location responders should use.', question: 'What is the exact incident location or nearest landmark?' },
  photos_may_show_unrelated_locations: { title: 'Photos may show different places', action: 'Confirm which images show this incident and where each was taken.', question: 'Do all these photos show the same incident, and where was each taken?' },
  description_may_conflict_with_photo: { title: 'The account and photo need checking', action: 'Ask the resident to explain what the photo shows and what is happening now.', question: 'What does the photo show, and how does it relate to the incident you are reporting?' },
  image_may_be_reused: { title: 'The image may have been used before', action: 'Confirm the image source and whether it shows the current report.', question: 'When and where was this image taken, and does it show what is happening now?' },
  reports_may_be_duplicates: { title: 'Reports may describe the same incident', action: 'Compare the time, location, and people involved before linking the reports.', question: 'Is this the same incident you reported earlier, or a separate event?' },
  resident_correction_supersedes_fact: { title: 'The resident corrected earlier details', action: 'Use the latest confirmed account when reviewing the response.', question: 'Which earlier detail should be replaced with your latest correction?' },
};
function readableAttachmentText(text: string): string {
  return formatAssessmentText(text)
    .replace(/\bphoto (?:media|photo)-(\d+)\b/gi, (_, idx) => `Attachment ${Number(idx) + 1}`)
    .replace(/\b(?:media|photo)-(\d+)\b/gi, (_, idx) => `Attachment ${Number(idx) + 1}`);
}
function flagDescription(flag: { code: string; message: string }) {
  const stripped = (flag.message || '').replace(/^Verification suggested:\s*/i, '').trim();
  const fallback = checks[flag.code]?.action || '';
  if (!stripped || stripped === flag.code || stripped === flag.code.replace(/_/g, ' ')) {
    return fallback || formatAssessmentText(flag.message);
  }
  const readable = readableAttachmentText(stripped);
  return readable.charAt(0).toUpperCase() + readable.slice(1);
}
function formatEvidenceItem(item: string): string | null {
  const trimmed = item.trim();
  if (!trimmed || /^submitted:/i.test(trimmed) || /scene_lighting=/i.test(trimmed)) return null;
  return readableAttachmentText(trimmed.replace(/^(?:media|photo)-\d+:\s*/i, ''));
}
interface InconsistencyItem {
  key: string;
  title: string;
  body: string;
  evidenceItems: string[];
  question?: string;
  topic?: string;
  fromFlag?: boolean;
}
function flagTopic(code: string): string | undefined {
  if (code === 'night_photo_during_day' || code === 'daylight_photo_at_night' || code === 'photo_timestamp_inconsistent') return 'timing';
  if (code === 'weather_inconsistent_with_flood') return 'weather';
  if (code === 'uncorroborated_earthquake_report') return 'seismic';
  if (code === 'reported_location_far_from_device' || code === 'description_may_conflict_with_reported_location' || code === 'photos_may_show_unrelated_locations') return 'location';
  return undefined;
}
function inferContradictionMeta(text: string): { title: string; topic?: string } {
  const lower = text.toLowerCase();
  if (/\b(?:night|nighttime|dark|daylight|daytime|timestamp|captured|earlier photo|time of day)\b/.test(lower)) {
    return { title: 'Photo timing mismatch', topic: 'timing' };
  }
  if (/\b(?:weather|rain|rainfall|clear sky|dry|storm|typhoon|wind|temperature|climate)\b/.test(lower)) {
    return { title: 'Weather or environment mismatch', topic: 'weather' };
  }
  if (/\b(?:earthquake|seismic|usgs|tremor|lindol)\b/.test(lower)) {
    return { title: 'Seismic or corroboration check', topic: 'seismic' };
  }
  if (/\b(?:gps|km away|location|address|barangay|municipality|distance|landmark|coordinates)\b/.test(lower)) {
    return { title: 'Location mismatch', topic: 'location' };
  }
  if (/\b(?:rejected|resolved|closed|previous report|past 7 days|reporter submitted|history|duplicate)\b/.test(lower)) {
    return { title: 'Database or report history check', topic: 'history' };
  }
  if (/\b(?:corroborat|no other (?:nearby )?(?:resident|report))\b/.test(lower)) {
    return { title: 'Local corroboration check', topic: 'corroboration' };
  }
  return { title: 'Inconsistency flagged by Agent K' };
}
function parseContradiction(raw: string): { body: string; evidenceItems: string[] } {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
  if (match && match[1].trim().length >= 15 && match[2].includes(';')) {
    const body = readableAttachmentText(match[1].trim());
    const evidenceItems = match[2].split(';').map(formatEvidenceItem).filter((item): item is string => Boolean(item));
    return { body, evidenceItems };
  }
  return { body: readableAttachmentText(trimmed), evidenceItems: [] };
}
const buttonClass = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2';

const cardClass = 'rounded-xl border border-slate-200 p-4 dark:border-slate-700';
const headingClass = 'text-sm font-semibold text-slate-900 dark:text-white';
const textClass = 'text-sm leading-6 text-slate-700 dark:text-slate-200';
const detailClass = 'mt-3 border-t border-slate-200 pt-3 dark:border-slate-700';
const detailHeading = 'text-xs font-semibold text-slate-600 dark:text-slate-300';
const textButton = 'inline-flex min-h-9 items-center gap-1 rounded px-1 text-xs font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-300 dark:hover:bg-blue-950';

const fieldLabel = (field: string) => fieldLabels[field] || formatAssessmentText(field.replace(/_/g, ' '));
const factValue = (value: string) => value === 'yes' ? 'Yes' : value === 'no' ? 'No' : formatAssessmentText(value);
const generalSubjects = ['incident', 'unknown', 'scene', 'reported_scene'];

function factText(fact: ResponseRequirements['facts'][number]) {
  const subject = fact.subject && !generalSubjects.includes(fact.subject) ? formatAssessmentText(fact.subject) : '';
  if (fact.field === 'injured' && isResidentReportedFact(fact) && ['yes', 'no'].includes(fact.value)) {
    return (fact.value === 'no' ? 'The resident reported no injuries' : 'The resident reported injuries') + (subject ? ' · ' + subject : '.');
  }
  return [fieldLabel(fact.field), subject, factValue(fact.value)].filter(Boolean).join(' · ');
}
const uniqueText = (items: string[] = []) => [...new Set(items.map(formatAssessmentText).filter(Boolean))];
const dangerOrder = ['unresponsive', 'abnormal_breathing', 'severe_bleeding', 'entrapment', 'current_fire', 'active_violence', 'people_at_risk', 'injured', 'electrical_hazard'];
const dangerRank = (field: string) => dangerOrder.includes(field) ? dangerOrder.indexOf(field) : dangerOrder.length;
export function ResponseAssessmentSources({ assessment }: { assessment: ResponseRequirements }) {
  const missingDetails = [...new Set(assessment.missing_information.map(fieldLabel).filter(Boolean))];

  return <section aria-label="How priority was assessed" className={cardClass}>
    <h3 className={headingClass}>How priority was assessed</h3>
    <div className={textClass + ' mt-2 space-y-2'}>
      {assessment.priority === 'undetermined' && <p>Agent K needed more safety information to suggest a response priority.</p>}
      {assessment.matched_rules.filter(rule => rule.rule_id !== 'AK-UNKNOWN-01').map(rule => (
        <p key={rule.rule_id}>{formatAssessmentText(rule.explanation)}</p>
      ))}
      {missingDetails.length > 0 && <div>
        <p className="font-medium">Details missing at the time</p>
        <ul className="ml-5 list-disc">{missingDetails.map(detail => <li key={detail}>{detail}</li>)}</ul>
      </div>}
      {assessment.facts.length > 0 && <ul className="space-y-3">
        {assessment.facts.map(fact => <li key={fact.fact_id}>
          <p className="font-medium">{factText(fact)}</p>
          <p className={detailHeading}>{isResidentReportedFact(fact) ? 'Resident report or answer' : 'Attachment observation'}</p>
          {fact.quote && <blockquote className="mt-1 border-l-2 border-slate-300 pl-2 dark:border-slate-600">“{fact.quote}”</blockquote>}
        </li>)}
      </ul>}
      {assessment.verification_flags.map(flag => <p key={flag}>{formatAssessmentText(flag)}</p>)}
    </div>
  </section>;
}

export default function ResponseRequirementsPanel({ assessment, evidence, residentDescription, historical = false, onAskQuestion, onReviewResponse, onViewEvidence }: Props) {
  const priority = assessment?.priority || 'undetermined';
  const reviewTopic = getIncidentReviewSummary(evidence?.likely_incident_type);
  const provisionalFire = isProvisionalStructureFire(assessment);
  const provisionalMediaRule = getProvisionalMediaRule(assessment);
  const urgency = getAssessmentUrgency(priority);
  const urgent = priority === 'immediate_review' || priority === 'urgent_review';
  const verifyQuickly = priority === 'review_needed';
  const analysisUnavailable = Boolean(evidence?.analysis_unavailable || evidence?.photo_findings?.some(photo => photo.analysis_unavailable));
  const reportedFacts = (assessment?.facts || []).filter(isResidentReportedFact).filter(fact => fact.value === 'yes' || fact.value === 'no').sort((a, b) =>
    Number(b.value === 'yes') - Number(a.value === 'yes') || dangerRank(a.field) - dangerRank(b.field));
  const verification = evidence?.verification_flags || [];
  const inconsistencies: InconsistencyItem[] = verification.map((flag, index) => ({
    key: `${flag.code}-${index}`,
    title: checks[flag.code]?.title || 'Supporting information needs review',
    body: flagDescription(flag),
    evidenceItems: (flag.evidence || []).map(formatEvidenceItem).filter((item): item is string => Boolean(item)),
    question: checks[flag.code]?.question,
    topic: flagTopic(flag.code),
    fromFlag: true,
  }));
  for (const [index, raw] of (evidence?.contradictions || []).entries()) {
    const parsed = parseContradiction(raw);
    if (!parsed.body) continue;
    const meta = inferContradictionMeta(parsed.body);
    const normalizedBody = parsed.body.toLowerCase();
    const existingByText = inconsistencies.find(item => item.body.toLowerCase() === normalizedBody);
    if (existingByText) continue;
    const existingByTopic = meta.topic ? inconsistencies.find(item => item.fromFlag && item.topic === meta.topic) : undefined;
    if (existingByTopic) {
      // Merge richer Gemini details and chips onto the deterministic check without duplicating cards.
      if (parsed.body.length > existingByTopic.body.length || parsed.evidenceItems.length > 0) {
        existingByTopic.body = parsed.body;
        existingByTopic.evidenceItems = [...new Set([...existingByTopic.evidenceItems, ...parsed.evidenceItems])];
      }
      continue;
    }
    inconsistencies.push({
      key: `contradiction-${index}`,
      title: meta.title,
      body: parsed.body,
      evidenceItems: parsed.evidenceItems,
      topic: meta.topic,
    });
  }
  const externalContextNotes = uniqueText(
    (evidence?.responder_considerations || []).filter(item => /^(?:Seismic|Weather) context:/i.test(item.trim())),
  );
  const questions = historical ? [] : selectAdvisoryQuestions(assessment, evidence, residentDescription,
    verification.flatMap(flag => checks[flag.code] ? [checks[flag.code].question] : [])).map(formatAssessmentText);
  const observations = (evidence?.photo_findings || []).flatMap((photo, index) => {
    if (!photo.accepted) return [];
    const text = formatAssessmentText(photo.grounded_description) || formatAssessmentText(photo.headline);
    if (text) return [{ index, text, classifierOnly: false, possibleHazard: false }];
    const signal = [...(photo.incident_signals || [])].filter(([type, score]) => type && type !== 'None' && type !== 'unknown' && Number.isFinite(score) && score >= 0 && score <= 1).sort((a, b) => b[1] - a[1])[0];
    return signal ? [{ index, text: photoCategorySummary(signal[0]), classifierOnly: true, possibleHazard: signal[0] !== 'normal_or_non_emergency' }] : [];
  });
  const prioritizeDispatch = urgent || verifyQuickly || (analysisUnavailable && observations.some(item => item.possibleHazard));
  const description = residentDescription?.trim() || '';
  const photoOnly = /^Photo report with \d+ photos? and no written description\.?$/i.test(description) || (!description && !!evidence?.photo_findings?.length);
  const videoOnly = /^Video report with (?:one|\d+) short clips? and no written description\.?$/i.test(description);
  const simulationBadge = /^(?:simulation|drill) only\b/i.test(description) && <span className="rounded-full bg-violet-100 px-2.5 py-1 text-xs font-semibold text-violet-800 dark:bg-violet-950 dark:text-violet-200">Resident reported a simulation</span>;
  const hazards = uniqueText(evidence?.visible_hazards);
  const people = uniqueText(evidence?.people_potentially_affected);
  const missingDetails = [...new Set((assessment?.missing_information || []).map(fieldLabel).filter(Boolean))];
  const capabilities = assessment?.capabilities || [];
  const hasOfficerNotes = !historical && (questions.length > 0 || capabilities.length > 0);
  const hasAttachments = Boolean(onViewEvidence || evidence?.photo_findings?.length);

  const questionRow = (question: string, index: number) => <li key={question} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
    <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-100 text-xs font-bold text-blue-800 dark:bg-blue-900 dark:text-blue-100">{index + 1}</span>
    <div className="min-w-0 flex-1">
      <p className="text-sm font-medium leading-6 text-slate-900 dark:text-slate-100">{question}</p>
      {onAskQuestion && <button type="button" onClick={() => onAskQuestion(question)} aria-label={'Prepare question: ' + question} className={textButton}>Use question <ArrowRight size={13} /></button>}
    </div>
  </li>;

  return <section aria-label="Response requirements" className="space-y-4">
    {historical ? <div className="rounded-xl bg-slate-100 p-4 dark:bg-slate-900/60">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">{reviewTopic?.label || 'Assessment summary'}</h3>
        {simulationBadge}
      </div>
      <p className={textClass + ' mt-1'}>Recorded Agent K assessment · {urgency.label}</p>
    </div> : <div className={'rounded-xl border-l-4 p-4 ' + (urgent ? 'border-red-500 bg-red-50 dark:bg-red-950/30'
      : verifyQuickly ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/30' : 'border-slate-400 bg-slate-50 dark:bg-slate-900/60')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">{urgency.label}</h3>
          {simulationBadge}
        </div>
        <span className="text-xs font-medium text-slate-600 dark:text-slate-300">P1 highest · P2 verify quickly · P3 routine</span>
      </div>
      {analysisUnavailable ? <p className={textClass + ' mt-1'}>Detailed AI analysis is temporarily unavailable. Review the report and attachments directly.</p>
        : evidence?.accepted === false && <p className={textClass + ' mt-1'}>AI interpretation is incomplete. Review the report directly.</p>}
      {provisionalFire && <p className={textClass + ' mt-2'}>Possible structure fire. The attachment suggests a substantial fire near buildings. Confirm whether anyone is trapped and whether the fire is still burning at the reported location.</p>}
      {!provisionalFire && reviewTopic && <div className="mt-2" aria-label="Incident to review">
        <p className={headingClass}>{reviewTopic.label}</p>
        <p className={textClass}>{provisionalMediaRule ? formatAssessmentText(provisionalMediaRule.explanation) : reviewTopic.hint}</p>
      </div>}
      {!provisionalFire && !reviewTopic && provisionalMediaRule && <p className={textClass + ' mt-2'}>{formatAssessmentText(provisionalMediaRule.explanation)}</p>}
      {priority === 'undetermined' && !analysisUnavailable && missingDetails.length > 0 && <div className={textClass + ' mt-2'}>
        <p className="font-semibold">Details to check</p>
        <ul className="ml-5 list-disc">{missingDetails.slice(0, 3).map(detail => <li key={detail}>{detail}</li>)}</ul>
      </div>}
      {assessment?.requires_prompt_review && priority !== 'undetermined' && <p className="mt-2 text-sm font-semibold text-slate-900 dark:text-slate-100">Review dispatch while you verify the details.</p>}
      {onReviewResponse && <button type="button" onClick={onReviewResponse} className={buttonClass + ' mt-3 ' + (prioritizeDispatch ? 'bg-blue-700 text-white hover:bg-blue-800' : 'border border-slate-300 text-slate-800 dark:border-slate-600 dark:text-slate-100')}>Review dispatch plan <ArrowRight size={16} /></button>}
    </div>}

    {!historical && inconsistencies.length > 0 && <section aria-label="Evidence to verify" className="rounded-xl border border-amber-300 bg-amber-50/75 p-4 dark:border-amber-800 dark:bg-amber-950/30">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className={headingClass + ' flex items-center gap-2'}><ShieldAlert size={17} className="text-amber-700 dark:text-amber-300" /> Inconsistencies to verify</h4>
        <span className="text-xs font-medium text-amber-900 dark:text-amber-200">{inconsistencies.length} {inconsistencies.length === 1 ? 'check' : 'checks'} flagged</span>
      </div>
      <ul className="mt-3 divide-y divide-amber-200/80 dark:divide-amber-900/70">
        {inconsistencies.map((item) => <li key={item.key} className="py-3 first:pt-0 last:pb-0">
          <p className={headingClass}>{item.title}</p>
          <p className={textClass + ' mt-0.5'}>{item.body}</p>
          {item.evidenceItems.length > 0 && <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Verification evidence">
            {item.evidenceItems.map(chip => <li key={chip} className="rounded-md border border-amber-200 bg-white/80 px-2 py-0.5 text-xs font-medium text-amber-950 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-100">{chip}</li>)}
          </ul>}
          {onAskQuestion && item.question && <button type="button" onClick={() => onAskQuestion(item.question!)}
            aria-label={'Prepare verification question: ' + item.question} className={textButton + ' mt-1.5'}>
            Use question <ArrowRight size={13} />
          </button>}
        </li>)}
      </ul>
      <p className="mt-2 text-xs leading-5 text-amber-950 dark:text-amber-100">Use these checks alongside any reported danger.</p>
    </section>}

    <div className={'grid items-start gap-4 ' + (hasOfficerNotes ? 'min-[1120px]:grid-cols-2' : '')}>
      <section aria-label="Information available" className={cardClass}>
        <h4 className={headingClass}>Report and evidence</h4>
        {(videoOnly || photoOnly) && <p className={textClass + ' mt-2'}>{videoOnly ? 'Video report only. No written account of what happened.' : 'Photo report only. No written account of what happened.'}</p>}
        {reportedFacts.length > 0 ? <div className="mt-3">
          <h5 className={detailHeading}>Reported by the resident</h5>
          <ul className="mt-1 space-y-1">{reportedFacts.slice(0, 3).map(fact => <li key={fact.fact_id} className={textClass}>{factText(fact)}</li>)}</ul>
          {reportedFacts.length > 3 && <details className="mt-3 text-sm">
            <summary className="cursor-pointer font-medium text-blue-700 dark:text-blue-300">{reportedFacts.length - 3} more resident {reportedFacts.length === 4 ? 'answer' : 'answers'}</summary>
            <ul className="mt-2 space-y-1">{reportedFacts.slice(3).map(fact => <li key={fact.fact_id} className={textClass}>{factText(fact)}</li>)}</ul>
          </details>}
        </div> : <p className={textClass + ' mt-2'}>{historical ? 'No resident safety answers were captured in this assessment.' : 'Ask whether anyone is in danger or needs help.'}</p>}
        {[
          { title: 'Hazards flagged by Agent K', items: hazards },
          { title: 'People potentially affected', items: people },
          { title: 'Corroborating local context', items: externalContextNotes },
        ].filter(group => group.items.length > 0).map(group => <div key={group.title} className={detailClass}>
          <h5 className={detailHeading}>{group.title}</h5>
          <ul className={textClass + ' ml-4 mt-1 list-disc space-y-1'}>{group.items.map(item => <li key={item}>{item}</li>)}</ul>
        </div>)}
        {hasAttachments && <div className={detailClass}>
          <h5 className={detailHeading}>What the attachments suggest</h5>
          {observations.length ? <ul className="mt-2 space-y-2">{observations.slice(0, 4).map(item => <li key={item.index} className={textClass}><span className="font-semibold">Attachment {item.index + 1}: </span>{item.text}</li>)}</ul>
            : <p className={textClass + ' mt-1'}>No attachment findings were recorded in this assessment.</p>}
          {!historical && observations.some(item => item.classifierOnly) && <p className="mt-2 text-xs leading-5 text-slate-600 dark:text-slate-300">Ask what is happening now and whether anyone needs help.</p>}
          {onViewEvidence && <button type="button" onClick={onViewEvidence} className={textButton + ' mt-1'}>Review attachments <ArrowRight size={13} /></button>}
        </div>}
      </section>

      {hasOfficerNotes && <div className="space-y-4">
        {questions.length > 0 && <section aria-label="Questions for the reporter" className="rounded-xl border border-blue-200 bg-blue-50/30 p-4 dark:border-blue-900 dark:bg-blue-950/20">
          <h4 className={headingClass + ' flex items-center gap-2'}><HelpCircle size={17} className="text-blue-600 dark:text-blue-300" /> Ask the reporter</h4>
          <p className="mb-3 mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">Start with the first unanswered question.</p>
          <ol className="divide-y divide-blue-100 dark:divide-blue-900">{questions.slice(0, 3).map(questionRow)}</ol>
          {questions.length > 3 && <details className={detailClass}>
            <summary className="cursor-pointer text-sm font-semibold text-blue-700 dark:text-blue-300">{questions.length - 3} more {questions.length === 4 ? 'question' : 'questions'}</summary>
            <ol className="mt-3 divide-y divide-blue-100 dark:divide-blue-900" start={4}>{questions.slice(3).map((question, index) => questionRow(question, index + 3))}</ol>
          </details>}
        </section>}
        {capabilities.length > 0 && <section aria-label="Response support" className={cardClass}>
          <h4 className={headingClass}>Response support to consider</h4>
          <ul className="mt-2 space-y-1.5">{capabilities.map(item => <li key={item.capability} className={textClass + ' flex items-center gap-2'}><Check size={14} aria-hidden="true" className="shrink-0 text-blue-700 dark:text-blue-300" />{capabilityLabels[item.capability] || item.capability.replace(/_/g, ' ')}</li>)}</ul>
          <p className="mt-2 text-xs leading-5 text-slate-600 dark:text-slate-300">Staff choose the team and equipment.</p>
        </section>}
      </div>}
    </div>
  </section>;
}
