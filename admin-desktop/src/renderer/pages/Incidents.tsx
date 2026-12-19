import type { RegisteredAgency } from '../../shared/agency';
import { getAssessmentUrgency } from '../../shared/assessmentPresentation';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Download, Filter, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { barangaysByMunicipality, municipalities } from '../data/camarinesNorteLocations';
import { getSessionScope, isStationScoped, SessionScope } from '../utils/sessionScope';
import { exportIncidentsToPDF } from '../utils/exportUtils';
import { pdfExportErrorMessage } from '../../shared/pdfExport';
import { getAgencyPresentation } from '../utils/agencyPresentation';
import { FILTERABLE_INCIDENT_STATUSES, getIncidentStatus } from '../utils/incidentStatus';
import { getIncidentReference } from '../utils/incidentReference';
import IncidentStatusSections from '../components/IncidentStatusSections';

interface Incident {
  id: string;
  short_code?: string;
  short_id?: number;
  incident_reference?: string | null;
  reference_year?: number | null;
  reference_number?: number | null;
  agency_type: string;
  reporter_name: string;
  description: string;
  status: string;
  location_address: string;
  created_at: string;
  latitude?: number;
  longitude?: number;
  casualties_category?: string;
  casualties_count?: number;
  is_multi_agency?: boolean;
  agencies_count?: number;
  assigned_station_id?: number;
  assigned_officer_id?: string;
  assigned_officer_ids?: string[];
  assigned_resource_ids?: number[];
  ai_severity?: number;
  recommended_agency_type?: string | null;
  triage_severity?: number | null;
  triage_urgency?: string | null;
  first_response_at?: string;
}

interface PaginatedResponse {
  data: Incident[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

function Incidents() {
  const [agencyOptions, setAgencyOptions] = useState<RegisteredAgency[]>([]);
  useEffect(() => {
    let active = true;
    window.api.getAgencies().then((data) => { if (active) setAgencyOptions(data); }).catch(console.error);
    return () => { active = false; };
  }, []);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const statusParam = searchParams.get('status') || '';
  const normalizeStatusFilter = (raw: string) => {
    if (raw === 'responding') return 'in_progress';
    if (raw === 'received' || raw === 'ai_routing') return 'pending';
    if (raw === 'closed') return 'resolved';
    if (raw === 'cancelled') return 'rejected';
    return raw;
  };
  const statusFromUrl = normalizeStatusFilter(statusParam);
  const initialScope = useMemo(() => getSessionScope(), []);
  const [sessionScope, setSessionScope] = useState<SessionScope>(initialScope);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pdfExporting, setPdfExporting] = useState(false);
  const [pdfExportError, setPdfExportError] = useState<string | null>(null);
  const [pdfExportNotice, setPdfExportNotice] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [view, setView] = useState<'sections' | 'table'>(() =>
    ['rejected', 'cancelled'].includes(searchParams.get('status') || '') ? 'table' : 'sections',
  );

  // Station-scoped users (Chief/Desk Officer) have locked agency
  const stationScopeActive = isStationScoped(initialScope);
  const [filterAgency, setFilterAgency] = useState(
    stationScopeActive && initialScope.agencyShortName
      ? initialScope.agencyShortName.toLowerCase()
      : searchParams.get('agency') || ''
  );
  const [filterStatus, setFilterStatus] = useState(statusFromUrl);
  const [filterMultiAgency, setFilterMultiAgency] = useState(false);
  // Station-scoped users have locked municipality based on their station
  const [filterMunicipality, setFilterMunicipality] = useState(''); // Default to all to allow cross-municipality assignments
  const [filterBarangay, setFilterBarangay] = useState('');
  const [filterFrom, setFilterFrom] = useState(() => searchParams.get('from') || '');
  const [filterTo, setFilterTo] = useState(() => searchParams.get('to') || '');
  const [sortConfig, setSortConfig] = useState<{ key: keyof Incident; direction: 'asc' | 'desc' }>({ key: 'created_at', direction: 'desc' });

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);
  const [pageSize] = useState(20);
  const loadRequestRef = useRef(0);

  const barangayOptions = useMemo(
    () => (filterMunicipality ? barangaysByMunicipality[filterMunicipality] || [] : []),
    [filterMunicipality]
  );
  const sectionFilters = useMemo(() => ({
    agency: filterAgency || undefined,
    status: filterStatus || undefined,
    municipality: filterMunicipality || undefined,
    barangay: filterBarangay || undefined,
    from: filterFrom || undefined,
    to: filterTo || undefined,
    search: debouncedSearch || undefined,
    multiAgency: filterMultiAgency || undefined,
    stationId: stationScopeActive ? sessionScope.stationId : undefined,
    sortDirection: sortConfig.direction,
  }), [filterAgency, filterStatus, filterMunicipality, filterBarangay, filterFrom, filterTo, debouncedSearch, filterMultiAgency, stationScopeActive, sessionScope.stationId, sortConfig.direction]);

  // Sync filter with URL parameter
  useEffect(() => {
    const agencyParam = searchParams.get('agency');
    if (agencyParam && !stationScopeActive) {
      setFilterAgency(agencyParam);
    }
    setFilterStatus(statusFromUrl);
    if (['rejected', 'cancelled'].includes(statusFromUrl)) setView('table');
    setFilterFrom(searchParams.get('from') || '');
    setFilterTo(searchParams.get('to') || '');
  }, [searchParams, stationScopeActive, statusFromUrl]);

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
      setCurrentPage(1); // Reset to first page on search
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Reset to page 1 when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [filterAgency, filterStatus, filterMultiAgency, filterMunicipality, filterBarangay, filterFrom, filterTo]);

  useEffect(() => {
    if (view !== 'table') return;
    loadIncidents();

    // Local Agent K writes directly to Supabase, so it does not pass through
    // the Admin sync process that emits `incident-updated`. Keep that event for
    // immediate in-app changes and add a quiet poll for external inserts.
    const unsubscribe = window.api.onIncidentUpdated(() => {
      loadIncidents(true);
    });
    const poll = window.setInterval(() => loadIncidents(true), 5000);

    return () => {
      unsubscribe();
      window.clearInterval(poll);
    };
  }, [view, filterAgency, filterStatus, filterMultiAgency, filterMunicipality, filterBarangay, filterFrom, filterTo, currentPage, debouncedSearch, sortConfig]);

  const loadIncidents = async (silent = false) => {
    const requestId = ++loadRequestRef.current;
    if (!silent) setLoading(true);
    try {
      const scope = getSessionScope();
      setSessionScope(scope);

      const filters: any = {
        agency: filterAgency || undefined,
        status: ['pending', 'awaiting_team'].includes(filterStatus) ? undefined : filterStatus || undefined,
        workQueue: filterStatus === 'awaiting_team' ? 'awaiting_team' : filterStatus === 'pending' ? 'pending' : filterStatus === 'assigned' ? 'assigned' : undefined,
        multiAgency: filterMultiAgency || undefined,
        municipality: filterMunicipality || undefined,
        barangay: filterBarangay || undefined,
        from: filterFrom || undefined,
        to: filterTo || undefined,
        page: currentPage,
        pageSize: pageSize,
        search: debouncedSearch || undefined,
        sortBy: sortConfig.key,
        sortDirection: sortConfig.direction,
      };

      if (isStationScoped(scope)) {
        filters.agency = scope.agencyShortName?.toLowerCase();
        filters.stationId = scope.stationId;

        if (scope.agencyShortName) {
          const scopedAgency = scope.agencyShortName.toLowerCase();
          if (filterAgency !== scopedAgency) {
            setFilterAgency(scopedAgency);
          }
        }
      }

      const response = await window.api.getIncidents(filters) as any;
      if (requestId !== loadRequestRef.current) return;
      const uniqueById = (items: Incident[]) => Array.from(
        new Map(items.filter((item) => item?.id).map((item) => [item.id, item])).values(),
      );

      // Handle both paginated and non-paginated responses
      if (Array.isArray(response)) {
        // Non-paginated response (legacy)
        setIncidents(uniqueById(response));
        setTotalPages(1);
        setTotalItems(uniqueById(response).length);
      } else {
        // Paginated response
        setIncidents(uniqueById(response.data || []));
        setTotalPages(response.totalPages || 1);
        setTotalItems(response.total || 0);
      }
      setError(null);
    } catch (error: any) {
      console.error('Failed to load incidents:', error?.message || error);
      setError(error?.message || 'Unable to load incident data.');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  const handleSort = (key: keyof Incident) => {
    let direction: 'asc' | 'desc' = 'asc';
    if (sortConfig && sortConfig.key === key && sortConfig.direction === 'asc') {
      direction = 'desc';
    }
    setSortConfig({ key, direction });
  };

  const sortedIncidents = incidents;

  // Pagination helpers
  const goToPage = (page: number) => {
    if (page >= 1 && page <= totalPages) {
      setCurrentPage(page);
    }
  };

  const getPageNumbers = () => {
    const pages: (number | string)[] = [];
    const maxVisible = 5;

    if (totalPages <= maxVisible) {
      for (let i = 1; i <= totalPages; i++) pages.push(i);
    } else {
      if (currentPage <= 3) {
        for (let i = 1; i <= 4; i++) pages.push(i);
        pages.push('...');
        pages.push(totalPages);
      } else if (currentPage >= totalPages - 2) {
        pages.push(1);
        pages.push('...');
        for (let i = totalPages - 3; i <= totalPages; i++) pages.push(i);
      } else {
        pages.push(1);
        pages.push('...');
        for (let i = currentPage - 1; i <= currentPage + 1; i++) pages.push(i);
        pages.push('...');
        pages.push(totalPages);
      }
    }
    return pages;
  };

  const getAgencyBadgeClass = (agency: string) => {
    return getAgencyPresentation(agency).badgeClass;
  };

  const formatAgency = (agency: string) => {
    return getAgencyPresentation(agency).shortLabel;
  };


  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const handleExportPDF = async () => {
    if (pdfExporting) return;
    setPdfExporting(true);
    setPdfExportError(null);
    setPdfExportNotice(null);
    const filters = {
      agency: filterAgency,
      status: filterStatus,
      municipality: filterMunicipality,
      barangay: filterBarangay,
      search: debouncedSearch
    };

    try {
      const doc = exportIncidentsToPDF(incidents, filters);
      const filename = `Incident_Reports_${new Date().toISOString().split('T')[0]}.pdf`;
      const result = await window.api.savePdfBytes({ bytes: new Uint8Array(doc.output('arraybuffer')), filename });
      if (result.canceled) return;
      if (!result.success) throw new Error('The PDF export did not finish.');
      setPdfExportNotice(result.warning || `PDF saved${result.opened ? ' and opened' : ''}${result.path ? `: ${result.path}` : '.'}`);
    } catch (failure) {
      setPdfExportError(pdfExportErrorMessage(failure));
    } finally {
      setPdfExporting(false);
    }
  };

  const hasActiveFilters = Boolean(filterAgency || filterStatus || filterMunicipality || filterBarangay || filterMultiAgency || searchQuery || filterFrom || filterTo);
  const clearFilters = () => {
    setSearchQuery('');
    setFilterAgency(stationScopeActive && initialScope.agencyShortName ? initialScope.agencyShortName.toLowerCase() : '');
    setFilterStatus('');
    setFilterMunicipality('');
    setFilterBarangay('');
    setFilterMultiAgency(false);
    setFilterFrom('');
    setFilterTo('');
    setSearchParams({});
  };

  const getAssignmentLabel = (incident: Incident) => {
    if (incident.assigned_station_id) return `Station ${incident.assigned_station_id}`;
    if (['assigned', 'in_progress', 'responding'].includes(incident.status?.toLowerCase())) return 'Assignment incomplete';
    if (['resolved', 'closed'].includes(incident.status?.toLowerCase())) return 'No station recorded';
    return 'Unassigned';
  };

  return (
      <div className="incidents-readable min-h-full p-4 sm:p-6 dark:bg-slate-950">
      <div className="mb-3 flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="min-w-0">
          <div className="mb-1 text-[13px] font-semibold uppercase tracking-[0.14em] text-slate-500 dark:text-slate-300">Operations register</div>
          <h1 className="text-[28px] font-bold leading-9 tracking-tight text-slate-950 dark:text-white">Incidents</h1>
          <p className="mt-1 text-[15px] text-slate-600 dark:text-slate-300">Search, filter, and review all incident reports in your current scope.</p>
        </div>
        <div className="ml-auto flex max-w-full flex-col items-end gap-2">
        <div className="inline-flex shrink-0 rounded-lg border border-slate-300 bg-white p-1 dark:border-slate-700 dark:bg-slate-900" role="group" aria-label="Incident layout">
          {([{ id: 'sections', label: 'Status sections' }, { id: 'table', label: 'All incidents' }] as const).map(option => (
            <button key={option.id} type="button" aria-pressed={view === option.id} onClick={() => setView(option.id)}
              className={`min-h-11 rounded-md px-4 py-2 text-[15px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${view === option.id ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>{option.label}</button>
          ))}
        </div>
        <div className="flex min-w-0 items-center gap-3">
          {view === 'sections' && <p className="max-w-md text-right text-[13px] text-slate-500 dark:text-slate-300">Scroll each section independently. Rejected and cancelled reports are in All incidents.</p>}
          {view === 'table' && <>
          <button
            onClick={handleExportPDF}
            disabled={incidents.length === 0 || pdfExporting}
            aria-busy={pdfExporting}
            type="button"
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-[15px] font-semibold text-white transition-colors hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-400"
          >
            <Download size={18} />
            {pdfExporting ? 'Exporting PDF...' : 'Export PDF'}
          </button>
          <span className="text-[15px] text-slate-500 dark:text-slate-300">
            {totalItems} incidents
          </span>
          </>}
        </div>
        </div>
      </div>

      {stationScopeActive && (
        <div className="mb-4 p-4 bg-purple-50 border border-purple-200 rounded-lg text-[15px] text-purple-800 dark:bg-purple-900/20 dark:border-purple-700 dark:text-purple-100">
          <strong>Station scope active:</strong> {sessionScope.stationName || `Station ${sessionScope.stationId}`} ({sessionScope.agencyShortName || 'Agency'} • {sessionScope.role})
          {sessionScope.stationMunicipality && <span> • {sessionScope.stationMunicipality}</span>}
          <span className="block mt-1 text-purple-600 dark:text-purple-300">Agency filter is locked to your station.</span>
        </div>
      )}

      {/* Filters */}
      <div className="mb-5 rounded-xl border border-slate-300 bg-white p-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Search */}
          <div className="relative min-w-[220px] flex-1">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-slate-400" size={20} />
            <input
              type="text"
              aria-label="Search incidents by ID, description, reporter, or location"
              placeholder="Search ID, location, reporter..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="min-h-11 w-full rounded-lg border border-slate-300 bg-white py-2 pl-10 pr-4 text-[15px] focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>

          <select
            aria-label="Sort incidents by reported date and time"
            value={sortConfig.key === 'created_at' ? sortConfig.direction : ''}
            onChange={(event) => {
              setSortConfig({ key: 'created_at', direction: event.target.value as 'asc' | 'desc' });
              setCurrentPage(1);
            }}
            className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-[15px] focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          >
            {sortConfig.key !== 'created_at' && <option value="" disabled>Custom table sort</option>}
            <option value="desc">Date/time: Newest first</option>
            <option value="asc">Date/time: Oldest first</option>
          </select>

          {/* Agency Filter */}
          <div className="flex items-center gap-2">
              <Filter size={17} className="text-slate-400" aria-hidden="true" />
            <select
              aria-label="Filter incidents by agency"
              value={filterAgency}
              onChange={(e) => setFilterAgency(e.target.value)}
              disabled={stationScopeActive}
              className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-[15px] focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white disabled:opacity-60"
            >
              <option value="">All Agencies</option>
              <option value="unknown">Agency not assigned</option>
              {agencyOptions.map((agency) => <option key={agency.id} value={agency.short_name.toLowerCase()}>{agency.short_name}</option>)}
            </select>
          </div>

          {/* Status Filter */}
          <select
            aria-label="Filter incidents by status"
            value={filterStatus}
            onChange={(e) => {
              setFilterStatus(e.target.value);
              if (['rejected', 'cancelled'].includes(e.target.value)) setView('table');
            }}
            className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-[15px] focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          >
              <option value="">All Statuses</option>
              <option value="pending">Pending</option>
              <option value="awaiting_team">Awaiting team</option>
              {FILTERABLE_INCIDENT_STATUSES.filter(status => status !== 'pending').map(status => (
                <option key={status} value={status}>
                  {status === 'assigned' ? 'Responder assigned' : status === 'rejected' ? 'Rejected / Cancelled' : getIncidentStatus(status).label}
                </option>
              ))}
          </select>

          {/* Municipality Filter - locked for station-scoped users */}
          <select
            aria-label="Filter incidents by municipality"
            value={filterMunicipality}
            onChange={(e) => {
              const nextMunicipality = e.target.value;
              setFilterMunicipality(nextMunicipality);
              setFilterBarangay(''); // reset barangay when municipality changes
            }}
            className="min-h-11 min-w-[170px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-[15px] focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          >
            <option value="">All Municipalities</option>
            {municipalities.map((municipality) => (
              <option key={municipality} value={municipality}>
                {municipality}
              </option>
            ))}
          </select>

          {/* Barangay Filter */}
          <select
            aria-label="Filter incidents by barangay"
            value={filterBarangay}
            onChange={(e) => setFilterBarangay(e.target.value)}
            disabled={!filterMunicipality}
            className="min-h-11 min-w-[170px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-[15px] focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white disabled:opacity-60"
          >
            <option value="">All Barangays</option>
            {barangayOptions.map((barangay) => (
              <option key={barangay} value={barangay}>
                {barangay}
              </option>
            ))}
          </select>

          {/* Multi-Agency Filter Toggle */}
          <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700">
            <input
              type="checkbox"
              checked={filterMultiAgency}
              onChange={(e) => setFilterMultiAgency(e.target.checked)}
              className="w-4 h-4 text-purple-600 rounded border-slate-300 focus:ring-purple-500"
            />
            <span className="flex items-center gap-1 whitespace-nowrap text-[15px] text-slate-700 dark:text-slate-300">
              <svg className="w-4 h-4 text-purple-600" fill="currentColor" viewBox="0 0 20 20">
                <path d="M13 6a3 3 0 11-6 0 3 3 0 016 0zM18 8a2 2 0 11-4 0 2 2 0 014 0zM14 15a4 4 0 00-8 0v3h8v-3zM6 8a2 2 0 11-4 0 2 2 0 014 0zM16 18v-3a5.972 5.972 0 00-.75-2.906A3.005 3.005 0 0119 15v3h-3zM4.75 12.094A5.973 5.973 0 004 15v3H1v-3a3 3 0 013.75-2.906z" />
              </svg>
              Multi-Agency
            </span>
          </label>
          {filterFrom && filterTo && (
            <span className="inline-flex min-h-11 items-center rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-[15px] font-medium text-blue-800 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200">
              Report window: {new Date(filterFrom).toLocaleDateString([], { month: 'short', day: 'numeric' })} - {new Date(filterTo).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}
            </span>
          )}
          {hasActiveFilters && <button type="button" onClick={clearFilters} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-[15px] font-medium text-slate-600 transition-colors hover:border-slate-400 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"><X size={15} /> Clear filters</button>}
        </div>
      </div>

      {view === 'sections' ? (
        <IncidentStatusSections key={JSON.stringify(sectionFilters)} filters={sectionFilters} onOpen={id => navigate(`/incidents/${id}`)} />
      ) : <>
      {pdfExportError && <p role="alert" className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/30 dark:text-red-200">{pdfExportError}</p>}
      {pdfExportNotice && <p role="status" className="mb-4 break-words rounded-lg bg-blue-50 p-3 text-sm text-blue-900 dark:bg-blue-950/30 dark:text-blue-200">{pdfExportNotice}</p>}
      {error && (
        <div role="alert" className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
          <div>
            <p className="font-semibold">Incident data unavailable</p>
            <p className="text-sm">The queue may be stale. {error}</p>
          </div>
          <button type="button" onClick={() => loadIncidents()} className="rounded-lg border border-red-300 px-3 py-2 text-sm font-medium hover:bg-red-100 dark:border-red-800 dark:hover:bg-red-900/40">Retry</button>
        </div>
      )}

      {/* Incidents List */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
          </div>
        ) : incidents.length === 0 && !error ? (
          <div className="text-center py-12 text-slate-500 dark:text-slate-400">
            No incidents found
          </div>
        ) : (
          <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] table-fixed">
            <colgroup>
              <col className="w-[11%]" />
              <col className="w-[14%]" />
              <col className="w-[31%]" />
              <col className="w-[17%]" />
              <col className="w-[13%]" />
              <col className="w-[11%]" />
              <col className="w-[3%]" />
            </colgroup>
            <thead className="border-b border-slate-300 bg-slate-100 dark:border-slate-700 dark:bg-slate-950">
              <tr>
                  <th
                    className="cursor-pointer px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-600 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
                  onClick={() => handleSort('id')}
                >
                  ID {sortConfig?.key === 'id' && (sortConfig.direction === 'asc' ? '↑' : '↓')}
                </th>
                  <th
                    className="cursor-pointer px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-600 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
                  onClick={() => handleSort('agency_type')}
                >
                  Agency / Agent K {sortConfig?.key === 'agency_type' && (sortConfig.direction === 'asc' ? '↑' : '↓')}
                </th>
                  <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">Incident / location</th>
                  <th
                    className="cursor-pointer px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-600 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
                  onClick={() => handleSort('reporter_name')}
                >
                  Reporter / impact {sortConfig?.key === 'reporter_name' && (sortConfig.direction === 'asc' ? '↑' : '↓')}
                </th>
                  <th
                    className="cursor-pointer px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-600 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
                  onClick={() => handleSort('status')}
                >
                  Status / assignment {sortConfig?.key === 'status' && (sortConfig.direction === 'asc' ? '↑' : '↓')}
                </th>
                  <th
                   className="cursor-pointer px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-600 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
                  onClick={() => handleSort('created_at')}
                >
                  Reported {sortConfig?.key === 'created_at' && (sortConfig.direction === 'asc' ? '↑' : '↓')}
                </th>
                 <th className="px-4 py-3"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {sortedIncidents.map((incident) => (
                <tr
                  key={incident.id}
                  className="cursor-pointer even:bg-slate-50/60 hover:bg-blue-50/70 dark:even:bg-slate-800/30 dark:hover:bg-slate-800"
                  onClick={() => navigate(`/incidents/${incident.id}`)}
                >
                  <td className="px-4 py-4">
                    <span className="font-mono text-sm font-semibold text-slate-700 dark:text-slate-200">
                      {getIncidentReference(incident)}
                    </span>
                  </td>
                  <td className="px-4 py-4">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className={`rounded px-2 py-1 text-xs font-semibold ${getAgencyBadgeClass(incident.agency_type)}`}>
                          {formatAgency(incident.agency_type)}
                        </span>
                        {incident.is_multi_agency && (
                          <span className="px-2 py-1 rounded text-xs font-medium bg-purple-600 text-white flex items-center gap-1">
                            <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                              <path d="M13 6a3 3 0 11-6 0 3 3 0 016 0zM18 8a2 2 0 11-4 0 2 2 0 014 0zM14 15a4 4 0 00-8 0v3h8v-3zM6 8a2 2 0 11-4 0 2 2 0 014 0zM16 18v-3a5.972 5.972 0 00-.75-2.906A3.005 3.005 0 0119 15v3h-3zM4.75 12.094A5.973 5.973 0 004 15v3H1v-3a3 3 0 013.75-2.906z" />
                            </svg>
                            {incident.agencies_count}
                          </span>
                        )}
                      </div>
                      {!getAgencyPresentation(incident.agency_type).isApproved && incident.recommended_agency_type && (
                        <p className="mt-1 text-xs font-semibold text-blue-700 dark:text-blue-300">
                          Agent K: {getAgencyPresentation(incident.recommended_agency_type).shortLabel}
                        </p>
                      )}
                      {!getAgencyPresentation(incident.agency_type).isApproved && incident.triage_urgency && (
                        <p className="mt-0.5 text-xs font-medium text-slate-600 dark:text-slate-400">
                          {getAssessmentUrgency(incident.triage_urgency).label}
                        </p>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-4">
                    <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">{incident.description || 'No description provided'}</p>
                    <p className="mt-1 truncate text-xs font-medium text-slate-600 dark:text-slate-300">{incident.location_address || 'Location not provided'}</p>
                  </td>
                  <td className="px-4 py-4">
                    <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                      {incident.reporter_name || 'Anonymous'}
                    </span>
                    {incident.casualties_count != null && <span className="mt-1 block text-xs font-medium text-red-700 dark:text-red-300">{incident.casualties_count} affected{incident.casualties_category ? ` • ${incident.casualties_category}` : ''}</span>}
                  </td>
                  <td className="px-4 py-4">
                    <span className={`inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs font-medium ${getIncidentStatus(incident.status, incident).badge}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${getIncidentStatus(incident.status, incident).dot}`} />
                      {getIncidentStatus(incident.status, incident).label}
                    </span>
                    <span className={`mt-1 block text-xs font-medium ${getAssignmentLabel(incident) === 'Assignment incomplete' ? 'text-amber-700 dark:text-amber-300' : 'text-slate-600 dark:text-slate-300'}`}>
                      {getAssignmentLabel(incident)}
                    </span>
                  </td>
                  <td className="px-4 py-4">
                    <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                      {formatDate(incident.created_at)}
                    </span>
                  </td>
                  <td className="px-2 py-4">
                    <ChevronRight size={20} className="text-slate-400" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>

      {/* Pagination Controls */}
      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between">
          <div className="text-sm text-slate-500 dark:text-slate-400">
            Showing {((currentPage - 1) * pageSize) + 1} to {Math.min(currentPage * pageSize, totalItems)} of {totalItems} incidents
          </div>

          <div className="flex items-center gap-1">
            {/* First page */}
            <button
              onClick={() => goToPage(1)}
              disabled={currentPage === 1}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed"
              title="First page"
            >
              <ChevronsLeft size={16} className="text-slate-600 dark:text-slate-400" />
            </button>

            {/* Previous page */}
            <button
              onClick={() => goToPage(currentPage - 1)}
              disabled={currentPage === 1}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed"
              title="Previous page"
            >
              <ChevronLeft size={16} className="text-slate-600 dark:text-slate-400" />
            </button>

            {/* Page numbers */}
            {getPageNumbers().map((page, index) => (
              typeof page === 'number' ? (
                <button
                  key={index}
                  onClick={() => goToPage(page)}
                  className={`px-3 py-1 rounded-lg border text-sm font-medium ${currentPage === page
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700'
                    }`}
                >
                  {page}
                </button>
              ) : (
                <span key={index} className="px-2 text-slate-400">...</span>
              )
            ))}

            {/* Next page */}
            <button
              onClick={() => goToPage(currentPage + 1)}
              disabled={currentPage === totalPages}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed"
              title="Next page"
            >
              <ChevronRight size={16} className="text-slate-600 dark:text-slate-400" />
            </button>

            {/* Last page */}
            <button
              onClick={() => goToPage(totalPages)}
              disabled={currentPage === totalPages}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed"
              title="Last page"
            >
              <ChevronsRight size={16} className="text-slate-600 dark:text-slate-400" />
            </button>
          </div>
        </div>
      )}
      </>}
    </div>
  );
}

export default Incidents;
