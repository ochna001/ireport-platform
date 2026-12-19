// Local advisory categories, not BFP alarm levels or clinical patient triage.
const URGENCY = {
  now: { code: 'P1', label: 'P1 · Review now', shortLabel: 'Review now', rank: 5, description: 'Priority 1 (highest): Reported conditions call for immediate dispatcher review.', badge: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-200' },
  verify: { code: 'P2', label: 'P2 · Verify quickly', shortLabel: 'Verify quickly', rank: 3, description: 'Priority 2: Visible or reported hazard needs quick confirmation while reviewing dispatch.', badge: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200' },
  routine: { code: 'P3', label: 'P3 · Routine review', shortLabel: 'Routine review', rank: 1, description: 'Priority 3: Screened assistance request for the normal queue.', badge: 'bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200' },
  unknown: { code: null, label: 'Needs details', shortLabel: 'Needs details', rank: 2, description: 'Unrated: Gather missing details to assign a priority. Sorted ahead of P3.', badge: 'bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200' },
} as const;

const urgencyAliases: Record<string, keyof typeof URGENCY> = {
  p1: 'now', u1: 'now', u2: 'now', immediate: 'now', urgent: 'now', immediate_review: 'now', urgent_review: 'now',
  p2: 'verify', u3: 'verify', soon: 'verify', prompt: 'verify', review_needed: 'verify',
  p3: 'routine', u4: 'routine', routine_review: 'routine', undetermined: 'unknown',
};

export function getAssessmentUrgency(value?: string | null) {
  const raw = String(value || '').trim().toLowerCase();
  const key = urgencyAliases[raw] || raw;
  return URGENCY[key as keyof typeof URGENCY] || URGENCY.unknown;
}

export function formatAssessmentImpact(value?: number | null) {
  const label = ({ 1: 'Minimal', 2: 'Low', 3: 'Moderate', 4: 'High', 5: 'Critical' } as Record<number, string>)[Number(value)];
  return label ? `${label} · ${value}/5` : 'Not assessed';
}

/** Remove transport field names while preserving the actual observation. */
export function formatAssessmentText(value?: string | null): string {
  return String(value || '').trim()
    .replace(/^Verification suggested:\s*/i, '')
    .replace(/^(?:verification_[a-z_]+|scene_lighting)\s*:\s*/i, '')
    .replace(/\b[a-z]+(?:_[a-z0-9]+)+\b/g, token => assessmentLabels[token] || assessmentLabels[normalizeAssessmentIncidentType(token)] || token.replace(/_/g, ' '))
    .replace(/\b(possible)\s+possible\b/gi, '$1');
}

const incidentAliases: Record<string, string> = {
  crime: 'public_safety', violence: 'public_safety', altercation: 'public_safety',
  assault: 'public_safety', robbery: 'public_safety', theft: 'public_safety',
  physical_altercation: 'public_safety', domestic_violence: 'public_safety',
  fire_incident: 'fire', vehicular_accident: 'road_crash', accident: 'road_crash', medical: 'medical_emergency',
  medical_attention: 'medical_emergency', open_water_incident: 'water_rescue', drowning_incident: 'drowning',
  structural_damage: 'geohazard_or_structural_damage', geohazard: 'geohazard_or_structural_damage',
  chemical_spill: 'hazmat', gas_leak: 'hazmat',
};

/** Display aliases only; this never changes the stored assessment or routing. */
export function normalizeAssessmentIncidentType(value?: string | null): string {
  const key = String(value || '').trim().toLowerCase();
  return incidentAliases[key] || key;
}

const assessmentLabels: Record<string, string> = {
  normal_or_non_emergency: 'no clear emergency visible', road_crash: 'road crash',
  fire: 'fire', flood: 'flooding', medical_emergency: 'possible medical emergency',
  geohazard_or_structural_damage: 'landslide or structural damage',
  obstruction_or_utility_hazard: 'road obstruction or utility hazard',
  crime: 'possible crime or violence', non_emergency: 'no clear emergency visible',
  unclear_evidence: 'more information needed', insufficient_information: 'not enough information',
  confirmed_emergency: 'emergency indicated by the available evidence',
  possible_emergency: 'possible emergency', needs_review: 'needs review',
  analysis_unavailable: 'AI analysis unavailable',
  water_rescue: 'possible person in distress in water',
  open_water_incident: 'possible person in distress in water',
  drowning: 'possible drowning or water distress',
  drowning_incident: 'possible drowning or water distress',
  maritime_incident: 'possible boat or vessel emergency',
  emergency_transport: 'possible emergency medical transport',
  patient_transport: 'patient transport request',
  special_emergency: 'other possible emergency',
  public_safety: 'possible crime or violence',
  smoke: 'possible smoke hazard', hazmat: 'possible hazardous substance incident',
  electrical_hazard: 'possible electrical hazard', rescue: 'possible rescue need',
  reported_location_far_from_device: 'device and incident locations differ',
  photo_timestamp_inconsistent: 'photo capture time needs checking',
  daylight_photo_at_night: 'daylight in photo differs from report time',
  night_photo_during_day: 'night scene differs from report time',
  photos_may_show_unrelated_locations: 'photos may show different places',
  description_may_conflict_with_photo: 'description and photo need comparison',
  description_may_conflict_with_reported_location: 'stated incident locations differ',
  photo_shows_media_playback: 'image may show a screen or recording',
  photo_may_show_staged_scene: 'possible acting or drill',
  photo_may_be_synthetic: 'image source needs checking',
  photo_has_limited_scene_context: 'photo does not show the whole scene',
  weather_inconsistent_with_flood: 'local weather conflicts with flooding',
  uncorroborated_earthquake_report: 'no earthquake recorded or corroborated nearby',
  image_may_be_reused: 'image may have been used before',
  reports_may_be_duplicates: 'reports may describe the same incident',
  resident_correction_supersedes_fact: 'resident supplied a correction',
  provider_error: 'detailed AI analysis is temporarily unavailable',
  credential_missing: 'detailed AI analysis is temporarily unavailable',
  validation_error: 'AI response could not be used', malformed_json: 'AI response could not be used',
  missing_fields: 'some assessment details are missing', unsupported_schema: 'AI response could not be used',
  command_like_output: 'AI response could not be used', oversized_text: 'AI response could not be used',
  media_limit_exceeded: 'too many attachments to assess at once', unsupported_media: 'attachment could not be assessed',
  unclear_media: 'image details are unclear', low_margin: 'image category is uncertain',
  insufficient_context: 'more details are needed',
};

const incidentReviewHints: Record<string, string> = {
  road_crash: 'Confirm the people involved, injuries, anyone trapped, and the exact road location.',
  fire: 'Confirm what is burning, whether the fire is active, and whether anyone is in danger.',
  medical_emergency: 'Confirm the symptoms, whether the person is responsive, and whether they are breathing normally.',
  water_rescue: 'Confirm whether the person needs help now and whether they have been brought out of the water.',
  drowning: 'Confirm whether the person is out of the water, responsive, and breathing normally.',
  maritime_incident: 'Confirm the vessel location, what happened, and how many people need help.',
  emergency_transport: 'Confirm why urgent transport is needed and the patient’s current condition. A transport request alone does not establish an emergency.',
  special_emergency: 'Confirm the specific hazard and who needs immediate help before choosing response support.',
  public_safety: 'Confirm what happened, whether anyone is in danger or injured, and whether the situation is still ongoing.',
  smoke: 'Confirm where the smoke comes from, whether it is increasing, and whether anyone is affected.',
  hazmat: 'Confirm the substance or leak, who may be exposed, and the exact location. Do not assume the substance from its appearance.',
  electrical_hazard: 'Confirm the damaged wire or equipment, whether anyone is exposed, and the exact location.',
  flood: 'Confirm whether water is rising, who is stranded, and which homes or roads are affected.',
  geohazard_or_structural_damage: 'Confirm what has moved or collapsed, whether it is still unstable, and whether anyone is trapped.',
  obstruction_or_utility_hazard: 'Confirm what is blocked or damaged, whether it creates a current danger, and where responders can find it.',
  rescue: 'Confirm who needs help, what is preventing them from reaching safety, and the exact location.',
};

/** A review topic is separate from the response priority and a confirmed diagnosis. */
export function getIncidentReviewSummary(value?: string | null): { label: string; hint: string } | null {
  const key = normalizeAssessmentIncidentType(value);
  const hint = incidentReviewHints[key];
  if (!hint) return null;
  const label = formatAssessmentLabel(key);
  return { label: /^possible |^other possible /i.test(label) ? label : `Possible ${label.toLowerCase()}`, hint };
}

export function formatAssessmentLabel(value?: string | null): string {
  const key = String(value || '').trim().toLowerCase();
  if (!key || ['none', 'unknown'].includes(key)) return 'Needs review';
  const text = assessmentLabels[key] || assessmentLabels[normalizeAssessmentIncidentType(key)] || formatAssessmentText(value);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function photoCategorySummary(value: string): string {
  const key = value.trim().toLowerCase();
  if (['normal_or_non_emergency', 'normal', 'non_emergency'].includes(key)) return 'No clear emergency visible in this photo.';
  const label = formatAssessmentLabel(value);
  return `${/^(possible|other possible) /i.test(label) ? label : `Possible ${label.toLowerCase()}`} in this photo.`;
}
