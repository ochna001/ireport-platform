import { describe, expect, it } from 'vitest';
import { reportAttributionRows, reportContentEntries, reportCount, reportDate, reportDocumentRows, reportFieldValue, reportedCasualtyTotal, reportText, sameReviewedReportDetails } from '../../renderer/utils/finalReportDocument';
import { exportFinalReportToPDF } from '../../renderer/utils/exportUtils';

describe('final report document content', () => {
  it('keeps recorded zero/false, nested readings, and patient/person details without raw JSON', () => {
    const rows = reportDocumentRows({ casualties_count: 0, patients_data: JSON.stringify([{ name: 'Patient One', age: 0, vitals: { bp: { t1: '120/80', t2: '118/78' } } }]), uncertain: false });
    expect(rows).toContainEqual(['Reported casualty count', '0']);
    expect(rows).toContainEqual(['Patients 1 / Age', '0']);
    expect(rows).toContainEqual(['Patients 1 / Vitals / Blood pressure / Reading 2', '118/78']);
    expect(rows).toContainEqual(['Uncertain', 'No']);
    expect(JSON.stringify(rows)).not.toContain('[object Object]');
  });
  it('keeps the full structured people list and hides duplicate summaries/internal AI metadata', () => {
    const entries = reportContentEntries({ suspects: 'Person One', suspects_data: [{ firstName: 'Person', lastName: 'One', status: 'For investigation' }],
      agent_k_assessment: { classification: 'crime' }, ai_suggestions: 'internal', raw_vlm_output: 'raw', access_token: 'secret', timestamp: 'saved' });
    expect(entries.map(([key]) => key)).toEqual(['suspects_data']);
    expect(reportDocumentRows(Object.fromEntries(entries))).toContainEqual(['Persons recorded as suspects 1 / Status', 'For investigation']);
  });
  it('removes emojis without turning missing values into zero or a confirmed negative', () => {
    expect(reportText('Report ✅ complete 🚒')).toBe('Report complete');
    expect(reportText(null)).toBe('Not recorded');
    expect(reportText(0)).toBe('0');
    expect(reportDocumentRows({ patients: [] })).toEqual([['Patients', 'No entries recorded']]);
  });
  it('keeps unknown counts blank and totals unknown until every component is recorded', () => {
    expect(reportCount('')).toBeNull();
    expect(reportCount('unknown')).toBeNull();
    expect(reportCount('0')).toBe(0);
    expect(reportedCasualtyTotal(null, 1, null, 0)).toBeNull();
    expect(reportedCasualtyTotal(null, 1, 0, 0)).toBe(1);
    expect(reportedCasualtyTotal(0, null, null, null)).toBe(0);
  });
  it('formats known form/source values without rewriting free-text findings or claiming a lead role', () => {
    expect(reportFieldValue('report_type', 'MDRRMO_EMERGENCY')).toBe('Emergency response report');
    expect(reportFieldValue('report_type', 'MDRRMO_DISASTER')).toBe('Disaster response report');
    expect(reportFieldValue('report_type', 'PNP')).toBe('Police response report');
    expect(reportFieldValue('report_type', 'BFP')).toBe('Fire response report');
    expect(reportFieldValue('source', 'responder')).toBe('Field officer report');
    expect(reportFieldValue('narrative', 'MDRRMO_EMERGENCY observations remain unconfirmed.')).toBe('MDRRMO_EMERGENCY observations remain unconfirmed.');
    expect(reportDocumentRows({ source: 'responder', report_type: 'GENERAL' })).toContainEqual(['Report type', 'General response report']);
    expect(reportDocumentRows({ tally_category: 'open_water_incident' })).toContainEqual(['MDRRMO tally category', 'Open Water Incident']);
  });
  it('separates recorded approval from legacy publication and labels Philippine time', () => {
    const rows = reportAttributionRows({ completed_by_name: 'Legacy Publisher', completed_at: '2026-10-24T14:00:00Z' });
    expect(rows).toContainEqual(['Approved by Chief', 'Not recorded']);
    expect(rows).toContainEqual(['Published by', 'Legacy Publisher']);
    expect(rows.find(([key]) => key === 'Published at')?.[1]).toContain('10:00 PM');
    expect(reportDate('not-a-date')).toBe('Not recorded');
    expect(reportDate('2026-10-24T14:00:00Z')).toContain('PHT');
  });
  it('ignores generated save timestamp only when comparing reviewed content', () => {
    const content = { narrative: 'Recorded response', casualties_count: '0', timestamp: 'old' };
    expect(sameReviewedReportDetails(content, { timestamp: 'new', casualties_count: '0', narrative: 'Recorded response' })).toBe(true);
    expect(sameReviewedReportDetails(content, { ...content, narrative: 'Changed response' })).toBe(false);
    expect(sameReviewedReportDetails({ ...content, tally_category: 'open_water_incident' }, { ...content, tally_category: 'maritime_incident' })).toBe(false);
  });
  it.each([
    ['bfp', { alarmType: 'Third alarm', victims_count: 0, estimatedDamage: 'Under assessment' }, 'Third alarm'],
    ['pnp', { caseNumber: 'CASE-101', suspects_data: [{ firstName: 'Person', status: 'For investigation' }] }, 'CASE-101'],
    ['mdrrmo', { patients_data: JSON.stringify([{ name: 'Patient One', vitals: { bp: { t2: '118/78' } } }]) }, '118/78'],
    ['general', { narrative: 'General response findings', actionsTaken: 'Scene checked' }, 'General response findings'],
  ])('exports recorded %s fields, attribution, and source context', async (agency, details, uniqueText) => {
    const doc = await exportFinalReportToPDF({ short_code: 'INC-2026-00234', status: 'closed', reporter_name: 'Resident Reporter',
      location_address: 'Daet', created_at: '2026-10-24T01:00:00Z', description: 'Resident initial account', media_urls: [] }, {
      completed_at: '2026-10-24T14:00:00Z', approved_by_name: 'Chief Approver', prepared_by_name: 'Desk Preparer',
      report_details: { ...details, ai_suggestions: 'INTERNAL_AI_SECRET' },
    }, agency);
    const pdf = doc.output();
    expect(pdf).toContain(uniqueText);
    expect(pdf).toContain('Chief Approver');
    expect(pdf).toContain('Desk Preparer');
    expect(pdf).toContain('Resident Reporter');
    expect(pdf).not.toContain('INTERNAL_AI_SECRET');
    expect(pdf).not.toContain('[object Object]');
    expect(doc.getNumberOfPages()).toBeGreaterThan(0);
  });
});
