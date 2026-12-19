import { describe, expect, it } from 'vitest';
import { hasNamedResponders, incidentWorkQueueFilter, isInIncidentWorkQueue } from '../../shared/incidentAssignment';
import { getIncidentStatus } from '../../renderer/utils/incidentStatus';
import { formatAssessmentLabel, formatAssessmentText, getIncidentReviewSummary, photoCategorySummary } from '../../shared/assessmentPresentation';

describe('station responsibility and response teams', () => {
  const awaiting = { status: 'assigned', assigned_station_id: 7, assigned_officer_id: null, assigned_officer_ids: [] };
  it('keeps a station-only assignment in Pending with a clear badge', () => {
    expect(hasNamedResponders(awaiting)).toBe(false);
    expect(isInIncidentWorkQueue(awaiting, 'pending')).toBe(true);
    expect(isInIncidentWorkQueue(awaiting, 'assigned')).toBe(false);
    expect(getIncidentStatus('assigned', awaiting).label).toBe('Station assigned · Awaiting team');
  });
  it.each([{ assigned_officer_id: 'officer-1' }, { assigned_officer_ids: ['officer-1'] }])('recognizes primary-only and roster assignments: %j', membership => {
    const staffed = { ...awaiting, ...membership };
    expect(isInIncidentWorkQueue(staffed, 'pending')).toBe(false);
    expect(isInIncidentWorkQueue(staffed, 'assigned')).toBe(true);
    expect(getIncidentStatus('assigned', staffed).label).toBe('Responder assigned');
  });
  it('does not put completed or rejected reports back into Pending', () => {
    for (const status of ['resolved','closed','rejected','cancelled']) {
      expect(isInIncidentWorkQueue({ ...awaiting, status }, 'pending')).toBe(false);
    }
    expect(isInIncidentWorkQueue({ status: 'in_progress' }, 'assigned')).toBe(true);
  });
  it('expresses the same queue boundary before database pagination', () => {
    expect(incidentWorkQueueFilter('pending')).toContain('status.eq.assigned');
    expect(incidentWorkQueueFilter('pending')).toContain('assigned_officer_ids.is.null');
    expect(incidentWorkQueueFilter('assigned')).toContain('assigned_officer_id.not.is.null');
  });
});

describe('readable assessment language', () => {
  it.each(['normal_or_non_emergency','road_crash','medical_emergency','geohazard_or_structural_damage','obstruction_or_utility_hazard','fire','flood','water_rescue','drowning','maritime_incident','emergency_transport','special_emergency'])('presents model category %s without transport tokens', category => {
    expect(formatAssessmentLabel(category)).not.toContain('_');
    expect(photoCategorySummary(category)).not.toContain('_');
  });
  it('avoids claiming safety or authenticity for a normal image prediction', () => {
    expect(photoCategorySummary('normal_or_non_emergency')).toBe('No clear emergency visible in this photo.');
    expect(photoCategorySummary('normal_or_non_emergency')).not.toMatch(/safe|fake|false report/i);
  });
  it('cleans stored model labels embedded in prose and verification prefixes', () => {
    expect(formatAssessmentText('verification_limited_scene: Possible road_crash with visible_flames.')).toBe('Possible road crash with visible flames.');
    expect(formatAssessmentLabel('a_new_model_category')).toBe('A new model category');
  });
  it.each(['road_crash','medical_emergency','emergency_transport','water_rescue','drowning','maritime_incident','fire','special_emergency'])('keeps the %s review topic provisional and actionable', category => {
    const summary = getIncidentReviewSummary(category)!;
    expect(summary.label).toMatch(/possible/i);
    expect(summary.label).not.toContain('_');
    expect(summary.hint).toMatch(/^Confirm /);
    expect(summary.hint).not.toMatch(/confirmed drowning|fake|false report|safe to wait/i);
  });
  it('distinguishes water rescue, drowning, and vessel emergencies in plain language', () => {
    expect(formatAssessmentLabel('water_rescue')).toBe('Possible person in distress in water');
    expect(formatAssessmentLabel('drowning')).toBe('Possible drowning or water distress');
    expect(formatAssessmentLabel('maritime_incident')).toBe('Possible boat or vessel emergency');
    expect(getIncidentReviewSummary('emergency_transport')?.hint).toContain('A transport request alone does not establish an emergency');
    expect(formatAssessmentLabel('patient_transport')).toBe('Patient transport request');
    expect(getIncidentReviewSummary('patient_transport')).toBeNull();
    expect(getIncidentReviewSummary('unknown')).toBeNull();
  });
  it.each(['public_safety','crime','violence','altercation','assault','robbery','theft'])('presents %s as a possible safety concern without a finding of guilt', category => {
    expect(formatAssessmentLabel(category)).toBe('Possible crime or violence');
    expect(getIncidentReviewSummary(category)?.label).toBe('Possible crime or violence');
    expect(getIncidentReviewSummary(category)?.hint).toContain('whether the situation is still ongoing');
    expect(photoCategorySummary(category)).not.toMatch(/confirmed|guilty|offender|criminal/i);
  });
  it.each(['smoke','hazmat','chemical_spill','gas_leak','electrical_hazard','flood','geohazard_or_structural_damage','obstruction_or_utility_hazard','rescue'])('gives %s a useful review topic rather than an internal tag', category => {
    const summary = getIncidentReviewSummary(category)!;
    expect(summary.label).toMatch(/^Possible /);
    expect(summary.hint).toMatch(/^Confirm /);
    expect(summary.label + summary.hint).not.toContain('_');
  });
  it('makes verification and uncertainty codes readable while preserving observations', () => {
    expect(formatAssessmentLabel('photo_may_show_staged_scene')).toBe('Possible acting or drill');
    expect(formatAssessmentLabel('photo_has_limited_scene_context')).toBe('Photo does not show the whole scene');
    expect(formatAssessmentLabel('low_margin')).toBe('Image category is uncertain');
    expect(formatAssessmentLabel('insufficient_context')).toBe('More details are needed');
    expect(formatAssessmentText('provider_error')).toBe('detailed AI analysis is temporarily unavailable');
    expect(formatAssessmentText('Possible public_safety; verify the electrical_hazard.')).toBe('Possible crime or violence; verify the possible electrical hazard.');
    expect(photoCategorySummary('special_emergency')).toBe('Other possible emergency in this photo.');
  });
});
