/** Native and Admin reports share these limits; blanks never imply zero. */
export const MAX_REPORT_COUNT = 2147483647;
export type CountInput = number | string | null;
export function validReportCount(value: unknown): boolean {
  if (value === null || value === undefined || String(value).trim() === '') return true;
  return /^\d+$/.test(String(value).trim()) && Number.isSafeInteger(Number(value)) && Number(value) <= MAX_REPORT_COUNT;
}
export function countInput(value: unknown): CountInput {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  return validReportCount(value) ? Number(value) : String(value);
}
export const casualtyBands = ['None', '1-2', '3-5', '6-9', '10+'];
export function casualtyBand(value: unknown): string {
  if (value === null || value === undefined || String(value).trim() === '' || !validReportCount(value)) return '';
  const n=Number(value); return n===0?'None':n<=2?'1-2':n<=5?'3-5':n<=9?'6-9':'10+';
}
export function bandMatches(band: string, value: unknown): boolean {
  if(!band || value===null || value===undefined || String(value).trim()==='')return true;
  if(!validReportCount(value))return false;
  const n=Number(value);if(band.toLowerCase()==='none')return n===0;
  const range=band.match(/^(\d+)\s*[-–]\s*(\d+)$/);if(range)return n>=Number(range[1])&&n<=Number(range[2]);
  const lower=band.match(/^(\d+)\+$/);return Boolean(lower && n>=Number(lower[1]));
}
const unknown=(value: unknown)=>['','null','unknown','not recorded','not assessed','unobtainable','unable to obtain','not applicable','n/a','na','nt','not testable'].includes(String(value??'').trim().toLowerCase());
const numeric=(value: unknown,unit='')=>{
  if(unknown(value))return null;
  const text=String(value).trim().replace(new RegExp(`\\s*(?:${unit})\\s*$`,'i'),'').trim();
  return /^[-+]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)&&Number.isFinite(Number(text))?Number(text):null;
};
export const validReportTime=(value: unknown)=>unknown(value)||/^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(String(value).trim())||/^(?:0?[1-9]|1[0-2]):[0-5]\d\s*[AP]M$/i.test(String(value).trim());
/** Supports native t1/t2/t3 fields and Admin's patient editor shape. */
export function patientInputIssues(patient: Record<string, any>): string[] {
  const issues:string[]=[];
  const meaningful=(value:any):boolean=>value && typeof value==='object'?Object.entries(value).some(([key,item])=>key!=='id'&&meaningful(item)):!unknown(value);
  if(!meaningful(patient))issues.push('Remove the empty patient entry, or record the patient / assessment details.');
  if(!unknown(patient.age)){const n=numeric(patient.age,'years?|yrs?');if(n===null||n<0||n>150)issues.push('Age: enter years between 0 and 150, or leave unknown.');}
  if(!unknown(patient.sex)&&!['m','f','male','female','other'].includes(String(patient.sex).trim().toLowerCase()))issues.push('Sex: use Male, Female, Other or Unknown.');
  const vitals:Record<string,any>=patient.vitals||{};
  for(const [key,alias] of Object.entries({obs_time:'obsTime',bp:'bp',pulse_rate:'pulseRate',resp_rate:'respRate',temp:'temp',spo2:'spo2',cap_vital:'capVital',pain:'pain',glucose:'glucose'})) {
    const raw=vitals[alias]!==undefined?vitals[alias]:patient[key];
    for(const value of raw&&typeof raw==='object'?Object.values(raw):[raw]) {
      if(unknown(value))continue;
      if(key==='obs_time'){if(!validReportTime(value))issues.push('Observation time: use HH:mm or a recorded AM/PM time.');continue;}
      if(key==='bp') {
        const pair=String(value).trim().replace(/\s*mmHg$/i,'').split('/');
        if(pair.length!==2||pair.some(v=>numeric(v)===null||Number(v)<0))issues.push('Blood pressure: use systolic/diastolic, or record Unknown / Unobtainable.');
        continue;
      }
      const unit=key==='spo2'?'%':key==='temp'?'°?C':key==='pulse_rate'?'bpm|/min':key==='resp_rate'?'/min|breaths/min':key==='cap_vital'?'s|sec|seconds':'';
      const n=numeric(value,unit);
      if(n===null)issues.push(`${key}: enter a number, or record Unknown / Not assessed.`);
      else if(key!=='temp'&&n<0)issues.push(`${key}: enter a non-negative number.`);
      else if(key==='spo2'&&n>100)issues.push('SpO2 must be between 0 and 100 percent.');
      else if(key==='pain'&&n>10)issues.push('Pain score must be between 0 and 10.');
    }
  }
  const keys=['gcs_eye','gcs_verbal','gcs_motor','gcs_total'];
  const aliases=['gcsEye','gcsVerbal','gcsMotor','gcsTotal'];
  const raw=keys.map((key,i)=>patient[aliases[i]]!==undefined?patient[aliases[i]]:patient[key]);
  const scores=raw.map((v,i)=>{const n=numeric(v);if(!unknown(v)&&(n===null||!Number.isInteger(n)||n<[1,1,1,3][i]||n>[4,5,6,15][i]))issues.push(`${keys[i]}: use the score range shown on the form, or leave unknown.`);return n;});
  if(scores.every(n=>n!==null)&&scores[3]!==Number(scores[0])+Number(scores[1])+Number(scores[2]))issues.push('GCS total does not match the three component scores.');
  if(raw.slice(0,3).some(v=>['nt','not testable'].includes(String(v??'').trim().toLowerCase()))&&scores[3]!==null)issues.push('Leave GCS total unrecorded when a component is not testable.');
  return [...new Set(issues)];
}
