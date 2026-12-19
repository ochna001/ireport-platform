import { bfpTables } from './bfpReporting';
import { MDRRMO_TALLY_CATEGORIES } from './mdrrmoTally';
export const REPORT_FIELDS = [
  ['reference','Incident number','Incident'], ['agency','Agency','Incident'], ['station','Assigned station','Incident'],
  ['received','Report received (Philippine time)','Incident'], ['published','Date published (Philippine time)','Publication'],
  ['publicationStatus','Documentation status','Publication'],
  ['status','Response status','Incident'], ['location','Incident location','Published findings'],
  ['category','Final incident type','Published findings'], ['narrative','Final incident description','Published findings'],
  ['actions','Actions taken','Published findings'], ['outcome','Outcome / handover','Published findings'],
  ['caseNumber','Case reference number','PNP'], ['suspects','Suspects recorded','PNP'],
  ['victims','Persons affected (reported)','Published findings'], ['casualties','Reported casualties','Published findings'], ['evidence','Evidence items recorded','PNP'],
  ['operation','BFP response type','BFP'], ['fireGroup','Fire category','BFP'], ['occupancy','Building use','BFP'], ['nonStructural','Non-building fire type','BFP'], ['vehicle','Vehicle type','BFP'], ['causeGroup','Fire cause category','BFP'], ['arrivalAlarm','Alarm level on arrival','BFP'], ['rescueType','Type of rescue','BFP'],
  ['civilianInjured','Civilians injured','BFP'], ['civilianDeaths','Civilian deaths','BFP'], ['firefighterInjured','Firefighters injured','BFP'], ['firefighterDeaths','Firefighter deaths','BFP'], ['civilianRescued','Civilians rescued','BFP'], ['firefighterRescued','Firefighters rescued','BFP'], ['civilianRetrieved','Civilians retrieved','BFP'], ['firefighterRetrieved','Firefighters retrieved','BFP'], ['callReceivedAt','Call received at','BFP'], ['sceneArrivalAt','Arrived at scene','BFP'], ['responseMinutes','Call to arrival (minutes)','BFP'],
  ['fireClass','Fire class','BFP'], ['alarm','Alarm classification','BFP'], ['cause','Reported fire cause','BFP'],
  ['damage','Estimated damage (PHP)','BFP'], ['injured','Reported injuries','Published findings'], ['deaths','Reported deaths','Published findings'],
  ['patients','Patients recorded','MDRRMO'], ['facility','Receiving facility','MDRRMO'],
  ['call','Time of call','MDRRMO'], ['dispatch','Dispatch time','MDRRMO'], ['arrival','Arrival at scene','MDRRMO'],
  ['families','Families affected','MDRRMO'], ['individuals','Individuals affected','MDRRMO'], ['missing','People missing','MDRRMO'],
] as const;
export type ReportField = typeof REPORT_FIELDS[number][0];
export const REPORT_SORT_FIELDS = [
  ['received', 'Date received', 'date'],
  ['published', 'Date published', 'date'],
  ['reference', 'Incident number', 'number'],
  ['agency', 'Agency', 'text'],
  ['station', 'Assigned station', 'text'],
  ['category', 'Final incident type', 'text'],
  ['location', 'Incident location', 'text'],
  ['caseNumber', 'Case number', 'text'],
  ['victims', 'Persons affected', 'number'],
  ['casualties', 'Reported casualties', 'number'],
  ['injured', 'Reported injuries', 'number'],
  ['deaths', 'Reported deaths', 'number'],
  ['patients', 'Patients recorded', 'number'],
  ['damage', 'Estimated damage', 'number'],
] as const;
export type ReportSort = {
  field: typeof REPORT_SORT_FIELDS[number][0];
  direction: 'asc' | 'desc';
};
export const DEFAULT_REPORT_SORT: ReportSort = { field: 'received', direction: 'asc' };

export type ReportContentMode = 'tables' | 'grand_total';
export type ReportDateBasis = 'received' | 'published';

export type ReportTemplate = {
  name: string;
  agency: 'all'|'PNP'|'BFP'|'MDRRMO';
  columns: {key: ReportField; label: string}[];
  layout: 'register'|'matrix'|'bfp'|'mdrrmo';
  group: 'month'|'quarter'|'station'|'category';
  metric: 'incidents'|'patients'|'victims'|'injured'|'deaths'|'damage';
  dimension?: 'category'|'fireClass'|'alarm'|'cause';
  sort?: ReportSort;
  contentMode?: ReportContentMode;
  includeTotals?: boolean;
  includeGrandTotalSheet?: boolean;
};
export type StudioRequest = {
  fromDate: string;
  toDate: string;
  template: ReportTemplate;
  stationId?: number;
  category?: string;
  dateBasis?: ReportDateBasis;
  includeUnpublished?: boolean;
};
export type StudioRecord = Record<ReportField, string|number|null>;
export type StudioData = {
  scope: string;
  fromDate: string;
  toDate: string;
  generatedAt: string;
  records: StudioRecord[];
  dateBasis?: ReportDateBasis;
  includeUnpublished?: boolean;
  availableCategories?: string[];
};
const cols = (...keys: ReportField[]) => keys.map(key => ({key,label:REPORT_FIELDS.find(f=>f[0]===key)![1]}));
export const REPORT_PRESETS: ReportTemplate[] = [
  {name:'Published incident register',agency:'all',layout:'register',group:'month',metric:'incidents',columns:cols('reference','agency','station','received','category','location','published')},
  {name:'PNP response register',agency:'PNP',layout:'register',group:'month',metric:'incidents',columns:cols('reference','received','location','caseNumber','category','suspects','victims','casualties','evidence','actions','outcome')},
  {name:'BFP operations report',agency:'BFP',layout:'bfp',group:'quarter',metric:'incidents',columns:cols('reference','received','location','fireClass','alarm','cause','damage','injured','deaths')},
  {name:'MDRRMO incident type tally',agency:'MDRRMO',layout:'mdrrmo',group:'month',metric:'incidents',columns:cols('reference','received','category','patients','facility')},
  {name:'MDRRMO monthly activity',agency:'MDRRMO',layout:'matrix',group:'month',metric:'incidents',columns:cols('reference','received','station','category','location','published')},
];

export function splitCategories(value: unknown): string[] {
  const rawList = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

export function supportingColumns(t:ReportTemplate){
  const columns=[...t.columns];if(t.layout==='bfp'){REPORT_FIELDS.filter(f=>f[2]==='BFP').forEach(f=>{if(!columns.some(c=>c.key===f[0]))columns.push({key:f[0],label:f[1]});});}if(t.layout==='matrix'){
    const required:ReportField[]=['reference','received','station',t.dimension||'category'];if(t.metric!=='incidents')required.push(t.metric);
    required.forEach(key=>{if(!columns.some(c=>c.key===key))columns.push({key,label:REPORT_FIELDS.find(f=>f[0]===key)![1]});});
  }return columns;
}
export function validateStudioRequest(value: any): StudioRequest {
  const date = (x:unknown) => typeof x==='string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10)===x;
  if(!date(value?.fromDate)||!date(value?.toDate)||value.fromDate>value.toDate) throw new Error('Choose a valid reporting date range.');
  const t=value.template;
  if(!t || typeof t.name!=='string'||!t.name.trim()||t.name.length>100 || !['all','PNP','BFP','MDRRMO'].includes(t.agency)
    ||!['register','matrix','bfp','mdrrmo'].includes(t.layout)||(t.layout==='mdrrmo'&&t.agency!=='MDRRMO')||(t.layout==='bfp'&&(t.agency!=='BFP'||!['month','quarter'].includes(t.group)))||!['month','quarter','station','category'].includes(t.group)
    ||!['incidents','patients','victims','injured','deaths','damage'].includes(t.metric)
    ||(t.dimension!==undefined&&!['category','fireClass','alarm','cause'].includes(t.dimension))
    ||(t.contentMode!==undefined&&!['tables','grand_total'].includes(t.contentMode))
    ||(t.includeTotals!==undefined&&typeof t.includeTotals!=='boolean')
    ||(t.includeGrandTotalSheet!==undefined&&typeof t.includeGrandTotalSheet!=='boolean')
    ||!Array.isArray(t.columns)||t.columns.length<1||t.columns.length>REPORT_FIELDS.length
    ||new Set(t.columns.map((c:any)=>c.key)).size!==t.columns.length
    ||t.columns.some((c:any)=>!REPORT_FIELDS.some(f=>f[0]===c?.key)||typeof c.label!=='string'||!c.label.trim()||c.label.length>80)) throw new Error('This report template contains invalid settings or columns.');
  if (t.sort !== undefined && (
    !t.sort || !REPORT_SORT_FIELDS.some(([field]) => field === t.sort.field)
    || !['asc', 'desc'].includes(t.sort.direction)
  )) throw new Error('Choose a valid incident list sort order.');
  if(Number(value.fromDate.slice(0,4))<1900||Number(value.toDate.slice(0,4))>2100)throw new Error('Choose reporting dates between 1900 and 2100.');
  if(value.stationId!==undefined&&(!Number.isSafeInteger(value.stationId)||value.stationId<=0))throw new Error('Choose a valid reporting station.');
  if(value.category!==undefined&&(typeof value.category!=='string'||!value.category.trim()||value.category.length>120))throw new Error('Choose a valid incident type.');
  if(value.dateBasis!==undefined&&!['received','published'].includes(value.dateBasis))throw new Error('Choose a valid reporting date basis.');
  if(value.includeUnpublished!==undefined&&typeof value.includeUnpublished!=='boolean')throw new Error('Choose a valid record inclusion setting.');
  return {
    ...(value.stationId!==undefined?{stationId:value.stationId}:{}),
    ...(value.category?{category:value.category.trim()}:{}),
    ...(value.dateBasis&&value.dateBasis!=='received'?{dateBasis:value.dateBasis}:{}),
    ...(value.includeUnpublished?{includeUnpublished:true}:{}),
    fromDate:value.fromDate,
    toDate:value.toDate,
    template:{
      name:t.name.trim(),
      agency:t.agency,
      layout:t.layout,
      group:t.group,
      metric:t.metric,
      dimension:t.dimension||'category',
      columns:t.columns.map((c:any)=>({key:c.key,label:c.label.trim()})),
      ...(t.sort ? {sort:{field:t.sort.field,direction:t.sort.direction}} : {}),
      ...(t.contentMode && t.contentMode !== 'tables' ? {contentMode:t.contentMode} : {}),
      ...(t.includeTotals === false ? {includeTotals:false} : {}),
      ...(t.includeGrandTotalSheet ? {includeGrandTotalSheet:true} : {}),
    },
  };
}
const naturalOrder = new Intl.Collator('en-PH', { numeric: true, sensitivity: 'base' });

function sortedIncidentRecords(records: StudioRecord[], sort?: ReportSort): StudioRecord[] {
  if (!sort) return records;
  const direction = sort.direction === 'asc' ? 1 : -1;
  return [...records].sort((left, right) => {
    const a = left[sort.field];
    const b = right[sort.field];
    const aMissing = a == null || a === '';
    const bMissing = b == null || b === '';
    if (aMissing !== bMissing) return aMissing ? 1 : -1;
    const order = aMissing ? 0
      : typeof a === 'number' && typeof b === 'number' ? a - b
      : naturalOrder.compare(String(a), String(b));
    return order * direction
      || naturalOrder.compare(String(left.received ?? ''), String(right.received ?? ''))
      || naturalOrder.compare(String(left.reference ?? ''), String(right.reference ?? ''));
  });
}

function summarizeMetric(rows: StudioRecord[], metric: ReportTemplate['metric']): number | string | null {
  if (metric === 'incidents') return rows.length;
  const known = rows.map(r => r[metric]).filter((n): n is number => typeof n === 'number');
  if (!rows.length) return 0;
  if (!known.length) return null;
  const sum = known.reduce((a, b) => a + b, 0);
  return known.length < rows.length ? `≥${sum}` : sum;
}

const METRIC_LABELS: Record<ReportTemplate['metric'], string> = {
  incidents: 'Total incidents',
  patients: 'Total patients recorded',
  victims: 'Total persons affected',
  injured: 'Total reported injuries',
  deaths: 'Total reported deaths',
  damage: 'Total estimated damage (PHP)',
};

export function grandTotalTable(data: StudioData, template: ReportTemplate): StudioTable {
  const basisLabel = data.dateBasis === 'published' ? 'date published' : 'date received';
  const sourceLabel = data.includeUnpublished
    ? 'Includes unpublished incidents (operational tally — excludes rejected).'
    : 'Includes published final reports only.';
  return {
    name: 'Grand total',
    headers: ['Measure', 'Total'],
    rows: [[METRIC_LABELS[template.metric], summarizeMetric(data.records, template.metric)]],
    note: `${data.scope} · ${data.fromDate} to ${data.toDate} (${basisLabel}, Philippine time). ${sourceLabel}`,
  };
}

export function reportTable(data: StudioData, template: ReportTemplate): {headers:string[]; rows:(string|number|null)[][]} {
  if(template.layout==='mdrrmo') throw new Error('Use the MDRRMO tally preview and export for this template.');
  if(template.layout==='bfp') return bfpTables(data,template.group==='month'?'month':'quarter')[0];
  if(template.layout==='register') return {headers:template.columns.map(c=>c.label),rows:sortedIncidentRecords(data.records,template.sort).map(r=>template.columns.map(c=>r[c.key]))};
  const dimension=template.dimension||'category';
  const rowCategories=(r:StudioRecord)=>{
    if(dimension==='category'){
      const parts=splitCategories(r.category);
      return parts.length?parts:['Not recorded'];
    }
    return [String(r[dimension]||'Not recorded')];
  };
  const standard=template.agency==='MDRRMO'&&dimension==='category'?MDRRMO_TALLY_CATEGORIES.map(c=>c.label.toLowerCase().replace(/\b\w/g,x=>x.toUpperCase())):[];
  const categories=[...new Set([...standard,...data.records.flatMap(rowCategories)])];
  const dateOf=(r:StudioRecord)=>String((data.dateBasis==='published'?r.published||r.received:r.received)||'');
  const rowGroups=(r:StudioRecord):string[]=>{
    if(template.group==='month') return [dateOf(r).slice(0,7)];
    if(template.group==='quarter') return [`${dateOf(r).slice(0,4)} Q${Math.ceil(Number(dateOf(r).slice(5,7))/3)}`];
    if(template.group==='category'){
      const parts=splitCategories(r.category);
      return parts.length?parts:['Not recorded'];
    }
    return [String(r[template.group]||'Not recorded')];
  };
  let groups=[...new Set(data.records.flatMap(rowGroups))].sort();
  if(template.group==='month'||template.group==='quarter'){
    const months:string[]=[];const cursor=new Date(data.fromDate.slice(0,7)+'-01T00:00:00Z');const end=data.toDate.slice(0,7);
    while(cursor.toISOString().slice(0,7)<=end){months.push(template.group==='month'?cursor.toISOString().slice(0,7):`${cursor.getUTCFullYear()} Q${Math.ceil((cursor.getUTCMonth()+1)/3)}`);cursor.setUTCMonth(cursor.getUTCMonth()+1);}groups=[...new Set(months)];
  }
  const metric=template.metric;
  const total=(rows:StudioRecord[])=>summarizeMetric(rows,metric);
  const byCategory=(rows:StudioRecord[],c:string)=>rows.filter(r=>rowCategories(r).includes(c));
  const includeTotals=template.includeTotals!==false;
  const headers=[{month:'Month',quarter:'Quarter',station:'Assigned station',category:'Final incident type'}[template.group],...categories,...(includeTotals?['Total']:[])];
  const rows=groups.map(g=>{
    const records=data.records.filter(r=>rowGroups(r).includes(g));
    return [g,...categories.map(c=>total(byCategory(records,c))),...(includeTotals?[total(records)]:[])];
  });
  if(includeTotals) rows.push(['Total',...categories.map(c=>total(byCategory(data.records,c))),total(data.records)]);
  return {headers,rows};
}

export type StudioTable = {name:string;headers:string[];rows:(string|number|null)[][];note:string};
export type StudioExportOptions = {sheets?:string[];worksheetLayout?:'separate'|'combined';sheet?:string};
export function studioTables(data:StudioData,t:ReportTemplate):StudioTable[]{
  if(t.contentMode==='grand_total') return [grandTotalTable(data,t)];
  const table=reportTable(data,t),columns=supportingColumns(t);
  const register={name:'Incident register',headers:columns.map(c=>c.label),rows:t.layout==='register' ? table.rows : sortedIncidentRecords(data.records,t.sort).map(r=>columns.map(c=>r[c.key])),note:data.includeUnpublished?'One row per incident in scope (includes unpublished incidents).':'One row per incident, using the details in its published final report.'};
  const hasMultiType=data.records.some(r=>splitCategories(r.category).length>1);
  const summaryNote=`Totals for the selected reporting period.${hasMultiType?' Incidents with multiple reviewed types appear under each type and are counted once in the overall grand total.':''}`;
  const main:StudioTable[]=t.layout==='bfp'?[...bfpTables(data,t.group==='month'?'month':'quarter'),register]:t.layout==='matrix'?[{name:'Summary',...table,note:summaryNote},register]:[{name:'Incident register',...table,note:register.note}];
  const coverage:StudioTable={name:'Data coverage',headers:['Field','Records with a value','Missing records'],rows:columns.map(c=>{const n=data.records.filter(r=>r[c.key]!==null&&r[c.key]!==undefined&&r[c.key]!=='').length;return[c.label,n,data.records.length-n];}),note:'Checks the columns in the incident list. A missing value is not a confirmed zero.'};
  return [...(t.includeGrandTotalSheet?[grandTotalTable(data,t)]:[]),...main,coverage];
}
export function selectedStudioTables(data:StudioData,t:ReportTemplate,sheets?:string[]):StudioTable[]{
  const tables=studioTables(data,t);
  if(sheets===undefined)return tables;
  if(!Array.isArray(sheets)||!sheets.length||new Set(sheets).size!==sheets.length||sheets.some(name=>typeof name!=='string'||!tables.some(table=>table.name===name)))throw new Error('Choose at least one valid report table.');
  return tables.filter(table=>sheets.includes(table.name));
}
