import { describe,it,expect,vi } from 'vitest';
import ExcelJS from 'exceljs';
import {REPORT_PRESETS,reportTable,studioTables,validateStudioRequest,type StudioData} from '../../shared/reportStudio';
import {studioRecord,loadReportStudio,recordCategoryTokens} from '../../main/reportStudioData';
import {studioWorkbook,studioCsv,studioHtml} from '../../main/reportStudioExport';
const incident={id:'i1',incident_reference:'INC-1',created_at:'2026-01-31T16:01:00Z',assigned_station_id:10,status:'closed'};
const record=(details:any)=>studioRecord(incident,{completed_at:'2026-03-01T00:00:00Z',report_details:details},'Daet','MDRRMO');
const data:StudioData={scope:'Daet',fromDate:'2026-01-01',toDate:'2026-03-31',generatedAt:'2026-04-01',records:[record({tally_category:'fire_incident',patients_count:2}),record({tally_category:'fire_incident'})]};
const request={fromDate:data.fromDate,toDate:data.toDate,template:REPORT_PRESETS[0]};
describe('report studio totals and exports',()=>{
 it('rejects impossible dates, unknown keys and duplicate columns',()=>{
  expect(()=>validateStudioRequest({...request,fromDate:'2026-02-30'})).toThrow();
  expect(()=>validateStudioRequest({...request,template:{...request.template,columns:[{key:'auth_token',label:'Token'}]}})).toThrow();
  expect(()=>validateStudioRequest({...request,template:{...request.template,columns:[request.template.columns[0],request.template.columns[0]]}})).toThrow();
 });
 it('keeps missing, zero, and published findings separate from AI or resident allegations',()=>{
  const r=studioRecord({...incident,description:'Resident claim',ai_status:'fire'}, {completed_at:'2026-03-01',report_details:JSON.stringify({patients_count:'0',rootCause:'Under investigation',estimatedDamage:'unknown',alarmType:'First alarm',suspects_data:[{name:'Private person'}]})},'Daet','BFP');
  expect(r).toMatchObject({received:'2026-02-01 00:01:00',patients:0,damage:null,category:null,cause:'Under investigation',alarm:'First alarm',narrative:null});expect(JSON.stringify(r)).not.toContain('Private person');
 });
 it('keeps every month and standard MDRRMO category, with partial totals',()=>{
  const t={...REPORT_PRESETS[3],layout:'matrix' as const,metric:'patients' as const};const table=reportTable(data,t);
  expect(table.headers).toContain('Drowning Incident');expect(table.rows).toHaveLength(4);
  expect(table.rows[0].at(-1)).toBe(0);expect(table.rows[1].at(-1)).toBe('≥2');expect(table.rows[3].at(-1)).toBe('≥2');
  expect(reportTable({...data,records:[record({patients_count:null})]},t).rows[1].at(-1)).toBeNull();
 });
 it('groups BFP by recorded fire class without treating it as incident type',()=>{
  const table=reportTable({...data,records:[record({classOfFire:'Class A',estimatedDamage:500})]},{...REPORT_PRESETS[2],layout:'matrix',dimension:'fireClass',group:'quarter',metric:'damage'});
  expect(table.headers).toContain('Class A');expect(table.rows[0]).toEqual(['2026 Q1',500,500]);
 });
 it('neutralizes CSV formulas and preserves quoted commas and newlines',()=>{
  const r=record({narrative:'=1+1\n"test",'});const csv=studioCsv({...data,records:[r]},{...REPORT_PRESETS[0],columns:[{key:'narrative',label:'Narrative'}]}).toString();expect(csv).toContain("'=1+1");expect(csv).toContain('""test""');
 });
 it('exports the selected CSV worksheet rather than another summary',()=>{
  const bytes=studioCsv(data,{...REPORT_PRESETS[3],layout:'matrix'},'Incident register').toString();
  expect(bytes).toContain('Incident number');expect(bytes).toContain('INC-1');
  expect(()=>studioCsv(data,REPORT_PRESETS[0],'Invented sheet')).toThrow('valid report table');
 });
 it('puts multiple selected tables into one CSV without unselected tables',()=>{
  const csv=studioCsv(data,{...REPORT_PRESETS[3],layout:'matrix'},['Summary','Incident register']).toString();
  expect(csv).toContain('"Incident totals"');expect(csv).toContain('"Incident list"');expect(csv).not.toContain('"Missing report details"');
 });
 it('applies the same numeric sort in the incident list, Excel and CSV', async () => {
  const records = [
   { ...data.records[0], reference: 'INC-1', victims: null },
   { ...data.records[0], reference: 'INC-2', victims: 2 },
   { ...data.records[0], reference: 'INC-10', victims: 10 },
   { ...data.records[0], reference: 'INC-0', victims: 0 },
  ];
  const input = { ...data, records };
  const template = validateStudioRequest({
   ...request, template: { ...request.template, sort: { field: 'victims', direction: 'desc' } },
  }).template;
  const expected = ['INC-10', 'INC-2', 'INC-0', 'INC-1'];
  expect(studioTables(input, template)[0].rows.map(row => row[0])).toEqual(expected);
  expect(studioTables(input, { ...template, sort: { field: 'victims', direction: 'asc' } })[0].rows.map(row => row[0]))
   .toEqual(['INC-0', 'INC-2', 'INC-10', 'INC-1']);
  const csv = studioCsv(input, template, 'Incident register').toString();
  expect(csv.split(/\r?\n/).map(line => line.match(/^"?(INC-\d+)/)?.[1]).filter(Boolean)).toEqual(expected);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await studioWorkbook(input, template) as any);
  const sheet = workbook.getWorksheet('Incident list')!;
  expect(expected.map((_, index) => sheet.getCell(index + 11, 2).value)).toEqual(expected);
  expect(input.records).toEqual(records);
  expect(() => validateStudioRequest({ ...request, template: { ...template, sort: { field: 'unknown', direction: 'asc' } } })).toThrow('sort order');
 });
 it('writes readable native Excel sheets with typed numbers and coverage',async()=>{
  const wb=new ExcelJS.Workbook();await wb.xlsx.load(await studioWorkbook(data,{...REPORT_PRESETS[3],layout:'matrix',metric:'patients'}) as any);
  expect(wb.worksheets.map(s=>s.name)).toEqual(['Incident totals','Incident list','Missing details']);
  expect(wb.getWorksheet('Incident totals')!.getRow(14).values).toContain('≥2');expect(wb.getWorksheet('Incident list')!.getCell('E11').value).toBe(2);
  expect(wb.getWorksheet('Incident list')!.views[0]).toMatchObject({state:'frozen',ySplit:10});
 });

 it('exports a single Grand total table with zero breakdown and CSV/PDF metadata', async () => {
  const grandTemplate = { ...REPORT_PRESETS[2], contentMode: 'grand_total' as const };
  const fireData: StudioData = {
   scope: 'Daet Fire Station', fromDate: '2026-11-23', toDate: '2026-11-27', generatedAt: '2026-11-27',
   dateBasis: 'received', includeUnpublished: false,
   records: [
    studioRecord(incident, { completed_at: '2026-11-24T00:00:00Z', report_details: { fireLocation: 'Verified Fire St', classOfFire: 'Class A', alarmType: '1st Alarm' } }, 'Daet Fire Station', 'BFP'),
   ],
  };
  const tables = studioTables(fireData, grandTemplate);
  expect(tables).toHaveLength(1);
  expect(tables[0].name).toBe('Grand total');
  expect(tables[0].rows).toHaveLength(1);
  expect(tables[0].rows[0].at(-1)).toBe(1);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await studioWorkbook(fireData, grandTemplate) as any);
  expect(wb.worksheets.map(s => s.name)).toEqual(['Grand total']);

  const csv = studioCsv(fireData, grandTemplate).toString();
  expect(csv).toContain('Reporting period');
  expect(csv).toContain('2026-11-23 to 2026-11-27');
  expect(csv).toContain('Published final reports only');
  expect(csv).toContain('"Total incidents","1"');

  const html = studioHtml(fireData, grandTemplate);
  expect(html).toContain('Grand total');
  expect(html).toContain('Daet Fire Station');
  expect(html).not.toContain('Types of fire');
 });

 it('omits overall total row and column in matrix breakdown when includeTotals is false', () => {
  const t = { ...REPORT_PRESETS[3], layout: 'matrix' as const, includeTotals: false };
  const table = reportTable(data, t);
  expect(table.headers).not.toContain('Total');
  expect(table.rows.map(r => r[0])).not.toContain('Total');
  expect(studioTables(data, t).map(s => s.name)).not.toContain('Grand total');
  expect(studioTables(data, { ...t, includeGrandTotalSheet: true }).map(s => s.name)[0]).toBe('Grand total');
 });

 it('matches legacy BFP fire filters without fabricating operation, splits PNP multi-types, preserves MDRRMO disaster fields, and prefers reviewed locations', () => {
  const bfp = studioRecord({ ...incident, location_address: 'Old intake address' }, {
   completed_at: '2026-03-01T00:00:00Z',
   report_details: { fireLocation: 'Reviewed Fire Rd', classOfFire: 'Class B', alarmType: '2nd Alarm' },
  }, 'BFP Daet', 'BFP');
  expect(bfp.operation).toBeNull();
  expect(recordCategoryTokens(bfp)).toContain('Fire');
  expect(bfp.location).toBe('Reviewed Fire Rd');

  const pnp = studioRecord(incident, {
   completed_at: '2026-03-01T00:00:00Z',
   report_details: { incident_types: ['Theft', 'Trespassing'], actions_taken: 'Apprehended suspect', outcome: 'Referred to prosecutor', casualties_count: '2' },
  }, 'PNP Daet', 'PNP');
  expect(pnp.category).toBe('Theft, Trespassing');
  expect(pnp.actions).toBe('Apprehended suspect');
  expect(pnp.outcome).toBe('Referred to prosecutor');
  expect(pnp.casualties).toBe(2);

  const pnpBreakdown = reportTable({ ...data, records: [pnp] }, { ...REPORT_PRESETS[1], layout: 'matrix', group: 'category', includeTotals: false });
  expect(pnpBreakdown.rows.map(r => r[0])).toEqual(['Theft', 'Trespassing']);
  expect(studioTables({ ...data, records: [pnp] }, { ...REPORT_PRESETS[1], contentMode: 'grand_total' })[0].rows[0].at(-1)).toBe(1);

  const disaster = studioRecord({ ...incident, location_address: 'Old street' }, {
   completed_at: '2026-03-01T00:00:00Z',
   report_details: { report_type: 'DISASTER', disaster_type: 'Flood', tally_category: 'special_cases', affected_area: 'Brgy. VIII, Daet', individuals_affected: 45, families_affected: 12, casualties_missing: 1 },
  }, 'MDRRMO Daet', 'MDRRMO');
  expect(disaster.category).toBe('Flood');
  expect(disaster.location).toBe('Brgy. VIII, Daet');
  expect(disaster.individuals).toBe(45);
  expect(disaster.victims).toBe(45);
  expect(disaster.families).toBe(12);
  expect(disaster.missing).toBe(1);
 });

 it('populates BFP injured, deaths, and category from bfp_statistics and fire class fallbacks', () => {
  const structuralFire = studioRecord(incident, {
   completed_at: '2026-03-01T00:00:00Z',
   report_details: {
    classOfFire: 'Class A',
    bfp_statistics: {
     operation: 'Fire',
     fireGroup: 'Structural',
     civilianInjured: 2,
     firefighterInjured: null,
     civilianDeaths: 0,
     firefighterDeaths: 0,
    },
   },
  }, 'BFP Daet', 'BFP');
  expect(structuralFire.injured).toBe(2);
  expect(structuralFire.deaths).toBe(0);
  expect(structuralFire.category).toBe('Structural');

  const rescue = studioRecord(incident, {
   completed_at: '2026-03-01T00:00:00Z',
   report_details: {
    bfp_statistics: {
     operation: 'Technical rescue',
     rescueType: 'Road traffic accident',
     civilianInjured: 1,
     firefighterInjured: 1,
     civilianDeaths: 1,
     firefighterDeaths: 2,
    },
   },
  }, 'BFP Daet', 'bfp');
  expect(rescue.injured).toBe(2);
  expect(rescue.deaths).toBe(3);
  expect(rescue.category).toBe('Road traffic accident');

  const legacyFireClassOnly = studioRecord(incident, {
   completed_at: '2026-03-01T00:00:00Z',
   report_details: { classOfFire: 'Class C' },
  }, 'BFP Daet', 'BFP');
  expect(legacyFireClassOnly.injured).toBeNull();
  expect(legacyFireClassOnly.deaths).toBeNull();
  expect(legacyFireClassOnly.category).toBe('Class C');
 });
});
function client(rows:any[],role='Chief',disabled=false){
 const from=vi.fn((table:string)=>{let source:any[]=table==='profiles'?[{id:'actor',role,account_disabled:disabled,station_id:10,agency_id:1}]:table==='agencies'?[{id:1,short_name:'MDRRMO'}]:table==='agency_stations'?[{id:10,agency_id:1,name:'Daet'},{id:11,agency_id:1,name:'Other'}]:rows;
 const q:any={select:()=>q,eq:()=>q,in:()=>q,gte:()=>q,lt:()=>q,order:()=>q,range:async(a:number,b:number)=>({data:source.slice(a,b+1),error:null}),single:async()=>({data:source[0],error:null})};return q;});return {auth:{getUser:async()=>({data:{user:{id:'actor'}},error:null})},from} as any;
}
describe('report studio data access',()=>{
 const row=(id:string,station=10,when='2026-03-01T00:00:00Z')=>({id,incident_id:id,completed_at:when,report_details:{patients_count:1},incidents:{...incident,id,assigned_station_id:station}});
 it('applies station and published-type filters and rejects stations outside the actor scope',async()=>{
  const rows=[{...row('1'),report_details:{tally_category:'fire_incident'}},{...row('2'),report_details:{tally_category:'medical_attention'}},row('3',11)];
  const result=await loadReportStudio(client(rows),{...request,stationId:10,category:'Fire Incident'});
  expect(result.records.map(r=>r.reference)).toHaveLength(1);expect(result.records[0].category).toBe('Fire Incident');
  await expect(loadReportStudio(client(rows),{...request,stationId:11})).rejects.toThrow('reporting access');
 });
 it('rejects disabled and responder accounts before querying report data',async()=>{
  await expect(loadReportStudio(client([],'FieldOfficer'),request)).rejects.toThrow('active');await expect(loadReportStudio(client([],'Chief',true),request)).rejects.toThrow('active');
 });
 it('rechecks station, publication, date, identity and deduplicates latest',async()=>{
  const rows=[row('1'),row('2',11),row('3',10,''),{...row('4'),incidents:{...incident,id:'4',created_at:'2025-01-01'}},row('1',10,'2026-04-01T00:00:00Z')];
  const result=await loadReportStudio(client(rows),request);expect(result.records).toHaveLength(1);expect(result.records[0].published).toBe('2026-04-01 08:00:00');
 });
 it('reads all pages without silent truncation',async()=>{const result=await loadReportStudio(client(Array.from({length:1001},(_,i)=>row(String(i)))),request);expect(result.records).toHaveLength(1001);});

 it('filters by published date basis, honors published_station_id, and splits multi-type filters', async () => {
  const rows = [
   { ...row('p1', 11, '2026-03-05T02:00:00Z'), report_details: { published_station_id: 10, incident_types: ['Theft', 'Trespassing'] }, incidents: { ...incident, id: 'p1', assigned_station_id: 11, created_at: '2025-12-20T00:00:00Z' } },
   { ...row('p2', 10, '2026-04-05T02:00:00Z'), report_details: { incident_type: 'Theft' }, incidents: { ...incident, id: 'p2', assigned_station_id: 10, created_at: '2026-02-10T00:00:00Z' } },
  ];
  const result = await loadReportStudio(client(rows), {
   fromDate: '2026-03-01', toDate: '2026-03-31',
   dateBasis: 'published', category: 'Theft',
   template: { ...REPORT_PRESETS[0], agency: 'all' },
  });
  expect(result.records.map(r => r.reference)).toEqual(['INC-1']);
  expect(result.dateBasis).toBe('published');
  expect(result.availableCategories).toContain('Theft');
 });

 it('includes unpublished non-rejected incidents when includeUnpublished is true while excluding rejected ones', async () => {
  const incidentsTable = [
   { id: 'u1', incident_reference: 'INC-U1', created_at: '2026-02-05T02:00:00Z', assigned_station_id: 10, status: 'resolved', agency_type: 'mdrrmo', location_address: 'Daet' },
   { id: 'u2', incident_reference: 'INC-U2', created_at: '2026-02-06T02:00:00Z', assigned_station_id: 10, status: 'rejected', agency_type: 'mdrrmo', location_address: 'Daet' },
  ];
  const from = vi.fn((table: string) => {
   const source: any[] = table === 'profiles' ? [{ id: 'actor', role: 'Chief', account_disabled: false, station_id: 10, agency_id: 1 }]
    : table === 'agencies' ? [{ id: 1, short_name: 'MDRRMO' }]
    : table === 'agency_stations' ? [{ id: 10, agency_id: 1, name: 'Daet' }]
    : table === 'incidents' ? incidentsTable
    : table === 'final_report_drafts' ? [{ incident_id: 'u1', draft_details: { tally_category: 'medical_attention' } }]
    : [];
   const q: any = { select: () => q, eq: () => q, neq: () => q, in: () => q, gte: () => q, lt: () => q, order: () => q, range: async (a: number, b: number) => ({ data: source.slice(a, b + 1), error: null }), single: async () => ({ data: source[0], error: null }) };
   return q;
  });
  const result = await loadReportStudio({ auth: { getUser: async () => ({ data: { user: { id: 'actor' } }, error: null }) }, from } as any, {
   ...request, includeUnpublished: true,
  });
  expect(result.includeUnpublished).toBe(true);
  expect(result.records).toHaveLength(1);
  expect(result.records[0]).toMatchObject({ reference: 'INC-U1', category: 'Medical Attention', publicationStatus: 'Draft (unpublished)' });
 });
});
