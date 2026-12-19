import type { StudioData, StudioRecord } from './reportStudio';
export const BFP_CHOICES = {
 operation: ['Fire','Technical rescue','Other emergency'],
 fireGroup: ['Structural','Non-structural','Transport / vehicular'],
 occupancy: ['Residential','Industrial','Mercantile','Storage','Mixed occupancies','Business','Educational','Detention and correctional','Healthcare','Assembly','Miscellaneous'],
 nonStructural: ['Grass','Rubbish','Forest','Electrical pole','Agricultural land','Ambulant vendor','Other'],
 vehicle: ['Automobile','Bus','Jeepney','Motorcycle','Tricycle','Truck','Heavy equipment','Ship / water vessel','Aircraft','Locomotive','Other'],
 causeGroup: ['Electrical','Open flame','Ignition','Intentional','LPG','Spontaneous combustion','Under investigation','Undetermined','Other'],
 arrivalAlarm: ['Fire out upon arrival','Fire under control','Verification','1st alarm','2nd alarm','3rd alarm','4th alarm','5th alarm','Task Force Alpha','Task Force Bravo','Task Force Charlie','Task Force Delta','General alarm'],
 rescueType: ['HazMat','Road traffic accident','Collapsed structure','Mountain rescue','Water rescue','Swift water','High angle','Confined space','Other'],
} as const;
export const BFP_COUNTS = {civilianInjured:'Civilians injured',civilianDeaths:'Civilian deaths',firefighterInjured:'Firefighters injured',firefighterDeaths:'Firefighter deaths',civilianRescued:'Civilians rescued',firefighterRescued:'Firefighters rescued',civilianRetrieved:'Civilians retrieved',firefighterRetrieved:'Firefighters retrieved'} as const;
export type BfpStatistics = Partial<Record<keyof typeof BFP_CHOICES|string,string|number|null>>;
export function cleanBfpStatistics(value:any):BfpStatistics {
 const result:BfpStatistics={};if(!value||typeof value!=='object'||Array.isArray(value))return result;
 for(const [key,choices] of Object.entries(BFP_CHOICES))if((choices as readonly unknown[]).includes(value[key]))result[key]=value[key];
 for(const key of Object.keys(BFP_COUNTS)){const v=value[key];if((typeof v==='number'||typeof v==='string'&&/^\d+$/.test(v))&&Number.isSafeInteger(Number(v))&&Number(v)>=0)result[key]=Number(v);}
 for(const key of ['callReceivedAt','sceneArrivalAt'])if(typeof value[key]==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d)$/.test(value[key])&&Number.isFinite(Date.parse(value[key])))result[key]=value[key];
 return result;
}
export type BfpTable={name:string;headers:string[];rows:(string|number|null)[][];note:string};
export function bfpTables(data:StudioData,group:'month'|'quarter'='quarter'):BfpTable[]{
 const rows=data.records.filter(r=>r.agency==='BFP');
 const dateOf=(r:StudioRecord)=>String((data.dateBasis==='published'?r.published||r.received:r.received)||'');
 const period=(r:StudioRecord)=>group==='month'?dateOf(r).slice(0,7):`${dateOf(r).slice(0,4)} Q${Math.ceil(Number(dateOf(r).slice(5,7))/3)}`;
 const periods:string[]=[];const date=new Date(data.fromDate.slice(0,7)+'-01T00:00:00Z');while(date.toISOString().slice(0,7)<=data.toDate.slice(0,7)){periods.push(group==='month'?date.toISOString().slice(0,7):`${date.getUTCFullYear()} Q${Math.ceil((date.getUTCMonth()+1)/3)}`);date.setUTCMonth(date.getUTCMonth()+1);}const groups=[...new Set(periods)];
 const sum=(rs:StudioRecord[],key:keyof StudioRecord):number|string|null=>{if(!rs.length)return 0;const known=rs.map(r=>r[key]).filter((x):x is number=>typeof x==='number');if(!known.length)return null;const n=known.reduce((a,b)=>a+b,0);return known.length===rs.length?n:`≥${n}`;};
 const unclassified=rows.filter(r=>!r.operation).length;
 const table=(name:string,labels:string[],records:StudioRecord[],get:(label:string,rs:StudioRecord[])=>number|string|null,note:string):BfpTable=>({name,headers:['Measure',...groups,'Selected-period total'],rows:labels.map(label=>[label,...groups.map(g=>get(label,records.filter(r=>period(r)===g))),get(label,records)]),note: `${note} Includes ${records.length} ${records.length===1?'report':'reports'}.${unclassified?` ${unclassified} BFP ${unclassified===1?'report has':'reports have'} no response type recorded across the selected dates.`:''}`});
 const breakdown=(name:string,key:keyof StudioRecord,labels:readonly string[],rs:StudioRecord[],note:string)=>table(name,[...labels,'Not recorded'],rs,(label,records)=>records.filter(r=>(r[key]||'Not recorded')===label).length,note);
 const fires=rows.filter(r=>r.operation==='Fire'),rescues=rows.filter(r=>r.operation==='Technical rescue');
 return [
  table('Operations',['Published BFP reports',...BFP_CHOICES.operation,'Response type not recorded'],rows,(label,rs)=>label==='Published BFP reports'?rs.length:rs.filter(r=>(r.operation||'Response type not recorded')===label).length,'Published BFP reports only. Reports without a response type are listed separately.'),
  breakdown('Fire categories','fireGroup',BFP_CHOICES.fireGroup,fires,'Fire responses only. Counts building, non-building and transport fires. Fire classes A/B/C are recorded separately in the incident list.'),
  breakdown('Occupancy','occupancy',BFP_CHOICES.occupancy,fires.filter(r=>r.fireGroup==='Structural'),'Structural fires only.'),
  breakdown('Non-structural','nonStructural',BFP_CHOICES.nonStructural,fires.filter(r=>r.fireGroup==='Non-structural'),'Non-structural fires only.'),
  breakdown('Transport fires','vehicle',BFP_CHOICES.vehicle,fires.filter(r=>r.fireGroup==='Transport / vehicular'),'Transport / vehicular fires only.'),
  breakdown('Cause groups','causeGroup',BFP_CHOICES.causeGroup,fires,'Uses the fire cause category recorded in the final report. Other written cause descriptions remain in the incident list.'),
  table('Losses and casualties',['Estimated damage (PHP)',...Object.values(BFP_COUNTS).slice(0,4)],fires,(label,rs)=>sum(rs,label==='Estimated damage (PHP)'?'damage':Object.keys(BFP_COUNTS).find(k=>BFP_COUNTS[k as keyof typeof BFP_COUNTS]===label) as keyof StudioRecord),'Fire responses only. Blank means missing; ≥ marks a known minimum. Counts of people affected are separate from injuries and deaths.'),
  breakdown('Alarm upon arrival','arrivalAlarm',BFP_CHOICES.arrivalAlarm,fires,'Uses the alarm level recorded when the crew arrived. A general alarm classification does not establish the level on arrival.'),
  table('Response time',['Up to 7 minutes','Over 7 minutes','Not recorded / invalid'],fires,(label,rs)=>rs.filter(r=>{const n=r.responseMinutes;return label==='Not recorded / invalid'?typeof n!=='number':typeof n==='number'&&(label==='Up to 7 minutes'?n<=7:n>7);}).length,'Fire responses only. Time from the recorded call to arrival at the scene, including dates. Requires both times to be recorded.'),
  breakdown('Technical rescue','rescueType',BFP_CHOICES.rescueType,rescues,'Technical rescue operations only.'),
  table('Rescue outcomes',Object.values(BFP_COUNTS),rescues,(label,rs)=>sum(rs,Object.keys(BFP_COUNTS).find(k=>BFP_COUNTS[k as keyof typeof BFP_COUNTS]===label) as keyof StudioRecord),'Technical rescue only. One person may appear in more than one row, such as injured and rescued. These rows cannot be added to get a total number of people.'),
 ];
}
