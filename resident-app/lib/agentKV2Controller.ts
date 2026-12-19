/**
 * Client-side controller rules for an Agent K v2 resident report.
 *
 * This module is deliberately framework-free so it can be unit tested in the
 * node Jest project. It holds the decisions that must not be re-derived inside
 * the chat screen:
 *
 *  - which backend version a conversation belongs to, and that it never moves
 *  - identifier freshness when a new report starts
 *  - whether an incoming photo/text is a new report or evidence for an existing
 *    one, and what an affirmative answer means at that moment
 *  - which transcript entries a clarification exchange must produce
 *  - how selected images become media ids and resident facts
 *  - what an offline confirmation is allowed to say
 *
 * The coordinator still owns the workflow. Nothing here reimplements the state
 * machine; it only decides what the client sends and shows.
 */

import type { AgentKVersion } from './agentKConfig';
import { normalizeAgentKVersion } from './agentKConfig';
import type { ResidentFact, ResidentProvenance } from './agentKV2Client';
import { isValidReportDescription } from './inputValidation';
import type { PhotoProvenance } from './photoProvenance';

// ---------------------------------------------------------------------------
// Report scope identity
// ---------------------------------------------------------------------------

export interface V2ReportScope {
  /** Server-assigned conversation id. */
  readonly conversationId: string;
  /** Client-assigned scope id; a new report always gets a new one. */
  readonly reportScopeId: string;
  /** Stable across every retry/replay of THIS report's submission. */
  readonly submissionIdempotencyKey: string;
  /** The operation this report's analysis/submission runs under. */
  readonly operationId: string;
  readonly createdAt: number;
}

export type IdFactory = (prefix: string) => string;

/** Default id factory. Overridden in tests for determinism. */
export const defaultIdFactory: IdFactory = (prefix) =>
  `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;

export function createReportScope(
  conversationId: string,
  now: number,
  idFactory: IdFactory = defaultIdFactory,
): V2ReportScope {
  return {
    conversationId,
    reportScopeId: idFactory('scope'),
    submissionIdempotencyKey: idFactory('incident'),
    operationId: idFactory('op'),
    createdAt: now,
  };
}

/**
 * A new report must not inherit ANY identifier from the previous one. This is
 * the guard behind the observed bug where a second report overwrote the first.
 */
export function sharesIdentifiers(a: V2ReportScope | null, b: V2ReportScope): boolean {
  if (!a) return false;
  return (
    a.reportScopeId === b.reportScopeId ||
    a.submissionIdempotencyKey === b.submissionIdempotencyKey ||
    a.operationId === b.operationId
  );
}

// ---------------------------------------------------------------------------
// Backend version binding
// ---------------------------------------------------------------------------

export interface BackendBinding {
  readonly version: AgentKVersion;
  /** True when the conversation was created under the current flag value. */
  readonly bound: boolean;
}

/**
 * Decides which backend a conversation uses.
 *
 * A conversation that already recorded a version keeps it, whatever the flag
 * says now. Only a conversation with no recorded version follows the flag, and
 * that is exactly the "new conversations only" rule.
 */
export function resolveBackendForConversation(
  persistedVersion: string | null | undefined,
  configuredVersion: AgentKVersion,
): BackendBinding {
  if (persistedVersion == null || persistedVersion === '') {
    return { version: configuredVersion, bound: false };
  }
  return { version: normalizeAgentKVersion(persistedVersion), bound: true };
}

/**
 * v2 must never silently degrade to v1 once a v2 report scope exists. A caller
 * that hits an unavailable coordinator shows a recoverable error instead.
 */
export function mayFallBackToV1(binding: BackendBinding, hasStartedScope: boolean): boolean {
  if (binding.version !== 'v2') return false;
  return !hasStartedScope && !binding.bound;
}

// ---------------------------------------------------------------------------
// New report vs. add-to-existing boundary
// ---------------------------------------------------------------------------

export type ResidentInputKind = 'photo' | 'text';

export type BoundaryDecision =
  | { readonly kind: 'ask_new_or_existing' }
  | { readonly kind: 'continue_active' }
  | { readonly kind: 'start_first_report' };

export interface BoundaryContext {
  /** A previous report in this conversation reached a canonical receipt. */
  readonly hasCompletedReport: boolean;
  /** There is an in-progress, not yet submitted report scope. */
  readonly hasActiveScope: boolean;
  readonly input: ResidentInputKind;
}

/**
 * After a completed report, ANY next input is ambiguous — including a photo.
 * The presence of a photo is never treated as proof of a new report.
 */
export function decideReportBoundary(context: BoundaryContext): BoundaryDecision {
  if (context.hasActiveScope) return { kind: 'continue_active' };
  if (context.hasCompletedReport) return { kind: 'ask_new_or_existing' };
  return { kind: 'start_first_report' };
}

export type AwaitingAnswer = 'new_or_existing' | 'final_confirmation' | null;

export type AffirmativeMeaning = 'start_new_report' | 'submit_report' | 'not_an_answer';

const AFFIRMATIVE =
  /^(yes|yeah|yep|yup|sure|ok|okay|opo|oo|tama|go ahead|please do|sige)\b[.!]?$/i;

/**
 * "Yes" is only a submission when the coordinator is specifically awaiting the
 * final confirmation. Answering "Is this a new report?" with "Yes" starts a new
 * report and must never submit anything.
 */
export function interpretAffirmative(text: string, awaiting: AwaitingAnswer): AffirmativeMeaning {
  if (!AFFIRMATIVE.test(text.trim())) return 'not_an_answer';
  if (awaiting === 'new_or_existing') return 'start_new_report';
  if (awaiting === 'final_confirmation') return 'submit_report';
  return 'not_an_answer';
}

// ---------------------------------------------------------------------------
// Append (evidence / correction) operations
// ---------------------------------------------------------------------------

export type AppendKind = 'evidence' | 'correction';

export interface PendingAppend {
  readonly kind: AppendKind;
  /** Canonical, resident-owned target. Never a draft or internal UUID. */
  readonly targetReference: string;
  /** Durable key. Stable across every retry of THIS append. */
  readonly operationKey: string;
  readonly text: string;
  readonly createdAt: number;
}

export function createPendingAppend(
  kind: AppendKind,
  targetReference: string,
  text: string,
  now: number,
  idFactory: IdFactory = defaultIdFactory,
): PendingAppend {
  return {
    kind,
    targetReference,
    operationKey: idFactory(kind === 'evidence' ? 'evidence' : 'correction'),
    text,
    createdAt: now,
  };
}

/**
 * A retry re-sends the SAME append. Creating a new key here would create a
 * second row for one resident action, so the key is carried through unchanged.
 */
export function retryPendingAppend(append: PendingAppend): PendingAppend {
  return append;
}

/** An append can only start against a canonical reference the resident owns. */
export function canStartAppend(targetReference: string | null | undefined): boolean {
  return typeof targetReference === 'string' && targetReference.trim() !== '';
}

// ---------------------------------------------------------------------------
// Transcript integrity
// ---------------------------------------------------------------------------

export interface TranscriptEntry {
  readonly role: 'bot' | 'user';
  readonly text: string;
  readonly kind: 'message' | 'separator';
  /** True when this entry is a real report fact rather than conversation. */
  readonly isReportFact: boolean;
}

export const NEW_REPORT_DIVIDER = 'New report started';

export function newReportDivider(): TranscriptEntry {
  return { role: 'bot', text: NEW_REPORT_DIVIDER, kind: 'separator', isReportFact: false };
}

/**
 * A clarification exchange always produces two visible messages in order: the
 * bot's question, then the resident's answer. Quick-reply buttons alone are not
 * evidence that the bot asked something, so the question is a real message.
 */
export function clarificationTurn(question: string, answer: string): readonly TranscriptEntry[] {
  return [
    { role: 'bot', text: question, kind: 'message', isReportFact: false },
    { role: 'user', text: answer, kind: 'message', isReportFact: true },
  ];
}

/**
 * A general question and its answer stay in the transcript but never become
 * report facts, and neither does safety guidance.
 */
export function generalQuestionTurn(question: string, answer: string): readonly TranscriptEntry[] {
  return [
    { role: 'user', text: question, kind: 'message', isReportFact: false },
    { role: 'bot', text: answer, kind: 'message', isReportFact: false },
  ];
}

export function safetyGuidanceTurn(guidance: string): readonly TranscriptEntry[] {
  return [{ role: 'bot', text: guidance, kind: 'message', isReportFact: false }];
}

/** Facts the client is allowed to send: only entries marked as report facts. */
export function reportFactTexts(entries: readonly TranscriptEntry[]): readonly string[] {
  return entries.filter((entry) => entry.isReportFact).map((entry) => entry.text);
}

// ---------------------------------------------------------------------------
// Typed report details
// ---------------------------------------------------------------------------

/**
 * Where the incident is. Produced by the app's EXISTING validated pipeline
 * (device location -> `assertInsideCamarinesNorte` -> reverse geocode ->
 * `formatPhilippineAddress`), never invented here. The deployed `incidents`
 * table enforces an in-province CHECK constraint, so a report without these
 * three values cannot be persisted at all.
 */
export interface V2LocationDetails {
  readonly latitude: number;
  readonly longitude: number;
  readonly address: string;
}

/**
 * Who is reporting, as the resident reviewed it. This is descriptive only:
 * `reporter_id` on the incident is still derived server-side from the validated
 * JWT, so nothing here can claim another resident's ownership.
 */
export interface V2ReporterDetails {
  readonly name: string;
  readonly age: number;
  readonly phone: string | null;
}

export interface V2ConfirmedDetails {
  readonly location: V2LocationDetails;
  readonly reporter: V2ReporterDetails;
}

/**
 * The complete resident-authored content of one v2 report.
 *
 * `reporter` is null until the resident confirms their profile at the review
 * boundary, which is why it is nullable rather than absent: an offline entry
 * must be able to record that the profile is still missing instead of silently
 * substituting a placeholder.
 */
export interface V2ResidentReportDetails {
  readonly description: string;
  readonly location: V2LocationDetails | null;
  readonly reporter: V2ReporterDetails | null;
  readonly media: readonly SelectedMedia[];
  readonly reportContext?: V2ReportContextInput;
}

export interface SelectedMedia {
  /** Stable id assigned at selection time and preserved end to end. */
  readonly mediaId: string;
  /** Local preview uri, shown immediately. Never persisted as base64. */
  readonly localUri: string;
  /** Remote url once uploaded. Required before analysis can resolve it. */
  readonly remoteUrl: string | null;
  /** Capture time from the picker/camera metadata, when the device supplied it. */
  readonly capturedAt?: string | null;
  readonly photoProvenance?: PhotoProvenance;
}

export interface V2ReportHistoryEntry {
  readonly event: string;
  readonly occurredAt?: string | null;
  readonly detail?: string | null;
  readonly source?: string | null;
}

export interface V2RelatedReport {
  readonly reference: string;
  readonly relationship?: string | null;
  readonly summary?: string | null;
  readonly incidentType?: string | null;
  readonly status?: string | null;
  readonly distanceMeters?: number | null;
  readonly reportedAt?: string | null;
}

export interface V2ReportContextInput {
  readonly reporterDevice?: { latitude: number; longitude: number; capturedAt: string; accuracy?: number | null };
  readonly occurredAtText?: string;
  readonly incidentLocationConfirmed?: boolean;
  readonly reportTime?: string | null;
  readonly reporterToIncidentDistanceMeters?: number | null;
  readonly relatedReports?: readonly V2RelatedReport[];
  readonly history?: readonly V2ReportHistoryEntry[];
  readonly corrections?: readonly {
    readonly text: string;
    readonly correctedAt?: string | null;
    readonly sourceId?: string | null;
  }[];
}

/** Great-circle distance for two validated device coordinates. */
export function distanceMeters(
  firstLatitude: number,
  firstLongitude: number,
  secondLatitude: number,
  secondLongitude: number,
): number | null {
  const values = [firstLatitude, firstLongitude, secondLatitude, secondLongitude];
  if (!values.every((value) => Number.isFinite(value))) return null;
  const radians = (value: number) => (value * Math.PI) / 180;
  const earthRadiusMeters = 6_371_000;
  const dLatitude = radians(secondLatitude - firstLatitude);
  const dLongitude = radians(secondLongitude - firstLongitude);
  const a = Math.sin(dLatitude / 2) ** 2
    + Math.cos(radians(firstLatitude))
    * Math.cos(radians(secondLatitude))
    * Math.sin(dLongitude / 2) ** 2;
  return earthRadiusMeters * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ---------------------------------------------------------------------------
// Media
// ---------------------------------------------------------------------------

export function assignMediaIds(
  localUris: readonly string[],
  idFactory: IdFactory = defaultIdFactory,
  metadataByUri: Readonly<Record<string, PhotoProvenance | string | null | undefined>> = {},
): readonly SelectedMedia[] {
  return localUris.map((localUri) => {
    const metadata = metadataByUri[localUri];
    const capturedAt = typeof metadata === 'string' ? metadata : metadata?.capturedAt;
    return {
      mediaId: idFactory('media'),
      localUri,
      remoteUrl: null,
      ...(capturedAt ? { capturedAt } : {}),
      ...(metadata && typeof metadata !== 'string' ? { photoProvenance: metadata } : {}),
    };
  });
}

export function withRemoteUrl(
  media: readonly SelectedMedia[],
  mediaId: string,
  remoteUrl: string,
): readonly SelectedMedia[] {
  return media.map((item) => (item.mediaId === mediaId ? { ...item, remoteUrl } : item));
}

// ---------------------------------------------------------------------------
// Fact vocabulary
// ---------------------------------------------------------------------------

/**
 * The exact fact keys the authoritative backend reads.
 *
 * `agent_k_api/runner.py::_facts_to_submit_input` looks these up by name when it
 * builds `SubmitReportInput`; a typo here silently degrades to that function's
 * placeholder values instead of failing, so the keys are named once and reused.
 */
export const V2_FACT_KEYS = {
  description: 'description',
  latitude: 'latitude',
  longitude: 'longitude',
  locationAddress: 'location_address',
  locationAddressOverride: 'location_address_override',
  reporterName: 'reporter_name',
  reporterAge: 'reporter_age',
  reporterPhone: 'reporter_phone',
  mediaUrls: 'media_urls',
} as const;

/**
 * Per-image key resolved by `workers_adapter.py::EvidenceRegistry`. It exists in
 * addition to `media_urls`, not instead of it: the per-media keys feed analysis,
 * the aggregate key persists the incident row.
 */
export const mediaUrlFactKey = (mediaId: string): string => `media_url:${mediaId}`;

/** `source_type` is free-form on the wire; fixed here so provenance is auditable. */
export const V2_FACT_SOURCES = {
  message: 'resident_message',
  media: 'resident_media',
  device: 'resident_device',
  profile: 'resident_profile',
} as const;

/**
 * Keys the deployed schema cannot do without. Location is listed because the
 * `incidents` table enforces an in-province CHECK constraint: a submission that
 * omits coordinates is rejected outright, with no incident and no receipt.
 */
export const V2_REQUIRED_SUBMISSION_KEYS: readonly string[] = [
  V2_FACT_KEYS.latitude,
  V2_FACT_KEYS.longitude,
  V2_FACT_KEYS.locationAddress,
  V2_FACT_KEYS.description,
];

/**
 * Builds the `start_report` payload pieces.
 *
 * EVERY selected image contributes a media id and a `media_url:<id>` fact, so a
 * two-photo report is analyzed as two photos rather than only the first. The
 * urls travel as facts because the pure core carries ids only.
 */
export function buildMediaPayload(
  media: readonly SelectedMedia[],
  sourceId: string,
): { mediaIds: readonly string[]; facts: readonly ResidentFact[] } {
  const uploaded = media.filter((item) => item.remoteUrl !== null && item.remoteUrl !== '');
  const urls = uploaded.map((item) => item.remoteUrl as string);
  const perMediaFacts: ResidentFact[] = uploaded.map((item) => ({
    key: mediaUrlFactKey(item.mediaId),
    value: item.remoteUrl as string,
    source_type: V2_FACT_SOURCES.media,
    source_id: sourceId,
    confirmation_state: 'resident_reported' as const,
  }));
  const metadataFacts: ResidentFact[] = uploaded.flatMap((item) => {
    const metadata = {
      photo_captured_at: (item.photoProvenance?.capturedAt ?? item.capturedAt)?.trim(),
      photo_source: item.photoProvenance?.photoSource,
      gallery_upload_reason: item.photoProvenance?.galleryReason,
    };
    return Object.entries(metadata).flatMap(([key, value]) => value ? [{
      key: `${key}:${item.mediaId}`,
      value,
      source_type: V2_FACT_SOURCES.media,
      source_id: sourceId,
      confirmation_state: 'resident_reported' as const,
    }] : []);
  });
  return {
    mediaIds: uploaded.map((item) => item.mediaId),
    facts: urls.length > 0
      ? [
          ...perMediaFacts,
          ...metadataFacts,
          {
            key: V2_FACT_KEYS.mediaUrls,
            value: urls.join(','),
            source_type: V2_FACT_SOURCES.media,
            source_id: sourceId,
            confirmation_state: 'resident_reported' as const,
          },
        ]
      : [],
  };
}

function contextFacts(
  context: V2ReportContextInput | undefined,
  sourceId: string,
): readonly ResidentFact[] {
  if (!context) return [];
  const facts: ResidentFact[] = [];
  const addText = (key: string, value: string | null | undefined) => {
    const normalized = value?.trim();
    if (!normalized) return;
    facts.push({
      key,
      value: normalized,
      source_type: V2_FACT_SOURCES.message,
      source_id: sourceId,
      confirmation_state: 'resident_reported',
    });
  };
  addText('report_time', context.reportTime);
  addText('occurred_at_text', context.occurredAtText);
  if (context.incidentLocationConfirmed !== undefined) addText('incident_location_status', context.incidentLocationConfirmed ? 'confirmed' : 'unconfirmed');
  if (context.reporterDevice) {
    addText('reporter_device_latitude', String(context.reporterDevice.latitude));
    addText('reporter_device_longitude', String(context.reporterDevice.longitude));
    addText('reporter_device_captured_at', context.reporterDevice.capturedAt);
    if (context.reporterDevice.accuracy != null) addText('reporter_device_accuracy', String(context.reporterDevice.accuracy));
  }
  const distance = context.reporterToIncidentDistanceMeters;
  if (typeof distance === 'number' && Number.isFinite(distance) && distance >= 0) {
    addText('reporter_to_incident_distance_meters', String(distance));
  }
  if (context.relatedReports?.length) {
    addText(
      'related_reports',
      JSON.stringify(context.relatedReports.map((item) => ({
        reference: item.reference,
        relationship: item.relationship ?? null,
        summary: item.summary ?? null,
        incident_type: item.incidentType ?? null,
        status: item.status ?? null,
        distance_meters: item.distanceMeters ?? null,
        reported_at: item.reportedAt ?? null,
      }))),
    );
  }
  if (context.history?.length) {
    addText(
      'report_history',
      JSON.stringify(context.history.map((item) => ({
        event: item.event,
        occurred_at: item.occurredAt ?? null,
        detail: item.detail ?? null,
        source: item.source ?? null,
      }))),
    );
  }
  context.corrections?.forEach((correction, index) => {
    addText(`correction:${index + 1}`, correction.text);
    if (correction.correctedAt) {
      addText(`correction_time:${index + 1}`, correction.correctedAt);
    }
  });
  return facts;
}

// ---------------------------------------------------------------------------
// Fact builders
// ---------------------------------------------------------------------------

/**
 * Location facts.
 *
 * `resident_confirmed`, not `resident_reported`: the resident sees the resolved
 * address in the review card before anything is sent, and the coordinates come
 * from the device rather than from model output.
 */
export function locationFacts(
  location: V2LocationDetails,
  sourceId: string,
): readonly ResidentFact[] {
  return [
    {
      key: V2_FACT_KEYS.latitude,
      value: String(location.latitude),
      source_type: V2_FACT_SOURCES.device,
      source_id: sourceId,
      confirmation_state: 'resident_confirmed',
    },
    {
      key: V2_FACT_KEYS.longitude,
      value: String(location.longitude),
      source_type: V2_FACT_SOURCES.device,
      source_id: sourceId,
      confirmation_state: 'resident_confirmed',
    },
    {
      key: V2_FACT_KEYS.locationAddress,
      value: location.address,
      source_type: V2_FACT_SOURCES.device,
      source_id: sourceId,
      confirmation_state: 'resident_confirmed',
    },
  ];
}

/**
 * Reporter facts. Phone is omitted entirely when absent rather than sent empty,
 * because `NonEmptyStr` on the backend contract would reject a blank value.
 */
export function reporterFacts(
  reporter: V2ReporterDetails,
  sourceId: string,
): readonly ResidentFact[] {
  return [
    {
      key: V2_FACT_KEYS.reporterName,
      value: reporter.name,
      source_type: V2_FACT_SOURCES.profile,
      source_id: sourceId,
      confirmation_state: 'resident_confirmed',
    },
    {
      key: V2_FACT_KEYS.reporterAge,
      value: String(reporter.age),
      source_type: V2_FACT_SOURCES.profile,
      source_id: sourceId,
      confirmation_state: 'resident_confirmed',
    },
    ...(reporter.phone
      ? [{
          key: V2_FACT_KEYS.reporterPhone,
          value: reporter.phone,
          source_type: V2_FACT_SOURCES.profile,
          source_id: sourceId,
          confirmation_state: 'resident_confirmed' as const,
        }]
      : []),
  ];
}

export function confirmedDetailsFacts(
  details: V2ConfirmedDetails,
  sourceId: string,
): readonly ResidentFact[] {
  return [
    ...locationFacts(details.location, sourceId),
    ...reporterFacts(details.reporter, sourceId),
  ];
}

export function residentDescriptionFact(description: string, sourceId: string): ResidentFact {
  return {
    key: V2_FACT_KEYS.description,
    value: description,
    source_type: V2_FACT_SOURCES.message,
    source_id: sourceId,
    confirmation_state: 'resident_reported',
  };
}

/**
 * The complete fact set for one report, in the order the backend and the tests
 * both expect: media, then location, then reporter (when confirmed), then the
 * description.
 *
 * Assembling it in ONE place is the point. The previous shape built media facts
 * in the session, location facts in the session, reporter facts in a separate
 * correction round trip, and the offline queue rebuilt an incomplete subset by
 * hand — which is how the location keys came to be missing from real
 * submissions while every unit test still passed.
 */
export function buildReportFacts(
  details: V2ResidentReportDetails,
  sourceId: string,
): { readonly mediaIds: readonly string[]; readonly facts: readonly ResidentFact[] } {
  const media = buildMediaPayload(details.media, sourceId);
  const facts: ResidentFact[] = [
    ...media.facts,
    ...contextFacts(details.reportContext, sourceId),
    ...(details.location ? locationFacts(details.location, sourceId) : []),
  ];
  if (details.reporter) {
    facts.push(...reporterFacts(details.reporter, sourceId));
  }
  const description = details.description.trim();
  if (description !== '') {
    facts.push(residentDescriptionFact(description, sourceId));
  }
  return { mediaIds: media.mediaIds, facts };
}

/**
 * Which required keys a fact set is missing.
 *
 * Used as a pre-submission gate so a report that cannot satisfy the deployed
 * schema is held back with honest resident copy, instead of being sent and
 * failing server-side with a database constraint the resident must not see.
 */
export function missingSubmissionFactKeys(
  facts: readonly ResidentFact[],
): readonly string[] {
  const present = new Set(
    facts.filter((fact) => fact.value.trim() !== '').map((fact) => fact.key),
  );
  const latest = (key: string) => [...facts].reverse().find(fact => fact.key === key)?.value.trim() ?? '';
  const checkedKeys = [...V2_REQUIRED_SUBMISSION_KEYS,
    ...['reporter_name', 'reporter_age'].filter(key => present.has(key))];
  return checkedKeys.filter((key) => {
    if (!present.has(key)) return true;
    const value = latest(key);
    if (key === 'description') return !isValidReportDescription(value);
    if (key === 'reporter_name') return value.length < 2 || value.length > 100;
    if (key === 'reporter_age') return !/^\d{1,3}$/.test(value) || Number(value) < 13 || Number(value) > 120;
    if (key === 'latitude') return !Number.isFinite(Number(value)) || Number(value) < 4 || Number(value) > 22;
    if (key === 'longitude') return !Number.isFinite(Number(value)) || Number(value) < 116 || Number(value) > 127;
    return value === '';
  });
}

// ---------------------------------------------------------------------------
// Validation of resident-entered detail
// ---------------------------------------------------------------------------

/**
 * Accept location only when it is genuinely usable.
 *
 * Rejects the non-finite values a failed device read produces and the
 * placeholder strings the app's geocoder falls back to, so an unusable address
 * cannot reach the coordinator disguised as a confirmed fact. Geofencing stays
 * where it already is (`assertInsideCamarinesNorte`); this is a shape check, not
 * a second boundary rule.
 */
export function normalizeLocationDetails(input: {
  latitude: number | null | undefined;
  longitude: number | null | undefined;
  address: string | null | undefined;
}): V2LocationDetails | null {
  const { latitude, longitude } = input;
  if (typeof latitude !== 'number' || !Number.isFinite(latitude)) return null;
  if (typeof longitude !== 'number' || !Number.isFinite(longitude)) return null;
  if (latitude === 0 && longitude === 0) return null;
  const address = String(input.address ?? '').trim();
  if (address.length < 3) return null;
  if (address === 'Location not available' || address === 'Address unavailable') return null;
  return { latitude, longitude, address };
}

/**
 * Accept reporter details only when they pass the same rules the v1 guest form
 * already enforces: a real name, a plausible age, and a Philippine mobile
 * number when one is given. Returning null keeps the caller honest — it must ask
 * the resident again rather than fall through to a backend placeholder.
 */
export function normalizeReporterDetails(input: {
  name: string | null | undefined;
  age: number | string | null | undefined;
  phone?: string | null | undefined;
}): V2ReporterDetails | null {
  const name = String(input.name ?? '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 100) return null;

  const ageDigits = String(input.age ?? '').trim();
  if (!/^\d{1,3}$/.test(ageDigits)) return null;
  const age = Number(ageDigits);
  if (age < 13 || age > 120) return null;

  const phoneDigits = String(input.phone ?? '').replace(/[^0-9]/g, '');
  if (phoneDigits !== '' && !/^09\d{9}$/.test(phoneDigits)) return null;

  return { name, age, phone: phoneDigits === '' ? null : phoneDigits };
}

// ---------------------------------------------------------------------------
// Turn routing
// ---------------------------------------------------------------------------

/**
 * Which coordinator event a resident's next turn may become.
 *
 * `transition.py` accepts each external event in specific states only, and an
 * event sent outside them returns `_ignored(...)` — a successful HTTP response
 * carrying an UNCHANGED state. Deciding the route from the authoritative phase
 * is therefore how a resident's message avoids being silently dropped:
 *
 *   `start_report`        accepted while idle/submitted/cancelled/recoverable_error
 *   `answer_clarification` accepted only while needs_clarification
 *   `not_accepted`        the report is past clarification (review, confirmation,
 *                         submitting, queued, syncing) and the caller must say so
 *                         rather than dispatch and appear to have recorded it
 */
export type V2TurnRoute = 'start_report' | 'answer_clarification' | 'not_accepted';

export function resolveV2TurnRoute(phase: string | null | undefined): V2TurnRoute {
  if (phase == null || phase === '') return 'start_report';
  switch (phase) {
    case 'idle':
    case 'cancelled':
      return 'start_report';
    case 'submitted':
      return 'not_accepted';
    case 'recoverable_error':
       // A free-typed retry/help/update must not silently create a new scope. The
       // coordinator interprets it; the explicit Retry/New report controls decide
       // whether to retry or create a fresh scope.
       return 'not_accepted';
    case 'needs_clarification':
      return 'answer_clarification';
    default:
      return 'not_accepted';
  }
}

/** Keep the resident cancellation authority boundary identical to the core. */
const EXPLICIT_CANCEL_PATTERN = /^(?:cancel|never\s*mind|start\s+over|restart|stop|quit|back|reset|baliwala|wag\s+na|huwag\s+na|kanselahin)(?:\s+(?:this|the)\s+report)?[.!?]*$/i;

export function isExplicitCancelText(text: string): boolean {
  return EXPLICIT_CANCEL_PATTERN.test(text.trim());
}

// ---------------------------------------------------------------------------
// Offline serialization
// ---------------------------------------------------------------------------

/**
 * A fact as persisted in the offline queue.
 *
 * Provenance is stored, not re-derived. Reconstructing it on replay would let a
 * `resident_reported` value (or a photo-derived observation) be promoted to
 * `resident_confirmed` purely because it survived a restart.
 */
export interface SerializedV2Fact {
  readonly key: string;
  readonly value: string;
  readonly source_type: string;
  readonly source_id: string;
  readonly confirmation_state: ResidentProvenance;
}

export function serializeFacts(
  facts: readonly ResidentFact[],
): readonly SerializedV2Fact[] {
  return facts.map((fact) => ({
    key: fact.key,
    value: fact.value,
    source_type: fact.source_type,
    source_id: fact.source_id,
    confirmation_state: fact.confirmation_state,
  }));
}

/**
 * Rebuild facts from the queue, dropping anything that lost its provenance.
 *
 * Legacy `{ key, value }` entries written before provenance was persisted are
 * discarded here rather than guessed at. The caller sees a fact set that fails
 * `missingSubmissionFactKeys` and keeps the entry queued, which is the correct
 * outcome: it stays on the device instead of being submitted with fabricated
 * provenance.
 */
export function deserializeFacts(
  stored: readonly Partial<SerializedV2Fact>[],
): readonly ResidentFact[] {
  const result: ResidentFact[] = [];
  for (const item of stored) {
    if (!item) continue;
    const { key, value, source_type, source_id, confirmation_state } = item;
    if (typeof key !== 'string' || key === '') continue;
    if (typeof value !== 'string' || value === '') continue;
    if (typeof source_type !== 'string' || source_type === '') continue;
    if (typeof source_id !== 'string' || source_id === '') continue;
    if (confirmation_state !== 'resident_reported' && confirmation_state !== 'resident_confirmed') {
      continue;
    }
    result.push({ key, value, source_type, source_id, confirmation_state });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Offline wording
// ---------------------------------------------------------------------------

export type ConnectivityPhase = 'queued' | 'syncing' | 'accepted';

export const OFFLINE_COPY: Readonly<Record<ConnectivityPhase, string>> = {
  queued: 'Saved on this device and waiting to send',
  syncing: 'Sending saved report',
  accepted: 'Report sent',
};

/**
 * "Report sent" requires a canonical receipt. Anything else is still local.
 * This is the single check that keeps the offline wording truthful.
 */
export function connectivityCopy(phase: ConnectivityPhase, hasReceipt: boolean): string {
  if (phase === 'accepted' && !hasReceipt) return OFFLINE_COPY.syncing;
  return OFFLINE_COPY[phase];
}
