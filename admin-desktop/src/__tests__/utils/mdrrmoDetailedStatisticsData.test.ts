import { describe, expect, it } from 'vitest';
import { extractMdrrmoStatistics } from '../../main/mdrrmoDetailedStatisticsData';
import { MDRRMO_AREA_TYPES, MDRRMO_FACILITY_TYPES, MDRRMO_TRANSPORT_OUTCOMES } from '../../shared/mdrrmoDetailedStatistics';

describe('approved MDRRMO statistical dimensions', () => {
  it('projects only whitelisted dimensions and removes patient identity and clinical content', () => {
    const result = extractMdrrmoStatistics({
      time_call: '15:04', areaType: 'Residential', facilityType: 'Hospital', transportOutcome: 'Transported',
      facilityName: 'Private facility name', narrative: 'Private narrative', incidentLocation: 'Private address',
      patients: [{ id: 'private-id', name: 'Private name', address: 'Private patient address', age: '34', sex: 'F',
        medications: 'Private medicine', chiefComplaint: 'Private condition' }],
    }, 1);
    expect(result).toMatchObject({ timeOfCall: '15:04', areaType: 'Residential', facilityType: 'Hospital', transportOutcome: 'Transported',
      patientDemographics: [{ ageYears: 34, sex: 'Female' }] });
    expect(result.patientDemographics![0].clinical).toEqual({ woundCare: null, immobilization: null, dcap: null,
      bodyParts: null, illness: null, illnessImpression: null });
    expect(JSON.stringify(result)).not.toContain('Private');
    expect(JSON.stringify(result)).not.toContain('private-id');
  });

  it('recognizes only the recorded enum choices and aliases None to on-site treatment', () => {
    for (const areaType of MDRRMO_AREA_TYPES) expect(extractMdrrmoStatistics({ area_type: areaType.toLowerCase() }, 0).areaType).toBe(areaType);
    for (const facilityType of MDRRMO_FACILITY_TYPES) expect(extractMdrrmoStatistics({ facility_type: facilityType.toLowerCase() }, 0).facilityType).toBe(facilityType);
    for (const transportOutcome of MDRRMO_TRANSPORT_OUTCOMES) expect(extractMdrrmoStatistics({ transport_outcome: transportOutcome.toUpperCase() }, 0).transportOutcome).toBe(transportOutcome);
    expect(extractMdrrmoStatistics({ facilityType: ' None ' }, 0).facilityType).toBe('On-site treatment');
    expect(extractMdrrmoStatistics({ areaType: 'National road', facilityType: 'Hospital near Daet', transportOutcome: 'Likely transported' }, null))
      .toMatchObject({ areaType: null, facilityType: null, transportOutcome: null });
  });

  it('does not infer transport from a receiving facility, times, nature of call or free text', () => {
    const result = extractMdrrmoStatistics({ facilityType: 'Hospital', facilityName: 'A hospital', time_facility: '11:00',
      natureOfCall: 'Transfer', narrative: 'Transported to the hospital', created_at: '2026-10-26T11:00:00Z' }, null);
    expect(result.transportOutcome).toBeNull();
    expect(result.timeOfCall).toBeNull();
  });

  it.each([
    ['00:00', '00:00'], ['7:04', '07:04'], ['23:59', '23:59'], ['12:00 AM', '00:00'], ['12:00PM', '12:00'],
    ['1:05 pm', '13:05'], [' 09:04 ', '09:04'], ['11:59 am', '11:59'],
  ])('normalizes a valid recorded call time %s', (input, expected) => {
    expect(extractMdrrmoStatistics({ timeCall: input }, null).timeOfCall).toBe(expected);
  });

  it.each(['24:00', '12:60', '00:30 AM', '13:00 PM', '9:5 PM', '2026-10-26T11:00:00Z', '', 'nine am', 900])(
    'leaves invalid call time %s unknown', input => {
      expect(extractMdrrmoStatistics({ time_call: input }, null).timeOfCall).toBeNull();
    });

  it('decodes at most three layers and uses exactly the first readable patient array', () => {
    const rows = [{ age: '0', sex: 'm' }, { age: 120, gender: 'female' }];
    const encoded = JSON.stringify(JSON.stringify(JSON.stringify(rows)));
    expect(extractMdrrmoStatistics({ patients: encoded, patients_data: rows }, 2).patientDemographics)
      .toEqual([{ ageYears: 0, sex: 'Male' }, { ageYears: 120, sex: 'Female' }]);
    expect(extractMdrrmoStatistics({ patients: 'not-json', patients_data: JSON.stringify(rows) }, 2).patientDemographics).toHaveLength(2);
    expect(extractMdrrmoStatistics({ patients: [], patients_data: rows }, 2).patientDemographics).toEqual([]);
    expect(extractMdrrmoStatistics({ patients: JSON.stringify(encoded) }, null).patientDemographics).toBeNull();
  });

  it('does not count default-only templates but retains anonymized patients with recorded clinical data', () => {
    const patients = [{ id: 'default', name: '', age: '', sex: '', vitals: { bp: '' } },
      { id: 'unknown', name: 'Unknown', age: 'n/a', sex: 'Not specified' },
      { id: 'real', chief_complaint: 'A recorded complaint' }];
    expect(extractMdrrmoStatistics({ patients }, 1).patientDemographics).toMatchObject([{ ageYears: null, sex: null }]);
    expect(extractMdrrmoStatistics({ patients: patients.slice(0, 2) }, null).patientDemographics).toBeNull();
    expect(extractMdrrmoStatistics({ patients: patients.slice(0, 2) }, 2).patientDemographics).toEqual([]);
  });

  it('reconciles with the reviewed total without fabricating missing patient rows', () => {
    const patients = [{ age: 20, sex: 'M' }, { age: 30, sex: 'F' }];
    expect(extractMdrrmoStatistics({ patients }, 0).patientDemographics).toEqual([]);
    expect(extractMdrrmoStatistics({ patients }, 1).patientDemographics).toEqual([{ ageYears: 20, sex: 'Male' }]);
    expect(extractMdrrmoStatistics({ patients }, 5).patientDemographics).toHaveLength(2);
    expect(extractMdrrmoStatistics({}, 5).patientDemographics).toEqual([]);
    expect(extractMdrrmoStatistics({}, null).patientDemographics).toBeNull();
  });

  it('accepts only integer ages in years and exact male/female aliases', () => {
    const patients = [
      { age: ' ', sex: 'other' }, { age: '2 months', sex: 'male patient' }, { age: 2.5, sex: 'woman' },
      { age: '-1', sex: 'boy' }, { age: '121', sex: true }, { age: true, sex: 1 },
      { age: '1e2', sex: 'unknown' }, { age: '30.0', sex: 'f' }, { age: '001', sex: ' FEMALE ' },
    ].map(patient => ({ name: 'A patient', ...patient }));
    const result = extractMdrrmoStatistics({ patients }, patients.length).patientDemographics!;
    expect(result.map(patient => patient.ageYears)).toEqual([null, null, null, null, null, null, null, null, 1]);
    expect(result.map(patient => patient.sex)).toEqual([null, null, null, null, null, null, null, 'Female', 'Female']);
  });

  it('maps only exact existing clinical choices to matching original-template labels', () => {
    const patients = [{ age: 20, manage_wound: 'Dressing & Bandaging', manage_immob: 'Backboard',
      injury_type: '(F) Fracture, (S) Swelling', affected_body_parts: 'Left Shoulder, Right Arm (Upper)', chiefComplaint: 'Seizure' },
    { age: 21, manageWound: 'Cleaning & Disinfecting', manageImmob: 'Splint', chief_complaint: 'Cardiac' },
    { age: 22, manageWound: 'Tourniquet', manageImmob: 'C-Collar', chiefComplaint: 'OB' }];
    const result = extractMdrrmoStatistics({ patients }, 3).patientDemographics!;
    expect(result[0].clinical).toEqual({ woundCare: ['DRESSING & BANDAGING'], immobilization: ['SPINE BOARD'],
      dcap: ['Fracture', 'Swelling'], bodyParts: ['Shoulder Left', 'Arm Right'], illness: null, illnessImpression: ['SEIZURES'] });
    expect(result[1].clinical).toMatchObject({ woundCare: ['CLEANING'], immobilization: ['SPLINTS'], illness: ['CARDIAC'], illnessImpression: null });
    expect(result[2].clinical).toMatchObject({ woundCare: ['BLEEDING CONTROL'], immobilization: ['C-COLLAR'], illness: ['OBS/GYNAE'] });
  });

  it('keeps explicit None distinct from missing or partly unrecognized clinical choices', () => {
    const patients = [{ age: 1, manageWound: 'None', manageImmob: 'None', injuryType: 'None / Not Applicable', affectedBodyParts: 'None' },
      { age: 2, manageWound: 'Bandage, private narrative', manageImmob: 'C-Spine Control',
        affectedBodyParts: 'Head/Neck', injuryType: '(W) Wounds/Laceration', chiefComplaint: 'Alcohol' },
      { age: 3, manageWound: 'None, Bandage', affectedBodyParts: 'constructor', chiefComplaint: 'Behavioral' }];
    const result = extractMdrrmoStatistics({ patients }, 3).patientDemographics!;
    expect(result[0].clinical).toMatchObject({ woundCare: [], immobilization: [], dcap: [], bodyParts: [] });
    expect(result[1].clinical).toEqual({ woundCare: null, immobilization: null, dcap: null, bodyParts: null, illness: null, illnessImpression: null });
    expect(result[2].clinical).toMatchObject({ woundCare: null, bodyParts: null, illnessImpression: null });
    expect(JSON.stringify(result)).not.toContain('private narrative');
  });

  it('exports only canonical geography from exact address tokens with an explicit Camarines Norte province', () => {
    const result = extractMdrrmoStatistics({ incidentLocation: 'Private landmark, Bagasbas, Daet, Camarines Norte',
      patients: [{ name: 'Private name', address: 'Private street, San Jose, Talisay, Camarines Norte' }] }, 1);
    expect(result.incidentGeography).toEqual({ province: 'Camarines Norte', municipality: 'Daet', barangay: 'Bagasbas' });
    expect(result.patientDemographics![0].residenceGeography).toEqual({ province: 'Camarines Norte', municipality: 'Talisay', barangay: 'San Jose' });
    expect(JSON.stringify(result)).not.toContain('Private');
    expect(extractMdrrmoStatistics({ incidentLocation: 'Bagasbas, Daet Road, Camarines Norte' }, 0).incidentGeography)
      .toEqual({ province: 'Camarines Norte', municipality: null, barangay: null });
    expect(extractMdrrmoStatistics({ incidentLocation: 'San Jose, Daet, Talisay, Camarines Norte' }, 0).incidentGeography)
      .toEqual({ province: 'Camarines Norte', municipality: null, barangay: null });
  });

  it('rejects foreign or missing provinces and validates explicit structured geography', () => {
    for (const incidentLocation of ['Bagasbas, Daet', 'Bagasbas, Daet, Camarines Sur', 'Daet, Hà Nội']) {
      expect(extractMdrrmoStatistics({ incidentLocation }, 0).incidentGeography).toBeUndefined();
    }
    expect(extractMdrrmoStatistics({ incidentGeography: { province: 'Camarines Sur', municipality: 'Daet', barangay: 'Bagasbas' } }, 0).incidentGeography).toBeUndefined();
    expect(extractMdrrmoStatistics({ incidentGeography: { province: 'Camarines Norte', municipality: 'Daet', barangay: 'San Jose' } }, 0).incidentGeography)
      .toEqual({ province: 'Camarines Norte', municipality: 'Daet', barangay: null });
    expect(extractMdrrmoStatistics({ incident_province: 'Camarines Norte', incident_municipality: 'Daet', incident_barangay: 'Bagasbas' }, 0).incidentGeography)
      .toEqual({ province: 'Camarines Norte', municipality: 'Daet', barangay: 'Bagasbas' });
  });
});
