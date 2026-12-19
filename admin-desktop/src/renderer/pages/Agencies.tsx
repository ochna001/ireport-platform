import { registerAgencies } from '../utils/agencyPresentation';
import type { AgencyConfigurationInput, DispatchCapability, RegisteredAgency } from '../../shared/agency';
import { useHistoryTab } from '../utils/useHistoryTab';
import DispatchReviewSettings from '../components/DispatchReviewSettings';
import BfpEngineTeams, { PnpPatrolTeams } from '../components/BfpEngineTeams';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle,
  ChevronRight,
  Download,
  Edit,
  Flame,
  Loader2,
  MapPin,
  MoreVertical,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  Truck,
  Upload,
  Users,
  Waves,
  X
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getSessionScope, isStationScoped } from '../utils/sessionScope';
import { parseResourcesCSV, generateResourcesCSVTemplate, downloadFile } from '../utils/exportUtils';
import { StationDetailView } from './StationDetailView';
import { ConfirmDialog, Modal } from '../components/ui';
import { deriveBusyMemberIds } from '../utils/incidentStatus';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

const createStationPickerIcon = () =>
  L.divIcon({
    className: 'custom-station-picker-pin',
    html: `
      <div style="position: relative; width: 32px; height: 32px;">
        <svg viewBox="0 0 384 512" style="width: 100%; height: 100%; fill: #2563eb; filter: drop-shadow(0 2px 4px rgba(0,0,0,0.35));">
          <path d="M172.268 501.67C26.97 291.031 0 269.413 0 192 0 85.961 85.961 0 192 0s192 85.961 192 192c0 77.413-26.97 99.031-172.268 309.67-9.535 13.774-29.93 13.773-39.464 0z"/>
        </svg>
      </div>
    `,
    iconSize: [32, 32],
    iconAnchor: [16, 32],
  });

type Agency = RegisteredAgency;

interface Station {
  intake_enabled?: boolean;
  intake_radius_km?: number | null;
  id: number;
  agency_id: number;
  name: string;
  latitude: number;
  longitude: number;
  contact_number: string | null;
  address: string | null;
  agencies?: Agency;
}

interface Resource {
  id: number;
  station_id: number;
  name: string;
  type: 'vehicle' | 'equipment' | 'personnel';
  status: 'available' | 'deployed' | 'maintenance';
  description: string | null;
}

interface ResourceAssignmentLookup {
  resourceId: number;
  stationId: number;
  incidentIds: string[] | null;
}

type TabType = 'overview' | 'agencies' | 'stations' | 'resources';

function Agencies() {
  const scope = useMemo(() => getSessionScope(), []);
  const isAdmin = scope.role === 'Admin';
  const stationScopeActive = isStationScoped(scope);
  const [searchParams] = useSearchParams();
  const managementMode = searchParams.get('mode') === 'manage';
  const [activeTab, setActiveTab] = useHistoryTab<TabType>(managementMode && !stationScopeActive ? 'agencies' : 'stations', managementMode && !stationScopeActive ? ['overview', 'agencies', 'stations', 'resources'] : ['overview', 'stations', 'resources']);
  const [agencies, setAgencies] = useState<Agency[]>([]);
  const [stations, setStations] = useState<Station[]>([]);
  const [resources, setResources] = useState<Resource[]>([]);
  const [loading, setLoading] = useState(true);
  const [stationSearchQuery, setStationSearchQuery] = useState('');
  const [resourceSearchQuery, setResourceSearchQuery] = useState('');
  const [resourceStationFilter, setResourceStationFilter] = useState('');
  const [resourceImportMenuOpen, setResourceImportMenuOpen] = useState(false);
  const [agencySearchQuery, setAgencySearchQuery] = useState('');
  const [agencyMunicipalityFilter, setAgencyMunicipalityFilter] = useState('');
  const [agencyAvailabilityFilter, setAgencyAvailabilityFilter] = useState<'all' | 'available' | 'attention'>('all');
  const [stationMunicipalityFilter, setStationMunicipalityFilter] = useState('');
  const [stationStatusFilter, setStationStatusFilter] = useState<'all' | 'active' | 'attention'>('all');
  const [agencyFilter, setAgencyFilter] = useState('');
  const [resourceView, setResourceView] = useState<'stations' | 'all'>('all');
  const [resourceStatusFilter, setResourceStatusFilter] = useState<Resource['status'] | ''>('');
  const [expandedStations, setExpandedStations] = useState<Record<number, boolean>>({});
  const [selectedStation, setSelectedStation] = useState<Station | null>(null);
  const [selectedResourceId, setSelectedResourceId] = useState<number | null>(null);
  const [assignmentLookup, setAssignmentLookup] = useState<ResourceAssignmentLookup | null>(null);
  const resourceDetailsRef = useRef<HTMLElement>(null);
  const [openAgencyMenuId, setOpenAgencyMenuId] = useState<number | null>(null);
  const [openStationMenuId, setOpenStationMenuId] = useState<number | null>(null);

  // Modal states
  const [showAgencyModal, setShowAgencyModal] = useState(false);
  const [showStationModal, setShowStationModal] = useState(false);
  const [showResourceModal, setShowResourceModal] = useState(false);
  const [editingAgency, setEditingAgency] = useState<Agency | null>(null);
  const [editingStation, setEditingStation] = useState<Station | null>(null);
  const [editingResource, setEditingResource] = useState<Resource | null>(null);
  const [detailStation, setDetailStation] = useState<Station | null>(null);
  const [showBatchImportModal, setShowBatchImportModal] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState<{
    kind: 'agency' | 'station' | 'resource';
    id: number;
    name: string;
  } | null>(null);
  const [importingResources, setImportingResources] = useState(false);
  const [importPreview, setImportPreview] = useState<any[]>([]);

  // Toast notification state
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const showToast = (type: 'success' | 'error', message: string) => {
    setToast({ type, message });
    setTimeout(() => setToast(null), 4000);
  };

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    try {
      setLoading(true);
      setLoadError(null);
      const [agenciesData, stationsData, resourcesData] = await Promise.all([
        window.api.getAgencies(),
        window.api.getAgencyStations(),
        window.api.getResources?.() || Promise.resolve([])
      ]);
      registerAgencies(agenciesData);
      setAgencies(agenciesData);
      setStations(stationsData);
      setResources(resourcesData);
    } catch (error: any) {
      console.error('Failed to load data:', error);
      setLoadError(error.message || 'Failed to load data. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const getAgencyIcon = (shortName: string) => {
    switch (shortName) {
      case 'PNP': return <Shield className="w-5 h-5" />;
      case 'BFP': return <Flame className="w-5 h-5" />;
      case 'MDRRMO': return <Waves className="w-5 h-5" />;
      default: return <Building2 className="w-5 h-5" />;
    }
  };

  const getAgencyColor = (shortName: string) => {
    switch (shortName) {
      case 'PNP': return 'bg-blue-500';
      case 'BFP': return 'bg-red-500';
      case 'MDRRMO': return 'bg-teal-500';
      default: return 'bg-slate-500';
    }
  };

  const getAgencyBgColor = (shortName: string) => {
    switch (shortName) {
      case 'PNP': return 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800';
      case 'BFP': return 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800';
      case 'MDRRMO': return 'bg-teal-50 dark:bg-teal-900/20 border-teal-200 dark:border-teal-800';
      default: return 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700';
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'available': return 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400';
      case 'deployed': return 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400';
      case 'maintenance': return 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400';
      default: return 'bg-slate-100 text-slate-700';
    }
  };

  const filteredStations = stations.filter(station => {
    // Scope filter
    if (!isAdmin) {
      if (scope.stationId && station.id !== scope.stationId) return false;
      if (scope.agencyId && station.agency_id !== scope.agencyId) return false;
    }

    const matchesSearch = station.name.toLowerCase().includes(stationSearchQuery.toLowerCase()) ||
      station.address?.toLowerCase().includes(stationSearchQuery.toLowerCase());
    const matchesAgency = !agencyFilter || station.agency_id.toString() === agencyFilter;
    const matchesMunicipality = !stationMunicipalityFilter || station.address?.toLowerCase().includes(stationMunicipalityFilter.toLowerCase());
    const stationResources = resources.filter((resource) => resource.station_id === station.id);
    const matchesStatus = stationStatusFilter === 'all'
      || (stationStatusFilter === 'attention' && stationResources.some((resource) => resource.status === 'maintenance'))
      || (stationStatusFilter === 'active' && stationResources.every((resource) => resource.status !== 'maintenance'));
    return matchesSearch && matchesAgency && matchesMunicipality && matchesStatus;
  });

  const stationsForModal = stationScopeActive && scope.stationId
    ? stations.filter((station) => station.id === scope.stationId)
    : stations;
  const selectedAgencyId = agencyFilter ? Number(agencyFilter) : undefined;
  const agencyScopedStations = selectedAgencyId
    ? stationsForModal.filter((station) => station.agency_id === selectedAgencyId)
    : stationsForModal;
  const resourceStationsForModal = editingResource ? stationsForModal : agencyScopedStations;
  const defaultResourceStationId = stationScopeActive
    ? scope.stationId
    : agencyScopedStations.length === 1 ? agencyScopedStations[0].id : undefined;

  const filteredResources = resources.filter(resource => {
    const station = stations.find(s => s.id === resource.station_id);

    // Scope filter
    if (!isAdmin) {
      if (scope.stationId && resource.station_id !== scope.stationId) return false;
      if (scope.agencyId && station?.agency_id !== scope.agencyId) return false;
    }

    const matchesSearch = resource.name.toLowerCase().includes(resourceSearchQuery.toLowerCase()) ||
      resource.description?.toLowerCase().includes(resourceSearchQuery.toLowerCase());
    const matchesAgency = !agencyFilter || station?.agency_id.toString() === agencyFilter;
    const matchesStation = !resourceStationFilter || resource.station_id.toString() === resourceStationFilter;
    const matchesStatus = !resourceStatusFilter || resource.status === resourceStatusFilter;
    return matchesSearch && matchesAgency && matchesStation && matchesStatus;
  });

  const resourceGroups = stations
    .map((station) => {
      const stationResources = filteredResources.filter((resource) => resource.station_id === station.id);
      const agency = agencies.find((item) => item.id === station.agency_id);
      return {
        station,
        agency,
        resources: stationResources,
        attentionCount: stationResources.filter((resource) => resource.status !== 'available').length,
      };
    })
    .filter((group) => group.resources.length > 0)
    .sort((a, b) => b.attentionCount - a.attentionCount || a.station.name.localeCompare(b.station.name));

  const agencyMunicipalities = Array.from(new Set(stations
    .map((station) => station.address?.split(',').map((part) => part.trim()).filter(Boolean).at(-1))
    .filter((municipality): municipality is string => Boolean(municipality))))
    .sort((a, b) => a.localeCompare(b));
  const filteredAgencies = agencies.filter((agency) => {
    if (scope.agencyId && agency.id !== scope.agencyId) return false;
    const search = agencySearchQuery.trim().toLowerCase();
    if (search && !`${agency.short_name} ${agency.name}`.toLowerCase().includes(search)) return false;
    const agencyStations = stations.filter((station) => station.agency_id === agency.id);
    if (agencyMunicipalityFilter && !agencyStations.some((station) => station.address?.toLowerCase().includes(agencyMunicipalityFilter.toLowerCase()))) return false;
    const agencyResources = resources.filter((resource) => agencyStations.some((station) => station.id === resource.station_id));
    const readyCount = agencyResources.filter((resource) => resource.status === 'available').length;
    if (agencyAvailabilityFilter === 'available' && readyCount === 0) return false;
    if (agencyAvailabilityFilter === 'attention' && agencyResources.every((resource) => resource.status !== 'maintenance')) return false;
    return true;
  });

  const scopedAgencies = agencies.filter((agency) => !scope.agencyId || agency.id === scope.agencyId);
  const scopedStations = stations.filter((station) => !scope.stationId || station.id === scope.stationId);
  const scopedResources = resources.filter((resource) => {
    const station = stations.find((item) => item.id === resource.station_id);
    return (!scope.stationId || resource.station_id === scope.stationId) && (!scope.agencyId || station?.agency_id === scope.agencyId);
  });
  const visibleSelectedStation = selectedStation && filteredStations.some((station) => station.id === selectedStation.id)
    ? selectedStation
    : filteredStations[0] || null;
  const visibleSelectedResource = activeTab === 'resources' && resourceView === 'all'
    ? filteredResources.find(resource => resource.id === selectedResourceId)
    : undefined;
  const activeResourceId = visibleSelectedResource?.id;
  const activeResourceStationId = visibleSelectedResource?.station_id;
  const resourceIncidentIds = assignmentLookup && assignmentLookup.resourceId === activeResourceId
    && assignmentLookup.stationId === activeResourceStationId ? assignmentLookup.incidentIds : undefined;

  useEffect(() => {
    if (activeResourceId != null) resourceDetailsRef.current?.focus();
  }, [activeResourceId]);

  useEffect(() => {
    if (loading || activeResourceId == null || activeResourceStationId == null) return;
    let current = true;

    const loadAssignment = async () => {
      setAssignmentLookup(null);
      try {
        const assignments = await window.api.getActiveStationAssignments(activeResourceStationId);
        const incidentIds = [...new Set(assignments
          .filter(assignment => assignment.assigned_resource_ids?.includes(activeResourceId))
          .map(assignment => assignment.incident_id as string)
          .filter(Boolean))];
        if (current) setAssignmentLookup({ resourceId: activeResourceId, stationId: activeResourceStationId, incidentIds });
      } catch {
        if (current) setAssignmentLookup({ resourceId: activeResourceId, stationId: activeResourceStationId, incidentIds: null });
      }
    };

    void loadAssignment();
    return () => { current = false; };
  }, [activeResourceId, activeResourceStationId, loading]);

  // Agency handlers
  const handleAddAgency = () => {
    setEditingAgency(null);
    setShowAgencyModal(true);
  };

  const handleEditAgency = (agency: Agency) => {
    setEditingAgency(agency);
    setShowAgencyModal(true);
  };

  const handleSaveAgency = async (data: AgencyConfigurationInput) => {
    try {
      if (editingAgency) {
        await window.api.updateAgency({ id: editingAgency.id, updates: data });
        showToast('success', 'Agency updated successfully');
      } else {
        await window.api.createAgency(data);
        showToast('success', 'Agency created successfully');
      }
      setShowAgencyModal(false);
      setEditingAgency(null);
      await loadData();
    } catch (error: any) {
      console.error('Failed to save agency:', error);
      showToast('error', error.message || 'Failed to save agency');
      throw error;
    }
  };

  const requestDeleteAgency = (agency: Agency) => {
    const stationCount = stations.filter((station) => station.agency_id === agency.id).length;
    if (stationCount > 0) {
      showToast('error', `Cannot delete ${agency.short_name} while it has ${stationCount} station${stationCount === 1 ? '' : 's'}. Remove or reassign stations first.`);
      return;
    }
    setDeleteConfirmation({ kind: 'agency', id: agency.id, name: agency.name });
  };

  const handleDeleteAgency = async (id: number) => {
    try {
      await window.api.deleteAgency(id);
      showToast('success', 'Agency deleted successfully');
      if (agencyFilter === id.toString()) setAgencyFilter('');
      await loadData();
    } catch (error: any) {
      console.error('Failed to delete agency:', error);
      showToast('error', error.message || 'Failed to delete agency');
    }
  };

  // Station handlers
  const handleAddStation = () => {
    if (agencies.length === 0) {
      showToast('error', 'Create an agency before adding a station.');
      return;
    }
    setEditingStation(null);
    setShowStationModal(true);
  };

  const handleEditStation = (station: Station) => {
    setEditingStation(station);
    setShowStationModal(true);
  };

  const handleSaveStation = async (data: Partial<Station>) => {
    try {
      if (editingStation) {
        await window.api.updateStation({ id: editingStation.id, updates: data });
        showToast('success', 'Station updated successfully');
      } else {
        await window.api.createStation(data);
        showToast('success', 'Station created successfully');
      }
      setShowStationModal(false);
      setEditingStation(null);
      loadData();
    } catch (error: any) {
      console.error('Failed to save station:', error);
      showToast('error', error.message || 'Failed to save station');
      throw error; // Re-throw to let modal handle it
    }
  };

  const requestDeleteStation = (id: number) => {
    const station = stations.find(s => s.id === id);
    const stationResources = resources.filter(r => r.station_id === id);

    if (stationResources.length > 0) {
      showToast('error', `Cannot delete station with ${stationResources.length} resource(s). Remove resources first.`);
      return;
    }

    if (!station) return;
    setDeleteConfirmation({ kind: 'station', id, name: station.name });
  };

  const handleDeleteStation = async (id: number) => {

    try {
      await window.api.deleteStation(id);
      showToast('success', 'Station deleted successfully');
      loadData();
    } catch (error: any) {
      console.error('Failed to delete station:', error);
      showToast('error', error.message || 'Failed to delete station');
    }
  };

  // Resource handlers
  const handleAddResource = () => {
    if (resourceStationsForModal.length === 0) {
      showToast('error', 'Please create a station first before adding resources');
      return;
    }
    setEditingResource(null);
    setShowResourceModal(true);
  };

  const selectedAgency = agencies.find((agency) => agency.id.toString() === agencyFilter);
  const clearAgencyScope = () => setAgencyFilter('');
  const clearStationFilters = () => {
    setStationSearchQuery('');
    setAgencyFilter('');
  };
  const clearResourceFilters = () => {
    setResourceSearchQuery('');
    setAgencyFilter('');
    setResourceStatusFilter('');
  };

  const handleEditResource = (resource: Resource) => {
    setEditingResource(resource);
    setShowResourceModal(true);
  };

  const handleSaveResource = async (data: Partial<Resource>) => {
    try {
      if (editingResource) {
        await window.api.updateResource({ id: editingResource.id, updates: data });
        showToast('success', 'Resource updated successfully');
      } else {
        await window.api.createResource(data);
        showToast('success', 'Resource created successfully');
      }
      setShowResourceModal(false);
      setEditingResource(null);
      loadData();
    } catch (error: any) {
      console.error('Failed to save resource:', error);
      showToast('error', error.message || 'Failed to save resource');
      throw error; // Re-throw to let modal handle it
    }
  };

  const requestDeleteResource = (id: number) => {
    const resource = resources.find(r => r.id === id);
    if (!resource) return;
    if (resource.status !== 'available') {
      showToast('error', `Cannot delete ${resource.name} while it is ${resource.status}. Return it to available first.`);
      return;
    }
    setDeleteConfirmation({ kind: 'resource', id, name: resource.name });
  };

  const handleDeleteResource = async (id: number) => {

    try {
      await window.api.deleteResource(id);
      showToast('success', 'Resource deleted successfully');
      loadData();
    } catch (error: any) {
      console.error('Failed to delete resource:', error);
      showToast('error', error.message || 'Failed to delete resource');
    }
  };

  const confirmDelete = async () => {
    if (!deleteConfirmation) return;
    const { kind, id } = deleteConfirmation;
    setDeleteConfirmation(null);
    if (kind === 'agency') {
      await handleDeleteAgency(id);
    } else if (kind === 'station') {
      await handleDeleteStation(id);
    } else {
      await handleDeleteResource(id);
    }
  };

  // Batch import handlers
  const handleDownloadTemplate = () => {
    const template = generateResourcesCSVTemplate();
    downloadFile(template, 'resources_template.csv', 'text/csv');
    showToast('success', 'Template downloaded successfully');
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = await parseResourcesCSV(text);

      if (parsed.length === 0) {
        showToast('error', 'No valid resources found in CSV');
        return;
      }

      setImportPreview(parsed);
      setShowBatchImportModal(true);
    } catch (error: any) {
      console.error('Failed to parse CSV:', error);
      showToast('error', 'Failed to parse CSV file. Please check the format.');
    }

    event.target.value = '';
  };

  const handleBatchImport = async () => {
    if (importPreview.length === 0) return;

    if (!agencyFilter) {
      showToast('error', 'Please select an agency filter first');
      return;
    }

    const selectedStation = stations.find(s => s.agency_id === parseInt(agencyFilter));
    if (!selectedStation) {
      showToast('error', 'No station found for selected agency');
      return;
    }

    try {
      setImportingResources(true);
      let successCount = 0;
      let errorCount = 0;

      for (const resource of importPreview) {
        try {
          await window.api.createResource({
            station_id: selectedStation.id,
            name: resource.name,
            type: resource.type || 'equipment',
            status: resource.status || 'available',
            description: resource.description || ''
          });
          successCount++;
        } catch (error) {
          console.error('Failed to import resource:', resource.name, error);
          errorCount++;
        }
      }

      showToast('success', `Imported ${successCount} resources successfully${errorCount > 0 ? ` (${errorCount} failed)` : ''}`);
      setShowBatchImportModal(false);
      setImportPreview([]);
      loadData();
    } catch (error: any) {
      console.error('Batch import failed:', error);
      showToast('error', 'Batch import failed');
    } finally {
      setImportingResources(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  // Show error state if data failed to load
  if (loadError) {
    return (
      <div className="min-h-full bg-slate-50 p-4 dark:bg-slate-950 sm:p-6">
        <div className="flex flex-col items-center justify-center h-[60vh]">
          <AlertCircle className="w-16 h-16 text-red-500 mb-4" />
          <h2 className="text-xl font-bold text-slate-800 dark:text-white mb-2">Failed to Load Data</h2>
          <p className="text-slate-500 dark:text-slate-400 mb-4">{loadError}</p>
          <button
            onClick={loadData}
            className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
            Try Again
          </button>
        </div>
      </div>
    );
  }

  // Show station detail view instead of the list
  if (detailStation) {
    return (
      <StationDetailView
        station={detailStation}
        agencies={agencies}
        onBack={() => setDetailStation(null)}
      />
    );
  }

  return (
    <div className="min-h-full bg-slate-50 p-4 dark:bg-slate-950 2xl:p-6">
      {/* Toast Notification */}
      {toast && (
        <div className={`fixed top-4 right-4 z-50 flex items-center gap-3 px-4 py-3 rounded-lg shadow-lg transition-all ${toast.type === 'success'
          ? 'bg-green-600 text-white'
          : 'bg-red-600 text-white'
          }`}>
          {toast.type === 'success' ? (
            <CheckCircle className="w-5 h-5" />
          ) : (
            <AlertCircle className="w-5 h-5" />
          )}
          <span>{toast.message}</span>
          <button type="button" aria-label="Dismiss notification" onClick={() => setToast(null)} className="ml-2 rounded p-1 hover:opacity-80 focus:outline-none focus-visible:ring-2 focus-visible:ring-white">
            <X className="w-4 h-4" />
           </button>
         </div>
       )}

      {/* Station Scope Info Banner */}
      {stationScopeActive && (
        <div className="mb-4 p-4 bg-blue-50 border border-blue-200 rounded-lg text-[15px] text-blue-800 dark:bg-blue-900/20 dark:border-blue-700 dark:text-blue-100">
          <strong>Station view:</strong> {scope.stationName || `Station ${scope.stationId}`}
          {scope.stationMunicipality && <span> • {scope.stationMunicipality}</span>}
          <span className="block mt-1 text-blue-600 dark:text-blue-300">Showing only your station's information and resources.</span>
        </div>
      )}

      {/* Header */}
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          {activeTab === 'stations' && <div className="mb-1 text-sm font-semibold uppercase tracking-[0.14em] text-slate-600 dark:text-slate-300">Operations directory</div>}
          <h1 className="text-3xl font-bold tracking-tight text-slate-950 dark:text-white">
            {managementMode ? 'Agency & Station Setup' : stationScopeActive ? 'My Station & Resources' : 'Stations & Resources'}
          </h1>
          <p className="mt-1 text-base text-slate-600 dark:text-slate-300">
            {stationScopeActive
              ? 'View your station information and resources'
              : managementMode ? 'Configure agencies, stations, and response resources' : 'Check station coverage, available resources, and current workload'
            }
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Link to={managementMode ? '/agencies' : '/agencies?mode=manage'} className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3 text-[15px] font-semibold text-blue-700 transition-colors hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-blue-300 dark:hover:bg-slate-800">{managementMode ? 'View station availability' : 'Open setup controls'}</Link>
          {activeTab === 'stations' && <button type="button" aria-label="Refresh agency data" onClick={loadData} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-[15px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"><RefreshCw className="h-4 w-4" /> Refresh</button>}
        </div>
      </div>

      {/* Tabs */}
      {managementMode && isAdmin && <DispatchReviewSettings actorId={scope.userId} stations={stations} />}
      <div className="mb-5 flex gap-7 overflow-x-auto border-b border-slate-300 dark:border-slate-800" role="tablist" aria-label="Agency management sections">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'overview'}
          onClick={() => setActiveTab('overview')}
          className={`-mb-px inline-flex min-h-11 shrink-0 items-center border-b-2 px-1 py-3 text-[15px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${activeTab === 'overview'
            ? 'border-blue-600 text-blue-600'
            : 'border-transparent text-slate-600 hover:text-slate-800 dark:text-slate-300 dark:hover:text-slate-200'
            }`}
        >
          Overview
        </button>
        {managementMode && !stationScopeActive && (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'agencies'}
            onClick={() => setActiveTab('agencies')}
            className={`-mb-px inline-flex min-h-11 shrink-0 items-center gap-2 border-b-2 px-1 py-3 text-[15px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${activeTab === 'agencies'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-600 hover:text-slate-800 dark:text-slate-300 dark:hover:text-slate-200'
              }`}
          >
             <Building2 className="h-4 w-4" /> Agencies ({agencies.length})
           </button>
         )}
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'stations'}
          onClick={() => setActiveTab('stations')}
            className={`-mb-px inline-flex min-h-11 shrink-0 items-center gap-2 border-b-2 px-1 py-3 text-[15px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${activeTab === 'stations'
            ? 'border-blue-600 text-blue-600'
            : 'border-transparent text-slate-600 hover:text-slate-800 dark:text-slate-300 dark:hover:text-slate-200'
            }`}
        >
          <MapPin className="h-4 w-4" /> Stations ({stations.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'resources'}
          onClick={() => setActiveTab('resources')}
            className={`-mb-px inline-flex min-h-11 shrink-0 items-center gap-2 border-b-2 px-1 py-3 text-[15px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${activeTab === 'resources'
            ? 'border-blue-600 text-blue-600'
            : 'border-transparent text-slate-600 hover:text-slate-800 dark:text-slate-300 dark:hover:text-slate-200'
            }`}
        >
          <Truck className="h-4 w-4" /> Resources ({filteredResources.length})
        </button>
      </div>

      <section className="mb-4 grid gap-4 rounded-xl border border-slate-300 bg-white px-5 py-4 shadow-sm sm:grid-cols-2 xl:grid-cols-4 dark:border-slate-800 dark:bg-slate-900" aria-label="Agency operations summary">
        {activeTab === 'stations' ? <>
          <div className="flex items-center gap-4"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-300"><MapPin className="h-6 w-6" /></span><span><strong className="block text-2xl leading-none tabular-nums text-slate-950 dark:text-white">{scopedStations.length}</strong><span className="mt-1 block text-[15px] text-slate-600 dark:text-slate-300">stations</span></span></div>
          <div className="flex items-center gap-4"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-300"><CheckCircle className="h-6 w-6" /></span><span><strong className="block text-2xl leading-none tabular-nums text-slate-950 dark:text-white">{scopedResources.filter((resource) => resource.status === 'available').length}</strong><span className="mt-1 block text-[15px] text-slate-600 dark:text-slate-300">resources ready</span></span></div>
          <div className="flex items-center gap-4"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-orange-50 text-orange-600 dark:bg-orange-950/40 dark:text-orange-300"><Truck className="h-6 w-6" /></span><span><strong className="block text-2xl leading-none tabular-nums text-slate-950 dark:text-white">{scopedResources.filter((resource) => resource.status === 'deployed').length}</strong><span className="mt-1 block text-[15px] text-slate-600 dark:text-slate-300">deployed</span></span></div>
          <div className="flex items-center gap-4"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-red-50 text-red-600 dark:bg-red-950/40 dark:text-red-300"><AlertCircle className="h-6 w-6" /></span><span><strong className="block text-2xl leading-none tabular-nums text-slate-950 dark:text-white">{scopedResources.filter((resource) => resource.status === 'maintenance').length}</strong><span className="mt-1 block text-[15px] text-slate-600 dark:text-slate-300">maintenance</span></span></div>
        </> : activeTab === 'resources' ? <>
          <div className="flex items-center gap-4"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-300"><Truck className="h-6 w-6" /></span><span><strong className="block text-2xl leading-none tabular-nums text-slate-950 dark:text-white">{scopedResources.length}</strong><span className="mt-1 block text-[15px] text-slate-600 dark:text-slate-300">total</span></span></div>
          <div className="flex items-center gap-4"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-300"><CheckCircle className="h-6 w-6" /></span><span><strong className="block text-2xl leading-none tabular-nums text-slate-950 dark:text-white">{scopedResources.filter((resource) => resource.status === 'available').length}</strong><span className="mt-1 block text-[15px] text-slate-600 dark:text-slate-300">ready</span></span></div>
          <div className="flex items-center gap-4"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-orange-50 text-orange-600 dark:bg-orange-950/40 dark:text-orange-300"><Truck className="h-6 w-6" /></span><span><strong className="block text-2xl leading-none tabular-nums text-slate-950 dark:text-white">{scopedResources.filter((resource) => resource.status === 'deployed').length}</strong><span className="mt-1 block text-[15px] text-slate-600 dark:text-slate-300">deployed</span></span></div>
          <div className="flex items-center gap-4"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-red-50 text-red-600 dark:bg-red-950/40 dark:text-red-300"><AlertCircle className="h-6 w-6" /></span><span><strong className="block text-2xl leading-none tabular-nums text-slate-950 dark:text-white">{scopedResources.filter((resource) => resource.status === 'maintenance').length}</strong><span className="mt-1 block text-[15px] text-slate-600 dark:text-slate-300">maintenance</span></span></div>
        </> : <>
          <div className="flex items-center gap-4"><span className="flex h-11 w-11 items-center justify-center rounded-full bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-300"><Building2 className="h-6 w-6" /></span><span><strong className="block text-2xl leading-none tabular-nums text-slate-950 dark:text-white">{scopedAgencies.length}</strong><span className="mt-1 block text-[15px] text-slate-600 dark:text-slate-300">agencies</span></span></div>
          <div className="flex items-center gap-4"><span className="flex h-11 w-11 items-center justify-center rounded-full bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-300"><MapPin className="h-6 w-6" /></span><span><strong className="block text-2xl leading-none tabular-nums text-slate-950 dark:text-white">{scopedStations.length}</strong><span className="mt-1 block text-[15px] text-slate-600 dark:text-slate-300">stations</span></span></div>
          <div className="flex items-center gap-4"><span className="flex h-11 w-11 items-center justify-center rounded-full bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-300"><Truck className="h-6 w-6" /></span><span><strong className="block text-2xl leading-none tabular-nums text-slate-950 dark:text-white">{scopedResources.length}</strong><span className="mt-1 block text-[15px] text-slate-600 dark:text-slate-300">resources</span></span></div>
          <div className="flex items-center gap-4"><span className="flex h-11 w-11 items-center justify-center rounded-full bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-300"><CheckCircle className="h-6 w-6" /></span><span><strong className="block text-2xl leading-none tabular-nums text-slate-950 dark:text-white">{scopedResources.filter((resource) => resource.status === 'available').length}</strong><span className="mt-1 block text-[15px] text-slate-600 dark:text-slate-300">ready</span></span></div>
        </>}
      </section>

      {selectedAgency && activeTab !== 'agencies' && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-[15px] text-blue-900 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-100">
          <span><strong>{selectedAgency.short_name}</strong> scope active. Showing only this agency's {activeTab}.</span>
          <button type="button" onClick={clearAgencyScope} className="inline-flex min-h-8 items-center gap-1 rounded-md border border-blue-300 px-2 py-1 text-sm font-semibold hover:bg-blue-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-blue-800 dark:hover:bg-blue-900/40"><X className="h-3.5 w-3.5" /> Clear scope</button>
        </div>
      )}

      {/* Overview Tab */}
      {activeTab === 'overview' && (
        <section className="rounded-xl border border-slate-300 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900" role="tabpanel" aria-label="Overview">
          <h2 className="text-lg font-bold text-slate-950 dark:text-white">Directory overview</h2>
          <p className="mt-1 max-w-2xl text-[15px] text-slate-600 dark:text-slate-300">Use the tabs above to review configured agencies, stations, and response resources. The counts at the top reflect the current access scope.</p>
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <button type="button" onClick={() => setActiveTab('agencies')} className="rounded-lg border border-slate-300 p-4 text-left hover:border-blue-400 dark:border-slate-700"><Building2 className="h-5 w-5 text-blue-600" /><strong className="mt-3 block text-[15px] text-slate-900 dark:text-white">Review agencies</strong><span className="mt-1 block text-sm text-slate-600 dark:text-slate-300">{scopedAgencies.length} configured</span></button>
            <button type="button" onClick={() => setActiveTab('stations')} className="rounded-lg border border-slate-300 p-4 text-left hover:border-blue-400 dark:border-slate-700"><MapPin className="h-5 w-5 text-blue-600" /><strong className="mt-3 block text-[15px] text-slate-900 dark:text-white">Review stations</strong><span className="mt-1 block text-sm text-slate-600 dark:text-slate-300">{scopedStations.length} configured</span></button>
            <button type="button" onClick={() => setActiveTab('resources')} className="rounded-lg border border-slate-300 p-4 text-left hover:border-blue-400 dark:border-slate-700"><Truck className="h-5 w-5 text-blue-600" /><strong className="mt-3 block text-[15px] text-slate-900 dark:text-white">Review resources</strong><span className="mt-1 block text-sm text-slate-600 dark:text-slate-300">{scopedResources.length} tracked</span></button>
          </div>
        </section>
      )}

      {/* Agencies Tab */}
      {activeTab === 'agencies' && (
        <div role="tabpanel" aria-label="Agencies">
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-slate-300 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="relative min-w-[250px] flex-1">
              <Search className="absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
              <input type="search" value={agencySearchQuery} onChange={(event) => setAgencySearchQuery(event.target.value)} placeholder="Search agencies..." aria-label="Search agencies" className="min-h-11 w-full rounded-lg border border-slate-300 bg-white py-2 pl-10 pr-4 text-[15px] text-slate-800 outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            </div>
            <select aria-label="Filter agencies by municipality" value={agencyMunicipalityFilter} onChange={(event) => setAgencyMunicipalityFilter(event.target.value)} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-[15px] text-slate-700 outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
              <option value="">All Municipalities</option>
              {agencyMunicipalities.map((municipality) => <option key={municipality} value={municipality}>{municipality}</option>)}
            </select>
            <select aria-label="Filter agencies by availability" value={agencyAvailabilityFilter} onChange={(event) => setAgencyAvailabilityFilter(event.target.value as 'all' | 'available' | 'attention')} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-[15px] text-slate-700 outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
              <option value="all">All Availability</option>
              <option value="available">Ready resources</option>
              <option value="attention">Maintenance attention</option>
            </select>
            {isAdmin && (managementMode && <button type="button" onClick={handleAddAgency} className="ml-auto inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-[15px] font-semibold text-white transition-colors hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"><Plus className="h-4 w-4" /> Add agency</button>)}
          </div>

          <div className="overflow-visible rounded-xl border border-slate-300 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="grid min-w-[980px] grid-cols-[minmax(260px,1.6fr)_110px_170px_150px_150px_190px] items-center border-b border-slate-300 bg-slate-50 px-4 py-3 text-[13px] font-semibold uppercase tracking-wide text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
              <span>Agency</span><span>Stations</span><span>Resources <small className="block font-normal normal-case tracking-normal">Ready / total</small></span><span>Deployed</span><span>Maintenance</span><span className="text-right">Actions</span>
            </div>
            {filteredAgencies.length === 0 ? (
              <div className="p-12 text-center text-[15px] text-slate-600 dark:text-slate-300">No agencies match the current filters.</div>
            ) : filteredAgencies.map((agency) => {
              const agencyStations = stations.filter((station) => station.agency_id === agency.id);
              const agencyResources = resources.filter((resource) => agencyStations.some((station) => station.id === resource.station_id));
              const availableCount = agencyResources.filter((resource) => resource.status === 'available').length;
              const deployedCount = agencyResources.filter((resource) => resource.status === 'deployed').length;
              const maintenanceCount = agencyResources.filter((resource) => resource.status === 'maintenance').length;
              const menuOpen = openAgencyMenuId === agency.id;
              return (
                <div key={agency.id} className="relative grid min-w-[980px] grid-cols-[minmax(260px,1.6fr)_110px_170px_150px_150px_190px] items-center border-b border-slate-200 px-4 py-4 last:border-b-0 hover:bg-slate-50/70 dark:border-slate-800 dark:hover:bg-slate-800/50">
                  <div className="flex min-w-0 items-center gap-4"><span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${getAgencyColor(agency.short_name)} text-white`}>{getAgencyIcon(agency.short_name)}</span><span className="min-w-0"><strong className="block text-base font-bold text-slate-900 dark:text-white">{agency.short_name}</strong><span className="block max-w-[330px] text-[15px] leading-5 text-slate-600 dark:text-slate-300">{agency.name}</span></span></div>
                  <div className="grid grid-cols-[20px_minmax(0,1fr)] items-center gap-2 text-slate-700 dark:text-slate-200"><span className="flex h-5 w-5 items-center justify-center"><MapPin className="mt-1 h-4 w-4 shrink-0 text-slate-600 dark:text-slate-300" /></span><span><strong className="block text-base leading-5">{agencyStations.length}</strong><small className="text-sm leading-4 text-slate-600 dark:text-slate-300">{agencyStations.length === 1 ? 'station' : 'stations'}</small></span></div>
                  <div className="grid grid-cols-[20px_minmax(0,1fr)] items-center gap-2 text-slate-700 dark:text-slate-200"><span className="flex h-5 w-5 items-center justify-center"><Truck className="mt-1 h-4 w-4 shrink-0 text-slate-600 dark:text-slate-300" /></span><span><strong className="block text-base leading-5">{availableCount} / {agencyResources.length}</strong><small className="text-sm font-medium leading-4 text-emerald-600">ready</small></span></div>
                  <div className="grid grid-cols-[20px_minmax(0,1fr)] items-center gap-2 text-orange-600"><span className="flex h-5 w-5 items-center justify-center"><Truck className="h-4 w-4" /></span><span><strong className="block text-base leading-5">{deployedCount}</strong><small className="text-sm font-medium leading-4">deployed</small></span></div>
                  <div className="grid grid-cols-[20px_minmax(0,1fr)] items-center gap-2 text-red-600"><span className="flex h-5 w-5 items-center justify-center"><AlertCircle className="h-4 w-4" /></span><span><strong className="block text-base leading-5">{maintenanceCount}</strong><small className="text-sm font-medium leading-4">maintenance</small></span></div>
                  <div className="flex items-center justify-end gap-2"><button type="button" aria-label={`${agency.name} — View stations`} onClick={() => { setAgencyFilter(agency.id.toString()); setActiveTab('stations'); }} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 text-[15px] font-semibold text-blue-600 hover:border-blue-300 hover:bg-blue-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700 dark:text-blue-300 dark:hover:bg-blue-950/30">View stations <ArrowRight className="h-4 w-4" /></button><div className="relative"><button type="button" aria-label={`Actions for ${agency.name}`} aria-expanded={menuOpen} onClick={() => setOpenAgencyMenuId(menuOpen ? null : agency.id)} className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-300 text-slate-600 hover:border-slate-300 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700 dark:hover:bg-slate-800 dark:text-slate-300"><MoreVertical className="h-4 w-4" /></button>{menuOpen && <div className="absolute right-0 top-11 z-20 w-40 overflow-hidden rounded-lg border border-slate-300 bg-white py-1 shadow-lg dark:border-slate-700 dark:bg-slate-900">{managementMode && <button type="button" onClick={() => { setOpenAgencyMenuId(null); handleEditAgency(agency); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[15px] text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"><Edit className="h-4 w-4" /> Edit agency</button>}{managementMode && <button type="button" onClick={() => { setOpenAgencyMenuId(null); requestDeleteAgency(agency); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[15px] text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"><Trash2 className="h-4 w-4" /> Delete agency</button>}</div>}</div></div>
                </div>
              );
            })}
            <div className="flex items-center justify-between border-t border-slate-300 px-4 py-3 text-sm text-slate-600 dark:border-slate-800 dark:text-slate-300"><span>Showing {filteredAgencies.length} of {scopedAgencies.length} agencies</span><span className="flex items-center gap-2"><button type="button" disabled className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-300 text-slate-300 dark:border-slate-700">‹</button><span className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-blue-500 text-blue-600">1</span><button type="button" disabled className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-300 text-slate-300 dark:border-slate-700">›</button></span></div>
          </div>
        </div>
      )}

      {/* Stations Tab */}
      {activeTab === 'stations' && (
        <>
          {/* Filters */}
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-slate-300 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900" role="tabpanel" aria-label="Stations">
            <div className="relative min-w-[250px] flex-1"><Search className="absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" /><input type="search" placeholder="Search stations..." value={stationSearchQuery} onChange={(event) => setStationSearchQuery(event.target.value)} aria-label="Search stations" className="min-h-11 w-full rounded-lg border border-slate-300 bg-white py-2 pl-10 pr-4 text-[15px] text-slate-800 outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white" /></div>
            {!stationScopeActive && <select aria-label="Filter stations by agency" value={agencyFilter} onChange={(event) => setAgencyFilter(event.target.value)} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-[15px] text-slate-700 outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"><option value="">All Agencies</option>{agencies.map((agency) => <option key={agency.id} value={agency.id}>{agency.short_name}</option>)}</select>}
            <select aria-label="Filter stations by municipality" value={stationMunicipalityFilter} onChange={(event) => setStationMunicipalityFilter(event.target.value)} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-[15px] text-slate-700 outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"><option value="">All Municipalities</option>{agencyMunicipalities.map((municipality) => <option key={municipality} value={municipality}>{municipality}</option>)}</select>
            <select aria-label="Filter stations by resource condition" value={stationStatusFilter} onChange={(event) => setStationStatusFilter(event.target.value as 'all' | 'active' | 'attention')} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-[15px] text-slate-700 outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"><option value="all">All Conditions</option><option value="active">No maintenance</option><option value="attention">With maintenance</option></select>
            {!stationScopeActive && (managementMode && <button type="button" onClick={handleAddStation} className="ml-auto inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-4 text-[15px] font-semibold text-white transition-colors hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"><Plus className="h-4 w-4" /> Add station</button>)}
            {(stationSearchQuery || agencyFilter || stationMunicipalityFilter || stationStatusFilter !== 'all') && <button type="button" onClick={() => { clearStationFilters(); setStationMunicipalityFilter(''); setStationStatusFilter('all'); }} className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-slate-300 px-3 text-[15px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"><X className="h-4 w-4" /> Clear</button>}
          </div>
          {/* Station directory */}
          <div className="grid items-start gap-5 xl:grid-cols-[minmax(280px,360px)_minmax(0,1fr)]">
            <section aria-label="Station directory" className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
              <header className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-4 dark:border-slate-700">
                <div>
                  <h2 className="font-semibold text-slate-950 dark:text-white">Stations</h2>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">Select a station to view its details</p>
                </div>
                <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-sm font-bold tabular-nums text-slate-700 dark:bg-slate-800 dark:text-slate-200">{filteredStations.length}</span>
              </header>
              <div tabIndex={0} role="region" aria-label="Choose a station" className="max-h-[65dvh] space-y-2 overflow-y-auto overscroll-contain bg-slate-50/70 p-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 dark:bg-slate-950/40">
                {!filteredStations.length ? (
                  <div className="px-4 py-10 text-center">
                    <MapPin className="mx-auto mb-3 h-8 w-8 text-slate-300 dark:text-slate-600" />
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-200">No matching stations</p>
                    <p className="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">Try another search or adjust the filters.</p>
                    {managementMode && <button type="button" onClick={handleAddStation} className="mt-4 inline-flex min-h-10 items-center gap-2 rounded-lg border border-blue-200 px-3 text-sm font-semibold text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-blue-800 dark:text-blue-300"><Plus size={15} />Add station</button>}
                  </div>
                ) : filteredStations.map(station => {
                  const agency = agencies.find(item => item.id === station.agency_id);
                  const fleet = resources.filter(resource => resource.station_id === station.id);
                  const ready = fleet.filter(resource => resource.status === 'available').length;
                  const deployed = fleet.filter(resource => resource.status === 'deployed').length;
                  const maintenance = fleet.filter(resource => resource.status === 'maintenance').length;
                  const selected = visibleSelectedStation?.id === station.id;
                  return (
                    <button key={station.id} type="button" aria-pressed={selected} aria-controls="selected-station-details" onClick={() => setSelectedStation(station)}
                      className={`relative block w-full overflow-hidden rounded-xl border p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${selected ? 'border-blue-300 bg-blue-50 ring-1 ring-inset ring-blue-200 dark:border-blue-500 dark:bg-blue-950/50 dark:ring-blue-500/30' : 'border-transparent bg-white hover:border-slate-300 hover:bg-slate-50 dark:bg-slate-900 dark:hover:border-slate-600 dark:hover:bg-slate-800'}`}>
                      {selected && <span aria-hidden="true" className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-blue-600 dark:bg-blue-400" />}
                      <div className="flex items-start gap-3">
                        <span aria-hidden="true" className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-white ${getAgencyColor(agency?.short_name || '')}`}>{getAgencyIcon(agency?.short_name || '')}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block break-words text-sm font-semibold leading-5 text-slate-950 dark:text-white">{station.name}</span>
                          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                            <span className="font-semibold text-slate-600 dark:text-slate-300">{agency?.short_name || 'Agency not recorded'}</span>
                            <span className={`inline-flex items-center gap-1 ${station.intake_enabled === false ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300'}`}><span className={`h-1.5 w-1.5 rounded-full ${station.intake_enabled === false ? 'bg-amber-500' : 'bg-emerald-500'}`} />{station.intake_enabled === false ? 'Routing paused' : 'Routing enabled'}</span>
                          </span>
                        </span>
                        {selected ? <CheckCircle size={17} className="mt-0.5 shrink-0 text-blue-600 dark:text-blue-300" aria-hidden="true" /> : <ChevronRight size={17} className="mt-0.5 shrink-0 text-slate-400" aria-hidden="true" />}
                      </div>
                      <span className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-500 dark:text-slate-400"><MapPin size={13} className="mt-1 shrink-0" aria-hidden="true" /><span className="line-clamp-2 break-words" title={station.address || undefined}>{station.address || 'Address not provided'}</span></span>
                      <span className="mt-3 flex flex-wrap gap-1.5 text-xs font-semibold">
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"><CheckCircle size={12} aria-hidden="true" />{ready} ready</span>
                        <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-1 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"><Truck size={12} aria-hidden="true" />{deployed} deployed</span>
                        {maintenance > 0 && <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-2 py-1 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"><AlertCircle size={12} aria-hidden="true" />{maintenance} maintenance</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
              <footer className="border-t border-slate-200 px-4 py-3 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">Showing {filteredStations.length} of {scopedStations.length} stations in scope</footer>
            </section>
            {visibleSelectedStation && (() => {
              const stationAgency = agencies.find(agency => agency.id === visibleSelectedStation.agency_id) ?? visibleSelectedStation.agencies;
              const isBfpStation = stationAgency?.short_name.toLowerCase() === 'bfp';
              const isPnpStation = stationAgency?.short_name.toLowerCase() === 'pnp';
              const usesPresetTeams = isBfpStation || isPnpStation;
              const stationResources = resources.filter(resource => resource.station_id === visibleSelectedStation.id);
              const ready = stationResources.filter(resource => resource.status === 'available').length;
              const deployed = stationResources.filter(resource => resource.status === 'deployed').length;
              const maintenance = stationResources.filter(resource => resource.status === 'maintenance').length;
              const intakePaused = visibleSelectedStation.intake_enabled === false;
              const openResources = () => {
                setAgencyFilter(visibleSelectedStation.agency_id.toString());
                setResourceStationFilter(visibleSelectedStation.id.toString());
                setResourceSearchQuery('');
                setResourceStatusFilter('');
                setActiveTab('resources');
              };
              return (
                <aside id="selected-station-details" aria-label={`${visibleSelectedStation.name} details`} className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
                  <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 p-5 dark:border-slate-700 sm:p-6">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <span aria-hidden="true" className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-white ${getAgencyColor(stationAgency?.short_name || '')}`}>{getAgencyIcon(stationAgency?.short_name || '')}</span>
                      <div className="min-w-0">
                        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Station details</p>
                        <h2 className="break-words text-xl font-bold leading-7 text-slate-950 dark:text-white">{visibleSelectedStation.name}</h2>
                        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{stationAgency?.name || stationAgency?.short_name || 'Agency not recorded'}</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" onClick={openResources} className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"><Truck size={16} />View resources<ArrowRight size={15} /></button>
                      {managementMode && !stationScopeActive && <button type="button" onClick={() => handleEditStation(visibleSelectedStation)} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"><Edit size={15} />Edit station</button>}
                      {managementMode && <button type="button" aria-label={`Delete station ${visibleSelectedStation.name}`} title="Delete station" onClick={() => requestDeleteStation(visibleSelectedStation.id)} className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-300 text-slate-500 hover:border-red-300 hover:bg-red-50 hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:border-slate-600 dark:text-slate-400 dark:hover:bg-red-950/40 dark:hover:text-red-300"><Trash2 size={16} /></button>}
                    </div>
                  </header>
                  <div className="space-y-5 p-5 sm:p-6">
                    <section aria-label="Resource readiness" className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-700 dark:bg-slate-950/40">
                      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Resource readiness</h3>
                        <span className="text-xs text-slate-500 dark:text-slate-400">{stationResources.length} registered {stationResources.length === 1 ? 'resource' : 'resources'}</span>
                      </div>
                      <div className="grid grid-cols-3 gap-2 sm:gap-3">
                        {[
                          { label: 'Ready', count: ready, icon: CheckCircle, style: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200' },
                          { label: 'Deployed', count: deployed, icon: Truck, style: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200' },
                          { label: 'Maintenance', count: maintenance, icon: AlertCircle, style: 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200' },
                        ].map(item => (
                          <div key={item.label} className={`min-w-0 rounded-lg border px-2.5 py-3 sm:p-4 ${item.style}`}>
                            <item.icon size={17} aria-hidden="true" />
                            <strong className="mt-2 block text-2xl font-bold tabular-nums sm:text-3xl">{item.count}</strong>
                            <span className="mt-1 block break-words text-xs font-medium sm:text-sm">{item.label}</span>
                          </div>
                        ))}
                      </div>
                      {stationResources.length > 0 && <div aria-hidden="true" className="mt-4 flex h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                        <span className="bg-emerald-500" style={{ width: `${ready / stationResources.length * 100}%` }} />
                        <span className="bg-amber-500" style={{ width: `${deployed / stationResources.length * 100}%` }} />
                        <span className="bg-rose-500" style={{ width: `${maintenance / stationResources.length * 100}%` }} />
                      </div>}
                      <p className="mt-3 text-xs leading-5 text-slate-500 dark:text-slate-400">{stationResources.length ? `${ready} of ${stationResources.length} resources are marked ready.${usesPresetTeams ? '' : ' Team and equipment selection stays manual.'}` : 'No resources are registered for this station yet.'}</p>
                    </section>
                    {isBfpStation && (isAdmin || scope.role === 'Chief' || scope.role === 'Desk Officer') && (
                      <BfpEngineTeams key={visibleSelectedStation.id} stationId={visibleSelectedStation.id} resources={stationResources} />
                    )}
                    {isPnpStation && (isAdmin || scope.role === 'Chief' || scope.role === 'Desk Officer') && (
                      <PnpPatrolTeams key={visibleSelectedStation.id} stationId={visibleSelectedStation.id} resources={stationResources} />
                    )}
                    <div className="grid gap-4 2xl:grid-cols-2">
                      <section aria-label="Station contact information" className="min-w-0 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                        <h3 className="mb-4 text-sm font-semibold text-slate-900 dark:text-white">Contact & location</h3>
                        <dl className="space-y-4">
                          <div className="flex items-start gap-3"><Phone size={16} className="mt-0.5 shrink-0 text-slate-400" aria-hidden="true" /><div className="min-w-0"><dt className="text-xs text-slate-500 dark:text-slate-400">Phone number</dt><dd className={`mt-1 break-words text-sm leading-6 ${visibleSelectedStation.contact_number ? 'text-slate-800 dark:text-slate-200' : 'text-slate-500 dark:text-slate-400'}`}>{visibleSelectedStation.contact_number || 'Not provided'}</dd></div></div>
                          <div className="flex items-start gap-3"><MapPin size={16} className="mt-0.5 shrink-0 text-slate-400" aria-hidden="true" /><div className="min-w-0"><dt className="text-xs text-slate-500 dark:text-slate-400">Station address</dt><dd className="mt-1 break-words text-sm leading-6 text-slate-800 dark:text-slate-200">{visibleSelectedStation.address || 'Not provided'}</dd></div></div>
                        </dl>
                      </section>
                      <section aria-label="Station routing" className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold text-slate-900 dark:text-white">Report routing</h3><span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${intakePaused ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-200' : 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'}`}><span className={`h-1.5 w-1.5 rounded-full ${intakePaused ? 'bg-amber-500' : 'bg-emerald-500'}`} />{intakePaused ? 'Paused' : 'Enabled'}</span></div>
                        <p className="mt-3 text-sm leading-6 text-slate-600 dark:text-slate-300">{intakePaused ? 'New reports are not automatically routed to this station while routing is paused.' : 'Eligible for automatic routing when agency, coverage, staff availability, and response capacity match.'}</p>
                        <p className="mt-3 border-t border-slate-100 pt-3 text-xs leading-5 text-slate-500 dark:border-slate-800 dark:text-slate-400">{isBfpStation ? 'Station staff choose an engine team before dispatch.' : isPnpStation ? 'Station staff choose a patrol team before dispatch.' : 'Station staff choose responders and resources before dispatch.'}</p>
                      </section>
                    </div>
                  </div>
                  <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/70 px-5 py-3 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-950/40 dark:text-slate-400 sm:px-6"><span>Station ID <span className="ml-1.5 font-mono font-medium text-slate-700 dark:text-slate-300">STA-{stationAgency?.short_name || 'AGY'}-{visibleSelectedStation.id}</span></span><span>Operations directory</span></footer>
                </aside>
              );
            })()}
          </div>
        </>
      )}

      {/* Resources Tab */}
      {activeTab === 'resources' && (
        <>
          {/* Filters */}
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-slate-300 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900" role="tabpanel" aria-label="Resources">
            <div className="relative min-w-[250px] flex-1"><Search className="absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" /><input type="search" placeholder="Search resources..." value={resourceSearchQuery} onChange={(event) => setResourceSearchQuery(event.target.value)} aria-label="Search resources" className="min-h-11 w-full rounded-lg border border-slate-300 bg-white py-2 pl-10 pr-4 text-[15px] text-slate-800 outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-white" /></div>
            {!stationScopeActive && <select aria-label="Filter resources by agency" value={agencyFilter} onChange={(event) => setAgencyFilter(event.target.value)} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-[15px] text-slate-700 outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"><option value="">All Agencies</option>{agencies.map((agency) => <option key={agency.id} value={agency.id}>{agency.short_name}</option>)}</select>}
            <select aria-label="Filter resources by station" value={resourceStationFilter} onChange={(event) => setResourceStationFilter(event.target.value)} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-[15px] text-slate-700 outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"><option value="">All Stations</option>{stations.map((station) => <option key={station.id} value={station.id}>{station.name}</option>)}</select>
            <select aria-label="Filter resources by status" value={resourceStatusFilter} onChange={(event) => setResourceStatusFilter(event.target.value as Resource['status'] | '')} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-[15px] text-slate-700 outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"><option value="">All Statuses</option><option value="available">Ready</option><option value="deployed">Deployed</option><option value="maintenance">Maintenance</option></select>
            <div className="relative ml-auto">{managementMode && <button type="button" aria-expanded={resourceImportMenuOpen} onClick={() => setResourceImportMenuOpen((open) => !open)} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-4 text-[15px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">Import <ChevronRight className={`h-4 w-4 transition-transform ${resourceImportMenuOpen ? 'rotate-90' : ''}`} /></button>}{managementMode && resourceImportMenuOpen && <div className="absolute right-0 top-11 z-20 w-40 overflow-hidden rounded-lg border border-slate-300 bg-white py-1 shadow-lg dark:border-slate-700 dark:bg-slate-900">{managementMode && <button type="button" onClick={() => { setResourceImportMenuOpen(false); handleDownloadTemplate(); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[15px] text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"><Download className="h-4 w-4" /> CSV template</button>}<label className={`flex w-full items-center gap-2 px-3 py-2 text-left text-[15px] ${agencyFilter ? 'cursor-pointer text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800' : 'cursor-not-allowed text-slate-400'}`}><Upload className="h-4 w-4" /> Batch import<input type="file" accept=".csv" onChange={(event) => { setResourceImportMenuOpen(false); handleFileUpload(event); }} disabled={!agencyFilter} className="hidden" /></label></div>}</div>
            {managementMode && <button type="button" onClick={handleAddResource} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-4 text-[15px] font-semibold text-white transition-colors hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"><Plus className="h-4 w-4" /> Add resource</button>}
            {(resourceSearchQuery || agencyFilter || resourceStationFilter || resourceStatusFilter) && <button type="button" onClick={() => { clearResourceFilters(); setResourceStationFilter(''); }} className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-slate-300 px-3 text-[15px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"><X className="h-4 w-4" /> Clear</button>}
          </div>

          {/* Stats Cards */}
          <div className="hidden">
            <div className="rounded-xl border border-slate-300 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-blue-100 dark:bg-blue-900/30 rounded-lg flex items-center justify-center">
                  <Truck className="w-5 h-5 text-blue-600" />
                </div>
                <div>
                  <p className="text-2xl font-bold text-slate-800 dark:text-white">{filteredResources.length}</p>
                  <p className="text-[15px] text-slate-600 dark:text-slate-300">Total Resources</p>
                </div>
              </div>
            </div>
            <div className="rounded-xl border border-slate-300 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-green-100 dark:bg-green-900/30 rounded-lg flex items-center justify-center">
                  <Truck className="w-5 h-5 text-green-600" />
                </div>
                <div>
                  <p className="text-2xl font-bold text-slate-800 dark:text-white">
                    {filteredResources.filter(r => r.status === 'available').length}
                  </p>
                  <p className="text-[15px] text-slate-600 dark:text-slate-300">Available</p>
                </div>
              </div>
            </div>
            <div className="rounded-xl border border-slate-300 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-orange-100 dark:bg-orange-900/30 rounded-lg flex items-center justify-center">
                  <Truck className="w-5 h-5 text-orange-600" />
                </div>
                <div>
                  <p className="text-2xl font-bold text-slate-800 dark:text-white">
                    {filteredResources.filter(r => r.status === 'deployed').length}
                  </p>
                  <p className="text-[15px] text-slate-600 dark:text-slate-300">Deployed</p>
                </div>
              </div>
            </div>
            <div className="rounded-xl border border-slate-300 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-red-100 dark:bg-red-900/30 rounded-lg flex items-center justify-center">
                  <Truck className="w-5 h-5 text-red-600" />
                </div>
                <div>
                  <p className="text-2xl font-bold text-slate-800 dark:text-white">
                    {filteredResources.filter(r => r.status === 'maintenance').length}
                  </p>
                  <p className="text-[15px] text-slate-600 dark:text-slate-300">Maintenance</p>
                </div>
              </div>
            </div>
          </div>

          {resourceView === 'stations' && (
            <div className="space-y-3" aria-label="Resources grouped by station">
              {resourceGroups.length === 0 ? (
                <div className="rounded-xl border border-slate-300 bg-white p-12 text-center text-[15px] text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">No resources match the current filters.</div>
              ) : resourceGroups.map((group) => {
                const expanded = expandedStations[group.station.id] ?? group.attentionCount > 0;
                const counts = {
                  available: group.resources.filter((resource) => resource.status === 'available').length,
                  deployed: group.resources.filter((resource) => resource.status === 'deployed').length,
                  maintenance: group.resources.filter((resource) => resource.status === 'maintenance').length,
                };
                return (
                  <section key={group.station.id} className="overflow-hidden rounded-xl border border-slate-300 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
                    <button type="button" aria-expanded={expanded} onClick={() => setExpandedStations((current) => ({ ...current, [group.station.id]: !expanded }))} className="flex w-full flex-wrap items-center justify-between gap-3 p-4 text-left hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:bg-slate-800">
                      <span className="flex items-center gap-3"><span className={`flex h-9 w-9 items-center justify-center rounded-lg ${getAgencyColor(group.agency?.short_name || '')} text-white`}><Truck className="h-4 w-4" /></span><span><span className="block font-semibold text-slate-950 dark:text-white">{group.station.name}</span><span className="block text-sm text-slate-600 dark:text-slate-300">{group.agency?.short_name || 'Agency'} · {group.resources.length} resources</span></span></span>
                      <span className="flex flex-wrap items-center gap-2 text-sm"><span className="rounded-full bg-emerald-100 px-2 py-1 font-medium text-emerald-700">{counts.available} available</span><span className="rounded-full bg-orange-100 px-2 py-1 font-medium text-orange-700">{counts.deployed} deployed</span><span className="rounded-full bg-red-100 px-2 py-1 font-medium text-red-700">{counts.maintenance} maintenance</span><ChevronRight className={`h-4 w-4 text-slate-400 transition-transform ${expanded ? 'rotate-90' : ''}`} /></span>
                    </button>
                    {expanded && <div className="divide-y divide-slate-100 border-t border-slate-300 dark:divide-slate-800 dark:border-slate-800">{group.resources.map((resource) => <div key={resource.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"><span className="flex min-w-0 items-center gap-3"><span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${getAgencyColor(group.agency?.short_name || '')} text-white`}><Truck className="h-4 w-4" /></span><span className="min-w-0"><span className="block truncate text-[15px] font-medium text-slate-900 dark:text-white">{resource.name}</span><span className="block text-sm capitalize text-slate-600 dark:text-slate-300">{resource.type}</span></span></span><span className="flex items-center gap-2"><span className={`rounded-full px-2.5 py-1 text-sm font-medium capitalize ${getStatusColor(resource.status)}`}>{resource.status}</span><button type="button" aria-label={`Edit resource ${resource.name}`} onClick={() => handleEditResource(resource)} className="rounded-lg p-2 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:bg-slate-800"><Edit className="h-4 w-4 shrink-0 text-slate-600 dark:text-slate-300" /></button>{managementMode && <button type="button" aria-label={`Delete resource ${resource.name}`} onClick={() => requestDeleteResource(resource.id)} className="rounded-lg p-2 hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:hover:bg-red-950/30"><Trash2 className="h-4 w-4 text-red-500" /></button>}</span></div>)}</div>}
                  </section>
                );
              })}
            </div>
          )}

           {/* Resources Table */}
          {resourceView === 'all' && <div className={`grid gap-4 ${visibleSelectedResource ? 'xl:grid-cols-[minmax(0,1fr)_300px]' : ''}`}>
          <div className="overflow-x-auto rounded-xl border border-slate-300 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <table className="w-full min-w-[980px]">
              <thead className="border-b border-slate-300 bg-slate-50 dark:border-slate-800 dark:bg-slate-950">
                <tr>
                  <th className="px-4 py-3 text-left text-[13px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">Resource</th>
                  <th className="px-4 py-3 text-left text-[13px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">Type</th>
                  <th className="px-4 py-3 text-left text-[13px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">Agency / station</th>
                  <th className="px-4 py-3 text-left text-[13px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">Status</th>
                  <th className="px-4 py-3 text-left text-[13px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">Current assignment</th>
                  <th className="px-4 py-3 text-left text-[13px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">Last updated</th>
                  <th className="px-4 py-3 text-right text-[13px] font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {filteredResources.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-12 text-center text-slate-600 dark:text-slate-300">
                      No resources found
                    </td>
                  </tr>
                ) : (
                  resourceGroups.flatMap((group) => [
                    <tr key={`group-${group.station.id}`} className="bg-slate-50/80 dark:bg-slate-950/50"><td colSpan={7} className="px-4 py-2.5 text-[15px] font-semibold text-slate-800 dark:text-slate-200">{group.station.name} <span className="ml-2 text-sm font-normal text-slate-600 dark:text-slate-300">{group.resources.length} resources</span></td></tr>,
                    ...group.resources.map((resource) => {
                      const station = group.station;
                      const agency = group.agency;
                      const selected = activeResourceId === resource.id;
                      return <tr key={resource.id} onClick={() => setSelectedResourceId(resource.id)} className={`cursor-pointer transition-colors ${selected ? 'bg-blue-50/70 dark:bg-blue-950/20' : 'hover:bg-slate-50 dark:hover:bg-slate-700'}`}>
                        <td className="px-4 py-3"><div className="flex items-center gap-3"><div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200"><Truck className="h-4 w-4" /></div><div className="min-w-0"><p className="truncate font-semibold text-slate-900 dark:text-white">{resource.name}</p><p className="text-sm text-slate-600 dark:text-slate-300">FT-{String(resource.id).padStart(3, '0')}</p></div></div></td>
                        <td className="px-4 py-3"><span className="capitalize text-[15px] text-slate-700 dark:text-slate-300">{resource.type}</span></td>
                        <td className="px-4 py-3"><span className="block text-[15px] font-medium text-slate-700 dark:text-slate-200">{agency?.short_name || '—'}</span><span className="block text-sm text-slate-600 dark:text-slate-300">{station.name}</span></td>
                        <td className="px-4 py-3"><span className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm font-semibold capitalize ${getStatusColor(resource.status)}`}>{resource.status === 'available' && <CheckCircle className="h-3.5 w-3.5" />}{resource.status === 'maintenance' && <AlertCircle className="h-3.5 w-3.5" />}{resource.status}</span></td>
                        <td className="px-4 py-3"><span className="block text-[15px] text-slate-700 dark:text-slate-200">{resource.status === 'deployed' ? 'Currently deployed' : '—'}</span>{resource.description && <span className="block max-w-[180px] truncate text-sm text-slate-600 dark:text-slate-300">{resource.description}</span>}</td>
                        <td className="px-4 py-3 text-[15px] text-slate-600 dark:text-slate-300">Not recorded</td>
                        <td className="px-4 py-3 text-right">
                          <button type="button" aria-label={`Actions for ${resource.name}`} aria-expanded={selected}
                            aria-controls={selected ? 'selected-resource-details' : undefined}
                            onClick={(event) => { event.stopPropagation(); setSelectedResourceId(selected ? null : resource.id); }}
                            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800 dark:text-slate-300">
                            <MoreVertical className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>;
                    }),
                  ])
                )}
              </tbody>
            </table>
            <div className="flex items-center justify-between border-t border-slate-300 px-4 py-3 text-sm text-slate-600 dark:border-slate-800 dark:text-slate-300"><span>Showing {Math.min(filteredResources.length, 6)} of {filteredResources.length} resources</span><span className="flex items-center gap-2"><button type="button" disabled className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-300 text-slate-300 dark:border-slate-700">‹</button><span className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-blue-500 text-blue-600">1</span><button type="button" disabled className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-300 text-slate-300 dark:border-slate-700">›</button></span></div>
            </div>
            {visibleSelectedResource && (() => {
              const resourceStation = stations.find((station) => station.id === visibleSelectedResource.station_id);
              const resourceAgency = agencies.find((agency) => agency.id === resourceStation?.agency_id);
              return <aside id="selected-resource-details" ref={resourceDetailsRef} tabIndex={-1}
                className="h-fit min-w-0 border-l border-slate-300 bg-white p-5 dark:border-slate-800 dark:bg-slate-900" aria-label={`${visibleSelectedResource.name} details`}>
                <div className="flex items-start justify-between gap-3 border-b border-slate-300 pb-5 dark:border-slate-800"><div className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200"><Truck className="h-5 w-5" /></span><span><h3 className="font-bold text-slate-950 dark:text-white">{visibleSelectedResource.name}</h3><p className="mt-1 text-sm font-medium uppercase tracking-wide text-slate-600 dark:text-slate-300">FT-{String(visibleSelectedResource.id).padStart(3, '0')}</p></span></div><button type="button" aria-label="Close resource details" onClick={() => setSelectedResourceId(null)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"><X className="h-4 w-4" /></button></div>
                <dl className="space-y-5 py-5 text-[15px]">
                  <div><dt className="text-sm font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">Status</dt><dd className="mt-3"><span className={`rounded-md px-2.5 py-1 text-sm font-semibold capitalize ${getStatusColor(visibleSelectedResource.status)}`}>{visibleSelectedResource.status}</span></dd></div>
                  <div><dt className="text-sm font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">Agency / station</dt><dd className="mt-2 font-medium text-slate-900 dark:text-white">{resourceAgency?.short_name || 'Agency not assigned'}<span className="mt-1 block text-slate-600 dark:text-slate-300">{resourceStation?.name || 'Station not assigned'}</span></dd></div>
                  <div>
                    <dt className="text-sm font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">Current assignment</dt>
                    <dd className="mt-2 text-slate-700 dark:text-slate-200" role="status">
                      {resourceIncidentIds === undefined && 'Checking for an active incident assignment…'}
                      {resourceIncidentIds === null && 'Could not check incident assignments.'}
                      {resourceIncidentIds?.length === 0 && 'No active incident assignment recorded.'}
                      {resourceIncidentIds?.length === 1 && 'Assigned to an active incident.'}
                      {resourceIncidentIds && resourceIncidentIds.length > 1 && `Assigned to ${resourceIncidentIds.length} active incidents.`}
                    </dd>
                  </div>
                  {visibleSelectedResource.description && <div><dt className="text-sm font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">Description</dt><dd className="mt-2 break-words text-slate-700 dark:text-slate-200">{visibleSelectedResource.description}</dd></div>}
                  <div><dt className="text-sm font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">Last inspection</dt><dd className="mt-2 text-slate-700 dark:text-slate-200">Not recorded<span className="mt-1 block text-sm text-slate-600 dark:text-slate-300">Inspection history is not available.</span></dd></div>
                </dl>
                <div className="space-y-2 border-t border-slate-300 pt-5 dark:border-slate-800">
                  <p className="text-sm font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">Actions</p>
                  {resourceIncidentIds?.map((incidentId, index) => <Link key={incidentId} to={`/incidents/${incidentId}`}
                    className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-blue-300 px-3 text-[15px] font-semibold text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/40">
                    View incident{resourceIncidentIds.length > 1 ? ` ${index + 1}` : ''} <ArrowRight className="h-4 w-4" />
                  </Link>)}
                  <button type="button" onClick={() => handleEditResource(visibleSelectedResource)} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 text-[15px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"><Edit className="h-4 w-4" /> Edit resource</button>
                  {managementMode && <button type="button" onClick={() => requestDeleteResource(visibleSelectedResource.id)} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-red-200 px-3 text-[15px] font-semibold text-red-600 hover:bg-red-50 dark:border-red-900/50 dark:hover:bg-red-950/30"><Trash2 className="h-4 w-4" /> Delete resource</button>}
                </div>
              </aside>;
            })()}
            </div>}
        </>
      )}

      {/* Agency Modal */}
      {showAgencyModal && (
        <AgencyModal
          agency={editingAgency}
          onClose={() => {
            setShowAgencyModal(false);
            setEditingAgency(null);
          }}
          onSave={handleSaveAgency}
        />
      )}

      {/* Station Modal */}
      {showStationModal && (
        <StationModal
          station={editingStation}
          agencies={agencies}
          defaultAgencyId={selectedAgencyId}
          onClose={() => {
            setShowStationModal(false);
            setEditingStation(null);
          }}
          onSave={handleSaveStation}
        />
      )}

      {/* Resource Modal */}
      {showResourceModal && (
        <ResourceModal
          resource={editingResource}
          stations={resourceStationsForModal}
          agencies={agencies}
          defaultStationId={defaultResourceStationId}
          onClose={() => {
            setShowResourceModal(false);
            setEditingResource(null);
          }}
          onSave={handleSaveResource}
        />
      )}

      {/* Batch Import Modal */}
      <BatchImportModal
        isOpen={showBatchImportModal}
        onClose={() => {
          setShowBatchImportModal(false);
          setImportPreview([]);
        }}
        resources={importPreview}
        onImport={handleBatchImport}
        importing={importingResources}
      />
      {deleteConfirmation && (
        <ConfirmDialog
          isOpen
          title={`Delete ${deleteConfirmation.kind}?`}
          description={<>This will permanently delete <strong>{deleteConfirmation.name}</strong>. This action cannot be undone.</>}
          confirmLabel="Delete permanently"
          onCancel={() => setDeleteConfirmation(null)}
          onConfirm={confirmDelete}
        />
      )}
    </div>
  );
}

function AgencyModal({
  agency,
  onClose,
  onSave,
}: {
  agency: Agency | null;
  onClose: () => void;
  onSave: (data: AgencyConfigurationInput) => Promise<void> | void;
}) {
  const [name, setName] = useState(agency?.name || '');
  const [shortName, setShortName] = useState(agency?.short_name || '');
  const [autoRouting, setAutoRouting] = useState(agency?.auto_routing_enabled ?? false);
  const [routingRole, setRoutingRole] = useState<NonNullable<AgencyConfigurationInput['routing_role']>>(agency?.routing_role ?? 'both');
  const [reportTemplate, setReportTemplate] = useState<NonNullable<AgencyConfigurationInput['report_template']>>(agency?.report_template ?? 'general');
  const [capabilities, setCapabilities] = useState<string[]>(agency?.capabilities ?? []);
  const [catalog, setCatalog] = useState<DispatchCapability[]>([]);
  const [catalogError, setCatalogError] = useState('');
  useEffect(() => {
    let active = true;
    window.api.getDispatchCapabilities().then((data) => { if (active) setCatalog(data); }).catch(() => { if (active) setCatalogError('Response capabilities could not be loaded. Close this form and retry.'); });
    return () => { active = false; };
  }, []);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const normalizedName = name.trim().replace(/\s+/g, ' ');
    const normalizedCode = shortName.trim().toUpperCase();
    const nextErrors: Record<string, string> = {};
    if (normalizedName.length < 3 || normalizedName.length > 120) nextErrors.name = 'Use 3 to 120 characters.';
    if (!/^[A-Z0-9-]{2,12}$/.test(normalizedCode)) nextErrors.short_name = 'Use 2 to 12 letters, numbers, or hyphens.';
    if (autoRouting && routingRole !== 'support' && capabilities.length === 0) nextErrors.capabilities = 'Select at least one response capability before enabling automatic routing.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSaving(true);
    try {
      await onSave({ name: normalizedName, short_name: normalizedCode, auto_routing_enabled: autoRouting, routing_role: routingRole, report_template: reportTemplate, capabilities });
      window.dispatchEvent(new Event('agency-registry-updated'));
    } catch (error: any) {
      setErrors({ submit: error.message || 'Failed to save agency.' });
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !saving && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="agency-modal-title" className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 p-5 dark:border-slate-800">
          <div>
            <h2 id="agency-modal-title" className="text-lg font-bold text-slate-950 dark:text-white">{agency ? 'Edit Agency' : 'Add Agency'}</h2>
            <p className="mt-1 text-sm text-slate-500">Agency records organize stations, users, and resources.</p>
          </div>
          <button type="button" aria-label="Close agency form" onClick={onClose} disabled={saving} className="rounded-lg p-2 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50 dark:hover:bg-slate-800"><X className="h-5 w-5 text-slate-500" /></button>
        </div>
        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {errors.submit && <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{errors.submit}</div>}
          <div>
            <label htmlFor="agency-name" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">Agency name <span className="text-red-600">*</span></label>
            <input id="agency-name" autoFocus value={name} onChange={(event) => { setName(event.target.value); setErrors((current) => ({ ...current, name: '' })); }} maxLength={120} placeholder="e.g., Bureau of Fire Protection" className={`min-h-11 w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-slate-800 dark:text-white ${errors.name ? 'border-red-500' : 'border-slate-300 dark:border-slate-700'}`} />
            {errors.name && <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.name}</p>}
          </div>
          <div>
            <label htmlFor="agency-code" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">Agency code <span className="text-red-600">*</span></label>
            <input id="agency-code" value={shortName} onChange={(event) => { setShortName(event.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '')); setErrors((current) => ({ ...current, short_name: '' })); }} readOnly={Boolean(agency)} maxLength={12} placeholder="e.g., BFP" className={`min-h-11 w-full rounded-lg border px-3 py-2 font-mono text-sm uppercase focus:outline-none focus:ring-2 focus:ring-blue-500 ${agency ? 'cursor-not-allowed bg-slate-100 text-slate-500 dark:bg-slate-800/60 dark:text-slate-400' : 'bg-white text-slate-900 dark:bg-slate-800 dark:text-white'} ${errors.short_name ? 'border-red-500' : 'border-slate-300 dark:border-slate-700'}`} />
            <p className="mt-1 text-xs text-slate-500">{agency ? 'The code is locked because dispatch and historical records depend on it.' : 'Short, unique code used in station and dispatch records.'}</p>
            {errors.short_name && <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.short_name}</p>}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-1 text-sm font-medium text-slate-700 dark:text-slate-200">Response role
              <select value={routingRole} onChange={(event) => setRoutingRole(event.target.value as typeof routingRole)} className="block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-800">
                <option value="both">Primary and supporting agency</option><option value="primary">Primary agency only</option><option value="support">Supporting agency only</option>
              </select>
            </label>
            <label className="space-y-1 text-sm font-medium text-slate-700 dark:text-slate-200">Report form
              <select value={reportTemplate} onChange={(event) => setReportTemplate(event.target.value as typeof reportTemplate)} className="block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-800">
                <option value="general">General accomplishment report</option>
                {agency && ['pnp', 'bfp', 'mdrrmo'].includes(agency.short_name.toLowerCase()) && <option value={agency.short_name.toLowerCase()}>{agency.short_name} agency form</option>}
              </select>
            </label>
          </div>
          <fieldset className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
            <legend className="px-1 text-sm font-semibold text-slate-700 dark:text-slate-200">Response capabilities</legend>
            <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">Select services this agency can provide. Station readiness is checked separately.</p>
            {catalogError && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{catalogError}</p>}
            <div className="grid gap-2 sm:grid-cols-2">{catalog.map((capability) => <label key={capability.code} className="flex min-h-10 items-center gap-2 rounded-md px-2 text-sm text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"><input type="checkbox" checked={capabilities.includes(capability.code)} onChange={(event) => setCapabilities((current) => event.target.checked ? [...current, capability.code] : current.filter((code) => code !== capability.code))} className="h-4 w-4 accent-blue-600" />{capability.label}</label>)}</div>
            {errors.capabilities && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{errors.capabilities}</p>}
          </fieldset>
          <label className="flex items-start gap-3 rounded-lg border border-blue-200 bg-blue-50 p-3 dark:border-blue-900 dark:bg-blue-950/30">
            <input type="checkbox" checked={autoRouting} onChange={(event) => setAutoRouting(event.target.checked)} className="mt-1 h-4 w-4 accent-blue-600" />
            <span className="text-sm text-slate-800 dark:text-slate-100"><span className="block font-semibold">Allow automatic routing</span><span className="mt-1 block text-xs text-slate-600 dark:text-slate-400">Starts off for new agencies. Enable after stations, personnel, vehicles, and updated station apps are ready. Personnel and resource assignment stays manual.</span></span>
          </label>
          <div className="flex justify-end gap-2 border-t border-slate-200 pt-4 dark:border-slate-800">
            <button type="button" onClick={onClose} disabled={saving} className="min-h-10 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">Cancel</button>
            <button type="submit" disabled={saving || Boolean(catalogError) || catalog.length === 0} className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50">{saving && <Loader2 className="h-4 w-4 animate-spin" />}{saving ? 'Saving...' : agency ? 'Save Changes' : 'Add Agency'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}

// Station Modal Component with Google Maps Picker (using new APIs)
function StationModal({
  station,
  agencies,
  defaultAgencyId,
  onClose,
  onSave
}: {
  station: Station | null;
  agencies: Agency[];
  defaultAgencyId?: number;
  onClose: () => void;
  onSave: (data: Partial<Station>) => void;
}) {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [formData, setFormData] = useState({
    agency_id: station?.agency_id?.toString() || defaultAgencyId?.toString() || '',
    name: station?.name || '',
    address: station?.address || '',
    intake_enabled: station?.intake_enabled !== false,
    intake_radius_km: station?.intake_radius_km?.toString() || '',
    contact_number: station?.contact_number || '',
    latitude: Number(station?.latitude) || 0,
    longitude: Number(station?.longitude) || 0,
  });

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [useManualEntry, setUseManualEntry] = useState(false);

  // Default center: Daet, Camarines Norte
  const defaultCenter = { lat: 14.1122, lng: 122.9553 };

  const updateLocationFromCoords = useCallback(async (lat: number, lng: number) => {
    setFormData(prev => ({ ...prev, latitude: lat, longitude: lng }));
    setErrors(prev => ({ ...prev, location: '' }));

    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}`;
      const response = await fetch(url, { headers: { Accept: 'application/json' } });
      if (response.ok) {
        const data = await response.json();
        if (data?.display_name) {
          setFormData(prev => ({ ...prev, address: data.display_name }));
        }
      }
    } catch (err) {
      console.error('OSM reverse geocoding error:', err);
    }
  }, []);

  // Initialize Leaflet + OpenStreetMap picker
  useEffect(() => {
    if (useManualEntry || !mapRef.current) return;

    const initialLat = formData.latitude || defaultCenter.lat;
    const initialLng = formData.longitude || defaultCenter.lng;

    const map = L.map(mapRef.current, {
      center: [initialLat, initialLng],
      zoom: 15,
      zoomControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const marker = L.marker([initialLat, initialLng], {
      draggable: true,
      icon: createStationPickerIcon(),
      title: 'Station Location',
    }).addTo(map);

    marker.on('dragend', () => {
      const pos = marker.getLatLng();
      void updateLocationFromCoords(pos.lat, pos.lng);
    });

    map.on('click', (e: L.LeafletMouseEvent) => {
      const { lat, lng } = e.latlng;
      marker.setLatLng([lat, lng]);
      void updateLocationFromCoords(lat, lng);
    });

    mapInstanceRef.current = map;
    markerRef.current = marker;

    const resizeTimer = window.setTimeout(() => {
      map.invalidateSize();
    }, 120);

    return () => {
      window.clearTimeout(resizeTimer);
      map.remove();
      mapInstanceRef.current = null;
      markerRef.current = null;
    };
  }, [useManualEntry, updateLocationFromCoords]);

  // Handle place search using OpenStreetMap Nominatim (biased to Camarines Norte, PH)
  const handleSearch = async () => {
    const query = searchQuery.trim();
    if (!query) return;

    setSearching(true);
    setSearchError(null);
    try {
      const searchUrl = (q: string) =>
        `https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=ph&viewbox=122.30,14.50,123.20,13.85&limit=5&q=${encodeURIComponent(q)}`;

      let response = await fetch(searchUrl(`${query}, Camarines Norte, Philippines`), {
        headers: { Accept: 'application/json' },
      });
      let results = response.ok ? await response.json() : [];

      if (!Array.isArray(results) || results.length === 0) {
        response = await fetch(searchUrl(`${query}, Philippines`), {
          headers: { Accept: 'application/json' },
        });
        results = response.ok ? await response.json() : [];
      }

      if (Array.isArray(results) && results[0]) {
        const best = results[0];
        const lat = parseFloat(best.lat);
        const lng = parseFloat(best.lon);

        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          if (mapInstanceRef.current && markerRef.current) {
            mapInstanceRef.current.setView([lat, lng], 16);
            markerRef.current.setLatLng([lat, lng]);
          }
          setFormData(prev => ({
            ...prev,
            latitude: lat,
            longitude: lng,
            address: best.display_name || prev.address,
          }));
          setErrors(prev => ({ ...prev, location: '' }));
          return;
        }
      }

      setSearchError('No matching place found. Try another landmark or click directly on the map.');
    } catch (err) {
      console.error('OSM geocoding error:', err);
      setSearchError('Could not reach OpenStreetMap search. You can still click on the map or enter coordinates manually.');
    } finally {
      setSearching(false);
    }
  };

  // Validation
  const validateForm = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!formData.agency_id) {
      newErrors.agency_id = 'Please select an agency';
    }

    if (!formData.name.trim()) {
      newErrors.name = 'Station name is required';
    } else if (formData.name.trim().length < 3) {
      newErrors.name = 'Station name must be at least 3 characters';
    }

    if (!formData.latitude || !formData.longitude) {
      newErrors.location = 'Please select a location on the map';
    } else if (
      formData.latitude < 4.5 || formData.latitude > 21.5 ||
      formData.longitude < 116 || formData.longitude > 127
    ) {
      newErrors.location = 'Location must be within the Philippines';
    }

    if (formData.contact_number && !/^(\+63|0)?[\d\s-]{9,12}$/.test(formData.contact_number.replace(/\s/g, ''))) {
      newErrors.contact_number = 'Invalid phone number format';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!validateForm()) {
      return;
    }

    if (formData.intake_radius_km && (!Number.isFinite(Number(formData.intake_radius_km)) || Number(formData.intake_radius_km) <= 0 || Number(formData.intake_radius_km) > 500)) {
      setErrors({ ...errors, submit: 'Review coverage must be greater than 0 and at most 500 km.' });
      return;
    }

    setSaving(true);
    try {
      await onSave({
        agency_id: parseInt(formData.agency_id),
        name: formData.name.trim(),
        address: formData.address || null,
        intake_enabled: formData.intake_enabled,
        intake_radius_km: formData.intake_radius_km ? Number(formData.intake_radius_km) : null,
        contact_number: formData.contact_number || null,
        latitude: formData.latitude,
        longitude: formData.longitude,
      });
    } catch (err: any) {
      setErrors({ submit: err.message || 'Failed to save station' });
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl w-full max-w-2xl mx-4 max-h-[90vh] overflow-hidden flex flex-col">
        <div className="flex items-center justify-between p-6 border-b border-slate-100 dark:border-slate-700">
          <h2 className="text-xl font-bold text-slate-800 dark:text-white">
            {station ? 'Edit Station' : 'Add Station'}
          </h2>
          <button onClick={onClose} className="p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg">
            <X className="w-5 h-5 text-slate-500" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto">
          <div className="p-6 space-y-4">
            {/* Submit Error */}
            {errors.submit && (
              <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg flex items-center gap-2 text-red-700 dark:text-red-400">
                <AlertCircle className="w-5 h-5 flex-shrink-0" />
                <span className="text-sm">{errors.submit}</span>
              </div>
            )}

            {/* Agency Select */}
            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Agency *</label>
              <select
                value={formData.agency_id}
                onChange={(e) => {
                  setFormData({ ...formData, agency_id: e.target.value });
                  setErrors(prev => ({ ...prev, agency_id: '' }));
                }}
                className={`w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white ${errors.agency_id ? 'border-red-500' : 'border-slate-200 dark:border-slate-600'
                  }`}
              >
                <option value="">Select Agency</option>
                {agencies.map(agency => (
                  <option key={agency.id} value={agency.id}>{agency.short_name} - {agency.name}</option>
                ))}
              </select>
              {errors.agency_id && (
                <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
                  <AlertCircle className="w-3 h-3" /> {errors.agency_id}
                </p>
              )}
            </div>

            {/* Station Name */}
            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Station Name *</label>
              <input
                type="text"
                value={formData.name}
                onChange={(e) => {
                  setFormData({ ...formData, name: e.target.value });
                  setErrors(prev => ({ ...prev, name: '' }));
                }}
                placeholder="e.g., Daet Municipal Police Station"
                className={`w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white ${errors.name ? 'border-red-500' : 'border-slate-200 dark:border-slate-600'
                  }`}
              />
              {errors.name && (
                <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
                  <AlertCircle className="w-3 h-3" /> {errors.name}
                </p>
              )}
            </div>

            <label className="flex items-start gap-3 rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-700 dark:text-slate-100">
              <input type="checkbox" checked={formData.intake_enabled} onChange={e => setFormData({ ...formData, intake_enabled: e.target.checked })} className="mt-1" />
              <span><strong>Accept incoming reports at this desk</strong><span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">Automatic intake routing uses enabled stations with a configured desk account. This does not assign responders.</span></span>
            </label>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">Automatic review coverage (km, optional)
              <input type="number" min="0.1" max="500" step="0.1" value={formData.intake_radius_km} onChange={e => setFormData({ ...formData, intake_radius_km: e.target.value })} placeholder="No distance restriction" className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-600 dark:bg-slate-700" />
              <span className="mt-1 block text-xs font-normal text-slate-500 dark:text-slate-400">Limits automatic desk routing by straight-line distance. Keep the desk enabled only while it can receive reports; responder availability is checked when dispatching.</span>
            </label>
            {/* Contact Number */}
            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Contact Number</label>
              <input
                type="tel"
                value={formData.contact_number}
                onChange={(e) => {
                  setFormData({ ...formData, contact_number: e.target.value });
                  setErrors(prev => ({ ...prev, contact_number: '' }));
                }}
                placeholder="+63 XXX XXX XXXX"
                className={`w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white ${errors.contact_number ? 'border-red-500' : 'border-slate-200 dark:border-slate-600'
                  }`}
              />
              {errors.contact_number && (
                <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
                  <AlertCircle className="w-3 h-3" /> {errors.contact_number}
                </p>
              )}
            </div>

            {/* Location Section */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                  Location * <span className="text-slate-400 font-normal">{useManualEntry ? '(Manual entry)' : '(Click on map or search)'}</span>
                </label>
                <button
                  type="button"
                  onClick={() => setUseManualEntry((prev) => !prev)}
                  className="text-xs text-blue-600 hover:underline dark:text-blue-400"
                >
                  {useManualEntry ? 'Use OpenStreetMap' : 'Enter coordinates manually'}
                </button>
              </div>

              {/* Manual Entry Mode */}
              {useManualEntry ? (
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Address</label>
                    <input
                      type="text"
                      value={formData.address}
                      onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                      placeholder="Full address"
                      className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Latitude *</label>
                      <input
                        type="number"
                        step="any"
                        value={formData.latitude || ''}
                        onChange={(e) => {
                          setFormData({ ...formData, latitude: parseFloat(e.target.value) || 0 });
                          setErrors(prev => ({ ...prev, location: '' }));
                        }}
                        placeholder="14.1122"
                        className={`w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white ${errors.location ? 'border-red-500' : 'border-slate-200 dark:border-slate-600'
                          }`}
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Longitude *</label>
                      <input
                        type="number"
                        step="any"
                        value={formData.longitude || ''}
                        onChange={(e) => {
                          setFormData({ ...formData, longitude: parseFloat(e.target.value) || 0 });
                          setErrors(prev => ({ ...prev, location: '' }));
                        }}
                        placeholder="122.9553"
                        className={`w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white ${errors.location ? 'border-red-500' : 'border-slate-200 dark:border-slate-600'
                          }`}
                      />
                    </div>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Tip: Enter decimal latitude and longitude, or switch back to the OpenStreetMap picker to click a point directly.
                  </p>
                </div>
              ) : (
                <>
                  {/* Search Input */}
                  <div className="flex gap-2 mb-2">
                    <div className="relative flex-1">
                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                      <input
                        ref={searchInputRef}
                        type="text"
                        value={searchQuery}
                        onChange={(e) => {
                          setSearchQuery(e.target.value);
                          if (searchError) setSearchError(null);
                        }}
                        onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void handleSearch())}
                        placeholder="Search for a place in Camarines Norte..."
                        className="w-full pl-10 pr-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleSearch()}
                      disabled={searching || !searchQuery.trim()}
                      className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 inline-flex items-center gap-1.5"
                    >
                      {searching && <Loader2 className="w-4 h-4 animate-spin" />}
                      Search
                    </button>
                  </div>
                  {searchError && (
                    <p className="mb-2 text-xs text-amber-700 dark:text-amber-300">{searchError}</p>
                  )}

                  {/* Map Container */}
                  <div className={`relative rounded-lg overflow-hidden border ${errors.location ? 'border-red-500' : 'border-slate-200 dark:border-slate-600'}`} style={{ zIndex: 0 }}>
                    <div ref={mapRef} className="w-full h-64" />
                  </div>
                </>
              )}

              {errors.location && (
                <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
                  <AlertCircle className="w-3 h-3" /> {errors.location}
                </p>
              )}

              {/* Selected Location Info */}
              {formData.latitude !== 0 && formData.longitude !== 0 && !useManualEntry && (
                <div className="mt-2 p-3 bg-slate-50 dark:bg-slate-700 rounded-lg">
                  <div className="flex items-start gap-2">
                    <MapPin className="w-4 h-4 text-blue-600 mt-0.5 flex-shrink-0" />
                    <div className="text-sm">
                      <p className="text-slate-800 dark:text-white font-medium">
                        {formData.address || 'Selected Location'}
                      </p>
                      <p className="text-slate-500 dark:text-slate-400 text-xs mt-1">
                        {formData.latitude.toFixed(6)}, {formData.longitude.toFixed(6)}
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Footer */}
          <div className="p-6 border-t border-slate-100 dark:border-slate-700 bg-slate-50 dark:bg-slate-900">
            <div className="flex gap-3">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {saving ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Saving...
                  </>
                ) : (
                  station ? 'Update Station' : 'Add Station'
                )}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

// Resource Modal Component with Validation
function ResourceModal({
  resource,
  stations,
  agencies,
  defaultStationId,
  onClose,
  onSave
}: {
  resource: Resource | null;
  stations: Station[];
  agencies: Agency[];
  defaultStationId?: number;
  onClose: () => void;
  onSave: (data: Partial<Resource>) => Promise<void>;
}) {
  const [formData, setFormData] = useState<{
    station_id: string;
    name: string;
    type: 'vehicle' | 'equipment' | 'personnel';
    status: 'available' | 'deployed' | 'maintenance';
    description: string;
  }>({
    station_id: resource?.station_id?.toString() || defaultStationId?.toString() || '',
    name: resource?.name || '',
    type: resource?.type || 'vehicle',
    status: resource?.status || 'available',
    description: resource?.description || '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const validateForm = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!formData.station_id) {
      newErrors.station_id = 'Please select a station';
    }

    if (!formData.name.trim()) {
      newErrors.name = 'Resource name is required';
    } else if (formData.name.trim().length < 2) {
      newErrors.name = 'Resource name must be at least 2 characters';
    }

    if (formData.description && formData.description.length > 500) {
      newErrors.description = 'Description must be less than 500 characters';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!validateForm()) {
      return;
    }

    setSaving(true);
    try {
      await onSave({
        station_id: parseInt(formData.station_id),
        name: formData.name.trim(),
        type: formData.type,
        status: formData.status,
        description: formData.description?.trim() || null,
      });
    } catch (err: any) {
      setErrors({ submit: err.message || 'Failed to save resource' });
      setSaving(false);
    }
  };

  const getAgencyForStation = (stationId: number) => {
    const station = stations.find(s => s.id === stationId);
    return agencies.find(a => a.id === station?.agency_id);
  };

  return (
    <Modal isOpen onClose={onClose} title={resource ? 'Edit Resource' : 'Add Resource'} busy={saving}>
        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Submit Error */}
          {errors.submit && (
            <div role="alert" className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg flex items-center gap-2 text-red-700 dark:text-red-400">
              <AlertCircle className="w-5 h-5 flex-shrink-0" />
              <span className="text-sm">{errors.submit}</span>
            </div>
          )}

          <div>
            <label htmlFor="resource-station" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Station *</label>
            <select
              id="resource-station"
              value={formData.station_id}
              onChange={(e) => {
                setFormData({ ...formData, station_id: e.target.value });
                setErrors(prev => ({ ...prev, station_id: '' }));
              }}
              className={`w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white ${errors.station_id ? 'border-red-500' : 'border-slate-200 dark:border-slate-600'
                }`}
            >
              <option value="">Select Station</option>
              {stations.map(station => {
                const agency = getAgencyForStation(station.id);
                return (
                  <option key={station.id} value={station.id}>
                    [{agency?.short_name}] {station.name}
                  </option>
                );
              })}
            </select>
            {errors.station_id && (
              <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
                <AlertCircle className="w-3 h-3" /> {errors.station_id}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="resource-name" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Resource Name *</label>
            <input
              id="resource-name"
              type="text"
              value={formData.name}
              onChange={(e) => {
                setFormData({ ...formData, name: e.target.value });
                setErrors(prev => ({ ...prev, name: '' }));
              }}
              placeholder="e.g., Patrol Car 01, Fire Truck Alpha"
              className={`w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white ${errors.name ? 'border-red-500' : 'border-slate-200 dark:border-slate-600'
                }`}
            />
            {errors.name && (
              <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
                <AlertCircle className="w-3 h-3" /> {errors.name}
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="resource-type" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Type *</label>
              <select
                id="resource-type"
                value={formData.type}
                onChange={(e) => setFormData({ ...formData, type: e.target.value as 'vehicle' | 'equipment' | 'personnel' })}
                className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white"
              >
                <option value="vehicle">Vehicle</option>
                <option value="equipment">Equipment</option>
              </select>
            </div>
            <div>
              <label htmlFor="resource-status" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Status *</label>
              <select
                id="resource-status"
                value={formData.status}
                onChange={(e) => setFormData({ ...formData, status: e.target.value as 'available' | 'deployed' | 'maintenance' })}
                className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white"
              >
                <option value="available">Available</option>
                <option value="deployed">Deployed</option>
                <option value="maintenance">Maintenance</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="resource-description" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
              Description
              <span className="text-slate-400 font-normal ml-1">({formData.description.length}/500)</span>
            </label>
            <textarea
              id="resource-description"
              value={formData.description}
              onChange={(e) => {
                setFormData({ ...formData, description: e.target.value });
                setErrors(prev => ({ ...prev, description: '' }));
              }}
              placeholder="Additional details..."
              rows={3}
              maxLength={500}
              className={`w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white resize-none ${errors.description ? 'border-red-500' : 'border-slate-200 dark:border-slate-600'
                }`}
            />
            {errors.description && (
              <p className="mt-1 text-sm text-red-500 flex items-center gap-1">
                <AlertCircle className="w-3 h-3" /> {errors.description}
              </p>
            )}
          </div>

          <div className="flex gap-3 pt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="flex-1 px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors dark:text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {saving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Saving...
                </>
              ) : (
                resource ? 'Update Resource' : 'Add Resource'
              )}
            </button>
          </div>
        </form>
    </Modal>
  );
}

function BatchImportModal({
  isOpen,
  onClose,
  resources,
  onImport,
  importing
}: {
  isOpen: boolean;
  onClose: () => void;
  resources: any[];
  onImport: () => void;
  importing: boolean;
}) {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl w-full max-w-3xl mx-4 max-h-[80vh] flex flex-col">
        <div className="flex items-center justify-between p-6 border-b border-slate-100 dark:border-slate-700">
          <h2 className="text-xl font-bold text-slate-800 dark:text-white">
            Batch Import Resources
          </h2>
          <button onClick={onClose} className="p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg">
            <X className="w-5 h-5 text-slate-500" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto flex-1">
          <div className="mb-4 p-4 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg">
            <p className="text-sm text-blue-800 dark:text-blue-200">
              <strong>{resources.length} resources</strong> will be imported. Review the list below and click Import to proceed.
            </p>
          </div>

          <div className="space-y-2">
            {resources.map((resource, index) => (
              <div
                key={index}
                className="p-3 bg-slate-50 dark:bg-slate-700 rounded-lg border border-slate-200 dark:border-slate-600"
              >
                <div className="flex items-center justify-between">
                  <div className="flex-1">
                    <div className="font-medium text-slate-800 dark:text-white">
                      {resource.name}
                    </div>
                    <div className="text-sm text-slate-500 dark:text-slate-400 flex gap-3 mt-1">
                      <span>Type: {resource.type || 'equipment'}</span>
                      <span>Status: {resource.status || 'available'}</span>
                    </div>
                    {resource.description && (
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                        {resource.description}
                      </div>
                    )}
                  </div>
                  <CheckCircle className="w-5 h-5 text-green-500 flex-shrink-0 ml-3" />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex gap-3 p-6 border-t border-slate-100 dark:border-slate-700">
          <button
            onClick={onClose}
            disabled={importing}
            className="flex-1 px-4 py-2 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-300 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={onImport}
            disabled={importing}
            className="flex-1 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {importing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Importing...
              </>
            ) : (
              <>
                <Upload className="w-4 h-4" />
                Import {resources.length} Resources
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

function StationDetailsModal({
  station,
  agency,
  resources,
  getAgencyColor,
  getAgencyIcon,
  getStatusColor,
  onClose
}: {
  station: Station;
  agency?: Agency;
  resources: Resource[];
  getAgencyColor: (shortName: string) => string;
  getAgencyIcon: (shortName: string) => JSX.Element;
  getStatusColor: (status: string) => string;
  onClose: () => void;
}) {
  const [members, setMembers] = useState<any[]>([]);
  const [activeAssignments, setActiveAssignments] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [assignmentError, setAssignmentError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const fetchData = async () => {
      try {
        setLoading(true);
        setAssignmentError(null);
        const [usersResult, assignmentsResult] = await Promise.allSettled([
          window.api.getUsers({ stationId: station.id }),
          window.api.getActiveStationAssignments(station.id)
        ]);

        if (usersResult.status === 'fulfilled') {
          setMembers((usersResult.value || []).filter((u: any) => u.station_id === station.id || u.role === 'Chief'));
        } else {
          console.error('Failed to load station users', usersResult.reason);
        }

        if (assignmentsResult.status === 'fulfilled') {
          setActiveAssignments(assignmentsResult.value || []);
        } else {
          console.error('Failed to load active assignments', assignmentsResult.reason);
          setAssignmentError('Live incident assignments could not be verified; status reflects profile directory.');
        }
      } catch (err) {
        console.error('Failed to load station details', err);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, [station.id, refreshKey]);

  // Derived stats
  const availableResources = resources.filter(r => r.status === 'available');
  const deployedResources = resources.filter(r => r.status === 'deployed');

  const busyMemberIds = deriveBusyMemberIds(activeAssignments, members);

    const availableMembers = members.filter(m => !busyMemberIds.has(m.id));
  const busyMembers = members.filter(m => busyMemberIds.has(m.id));

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl w-full max-w-4xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-6 border-b border-slate-100 dark:border-slate-700">
          <div className="flex items-center gap-4">
            <div className={`w-12 h-12 rounded-xl ${getAgencyColor(agency?.short_name || '')} flex items-center justify-center text-white`}>
              {getAgencyIcon(agency?.short_name || '')}
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-800 dark:text-white">{station.name}</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">{agency?.name}</p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg">
            <X className="w-5 h-5 text-slate-500" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {loading ? (
            <div className="flex justify-center p-12">
              <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
            </div>
          ) : (
            <>
              {assignmentError && (
                <div className="p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-lg text-amber-800 dark:text-amber-300 text-xs flex items-center justify-between gap-2" role="alert">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 flex-shrink-0" />
                    <span>{assignmentError}</span>
                  </div>
                  <button
                    onClick={() => setRefreshKey(k => k + 1)}
                    className="px-2.5 py-1 text-xs font-semibold bg-amber-200 dark:bg-amber-900/60 hover:bg-amber-300 dark:hover:bg-amber-800/80 text-amber-900 dark:text-amber-100 rounded-md transition-colors"
                  >
                    Retry Verification
                  </button>
                </div>
              )}
              {/* Quick Stats */}
              <div className="grid grid-cols-4 gap-4">
                <div className="bg-slate-50 dark:bg-slate-900 rounded-xl p-4 border border-slate-100 dark:border-slate-700">
                  <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400 text-sm mb-1">
                    <Users className="w-4 h-4" /> {assignmentError ? 'Officers (Unverified)' : 'Available Officers'}
                  </div>
                  <p className={`text-2xl font-bold ${assignmentError ? 'text-amber-600 dark:text-amber-400' : 'text-green-600 dark:text-green-400'}`}>{availableMembers.length}</p>
                </div>
                <div className="bg-slate-50 dark:bg-slate-900 rounded-xl p-4 border border-slate-100 dark:border-slate-700">
                  <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400 text-sm mb-1">
                    <Users className="w-4 h-4" /> Busy Officers
                  </div>
                  <p className="text-2xl font-bold text-orange-600 dark:text-orange-400">{busyMembers.length}</p>
                </div>
                <div className="bg-slate-50 dark:bg-slate-900 rounded-xl p-4 border border-slate-100 dark:border-slate-700">
                  <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400 text-sm mb-1">
                    <Truck className="w-4 h-4" /> Available Resources
                  </div>
                  <p className="text-2xl font-bold text-green-600 dark:text-green-400">{availableResources.length}</p>
                </div>
                <div className="bg-slate-50 dark:bg-slate-900 rounded-xl p-4 border border-slate-100 dark:border-slate-700">
                  <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400 text-sm mb-1">
                    <Truck className="w-4 h-4" /> Dispatched Resources
                  </div>
                  <p className="text-2xl font-bold text-orange-600 dark:text-orange-400">{deployedResources.length}</p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-6">
                {/* Members List */}
                <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-100 dark:border-slate-700 flex flex-col min-h-0">
                  <div className="p-4 border-b border-slate-100 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 relative">
                    <h3 className="font-bold text-slate-800 dark:text-white flex items-center gap-2">
                      <Users className="w-4 h-4" /> Station Members ({members.length})
                    </h3>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-700 max-h-[400px] overflow-y-auto">
                    {members.length === 0 ? (
                      <div className="p-4 text-center text-slate-500 text-sm">No members assigned to this station</div>
                    ) : (
                      members.map(member => (
                        <div key={member.id} className="p-4 flex items-center justify-between">
                          <div className="flex flex-col">
                            <span className="font-medium text-slate-800 dark:text-white">{member.display_name || member.email}</span>
                            <span className="text-xs text-slate-500 dark:text-slate-400">{member.role}</span>
                          </div>
                          <span className={`px-2 py-1 text-xs font-bold rounded-full ${
                            busyMemberIds.has(member.id)
                              ? 'bg-orange-100 text-orange-700 dark:bg-orange-900/30'
                              : assignmentError
                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                              : 'bg-green-100 text-green-700 dark:bg-green-900/30'
                          }`}>
                            {busyMemberIds.has(member.id) ? 'Busy' : assignmentError ? 'Unverified' : 'Available'}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* Resources List */}
                <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-100 dark:border-slate-700 flex flex-col min-h-0">
                  <div className="p-4 border-b border-slate-100 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 relative">
                    <h3 className="font-bold text-slate-800 dark:text-white flex items-center gap-2">
                      <Truck className="w-4 h-4" /> Station Resources ({resources.length})
                    </h3>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-700 max-h-[400px] overflow-y-auto">
                    {resources.length === 0 ? (
                      <div className="p-4 text-center text-slate-500 text-sm">No resources assigned to this station</div>
                    ) : (
                      resources.map(resource => (
                        <div key={resource.id} className="p-4 flex items-center justify-between">
                          <div className="flex flex-col">
                            <span className="font-medium text-slate-800 dark:text-white">{resource.name}</span>
                            <span className="text-xs text-slate-500 dark:text-slate-400 capitalize">{resource.type}</span>
                          </div>
                          <span className={`px-2 py-1 text-xs font-bold rounded-full capitalize ${getStatusColor(resource.status)}`}>
                            {resource.status}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default Agencies;
