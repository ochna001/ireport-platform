import { describe, expect, it } from 'vitest';
import { detailedTemplateValues } from '../../main/mdrrmoTemplateDetailedCells';
import type { MdrrmoTallyRecord } from '../../shared/mdrrmoTally';
import type { MdrrmoPatientStatistics, MdrrmoReportStatistics } from '../../shared/mdrrmoDetailedStatistics';

const patient = (fields: Partial<MdrrmoPatientStatistics> = {}): MdrrmoPatientStatistics => ({ ageYears: 20, sex: 'Male', ...fields });
const statistics = (fields: Partial<MdrrmoReportStatistics> = {}): MdrrmoReportStatistics => ({
  timeOfCall: '00:01', areaType: null, facilityType: null, transportOutcome: null, patientDemographics: [], ...fields,
});
const record = (id: string, fields: Partial<MdrrmoTallyRecord> = {}): MdrrmoTallyRecord => ({
  id, reference: `INC-${id}`, category: 'vehicular_accident', patients: 0, reportedAt: '2026-10-26T00:00:00Z',
  publishedAt: '2026-10-27T00:00:00Z', stationName: 'Example station', issues: [], statistics: statistics(), ...fields,
});

describe('original quarter template detailed cell mapping', () => {
  it('uses original inclusive minute intervals once, including midnight and the 13:00 overlap', () => {
    const values = detailedTemplateValues(['00:00', '00:01', '01:00', '01:01', '13:00', '13:01'].map((time, index) => record(String(index), { statistics: statistics({ timeOfCall: time }) })));
    expect(values.AN36).toBe(1); // 23:01 to midnight.
    expect(values.AN13).toBe(2); // 00:01 through 01:00.
    expect(values.AN14).toBe(1);
    expect(values.AN25).toBe(1); // 13:00 belongs only to the earlier-ending interval.
    expect(values.AN26).toBe(1);
    expect(values.AN37).toBe(6);
    expect(values.AN40).toBe(6);
    expect(values.BL25).toBe(1);
    expect(values.AR40).toBe(0);
    expect(values).not.toHaveProperty('AM13'); // The original text/labels are never patched.
  });

  it('marks all time bins partial when call time is missing and never substitutes receipt time', () => {
    const values = detailedTemplateValues([record('known'), record('missing', { patients: 2, statistics: statistics({ timeOfCall: null }) })]);
    expect(values.AN13).toBe('1 known');
    expect(values.AN14).toBe('0 known');
    expect(values.AN37).toBe('1 known');
    expect(values.AO13).toBe('0 known');
    expect(values.AR40).toBe('0 known');
    expect(values.AP13).toBeNull();
    expect(values).not.toHaveProperty('BE44'); // Incident weekday is unsupported.
  });

  it('distinguishes all-unknown patient totals from zero mixed with unknown', () => {
    const unknown = record('unknown', { patients: null, statistics: statistics({ patientDemographics: null }) });
    expect(detailedTemplateValues([unknown]).AO13).toBe('Not recorded');
    expect(detailedTemplateValues([record('zero'), unknown]).AO13).toBe('0 known');
    expect(detailedTemplateValues([record('zero')]).AO13).toBe(0);
  });

  it('uses validated incident geography and patient residence separately, without station/address proxies', () => {
    const values = detailedTemplateValues([
      record('daet', { patients: 1, statistics: statistics({
        incidentGeography: { province: 'Camarines Norte', municipality: 'Daet', barangay: 'Bagasbas' },
        patientDemographics: [patient({ residenceGeography: { province: 'Camarines Norte', municipality: 'Talisay', barangay: null } })],
      }) }),
      record('talisay', { statistics: statistics({ incidentGeography: { province: 'Camarines Norte', municipality: 'Talisay', barangay: 'I' } }) }),
    ]);
    expect(values.BP22).toBe(1); // Bagasbas.
    expect(values.BP12).toBe(0); // A different municipality's Barangay I is not Daet's Barangay I.
    expect(values.BP37).toBe(1); // Other incident barangay.
    expect(values.BP44).toBe(1); // Daet incident.
    expect(values.BP52).toBe(1); // Talisay incident.
    expect(values.BP59).toBe(2); // Camarines Norte.
    expect(values.CL51).toBe(1); // Patient residence Talisay.
    expect(values).not.toHaveProperty('CX22'); // Residence is not the endorsement destination.
    expect(values).not.toHaveProperty('CH12'); // No road derivation from an address.
  });

  it('retains unknown demographic slots and age zero without touching the broken exact-age label table', () => {
    const values = detailedTemplateValues([record('three', { patients: 3, statistics: statistics({ patientDemographics: [
      patient({ ageYears: 0, sex: 'Male' }), patient({ ageYears: 21, sex: 'Female' }),
    ] }) })]);
    expect(values.HM14).toBe('1 known');
    expect(values.HM16).toBe('1 known');
    expect(values.HM25).toBe('2 known');
    expect(values.HN27).toBe(1);
    expect(values.IG14).toBe('1 known');
    expect(values.IG15).toBe('1 known');
    expect(values.IS15).toBe('1 known');
    expect(values.IU17).toBe('1 known');
    expect(values.HN14).toBeNull();
    expect(Object.keys(values).some(key => /^(GR|GS|GT|GU|GV|GW|GX|GY|GZ|HA|HB|HC|HD|HE|HF|HG|HH|HI|HJ)\d+$/.test(key))).toBe(false);
  });

  it('fills only explicit clinical labels and marks incomplete clinical distributions without guessed diagnosis or severity', () => {
    const values = detailedTemplateValues([record('clinical', { patients: 2, statistics: statistics({ patientDemographics: [
      patient({ clinical: { woundCare: ['CLEANING'], immobilization: ['SPLINTS'], dcap: ['Burn'],
        bodyParts: ['Arm Right'], illness: ['TRAUMA'], illnessImpression: ['BURNS'] } }),
      patient({ ageYears: null, sex: null }),
    ] }) })]);
    expect(values.GO13).toBe('1 known');
    expect(values.GO22).toBe('1 known');
    expect(values.FU23).toBe('1 known');
    expect(values.FM29).toBe('1 known');
    expect(values.FM61).toBe('1 known');
    expect(values.LS16).toBe('1 known');
    expect(values.LS37).toBe('1 known');
    expect(values.LS38).toBe('0 known');
    expect(values.GP13).toBeNull();
    expect(values).not.toHaveProperty('FU12'); // Triage colour is not inferred.
    expect(values).not.toHaveProperty('FQ25'); // AVPU is not a clinical-status proxy.
    expect(values).not.toHaveProperty('CL12'); // Record-level transport outcome is not a patient outcome.
  });

  it('does not invent laterality from a broad body part or count an unknown field as an explicit None', () => {
    const broad = detailedTemplateValues([record('broad', { patients: 1, statistics: statistics({ patientDemographics: [patient({ clinical: { bodyParts: ['Arm'] } })] }) })]);
    expect(broad.LS16).toBe(1);
    expect(broad.LS37).toBe('Not recorded');
    expect(broad.LS38).toBe('Not recorded');
    expect(broad.GO13).toBe('Not recorded');
    const none = detailedTemplateValues([record('none', { patients: 1, statistics: statistics({ patientDemographics: [patient({ clinical: { woundCare: [] } })] }) })]);
    expect(none.GO13).toBe(0);
  });

  it('deduplicates, excludes unclassified reports from original eight-type totals, and never returns source personal data', () => {
    const classified = record('same', { patients: 1, reference: 'SECRET_REFERENCE', issues: ['SECRET_ISSUE'], statistics: statistics({ patientDemographics: [patient()] }) });
    const values = detailedTemplateValues([classified, classified, record('unclassified', { category: null, patients: 99, stationName: 'SECRET_NAME' })]);
    expect(values.AN40).toBe(1);
    expect(values.AR40).toBe(1);
    expect(JSON.stringify(values)).not.toContain('SECRET');
    expect(Object.keys(values).every(key => /^[A-Z]+\d+$/.test(key))).toBe(true);
  });
});
