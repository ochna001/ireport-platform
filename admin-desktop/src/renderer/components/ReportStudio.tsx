import { reportTitle, reportDescription, reportTableLabel, reportHeadingLabel } from '../../shared/reportLabels';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Columns, FileSpreadsheet, RotateCcw } from 'lucide-react';
import { Modal } from './ui/Modal';
import { TallyTable } from './MdrrmoTallyPanel';
import { buildTallyDisplayPeriods, MDRRMO_TALLY_CATEGORIES, validateTallyRequest, type MdrrmoTallyData, type MdrrmoTallyRequest } from '../../shared/mdrrmoTally';
import { DEFAULT_REPORT_SORT, REPORT_FIELDS, REPORT_PRESETS, REPORT_SORT_FIELDS, studioTables, validateStudioRequest, type ReportContentMode, type ReportDateBasis, type ReportField, type ReportSort, type ReportTemplate, type StudioData } from '../../shared/reportStudio';
import { reportErrorMessage } from '../../shared/reportError';
import { getSessionScope } from '../utils/sessionScope';

const input = 'mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100';
const button = 'min-h-10 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50 dark:border-slate-600 dark:hover:bg-slate-800';
const phtDay = (date = new Date()) => new Date(date.getTime() + 28800000).toISOString().slice(0, 10);
const mdrrmoMonthlyActivity = REPORT_PRESETS.find(preset => preset.name === 'MDRRMO monthly activity')!;
const mdrrmoOriginalTally = REPORT_PRESETS.find(preset => preset.layout === 'mdrrmo')!;
const MDRRMO_DEFAULT_CATEGORIES = [
  ...MDRRMO_TALLY_CATEGORIES.map(c => c.label.toLowerCase().replace(/\b\w/g, v => v.toUpperCase())),
  'Flood', 'Landslide', 'Earthquake', 'Typhoon',
];
const AGENCY_DEFAULT_CATEGORIES: Record<ReportTemplate['agency'], string[]> = {
  BFP: ['Fire', 'Technical rescue', 'Other emergency', 'Structural', 'Non-structural', 'Transport / vehicular'],
  MDRRMO: MDRRMO_DEFAULT_CATEGORIES,
  PNP: ['Theft', 'Robbery', 'Physical Injury', 'Vehicular Accident', 'Traffic Violation', 'Trespassing', 'Public Disturbance', 'Domestic Dispute'],
  all: [...new Set(['Fire', 'Technical rescue', 'Other emergency', ...MDRRMO_DEFAULT_CATEGORIES, 'Theft', 'Robbery', 'Physical Injury'])],
};
type Props = { isOpen?: boolean; onClose?: () => void; initialFromDate?: string; initialToDate?: string; initialAgency?: string; onOpenRawExport?: () => void };
type Station = { id: number; name: string; agency: string };

export default function ReportStudio({ isOpen = true, onClose = () => {}, initialFromDate, initialToDate, initialAgency, onOpenRawExport }: Props) {
  const scope = getSessionScope();
  const ownAgency = (scope.agencyShortName || '').toUpperCase().replace('PDRRMO', 'MDRRMO');
  const isAdmin = scope.role === 'Admin';
  const storageKey = `ireport-report-templates-v1:${scope.userId || scope.role}:${scope.stationId || 'all'}`;
  const initialPreset = REPORT_PRESETS.find(p => p.agency === (initialAgency || ownAgency).toUpperCase().replace('PDRRMO', 'MDRRMO')) || REPORT_PRESETS[0];
  const [template, setTemplate] = useState<ReportTemplate>(() => {
    const cloned = structuredClone(initialPreset);
    return cloned.layout === 'matrix' && cloned.includeTotals === undefined ? { ...cloned, includeTotals: false } : cloned;
  });
  const [fromDate, setFrom] = useState(initialFromDate || `${phtDay().slice(0, 7)}-01`);
  const [toDate, setTo] = useState(initialToDate || phtDay());
  const [period, setPeriod] = useState('custom');
  const [dateBasis, setDateBasis] = useState<ReportDateBasis>('received');
  const [includeUnpublished, setIncludeUnpublished] = useState(false);
  const [stationId, setStation] = useState('');
  const [category, setCategory] = useState('');
  const [stations, setStations] = useState<Station[]>([]);
  const [stationError, setStationError] = useState('');
  const [knownCategories, setKnownCategories] = useState<string[]>([]);
  const [saved, setSaved] = useState<ReportTemplate[]>([]);
  const [fieldSearch, setFieldSearch] = useState('');
  const [showAllFields, setShowAllFields] = useState(false);
  const [data, setData] = useState<StudioData | null>(null);
  const [tally, setTally] = useState<MdrrmoTallyData | null>(null);
  const [previewSignature, setPreviewSignature] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [sheet, setSheet] = useState('');
  const [includedSheets, setIncludedSheets] = useState<string[] | null>(null);
  const [worksheetLayout, setWorksheetLayout] = useState<'combined' | 'separate'>('combined');
  const [format, setFormat] = useState<'xlsx' | 'csv' | 'pdf'>('xlsx');
  const [variant, setVariant] = useState<'tally' | 'details'>('tally');
  const generation = useRef(0);
  const hasOpened = useRef(isOpen);
  const mounted = useRef(true);
  const originalTally = template.layout === 'mdrrmo';
  const grandTotalOnly = !originalTally && template.contentMode === 'grand_total';
  const fixedLayout = originalTally || template.layout === 'bfp';
  const effectiveDateBasis: ReportDateBasis = originalTally || includeUnpublished ? 'received' : dateBasis;
  const effectiveIncludeUnpublished = !originalTally && includeUnpublished;
  const filters = { ...(stationId ? { stationId: Number(stationId) } : {}), ...(category ? { category } : {}) };
  const studioScopeOptions = {
    ...(effectiveDateBasis !== 'received' ? { dateBasis: effectiveDateBasis } : {}),
    ...(effectiveIncludeUnpublished ? { includeUnpublished: true } : {}),
  };
  // Changing the row order can reuse the existing preview data.
  const { sort: storedSort, ...templateSettings } = template;
  const sort = storedSort ?? DEFAULT_REPORT_SORT;
  const sortKind = REPORT_SORT_FIELDS.find(([field]) => field === sort.field)?.[2];
  const signature = JSON.stringify({ template: templateSettings, fromDate, toDate, ...filters, ...studioScopeOptions });
  const currentSignature = useRef(signature);
  currentSignature.current = signature;
  const fresh = previewSignature === signature && !!(data || tally);
  const tables = useMemo(() => data && !originalTally ? studioTables(data, template) : [], [data, template, originalTally]);
  const includedTables = grandTotalOnly ? tables : tables.filter(t => includedSheets === null || includedSheets.includes(t.name));
  const selectedTable = includedTables.find(t => t.name === sheet) || includedTables[0];
  const previewTables = grandTotalOnly ? includedTables : sheet === '__all' ? includedTables : selectedTable ? [selectedTable] : [];
  const tallyGrouping = sheet === 'Quarterly tally' ? 'quarter' : 'month';
  const periods = useMemo(() => tally ? buildTallyDisplayPeriods(tally, tallyGrouping).filter(p => p.included) : [], [tally, tallyGrouping]);
  const availableStations = stations.filter(s => template.agency === 'all' || s.agency === template.agency);
  const categoryOptions = useMemo(() => {
    const defaults = AGENCY_DEFAULT_CATEGORIES[template.agency] || [];
    return [...new Set([...knownCategories, ...defaults, ...(category ? [category] : [])])];
  }, [knownCategories, template.agency, category]);
  const fieldOptions = REPORT_FIELDS.filter(f => (showAllFields || template.agency === 'all' || !['BFP', 'PNP', 'MDRRMO'].includes(f[2]) || f[2] === template.agency) && f[1].toLowerCase().includes(fieldSearch.toLowerCase()));
  const availablePresets = REPORT_PRESETS.filter(p => isAdmin || !ownAgency || p.agency === ownAgency || p.agency === 'all');
  const recordCount = originalTally ? tally?.records.length : data?.records.length;
  const missingCount = originalTally ? tally?.records.filter(r => !r.category || r.patients === null || r.issues.length > 0).length || 0 : data?.records.filter(r => template.columns.some(c => r[c.key] === null || r[c.key] === '')).length || 0;

  useEffect(() => {
    mounted.current = true;
    try { const items = JSON.parse(localStorage.getItem(storageKey) || '[]'); setSaved(Array.isArray(items) ? items.slice(0, 50).map(template => validateStudioRequest({ fromDate: '2026-01-01', toDate: '2026-12-31', template }).template) : []); } catch { setSaved([]); }
    return () => { mounted.current = false; generation.current++; };
  }, [storageKey]);
  useEffect(() => {
    if (!isOpen || hasOpened.current) return;
    hasOpened.current = true;
    chooseTemplate(initialPreset);
    setFrom(initialFromDate || `${phtDay().slice(0, 7)}-01`);
    setTo(initialToDate || phtDay());
  }, [isOpen, initialAgency, initialFromDate, initialToDate]);
  useEffect(() => {
    if (!isOpen || !isAdmin || stations.length) return;
    let active = true;
    Promise.all([window.api.getAgencies(), window.api.getAgencyStations()]).then(([agencies, all]) => {
      if (!active) return;
      const names = new Map(agencies.map(a => [Number(a.id), String(a.short_name).toUpperCase().replace('PDRRMO', 'MDRRMO')]));
      setStations(all.map(s => ({ id: Number(s.id), name: s.name, agency: names.get(Number(s.agency_id)) || '' })));
    }).catch(() => { if (active) setStationError('The station list could not load. You can still preview reports from stations your account can access.'); });
    return () => { active = false; };
  }, [isOpen, isAdmin]);
  useEffect(() => { setIncludedSheets(null); setSheet(''); }, [template.layout, template.agency, template.contentMode]);
  useEffect(() => { if (originalTally && format === 'pdf') setFormat('xlsx'); }, [originalTally, format]);
  useEffect(() => { generation.current++; setLoading(false); setError(''); setMessage(''); }, [signature]);
  useEffect(() => { if (!isOpen) { generation.current++; setLoading(false); } }, [isOpen]);

  function chooseTemplate(next: ReportTemplate) {
    const cloned = structuredClone(next);
    if (cloned.layout === 'matrix' && cloned.includeTotals === undefined) cloned.includeTotals = false;
    setTemplate(cloned);
    setStation('');
    setCategory('');
    setKnownCategories([]);
    setSheet('');
    setIncludedSheets(null);
    setFieldSearch('');
    setData(null);
    setTally(null);
    setPreviewSignature('');
  }
  function selectContentMode(value: string) {
    if (value === 'original_mdrrmo') {
      const next = structuredClone(mdrrmoOriginalTally);
      setTemplate(next);
      setSheet('');
      setIncludedSheets(null);
      setData(null);
      setTally(null);
      setPreviewSignature('');
      if (format === 'pdf') setFormat('xlsx');
      return;
    }
    const mode = value as ReportContentMode;
    if (originalTally) {
      const next = structuredClone(mdrrmoMonthlyActivity);
      next.includeTotals = false;
      next.contentMode = mode === 'grand_total' ? 'grand_total' : undefined;
      setTemplate(next);
      setCategory(MDRRMO_TALLY_CATEGORIES.find(c => c.key === category)?.label.toLowerCase().replace(/\b\w/g, v => v.toUpperCase()) || '');
      setSheet('');
      setIncludedSheets(null);
      setData(null);
      setTally(null);
      setPreviewSignature('');
      return;
    }
    setTemplate(previous => {
      const next: ReportTemplate = { ...previous };
      if (mode === 'grand_total') next.contentMode = 'grand_total';
      else delete next.contentMode;
      return next;
    });
    setSheet('');
    setIncludedSheets(null);
  }
  function selectPeriod(value: string) {
    setPeriod(value);
    if (value === 'custom') return;
    const today = phtDay();
    if (value === 'today') {
      setFrom(today);
      setTo(today);
      return;
    }
    const now = new Date(Date.now() + 28800000);
    if (value === 'week') {
      const daysSinceMonday = (now.getUTCDay() + 6) % 7;
      const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysSinceMonday));
      setFrom(monday.toISOString().slice(0, 10));
      setTo(today);
      return;
    }
    const year = now.getUTCFullYear(), month = now.getUTCMonth();
    const startMonth = value === 'quarter' ? Math.floor(month / 3) * 3 : value === 'year' ? 0 : month;
    setFrom(new Date(Date.UTC(year, startMonth, 1)).toISOString().slice(0, 10));
    setTo(today);
  }
  function makeCopy() {
    setIncludedSheets(null);
    setSheet('');
    if (originalTally) setCategory(MDRRMO_TALLY_CATEGORIES.find(c => c.key === category)?.label.toLowerCase().replace(/\b\w/g, v => v.toUpperCase()) || '');
    setData(null);
    setTally(null);
    setPreviewSignature('');
    setTemplate({ ...template, name: `Custom ${template.agency === 'all' ? 'incident' : template.agency} report`, layout: 'register' });
  }
  function toggleField(key: ReportField) {
    const found = template.columns.some(c => c.key === key);
    if (found && template.columns.length === 1) return;
    setTemplate({ ...template, columns: found ? template.columns.filter(c => c.key !== key) : [...template.columns, { key, label: REPORT_FIELDS.find(f => f[0] === key)![1] }] });
  }
  function moveField(index: number, step: number) {
    const columns = [...template.columns];
    [columns[index], columns[index + step]] = [columns[index + step], columns[index]];
    setTemplate({ ...template, columns });
  }
  function saveTemplate() {
    try {
      const valid = validateStudioRequest({ fromDate, toDate, template }).template;
      if (saved.length >= 50) throw new Error('Remove a saved template before adding another.');
      const next = [...saved, valid];
      localStorage.setItem(storageKey, JSON.stringify(next));
      setSaved(next);
      setMessage('Report settings saved on this PC.');
    } catch (e) { setError((e as Error).message); }
  }
  async function preview() {
    const ticket = ++generation.current, started = signature;
    setError('');
    setMessage('');
    try {
      const request = validateStudioRequest({ template, fromDate, toDate, ...filters, ...studioScopeOptions });
      setLoading(true);
      if (originalTally) {
        const result = await window.api.getMdrrmoTally(validateTallyRequest({ fromDate, toDate, ...filters } as MdrrmoTallyRequest));
        if (mounted.current && ticket === generation.current && currentSignature.current === started) {
          setTally(result);
          setData(null);
          setSheet(sheet || 'Monthly tally');
          setPreviewSignature(started);
        }
      } else {
        const result = await window.api.previewReportStudio(request);
        if (mounted.current && ticket === generation.current && currentSignature.current === started) {
          setData(result);
          setTally(null);
          setPreviewSignature(started);
          if (!category) {
            const loaded = result.availableCategories?.length
              ? result.availableCategories
              : [...new Set(result.records.map(r => r.category).filter((v): v is string => typeof v === 'string' && !!v))].sort();
            setKnownCategories(loaded);
          }
        }
      }
    } catch (e) { if (mounted.current && ticket === generation.current) setError(reportErrorMessage(e, 'Could not load the report. Please try again.')); }
    finally { if (mounted.current && ticket === generation.current) setLoading(false); }
  }
  async function download() {
    if (!fresh || saving) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      if (originalTally) {
        const tallyFormat = format === 'csv' ? 'csv' : 'xlsx';
        const result = await window.api.exportMdrrmoTally({ ...validateTallyRequest({ fromDate, toDate, ...filters } as MdrrmoTallyRequest), format: tallyFormat, variant });
        if (result.canceled) setMessage('Save canceled. Your preview is still available.');
        else if (result.success) setMessage(`File saved${result.path ? ` to: ${result.path}` : '.'}${result.warning ? ` ${result.warning}` : ''}`);
        else throw new Error(result.warning || 'Could not save the report.');
      } else {
        const request = validateStudioRequest({ template, fromDate, toDate, ...filters, ...studioScopeOptions });
        const result = await window.api.exportReportStudio({ ...request, format, sheets: includedTables.map(t => t.name), worksheetLayout });
        setMessage(result.canceled ? 'Save canceled. Your preview is still available.' : `File saved to: ${result.path}`);
      }
    } catch (e) { setError(reportErrorMessage(e, 'Could not save the report. Please try again.')); }
    finally { setSaving(false); }
  }

  const formatButtonLabel = format === 'xlsx' ? 'Excel' : format === 'pdf' ? 'PDF' : 'CSV';
  const footer = <>
    <span className="mr-auto hidden text-xs text-slate-500 lg:block">{originalTally ? (format === 'xlsx' ? 'All sheets from the MDRRMO template' : 'MDRRMO tables as plain data') : grandTotalOnly ? 'Grand total only (1 table)' : data ? `${includedTables.length} ${includedTables.length === 1 ? 'table' : 'tables'} in this file` : effectiveIncludeUnpublished ? 'Includes unpublished non-rejected incidents' : 'Uses published final reports'}</span>
    <button className={button} disabled={saving} onClick={onClose}>Close</button>
    <button className={button} disabled={loading || saving} onClick={() => void preview()}>{loading ? 'Generating…' : data || tally ? 'Refresh preview' : 'Generate preview'}</button>
    <select aria-label="File type" value={format} disabled={saving} onChange={e => setFormat(e.target.value as 'xlsx' | 'csv' | 'pdf')} className="min-h-10 rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-800"><option value="xlsx">Excel (.xlsx)</option>{!originalTally && <option value="pdf">PDF (.pdf)</option>}<option value="csv">CSV (plain data)</option></select>
    <button className="min-h-10 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50" disabled={!fresh || saving || loading || (!originalTally && !includedTables.length) || (originalTally && variant === 'details' && fromDate.slice(0, 4) !== toDate.slice(0, 4)) || (!originalTally && !grandTotalOnly && template.layout === 'register' && !data?.records.length)} onClick={() => void download()}>{saving ? 'Saving…' : `Save ${formatButtonLabel} file`}</button>
  </>;

  return <Modal isOpen={isOpen} onClose={onClose} title="Create report" description={effectiveIncludeUnpublished ? 'Operational tally including unpublished non-rejected incidents. Choose dates, preview the results, and save a file.' : 'Includes published final reports by default. Choose dates, preview the results, and save a file.'} size="full" busy={saving} footer={footer} icon={<FileSpreadsheet size={23} className="text-blue-700" />} panelClassName="h-[90vh]" bodyClassName="min-h-0 flex-1 overflow-hidden">
    <div className="grid h-full min-h-0 grid-cols-1 overflow-y-auto md:grid-cols-[20rem_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)] md:overflow-hidden">
      <aside aria-label="Report settings" className="min-h-0 border-b border-slate-200 bg-slate-50/70 p-5 md:overflow-y-auto md:border-b-0 md:border-r dark:border-slate-700 dark:bg-slate-900/50">
        <fieldset disabled={saving} className="space-y-4">
          <label className="block text-sm font-medium">Report type<select aria-label="Report type" className={input} value={saved.findIndex(t => JSON.stringify(t) === JSON.stringify(template)) >= 0 ? `saved:${saved.findIndex(t => JSON.stringify(t) === JSON.stringify(template))}` : REPORT_PRESETS.some(p => p.name === template.name && p.layout === template.layout) ? template.name : 'custom'} onChange={e => { const next = e.target.value.startsWith('saved:') ? saved[Number(e.target.value.slice(6))] : REPORT_PRESETS.find(p => p.name === e.target.value); if (next) chooseTemplate(next); }}>
            {availablePresets.map(p => <option key={p.name} value={p.name}>{reportTitle(p)}</option>)}
            {saved.length > 0 && <optgroup label="Saved report settings">{saved.map((p, i) => <option key={i} value={`saved:${i}`}>{reportTitle(p)}</option>)}</optgroup>}
            {!REPORT_PRESETS.some(p => p.name === template.name && p.layout === template.layout) && <option value="custom">{reportTitle(template)}</option>}
          </select></label><p className="!mt-2 text-xs leading-relaxed text-slate-500">{reportDescription(template)}</p>
          <label className="block text-sm font-medium">Report contents<select aria-label="Report contents" className={input} value={originalTally ? 'original_mdrrmo' : grandTotalOnly ? 'grand_total' : 'tables'} onChange={e => selectContentMode(e.target.value)}>
            <option value="tables">Choose tables (breakdown &amp; list)</option>
            <option value="grand_total">Grand total only (single count)</option>
            {template.agency === 'MDRRMO' && <option value="original_mdrrmo">Original MDRRMO workbook</option>}
          </select></label>
          <div className="space-y-3"><label className="block text-sm font-medium">Date range<select aria-label="Date range" className={input} value={period} onChange={e => selectPeriod(e.target.value)}><option value="today">Today</option><option value="week">This week (Mon–today)</option><option value="month">This month (up to today)</option><option value="quarter">This quarter (up to today)</option><option value="year">This year (up to today)</option><option value="custom">Choose dates</option></select></label>
            <div className="grid grid-cols-2 gap-2"><label className="text-sm">Start date<input aria-label="Start date" className={input} type="date" value={fromDate} onChange={e => { setPeriod('custom'); setFrom(e.target.value); }} /></label><label className="text-sm">End date<input aria-label="End date" className={input} type="date" value={toDate} onChange={e => { setPeriod('custom'); setTo(e.target.value); }} /></label></div>
            {!originalTally && <label className="block text-sm font-medium">Count dates by<select aria-label="Count dates by" className={input} value={effectiveDateBasis} disabled={effectiveIncludeUnpublished} onChange={e => setDateBasis(e.target.value as ReportDateBasis)}><option value="received">Date received</option><option value="published">Date published</option></select></label>}
            <p className="text-xs leading-relaxed text-slate-500">{effectiveDateBasis === 'published' ? 'Includes reports published between these dates, in Philippine time.' : 'Includes reports received between these dates, in Philippine time.'}</p>
          </div>
          {!originalTally && <div className="space-y-1"><label className="block text-sm font-medium">Records to include<select aria-label="Records to include" className={input} value={includeUnpublished ? 'all_non_rejected' : 'published_only'} onChange={e => setIncludeUnpublished(e.target.value === 'all_non_rejected')}><option value="published_only">Published final reports only</option><option value="all_non_rejected">Include unpublished incidents (non-rejected)</option></select></label>{effectiveIncludeUnpublished && <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-300">Operational tally: includes open, resolved, and draft incidents without a published final report.</p>}</div>}
          {isAdmin ? <label className="block text-sm font-medium">Reporting station<select className={input} value={stationId} onChange={e => setStation(e.target.value)}><option value="">All stations I can access</option>{availableStations.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label> : <div className="rounded-lg bg-white p-3 text-sm dark:bg-slate-800"><span className="block text-xs text-slate-500">Your station</span>{scope.stationName || 'Your assigned station'}</div>}
          {stationError && <p className="text-xs text-amber-800 dark:text-amber-300">{stationError}</p>}
          {!originalTally && !grandTotalOnly && (
            <div className="space-y-2">
              <label className="block text-sm font-medium">
                Sort incident list by
                <select className={input} value={sort.field} onChange={event => {
                  setTemplate(previous => ({ ...previous, sort: { ...sort, field: event.target.value as ReportSort['field'] } }));
                }}>
                  {REPORT_SORT_FIELDS.map(([field, label]) => <option key={field} value={field}>{label}</option>)}
                </select>
              </label>
              <label className="block text-sm font-medium">
                Sort order
                <select className={input} value={sort.direction} onChange={event => {
                  setTemplate(previous => ({ ...previous, sort: { ...sort, direction: event.target.value as ReportSort['direction'] } }));
                }}>
                  <option value="asc">{sortKind === 'date' ? 'Oldest first' : sortKind === 'number' ? 'Lowest first' : 'A to Z'}</option>
                  <option value="desc">{sortKind === 'date' ? 'Newest first' : sortKind === 'number' ? 'Highest first' : 'Z to A'}</option>
                </select>
              </label>
            </div>
          )}
          {originalTally && <label className="block text-sm font-medium">File contents<select aria-label="File contents" className={input} value={variant} onChange={e => setVariant(e.target.value as 'tally' | 'details')}><option value="tally">Incident and patient tally</option><option value="details">Detailed statistics</option></select><span className="mt-2 block text-xs font-normal leading-relaxed text-slate-500">{format === 'xlsx' ? 'Uses the original MDRRMO template. All its sheets are saved together.' : 'CSV saves plain data without spreadsheet formatting. Choose Excel to keep the template layout.'}</span>{variant === 'details' && fromDate.slice(0, 4) !== toDate.slice(0, 4) && <span className="mt-2 block text-xs font-normal text-amber-800 dark:text-amber-300">For detailed statistics, the start and end dates must be in the same year.</span>}</label>}
          {!originalTally && !grandTotalOnly && <div className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700"><label className="block text-sm font-medium">Arrange tables in Excel<select aria-label="Arrange tables in Excel" className={input} value={worksheetLayout} onChange={e => setWorksheetLayout(e.target.value as 'combined' | 'separate')}><option value="combined">Summary tables on one sheet</option><option value="separate">One table per sheet</option></select></label><p className="text-xs leading-relaxed text-slate-500">{worksheetLayout === 'combined' ? 'Summary tables share one sheet. The incident list and missing-details check have separate sheets.' : 'Each selected table gets a separate sheet in the same Excel file.'}</p>
            <details><summary className="cursor-pointer text-sm font-semibold">Choose tables to save {data && `(${includedTables.length} of ${tables.length})`}</summary><div className="mt-3 space-y-2">
              {template.layout === 'matrix' && <label className="flex min-h-9 items-center gap-2 text-sm"><input type="checkbox" checked={template.includeTotals !== false} onChange={e => setTemplate(prev => ({ ...prev, includeTotals: e.target.checked }))} />Include overall total row &amp; column</label>}
              <label className="flex min-h-9 items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(template.includeGrandTotalSheet)} onChange={e => setTemplate(prev => ({ ...prev, includeGrandTotalSheet: e.target.checked }))} />Include Grand total table</label>
              {data ? <><div className="flex flex-wrap gap-2"><button className={button} onClick={() => setIncludedSheets(null)}>Select all tables</button>{selectedTable && sheet !== '__all' && <button className={button} onClick={() => { setIncludedSheets([selectedTable.name]); setSheet(selectedTable.name); }}>Save only this table</button>}</div><div role="group" aria-label="Included report tables" className="max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2 dark:border-slate-700 dark:bg-slate-800">{tables.map(table => <label key={table.name} className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" checked={includedTables.some(t => t.name === table.name)} disabled={includedTables.length === 1 && includedTables[0].name === table.name} onChange={() => setIncludedSheets(includedTables.some(t => t.name === table.name) ? includedTables.filter(t => t.name !== table.name).map(t => t.name) : tables.filter(t => includedTables.some(v => v.name === t.name) || t.name === table.name).map(t => t.name))} />{reportTableLabel(table.name)}</label>)}</div></> : <p className="text-xs text-slate-500">All tables are selected. Generate a preview to choose which tables to save.</p>}</div></details></div>}
          <details className="border-t border-slate-200 pt-4 dark:border-slate-700"><summary className="cursor-pointer text-sm font-semibold">Filter reports</summary><div className="mt-3 space-y-3">
            {isAdmin && <label className="block text-sm">Agency<select className={input} value={template.agency} onChange={e => { const agency = e.target.value as ReportTemplate['agency']; setTemplate({ ...template, name: REPORT_PRESETS.some(p => p.name === template.name && p.agency !== 'all' && p.agency !== agency) ? `Custom ${agency === 'all' ? 'incident' : agency} report` : template.name, agency, layout: fixedLayout ? 'register' : template.layout }); setData(null); setTally(null); setPreviewSignature(''); setStation(''); setCategory(''); setKnownCategories([]); }}><option value="all">All agencies</option>{['PNP', 'BFP', 'MDRRMO'].map(a => <option key={a}>{a}</option>)}</select></label>}
            <label className="block text-sm">Incident type<select className={input} value={category} onChange={e => setCategory(e.target.value)}><option value="">All incident types</option>{originalTally ? MDRRMO_TALLY_CATEGORIES.map(c => <option key={c.key} value={c.key}>{c.label.toLowerCase().replace(/\b\w/g, v => v.toUpperCase())}</option>) : categoryOptions.map(c => <option key={c}>{c}</option>)}</select></label>
            {!originalTally && !knownCategories.length && <p className="text-xs text-slate-500">Common types are listed above; generate a preview to include custom types from your reports.</p>}
            {!fixedLayout && !grandTotalOnly && <label className="block text-sm">Show incidents as<select className={input} value={template.layout} onChange={e => { const nextLayout = e.target.value as 'register' | 'matrix'; setTemplate({ ...template, layout: nextLayout, ...(nextLayout === 'matrix' && template.includeTotals === undefined ? { includeTotals: false } : {}) }); }}><option value="register">One row per incident</option><option value="matrix">Totals by period</option></select></label>}
            {!grandTotalOnly && (template.layout === 'matrix' || template.layout === 'bfp') && <label className="block text-sm">Summarize by<select className={input} value={template.group} onChange={e => setTemplate({ ...template, group: e.target.value as 'month' | 'quarter' })}><option value="month">Month</option><option value="quarter">Quarter</option>{template.layout === 'matrix' && <><option value="station">Station</option><option value="category">Incident type</option></>}</select></label>}
            {(template.layout === 'matrix' || grandTotalOnly) && <label className="block text-sm">What to total<select className={input} value={template.metric} onChange={e => setTemplate({ ...template, metric: e.target.value as ReportTemplate['metric'] })}><option value="incidents">Incidents</option><option value="patients">Patients recorded</option><option value="damage">Estimated damage (PHP)</option><option value="injured">Reported injuries</option><option value="deaths">Reported deaths</option><option value="victims">Persons affected</option></select></label>}
          </div></details>
          <details className="border-t border-slate-200 pt-4 dark:border-slate-700"><summary className="cursor-pointer text-sm font-semibold"><Columns className="mr-2 inline" size={15} />Add or remove columns <span className="font-normal text-slate-500">{!fixedLayout && `(${template.columns.length})`}</span></summary>
            {fixedLayout ? <div className="mt-3 space-y-3"><p className="text-xs leading-relaxed text-slate-500">To change columns, create a separate custom report. The original template stays available.</p><button className={button} onClick={makeCopy}>Create editable copy</button></div> : <div className="mt-3 space-y-3">
              <label className="block text-sm">Search columns<input type="search" className={input} value={fieldSearch} placeholder="Search column names" onChange={e => setFieldSearch(e.target.value)} /></label>
              <div className="max-h-52 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2 dark:border-slate-700 dark:bg-slate-800" role="group" aria-label="Available columns">{fieldOptions.map(f => <label key={f[0]} className="flex min-h-10 cursor-pointer items-center gap-2 px-1 text-sm"><input type="checkbox" checked={template.columns.some(c => c.key === f[0])} disabled={template.columns.length === 1 && template.columns[0].key === f[0]} onChange={() => toggleField(f[0])} />{f[1]}</label>)}{!fieldOptions.length && <p className="p-2 text-sm text-slate-500">No matching columns.</p>}</div>
              <label className="flex items-center gap-2 text-xs text-slate-500"><input type="checkbox" checked={showAllFields} onChange={e => setShowAllFields(e.target.checked)} />Show columns from other agencies</label>
              <p className="text-xs font-semibold text-slate-500">Column order</p>
              {template.columns.map((c, i) => <div key={c.key} className="flex items-center gap-1"><input aria-label={`Column heading: ${REPORT_FIELDS.find(f => f[0] === c.key)?.[1] || c.label}`} className={`${input} min-w-0`} maxLength={80} value={c.label} onChange={e => setTemplate({ ...template, columns: template.columns.map(v => v.key === c.key ? { ...v, label: e.target.value } : v) })} />{[-1, 1].map(step => <button key={step} aria-label={`Move ${c.label} ${step < 0 ? 'up' : 'down'}`} className="mt-1 rounded p-2 hover:bg-slate-200 disabled:opacity-30 dark:hover:bg-slate-700" disabled={i + step < 0 || i + step >= template.columns.length} onClick={() => moveField(i, step)}>{step < 0 ? <ArrowUp size={15} /> : <ArrowDown size={15} />}</button>)}</div>)}
              <button className={button} onClick={() => setTemplate({ ...template, columns: structuredClone((REPORT_PRESETS.find(p => p.agency === template.agency) || REPORT_PRESETS[0]).columns) })}><RotateCcw className="mr-1 inline" size={14} />Reset columns</button>
              {template.layout === 'matrix' && <p className="text-xs text-slate-500">These columns appear in the incident list saved with the summary.</p>}
            </div>}
          </details>
          <details className="border-t border-slate-200 pt-4 dark:border-slate-700"><summary className="cursor-pointer text-sm font-semibold">Save report settings</summary><div className="mt-3 space-y-3"><label className="block text-sm">{fixedLayout ? 'Template name' : 'Report title'}<input aria-label={fixedLayout ? 'Template name' : 'Report title'} className={input} maxLength={100} value={reportTitle(template)} onChange={e => setTemplate({ ...template, name: e.target.value })} /></label><button className={button} onClick={saveTemplate}>Save these settings</button>
            {saved.length > 0 && <button className={button} onClick={() => { const next = saved.filter(t => t.name !== template.name); localStorage.setItem(storageKey, JSON.stringify(next)); setSaved(next); }}>Remove saved settings for this report</button>}
            <label className="block text-sm">Import saved settings<input className="mt-1 w-full text-xs" type="file" accept=".json" onChange={async e => { try { const file = e.target.files?.[0]; if (!file) return; if (file.size > 50000) throw new Error('Template settings must be smaller than 50 KB.'); const parsed = JSON.parse(await file.text()); if (parsed.version !== 1) throw new Error('Unsupported template version.'); chooseTemplate(validateStudioRequest({ fromDate, toDate, template: parsed.template }).template); } catch (e) { setError((e as Error).message); } }} /></label>
            <button className={button} onClick={() => { const url = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, template }, null, 2)], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = 'iReport-template.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }}>Export saved settings</button>
            {onOpenRawExport && <button className={`${button} w-full`} onClick={onOpenRawExport}>Advanced: export original submissions</button>}
          </div></details>
        </fieldset>
      </aside>
      <section aria-label="Report preview" className="min-h-0 min-w-0 bg-white p-5 md:overflow-y-auto dark:bg-slate-900">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><div><h3 className="font-semibold">Report preview</h3><p className="mt-1 text-xs text-slate-500">{(data?.fromDate || tally?.fromDate || fromDate) || 'Choose dates'} to {data?.toDate || tally?.toDate || toDate} · {effectiveDateBasis === 'published' ? 'Date published' : 'Date received'} · Philippine time</p></div>{(data || tally) && !grandTotalOnly && <label className="text-sm">Table to preview<select aria-label="Table to preview" className={input} value={originalTally ? (sheet === 'Quarterly tally' ? sheet : 'Monthly tally') : sheet === '__all' ? '__all' : selectedTable?.name || ''} onChange={e => setSheet(e.target.value)}>{originalTally ? ['Monthly tally', 'Quarterly tally'].map(v => <option key={v} value={v}>{reportTableLabel(v)}</option>) : <><option value="__all">Show all selected tables</option>{includedTables.map(t => <option key={t.name} value={t.name}>{reportTableLabel(t.name)}</option>)}</>}</select></label>}</div>
        {error && <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">{error}</p>}
        {message && <p role="status" className="mb-4 break-words rounded-lg bg-blue-50 p-3 text-sm text-blue-800 dark:bg-blue-950 dark:text-blue-200">{message}</p>}
        {loading && <p role="status" className="mb-4 rounded-lg bg-blue-50 p-3 text-sm text-blue-800 dark:bg-blue-950 dark:text-blue-200">Generating your report preview…</p>}
        {!fresh && (data || tally) && <p role="status" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">Dates or settings changed. Refresh the preview before saving.</p>}
        {!(data || tally) ? <div className="flex min-h-72 flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 p-8 text-center dark:border-slate-700"><FileSpreadsheet size={36} className="mb-3 text-slate-400" /><h4 className="font-semibold">Preview your report</h4><p className="mt-2 max-w-sm text-sm leading-relaxed text-slate-500">Choose a report type and date range, then select Generate preview. {effectiveIncludeUnpublished ? 'Counts include unpublished non-rejected incidents from the stations you can access.' : 'Counts use published final reports from the stations you can access.'}</p></div> : <div className={!fresh ? 'opacity-60' : ''}>
          <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm"><span className="font-semibold">{recordCount} {recordCount === 1 ? 'incident' : 'incidents'}</span><span className="text-slate-500">{originalTally ? tally?.scopeLabel : data?.scope}</span>{data?.includeUnpublished && <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">Operational tally · includes unpublished incidents</span>}</div>
          {tally && <div className="mb-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-700 dark:bg-slate-800 dark:text-slate-200">
            <p>This tally covers emergency incidents and patients. Monthly activity includes all published MDRRMO reports in the selected dates.</p>
            {(tally.excludedNonEmergency > 0 || (tally.excludedDisaster ?? 0) > 0) && <p className="mt-2">
              Excluded from this tally: {tally.excludedNonEmergency} non-emergency or standby reports and {tally.excludedDisaster ?? 0} disaster assessments without a tally category.
            </p>}
            <button type="button" className="mt-2 font-semibold text-blue-700 underline dark:text-blue-300" onClick={() => { chooseTemplate(mdrrmoMonthlyActivity); setStation(stationId); }}>Open MDRRMO monthly activity</button>
          </div>}
          {recordCount === 0 && <p className="mb-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-600 dark:bg-slate-800 dark:text-slate-300">{tally ? 'No published emergency reports match your dates and filters.' : data?.includeUnpublished ? 'No non-rejected incidents match your dates and filters.' : 'No incidents with published final reports match your dates and filters.'}</p>}
          {!grandTotalOnly && missingCount > 0 && <details className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200"><summary className="cursor-pointer font-medium">{missingCount} {missingCount === 1 ? 'report needs' : 'reports need'} more information</summary><p className="mt-2 leading-relaxed">{originalTally ? 'Patient totals marked with “known” are partial. “Not recorded” means no patient count was supplied. Incomplete patient totals are not ranked.' : 'Not recorded means a detail is missing; it will be blank in the saved file. 0 means zero was recorded. A total marked with ≥ is a known minimum because some values are missing.'}</p>{tally && <ul className="mt-2">{tally.records.filter(r => !r.category || r.patients === null || r.issues.length).slice(0, 20).map(r => <li key={r.id}>{r.reference}: {!r.category ? 'reporting category missing; ' : ''}{r.patients === null ? 'patient count missing' : r.issues.join(' ')}</li>)}</ul>}</details>}
          {originalTally ? <><p className="mb-3 text-xs leading-relaxed text-slate-500">The preview shows only your selected dates. {format === 'xlsx' ? 'The saved file keeps all sheets from the original MDRRMO template.' : 'CSV saves the tables as plain data.'} {variant === 'details' ? 'The detailed tables are in the saved workbook; this preview shows incident totals.' : 'Calendar cells outside your selected dates stay blank.'}</p><TallyTable periods={periods} label={sheet === 'Quarterly tally' ? 'Quarterly totals' : 'Monthly totals'} quarterly={sheet === 'Quarterly tally'} /></> : <><div className="mb-4 flex flex-wrap items-center gap-2 text-sm"><span className="font-medium">{includedTables.length} {includedTables.length === 1 ? 'table' : 'tables'} included</span><span className="text-slate-500">{grandTotalOnly ? 'Single grand total for your selected scope and dates (no breakdown)' : worksheetLayout === 'combined' ? 'Summary tables together; incident list and missing details on separate sheets' : 'One table per sheet, all in one file'}</span></div>{previewTables.map(table => <section key={table.name} className="mb-7" aria-label={`${reportTableLabel(table.name)} preview`}><h4 className="mb-2 font-semibold">{reportTableLabel(table.name)}</h4><p className="mb-3 text-xs leading-relaxed text-slate-500">{table.note}</p><div tabIndex={0} aria-label={`Scrollable ${reportTableLabel(table.name)} table`} className="max-h-[44vh] overflow-auto rounded-lg border border-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700"><table className="w-full text-left text-sm"><thead className="sticky top-0 z-10 bg-slate-100 dark:bg-slate-800"><tr>{table.headers.map((h, i) => <th key={i} scope="col" className="min-w-36 px-3 py-3 font-semibold">{table.name === 'Incident register' ? h : reportHeadingLabel(h)}</th>)}</tr></thead><tbody>{table.rows.slice(0, 50).map((row, i) => <tr key={i} className="border-t border-slate-200 even:bg-slate-50 dark:border-slate-700 dark:even:bg-slate-800/50">{row.map((value, j) => <td key={j} className="max-w-sm break-words px-3 py-3 align-top">{value ?? 'Not recorded'}</td>)}</tr>)}</tbody></table></div></section>)}<p className="mt-3 text-xs leading-relaxed text-slate-500">Preview shows the first 50 rows of each table. The saved file includes all matching rows. Excel and PDF keep the table formatting; CSV saves plain data with scope headers.</p></>}

        </div>}
      </section>
    </div>
  </Modal>;
}
