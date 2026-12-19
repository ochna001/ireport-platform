import { describe, expect, it, vi } from 'vitest';
import { loadMdrrmoTallyData } from '../../main/mdrrmoTallyData';

const request = { fromDate: '2026-01-01', toDate: '2026-12-31' };
const chief = { id: 'actor', role: 'Chief', agency_id: 1, station_id: 10, account_disabled: false };
const agencies = [
  { id: 1, name: 'Disaster Office', short_name: 'MDRRMO', report_template: 'mdrrmo' },
  { id: 2, name: 'Fire Office', short_name: 'BFP', report_template: 'bfp' },
  { id: 3, name: 'Provincial Disaster Office', short_name: 'PDRRMO', report_template: 'general' },
  { id: 4, name: 'Custom Rescue', short_name: 'CUSTOM', report_template: 'mdrrmo' },
];
const stations = [
  { id: 10, agency_id: 1, name: 'MDRRMO Daet' },
  { id: 11, agency_id: 1, name: 'MDRRMO Talisay' },
  { id: 20, agency_id: 2, name: 'Fire Station' },
  { id: 30, agency_id: 3, name: 'Provincial Rescue' },
  { id: 40, agency_id: 4, name: 'Custom Rescue Station' },
];

function report(id: string, details: unknown = {}, stationId = 10, reportedAt = '2026-06-01T00:00:00Z') {
  return { id: Number(id.replace(/\D/g, '')) || 1, incident_id: id, report_details: details,
    completed_at: '2026-06-02T00:00:00Z', approved_at: '2026-06-02T01:00:00Z',
    incidents: { id, incident_reference: `INC-${id}`, short_code: id, created_at: reportedAt, assigned_station_id: stationId } };
}

function fakeClient(rows: any[], profile: any = chief, authenticated = true) {
  const queries: Array<{ table: string; fields?: string; ranges: number[][] }> = [];
  const tables: Record<string, any[]> = { profiles: profile ? [profile] : [], agencies, agency_stations: stations, final_reports: rows };
  const client: any = {
    queries,
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: authenticated ? { id: 'actor' } : null }, error: null }) },
    from: vi.fn((table: string) => {
      if (!tables[table]) throw new Error(`Unexpected table: ${table}`);
      const entry = { table, ranges: [] as number[][], fields: '' };
      queries.push(entry);
      const filters: Array<(row: any) => boolean> = [];
      let sort: string | undefined;
      const value = (row: any, key: string): any => key.split('.').reduce((item, part) => item?.[part], row);
      const filtered = () => {
        const data = tables[table].filter(row => filters.every(filter => filter(row)));
        return sort ? [...data].sort((a, b) => a[sort!] < b[sort!] ? -1 : a[sort!] > b[sort!] ? 1 : 0) : data;
      };
      const chain: any = {
        select: (fields: string) => { entry.fields = fields; return chain; },
        eq: (key: string, expected: unknown) => { filters.push(row => value(row, key) === expected); return chain; },
        in: (key: string, expected: unknown[]) => { filters.push(row => expected.includes(value(row, key))); return chain; },
        gte: (key: string, expected: string) => { filters.push(row => Date.parse(value(row, key)) >= Date.parse(expected)); return chain; },
        lt: (key: string, expected: string) => { filters.push(row => Date.parse(value(row, key)) < Date.parse(expected)); return chain; },
        order: (key: string) => { sort = key; return chain; },
        range: async (from: number, to: number) => { entry.ranges.push([from, to]); return { data: filtered().slice(from, to + 1), error: null }; },
        single: async () => ({ data: filtered()[0] || null, error: null }),
      };
      return chain;
    }),
  };
  return client;
}

describe('published MDRRMO tally access and pagination', () => {
  it('accepts the verified PIN Admin audit identity without granting an ordinary Chief global access', async () => {
    const pin = fakeClient([report('1'), report('2', {}, 11)], { ...chief, station_id: null, agency_id: null });
    pin.auth.getUser.mockResolvedValue({ data: { user: { id: 'actor', email: 'pin-admin@system.ireport.local', app_metadata: { ireport_pin_admin: true } } }, error: null });
    expect((await loadMdrrmoTallyData(pin, request)).records).toHaveLength(2);
    pin.auth.getUser.mockResolvedValue({ data: { user: { id: 'actor', email: 'pin-admin@system.ireport.local' } }, error: null });
    await expect(loadMdrrmoTallyData(pin, request)).rejects.toThrow('MDRRMO reporting station');
  });
  it('requires an authenticated active authorized profile', async () => {
    const anonymous = fakeClient([], chief, false);
    await expect(loadMdrrmoTallyData(anonymous, request)).rejects.toThrow('Sign in');
    expect(anonymous.from).not.toHaveBeenCalled();
    await expect(loadMdrrmoTallyData(fakeClient([], { ...chief, account_disabled: true }), request)).rejects.toThrow('active');
    await expect(loadMdrrmoTallyData(fakeClient([], { ...chief, role: 'FieldOfficer' }), request)).rejects.toThrow('Only Admin');
    await expect(loadMdrrmoTallyData(fakeClient([], { ...chief, id: 'spoofed' }), request)).rejects.toThrow('verified');
  });

  it.each(['Chief', 'Desk Officer'])('locks %s scope to its verified responsible station', async role => {
    const client = fakeClient([report('1'), report('2', {}, 11), report('3', {}, 20)], { ...chief, role });
    const result = await loadMdrrmoTallyData(client, request);
    expect(result.scopeLabel).toBe('MDRRMO Daet');
    expect(result.records.map(row => row.id)).toEqual(['1']);
    await expect(loadMdrrmoTallyData(client, { ...request, stationId: 11 })).rejects.toThrow('limited');
    await expect(loadMdrrmoTallyData(fakeClient([], { ...chief, agency_id: 2 }), request)).rejects.toThrow('MDRRMO');
    await expect(loadMdrrmoTallyData(fakeClient([], { ...chief, station_id: null }), request)).rejects.toThrow('MDRRMO');
  });

  it('allows Admin all eligible agencies or one selected MDRRMO station, excluding BFP', async () => {
    const client = fakeClient([report('1'), report('2', {}, 11), report('3', {}, 20), report('4', {}, 30), report('5', {}, 40)], { ...chief, role: 'Admin', station_id: null, agency_id: null });
    expect((await loadMdrrmoTallyData(client, request)).records.map(row => row.id)).toEqual(['1', '2', '4', '5']);
    const selected = await loadMdrrmoTallyData(client, { ...request, stationId: 11 });
    expect(selected.records.map(row => row.id)).toEqual(['2']);
    expect(selected.scopeLabel).toBe('MDRRMO Talisay');
    await expect(loadMdrrmoTallyData(client, { ...request, stationId: 20 })).rejects.toThrow('MDRRMO');
  });

  it('reads beyond the PostgREST 1000-row default and deduplicates current reports', async () => {
    const rows = Array.from({ length: 1003 }, (_, index) => report(String(index + 1), { emergencyType: 'Medical', patients_count: 0 }));
    rows.push({ ...report('1', { tally_category: 'fire_incident', patients_count: 1 }), id: 2000, approved_at: '2026-06-03T00:00:00Z' });
    const client = fakeClient(rows);
    const result = await loadMdrrmoTallyData(client, request);
    expect(result.records).toHaveLength(1003);
    expect(result.records.find(row => row.id === '1')).toMatchObject({ category: 'fire_incident', patients: 1 });
    expect(client.queries.filter((query: any) => query.table === 'final_reports').map((query: any) => query.ranges[0]))
      .toEqual([[0, 999], [1000, 1999]]);
    expect(client.queries.some((query: any) => ['unit_reports', 'final_report_versions', 'incident_triage_assessments'].includes(query.table))).toBe(false);
  });

  it('applies the selected reviewed reporting category',async()=>{
    const client=fakeClient([report('fire',{tally_category:'fire_incident',patients_count:0}),report('medical',{tally_category:'medical_attention',patients_count:1})]);
    const result=await loadMdrrmoTallyData(client,{fromDate:'2026-06-01',toDate:'2026-06-30',category:'fire_incident'});
    expect(result.records.map(r=>r.id)).toEqual(['fire']);expect(result.scopeLabel).toContain('FIRE INCIDENT');
  });
  it('filters received dates at Philippine midnight, regardless of publication month', async () => {
    const client = fakeClient([
      report('before', {}, 10, '2026-05-31T15:59:59.999Z'),
      report('first', {}, 10, '2026-05-31T16:00:00Z'),
      report('last', {}, 10, '2026-06-30T15:59:59.999Z'),
      report('after', {}, 10, '2026-06-30T16:00:00Z'),
    ]);
    const result = await loadMdrrmoTallyData(client, { fromDate: '2026-06-01', toDate: '2026-06-30' });
    expect(result.records.map(row => row.id)).toEqual(['first', 'last']);
  });

  it('rejects invalid date ranges before any backend read', async () => {
    const client = fakeClient([]);
    await expect(loadMdrrmoTallyData(client, { fromDate: '2026-02-30', toDate: '2026-03-01' })).rejects.toThrow('valid');
    expect(client.from).not.toHaveBeenCalled();
  });
});

describe('reviewed tally categories and patient totals', () => {
  it('loads statistical dimensions only for the separate export and keeps the verified scope', async () => {
    const rows = [report('1', {
      emergencyType: 'Medical', time_call: '14:30', areaType: 'Residential', facilityType: 'Hospital',
      narrative: 'Private clinical account', incidentLocation: 'Private street address',
      patients: [{ name: 'Private name', address: 'Private residence', age: '12', sex: 'Male' }],
    }), report('2', { time_call: '09:00', patients: [{ name: 'Other station patient', age: '25' }] }, 11)];
    const ordinary = await loadMdrrmoTallyData(fakeClient(rows), request);
    expect(ordinary.records[0].statistics).toBeUndefined();
    const detailed = await loadMdrrmoTallyData(fakeClient(rows), request, true);
    expect(detailed.records).toHaveLength(1);
    expect(detailed.records[0].statistics).toEqual({
      timeOfCall: '14:30', areaType: 'Residential', facilityType: 'Hospital', transportOutcome: null,
      patientDemographics: [{ ageYears: 12, sex: 'Male' }],
    });
    expect(JSON.stringify(detailed)).not.toContain('Private');
    await expect(loadMdrrmoTallyData(fakeClient(rows), { ...request, stationId: 11 }, true)).rejects.toThrow('limited');
  });

  it.each([
    ['Vehicular Accident', 'vehicular_accident'], ['Medical', 'medical_attention'], ['Drowning', 'drowning_incident'],
    ['Patient Transport', 'patient_transport'], ['Open Water Incident', 'open_water_incident'],
    ['Maritime Incident', 'maritime_incident'], ['Fire Incident', 'fire_incident'], ['Special Cases', 'special_cases'],
  ])('maps the exact published type %s', async (emergencyType, category) => {
    const result = await loadMdrrmoTallyData(fakeClient([report('1', { emergencyType, patients_count: '2' })]), request);
    expect(result.records[0]).toMatchObject({ category, patients: 2 });
  });

  it('prefers the explicit approved category and leaves ambiguous types unclassified', async () => {
    const result = await loadMdrrmoTallyData(fakeClient([
      report('1', { tally_category: 'open_water_incident', emergencyType: 'Drowning', patients_count: 1 }),
      report('2', { emergencyType: 'Rescue', narrative: 'A drowning emergency', ai_type: 'drowning' }),
      report('3', { tally_category: 'invalid', emergencyType: 'Medical' }),
      report('4', { natureOfCall: 'Transfer', emergencyType: 'Other' }),
      report('5', { emergencyType: 'Trauma' }),
    ]), request);
    expect(result.records.map(row => row.category)).toEqual(['open_water_incident', null, null, null, null]);
    expect(result.records[2].issues).toContain('The published tally category is not recognized.');
  });

  it('excludes non-emergency work and uncategorized disaster assessments from the emergency tally', async () => {
    const result = await loadMdrrmoTallyData(fakeClient([
      report('1', { natureOfCall: 'Non-Emergency' }), report('2', { natureOfCall: 'Standby' }),
      report('3', { emergencyType: 'Scheduled Transport' }), report('4', { nature_of_call: 'Training' }),
      report('5', { natureOfCall: 'Transfer', tally_category: 'patient_transport' }),
      report('6', { natureOfCall: 'Emergency', narrative: 'A training boat caught fire.' }),
      report('7', { report_type: 'DISASTER', disaster_type: 'Flooding', casualties_count: 0 }),
      report('8', { report_type: 'DISASTER', disaster_type: 'Fire', tally_category: 'fire_incident', patients_count: 0 }),
      report('9', { report_type: 'DISASTER', disaster_type: 'Flooding', tally_category: 'special_cases', casualties_count: 2 }),
    ]), request);
    expect(result.excludedNonEmergency).toBe(4);
    expect(result.excludedDisaster).toBe(2);
    expect(result.records.map(row => row.id)).toEqual(['5', '6', '8']);
  });

  it('counts one bounded decoded list without doubling aliases or blank patient templates', async () => {
    const patients = [{ id: 'only-id', name: '', vitals: { bp: '' } }, { id: 'a', name: 'Sensitive patient name' }, { id: 'b', age: 0 }];
    const encoded = JSON.stringify(JSON.stringify(JSON.stringify(patients)));
    const result = await loadMdrrmoTallyData(fakeClient([report('1', {
      tally_category: 'medical_attention', patients: encoded, patients_data: patients, patients_count: '3',
      narrative: 'Sensitive clinical narrative', casualties_count: 99,
    })]), request);
    expect(result.records[0].patients).toBe(2);
    expect(result.records[0].issues).toContain('Blank patient entries were not counted.');
    expect(result.records[0].issues).toContain('The published patient count differs from its patient list.');
    expect(JSON.stringify(result)).not.toContain('Sensitive');
    expect(JSON.stringify(result)).not.toContain('casualties');
  });

  it('uses an explicit count only when no readable patient list exists; missing is unknown', async () => {
    const tooEncoded = JSON.stringify(JSON.stringify(JSON.stringify(JSON.stringify([{ name: 'A' }]))));
    const result = await loadMdrrmoTallyData(fakeClient([
      report('1', { patients_data: JSON.stringify([{ chief_complaint: 'Pain' }]) }),
      report('2', { patients_count: '0' }), report('3', { casualties_count: '12' }),
      report('4', { patients: tooEncoded, patients_count: '4' }),
      report('5', { patients_count: '-1' }), report('6', { patients: [], patients_count: 3 }),
    ]), request);
    expect(result.records.map(row => row.patients)).toEqual([1, 0, null, 4, null, null]);
    expect(result.records.find(row => row.id === '4')!.issues).toContain('A published patient list could not be read.');
    expect(result.records.find(row => row.id === '5')!.issues).toContain('The published patient count is not valid.');
  });

  it('treats empty/default-only lists as unknown unless zero is explicitly recorded', async () => {
    const blank = [{ id: 'template', name: '', age: '', vitals: { bp: '' } }];
    const result = await loadMdrrmoTallyData(fakeClient([
      report('1', { patients: blank, patients_count: 1 }),
      report('2', { patients: [] }),
      report('3', { patients: [], patients_count: '0' }),
      report('4', { patients: blank, patients_count: 0 }),
    ]), request);
    expect(result.records.map(row => row.patients)).toEqual([null, null, 0, 0]);
    expect(result.records[0].issues).toContain('The published report has no confirmed patient total.');
    expect(result.records[1].issues).toContain('The published report has no confirmed patient total.');
  });
});
