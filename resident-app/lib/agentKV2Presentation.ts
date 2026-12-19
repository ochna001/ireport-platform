/**
 * Turns authoritative Agent K v2 coordinator state into resident-facing copy.
 *
 * This is the ONLY place allowed to decide what a resident reads about the
 * report workflow. It exists so no screen has to interpret a `WorkflowStatus`
 * enum value itself, and so the "never show internals" rule is enforced in one
 * testable function instead of scattered across the UI.
 *
 * Hard rules encoded here:
 * - No enum name, `UNKNOWN`, `agency_type='unknown'`, provider name (Mimo,
 *   Gemini, SigLIP, ...), confidence value, routing internal, operation id, raw
 *   UUID, or worker/database error text is ever returned.
 * - The word "sent"/"submitted" is only produced for `submitted`, and only when
 *   a canonical receipt exists.
 * - `Send Report` is offered for an editable draft and at `final_confirmation`.
 * - Evidence/correction phases never offer a new-report send action.
 */

import type { CoordinatorFact, CoordinatorState, WorkflowStatus } from './agentKV2Client';
import { isValidReportDescription, reportValidationMessage } from './inputValidation';
import {
  getResidentAgencyPresentation,
  getResidentStatusPresentation,
} from './residentReportPresentation';

/**
 * The coordinator owns 11 states. The remaining five describe what the *client*
 * is doing around a conversation (which report the resident picked, whether we
 * are collecting reporter details, whether this is an append). They are client
 * context, not core states, so they are supplied by the caller rather than
 * invented as new `WorkflowStatus` members.
 */
export type ResidentClientContext =
  | 'none'
  | 'collecting_evidence'
  | 'collecting_reporter_info'
  | 'adding_evidence'
  | 'adding_correction'
  | 'status_lookup';

export type ResidentPhase = WorkflowStatus | Exclude<ResidentClientContext, 'none'>;

export type ResidentAction =
  | 'attach_photo'
  | 'describe_incident'
  | 'answer_question'
  | 'review_report'
  | 'send_report'
  | 'cancel'
  | 'retry'
  | 'sign_in'
  | 'view_report'
  | 'confirm_append';

export interface ResidentPresentation {
  readonly phase: ResidentPhase;
  /** Short line shown as the bot's own message or status strip. */
  readonly headline: string;
  /** Optional supporting sentence. Never contains internals. */
  readonly detail: string | null;
  /** True only while the coordinator is genuinely working. */
  readonly busy: boolean;
  /** Actions the resident may take right now, in display order. */
  readonly actions: readonly ResidentAction[];
  /** True when the current draft may be explicitly sent. */
  readonly canSend: boolean;
  /** Canonical reference, only once the server accepted the report. */
  readonly reference: string | null;
  /**
   * The coordinator's own reply for a model-first turn
   * (`state.help_response`), sanitized. Absent when there is no turn reply.
   */
  readonly helpResponse?: string | null;
}

// ---------------------------------------------------------------------------
// Sanitization
// ---------------------------------------------------------------------------

/** Substrings that must never reach a resident, whatever produced them. */
const FORBIDDEN_PATTERNS: readonly RegExp[] = [
  /\bunknown\b/i,
  /\bmimo\b/i,
  /\bgemini\b/i,
  /\bsiglip\w*/i,
  /\bqwen\b/i,
  /\bllm\b/i,
  /\bai_routing\b/i,
  /\bconfidence\b/i,
  /\bprovenance\b/i,
  /\boperation[_ ]?id\b/i,
  /\breport[_ ]?scope\b/i,
  /\bidempotency\b/i,
  /\bworkflow_?status\b/i,
  /\btraceback\b/i,
  /\bpostgrest\b/i,
  /\bsupabase\b/i,
  /\bnull\b/i,
  /\bundefined\b/i,
  // A bare UUID or a snake_case enum leaking through model text.
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
];

/**
 * Returns `null` when a piece of model- or server-produced text is not safe to
 * show. Callers fall back to their own fixed copy, so a rejected string never
 * becomes a blank bubble.
 */
export function residentSafeText(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const text = raw.trim();
  if (text === '') return null;
  if (FORBIDDEN_PATTERNS.some((pattern) => pattern.test(text))) return null;
  // An all-snake_case token is an enum name, not a sentence.
  if (/^[a-z]+(_[a-z]+)+$/.test(text)) return null;
  return text;
}

// ---------------------------------------------------------------------------
// Fixed copy
// ---------------------------------------------------------------------------

const MODEL_REPLY_FAILURE =
  "Agent K couldn't generate a clear response. Please tap retry.";
const ANALYZING_DETAIL = 'Looking at what you sent. Nothing has been sent to an agency yet.';
const DRAFT_DETAIL =
  'Review the details below and add anything else you need. Tap Send report to send it immediately to dispatch for review. Nothing has been sent yet.';

function presentClarificationQuestion(raw: string | null | undefined): string {
  const text = residentSafeText(raw);
  if (!text) return MODEL_REPLY_FAILURE;
  const looksLikeQuestion =
    /[?.!]$/.test(text) ||
    /^(?:what|where|when|who|why|how|is|are|did|do|does|can|could|would|please|tell|describe|ano|saan|kailan|sino|paki|maaari)\b/i.test(
      text,
    );
  return looksLikeQuestion ? text : MODEL_REPLY_FAILURE;
}

/**
 * `collecting_evidence`, `collecting_reporter_info`, `adding_evidence`,
 * `adding_correction`, and `status_lookup` are client contexts. When one is
 * active it takes precedence over `idle`, because the coordinator is idle while
 * the client is still gathering input.
 */
function contextOverridesIdle(
  context: ResidentClientContext,
): context is Exclude<ResidentClientContext, 'none'> {
  return context !== 'none';
}

export function presentCoordinatorState(
  state: CoordinatorState,
  context: ResidentClientContext = 'none',
): ResidentPresentation {
  const reference = state.receipt?.reference ?? null;
  const helpResponse = residentSafeText(state.help_response);
  const assessmentRejected =
    state.assessment_requires_resident_input || state.vision_advisory?.incident_assessment?.accepted === false;

  // Client contexts that describe an append or a lookup are shown even when the
  // coordinator is between operations.
  if (state.status === 'idle' && contextOverridesIdle(context)) {
    return { ...presentClientContext(context, reference), helpResponse };
  }

  switch (state.status) {
    case 'idle':
      return {
        phase: 'idle',
        headline: 'What would you like to report?',
        detail: 'Send a photo or describe what happened.',
        busy: false,
        actions: ['attach_photo', 'describe_incident'],
        canSend: false,
        reference: null,
        helpResponse,
      };

    case 'analyzing':
      return {
        phase: 'analyzing',
        headline: 'Reviewing the details',
        detail: ANALYZING_DETAIL,
        busy: true,
        actions: ['cancel'],
        canSend: false,
        reference: null,
        helpResponse,
      };

    case 'needs_clarification':
      return {
        phase: 'needs_clarification',
        headline: presentClarificationQuestion(state.clarification_question),
        detail: null,
        busy: false,
        actions: ['answer_question', 'attach_photo', 'cancel'],
        canSend: false,
        reference: null,
        helpResponse,
      };

    case 'ready_for_review':
      return {
        phase: 'ready_for_review',
        headline: 'Your report draft is ready',
        detail: DRAFT_DETAIL,
        busy: false,
        actions: ['send_report', 'review_report', 'cancel'],
        canSend: true,
        reference: null,
        helpResponse,
      };

    case 'final_confirmation':
      if (assessmentRejected) {
        return {
          phase: 'needs_clarification',
          headline:
            helpResponse ||
            'Please provide a direct photo or describe what is happening.',
          detail: null,
          busy: false,
          actions: ['answer_question', 'attach_photo', 'cancel'],
          canSend: false,
          reference: null,
          helpResponse: null,
        };
      }
      return {
        phase: 'final_confirmation',
        headline: 'Ready to send this report?',
        detail: 'Tap Send report to send it to the dispatcher.',
        busy: false,
        actions: ['send_report', 'review_report', 'cancel'],
        canSend: true,
        reference: null,
        helpResponse,
      };

    case 'submitting':
      return {
        phase: 'submitting',
        headline: 'Sending your report',
        // Deliberately not "sent" — there is no receipt yet.
        detail: 'Please keep the app open for a moment.',
        busy: true,
        actions: [],
        canSend: false,
        reference: null,
        helpResponse,
      };

    case 'queued_locally':
      return {
        phase: 'queued_locally',
        headline: 'Saved on this device and waiting to send',
        detail: 'The report service is unavailable. This report will send when the connection is restored.',
        busy: false,
        actions: [],
        canSend: false,
        reference: null,
        helpResponse,
      };

    case 'syncing':
      return {
        phase: 'syncing',
        headline: 'Sending saved report',
        detail: 'You are back online. Finishing the report you saved earlier.',
        busy: true,
        actions: [],
        canSend: false,
        reference: null,
        helpResponse,
      };

    case 'submitted':
      return {
        phase: 'submitted',
        // Only reachable with a canonical receipt, so "sent" is truthful here.
        headline: 'Report sent',
        detail: reference
          ? 'A dispatcher will confirm and assign it. Keep your reference for follow-ups.'
          : 'A dispatcher will confirm and assign it.',
        busy: false,
        actions: ['view_report'],
        canSend: false,
        reference,
        helpResponse,
      };

    case 'cancelled':
      return {
        phase: 'cancelled',
        headline: 'Report cancelled',
        detail: 'Nothing was sent. You can start a new report any time.',
        busy: false,
        actions: ['attach_photo', 'describe_incident'],
        canSend: false,
        reference: null,
        helpResponse,
      };

    case 'recoverable_error':
      const description = [...state.facts].reverse().find(fact => fact.key === 'description'
        && (fact.confirmation_state === 'resident_reported' || fact.confirmation_state === 'resident_confirmed'));
      const invalidDescription = description !== undefined && !isValidReportDescription(description.value);
      return {
        phase: 'recoverable_error',
        headline: invalidDescription ? 'Add a little more detail before sending' : 'Something went wrong on our side',
        detail: invalidDescription ? reportValidationMessage(['description'], 'en') : 'Your details are saved. You can try again.',
        busy: false,
        actions: ['retry', 'cancel'],
        canSend: false,
        reference: null,
        // A recoverable failure may retain the previous turn's response in the
        // coordinator snapshot. Never present that stale reply as an error.
        helpResponse: null,
      };
  }
}

function presentClientContext(
  context: Exclude<ResidentClientContext, 'none'>,
  reference: string | null,
): ResidentPresentation {
  switch (context) {
    case 'collecting_evidence':
      return {
        phase: 'collecting_evidence',
        headline: 'Add anything else that helps',
        detail: 'You can attach more photos or keep describing what you see.',
        busy: false,
        actions: ['attach_photo', 'describe_incident', 'review_report', 'cancel'],
        canSend: false,
        reference: null,
      };
    case 'collecting_reporter_info':
      return {
        phase: 'collecting_reporter_info',
        headline: 'Who should the dispatcher contact?',
        detail: 'Responders use this only to reach you about this report.',
        busy: false,
        actions: ['answer_question', 'cancel'],
        canSend: false,
        reference: null,
      };
    case 'adding_evidence':
      return {
        phase: 'adding_evidence',
        headline: 'Adding this to your existing report',
        detail: 'This will be attached to the report you selected. No new report is created.',
        busy: false,
        // No `send_report`: an append must never show the new-report send card.
        actions: ['attach_photo', 'describe_incident', 'confirm_append', 'cancel'],
        canSend: false,
        reference,
      };
    case 'adding_correction':
      return {
        phase: 'adding_correction',
        headline: 'Correcting your existing report',
        detail: 'Your correction is added to the report. The original details are kept.',
        busy: false,
        actions: ['describe_incident', 'confirm_append', 'cancel'],
        canSend: false,
        reference,
      };
    case 'status_lookup':
      return {
        phase: 'status_lookup',
        headline: 'Checking your report',
        detail: null,
        busy: true,
        actions: [],
        canSend: false,
        reference,
      };
  }
}

// ---------------------------------------------------------------------------
// Status lookup presentation
// ---------------------------------------------------------------------------

export interface ResidentStatusView {
  readonly reference: string;
  readonly label: string;
  readonly hint: string;
  readonly milestone: string;
  readonly agency: string;
  readonly updatedAt: string | null;
}

/**
 * Maps an authoritative status lookup onto the vocabulary the app already uses,
 * by delegating to `getResidentStatusPresentation`. The chat bubble and the
 * report-details card therefore cannot disagree.
 *
 * `ai_status` is deliberately ignored: it is routing internals.
 */
export function presentStatusLookup(result: {
  incident_reference: string;
  status: string;
  agency_type: string | null;
  updated_at: string | null;
}): ResidentStatusView {
  const presentation = getResidentStatusPresentation(result.status);
  // Reuse the same resident-facing agency vocabulary as report cards and
  // details.  Returning the raw database code (for example `mdrrmo`) here
  // caused chat status to disagree with the rest of the resident app and could
  // expose an internal routing value.
  const agency = getResidentAgencyPresentation(result.agency_type, result.status);
  return {
    reference: result.incident_reference,
    label: presentation.label,
    hint: presentation.hint,
    milestone: presentation.milestone,
    agency: agency.name,
    updatedAt: result.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Review payload
// ---------------------------------------------------------------------------

export interface ResidentReviewView {
  /** Facts the resident said or confirmed. Model guesses are excluded. */
  readonly confirmedDetails: readonly { readonly label: string; readonly value: string }[];
  /** Model observations still awaiting confirmation, shown as suggestions. */
  readonly suggestions: readonly string[];
  readonly location: string | null;
  readonly mediaCount: number;
  /** Kept separate so guidance can never become a report fact. */
  readonly safetyGuidance: string | null;
  readonly openQuestion: string | null;
}

const FACT_LABELS: Record<string, string> = {
  description: 'What happened',
  occurred_at_text: 'When it happened',
  incident_location_status: 'Incident pin',
  resident_description: 'What happened',
  location: 'Location',
  address: 'Location',
  landmark: 'Landmark',
  people_involved: 'People involved',
  injuries: 'Injuries',
  location_address: 'Location',
  location_address_override: 'Location',
  clarification: 'Additional detail',
  reporter_name: 'Your name',
  reporter_age: 'Your age',
  reporter_phone: 'Contact number',
};

// These values are useful context for Agent K's assessment, but they are
// internal wire facts rather than resident-facing report details. In
// particular, JSON-encoded history/related reports must never be rendered as
// a raw blob in the final confirmation card.
const HIDDEN_FACT_KEYS = new Set([
  'incident_location_status',
  'latitude',
  'longitude',
  'media_urls',
  'report_time',
  'reporter_to_incident_distance_meters',
  'related_reports',
  'report_history',
  'photo_captured_at',
  'media_captured_at',
]);
const HIDDEN_FACT_PREFIXES = [
  'reporter_device_',
  'media_url:',
  'media_id:',
  'photo_captured_at:',
  'media_captured_at:',
  'correction_time:',
];

const isResidentOwned = (fact: CoordinatorFact): boolean =>
  fact.confirmation_state === 'resident_reported' ||
  fact.confirmation_state === 'resident_confirmed';

const isHiddenFact = (fact: CoordinatorFact): boolean =>
  HIDDEN_FACT_KEYS.has(fact.key) ||
  HIDDEN_FACT_PREFIXES.some((prefix) => fact.key.startsWith(prefix));

const isInternalLocationClarification = (fact: CoordinatorFact): boolean =>
  fact.key === 'clarification' && /(?:precise|exact|specific|current)\s+location|(?:current\s+)?(?:gps|coordinates)/i.test(fact.value);

function labelForFact(key: string): string {
  if (FACT_LABELS[key]) return FACT_LABELS[key];
  // Turn an unmapped snake_case key into readable words rather than showing it raw.
  return key.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

export function formatReviewSummary(review: ResidentReviewView): string {
  const lines = review.confirmedDetails.map(({ label, value }) => `${label}: ${value}`);
  if (review.mediaCount > 0) {
    lines.push(`Attachments: ${review.mediaCount}`);
  }
  return lines.join('\n');
}

export function buildReviewView(state: CoordinatorState): ResidentReviewView {
  const visible = state.facts.filter((fact) => !isHiddenFact(fact));
  const latestResidentFacts = new Map<string, CoordinatorFact>();
  for (const fact of visible) {
    if (isResidentOwned(fact)) latestResidentFacts.set(fact.key, fact);
  }
  const residentFacts = [...latestResidentFacts.values()];

  const hasLocationAddressOverride = residentFacts.some(
    (fact) => fact.key === 'location_address_override',
  );
  const confirmedDetails = residentFacts
    .filter((fact) => !isInternalLocationClarification(fact))
    .filter((fact) => !(hasLocationAddressOverride && fact.key === 'location_address'))
    .map((fact) => ({ label: labelForFact(fact.key), value: fact.value }))
    .filter((row) => residentSafeText(row.value) !== null);

  const suggestions = visible
    .filter((fact) => fact.confirmation_state === 'candidate_observation')
    .map((fact) => residentSafeText(fact.value))
    .filter((value): value is string => value !== null);

  const locationFact = residentFacts.find((fact) => fact.key === 'location_address_override')
    ?? residentFacts.find(
      (fact) =>
        isResidentOwned(fact) &&
        (fact.key === 'location' || fact.key === 'address' || fact.key === 'location_address'),
    );

  return {
    confirmedDetails,
    suggestions,
    location: locationFact ? locationFact.value : null,
    mediaCount: state.media_ids.length,
    safetyGuidance: residentSafeText(state.safety_guidance),
    openQuestion: residentSafeText(state.clarification_question),
  };
}
