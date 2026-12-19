import {describe,it,expect} from 'vitest';
import ExcelJS from 'exceljs';
import {cleanBfpStatistics,bfpTables} from '../../shared/bfpReporting';
import {studioRecord} from '../../main/reportStudioData';
import {studioWorkbook} from '../../main/reportStudioExport';
import {REPORT_PRESETS,type StudioData} from '../../shared/reportStudio';
const record=(stats:any={},details:any={})=>studioRecord({id:'sample',created_at:'2026-01-31T16:01:00Z'},{completed_at:'2026-02-02',report_details:{...details,bfp_statistics:stats}},'Sample','BFP');
const data:StudioData={scope:'Synthetic BFP',fromDate:'2026-01-01',toDate:'2026-03-31',generatedAt:'2026-04-01',records:[]};
describe('BFP operations report',()=>{
 it('accepts verified choices and zero without fabricating legacy findings',()=>{
  expect(cleanBfpStatistics({operation:'Fire',civilianInjured:'0',civilianDeaths:-1,vehicle:'invented',token:'secret'})).toEqual({operation:'Fire',civilianInjured:0});
  expect(record({}, {classOfFire:'A',alarmType:'1st alarm',victims_count:10})).toMatchObject({fireGroup:null,arrivalAlarm:null,civilianInjured:null,operation:null});
 });
 it('parses formatted damage and measures call to arrival across midnight',()=>{
  expect(record({callReceivedAt:'2026-02-01T23:58:00+08:00',sceneArrivalAt:'2026-02-02T00:05:00+08:00'},{estimatedDamage:'500,000.50'})).toMatchObject({damage:500000.5,responseMinutes:7});
  expect(record({callReceivedAt:'2026-02-02T00:05:00+08:00',sceneArrivalAt:'2026-02-01T23:58:00+08:00'}).responseMinutes).toBeNull();
  expect(record({}, {estimatedDamage:'5,00'}).damage).toBeNull();
 });
 it('separates fire and rescue, tracks missing classification and partial totals',()=>{
  const tables=bfpTables({...data,records:[record({operation:'Fire',civilianInjured:0}),record({operation:'Fire'}),record({operation:'Technical rescue',civilianInjured:9}),record()]},'month');
  expect(tables[0].rows.find(r=>r[0]==='Response type not recorded')).toEqual(['Response type not recorded',0,1,0,1]);
  expect(tables.find(t=>t.name==='Losses and casualties')!.rows.find(r=>r[0]==='Civilians injured')!.at(-1)).toBe('≥0');
  expect(tables.find(t=>t.name==='Rescue outcomes')!.rows.find(r=>r[0]==='Civilians injured')!.at(-1)).toBe(9);
  expect(tables[1].note).toContain('1 BFP report has no response type recorded');
 });
 it('exports all 11 summaries and supporting records with numeric amounts',async()=>{
  const wb=new ExcelJS.Workbook();await wb.xlsx.load(await studioWorkbook({...data,records:[record({operation:'Fire'},{estimatedDamage:'500,000'})]},REPORT_PRESETS[2]) as any);
  expect(wb.worksheets).toHaveLength(13);expect(wb.getWorksheet('Damage, injuries and deaths')!.getCell('C11').value).toBe(500000);
  expect(wb.getWorksheet('Missing details')!.getCell('C17').numFmt).toBe('#,##0');expect(wb.getWorksheet('Alarm level on arrival')).toBeTruthy();expect(wb.getWorksheet('Incident list')).toBeTruthy();
 });
 it('combines selected summary tables with compact report headers and a separate register',async()=>{
  const wb=new ExcelJS.Workbook();await wb.xlsx.load(await studioWorkbook({...data,records:[record({operation:'Fire',civilianInjured:0},{estimatedDamage:500000})]},REPORT_PRESETS[2],{worksheetLayout:'combined',sheets:['Operations','Losses and casualties','Incident register']}) as any);
  expect(wb.worksheets.map(s=>s.name)).toEqual(['Report','Incident list']);
  const report=wb.getWorksheet('Report')!;const values:any[]=[];report.eachRow(r=>r.eachCell(c=>values.push(c.value)));
  expect(values).toContain('1. Response overview');expect(values).toContain('2. Damage, injuries and deaths');expect(values).toContain(500000);
  expect(report.getCell('B2').value).toBe('BUREAU OF FIRE PROTECTION');expect(report.getCell('B10').border.bottom?.style).toBe('thin');
  expect(report.getRow(7).height).toBeLessThan(30);expect(report.pageSetup.fitToWidth).toBe(1);expect(report.pageSetup.printArea).toBeTruthy();
 });
 it('rejects unknown, empty or duplicate table selections and invalid layout',async()=>{
  for(const sheets of [[],['Unknown'],['Operations','Operations']])await expect(studioWorkbook(data,REPORT_PRESETS[2],{sheets})).rejects.toThrow('valid report table');
  await expect(studioWorkbook(data,REPORT_PRESETS[2],{worksheetLayout:'invalid' as any})).rejects.toThrow('valid Excel layout');
 });

});
