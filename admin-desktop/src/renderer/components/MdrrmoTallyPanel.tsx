import { reportErrorMessage } from '../../shared/reportError';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FileSpreadsheet } from 'lucide-react';
import {
  buildTallyDisplayPeriods,
  MDRRMO_TALLY_CATEGORIES,
  tallyReceivedDate,
  validateTallyRequest,
  type MdrrmoTallyData,
  type MdrrmoTallyRequest,
  type TallyCell,
  type TallyPeriod,
  type TallyDisplayPeriod,
} from '../../shared/mdrrmoTally';
import { getSessionScope } from '../utils/sessionScope';
import { Modal } from './ui/Modal';

interface MdrrmoTallyPanelProps {
  onClose?: () => void;
  embedded?: boolean;
  sharedDates?: {fromDate:string;toDate:string};
  onBusyChange?: (busy:boolean)=>void;
  initialFromDate?: string;
  initialToDate?: string;
}

type PeriodChoice = 'monthly' | 'quarterly' | 'yearly' | 'custom';
interface StationChoice { id: number; name: string; }
const inputClass = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100';
const categoryLabel = (key: string) => MDRRMO_TALLY_CATEGORIES.find(item => item.key === key)?.label.toLowerCase().replace(/\b\w/g, letter => letter.toUpperCase()) || 'Not categorized';
const sumCells = (period: TallyPeriod) => Object.values(period.categories).reduce((sum, cell) => ({
  incidents: sum.incidents + cell.incidents,
  patients: sum.patients + cell.patients,
  unknownPatients: sum.unknownPatients + cell.unknownPatients,
}), { incidents: 0, patients: 0, unknownPatients: 0 });

function PatientCount({ cell }: { cell: Pick<TallyCell, 'patients' | 'unknownPatients'> & Partial<Pick<TallyCell, 'incidents'>> }) {
  const hasRecordedCount = cell.patients > 0 || (cell.incidents ?? 0) > cell.unknownPatients;
  return cell.unknownPatients > 0 ? <span className="inline-flex flex-col gap-1">
    <span className="font-medium text-amber-800 dark:text-amber-200">{hasRecordedCount ? `${cell.patients} known` : 'Not recorded'}</span>
    <span className="text-xs text-slate-500 dark:text-slate-400">{cell.unknownPatients} {cell.unknownPatients === 1 ? 'report missing' : 'reports missing'} a count</span>
  </span> : <>{cell.patients}</>;
}

export function TallyTable({ periods, label, quarterly }: { periods: TallyDisplayPeriod[]; label: string; quarterly?: boolean }) {
  const multipleYears = new Set(periods.map(period => period.key.slice(0, 4))).size > 1;
  const periodLabel = (period: TallyDisplayPeriod) => {
    const text = quarterly ? `${['1st', '2nd', '3rd', '4th'][Number(period.key.slice(-1)) - 1]} Quarter`
      : new Date(`${period.key}-01T00:00:00Z`).toLocaleString('en-PH', { month: 'long', timeZone: 'UTC' }).toUpperCase();
    return `${text}${multipleYears ? ` ${period.key.slice(0, 4)}` : ''}`;
  };
  return <section className="space-y-2" aria-label={label}>
    <h3 className="font-semibold text-slate-900 dark:text-slate-100">{label}</h3>
    <div tabIndex={0} role="region" aria-label={`${label}, scroll horizontally for all categories`}
      className="overflow-x-auto rounded-xl border border-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700">
      <table className="w-full min-w-[2850px] border-collapse text-center text-sm tabular-nums text-slate-800 dark:text-slate-200">
        <caption className="sr-only">{label}: incident and patient counts by reporting category. Missing patient counts are marked and not ranked.</caption>
        <thead className="bg-slate-100 dark:bg-slate-800">
          <tr>
            <th rowSpan={2} scope="col" className="sticky left-0 z-10 min-w-40 border-r border-slate-300 bg-slate-100 px-4 py-3 text-left dark:border-slate-600 dark:bg-slate-800">Period</th>
            {MDRRMO_TALLY_CATEGORIES.map(category => <th key={category.key} colSpan={4} scope="colgroup" className="border-r border-slate-300 px-3 py-3 text-xs font-bold tracking-wide dark:border-slate-600">{category.label}</th>)}
            <th colSpan={2} scope="colgroup" className="px-3 py-3 text-xs font-bold tracking-wide">TOTAL CATEGORIZED</th>
          </tr>
          <tr>{MDRRMO_TALLY_CATEGORIES.map(category => <FragmentColumns key={category.key} />)}
            <th scope="col" className="px-3 py-2 font-medium">Incidents</th><th scope="col" className="min-w-36 px-3 py-2 font-medium">Patients</th>
          </tr>
        </thead>
        <tbody>{periods.map(period => <tr key={period.key} className="border-t border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
          <th scope="row" className="sticky left-0 z-10 border-r border-slate-200 bg-white px-4 py-3 text-left font-medium dark:border-slate-700 dark:bg-slate-900">{periodLabel(period)}{!period.included && <span className="mt-1 block text-xs font-normal text-slate-500">Outside selected dates</span>}</th>
          {period.included ? <>{MDRRMO_TALLY_CATEGORIES.map(category => {
            const cell = period.categories[category.key];
            return <CategoryCells key={category.key} cell={cell} />;
          })}
          <td className="px-3 py-3 font-semibold">{sumCells(period).incidents}</td>
          <td className="px-3 py-3"><PatientCount cell={sumCells(period)} /></td></>
            : Array.from({ length: 34 }, (_, index) => <td key={index} aria-label="Outside selected dates" className="px-3 py-3" />)}
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}

function FragmentColumns() {
  return <><th scope="col" className="px-3 py-2 font-medium">Incidents</th><th scope="col" className="px-3 py-2 font-medium">Rank</th>
    <th scope="col" className="min-w-36 px-3 py-2 font-medium">Patients</th><th scope="col" className="border-r border-slate-300 px-3 py-2 font-medium dark:border-slate-600">Rank</th></>;
}

function CategoryCells({ cell }: { cell: TallyCell }) {
  return <><td className="px-3 py-3">{cell.incidents}</td><td className="px-3 py-3 text-slate-500 dark:text-slate-400">{cell.incidentRank}</td>
    <td className="px-3 py-3"><PatientCount cell={cell} /></td><td className="border-r border-slate-200 px-3 py-3 text-slate-500 dark:border-slate-700 dark:text-slate-400" title={cell.patientRank === null ? 'Patient counts are incomplete; no patient rank is assigned.' : undefined}>{cell.patientRank ?? '—'}</td></>;
}

export function MdrrmoTallyPanel({ onClose = () => {}, initialFromDate, initialToDate, embedded, sharedDates, onBusyChange }: MdrrmoTallyPanelProps) {
  const [scope] = useState(getSessionScope);
  const [today] = useState(() => new Date(Date.now() + 8 * 60 * 60 * 1000));
  const [choice, setChoice] = useState<PeriodChoice>(initialFromDate || initialToDate ? 'custom' : 'monthly');
  const [year, setYear] = useState(String(today.getUTCFullYear()));
  const [month, setMonth] = useState(today.getUTCMonth() + 1);
  const [quarter, setQuarter] = useState(Math.floor(today.getUTCMonth() / 3) + 1);
  const [customFrom, setCustomFrom] = useState(initialFromDate || `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, '0')}-01`);
  const [customTo, setCustomTo] = useState(initialToDate || today.toISOString().slice(0, 10));
  const [stations, setStations] = useState<StationChoice[]>([]);
  const [stationId, setStationId] = useState('');
  const [stationMessage, setStationMessage] = useState('');
  const [preview, setPreview] = useState<MdrrmoTallyData | null>(null);
  const [previewRequest, setPreviewRequest] = useState<MdrrmoTallyRequest | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingFormat, setSavingFormat] = useState<'xlsx' | 'csv'>('xlsx');
  const [exportVariant, setExportVariant] = useState<'tally' | 'details'>('tally');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  useEffect(()=>{onBusyChange?.(saving);},[saving,onBusyChange]);
  const generation = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current++; };
  }, []);

  useEffect(() => {
    if (scope.role !== 'Admin') return;
    let active = true;
    Promise.all([window.api.getAgencies(), window.api.getAgencyStations()]).then(([agencies, allStations]) => {
      if (!active) return;
      const agencyIds = new Set(agencies.filter(agency => ['mdrrmo', 'pdrrmo'].includes(String(agency.short_name || '').toLowerCase())).map(agency => Number(agency.id)));
      setStations(allStations.filter(station => agencyIds.has(Number(station.agency_id))).map(station => ({ id: Number(station.id), name: station.name })));
    }).catch(() => { if (active) setStationMessage('Station choices could not be loaded. You can still preview the permitted MDRRMO scope.'); });
    return () => { active = false; };
  }, [scope.role]);

  const request = useMemo(() => {
    let fromDate = customFrom;
    let toDate = customTo;
    if (sharedDates) { fromDate=sharedDates.fromDate; toDate=sharedDates.toDate; }
    else if (choice !== 'custom') {
      if (!/^\d{4}$/.test(year) || Number(year) < 1900) return null;
      const startMonth = choice === 'yearly' ? 1 : choice === 'quarterly' ? (quarter - 1) * 3 + 1 : month;
      const endMonth = choice === 'yearly' ? 12 : choice === 'quarterly' ? quarter * 3 : month;
      fromDate = `${year}-${String(startMonth).padStart(2, '0')}-01`;
      toDate = new Date(Date.UTC(Number(year), endMonth, 0)).toISOString().slice(0, 10);
    }
    return { fromDate, toDate, ...(stationId && scope.role === 'Admin' ? { stationId: Number(stationId) } : {}) };
  }, [choice, year, month, quarter, customFrom, customTo, stationId, scope.role, sharedDates?.fromDate, sharedDates?.toDate]);

  const invalidate = () => { generation.current++; setPreview(null); setPreviewRequest(null); setError(''); setMessage(''); setLoading(false); };
  const monthly = useMemo(() => preview ? buildTallyDisplayPeriods(preview, 'month').filter(period=>period.included) : [], [preview]);
  const quarterly = useMemo(() => preview ? buildTallyDisplayPeriods(preview, 'quarter').filter(period=>period.included) : [], [preview]);
  const totals = monthly.filter(period => period.included).reduce((total, period) => {
    const cells = sumCells(period);
    return { incidents: total.incidents + cells.incidents, patients: total.patients + cells.patients, unknownPatients: total.unknownPatients + cells.unknownPatients, uncategorized: total.uncategorized + period.uncategorized };
  }, { incidents: 0, patients: 0, unknownPatients: 0, uncategorized: 0 });
  const recordsNeedingDetails = preview ? Array.from(new Map(preview.records.filter(record => {
    const receivedDate = tallyReceivedDate(record.reportedAt);
    return receivedDate >= preview.fromDate && receivedDate <= preview.toDate && (!record.category || record.patients === null || record.issues.length > 0);
  }).map(record => [record.id, record])).values()) : [];

  const loadPreview = async () => {
    setError(''); setMessage('');
    let validated: MdrrmoTallyRequest;
    try {
      if (!request) throw new Error('Enter a four-digit year from 1900 onwards.');
      validated = validateTallyRequest(request);
    } catch (validation) { setError((validation as Error).message); return; }
    const current = ++generation.current;
    setLoading(true); setPreview(null); setPreviewRequest(null);
    try {
      const result = await window.api.getMdrrmoTally(validated);
      // Check calendar bounds before handing the response to the shared renderer.
      validateTallyRequest(result);
      if (mounted.current && current === generation.current) { setPreview(result); setPreviewRequest(validated); }
    } catch (error) {
      if (mounted.current && current === generation.current) setError(reportErrorMessage(error, 'Could not load this tally. Please try again.'));
    } finally { if (mounted.current && current === generation.current) setLoading(false); }
  };

  const saveTally = async (format: 'xlsx' | 'csv') => {
    if (!preview || !previewRequest || saving) return;
    if (exportVariant === 'details' && previewRequest.fromDate.slice(0, 4) !== previewRequest.toDate.slice(0, 4)) {
      setError('Detailed statistics uses one annual workbook with four quarters. Choose dates within a single year.');
      setMessage('');
      return;
    }
    setSaving(true); setSavingFormat(format); setError(''); setMessage('');
    const label = format === 'csv' ? 'CSV' : 'Excel';
    try {
      const result = await window.api.exportMdrrmoTally({ ...previewRequest, format, ...(exportVariant === 'details' ? { variant: 'details' as const } : {}) });
      if (!mounted.current) return;
      if (result.canceled) setMessage('Save canceled. Your preview is still available.');
      else if (result.success) setMessage(`${label} saved${result.path ? ` to ${result.path}` : ''}.${result.warning ? ` ${result.warning}` : ''}`);
      else setError(result.warning || `Could not save ${label}. Try again and choose a writable folder.`);
    } catch (error) { if (mounted.current) setError(reportErrorMessage(error, `Could not save ${label}. Please try again.`)); }
    finally { if (mounted.current) setSaving(false); }
  };

  const footer = <>
      <span className="mr-auto text-sm text-slate-600 dark:text-slate-300">Export: {exportVariant === 'details' ? 'Detailed statistics · separate file' : 'Incident tally'}</span>
      {!embedded&&<button type="button" onClick={onClose} disabled={saving} className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-medium text-slate-700 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200">Close</button>}
      <button type="button" onClick={() => void saveTally('csv')} disabled={!preview || loading || saving} className="min-h-11 rounded-lg border border-blue-700 px-5 text-sm font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50 dark:border-blue-400 dark:text-blue-300 dark:hover:bg-blue-950">{saving && savingFormat === 'csv' ? 'Saving CSV…' : 'Save CSV'}</button>
      <button type="button" onClick={() => void saveTally('xlsx')} disabled={!preview || loading || saving} className="min-h-11 rounded-lg bg-blue-700 px-5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50">{saving && savingFormat === 'xlsx' ? 'Saving Excel…' : 'Save Excel'}</button>
    </>;
  const content = (    <div className="space-y-5">
      <section className="rounded-xl border border-slate-200 p-4 dark:border-slate-700" aria-label="Export content">
        <label className="flex max-w-md flex-col gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">Export content
          <select className={inputClass} value={exportVariant} disabled={saving} onChange={event => { setExportVariant(event.target.value as 'tally' | 'details'); setError(''); setMessage(''); }}>
            <option value="tally">Incident tally</option>
            <option value="details">Detailed statistics (separate file)</option>
          </select>
        </label>
        <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{exportVariant === 'details'
          ? 'Excel preserves the provided MDRRMO template, including all original sheets and columns. CSV exports all original cell values as plain rows with Sheet, Row, and the original columns. Available published-report values are filled. The template covers one year with four quarters. The incident-count preview below remains available; it does not preview the detailed tables.'
          : 'Saves the monthly and quarterly incident tally shown below. Detailed statistics are available as a separate export.'}</p>
        {exportVariant === 'details' && <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">Blank cells mean missing or unsupported data; 0 means a confirmed zero; ≥ marks a partial known total.</p>}
        {exportVariant === 'details' && <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">Original template formatting and merged cells are retained. Some merged count cells and zeroed individual-age labels cannot display separate statistics.</p>}
      </section>
      {!sharedDates&&<>      <form onSubmit={event => { event.preventDefault(); void loadPreview(); }} className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800/50">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-40 flex-1 flex-col gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">Period
            <select className={inputClass} value={choice} disabled={saving} onChange={event => { invalidate(); setChoice(event.target.value as PeriodChoice); }}>
              <option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="yearly">Yearly</option><option value="custom">Custom dates</option>
            </select>
          </label>
          {choice !== 'custom' && <label className="flex w-28 flex-col gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">Year
            <input type="number" min="1900" max="2100" value={year} disabled={saving} className={inputClass} onChange={event => { invalidate(); setYear(event.target.value); }} />
          </label>}
          {choice === 'monthly' && <label className="flex min-w-40 flex-1 flex-col gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">Month
            <select className={inputClass} value={month} disabled={saving} onChange={event => { invalidate(); setMonth(Number(event.target.value)); }}>
              {Array.from({ length: 12 }, (_, index) => <option key={index} value={index + 1}>{new Date(Date.UTC(2020, index, 1)).toLocaleString('en-PH', { month: 'long', timeZone: 'UTC' })}</option>)}
            </select>
          </label>}
          {choice === 'quarterly' && <label className="flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">Quarter
            <select className={inputClass} value={quarter} disabled={saving} onChange={event => { invalidate(); setQuarter(Number(event.target.value)); }}>
              <option value={1}>Q1 · January–March</option><option value={2}>Q2 · April–June</option><option value={3}>Q3 · July–September</option><option value={4}>Q4 · October–December</option>
            </select>
          </label>}
          {choice === 'custom' && <>{[['From date', customFrom, setCustomFrom], ['To date', customTo, setCustomTo]].map(([label, value, setter]) => <label key={String(label)} className="flex min-w-40 flex-1 flex-col gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">{String(label)}
            <input type="date" value={String(value)} disabled={saving} className={inputClass} onChange={event => { invalidate(); (setter as (value: string) => void)(event.target.value); }} />
          </label>)}</>}
          {scope.role === 'Admin' && stations.length > 0 && <label className="flex min-w-56 flex-1 flex-col gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">MDRRMO station
            <select className={inputClass} value={stationId} disabled={saving} onChange={event => { invalidate(); setStationId(event.target.value); }}>
              <option value="">All permitted MDRRMO stations</option>{stations.map(station => <option key={station.id} value={station.id}>{station.name}</option>)}
            </select>
          </label>}
          <button type="submit" disabled={loading || saving} className="min-h-11 rounded-lg bg-blue-700 px-5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50">{loading ? 'Loading tally…' : 'Preview tally'}</button>
        </div>
        {request && <p className="mt-3 text-xs text-slate-600 dark:text-slate-300">Selected dates: {request.fromDate} to {request.toDate} · Philippine time</p>}
        {stationMessage && <p className="mt-2 text-sm text-amber-800 dark:text-amber-200">{stationMessage}</p>}
      </form></>}
      {sharedDates&&<>      <div className="flex flex-wrap items-end gap-3">
        {scope.role==='Admin'&&stations.length>0&&<label className="flex min-w-56 flex-col gap-1.5 text-sm">MDRRMO station<select className={inputClass} value={stationId} disabled={saving} onChange={e=>{invalidate();setStationId(e.target.value);}}><option value="">All permitted MDRRMO stations</option>{stations.map(station=><option key={station.id} value={station.id}>{station.name}</option>)}</select></label>}
        <button type="button" onClick={()=>void loadPreview()} disabled={loading||saving} className="min-h-11 rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white disabled:opacity-50">{loading?'Loading tally…':'Preview tally'}</button>
        <p className="text-xs text-slate-500">Uses the reporting period selected above, by received date in Philippine time.</p>
      </div></>}
      {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200">{error}</p>}
      {message && <p role="status" className="break-words rounded-lg bg-blue-50 p-3 text-sm text-blue-800 dark:bg-blue-950/30 dark:text-blue-200">{message}</p>}
      {!preview && !loading && <p className="text-sm text-slate-600 dark:text-slate-300">Choose a period, then preview the tally before saving Excel or CSV.</p>}
      {loading && <p role="status" className="text-sm text-slate-600 dark:text-slate-300">Loading published emergency reports…</p>}
      {preview && <>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div><h3 className="font-semibold text-slate-900 dark:text-slate-100">{preview.scopeLabel}</h3><p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{preview.fromDate} to {preview.toDate} · Received date, Philippine time</p></div>
          <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm"><div><dt className="text-slate-500 dark:text-slate-400">Categorized incidents</dt><dd className="mt-1 font-semibold text-slate-900 dark:text-slate-100">{totals.incidents}</dd></div>
            <div><dt className="text-slate-500 dark:text-slate-400">Patients in categorized incidents</dt><dd className="mt-1 text-slate-900 dark:text-slate-100"><PatientCount cell={totals} /></dd></div></dl>
        </div>
        {totals.incidents === 0 && totals.uncategorized === 0 && <p className="rounded-lg bg-slate-100 p-3 text-sm text-slate-700 dark:bg-slate-800 dark:text-slate-200">No published emergency incidents in this period. You can save a zero-activity tally.</p>}
        {totals.uncategorized > 0 && <div role="note" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
          <p className="font-semibold">{totals.uncategorized} {totals.uncategorized === 1 ? 'incident needs' : 'incidents need'} a reporting category</p>
          <p className="mt-1">These records are listed below and kept separate from the eight-category totals. Complete their reporting details before treating the tally as complete.</p>
          <p className="mt-2 break-words">References: {recordsNeedingDetails.filter(record => !record.category).map(record => record.reference).join(', ')}</p>
          {recordsNeedingDetails.some(record => !record.category && record.patients === null) && <p className="mt-2">Patient counts are also missing for {recordsNeedingDetails.filter(record => !record.category && record.patients === null).length} of these uncategorized records.</p>}
        </div>}
        <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">Scroll each table horizontally to see all eight categories. Preview rows show only the selected dates. Excel keeps the full calendar template; cells outside your selection stay blank. Patient counts marked “known” are partial; “Not recorded” means no patient count was supplied. Incomplete patient totals are not ranked. Rank 1 is highest; tied totals follow period order. Categorized totals exclude records awaiting a reporting category. {exportVariant === 'tally' ? 'CSV saves the main tally as plain cells; Excel includes formatting and supporting sheets.' : 'The selected export saves detailed statistics in a separate file.'}</p>
        <TallyTable periods={monthly} label="Monthly tally" />
        <TallyTable periods={quarterly} label="Quarterly tally" quarterly />
        {recordsNeedingDetails.length > 0 && <details className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
          <summary className="cursor-pointer text-sm font-semibold text-slate-900 dark:text-slate-100">Records needing details ({recordsNeedingDetails.length})</summary>
          <ul className="mt-3 divide-y divide-slate-200 dark:divide-slate-700">{recordsNeedingDetails.map(record => <li key={record.id} className="py-3 text-sm">
            <p className="font-medium text-slate-900 dark:text-slate-100">{record.reference} · {record.stationName}</p>
            <p className="mt-1 text-slate-600 dark:text-slate-300">{categoryLabel(record.category || '')}{!record.category ? ' · Reporting category not recorded.' : ''}{record.patients === null ? ' · Patient count not recorded.' : ` · Patients recorded: ${record.patients}.`}</p>
            {record.issues.length > 0 && <p className="mt-1 text-slate-600 dark:text-slate-300">{record.issues.join(' ')}</p>}
          </li>)}</ul>
        </details>}
        {preview.excludedNonEmergency > 0 && <p className="text-xs text-slate-600 dark:text-slate-300">{preview.excludedNonEmergency} non-emergency {preview.excludedNonEmergency === 1 ? 'record was' : 'records were'} excluded. Routine transport and office services are outside this emergency tally.</p>}
        {(preview.excludedDisaster ?? 0) > 0 && <p className="text-xs text-slate-600 dark:text-slate-300">Disaster assessments without an emergency tally category excluded: {preview.excludedDisaster}.</p>}
      </>}
    </div>);
  if(embedded) return <section aria-label="MDRRMO incident tally" className="mt-4 space-y-4"><h4 className="font-semibold">MDRRMO incident tally</h4>{content}<div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-4 dark:border-slate-700">{footer}</div></section>;
  return <Modal isOpen onClose={onClose} title="MDRRMO incident tally" size="full" busy={saving}
    description="Published final reports for emergency incidents. Dates follow when the report was received, in Philippine time."
    icon={<FileSpreadsheet className="h-6 w-6 text-blue-600" />} footer={footer}>{content}</Modal>;

}

export default MdrrmoTallyPanel;
