import type { ReportTemplate } from './reportStudio';

const reports: Record<string, { label: string; description: string }> = {
  'Published incident register': { label: 'Incident list', description: 'One row per incident from published final reports, with its station, location, and final incident type.' },
  'PNP response register': { label: 'PNP: Incident details', description: 'Incident details and response actions recorded in published PNP reports.' },
  'BFP operations report': { label: 'BFP: Fire and rescue summary', description: 'Fire and rescue totals, property damage, injuries, and response times.' },
  'MDRRMO incident type tally': { label: 'MDRRMO: Emergency incident and patient tally', description: 'Emergency incident and patient totals using the original MDRRMO template.' },
  'MDRRMO monthly activity': { label: 'MDRRMO: Monthly activity', description: 'Published MDRRMO incident totals, including non-emergency calls and disaster assessments.' },
};
export const reportTitle = (value: ReportTemplate | string) => {
  const name = typeof value === 'string' ? value : value.name;
  if (typeof value !== 'string' && value.layout === 'matrix') {
    if (name === 'Published incident register') return 'Incident summary';
    if (name === 'PNP response register') return 'PNP: Incident summary';
  }
  return reports[name]?.label || name;
};
export const reportDescription = (template: ReportTemplate) => template.layout === 'matrix' && template.name !== 'MDRRMO monthly activity'
  ? 'Incident totals for the selected dates, with an incident list and a check for missing details.'
  : reports[template.name]?.description || 'Uses the columns and settings selected for this report.';
const tableLabels: Record<string, string> = {
  'Grand total': 'Grand total',
  Operations: 'Response overview', 'Fire categories': 'Types of fire', Occupancy: 'Fire incidents by building use',
  'Non-structural': 'Outdoor and non-building fires', 'Transport fires': 'Vehicle and transport fires',
  'Cause groups': 'Recorded fire causes', 'Losses and casualties': 'Damage, injuries and deaths',
  'Alarm upon arrival': 'Alarm level on arrival', 'Response time': 'Time from call to arrival',
  'Technical rescue': 'Types of rescue', 'Rescue outcomes': 'People rescued, injured or recovered',
  'Incident register': 'Incident list', 'Data coverage': 'Missing report details', Summary: 'Incident totals',
  'Monthly tally': 'Monthly totals', 'Quarterly tally': 'Quarterly totals',
};
export const reportTableLabel = (name: string) => tableLabels[name] || name;
export const reportSheetLabel = (name: string) => name === 'Rescue outcomes' ? 'Rescue outcomes' : name === 'Data coverage' ? 'Missing details' : reportTableLabel(name);
const headingLabels: Record<string, string> = { Measure: 'Item', 'Selected-period total': 'Total for selected dates', Field: 'Information', 'Records with a value': 'Reports with details', 'Missing records': 'Reports missing details' };
export const reportHeadingLabel = (heading: string) => headingLabels[heading] || heading;
