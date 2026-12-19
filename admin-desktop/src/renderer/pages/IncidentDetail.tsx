import IncidentTeamChat from '../components/IncidentTeamChat';
import IncidentPriorityPanel from '../components/IncidentPriorityPanel';
import IncidentArrivalEta from '../components/IncidentArrivalEta';
import { readMediaTimestamp, ReportMediaTimestamp } from '../components/ReportMediaTimestamp';
import { readReportPhotoProvenance, ReportPhotoProvenance } from '../components/ReportPhotoProvenance';
import DeviceLocation from '../components/DeviceLocation';
import { normalizeAgency, isRegisteredAgency, registerAgencies } from '../utils/agencyPresentation';
import { formatAdminLabel } from '../utils/sessionScope';
import { hasNamedResponders, isInIncidentWorkQueue } from '../../shared/incidentAssignment';
import { BFP_ENGINE_NUMBERS, MIN_BFP_ENGINE_CREW, type BfpEngine, type BfpEngineNumber, type BfpEngineSelection } from '../../shared/bfpEngines';
import type { PnpPatrolTeam, PnpPatrolTeamSelection } from '../../shared/pnpPatrolTeams';
import { BfpEngineEditorModal, PnpPatrolTeamEditorModal } from '../components/BfpEngineTeams';
import BfpEngineSupportPicker from '../components/BfpEngineSupportPicker';
import { getIncidentStatus } from '../utils/incidentStatus';
import { normalizeAnalysisError, normalizeUpdateError } from '../utils/incidentWorkflowError';
import type { IncidentIntake } from '../../shared/incidentIntake';
import IncidentIntakePanel from "../components/IncidentIntakePanel";
import ResponseRequirementsPanel, { ResponseAssessmentSources } from "../components/ResponseRequirementsPanel";
import NonEmergencyReviewCard, { canFlagNonEmergency } from '../components/NonEmergencyReviewCard';
import { RefreshCw } from 'lucide-react';
import { type ResponseRequirements } from "../../shared/responseRequirements";
import { getAssessmentUrgency, formatAssessmentImpact, formatAssessmentText, formatAssessmentLabel } from '../../shared/assessmentPresentation';
import { useHistoryTab } from '../utils/useHistoryTab';
import { getFinalReportPermissions, isFinalReportReadyForApproval } from '../../shared/finalReportPermissions';
import { reportAttributionRows, reportFieldValue } from '../utils/finalReportDocument';
import {
  ArrowLeft,
  BrainCircuit,
  AlertTriangle,
  Loader2,
  Building2,
  Check,
  CheckCircle2,
  HelpCircle,
  ChevronDown,
  Clock,
  Edit3,
  FileText,
  History,
  Info,
  Image as ImageIcon,
  MapPin,
  MessageCircle,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  RefreshCcw,
  Send,
  Shield,
  ShieldCheck,
  Smartphone,
  User,
  UserCheck,
  Users,
  Truck,
  Unlock,
  X
} from 'lucide-react';
import { useEffect, useState, useCallback, useMemo, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { getSessionScope, isStationScoped } from '../utils/sessionScope';
import { exportFinalReportToPDF } from '../utils/exportUtils';
import { pdfExportErrorMessage } from '../../shared/pdfExport';
import { FinalReportModal } from '../components/FinalReportModal';
import { RouteMap } from '../components/RouteMap';
import { ContextHint } from '../components/ContextHint';
import JoinedAgencyDispatch from '../components/JoinedAgencyDispatch';
import IncidentConversation from '../components/IncidentConversation';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import { getAgencyPresentation } from '../utils/agencyPresentation';
import { getIncidentReference } from '../utils/incidentReference';

interface Incident {
  id: string;
  incident_reference?: string | null;
  reference_year?: number | null;
  reference_number?: number | null;
  agency_type: string;
  reporter_id?: string;
  reporter_name: string;
  reporter_age: number;
  reporter_phone?: string;
  reporter_location_address?: string;
  reporter_latitude?: number;
  reporter_longitude?: number;
  report_context?: {
    occurred_at_text?: string;
    reporter_device_captured_at?: string;
    reporter_device_accuracy?: string;
    capture_times_by_url?: Record<string, unknown>;
    media_sources_by_url?: Record<string, unknown>;
    gallery_upload_reason?: Record<string, unknown>;
  };
  report_media_receipt?: { received_at?: unknown; media_urls?: string[] } | null;
  description: string;
  status: string;
  latitude: number;
  longitude: number;
  location_address: string;
  media_urls: string | string[] | null;
  assigned_station_id?: number;
  assigned_officer_id?: string;
  assigned_officer_ids?: string[]; // Multiple officers
  assigned_resource_ids?: number[];
  created_at: string;
  updated_at: string;
  resolved_at?: string;
  updated_by?: string;
  casualties_category?: string;
  casualties_count?: number;
  // Joined from profiles table via reporter_id
  reporter?: {
    email?: string;
    phone_number?: string;
  };
}

interface StatusHistoryEntry {
  id: number;
  status: string;
  previous_status?: string | null;
  notes: string;
  changed_by: string;
  changed_at: string;
  profiles?: {
    display_name: string;
  };
}

interface AgencyStation {
  intake_enabled?: boolean;
  id: number;
  agency_id: number;
  name: string;
  latitude: number;
  longitude: number;
  address: string;
  contact_number: string;
  agencies: { name: string; short_name: string };
}

interface Officer {
  id: string;
  display_name: string;
  email: string;
  role: string;
  phone_number?: string;
  station_id?: number | null;
  agency_id?: number | null;
  status?: string;
}

interface AgencyResource {
  id: number;
  name: string;
  type: string;
  status: string;
  station_id: number;
}

interface AssignmentHistoryEntry {
  id: string;
  from_status?: string | null;
  to_status: string;
  reason: string;
  action?: string;
  previous_officer_ids: string[];
  new_officer_ids: string[];
  previous_resource_ids: number[];
  new_resource_ids: number[];
  agency_ids: number[];
  changed_by_label?: string | null;
  notes?: string | null;
  created_at: string;
  previous_station?: { id: number; name?: string } | null;
  new_station?: { id: number; name?: string } | null;
  previous_officers?: Array<{ id: string; display_name?: string; email?: string; role?: string }>;
  new_officers?: Array<{ id: string; display_name?: string; email?: string; role?: string }>;
  previous_resources?: Array<{ id: number; name?: string; type?: string }>;
  new_resources?: Array<{ id: number; name?: string; type?: string }>;
  agencies?: Array<{ id: number; name?: string; short_name?: string }>;
}

interface FinalReportData {
  summary: string;
  actionsTaken: string;
  outcome: string;
  recommendations?: string;
  // PNP specific
  caseNumber?: string;
  suspects?: string;
  evidence?: string;
  // BFP specific
  fireOrigin?: string;
  estimatedDamage?: string;
  casualties?: string;
  // MDRRMO specific
  affectedFamilies?: string;
  evacuees?: string;
  assistanceProvided?: string;
}

type BackupRequestStatus = 'pending' | 'acknowledged' | 'assigned' | 'resolved' | 'cancelled' | 'rejected';

interface BackupRequest {
  id: number;
  incident_id: string;
  requested_by: string;
  status: BackupRequestStatus;
  reason?: string | null;
  admin_notes?: string | null;
  request_details?: { display_type?: string; location?: string; coordinates?: string; requested_agency?: string; reason?: string } | null;
  created_at: string;
  updated_at?: string;
  acknowledged_at?: string | null;
  assigned_at?: string | null;
  resolved_at?: string | null;
  cancelled_at?: string | null;
  requester?: { display_name?: string; email?: string; role?: string };
  requested_agency?: { short_name?: string; name?: string };
  requested_station?: { name?: string };
  target_agency?: { short_name?: string; name?: string };
  target_station?: { name?: string };
  target_station_id?: number | null;
}

interface DispatchPlan {
  recommended_status?: string;
  recommended_agency?: string;
  recommended_station_id?: number;
  recommended_station_name?: string;
  recommended_resource_ids?: number[];
  recommended_officer_ids?: string[];
  resource_needs?: string[] | string;
  personnel_needs?: string[] | string;
  requires_human_review?: boolean;
  review_reasons?: string[] | string;
  confidence?: number;
}

interface TriageAssessment {
  emergency_state?: string | null;
  incident_type?: string | null;
  severity?: number | null;
  urgency?: 'U1' | 'U2' | 'U3' | 'U4' | null;
  evidence_confidence?: 'low' | 'medium' | 'high' | null;
  dispatch_priority?: number | null;
  evidence?: Record<string, unknown>;
  missing_facts?: string[];
  contradictions?: string[];
  triggered_rules?: string[];
  required_capabilities?: string[];
  rules_version?: string | null;
  related_reports?: RelatedReportEvidence[];
}

interface RelatedReportEvidence {
  reference: string;
  relationship_category: 'corroborating_report' | 'possible_duplicate' | 'potentially_unrelated_nearby_report';
  summary: string;
  incident_type?: string | null;
  status?: string | null;
  distance_meters?: number | null;
  minutes_apart: number;
  description_similarity: number;
  visual_similarity?: number | null;
  shared_landmarks?: string[];
  matching_signals?: string[];
  explanation: string;
}

// Agent K's full versioned assessment (Stage 7/8) served by
// GET /v1/admin/incidents/{id}/assessment. The admin projection is the
// dispatcher-facing source of truth; it is advisory, never an assignment.
interface AgentKPhotoFinding {
  media_id: string;
  order: number;
  accepted: boolean;
  analysis_unavailable?: boolean;
  grounded_description?: string | null;
  image_quality?: string | null;
  incident_signals?: Array<[string, number]>;
  headline?: string | null;
}

interface AgentKVerificationFlag {
  code: string;
  message: string;
  confidence?: 'low' | 'medium' | 'high' | null;
  evidence?: string[];
}

interface AgentKReasoningEntry {
  conclusion: string;
  evidence: string[];
  explanation: string;
}

interface AgentKAdminAssessment {
  analysis_unavailable?: boolean;
  response_requirements?: ResponseRequirements | null;
  version: number;
  is_current: boolean;
  created_at?: string | null;
  accepted?: boolean | null;
  overview?: string | null;
  likely_incident_type?: string | null;
  recommended_agency?: 'pnp' | 'bfp' | 'mdrrmo' | string | null;
  required_capabilities?: string[];
  alternative_interpretations?: string[];
  emergency_state?: string | null;
  severity?: number | null;
  urgency?: string | null;
  confidence?: string | null;
  people_potentially_affected?: string[];
  visible_hazards?: string[];
  supporting_context?: string[];
  contradictions?: string[];
  missing_information?: string[];
  questions_to_improve_confidence?: string[];
  recommended_admin_actions?: string[];
  responder_considerations?: string[];
  verification_flags?: AgentKVerificationFlag[];
  reasoning?: AgentKReasoningEntry[];
  photo_findings?: AgentKPhotoFinding[];
  related_reports?: Record<string, unknown>[];
  source?: string;
}

interface AgentKAssessmentRecord {
  assessment_version: number;
  created_at?: string | null;
  is_current: boolean;
}

interface AgentKAssessment {
  incident_id: string;
  assessments?: AgentKAssessmentRecord[];
  views?: {
    admin?: AgentKAdminAssessment;
    responder?: Record<string, unknown>;
    resident?: Record<string, unknown>;
  };
  related_reports?: Record<string, unknown>[];
  advisory_only?: boolean;
  source?: string;
}

const RELATED_REPORT_PRESENTATION = {
  corroborating_report: {
    label: 'Corroborating report',
    className: 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-200',
  },
  possible_duplicate: {
    label: 'Possible duplicate',
    className: 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200',
  },
  potentially_unrelated_nearby_report: {
    label: 'Potentially unrelated nearby report',
    className: 'border-slate-200 bg-slate-50 text-slate-800 dark:border-slate-700 dark:bg-slate-900/30 dark:text-slate-200',
  },
} as const;

interface AIRecommendation {
  recommendedStatus: string;
  recommendedAgency: string;
  recommendedStationId: number | null;
  recommendedStationLabel: string;
  recommendedResourceIds: number[];
  recommendedResourceNames: string[];
  recommendedOfficerIds: string[];
  recommendedOfficerNames: string[];
  resourceNeeds: string[];
  personnelNeeds: string[];
  requiresHumanReview: boolean;
  requiresResidentClarification: boolean;
  residentQuestion: string | null;
  reviewReasons: string[];
  confidence: number | null;
}

export const shouldAskResidentBeforeDispatch = (
  assessment: Pick<AgentKAdminAssessment, 'accepted' | 'emergency_state' | 'confidence' | 'missing_information' | 'questions_to_improve_confidence' | 'contradictions'> | null | undefined,
  triage: Pick<TriageAssessment, 'emergency_state' | 'evidence_confidence' | 'missing_facts' | 'contradictions'> | null | undefined,
  confidence: number | null,
): boolean => {
  const emergencyState = String(assessment?.emergency_state || triage?.emergency_state || '').trim().toLowerCase();
  const unresolvedEvidence = [
    ...(assessment?.missing_information || []),
    ...(assessment?.questions_to_improve_confidence || []),
    ...(assessment?.contradictions || []),
    ...(triage?.missing_facts || []),
    ...(triage?.contradictions || []),
  ].some((value) => String(value || '').trim().length > 0);
  const lowConfidence = confidence !== null && confidence < 0.75;
  return assessment?.accepted === false || emergencyState === 'unclear_evidence' || (lowConfidence && unresolvedEvidence);
};

const STATUS_OPTIONS = [
  { value: 'pending', label: 'Pending', color: 'bg-yellow-500' },
  { value: 'assigned', label: 'Station assigned', color: 'bg-blue-500' },
  { value: 'in_progress', label: 'In Progress', color: 'bg-orange-500' },
  { value: 'resolved', label: 'Resolved', color: 'bg-green-500' },
  { value: 'closed', label: 'Closed', color: 'bg-gray-500' },
  { value: 'rejected', label: 'Rejected', color: 'bg-red-500' },
  // The database keeps `ai_routing` for compatibility, but it is not a
  // progress spinner or an assignment decision. Agent K's advisory triage can
  // already be complete while the incident waits for dispatcher review.
  { value: 'ai_routing', label: 'Received / review', color: 'bg-sky-500' },
  { value: 'received', label: 'Received / review', color: 'bg-sky-500' },
  { value: 'responding', label: 'In Progress', color: 'bg-orange-500' },
  { value: 'cancelled', label: 'Cancelled', color: 'bg-gray-500' },
];

const STATUS_HINTS: Record<string, { title: string; description: string }> = {
  pending: {
    title: 'Awaiting an operational assignment',
    description: 'Review the report, then confirm the responsible agency and station. Assign the response team separately.',
  },
  assigned: {
    title: 'Station responsibility confirmed',
    description: 'The agency and station are assigned. Team assignment is recorded separately; a station assignment does not mean responders are on the way.',
  },
  in_progress: {
    title: 'Field response underway',
    description: 'Assigned responders are actively handling the incident. Keep officer, resource, and progress details current.',
  },
  resolved: {
    title: 'Operational response complete',
    description: 'The immediate incident has been handled. Complete and verify the final report before closing the record.',
  },
  closed: {
    title: 'Incident record finalized',
    description: 'Operational work and final reporting are complete. The record is locked unless the Admin reopens it.',
  },
  rejected: {
    title: 'Report rejected — no dispatch pending',
    description: 'No response is pending. Use Reopen for review to resume resident follow-up or routing.',
  },
  ai_routing: {
    title: 'Report received — review queue',
    description: 'The report and any Agent K advisory analysis are available for review. A dispatcher must still confirm the agency and operational assignment.',
  },
};

const VALID_STATUSES = new Set(['pending', 'assigned', 'in_progress', 'responding', 'resolved', 'closed', 'rejected', 'ai_routing']);
const VALID_AGENCIES = new Set(['pnp', 'bfp', 'mdrrmo']);
const AI_DISPATCH_MODE = String(import.meta.env.VITE_AI_DISPATCH_MODE || 'shadow').toLowerCase();
const SHOW_AI_DISPATCH_RECOMMENDATION = AI_DISPATCH_MODE !== 'off';

const toStringArray = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.map((item) => String(item || '').trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value.split(/[\n,;]+/).map((item) => item.trim()).filter(Boolean);
  }
  return [];
};

const parseRequestedCount = (values: string[], fallbackCount: number): number => {
  const joined = values.join(' ');
  const match = joined.match(/\b(\d{1,2})\b/);
  if (!match) return fallbackCount;
  const parsed = Number(match[1]);
  if (!Number.isFinite(parsed) || parsed < 1) return fallbackCount;
  return Math.min(parsed, 6);
};

const toAgencyKey = (value: unknown): string => {
  const key = String(value || '').trim().toLowerCase();
  if (VALID_AGENCIES.has(key) || isRegisteredAgency(key)) return key;
  if (/fire|bfp/.test(key)) return 'bfp';
  if (/police|traffic|pnp|law enforcement/.test(key)) return 'pnp';
  if (/disaster|medical|rescue|utility|mdrrmo|emergency management/.test(key)) return 'mdrrmo';
  return '';
};

const formatIncidentType = formatAssessmentLabel;

type AssignmentFormErrors = {
  status?: string;
  agency?: string;
  station?: string;
  officers?: string;
  leadOfficer?: string;
  resources?: string;
  notes?: string;
  form?: string;
};

type ResponseChangeMode = 'routing' | 'team' | 'status' | 'reject';
type ResponseChange = {
  mode: ResponseChangeMode; status: string; agency: string; stationId: number | null;
  officerIds: string[]; primaryOfficerId: string | null; resourceIds: number[];
  notes: string; expectedUpdatedAt: string;
  bfpEngine?: BfpEngineSelection;
  pnpPatrolTeam?: PnpPatrolTeamSelection;
};



const haversineKm = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
};

function IncidentDetail() {
  const scope = useMemo(() => getSessionScope(), []);
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [incident, setIncident] = useState<Incident | null>(null);
  const loadedIncident = useRef<Incident | null>(null);
  const incidentLoad = useRef(0);
  const assignmentLoad = useRef(0);
  const canRefreshAssignment = useRef(false);
  const reportPermissions = getFinalReportPermissions(scope, incident?.assigned_station_id);
  const [history, setHistory] = useState<StatusHistoryEntry[]>([]);
  const [historyError, setHistoryError] = useState('');
  const [assignmentHistoryError, setAssignmentHistoryError] = useState('');
  const [assignmentHistory, setAssignmentHistory] = useState<AssignmentHistoryEntry[]>([]);
  const [stations, setStations] = useState<AgencyStation[]>([]);
  const [assignableStations, setAssignableStations] = useState<AgencyStation[]>([]);
  const [officers, setOfficers] = useState<Officer[]>([]);
  const [resources, setResources] = useState<AgencyResource[]>([]);
  const [unitReports, setUnitReports] = useState<any[]>([]);
  const [finalReport, setFinalReport] = useState<any>(null);
  const [pdfExporting, setPdfExporting] = useState(false);
  const [pdfExportError, setPdfExportError] = useState<string | null>(null);
  const [pdfExportNotice, setPdfExportNotice] = useState<string | null>(null);
  useEffect(() => { setPdfExportError(null); setPdfExportNotice(null); }, [id]);
  const [draftReport, setDraftReport] = useState<any>(null);
  const draftReadyForApproval = isFinalReportReadyForApproval(draftReport);
  const draftStatusLabel = draftReadyForApproval
    ? (reportPermissions.canApprovePublish ? 'Ready to approve' : 'Awaiting Chief approval')
    : 'Working draft';
  const openDraftLabel = reportPermissions.canApprovePublish && draftReadyForApproval
    ? 'Open draft to approve'
    : !reportPermissions.canPrepareDraft
      ? 'View draft'
      : 'Open draft';
  const [loading, setLoading] = useState(true);
  const [aiReport, setAiReport] = useState<any>(null);
  const [triageAssessment, setTriageAssessment] = useState<TriageAssessment | null>(null);
  const [agentKAssessment, setAgentKAssessment] = useState<AgentKAssessment | null>(null);
  const [agentKAssessmentLoading, setAgentKAssessmentLoading] = useState(false);
  const [agentKAssessmentError, setAgentKAssessmentError] = useState('');
  const [residentConversation, setResidentConversation] = useState<any[]>([]);
  const [dispatchRecommendation, setDispatchRecommendation] = useState<any>(null);
  const persistedRecommendationKeys = useRef<Set<string>>(new Set());
  const [feedbackVerdict, setFeedbackVerdict] = useState<'accepted' | 'modified' | 'rejected' | 'not_applicable'>('accepted');
  const [feedbackReason, setFeedbackReason] = useState('');
  const [feedbackNotes, setFeedbackNotes] = useState('');
  const [feedbackSaved, setFeedbackSaved] = useState(false);
  const [savingFeedback, setSavingFeedback] = useState(false);
  const [refreshingDispatchRecommendation, setRefreshingDispatchRecommendation] = useState(false);
  const [appliedAIRecommendationKey, setAppliedAIRecommendationKey] = useState<string | null>(null);
  const [newStatus, setNewStatus] = useState('');
  const [notes, setNotes] = useState('');
  const [selectedStationId, setSelectedStationId] = useState<number | null>(null);
  const [selectedAgencyType, setSelectedAgencyType] = useState('');
  const [initialAgencyType, setInitialAgencyType] = useState('');
  const [stationAssignmentIntent, setStationAssignmentIntent] = useState<'keep' | 'auto' | 'explicit'>('auto');
  const [viewAgencyFilter, setViewAgencyFilter] = useState<string>('all');
  const primaryPlanAgency = selectedAgencyType || incident?.agency_type || '';
  const teamAgency: 'bfp' | 'pnp' | null = ['bfp', 'pnp'].includes(primaryPlanAgency.toLowerCase())
    ? primaryPlanAgency.toLowerCase() as 'bfp' | 'pnp' : null;
  const usesStationTeam = teamAgency !== null;
  // Station teams are held in the BFP engine shape for both agencies (PNP patrol teams map team_number -> engine_number).
  const teamUi = teamAgency === 'pnp'
    ? { unit: 'Patrol Team', unitLower: 'patrol team', article: 'a patrol team', selectLabel: 'Select patrol team', optionsLabel: 'PNP patrol team options', agencyLabel: 'PNP', teamsNoun: 'patrol teams', iconClass: 'text-blue-600 dark:text-blue-400' }
    : { unit: 'Engine', unitLower: 'engine', article: 'an engine', selectLabel: 'Select engine', optionsLabel: 'BFP engine options', agencyLabel: 'BFP', teamsNoun: 'engine teams', iconClass: 'text-red-600 dark:text-red-400' };
  const TeamIcon = teamAgency === 'pnp' ? Shield : Truck;
  const viewingSupportingAgency = viewAgencyFilter !== 'all' && viewAgencyFilter !== primaryPlanAgency.toLowerCase();
  const [selectedOfficerIds, setSelectedOfficerIds] = useState<string[]>([]);
  const [selectedPrimaryOfficerId, setSelectedPrimaryOfficerId] = useState<string | null>(null);
  const [selectedResourceIds, setSelectedResourceIds] = useState<number[]>([]);
  const [initialOfficerIds, setInitialOfficerIds] = useState<string[]>([]);
  const [initialPrimaryOfficerId, setInitialPrimaryOfficerId] = useState<string | null>(null);
  const [initialResourceIds, setInitialResourceIds] = useState<number[]>([]);
  const [initialStationId, setInitialStationId] = useState<number | null>(null);
  const [bfpEngines, setBfpEngines] = useState<BfpEngine[] | null>(null);
  const [bfpEnginesError, setBfpEnginesError] = useState(false);
  const [bfpEngineReload, setBfpEngineReload] = useState(0);
  const [selectedBfpEngine, setSelectedBfpEngine] = useState<BfpEngine | null>(null);
  const [editingBfpEngine, setEditingBfpEngine] = useState<BfpEngineNumber | null>(null);

  const isLocked = incident?.status === 'closed';
  const conversationReadOnly = ['closed', 'rejected', 'cancelled'].includes(incident?.status || '');
  const canReopenIncident = ['resolved', 'closed'].includes(incident?.status || '');
  const supportActionsLocked = ['resolved', 'closed', 'rejected', 'cancelled'].includes(incident?.status || '');
  const [otherIncidents, setOtherIncidents] = useState<any[]>([]);
  const [otherStationAssignments, setOtherStationAssignments] = useState<any[]>([]);
  const [officersError, setOfficersError] = useState('');
  const [hideBusy, setHideBusy] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [formErrors, setFormErrors] = useState<AssignmentFormErrors>({});
  const [updateSuccess, setUpdateSuccess] = useState(false);
  const [activeTab, setActiveTab] = useHistoryTab('overview', ['overview', 'reports', 'management', 'backups', 'conversation'] as const);
  const [conversationFocusRequest, setConversationFocusRequest] = useState(0);
  const [conversationDraft, setConversationDraft] = useState('');
  const [incidentError, setIncidentError] = useState<string | null>(null);
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);
  const [showChangeReview, setShowChangeReview] = useState(false);
  const [pendingResponseChange, setPendingResponseChange] = useState<ResponseChange | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [dismissedNonEmergencyAssessment, setDismissedNonEmergencyAssessment] = useState<string | null>(null);
  const [intakeReview, setIntakeReview] = useState<IncidentIntake | null | undefined>(undefined);
  const requiresDecisionNote = ['rejected', 'resolved'].includes(newStatus) && newStatus !== incident?.status;
  const [stationReconciliationError, setStationReconciliationError] = useState<string | null>(null);
  // Final Report Modal State (legacy - for closing incidents)
  const [showFinalReportModal, setShowFinalReportModal] = useState(false);
  const [finalReportData, setFinalReportData] = useState<FinalReportData>({
    summary: '',
    actionsTaken: '',
    outcome: '',
    recommendations: '',
  });
  const [savingFinalReport, setSavingFinalReport] = useState(false);

  // Enhanced Final Report Modal (with drafts support)
  const [showEnhancedReportModal, setShowEnhancedReportModal] = useState(false);

  // Administrative actions
  const [reopening, setReopening] = useState(false);
  const [showReopenConfirmModal, setShowReopenConfirmModal] = useState(false);

  // Media Upload State
  const [uploadingMedia, setUploadingMedia] = useState(false);

  // Draft media (from final_report_drafts.draft_details.media_urls)
  const [draftMediaUrls, setDraftMediaUrls] = useState<string[]>([]);

  // Routing state
  const [showRoute, setShowRoute] = useState(false);
  const [routeInfo, setRouteInfo] = useState<{ distance: number; duration: number } | null>(null);
  const [mapView, setMapView] = useState<'larger' | 'directions' | null>(null);

  // Multi-Agency Coordination State
  const [incidentAgencies, setIncidentAgencies] = useState<any[]>([]);
  const [availableAgencies, setAvailableAgencies] = useState<any[]>([]);
  const [showAddAgencyModal, setShowAddAgencyModal] = useState(false);
  const [selectedAgencyToAdd, setSelectedAgencyToAdd] = useState<number | null>(null);
  const [selectedAgencyRole, setSelectedAgencyRole] = useState<'supporting' | 'lead'>('supporting');
  const [addingAgency, setAddingAgency] = useState(false);
  const [backupRequests, setBackupRequests] = useState<BackupRequest[]>([]);
  const backupRequestLoad = useRef(0);
  const [backupResponseError, setBackupResponseError] = useState<{ requestId: number; message: string } | null>(null);
  const [stationAssignments, setStationAssignments] = useState<any[]>([]);
  const savedLeadAssignment = stationAssignments.find((team) =>
    team.incident_id === id && team.role === 'lead' && team.station_id === incident?.assigned_station_id);
  const assignedBfpEngine = savedLeadAssignment?.[initialAgencyType === 'pnp' ? 'pnp_team_number' : 'bfp_engine_number'];
  const [showAIRecommendationDetails, setShowAIRecommendationDetails] = useState(false);
  const [releasingTeamId, setReleasingTeamId] = useState<number | null>(null);
  const [releaseConfirmation, setReleaseConfirmation] = useState<{ assignmentId: number; revision: number; stationName: string } | null>(null);
  const [releaseError, setReleaseError] = useState('');
  const [backupStationSelection, setBackupStationSelection] = useState<Record<number, number>>({});
  const [backupOfficerSelection, setBackupOfficerSelection] = useState<Record<number, string[]>>({});
  const [backupResourceSelection, setBackupResourceSelection] = useState<Record<number, number[]>>({});
  const [updatingBackupRequestId, setUpdatingBackupRequestId] = useState<number | null>(null);
  const [selectedEvidenceIndex, setSelectedEvidenceIndex] = useState<number | null>(null);
  const [quickDetailsIncidentId, setQuickDetailsIncidentId] = useState<string | null>(null);
  const [failedVideoUrl, setFailedVideoUrl] = useState<string | null>(null);

  // Track which agencies are involved (primary + supporting)
  const [involvedAgencies, setInvolvedAgencies] = useState<string[]>([]);

  // Callback for when route is loaded from RouteMap component
  const handleRouteLoaded = useCallback((distance: number, duration: number) => {
    setRouteInfo({ distance, duration });
  }, []);

  const openPipelineLog = useCallback(() => {
    setActiveTab('overview');
    window.setTimeout(() => {
      const details = document.getElementById('agentk-assessment-details') as HTMLDetailsElement | null;
      if (details) details.open = true;
      (details || document.getElementById('agentk-advisory'))?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 0);
  }, [setActiveTab]);

  const aiRecommendation = useMemo<AIRecommendation | null>(() => {
    if (!incident) return null;

    const rawOutput = (aiReport?.raw_vlm_output && typeof aiReport.raw_vlm_output === 'object')
      ? aiReport.raw_vlm_output
      : {};
    const mainReport = (rawOutput?.grounded_report && typeof rawOutput.grounded_report === 'object')
      ? rawOutput.grounded_report
      : rawOutput;
    const dispatchPlan: DispatchPlan =
      (rawOutput?.dispatch_plan && typeof rawOutput.dispatch_plan === 'object')
        ? rawOutput.dispatch_plan
        : (mainReport?.dispatch_plan && typeof mainReport.dispatch_plan === 'object')
          ? mainReport.dispatch_plan
          : {};
    const agentKAdmin = agentKAssessment?.views?.admin;
    const compatibilitySource = String(
      aiReport?.model_metadata?.source || aiReport?.raw_vlm_output?.source || '',
    ).toLowerCase();
    // Agent K writes a narrow compatibility row immediately, while the full
    // contextual assessment can take tens of seconds. Never turn that thin row
    // into an operational recommendation before the authoritative v2 view is
    // available; otherwise a coarse classifier can be persisted as a dispatch
    // plan before Mimo resolves the evidence as unknown/unclear.
    if (!agentKAdmin && compatibilitySource === 'agent-k-v2') return null;
    // Rules suggest review priority and capabilities. They do not generate an
    // executable station/personnel/status plan; the dispatcher uses manual controls.
    if (agentKAdmin?.response_requirements) return null;
    const requestedStatus = String(dispatchPlan.recommended_status || '').trim().toLowerCase();
    const severity = Number(agentKAdmin?.severity ?? triageAssessment?.severity ?? aiReport?.severity ?? 1);
    const nonEmergency = ['normal_non_emergency', 'non_emergency'].includes(
      String(agentKAdmin?.emergency_state || triageAssessment?.emergency_state || '').toLowerCase(),
    );
    const rawConfidence = dispatchPlan.confidence ?? mainReport?.confidence ?? (
      null
    );
    const parsedConfidence = rawConfidence == null ? NaN : Number(rawConfidence);
    const normalizedConfidence = Number.isFinite(parsedConfidence)
      ? Math.max(0, Math.min(1, parsedConfidence > 1 ? parsedConfidence / 100 : parsedConfidence))
      : null;
    const recommendedAgency =
      toAgencyKey(agentKAdmin?.recommended_agency) ||
      toAgencyKey(dispatchPlan.recommended_agency) ||
      toAgencyKey(mainReport?.recommended_agency) ||
      '';
    const assessmentQuestions = toStringArray(agentKAdmin?.questions_to_improve_confidence);
    const missingInformation = toStringArray(agentKAdmin?.missing_information);
    const requiresResidentClarification = shouldAskResidentBeforeDispatch(
      agentKAdmin,
      triageAssessment,
      normalizedConfidence,
    );
    if (requiresResidentClarification) {
      const residentQuestion = assessmentQuestions[0] || (
        missingInformation[0]
          ? `Can you clarify ${missingInformation[0].replace(/_/g, ' ').toLowerCase()}?`
          : 'Can you share any additional details about what is happening and whether anyone is currently in danger?'
      );
      return {
        recommendedStatus: 'pending',
        recommendedAgency: '',
        recommendedStationId: null,
        recommendedStationLabel: 'Not until clarification',
        recommendedResourceIds: [],
        recommendedResourceNames: [],
        recommendedOfficerIds: [],
        recommendedOfficerNames: [],
        resourceNeeds: [],
        personnelNeeds: [],
        requiresHumanReview: true,
        requiresResidentClarification: true,
        residentQuestion,
        reviewReasons: ['Ask the resident for clarification before deciding the agency or response plan.'],
        confidence: normalizedConfidence,
      };
    }
    if (!recommendedAgency) return null;
    const agencyStations = stations.filter((station) =>
      station.agencies?.short_name?.toLowerCase() === recommendedAgency
    );

    let recommendedStation: AgencyStation | undefined;
    if (dispatchPlan.recommended_station_id) {
      recommendedStation = stations.find((station) => station.id === dispatchPlan.recommended_station_id);
    }

    if (!recommendedStation && dispatchPlan.recommended_station_name) {
      const stationName = dispatchPlan.recommended_station_name.toLowerCase();
      recommendedStation = agencyStations.find((station) =>
        station.name?.toLowerCase().includes(stationName)
      );
    }
    if (!recommendedStation && agencyStations.length > 0 && Number.isFinite(Number(incident.latitude)) && Number.isFinite(Number(incident.longitude))) {
      recommendedStation = [...agencyStations].sort((left, right) =>
        haversineKm(Number(incident.latitude), Number(incident.longitude), Number(left.latitude), Number(left.longitude)) -
        haversineKm(Number(incident.latitude), Number(incident.longitude), Number(right.latitude), Number(right.longitude))
      )[0];
    }

    const resourceNeeds = toStringArray(
      dispatchPlan.resource_needs ||
      mainReport?.resource_needs ||
      agentKAdmin?.responder_considerations,
    );
    const personnelNeeds = toStringArray(
      dispatchPlan.personnel_needs ||
      mainReport?.personnel_needs ||
      agentKAdmin?.recommended_admin_actions,
    );

    const resourcePool = recommendedStation
      ? resources.filter((resource) => resource.station_id === recommendedStation!.id)
      : resources;
    const preferredResourceIds = Array.isArray(dispatchPlan.recommended_resource_ids)
      ? dispatchPlan.recommended_resource_ids.map(Number).filter(Number.isFinite)
      : [];
    let recommendedResources = preferredResourceIds
      .map((resId) => resourcePool.find((resource) => resource.id === resId && resource.status === 'available'))
      .filter(Boolean) as AgencyResource[];
    if (recommendedResources.length === 0 && recommendedStation) {
      recommendedResources = resourcePool
        .filter((resource) => resource.status === 'available')
        .slice(0, parseRequestedCount(resourceNeeds, severity >= 4 ? 2 : 1));
    }

    const officerPool = recommendedStation
      ? officers.filter((officer) => officer.station_id === recommendedStation!.id)
      : officers.filter((officer) => {
        const officerStation = stations.find((station) => station.id === officer.station_id);
        return officerStation?.agencies?.short_name?.toLowerCase() === recommendedAgency;
      });
    const preferredOfficerIds = Array.isArray(dispatchPlan.recommended_officer_ids)
      ? dispatchPlan.recommended_officer_ids.map(String)
      : [];
    let recommendedOfficers = preferredOfficerIds
      .map((officerId) => officerPool.find((officer) => officer.id === officerId && officer.status === 'available'))
      .filter(Boolean) as Officer[];
    if (recommendedOfficers.length === 0 && recommendedStation) {
      recommendedOfficers = officerPool
        .filter((officer) => officer.status === 'available')
        .slice(0, parseRequestedCount(personnelNeeds, severity >= 4 ? 3 : 2));
    }

    const statusCandidate = VALID_STATUSES.has(requestedStatus)
      ? requestedStatus
      : severity >= 4 && !nonEmergency
        ? 'assigned'
        : 'pending';
    // A pending incident cannot carry an active station, personnel, or
    // resource plan. If the advisory contains one, make the proposed status
    // explicit so the dispatcher can review an assignment rather than a
    // contradictory pending update.
    const recommendedStatus = statusCandidate === 'pending' && (
      recommendedStation || recommendedResources.length > 0 || recommendedOfficers.length > 0
    ) ? 'assigned' : statusCandidate;

    const reviewReasons = toStringArray(dispatchPlan.review_reasons);
    reviewReasons.unshift('Dispatcher confirmation is required before assigning responders.');
    if (aiReport?.status === 'failed') {
      reviewReasons.push('AI analysis failed previously and needs human validation.');
    }
    if (severity >= 4) {
      reviewReasons.push('High-severity report: verify the evidence and response plan.');
    }
    if (!recommendedStation) {
      reviewReasons.push('No eligible station is configured for the suggested agency.');
    }
    if (recommendedResources.length === 0) {
      reviewReasons.push('No available resources were selected; choose them manually if needed.');
    }
    if (recommendedOfficers.length === 0) {
      reviewReasons.push('No available personnel were selected; choose them manually if needed.');
    }

    if (normalizedConfidence === null) {
      reviewReasons.push('Confidence is unavailable; verify the recommendation manually.');
    } else if (normalizedConfidence < 0.75) {
      reviewReasons.push('Confidence is low; verify the recommendation manually.');
    }

    return {
      recommendedStatus,
      recommendedAgency,
      recommendedStationId: recommendedStation?.id ?? null,
      recommendedStationLabel: recommendedStation
        ? `${recommendedStation.name} (${recommendedStation.agencies?.short_name?.toUpperCase()})`
        : 'No station recommendation',
      recommendedResourceIds: recommendedResources.map((resource) => resource.id),
      recommendedResourceNames: recommendedResources.map((resource) => resource.name),
      recommendedOfficerIds: recommendedOfficers.map((officer) => officer.id),
      recommendedOfficerNames: recommendedOfficers.map((officer) => officer.display_name || officer.email),
      resourceNeeds,
      personnelNeeds,
      requiresHumanReview: dispatchPlan.requires_human_review ?? reviewReasons.length > 0,
      requiresResidentClarification: false,
      residentQuestion: null,
      reviewReasons: Array.from(new Set(reviewReasons)),
      confidence: normalizedConfidence,
    };
  }, [agentKAssessment, aiReport, incident, stations, resources, officers, dispatchRecommendation, triageAssessment]);

  // Agent K's dispatcher-focused projection. Superseded versions are kept in
  // ``agentKAssessment.assessments`` so review history survives, while this
  // view renders the current reasoning, evidence, and recommendations.
  const agentKAssessmentViewsAdmin = useMemo<AgentKAdminAssessment | null>(
    () => agentKAssessment?.views?.admin || null,
    [agentKAssessment],
  );

  const openResidentConversation = useCallback(() => {
    setActiveTab('conversation');
    setConversationFocusRequest(request => request + 1);
  }, [setActiveTab]);

  const prepareAdvisoryQuestion = useCallback((question: string) => {
    setConversationDraft(current => current.includes(question) ? current : current.trim() ? `${current.trimEnd()}\n\n${question}` : question);
    openResidentConversation();
  }, [openResidentConversation]);

  useEffect(() => { setConversationDraft(''); }, [id, scope.userId]);

  const renderResidentReportHistory = () => {
    const messages = residentConversation.filter(message => ['dispatcher', 'resident', 'citizen'].includes(message.source));
    if (!messages.length) return <p className="text-sm text-slate-500 dark:text-slate-400">No follow-up updates recorded.</p>;
    const renderMessageText = (text: string) => text.split(/(https?:\/\/[^\s<>"']+)/gi).map((part, index) => {
      if (!/^https?:\/\//i.test(part)) return <span key={index}>{part}</span>;
      const url = part.replace(/[.,!?;:)\]]+$/g, '');
      const trailingPunctuation = part.slice(url.length);
      let isImage = false;
      try {
        const parsedUrl = new URL(url);
        isImage = /\.(?:avif|bmp|gif|jpe?g|png|webp)$/i.test(parsedUrl.pathname);
      } catch {
        // Leave malformed URLs as plain links; the browser will handle navigation.
      }
      return (
        <span key={index} className="block break-words">
          {isImage ? (
            <>
              <a href={url} target="_blank" rel="noreferrer" aria-label="Open resident attachment image">
                <img src={url} alt="Resident attachment preview" loading="lazy" className="mb-2 max-h-56 max-w-full rounded-lg border border-slate-200 object-contain dark:border-slate-700" />
              </a>
              <a href={url} target="_blank" rel="noreferrer" className="text-xs font-medium text-blue-700 underline dark:text-blue-300">Open full-size image</a>
            </>
          ) : (
            <a href={url} target="_blank" rel="noreferrer" className="break-all text-blue-700 underline dark:text-blue-300">{url}</a>
          )}{trailingPunctuation}
        </span>
      );
    });
    return <div className="max-h-80 space-y-2 overflow-y-auto overscroll-contain pr-1" aria-label="Resident clarification history">
      {messages.map(message => {
        const fromDispatcher = message.source === 'dispatcher';
        const tone = fromDispatcher ? 'border-blue-200 bg-blue-50/60 dark:border-blue-800 dark:bg-blue-900/20' : 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-800 dark:bg-emerald-900/20';
        return <div key={message.id} className={`rounded-lg border p-3 ${tone}`}>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-600 dark:text-slate-300">{fromDispatcher ? 'Dispatcher question' : 'Resident reply'}</span>
            {message.created_at && <time dateTime={message.created_at} className="text-slate-500 dark:text-slate-400">{new Date(message.created_at).toLocaleString()}</time>}
          </div>
          <div className="mt-1 whitespace-pre-wrap break-words text-sm leading-5 text-slate-800 dark:text-slate-100">{renderMessageText(message.update_text)}</div>
        </div>;
      })}
    </div>;
  };

  const aiRecommendationKey = useMemo(() => {
    if (!aiRecommendation || !incident?.id) return null;
    return [
      agentKAssessmentViewsAdmin?.version || aiReport?.id || aiReport?.updated_at || aiReport?.created_at || aiReport?.status || 'agent-k',
      incident?.id,
      aiRecommendation.recommendedStatus,
      aiRecommendation.requiresResidentClarification ? 'ask-resident' : 'dispatch-review',
      aiRecommendation.recommendedStationId ?? 'none',
      aiRecommendation.recommendedResourceIds.join(','),
      aiRecommendation.recommendedOfficerIds.join(','),
    ].join('|');
  }, [aiRecommendation, agentKAssessmentViewsAdmin?.version, aiReport, incident?.id]);

  useEffect(() => {
    setAppliedAIRecommendationKey(null);
  }, [aiRecommendationKey]);

  // Turn Agent K's model proposal plus the configured inventory resolution
  // into a durable, review-only recommendation. The model chooses the agency
  // family; this process only resolves the actual station/team records.
  useEffect(() => {
    const modelAgency = toAgencyKey(agentKAssessmentViewsAdmin?.recommended_agency);
    if (
      !id || loading || incident?.status === 'rejected' || !aiRecommendation || !aiRecommendationKey ||
      aiRecommendation.requiresResidentClarification ||
      dispatchRecommendation?.id || !modelAgency ||
      (!aiRecommendation.recommendedStationId && stations.length === 0) ||
      persistedRecommendationKeys.current.has(aiRecommendationKey)
    ) return;

    persistedRecommendationKeys.current.add(aiRecommendationKey);
    window.api.persistDerivedDispatchRecommendation({
      incidentId: id,
      recommendedAgency: modelAgency,
      recommendedStatus: aiRecommendation.recommendedStatus,
      stationId: aiRecommendation.recommendedStationId,
      stationName: aiRecommendation.recommendedStationLabel,
      resourceIds: aiRecommendation.recommendedResourceIds,
      officerIds: aiRecommendation.recommendedOfficerIds,
      requiredCapabilities: agentKAssessmentViewsAdmin?.required_capabilities || triageAssessment?.required_capabilities || [],
      reasonCodes: aiRecommendation.reviewReasons,
      confidence: aiRecommendation.confidence,
      emergencyState: agentKAssessmentViewsAdmin?.emergency_state || triageAssessment?.emergency_state,
      dispatchPriority: triageAssessment?.dispatch_priority ?? null,
      incidentType: agentKAssessmentViewsAdmin?.likely_incident_type || triageAssessment?.incident_type,
      assessmentOverview: agentKAssessmentViewsAdmin?.overview,
      assessmentReasoning: agentKAssessmentViewsAdmin?.reasoning || [],
      recommendedAdminActions: agentKAssessmentViewsAdmin?.recommended_admin_actions || [],
    }).then((recommendation) => {
      if (recommendation?.id) setDispatchRecommendation(recommendation);
    }).catch((error) => {
      // A missing recommendation table must not hide the advisory assessment.
      persistedRecommendationKeys.current.delete(aiRecommendationKey);
      console.warn('Agent K recommendation persistence unavailable:', error);
    });
  }, [
    id,
    loading,
    incident?.status,
    aiRecommendation,
    aiRecommendationKey,
    dispatchRecommendation?.id,
    stations.length,
    agentKAssessmentViewsAdmin,
    triageAssessment,
  ]);

  const applyAIRecommendation = useCallback(() => {
    if (!aiRecommendation || aiRecommendation.requiresResidentClarification || isLocked || incident?.status === 'rejected') return;

    const allowedStatuses = getAllowedStatuses();
    const suggestedStatus = allowedStatuses.includes('assigned') && aiRecommendation.recommendedStationId
      ? 'assigned' : incident?.status || 'pending';

    setNewStatus(suggestedStatus);
    setSelectedStationId(aiRecommendation.recommendedStationId);
    setSelectedAgencyType(toAgencyKey(aiRecommendation.recommendedAgency));
    setStationAssignmentIntent(aiRecommendation.recommendedStationId === null ? 'explicit' : 'explicit');
    // Agency/station suggestions do not select a response team for the dispatcher.
    if (aiRecommendation.recommendedStationId !== selectedStationId) {
      setSelectedOfficerIds([]); setSelectedPrimaryOfficerId(null); setSelectedResourceIds([]);
    }
    setNotes((prev) => {
      const marker = '[AI Recommendation Applied]';
      if (prev.includes(marker)) return prev;
       const next = `${marker} status=${suggestedStatus}, agency=${aiRecommendation.recommendedAgency}, station=${aiRecommendation.recommendedStationLabel}`;
      return prev ? `${prev.trim()}\n${next}` : next;
    });
    setAppliedAIRecommendationKey(aiRecommendationKey);
    setActiveTab('management');
  }, [aiRecommendation, aiRecommendationKey, incident?.status, isLocked, selectedStationId]);

  const renderAIRecommendationPanel = () => {
    if (incident?.status === 'rejected') {
      return (
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs leading-5 text-slate-700 dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-300" role="status">
          <strong className="font-semibold">This report was rejected.</strong> Agent K dispatch and resident-follow-up recommendations are inactive. Use Reopen for review to resume routing.
        </div>
      );
    }
    if (!aiRecommendation) return null;
    if (!SHOW_AI_DISPATCH_RECOMMENDATION) {
      return (
        <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-300">
          <Info size={14} className="shrink-0" aria-hidden="true" />
          <span><strong className="font-semibold text-slate-800 dark:text-slate-100">Independent dispatch mode.</strong> AI recommendations are hidden during evaluation.</span>
        </div>
      );
    }

    const historicalRecommendation = incident?.status === 'resolved' || incident?.status === 'closed';
    const recommendationDate = dispatchRecommendation?.created_at || aiReport?.created_at;
    if (aiRecommendation.requiresResidentClarification && !historicalRecommendation) {
      return (
        <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-4 dark:border-amber-700 dark:bg-amber-900/20">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-amber-900 dark:text-amber-200">AI follow-up recommendation</h3>
              <p className="mt-0.5 text-xs text-amber-800/80 dark:text-amber-200/80">Ask the resident for clarification before choosing an agency, station, or response resources.</p>
            </div>
            <span className="rounded-full border border-amber-200 bg-amber-100 px-2 py-1 text-[11px] font-medium text-amber-800 dark:border-amber-700 dark:bg-amber-900/40 dark:text-amber-300">Question resident</span>
          </div>
          <div className="mt-3 rounded-lg border border-amber-200 bg-white/70 p-3 text-sm dark:border-amber-800 dark:bg-slate-800/60">
            <p className="text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">Recommended next action</p>
            <p className="mt-1 font-semibold text-slate-900 dark:text-white">Ask the resident for more context</p>
            <p className="mt-2 text-xs leading-5 text-slate-600 dark:text-slate-300">{aiRecommendation.residentQuestion}</p>
          </div>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button type="button" onClick={openPipelineLog} className="min-h-10 rounded border border-amber-300 px-2.5 py-1 text-xs text-amber-800 hover:bg-amber-100 dark:border-amber-700 dark:text-amber-300 dark:hover:bg-amber-900/30">View Full Analysis</button>
            <button type="button" onClick={openResidentConversation} disabled={isLocked || !incident?.reporter_id} className="inline-flex min-h-10 items-center gap-2 rounded bg-amber-700 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-60"><Send size={14} /> Ask resident</button>
          </div>
        </div>
      );
    }

    const confidenceLow = aiRecommendation.confidence !== null && aiRecommendation.confidence < 0.75;
    const needsReview = aiRecommendation.requiresHumanReview || aiRecommendation.reviewReasons.length > 0 || confidenceLow;
    const confidenceBand = agentKAssessmentViewsAdmin?.confidence || triageAssessment?.evidence_confidence;
    const confidenceMessage = confidenceBand
      ? `AI confidence: ${confidenceBand}. Dispatcher verification required.`
      : 'AI confidence not assessed. Dispatcher verification required.';
    const readinessLabel = needsReview ? 'Dispatcher review required' : 'Ready for dispatcher review';
    const readinessClass = needsReview
      ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border-amber-200 dark:border-amber-700'
      : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 border-emerald-200 dark:border-emerald-700';
    const recommendationExpired = Boolean(
      dispatchRecommendation?.expires_at && new Date(dispatchRecommendation.expires_at).getTime() <= Date.now(),
    );
    const recommendationNeedsRefresh = !dispatchRecommendation?.id || recommendationExpired;
    const recommendationApplied = !recommendationNeedsRefresh && aiRecommendationKey !== null && appliedAIRecommendationKey === aiRecommendationKey;

    return (
      <div className="p-4 rounded-xl border border-blue-200 dark:border-blue-700 bg-blue-50/70 dark:bg-blue-900/20 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-blue-900 dark:text-blue-300">{historicalRecommendation ? 'Original AI recommendation' : 'AI dispatch recommendation'}</h3>
            <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">{historicalRecommendation ? 'Historical advice · Incident ' + incident?.status : `${aiRecommendation.recommendedAgency.toUpperCase()} · ${aiRecommendation.recommendedStationLabel}`}</p>
            {recommendationDate && <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">Recommended {formatDate(recommendationDate)}</p>}
          </div>
          <button type="button" aria-expanded={showAIRecommendationDetails} aria-controls="ai-recommendation-details"
            onClick={() => setShowAIRecommendationDetails(value => !value)}
            className="min-h-9 rounded-lg px-3 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-200 dark:hover:bg-blue-900/40">
            {showAIRecommendationDetails ? 'Hide details' : 'Show details'}
          </button>
        </div>
        <div id="ai-recommendation-details" hidden={!showAIRecommendationDetails} className="space-y-3">

        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-sm text-slate-700 dark:text-slate-300">{historicalRecommendation ? 'Saved for reference. This advice does not reflect the current response plan.' : 'Review this advice before applying it to the response plan.'}</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap justify-end">
            {!historicalRecommendation && <ContextHint
              title={needsReview ? 'Human confirmation required' : 'Recommendation ready to inspect'}
              description={needsReview
                ? 'One or more confidence, evidence, capacity, or assignment checks still need a dispatcher. No responders are dispatched automatically.'
                : 'The advisory plan has enough information for dispatcher review. It still does not assign responders until a dispatcher confirms it.'}
              ariaLabel={`Explain dispatch readiness: ${readinessLabel}`}
            >
              <span className={`px-2 py-1 text-[11px] font-medium rounded-full border ${readinessClass}`}>
                {readinessLabel}
              </span>
            </ContextHint>}
            <button
              onClick={openPipelineLog}
              className="min-h-10 px-2.5 py-1 text-xs rounded border border-blue-300 dark:border-blue-600 text-blue-700 dark:text-blue-300 hover:bg-blue-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:bg-blue-900/40"
            >
              View Full Analysis
            </button>
             {!historicalRecommendation && <button
               type="button"
               onClick={recommendationNeedsRefresh ? refreshDispatchRecommendation : applyAIRecommendation}
               disabled={isLocked || refreshingDispatchRecommendation || recommendationApplied}
               aria-disabled={recommendationApplied}
               className={`min-h-10 px-2.5 py-1 text-xs rounded border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60 ${recommendationApplied
                 ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300'
                 : needsReview
                 ? 'border-amber-300 bg-white text-amber-800 hover:bg-amber-50 dark:border-amber-700 dark:bg-slate-800 dark:text-amber-300 dark:hover:bg-amber-900/20'
                 : 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700'
                 }`}
             >
               {refreshingDispatchRecommendation
                 ? 'Refreshing dispatch plan...'
                 : recommendationNeedsRefresh
                   ? 'Refresh dispatch plan'
                   : recommendationApplied ? 'Recommendation staged for review' : 'Review dispatch plan'}
             </button>}
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
          <div>
            <p className="text-slate-500 dark:text-slate-400">Recommended Status</p>
            <p className="font-medium text-slate-900 dark:text-white">{aiRecommendation.recommendedStatus}</p>
          </div>
          <div>
            <p className="text-slate-500 dark:text-slate-400">Recommended Agency</p>
            <p className="font-medium text-slate-900 dark:text-white">{aiRecommendation.recommendedAgency.toUpperCase()}</p>
          </div>
          <div>
            <p className="text-slate-500 dark:text-slate-400">Recommended Station</p>
            <p className="font-medium text-slate-900 dark:text-white">{aiRecommendation.recommendedStationLabel}</p>
          </div>
          <div>
            <p className="text-slate-500 dark:text-slate-400">Confidence</p>
            <p className="font-medium text-slate-900 dark:text-white">
              {confidenceMessage}
            </p>
          </div>
        </div>
        {Array.isArray(dispatchRecommendation?.dispatch_candidates) && dispatchRecommendation.dispatch_candidates.length > 0 && (
          <div className="text-sm space-y-1">
            <p className="text-slate-500 dark:text-slate-400">Candidate stations</p>
            <div className="space-y-1">
              {dispatchRecommendation.dispatch_candidates.slice(0, 3).map((candidate: any) => (
                <div key={candidate.id} className="flex items-center justify-between rounded border border-blue-100 bg-white/70 px-2 py-1.5 text-xs dark:border-blue-800 dark:bg-slate-800/60">
                  <span>{stations.find(station => station.id === candidate.station_id)?.name || 'Station name unavailable'} · {candidate.distance_meters != null ? `${Math.round(Number(candidate.distance_meters))} m away` : 'Distance unavailable'}</span>
                  <span className="font-semibold">{candidate.eligible ? `Rank ${candidate.rank}` : 'Ineligible'}</span>
                </div>
              ))}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Candidates are advisory and require dispatcher selection and approval.</p>
          </div>
        )}
        {SHOW_AI_DISPATCH_RECOMMENDATION && (
          <details className="rounded border border-slate-200 bg-white/70 p-3 text-sm dark:border-slate-700 dark:bg-slate-800/60">
            <summary className="cursor-pointer font-semibold text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-slate-200">Reviewer feedback (optional)</summary>
            <p className="mt-2 text-slate-600 dark:text-slate-300">Was this recommendation useful?</p>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
              <select value={feedbackVerdict} onChange={(event) => setFeedbackVerdict(event.target.value as typeof feedbackVerdict)} className="rounded border border-slate-300 bg-white px-2 py-1.5 dark:border-slate-600 dark:bg-slate-800">
                <option value="accepted">Accepted</option><option value="modified">Modified</option><option value="rejected">Rejected</option><option value="not_applicable">Not applicable</option>
              </select>
              <select value={feedbackReason} onChange={(event) => setFeedbackReason(event.target.value)} className="rounded border border-slate-300 bg-white px-2 py-1.5 dark:border-slate-600 dark:bg-slate-800">
                <option value="">Reason code</option><option value="agency_wrong">Agency wrong</option><option value="severity_wrong">Severity wrong</option><option value="insufficient_evidence">Insufficient evidence</option><option value="capacity_changed">Capacity changed</option><option value="useful">Useful recommendation</option>
              </select>
              <button type="button" onClick={saveDispatchFeedback} disabled={savingFeedback} className="rounded bg-slate-700 px-3 py-1.5 font-semibold text-white disabled:opacity-60">{savingFeedback ? 'Saving…' : feedbackSaved ? 'Feedback saved' : 'Save feedback'}</button>
            </div>
            <textarea value={feedbackNotes} onChange={(event) => setFeedbackNotes(event.target.value)} placeholder="Optional reviewer note" className="mt-2 min-h-14 w-full rounded border border-slate-300 bg-white px-2 py-1.5 dark:border-slate-600 dark:bg-slate-800" />
          </details>
        )}
        <div className="text-sm space-y-1">
          <p className="text-slate-500 dark:text-slate-400">Recommended Resources</p>
          <p className="font-medium text-slate-900 dark:text-white">
            {aiRecommendation.recommendedResourceNames.length > 0
              ? aiRecommendation.recommendedResourceNames.join(', ')
              : 'No concrete resources selected'}
          </p>
          {aiRecommendation.resourceNeeds.length > 0 && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Resource needs: {aiRecommendation.resourceNeeds.join(' | ')}
            </p>
          )}
        </div>
        <div className="text-sm space-y-1">
          <p className="text-slate-500 dark:text-slate-400">Recommended Personnel</p>
          <p className="font-medium text-slate-900 dark:text-white">
            {aiRecommendation.recommendedOfficerNames.length > 0
              ? aiRecommendation.recommendedOfficerNames.join(', ')
              : 'No concrete personnel selected'}
          </p>
          {aiRecommendation.personnelNeeds.length > 0 && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Personnel needs: {aiRecommendation.personnelNeeds.join(' | ')}
            </p>
          )}
        </div>
        {!historicalRecommendation && aiRecommendation.requiresHumanReview && aiRecommendation.reviewReasons.length > 0 && (
          <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 rounded p-2">
            <p className="font-medium mb-1">Human review required:</p>
            <ul className="list-disc list-inside space-y-0.5">
              {aiRecommendation.reviewReasons.map((reason, idx) => (
                <li key={idx}>{reason}</li>
              ))}
            </ul>
          </div>
        )}
        </div>
      </div>
    );
  };

  useEffect(() => {
    if (id) {
      loadIncident();
      loadHistory();
      loadAssignmentHistory();
      loadUnitReports();
      loadFinalReport();
      loadDraft();
      loadIncidentAgencies();
      loadBackupRequests();
      loadIncidentStationAssignments();
      loadAiReport();
      loadTriageAssessment();
      loadAgentKAssessment();
      loadResidentConversation();
      loadDispatchRecommendation();
      loadOtherIncidents();
      window.api.getAgencies().then((data) => { registerAgencies(data || []); setAvailableAgencies(data || []); }).catch((error) => console.error('Failed to load agencies:', error));
    }
  }, [id]);

  useEffect(() => {
    if (activeTab !== 'management' || !['bfp', 'pnp'].includes(initialAgencyType) || !initialStationId) return;
    const stationId = initialStationId;
    const agency = initialAgencyType;
    let current = true;
    setBfpEngines(null);
    setBfpEnginesError(false);
    async function load() {
      try {
        const teams: BfpEngine[] = agency === 'pnp'
          ? (await window.api.getPnpPatrolTeams(stationId)).map((team) => ({
              station_id: team.station_id, engine_number: team.team_number, vehicle_id: team.vehicle_id,
              officer_ids: team.officer_ids, lead_officer_id: team.lead_officer_id, revision: team.revision,
            }))
          : await window.api.getBfpEngines(stationId);
        if (current) {
          setBfpEngines(teams);
          setSelectedBfpEngine((selected) => selected && teams.some((team) =>
            team.station_id === selected.station_id && team.engine_number === selected.engine_number &&
            team.revision === selected.revision) ? selected : null);
        }
      } catch {
        if (current) setBfpEnginesError(true);
      }
    }
    void load();
    return () => { current = false; };
  }, [activeTab, initialAgencyType, initialStationId, bfpEngineReload]);

  const loadOtherIncidents = async () => {
    try {
      const [resp, teams]: any = await Promise.all([window.api.getIncidents({ limit: 200 }), window.api.getActiveStationAssignments()]);
      setOtherStationAssignments(teams || []);
      const data = Array.isArray(resp) ? resp : (resp?.data ?? []);
      setOtherIncidents(data);
    } catch (err) {
      console.error('Failed to load other incidents:', err);
    }
  };

  const loadBackupRequests = useCallback(async () => {
    if (!id) return;
    const request = ++backupRequestLoad.current;
    try {
      const data = await window.api.getBackupRequestsByIncident(id);
      if (request === backupRequestLoad.current) setBackupRequests(data || []);
    } catch (error) {
      console.error('Failed to load backup requests:', error);
    }
  }, [id]);

  useEffect(() => {
    if (activeTab !== 'backups' || supportActionsLocked) return;
    void loadBackupRequests();
    const unsubscribe = window.api.onNewNotification?.(loadBackupRequests);
    const timer = window.setInterval(loadBackupRequests, 15_000);
    return () => { unsubscribe?.(); window.clearInterval(timer); };
  }, [activeTab, loadBackupRequests, supportActionsLocked]);

  const loadIncidentStationAssignments = async (background = false) => {
    const request = ++assignmentLoad.current;
    try {
      const data = await window.api.getIncidentStationAssignments(id!);
      if (request === assignmentLoad.current) {
        const assignments = data || [];
        setStationAssignments(previous => background && JSON.stringify(previous) === JSON.stringify(assignments) ? previous : assignments);
      }
    } catch (error) {
      console.error('Failed to load station assignments:', error);
    }
  };

  // Load stations and officers after incident is loaded
  useEffect(() => {
    if (incident?.id) {
      loadStations();
    }
    if (incident?.agency_type || selectedAgencyType) {
      // Load officers and resources from all involved agencies
      const agencies = [selectedAgencyType || incident?.agency_type].filter((value): value is string => Boolean(value));
      const supportingAgencies = incidentAgencies
        .filter(ia => ia.acknowledged_at)
        .map(ia => ia.agencies?.short_name?.toLowerCase())
        .filter(Boolean) as string[];
      const assignmentAgencies = stationAssignments
        .filter(assignment => ['pending', 'accepted', 'assigned', 'in_progress'].includes(assignment.status))
        .map(assignment => stations.find(station => station.id === assignment.station_id)?.agencies?.short_name?.toLowerCase())
        .filter(Boolean) as string[];
      const requestedSupportAgencies = backupRequests
        .filter(request => request.target_station_id)
        .map(request => stations.find(station => station.id === request.target_station_id)?.agencies?.short_name?.toLowerCase())
        .filter(Boolean) as string[];
      const allAgencies = [...new Set([...agencies, ...supportingAgencies, ...assignmentAgencies, ...requestedSupportAgencies])];
      setInvolvedAgencies(allAgencies);

      // Load officers from all agencies
      allAgencies.forEach(agency => loadOfficers(agency));
      loadResources();
    }
  }, [incident?.id, incident?.latitude, incident?.longitude, incident?.agency_type, incidentAgencies, selectedAgencyType, stationAssignments, backupRequests]);

  useEffect(() => {
    // Agency preview uses that agency's roster, even while its invitation awaits acceptance.
    if (viewingSupportingAgency) void loadOfficers(viewAgencyFilter);
  }, [viewAgencyFilter, viewingSupportingAgency, stations]);

  useEffect(() => {
    if (!stations.length) return;
    const receivingAgencies = backupRequests
      .filter(request => request.target_station_id)
      .map(request => stations.find(station => station.id === request.target_station_id)?.agencies?.short_name?.toLowerCase())
      .filter(Boolean) as string[];
    const assignedAgencies = stationAssignments
      .filter(assignment => ['pending', 'accepted', 'assigned', 'in_progress'].includes(assignment.status))
      .map(assignment => stations.find(station => station.id === assignment.station_id)?.agencies?.short_name?.toLowerCase())
      .filter(Boolean) as string[];
    [...new Set([...receivingAgencies, ...assignedAgencies])].forEach(agency => loadOfficers(agency));
  }, [backupRequests, stationAssignments, stations]);

  const loadIncident = async (background = false) => {
    const request = ++incidentLoad.current;
    try {
      if (!background) setIncidentError(null);
      const data = await window.api.getIncident(id!);
      if (request !== incidentLoad.current || (background && !canRefreshAssignment.current)) return;
      if (background && JSON.stringify(data) === JSON.stringify(loadedIncident.current)) return;
      loadedIncident.current = data;
      console.log('[IncidentDetail] Loaded incident:', data);
      console.log('[IncidentDetail] Location coords:', data?.latitude, data?.longitude);
      setIncident(data);
      const canonicalAgency = normalizeAgency(data?.agency_type);
      const loadedAgency = canonicalAgency === 'awaiting' ? '' : canonicalAgency;
      setSelectedAgencyType(loadedAgency);
      setInitialAgencyType(loadedAgency);
      setNewStatus(data?.status || '');
      setSelectedStationId(data?.assigned_station_id);
      setSelectedBfpEngine(null);
      setStationAssignmentIntent(data?.assigned_station_id ? 'keep' : 'auto');
      setInitialStationId(data?.assigned_station_id);

      const officerIds = data?.assigned_officer_ids?.length
        ? data.assigned_officer_ids
        : data?.assigned_officer_id ? [data.assigned_officer_id] : [];

      setSelectedOfficerIds(officerIds);
      setInitialOfficerIds(officerIds);
      const primaryOfficerId = data?.assigned_officer_id || officerIds[0] || null;
      setSelectedPrimaryOfficerId(primaryOfficerId);
      setInitialPrimaryOfficerId(primaryOfficerId);

      const resourceIds = data?.assigned_resource_ids || [];
      setSelectedResourceIds(resourceIds);
      setInitialResourceIds(resourceIds);
    } catch (error) {
      if (background || request !== incidentLoad.current) return;
      console.error('Failed to load incident:', error);
      setIncidentError('Incident details could not be refreshed. The information shown may be stale.');
    } finally {
      if (!background && request === incidentLoad.current) setLoading(false);
    }
  };

  const loadAiReport = async () => {
    try {
      const report = await window.api.getIncidentAIReport(id!);
      setAiReport(report);
    } catch (error) {
      console.error('Failed to load AI report:', error);
    }
  };

  const loadHistory = async () => {
    try {
      const data = await window.api.getAuditLog(id!);
      setHistoryError('');
      setHistory(data);
    } catch (error) {
      console.error('Failed to load history:', error);
      setHistoryError('Status history could not be loaded. Refresh to try again.');
    }
  };

  const loadAssignmentHistory = async () => {
    try {
      const data = await window.api.getIncidentAssignmentHistory(id!);
      setAssignmentHistory(data || []);
      setAssignmentHistoryError('');
    } catch (error) {
      console.error('Failed to load assignment history:', error);
      setAssignmentHistoryError('Assignment history could not be loaded. Refresh to try again.');
    }
  };

  const loadUnitReports = async () => {
    try {
      const data = await window.api.getUnitReportsByIncident(id!);
      setUnitReports(data);
    } catch (error) {
      console.error('Failed to load unit reports:', error);
    }
  };

  const loadFinalReport = async () => {
    try {
      const data = await window.api.getFinalReport(id!);
      setFinalReport(data);
    } catch (error) {
      console.error('Failed to load final report:', error);
    }
  };

  const loadDraft = async () => {
    try {
      const draft = await window.api.getFinalReportDraft(id!);
      setDraftReport(draft);
      if (draft?.draft_details?.media_urls) {
        const urls = draft.draft_details.media_urls;
        if (Array.isArray(urls)) {
          setDraftMediaUrls(urls.filter((u: any): u is string => typeof u === 'string'));
        } else if (typeof urls === 'string') {
          // Handle JSON string or single URL
          try {
            const parsed = JSON.parse(urls);
            if (Array.isArray(parsed)) {
              setDraftMediaUrls(parsed.filter((u: any): u is string => typeof u === 'string'));
            }
          } catch {
            if (urls.trim()) setDraftMediaUrls([urls.trim()]);
          }
        }
      } else {
        setDraftMediaUrls([]);
      }
    } catch (error) {
      console.error('Failed to load draft:', error);
      setDraftMediaUrls([]);
      setDraftReport(null);
    }
  };

  const loadIncidentAgencies = async () => {
    try {
      const data = await window.api.getIncidentAgencies(id!);
      setIncidentAgencies(data);
    } catch (error) {
      console.error('Failed to load incident agencies:', error);
    }
  };

  const loadAvailableAgencies = async () => {
    try {
      const data = await window.api.getAvailableAgencies(id!);
      setAvailableAgencies(data);
    } catch (error) {
      console.error('Failed to load available agencies:', error);
    }
  };

  const handleAddAgency = async () => {
    if (!selectedAgencyToAdd) return;

    setAddingAgency(true);
    try {
      await window.api.addIncidentAgency({
        incidentId: id!,
        agencyId: selectedAgencyToAdd,
        role: selectedAgencyRole
      });
      await loadIncidentAgencies();
      setShowAddAgencyModal(false);
      setSelectedAgencyToAdd(null);
      setSelectedAgencyRole('supporting');
    } catch (error: any) {
      console.error('Failed to add agency:', error);
      alert(error.message || 'Failed to add agency');
    } finally {
      setAddingAgency(false);
    }
  };

  const handleRemoveAgency = async (agencyRecordId: number) => {
    if (!confirm('Remove this supporting agency and release its active officers and resources? Submitted reports and history will be kept.')) return;

    try {
      await window.api.removeIncidentAgency(agencyRecordId);
      await Promise.all([loadIncidentAgencies(), loadIncidentStationAssignments(), loadBackupRequests(), loadAssignmentHistory(), loadIncident()]);
    } catch (error: any) {
      console.error('Failed to remove agency:', error);
      alert(error.message || 'Failed to remove agency');
    }
  };

  const handleReleaseSupportingTeam = async (assignment: any) => {
    const station = stations.find(item => item.id === assignment.station_id);
    if (!confirm(`Remove the supporting team at ${station?.name || `Station #${assignment.station_id}`}? Its officers and resources will be released. Submitted reports and history will be kept.`)) return;
    setReleasingTeamId(assignment.id);
    try {
      await window.api.releaseSupportingStationTeam({ assignmentId: assignment.id,
        expectedRevision: assignment.revision, actorId: scope.userId });
      await Promise.all([loadIncidentStationAssignments(), loadBackupRequests(), loadAssignmentHistory(), loadIncident()]);
    } catch (error: any) {
      alert((error.message || 'Could not remove supporting team').replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, ''));
    } finally { setReleasingTeamId(null); }
  };

  const handleOperationalRelease = (assignment: any) => {
    const station = stations.find(item => item.id === assignment.station_id);
    setReleaseError('');
    setReleaseConfirmation({ assignmentId: assignment.id, revision: assignment.revision, stationName: station?.name || `Station #${assignment.station_id}` });
  };

  const confirmOperationalRelease = async () => {
    if (!releaseConfirmation || releasingTeamId !== null) return;
    const target = releaseConfirmation;
    setReleasingTeamId(target.assignmentId);
    setReleaseError('');
    let committed = false;
    try {
      await window.api.releaseStationOperationalTeam({ assignmentId: target.assignmentId,
        expectedRevision: target.revision, actorId: scope.userId });
      committed = true;
      setReleaseConfirmation(null);
      setFormErrors({});
      setUpdateError(null);
      await Promise.all([loadIncidentStationAssignments(), loadAssignmentHistory(), loadHistory(), loadIncident(), loadResources(), ...(selectedAgencyType ? [loadOfficers(selectedAgencyType)] : [])]);
      setOtherStationAssignments(await window.api.getActiveStationAssignments());
    } catch (error: any) {
      if (committed) setIncidentError('The team was released, but availability could not refresh. Refresh this incident.');
      else setReleaseError((error.message || 'Could not release station team').replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, ''));
    } finally { setReleasingTeamId(null); }
  };

  const renderOperationalTeams = () => <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800" aria-labelledby="operational-teams-title">
    <h2 id="operational-teams-title" className="font-semibold text-slate-900 dark:text-white">Team availability</h2>
    {!supportActionsLocked && <p className="mt-1 text-sm leading-6 text-slate-600 dark:text-slate-300">Release a team when its field work is done. You can publish the final report later, or publish now to release any remaining teams and close the incident.</p>}
    <div className="mt-3 space-y-3">
      {stationAssignments.length === 0 && <p className="text-sm text-slate-500">No station teams recorded.</p>}
      {stationAssignments.map(team => {
        const released = Boolean(team.operational_released_at) || team.status === 'released';
        const officerCount = team.assigned_officer_ids?.length || 0;
        const resourceCount = team.assigned_resource_ids?.length || 0;
        const hasAssignment = officerCount > 0 || resourceCount > 0;
        const canRelease = !supportActionsLocked && hasAssignment && (scope.role === 'Admin' || (
          ['Chief', 'Desk Officer'].includes(scope.role || '') &&
          (scope.stationId ? scope.stationId === team.station_id : scope.agencyId === team.agency_id)));
        return <div key={team.id} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
          <p className="text-sm font-semibold text-slate-900 dark:text-white">{stations.find(station => station.id === team.station_id)?.name || `Station #${team.station_id}`}</p>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
            {team.role === 'lead' ? 'Primary' : 'Supporting'}
            {team.bfp_engine_number ? ` · Engine ${team.bfp_engine_number}` : team.pnp_team_number ? ` · Patrol Team ${team.pnp_team_number}` : ''}
            {` · ${officerCount} ${officerCount === 1 ? 'officer' : 'officers'} · ${resourceCount} ${resourceCount === 1 ? 'resource' : 'resources'}`}
          </p>
          <p className={`mt-2 text-xs font-semibold ${released ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-700 dark:text-slate-300'}`}>{released ? 'Released' : supportActionsLocked ? 'Response ended' : hasAssignment ? 'Assigned to this incident' : 'Awaiting team assignment'}</p>
          <p className="mt-1 text-xs text-slate-500">{team.completed_officer_ids?.length || 0} responder reports submitted</p>
          {!released && canRelease && <button type="button" onClick={() => void handleOperationalRelease(team)} disabled={releasingTeamId !== null} className="mt-3 min-h-10 w-full rounded-lg border border-blue-200 px-3 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50 dark:border-blue-800 dark:text-blue-300 dark:hover:bg-blue-900/20">{releasingTeamId === team.id ? 'Releasing…' : 'Release team'}</button>}
        </div>;
      })}
    </div>
  </section>;

  const handleAcknowledgeAgency = async (agencyRecordId: number) => {
    try {
      await window.api.acknowledgeIncidentAgency(agencyRecordId);
      await loadIncidentAgencies();
    } catch (error: any) {
      console.error('Failed to acknowledge:', error);
    }
  };

  const handleBackupRequestResponse = async (requestId: number, decision: 'accepted' | 'rejected' | 'routed') => {
    setUpdatingBackupRequestId(requestId);
    setBackupResponseError(null);
    try {
      const scope = getSessionScope();
      const routedStationId = backupRequests.find(request => request.id === requestId)?.target_station_id;
      const targetStationId = decision !== 'rejected'
        ? decision === 'accepted'
          ? routedStationId || backupStationSelection[requestId]
          : backupStationSelection[requestId]
        : null;
      if (decision !== 'rejected' && !targetStationId) {
        throw new Error('Select a receiving station before routing or accepting this request.');
      }
      await window.api.respondToBackupRequest({
        id: requestId,
        decision,
        targetStationId,
        handledById: scope.userId || undefined,
      });
      await Promise.all([loadBackupRequests(), loadIncidentStationAssignments()]);
      window.dispatchEvent(new Event('backup-requests-changed'));
    } catch (error: any) {
      console.error('Failed to respond to backup request:', error);
      const message = /dispatcher for the receiving station is required/i.test(error?.message || '')
        ? 'Ask a Chief or Desk Officer from the receiving station to accept this request.'
        : /routed station|no longer awaiting acceptance/i.test(error?.message || '')
          ? 'This request has changed. Review the current receiving station and status.'
          : normalizeUpdateError(error);
      setBackupResponseError({ requestId, message });
      void loadBackupRequests();
    } finally {
      setUpdatingBackupRequestId(null);
    }
  };

  const handleDispatchBackupRequest = async (request: BackupRequest) => {
    const stationId = request.target_station_id || backupStationSelection[request.id];
    const officerIds = backupOfficerSelection[request.id] || [];
    if (!stationId || officerIds.length === 0) {
      alert('Select a receiving station and at least one responder before dispatching support.');
      return;
    }
    setUpdatingBackupRequestId(request.id);
    try {
      const scope = getSessionScope();
      await window.api.dispatchBackupRequest({
        id: request.id,
        stationId,
        officerIds,
        resourceIds: backupResourceSelection[request.id] || [],
        handledById: scope.userId || undefined,
      });
      await Promise.all([loadBackupRequests(), loadIncidentStationAssignments()]);
    } catch (error: any) {
      console.error('Failed to dispatch supporting team:', error);
      alert(error.message || 'Failed to dispatch supporting team');
    } finally {
      setUpdatingBackupRequestId(null);
    }
  };

  const loadStations = async () => {
    try {
      // First try database stations
      const configuredStations = await window.api.getAgencyStations();
      setAssignableStations(configuredStations || []);
      let data = configuredStations;

      // If no stations in DB, fetch from OpenStreetMap
      if (!data?.length && incident?.latitude && incident?.longitude) {
        console.log('[IncidentDetail] No stations in DB, fetching from OSM...');
        data = await window.api.getNearbyServices({
          latitude: Number(incident.latitude),
          longitude: Number(incident.longitude),
          radius: 15000 // 15km radius
        });
      }

      setStations(data);
    } catch (error) {
      console.error('Failed to load stations:', error);
    }
  };

  const loadOfficers = async (agencyType: string) => {
    try {
      const scope = getSessionScope();
      let data = await window.api.getOfficersByAgency(agencyType);
      setOfficersError('');

      // DEBUG: Log all officers returned from API
      console.log('[IncidentDetail] Officers loaded for agency:', agencyType);
      console.log('[IncidentDetail] Total officers from API:', data?.length || 0);

      // Filter based on scope if needed
      let filtered = data || [];
      if (isStationScoped(scope) && scope.stationId) {
        filtered = filtered.filter((officer: Officer) => !officer.station_id || officer.station_id === scope.stationId);
        console.log('[IncidentDetail] Filtered to station', scope.stationId, ':', filtered.length, 'officers');
      }

      console.log('[IncidentDetail] Final officers list for', agencyType, ':', filtered.length, 'officers');

      // Accumulate officers from all agencies instead of replacing
      setOfficers(prev => {
        // Remove officers from this agency first to avoid duplicates
        const withoutThisAgency = prev.filter(o => {
          const officerAgency = stations.find(s => s.id === o.station_id)?.agencies?.short_name?.toLowerCase();
          return officerAgency !== agencyType.toLowerCase();
        });
        // Combine and deduplicate by officer ID
        const combined = [...withoutThisAgency, ...filtered];
        const uniqueOfficers = Array.from(
          new Map(combined.map(officer => [officer.id, officer])).values()
        );
        return uniqueOfficers;
      });
    } catch (error) {
      console.error('Failed to load officers:', error);
      setOfficersError('Could not load station responders. Refresh or reconnect; this does not mean the station has no responders.');
    }
  };

  const loadResources = async () => {
    try {
      const data = await window.api.getResources?.() || [];
      setResources(data);
    } catch (error) {
      console.error('Failed to load resources:', error);
    }
  };

  const handleReopenIncident = async () => {
    if (!id || !canReopenIncident) return;

    const scope = getSessionScope();
    if (scope.role !== 'Admin') {
      alert('Only the Admin can re-open incidents.');
      return;
    }

    setShowReopenConfirmModal(true);
  };

  const confirmReopenIncident = async () => {
    if (!id || !canReopenIncident) return;

    const scope = getSessionScope();
    setReopening(true);
    setShowReopenConfirmModal(false);
    try {
      const result = await window.api.reopenIncident({
        id,
        updatedBy: scope.displayName || 'Admin',
        updatedById: scope.userId,
        notes: 'Incident explicitly re-opened by Admin.'
      });

      // Refresh data
      await Promise.all([
        loadIncident(),
        loadHistory(),
        loadAssignmentHistory()
      ]);

      const restoredOfficerIds = result?.restoredOfficerIds || [];
      const restoredResourceIds = result?.restoredResourceIds || [];
      const unavailableOfficerIds = result?.unavailableOfficerIds || [];
      const unavailableResourceIds = result?.unavailableResourceIds || [];

      if (unavailableOfficerIds.length > 0 || unavailableResourceIds.length > 0) {
        const unavailableNames = [
          ...unavailableOfficerIds.map(officerId => {
            const officer = officers.find(o => o.id === officerId);
            return officer?.display_name || officer?.email || officerId;
          }),
          ...unavailableResourceIds.map(resourceId => {
            const resource = resources.find(r => r.id === resourceId);
            return resource?.name || `Resource #${resourceId}`;
          })
        ];
        alert(
          `Incident has been re-opened. Previously assigned [${unavailableNames.join(', ')}] ` +
          `are no longer available and were not restored — please reassign.`
        );
      } else if (restoredOfficerIds.length > 0 || restoredResourceIds.length > 0) {
        const restoredNames = [
          ...restoredOfficerIds.map(officerId => {
            const officer = officers.find(o => o.id === officerId);
            return officer?.display_name || officer?.email || officerId;
          }),
          ...restoredResourceIds.map(resourceId => {
            const resource = resources.find(r => r.id === resourceId);
            return resource?.name || `Resource #${resourceId}`;
          })
        ];
        alert(`Incident has been re-opened. Previously assigned [${restoredNames.join(', ')}] were restored.`);
      } else {
        alert('Incident has been re-opened.');
      }
    } catch (error: any) {
      console.error('Failed to re-open incident:', error);
      alert(error.message || 'Failed to re-open incident. Please try again.');
    } finally {
      setReopening(false);
    }
  };

  const handleUpdateStatus = async (mode: ResponseChangeMode = 'team', requestedStatus?: string, rejectionNotes?: string) => {
    if (!incident) return;
    const errors: AssignmentFormErrors = {};
    const draftStationId = stationAssignmentIntent === 'keep'
      ? incident?.assigned_station_id ?? selectedStationId
      : selectedStationId;
    const routingOnly = mode === 'routing';
    const savedPlan = mode === 'status' || mode === 'reject';
    const sameStation = draftStationId === initialStationId;
    const change: ResponseChange = {
      mode,
      status: mode === 'reject' ? 'rejected' : requestedStatus || (
        ['pending', 'received', 'ai_routing'].includes(incident.status) && draftStationId ? 'assigned' : incident.status),
      agency: savedPlan ? initialAgencyType : selectedAgencyType,
      stationId: savedPlan ? initialStationId : draftStationId,
      officerIds: savedPlan || (routingOnly && sameStation) ? [...initialOfficerIds] : routingOnly ? [] : [...selectedOfficerIds],
      primaryOfficerId: savedPlan || (routingOnly && sameStation) ? initialPrimaryOfficerId : routingOnly ? null : selectedPrimaryOfficerId,
      resourceIds: savedPlan || (routingOnly && sameStation) ? [...initialResourceIds] : routingOnly ? [] : [...selectedResourceIds],
      notes: mode === 'reject' ? (rejectionNotes ?? rejectionReason).trim() : notes.trim(),
      expectedUpdatedAt: incident.updated_at,
      ...(mode === 'team' && usesStationTeam && selectedBfpEngine ? (teamAgency === 'pnp' ? {
        pnpPatrolTeam: { number: selectedBfpEngine.engine_number, revision: selectedBfpEngine.revision },
      } : {
        bfpEngine: { number: selectedBfpEngine.engine_number, revision: selectedBfpEngine.revision },
      }) : {}),
    };
    if (!getAllowedStatuses().includes(change.status)) errors.status = 'This action is unavailable for the current incident status.';
    if (['assigned', 'in_progress', 'responding'].includes(change.status)) {
      if (!change.agency) errors.agency = 'Select the responsible agency.';
      if (!change.stationId) errors.station = 'Select the receiving station.';
    }
    if (mode === 'team' && usesStationTeam) {
      if (!selectedBfpEngine || teamEditingLocked || selectedBfpEngine.station_id !== change.stationId) {
        errors.officers = `Select an available ${teamUi.unitLower} from the assigned ${teamUi.agencyLabel} station.`;
      } else {
        const reason = bfpEngineUnavailableReason(selectedBfpEngine);
        if (reason) errors.officers = reason;
      }
    } else if (mode === 'team' && !change.officerIds.length) {
      errors.officers = 'Select at least one responder before assigning a team. You can save station routing without a team.';
    }
    if (['in_progress', 'responding'].includes(change.status) && !change.officerIds.length) errors.officers = 'Assign responders before starting the response.';
    const hasAssignment = Boolean(change.stationId || change.officerIds.length || change.resourceIds.length);
    if (change.status === 'pending' && hasAssignment) {
      errors.status = 'An assigned report cannot return to Pending while its response assignment remains active.';
    }
    if (change.status === 'rejected' && !canRejectReport) errors.status = 'This report has a recorded response team or open assistance request. Review its response workflow instead.';
    if (change.officerIds.length > 0 && !change.stationId) {
      errors.station = errors.station || 'Select a station before assigning responders.';
    }
    if (change.officerIds.length > 1 && !change.primaryOfficerId) {
      errors.leadOfficer = 'Choose a lead officer for the assigned team.';
    }
    if (change.resourceIds.length > 0 && !change.stationId) {
      errors.resources = 'Select a station before assigning resources.';
    }
    // Rejection reasons can be entered or edited in the confirmation dialog.
    if (change.status === 'resolved' && change.status !== incident.status && !change.notes) {
      errors.notes = mode === 'reject' ? 'Enter a reason for rejecting this report.' : 'Add a resolution note before resolving the incident.';
    }
    setFormErrors(errors);
    setUpdateError(null);
    if (Object.keys(errors).length > 0) {
      const firstInvalidId = errors.status
        ? 'incident-response-actions'
        : errors.agency
          ? 'incident-response-agency'
          : errors.station
            ? 'incident-assigned-station'
            : errors.notes
              ? mode === 'reject' ? 'incident-rejection-reason' : 'incident-operational-note'
              : errors.officers ? 'incident-response-personnel'
              : null;
      if (firstInvalidId) requestAnimationFrame(() => document.getElementById(firstInvalidId)?.focus());
      return;
    }
    if (change.status === 'closed') {
      setActiveTab('reports');
      setShowEnhancedReportModal(true);
      return;
    }
    setPendingResponseChange(change);
    setShowChangeReview(true);
  };

const loadTriageAssessment = async () => {
    try {
      const response = await window.api.getIncidentTriageV2(id!);
      setTriageAssessment(response?.triage || null);
    } catch (error) {
      // Compatibility read only: legacy saved triage remains visible while v2
      // is being verified. No mutation or assignment is performed here.
      console.warn('Agent K v2 triage unavailable; loading saved legacy advisory:', error);
      const assessment = await window.api.getIncidentTriageAssessment(id!).catch(() => null);
      setTriageAssessment(assessment || null);
    }
  };

  const loadAgentKAssessment = async () => {
    setAgentKAssessmentLoading(true);
    setAgentKAssessmentError('');
    try {
      const response = await window.api.getIncidentAssessmentV2(id!);
      setAgentKAssessment((response as AgentKAssessment) || null);
    } catch (error) {
      console.warn('Agent K v2 full assessment unavailable:', error);
      setAgentKAssessment(null);
      setAgentKAssessmentError('The latest assessment could not be loaded. Verify the resident report and retry analysis when connected.');
    } finally {
      setAgentKAssessmentLoading(false);
    }
  };

  const loadResidentConversation = async () => {
    try {
      const updates = await window.api.getResidentConversation(id!);
      setResidentConversation(updates || []);
    } catch (error) {
      console.error('Failed to load resident conversation:', error);
    }
  };

  const loadDispatchRecommendation = async () => {
    try {
      const recommendation = await window.api.getDispatchRecommendation(id!);
      setDispatchRecommendation(recommendation || null);
    } catch (error) {
      console.error('Failed to load dispatch recommendation:', error);
      setDispatchRecommendation(null);
    }
  };

  const refreshDispatchRecommendation = async (): Promise<boolean> => {
    if (!id || refreshingDispatchRecommendation) return false;
    setRefreshingDispatchRecommendation(true);
    setUpdateError(null);
    try {
      // Re-analysis creates a new Agent K triage version. Clear the old local
      // recommendation so the next model result is persisted as a new version.
      setDispatchRecommendation(null);
      persistedRecommendationKeys.current.clear();
      await window.api.reanalyzeIncidentV2(id);
      await Promise.all([loadAiReport(), loadTriageAssessment(), loadAgentKAssessment(), loadDispatchRecommendation()]);
      setAppliedAIRecommendationKey(null);
      return true;
    } catch (error: any) {
      console.error('Failed to refresh dispatch recommendation:', error);
      setUpdateError(normalizeAnalysisError(error));
      return false;
    } finally {
      setRefreshingDispatchRecommendation(false);
    }
  };

  const saveDispatchFeedback = async () => {
    if (!incident?.id || !scope.userId) {
      setUpdateError('A signed-in dispatch reviewer is required to record feedback.');
      return;
    }
    setSavingFeedback(true);
    setUpdateError(null);
    try {
      let recommendationId = dispatchRecommendation?.id || null;
      const modelAgency = toAgencyKey(agentKAssessmentViewsAdmin?.recommended_agency);
      if (!recommendationId && aiRecommendation && modelAgency) {
        const persisted = await window.api.persistDerivedDispatchRecommendation({
          incidentId: incident.id,
          recommendedAgency: modelAgency,
          recommendedStatus: aiRecommendation.recommendedStatus,
          stationId: aiRecommendation.recommendedStationId,
          stationName: aiRecommendation.recommendedStationLabel,
          resourceIds: aiRecommendation.recommendedResourceIds,
          officerIds: aiRecommendation.recommendedOfficerIds,
          requiredCapabilities: agentKAssessmentViewsAdmin?.required_capabilities || triageAssessment?.required_capabilities || [],
          reasonCodes: aiRecommendation.reviewReasons,
          confidence: aiRecommendation.confidence,
          emergencyState: agentKAssessmentViewsAdmin?.emergency_state || triageAssessment?.emergency_state,
          dispatchPriority: triageAssessment?.dispatch_priority ?? null,
          incidentType: agentKAssessmentViewsAdmin?.likely_incident_type || triageAssessment?.incident_type,
          assessmentOverview: agentKAssessmentViewsAdmin?.overview,
          assessmentReasoning: agentKAssessmentViewsAdmin?.reasoning || [],
          recommendedAdminActions: agentKAssessmentViewsAdmin?.recommended_admin_actions || [],
        });
        recommendationId = persisted?.id || null;
        if (persisted?.id) setDispatchRecommendation(persisted);
      }
      await window.api.recordDispatchReviewFeedback({
        incidentId: incident.id,
        recommendationId,
        reviewerId: scope.userId,
        verdict: feedbackVerdict,
        actualIncidentType: triageAssessment?.incident_type || undefined,
        actualSeverity: triageAssessment?.severity ?? null,
        actualAgencyCodes: selectedAgencyType ? [selectedAgencyType] : [],
        finalCapabilities: triageAssessment?.required_capabilities || [],
        reasonCodes: feedbackReason ? [feedbackReason] : [],
        notes: feedbackNotes || undefined,
      });
      setFeedbackSaved(true);
      setFeedbackNotes('');
    } catch (error: any) {
      setUpdateError(error?.message || 'Failed to record dispatch feedback.');
    } finally {
      setSavingFeedback(false);
    }
  };

  const getAllowedStatuses = () => {
    if (!incident) return [];
    const transitions: Record<string, string[]> = {
      pending: ['pending', 'assigned', 'rejected'],
      assigned: ['assigned', 'in_progress', 'pending', 'rejected'],
      in_progress: ['in_progress', 'resolved'],
      responding: ['responding', 'resolved'],
      resolved: ['resolved', 'closed'],
      ai_routing: ['ai_routing', 'pending', 'assigned', 'rejected'],
      received: ['pending', 'assigned', 'rejected'],
      rejected: ['rejected', 'pending'],
      closed: ['closed'],
    };
    return transitions[incident.status] ?? [incident.status];
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, tabId: typeof activeTab) => {
    const tabIds = tabs.map((tab) => tab.id);
    const currentIndex = tabIds.indexOf(tabId);
    let nextIndex = currentIndex;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabIds.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabIds.length) % tabIds.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabIds.length - 1;
    else return;
    event.preventDefault();
    setActiveTab(tabIds[nextIndex]);
    requestAnimationFrame(() => document.getElementById(`incident-tab-${tabIds[nextIndex]}`)?.focus());
  };

  const confirmChangeReview = async () => {
    if (!pendingResponseChange || updating) return;
    if (pendingResponseChange.mode === 'reject' && (!pendingResponseChange.notes.trim() || !canRejectReport)) return;
    setShowChangeReview(false);
    await performStatusUpdate();
  };

  const handleStationChange = (value: string) => {
    const isKeepCurrent = value === 'keep';
    const isAutoAssign = value === 'auto';
    const nextStationId = !isKeepCurrent && !isAutoAssign && value ? Number(value) : isKeepCurrent ? incident?.assigned_station_id ?? null : null;
    const incompatibleOfficerIds = selectedOfficerIds.filter((officerId) => {
      const officer = officers.find((item) => item.id === officerId);
      return nextStationId !== null && officer?.station_id !== nextStationId;
    });
    const incompatibleResourceIds = selectedResourceIds.filter((resourceId) => {
      const resource = resources.find((item) => item.id === resourceId);
      return nextStationId !== null && resource?.station_id !== nextStationId;
    });

    setStationReconciliationError(
      incompatibleOfficerIds.length || incompatibleResourceIds.length
        ? 'Station changed. Personnel or resources from the previous station were removed; review the remaining selections.'
        : null,
    );
    setSelectedStationId(nextStationId);
    if (nextStationId !== selectedStationId) setSelectedBfpEngine(null);
    if (nextStationId !== null && newStatus === 'pending') {
      setNewStatus('assigned');
    }
    setFormErrors((current) => ({ ...current, station: undefined, officers: undefined, resources: undefined }));
    setStationAssignmentIntent(isKeepCurrent ? 'keep' : isAutoAssign ? 'auto' : 'explicit');
    if (incompatibleOfficerIds.length) {
      setSelectedOfficerIds((ids) => ids.filter((officerId) => !incompatibleOfficerIds.includes(officerId)));
      setSelectedPrimaryOfficerId((primaryId) => primaryId && incompatibleOfficerIds.includes(primaryId) ? null : primaryId);
    }
    if (incompatibleResourceIds.length) {
      setSelectedResourceIds((ids) => ids.filter((resourceId) => !incompatibleResourceIds.includes(resourceId)));
    }
  };

  // Check if officer selection has changed
  const hasOfficerChanges = (): boolean => {
    if (selectedOfficerIds.length !== initialOfficerIds.length) return true;
    const sortedSelected = [...selectedOfficerIds].sort();
    const sortedInitial = [...initialOfficerIds].sort();
    return sortedSelected.some((id, index) => id !== sortedInitial[index]);
  };

  const hasPrimaryOfficerChanges = (): boolean => {
    return selectedPrimaryOfficerId !== initialPrimaryOfficerId;
  };

  const hasResourceChanges = () => {
    if (selectedResourceIds.length !== initialResourceIds.length) return true;
    const sortedSelected = [...selectedResourceIds].sort();
    const sortedInitial = [...initialResourceIds].sort();
    return JSON.stringify(sortedSelected) !== JSON.stringify(sortedInitial);
  };

  /**
   * Map of resource id -> set of *active* incident ids that currently hold it.
   * Computed from `otherIncidents` so we don't depend on the cached
   * `agency_resources.status` column, which can drift when other clients
   * (responder Android, direct SQL) update incident status without going
   * through the admin IPC release path. Mirrors the logic in
   * `StationDetailView.tsx` so both views agree on what's actually deployed.
   */
  const ACTIVE_INCIDENT_STATUSES = useMemo(
    () => new Set(['pending', 'assigned', 'in_progress', 'responding']),
    [],
  );
  const resourceHoldersMap = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const team of otherStationAssignments) {
      if (team.incident_id === id) continue;
      for (const rid of team.assigned_resource_ids || []) {
        const num = Number(rid);
        const existing = map.get(num);
        if (existing) existing.push(team.incident_id);
        else map.set(num, [team.incident_id]);
      }
    }
    return map;
  }, [otherStationAssignments, id]);

  const isResourceHeldByOther = (resourceId: number): boolean => {
    return (resourceHoldersMap.get(resourceId)?.length ?? 0) > 0;
  };

  const bfpEngineUnavailableReason = (team: BfpEngine, allTeams = bfpEngines ?? []) => {
    if (teamAgency === 'bfp' && stationAssignments.some((assignment) =>
      assignment.role === 'supporting' &&
      assignment.station_id === team.station_id &&
      assignment.status !== 'released' &&
      !assignment.operational_released_at &&
      assignment.bfp_engine_number === team.engine_number
    )) {
      return `${teamUi.unit} ${team.engine_number} is already assigned as backup on this incident`;
    }
    const vehicle = resources.find((resource) => resource.id === team.vehicle_id);
    if (!vehicle || vehicle.station_id !== team.station_id || vehicle.type.toLowerCase() !== 'vehicle') return 'Vehicle unavailable';
    if (vehicle.status === 'maintenance') return 'Vehicle in maintenance';
    if (isResourceHeldByOther(vehicle.id) || (vehicle.status !== 'available' && !initialResourceIds.includes(vehicle.id))) return 'Vehicle already deployed';
    if (team.officer_ids.length < MIN_BFP_ENGINE_CREW) return 'Needs at least 2 responders';
    if (!team.lead_officer_id || !team.officer_ids.includes(team.lead_officer_id)) return 'Needs a team lead';
    for (const officerId of team.officer_ids) {
      const officer = officers.find((person) => person.id === officerId);
      if (!officer || officer.station_id !== team.station_id) return 'Crew member unavailable';
      const held = otherStationAssignments.some((assignment) => assignment.incident_id !== id &&
        ['accepted', 'assigned', 'in_progress'].includes(assignment.status) &&
        assignment.assigned_officer_ids?.includes(officerId) && !assignment.completed_officer_ids?.includes(officerId));
      if (held || (!['available', 'on_duty'].includes(officer.status || '') &&
          !(officer.status === 'busy' && initialOfficerIds.includes(officerId)))) {
        return `${officer.display_name || 'Crew member'} is unavailable`;
      }
      const assignedEngine = allTeams
        .filter((other) => other.engine_number < team.engine_number && other.officer_ids.includes(officerId))
        .sort((a, b) => a.engine_number - b.engine_number)[0];
      if (assignedEngine) {
        return `${officer.display_name || 'Crew member'} is already on ${teamUi.unit} ${assignedEngine.engine_number}`;
      }
    }
    return '';
  };

  const chooseBfpEngine = (number: string) => {
    const team = bfpEngines?.find((item) => String(item.engine_number) === number) || null;
    setSelectedBfpEngine(team);
    setSelectedOfficerIds(team?.officer_ids ?? initialOfficerIds);
    setSelectedPrimaryOfficerId(team?.lead_officer_id ?? initialPrimaryOfficerId);
    setSelectedResourceIds(team ? [team.vehicle_id] : initialResourceIds);
    setFormErrors((current) => ({ ...current, officers: undefined }));
  };

  const handleBfpEngineSaved = (saved: BfpEngine) => {
    const nextTeams = [
      ...(bfpEngines ?? []).filter((team) => team.engine_number !== saved.engine_number),
      saved,
    ].sort((a, b) => a.engine_number - b.engine_number);
    setBfpEngines(nextTeams);
    setEditingBfpEngine(null);
    if (!bfpEngineUnavailableReason(saved, nextTeams)) {
      setSelectedBfpEngine(saved);
      setSelectedOfficerIds(saved.officer_ids);
      setSelectedPrimaryOfficerId(saved.lead_officer_id ?? initialPrimaryOfficerId);
      setSelectedResourceIds([saved.vehicle_id]);
      setFormErrors((current) => ({ ...current, officers: undefined }));
    } else if (selectedBfpEngine?.engine_number === saved.engine_number) {
      setSelectedBfpEngine(null);
      setSelectedOfficerIds(initialOfficerIds);
      setSelectedPrimaryOfficerId(initialPrimaryOfficerId);
      setSelectedResourceIds(initialResourceIds);
    }
  };

  const handleBfpEngineCleared = (engineNumber: BfpEngineNumber) => {
    setBfpEngines((current) => (current ?? []).filter((team) => team.engine_number !== engineNumber));
    setEditingBfpEngine(null);
    if (selectedBfpEngine?.engine_number === engineNumber) {
      setSelectedBfpEngine(null);
      setSelectedOfficerIds(initialOfficerIds);
      setSelectedPrimaryOfficerId(initialPrimaryOfficerId);
      setSelectedResourceIds(initialResourceIds);
    }
  };

  const hasChanges = () => {
    return newStatus !== incident?.status ||
      selectedAgencyType !== initialAgencyType ||
      (selectedStationId !== initialStationId) ||
      hasOfficerChanges() ||
      hasPrimaryOfficerChanges() ||
      hasResourceChanges() ||
      (usesStationTeam && selectedBfpEngine !== null && selectedBfpEngine.engine_number !== assignedBfpEngine) ||
      (notes.trim().length > 0);
  };

  const changeSummary = (change?: ResponseChange | null) => {
    const changes: string[] = [];
    const stationLabel = (stationId: number | null) => {
      if (!stationId) return 'None';
      return stations.find((station) => station.id === stationId)?.name || `Station #${stationId}`;
    };
    const officerLabel = (officerId: string) => officers.find((officer) => officer.id === officerId)?.display_name || officerId;
    const resourceLabel = (resourceId: number) => resources.find((resource) => resource.id === resourceId)?.name || `Resource #${resourceId}`;
    const statusLabel = (status: string | undefined) => STATUS_OPTIONS.find((option) => option.value === status)?.label || status || 'Unknown';

    const plan = change || { mode: 'team', agency: selectedAgencyType, status: newStatus, stationId: selectedStationId, officerIds: selectedOfficerIds, primaryOfficerId: selectedPrimaryOfficerId, resourceIds: selectedResourceIds, notes };
    if (change?.bfpEngine) changes.push(`Engine ${change.bfpEngine.number}`);
    if (change?.pnpPatrolTeam) changes.push(`Patrol Team ${change.pnpPatrolTeam.number}`);
    if (plan.agency !== initialAgencyType) changes.push(`Agency: ${initialAgencyType.toUpperCase() || 'Not assigned'} → ${plan.agency.toUpperCase() || 'Not assigned'}`);
    if (plan.status !== incident?.status) changes.push(`Status: ${statusLabel(incident?.status)} → ${statusLabel(plan.status)}`);
    if (plan.stationId !== initialStationId) changes.push(`Station: ${stationLabel(initialStationId)} → ${stationLabel(plan.stationId)}`);
    if ([...plan.officerIds].sort().join(',') !== [...initialOfficerIds].sort().join(',')) changes.push(`Responders: ${initialOfficerIds.map(officerLabel).join(', ') || 'None'} → ${plan.officerIds.map(officerLabel).join(', ') || 'None'}`);
    if (plan.primaryOfficerId !== initialPrimaryOfficerId) changes.push(`Lead officer: ${initialPrimaryOfficerId ? officerLabel(initialPrimaryOfficerId) : 'None'} → ${plan.primaryOfficerId ? officerLabel(plan.primaryOfficerId) : 'None'}`);
    if ([...plan.resourceIds].sort().join(',') !== [...initialResourceIds].sort().join(',')) changes.push(`Resources: ${initialResourceIds.map(resourceLabel).join(', ') || 'None'} → ${plan.resourceIds.map(resourceLabel).join(', ') || 'None'}`);
    if (plan.notes.trim()) changes.push(`${plan.mode === 'reject' ? 'Rejection reason' : 'Operational note'}: ${plan.notes.trim()}`);
    return changes;
  };

  const performStatusUpdate = async () => {
    if (!incident || !pendingResponseChange) return;
    const change = pendingResponseChange;

    setUpdating(true);
    setUpdateError(null);
    setFormErrors({});
    setUpdateSuccess(false);

    try {
      const scope = getSessionScope();
      // An engine selection is resolved against the saved roster in the dispatch transaction.
        await window.api.updateIncidentStatus({
          id: incident.id,
          status: change.status,
          notes: change.notes,
          updatedBy: scope.role === 'Admin' ? 'Admin' : (scope.role || 'User'),
          updatedById: scope.userId || undefined,
          agencyType: change.agency || undefined,
          stationId: change.stationId ?? undefined,
          officerIds: change.officerIds,
          primaryOfficerId: change.primaryOfficerId,
          resourceIds: change.resourceIds,
          expectedUpdatedAt: change.expectedUpdatedAt,
          transferLead: Boolean(initialStationId && change.stationId && initialStationId !== change.stationId),
          ...(change.bfpEngine ? { bfpEngine: change.bfpEngine } : {}),
          ...(change.pnpPatrolTeam ? { pnpPatrolTeam: change.pnpPatrolTeam } : {}),
        });

      // The committed database workflow records the status and actor atomically.
      await loadIncident();
      await loadHistory();
      await loadAssignmentHistory();
      if (change.bfpEngine || change.pnpPatrolTeam) await loadIncidentStationAssignments();
      setNotes('');
      setRejectionReason('');
      setPendingResponseChange(null);
      // Don't clear selectedOfficerIds - loadIncident will update them from server
      setLastRefreshed(new Date());
      setUpdateSuccess(true);
      window.dispatchEvent(new Event('dispatch-review-changed'));
      setTimeout(() => setUpdateSuccess(false), 3000);
    } catch (error: any) {
      console.error('Failed to update status:', error);
      const message = String(error?.message || '');
      if (message.includes('Dispatch recommendation has expired')) {
        const refreshed = await refreshDispatchRecommendation();
        if (refreshed) {
          setUpdateError('The previous dispatch plan expired. A fresh plan is ready for dispatcher review.');
        }
      } else {
        const friendly = normalizeUpdateError(error);
        setUpdateError(friendly);
        if ((change.bfpEngine || change.pnpPatrolTeam) && /bfp_engine_changed|bfp_engine_unavailable|pnp_patrol_changed|pnp_patrol_unavailable|officer_unavailable|resource_unavailable|assignment_conflict/i.test(message)) {
          chooseBfpEngine('');
          setBfpEngineReload((value) => value + 1);
          void Promise.all([loadOfficers(teamAgency ?? 'bfp'), loadResources(), loadOtherIncidents()]);
        } else if (/dispatch_plan_required/i.test(message)) {
          setFormErrors({ agency: !selectedAgencyType && !incident?.agency_type ? 'Select a response agency.' : undefined, station: !selectedStationId && !incident?.assigned_station_id ? 'Select an assigned station.' : undefined });
        } else if (/final_report_required/i.test(message)) {
          setFormErrors({ form: friendly });
        }
      }
    } finally {
      setUpdating(false);
    }
  };

  // Format field name to readable label
  const formatFieldLabel = (key: string): string => {
    // Custom labels for specific fields
    const customLabels: Record<string, string> = {
      'media_urls': 'Attachments',
      'mediaUrls': 'Attachments',
      'fire_origin': 'Fire Origin',
      'estimated_damage': 'Estimated Damage',
      'casualties': 'Casualties',
      'class_of_fire': 'Class of Fire',
      'fire_location': 'Fire Location',
      'area_ownership': 'Area Ownership',
      'evidence_count': 'Evidence Count',
      'case_number': 'Case Number',
      'suspects': 'Suspects',
      'victims': 'Victims',
      'suspects_count': 'Suspects Count',
      'victims_count': 'Victims Count',
      'narrative': 'Narrative',
      'nature_of_call': 'Nature of Call',
      'emergency_type': 'Emergency Type',
      'patients': 'Patients',
      'patients_count': 'Patients Count',
      'disaster_type': 'Disaster Type',
      'affected_area': 'Affected Area',
      'casualties_dead': 'Casualties (Dead)',
      'casualties_injured': 'Casualties (Injured)',
      'casualties_missing': 'Casualties (Missing)',
      'families_affected': 'Families Affected',
      'individuals_affected': 'Individuals Affected',
      'damage_level': 'Damage Level',
      'damage_details': 'Damage Details'
    };

    // Check for custom label first
    if (customLabels[key]) {
      return customLabels[key];
    }

    // Convert snake_case to Title Case
    return key
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (char) => char.toUpperCase());
  };

  // Format details for display (Shared logic with FinalReportModal)
  const formatReportDetails = (details: any, includeZero = false) => {
    if (!details) return null;

    const entries = Object.entries(details).filter(([key, value]) => {
      // Skip internal fields and empty values
      if (key === 'timestamp' || key.endsWith('_data')) return false;
      // Skip responder-submission metadata tags (added when draft_details originates
      // from the responder app) - these are provenance metadata, not report content
      if (key === 'source' || key === 'submitted_by_user_id' || key === 'title') return false;
      if (value === '' || (!includeZero && value === '0') || value === null || value === undefined) return false;
      return true;
    });

    return entries;
  };

  const renderReportValue = (key: string, value: any): ReactNode => {
    // Try to parse JSON strings that look like arrays/objects
    let content = value;
    if (typeof value === 'string' && (value.trim().startsWith('[') || value.trim().startsWith('{'))) {
      try {
        content = JSON.parse(value);
      } catch (e) {
        // Not valid JSON, keep as string
      }
    }

    // Handle media_urls specially - render as clickable thumbnails
    if (key === 'media_urls' || key === 'mediaUrls') {
      let urls: string[] = [];
      if (Array.isArray(content)) {
        urls = content.filter((u: any) => typeof u === 'string' && u.startsWith('http'));
      } else if (typeof content === 'string') {
        // Try to extract URLs from string
        const urlMatches = content.match(/https?:\/\/[^\s"\\,\]]+/g);
        if (urlMatches) urls = urlMatches;
      }

      if (urls.length > 0) {
        return (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(112px,144px))] gap-3 mt-2">
            {urls.map((url, idx) => {
              const isVideo = url.toLowerCase().includes('.mp4') || url.toLowerCase().includes('.mov') || url.toLowerCase().includes('.webm');
              return (
                <a
                  key={idx}
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Open ${isVideo ? 'video' : 'photo'} ${idx + 1}`}
                  className="relative group aspect-square rounded-lg overflow-hidden bg-slate-200 dark:bg-slate-600 hover:ring-2 hover:ring-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 transition-all"
                >
                  {isVideo ? (
                    <div className="w-full h-full flex items-center justify-center bg-slate-800">
                      <video src={url} className="w-full h-full object-cover" muted preload="metadata" />
                      <div className="absolute inset-0 flex items-center justify-center bg-black/30">
                        <div className="w-10 h-10 rounded-full bg-white/80 flex items-center justify-center">
                          <div className="w-0 h-0 border-t-6 border-t-transparent border-l-10 border-l-slate-800 border-b-6 border-b-transparent ml-1"></div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <img
                      src={url}
                      loading="lazy"
                      alt={`Media ${idx + 1}`}
                      className="w-full h-full object-cover"
                      onError={(e) => {
                        (e.target as HTMLImageElement).src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="%23999"><path d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z"/></svg>';
                      }}
                    />
                  )}
                  <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/60 to-transparent p-1.5 opacity-0 group-hover:opacity-100 transition-opacity">
                    <span className="text-xs text-white">{isVideo ? 'Video' : 'Photo'}</span>
                  </div>
                </a>
              );
            })}
          </div>
        );
      }
      return <p className="mt-1 text-slate-500 italic">No media attached</p>;
    }

    if (Array.isArray(content)) {
      // Handle array of MDRRMO patients (check for 'name' field which is unique to patients)
      if (content.length > 0 && content[0].name !== undefined && typeof content[0].name === 'string') {
        return (
          <div className="space-y-3 mt-1">
            {content.map((patient: any, idx: number) => (
              <div key={idx} className="bg-cyan-50 dark:bg-cyan-900/20 p-3 rounded border border-cyan-200 dark:border-cyan-700">
                <div className="flex items-center justify-between mb-2">
                  <p className="font-semibold text-cyan-800 dark:text-cyan-200">Patient {idx + 1}</p>
                  <p className="text-xs text-cyan-600 dark:text-cyan-400">
                    {patient.age && `${patient.age} years old`} {patient.sex && `• ${patient.sex}`}
                  </p>
                </div>
                <p className="font-medium text-slate-900 dark:text-white mb-2">{patient.name}</p>
                {patient.address && <p className="text-sm text-slate-600 dark:text-slate-400">Address: {patient.address}</p>}
                {patient.chiefComplaint && (
                  <p className="text-sm text-slate-700 dark:text-slate-300 mt-2">
                    <span className="font-medium">Chief Complaint:</span> {patient.chiefComplaint}
                  </p>
                )}
                {patient.condition && (
                  <p className="text-sm text-slate-700 dark:text-slate-300 mt-1">
                    <span className="font-medium">Condition:</span> {patient.condition}
                  </p>
                )}
                {(patient.vitals?.bp || patient.vitals?.pulse || patient.vitals?.spo2) && (
                  <div className="mt-2 pt-2 border-t border-cyan-200 dark:border-cyan-700">
                    <p className="text-xs font-medium text-cyan-700 dark:text-cyan-300 mb-1">Vitals:</p>
                    <div className="grid grid-cols-3 gap-2 text-xs text-slate-600 dark:text-slate-400">
                      {patient.vitals.bp && <span>BP: {patient.vitals.bp}</span>}
                      {patient.vitals.pulse && <span>Pulse: {patient.vitals.pulse}</span>}
                      {patient.vitals.spo2 && <span>SpO2: {patient.vitals.spo2}%</span>}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        );
      }
      // Handle array of persons (suspects/victims)
      if (content.length > 0 && (content[0].firstName || content[0].lastName)) {
        return (
          <div className="space-y-2 mt-1">
            {content.map((person: any, idx: number) => (
              <div key={idx} className="bg-slate-50 dark:bg-slate-700/50 p-2 rounded text-sm border border-slate-100 dark:border-slate-700">
                <p className="font-medium text-slate-800 dark:text-slate-200">
                  {person.firstName} {person.middleName} {person.lastName}
                </p>
                {person.alias && <p className="text-xs text-slate-500">Alias: {person.alias}</p>}
                {(person.address || person.occupation) && (
                  <p className="text-xs text-slate-500 mt-1">
                    {[person.address, person.occupation].filter(Boolean).join(' • ')}
                  </p>
                )}
                {person.status && <p className="text-xs text-slate-500">Status: {person.status}</p>}
              </div>
            ))}
          </div>
        );
      }
      // Generic array
      return (
        <ul className="list-disc list-inside mt-1">
          {content.map((item: any, idx: number) => (
            <li key={idx} className="text-slate-800 dark:text-slate-200">
              {typeof item === 'object' && item !== null ? renderReportValue(key, item) : reportFieldValue(key, item)}
            </li>
          ))}
        </ul>
      );
    }

    if (typeof content === 'object' && content !== null) {
      return <dl className="mt-2 grid gap-3 rounded-lg bg-slate-50 p-3 text-sm dark:bg-slate-900/40 sm:grid-cols-2">
        {Object.entries(content).map(([field, entry]) => <div key={field} className="min-w-0">
          <dt className="text-xs text-slate-500 dark:text-slate-400">{formatFieldLabel(field)}</dt>
          <dd className="break-words">{renderReportValue(field, entry)}</dd>
        </div>)}
      </dl>;
    }

    return <p className="mt-1 text-slate-800 dark:text-white whitespace-pre-wrap">{reportFieldValue(key, content)}</p>;
  };

  const renderPublishedReport = (details: any) => {
    const entries = formatReportDetails(details, true) || [];
    const narrativeKeys = ['narrative', 'damage_details'];
    const countLabels: Record<string, string> = {
      casualties_dead: 'Dead', casualties_injured: 'Injured', casualties_missing: 'Missing',
      families_affected: 'Families affected', individuals_affected: 'Individuals affected',
      patients_count: 'Patients', suspects_count: 'Suspects', victims_count: 'Victims'
    };
    const attachments = entries.filter(([key]) => key === 'media_urls' || key === 'mediaUrls');
    const counts = entries.filter(([key]) => key in countLabels);
    const narratives = entries.filter(([key]) => narrativeKeys.includes(key));
    const fields = entries.filter(([key]) => !narrativeKeys.includes(key) && !(key in countLabels) && key !== 'media_urls' && key !== 'mediaUrls' && key !== 'media_count');
    return <div className="space-y-5 text-sm">
      {fields.length > 0 && <section aria-label="Report details">
        <h3 className="mb-3 font-semibold text-slate-900 dark:text-white">Report details</h3>
        <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
          {fields.map(([key, value]) => <div key={key} className={`min-w-0 ${typeof value === 'object' || (typeof value === 'string' && /^[\[{]/.test(value.trim())) ? 'sm:col-span-2' : ''}`}>
            <dt className="text-xs text-slate-500 dark:text-slate-400">{formatFieldLabel(key)}</dt>
            <dd className="break-words leading-6">{renderReportValue(key, value)}</dd>
          </div>)}
        </dl>
      </section>}
      {counts.length > 0 && <section className="border-t border-slate-200 pt-4 dark:border-slate-700" aria-label="People affected">
        <h3 className="mb-3 font-semibold text-slate-900 dark:text-white">People affected</h3>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
          {counts.map(([key, value]) => <div key={key} className="rounded-lg bg-slate-50 px-3 py-3 dark:bg-slate-900/40">
            <dt className="text-xs text-slate-500 dark:text-slate-400">{countLabels[key]}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums text-slate-900 dark:text-white">{String(value)}</dd>
          </div>)}
        </dl>
      </section>}
      {narratives.map(([key, value]) => <section key={key} className="border-t border-slate-200 pt-4 dark:border-slate-700">
        <h3 className="mb-2 font-semibold text-slate-900 dark:text-white">{formatFieldLabel(key)}</h3>
        <div className="break-words leading-6">{renderReportValue(key, value)}</div>
      </section>)}
      {attachments.map(([key, value]) => <section key={key} className="border-t border-slate-200 pt-4 dark:border-slate-700">
        <h3 className="font-semibold text-slate-900 dark:text-white">Attachments</h3>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Select a photo or video to open the original.</p>
        {renderReportValue(key, value)}
      </section>)}
      {entries.length === 0 && <p className="text-slate-500">No report details recorded.</p>}
    </div>;
  };

  const handleExportPDF = async () => {
    if (!finalReport || !incident || pdfExporting) return;
    setPdfExporting(true);
    setPdfExportError(null);
    setPdfExportNotice(null);

    try {
      const doc = await exportFinalReportToPDF(incident, finalReport, incident.agency_type);
      const filenameAgency = String(incident.agency_type || 'general').replace(/^pdrrmo$/i, 'mdrrmo').toUpperCase();
      const filename = `Final_Report_${filenameAgency}_${getIncidentReference(incident)}_${new Date().toISOString().split('T')[0]}.pdf`;
      const result = await window.api.savePdfBytes({ bytes: new Uint8Array(doc.output('arraybuffer')), filename });
      if (result.canceled) return;
      if (!result.success) throw new Error('The PDF export did not finish.');
      setPdfExportNotice(result.warning || `PDF saved${result.opened ? ' and opened' : ''}${result.path ? `: ${result.path}` : '.'}`);
    } catch (error) {
      setPdfExportError(pdfExportErrorMessage(error));
    } finally {
      setPdfExporting(false);
    }
  };

  const handleSubmitFinalReport = async () => {
    if (!reportPermissions.canApprovePublish) {
      alert('Only the responsible station’s Chief can approve and publish the final report.');
      return;
    }
    if (!finalReportData.summary || !finalReportData.actionsTaken || !finalReportData.outcome) {
      alert('Please fill in all required fields (Summary, Actions Taken, Outcome)');
      return;
    }

    setSavingFinalReport(true);
    try {
      const scope = getSessionScope();
      // Create final report
      await window.api.createFinalReport({
        incidentId: id!,
        reportDetails: {
          ...finalReportData,
          agency_type: incident?.agency_type,
          incident_description: incident?.description,
          location: incident?.location_address,
          reporter_name: incident?.reporter_name,
          created_at: new Date().toISOString(),
        },
        completedBy: scope.userId || 'unknown',
      });

      // Publication is recorded by the committed database workflow.
       // finalReports:create is the authoritative close operation. Do not issue
       // a second status update, which would turn a successful close into a
       // misleading partial-failure state.
       setShowFinalReportModal(false);
       await Promise.all([loadIncident(), loadHistory(), loadAssignmentHistory(), loadFinalReport()]);

      // Reset form
      setFinalReportData({
        summary: '',
        actionsTaken: '',
        outcome: '',
        recommendations: '',
      });
    } catch (error) {
      console.error('Failed to create final report:', error);
      alert('Failed to create final report. Please try again.');
    } finally {
      setSavingFinalReport(false);
    }
  };

  const handleUploadMedia = async () => {
    if (!id) return;

    setUploadingMedia(true);
    try {
      // Open file dialog
      const result = await window.api.openFileDialog({
        filters: [
          { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp'] },
          { name: 'Videos', extensions: ['mp4', 'mov', 'avi', 'mkv'] }
        ]
      });

      if (result.canceled || !result.filePath) {
        setUploadingMedia(false);
        return;
      }

      // Determine media type from extension
      const ext = result.filePath.split('.').pop()?.toLowerCase() || '';
      const videoExts = ['mp4', 'mov', 'avi', 'mkv'];
      const mediaType = videoExts.includes(ext) ? 'video' : 'photo';

      // Extract filename
      const fileName = result.filePath.split(/[\\/]/).pop() || 'upload';

      // Upload to Supabase
      await window.api.uploadMedia({
        incidentId: id,
        filePath: result.filePath,
        fileName,
        mediaType
      });

      // Reload incident to show new media
      await loadIncident();

      alert('Media uploaded successfully!');
    } catch (error) {
      console.error('Failed to upload media:', error);
      alert('Failed to upload media. Please try again.');
    } finally {
      setUploadingMedia(false);
    }
  };

  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr);
    return date.toLocaleString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const getAgencyName = (agency: string) => {
    return getAgencyPresentation(agency).fullLabel;
  };

  const getMediaUrls = (): string[] => {
    const raw = incident?.media_urls;
    if (!raw) return [];

    // Supabase returns text[] so handle arrays first
    if (Array.isArray(raw)) {
      return raw.filter((item): item is string => typeof item === 'string');
    }

    // Fallback: stringified JSON array or single URL string
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter((item): item is string => typeof item === 'string');
        }
      } catch {
        // Not JSON, treat as single URL
        if (raw.trim().length > 0) {
          return [raw.trim()];
        }
      }
    }

    return [];
  };

  const getMediaType = (url: string): 'video' | 'image' | 'unknown' => {
    const lowerUrl = url.split(/[?#]/, 1)[0].toLowerCase();
    if (lowerUrl.match(/\.(mp4|mov|webm|ogg|m4v)$/)) return 'video';
    if (lowerUrl.match(/\.(jpg|jpeg|png|gif|webp|avif|heic|heif)$/)) return 'image';
    return 'unknown';
  };

  // Calculate distance between two coordinates in km (Haversine formula)
  const calculateDistance = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
    const R = 6371; // Earth's radius in km
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  };

  // Get nearby stations sorted by distance
  const getNearbyStations = () => {
    if (!incident?.latitude || !incident?.longitude || stations.length === 0) return [];

    return stations
      .map(station => ({
        ...station,
        distance: calculateDistance(
          Number(incident.latitude),
          Number(incident.longitude),
          Number(station.latitude),
          Number(station.longitude)
        )
      }))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 5); // Top 5 nearest
  };

  // Get the assigned station for routing
  const getAssignedStation = (): AgencyStation | undefined => {
    if (!incident?.assigned_station_id) return undefined;
    return stations.find(s => s.id === incident.assigned_station_id);
  };

  const getAgencyIcon = (shortName: string) => {
    switch (shortName?.toUpperCase()) {
      case 'PNP': return 'PNP';
      case 'BFP': return 'BFP';
      case 'MDRRMO': return 'MDRRMO';
      default: return 'UNIT';
    }
  };

  const formatIncidentAge = (dateStr: string) => {
    const minutes = Math.max(0, Math.floor((Date.now() - new Date(dateStr).getTime()) / 60000));
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ${minutes % 60}m ago`;
    return `${Math.floor(hours / 24)}d ${hours % 24}h ago`;
  };

  const handleRefresh = async () => {
    if (!id) return;
    setLoading(true);
    setIncidentError(null);
    await Promise.allSettled([
      loadIncident(),
      loadHistory(),
      loadAssignmentHistory(),
      loadUnitReports(),
      loadFinalReport(),
      loadDraft(),
      loadIncidentAgencies(),
      loadBackupRequests(),
      loadIncidentStationAssignments(),
      loadAiReport(),
      loadOtherIncidents(),
      loadStations(),
      loadResources(),
loadTriageAssessment(),
      loadAgentKAssessment(),
      loadResidentConversation(),
      loadDispatchRecommendation(),
    ]);
    setLastRefreshed(new Date());
    setLoading(false);
  };

  canRefreshAssignment.current = !!incident && !loading && !updating && !hasChanges();
  useEffect(() => {
    if (!id) return;
    let refreshing = false;
    const refreshAssignment = async () => {
      if (refreshing || !canRefreshAssignment.current || document.hidden) return;
      refreshing = true;
      try {
        await Promise.all([loadIncident(true), loadIncidentStationAssignments(true)]);
      } finally {
        refreshing = false;
      }
    };
    const unsubscribe = window.api.onIncidentUpdated?.((updated) => {
      if (updated?.id === id) void refreshAssignment();
    });
    const timer = window.setInterval(refreshAssignment, 15000);
    window.addEventListener('focus', refreshAssignment);
    return () => {
      incidentLoad.current++;
      assignmentLoad.current++;
      unsubscribe?.();
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshAssignment);
    };
  }, [id]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full" role="status" aria-label="Loading incident details">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
        <span className="sr-only">Loading incident details</span>
      </div>
    );
  }

  if (!incident) {
    return (
      <div className="flex flex-col items-center justify-center h-full">
        {incidentError ? (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-200">{incidentError}</div>
        ) : (
          <p className="text-slate-500 mb-4">Incident not found</p>
        )}

                 <button
          onClick={() => navigate('/incidents')}
          className="text-blue-600 hover:underline"
        >
          Back to Incidents
        </button>
      </div>
    );
  }

  const incidentMediaUrls = getMediaUrls();
  const showBfpMediaTimes = normalizeAgency(incident.agency_type) === 'bfp' ||
    ((scope.role === 'Chief' || scope.role === 'Desk Officer') && normalizeAgency(scope.agencyShortName) === 'bfp');
  const receipt = incident.report_media_receipt;
  const receivedAt = readMediaTimestamp(receipt?.received_at);
  const originalMediaUrls = new Set(Array.isArray(receipt?.media_urls) ? receipt.media_urls : []);
  const mediaItems = [...new Set([...incidentMediaUrls, ...draftMediaUrls])].map((url) => {
    const type = getMediaType(url);
    const isResidentAttachment = incidentMediaUrls.includes(url);
    const showTimestamp = showBfpMediaTimes && type !== 'unknown' && isResidentAttachment;
    const captureTime = isResidentAttachment && type === 'image'
      ? readMediaTimestamp(incident.report_context?.capture_times_by_url?.[url]) : undefined;
    const provenance = isResidentAttachment && type === 'image' ? readReportPhotoProvenance(
      incident.report_context?.media_sources_by_url?.[url],
      incident.report_context?.gallery_upload_reason?.[url],
      captureTime,
      incident.created_at,
    ) : undefined;
    return {
      url,
      type,
      receivedAt: showTimestamp && originalMediaUrls.has(url) ? receivedAt : undefined,
      capturedAt: showTimestamp || provenance ? captureTime : undefined,
      provenance,
    };
  });
  const selectedEvidence = selectedEvidenceIndex === null ? undefined : mediaItems[selectedEvidenceIndex];
  const activeBackupRequests = backupRequests.filter(br => ['pending', 'acknowledged', 'assigned'].includes(br.status));
  const historicalBackupRequests = backupRequests.filter(br => !['pending', 'acknowledged', 'assigned'].includes(br.status));
  const tabs = [
    { id: 'overview' as const, label: 'Overview', icon: FileText },
    { id: 'conversation' as const, label: 'Conversation', icon: MessageCircle },
    { id: 'management' as const, label: 'Review and dispatch', icon: Truck },
    { id: 'backups' as const, label: 'Coordination', icon: AlertTriangle, badge: activeBackupRequests.length },
    { id: 'reports' as const, label: 'Final Report', icon: Edit3 },
  ];
  const assignedOfficerIds = incident.assigned_officer_ids?.length
    ? incident.assigned_officer_ids
    : incident.assigned_officer_id ? [incident.assigned_officer_id] : [];
  const assignedOfficerNames = assignedOfficerIds
    .map((officerId) => officers.find((officer) => officer.id === officerId)?.display_name)
    .filter(Boolean) as string[];
  const assignedStation = getAssignedStation();
  const effectiveDraftStationId = stationAssignmentIntent === 'keep'
    ? incident.assigned_station_id ?? selectedStationId
    : selectedStationId;
  const leadOfficerId = incident.assigned_officer_id || assignedOfficerIds[0] || null;
  const leadOfficerName = leadOfficerId
    ? officers.find((officer) => officer.id === leadOfficerId)?.display_name || 'Officer details unavailable'
    : null;
  const hasOperationalAssignment = Boolean(
    incident.assigned_station_id || assignedOfficerIds.length > 0 || incident.assigned_resource_ids?.length,
  );
  const hasAssignmentStatusConflict = incident.status === 'pending' && hasOperationalAssignment;
  const officialAgency = getAgencyPresentation(incident.agency_type);
  const recommendedAgency = aiRecommendation ? getAgencyPresentation(aiRecommendation.recommendedAgency) : null;
  const primaryOperationallyReleased = stationAssignments.some(team => team.role === 'lead' && team.station_id === incident.assigned_station_id && (team.operational_released_at || team.status === 'released'));
  const status = getIncidentStatus(incident.status, incident);
  const currentStatus = incident.status === 'assigned' && primaryOperationallyReleased ? { ...status, label: 'Team released' } : status;
  const proposedStatus = getIncidentStatus(newStatus, { assigned_station_id: effectiveDraftStationId, assigned_officer_id: selectedPrimaryOfficerId, assigned_officer_ids: selectedOfficerIds });
  const statusHint = incident.status === 'assigned' && leadOfficerId ? {
    title: primaryOperationallyReleased ? 'Response team released' : currentStatus.label,
    description: primaryOperationallyReleased ? 'The response roster remains in the incident record.' : 'The assignment is recorded. The status changes to In progress when the field response begins.',
  } : STATUS_HINTS[incident.status] || {
    title: 'Incident lifecycle status',
    description: 'This is the official workflow state recorded for the incident.',
  };
  const assignedTeamLabel = assignedOfficerIds.length && assignedBfpEngine
    ? `${initialAgencyType === 'pnp' ? 'Patrol Team' : 'Engine'} ${assignedBfpEngine}` : undefined;
  const assignmentEditingLocked = supportActionsLocked;
  const teamEditingLocked = assignmentEditingLocked || !initialStationId || selectedAgencyType !== initialAgencyType || effectiveDraftStationId !== initialStationId;
  const responseState = primaryOperationallyReleased ? 'Primary station team released' : assignedStation
    ? assignedOfficerIds.length > 0 ? `Team assigned · ${assignedOfficerIds.length} responder${assignedOfficerIds.length === 1 ? '' : 's'}` : 'Station assigned · awaiting team'
    : 'No station assigned';
  const isRejected = incident.status === 'rejected';
  const agencyDisplayLabel = isRejected && !officialAgency.isApproved ? 'Not dispatched' : officialAgency.fullLabel;
  const agencyDisplayTitle = isRejected && !officialAgency.isApproved ? 'No response agency assigned' : officialAgency.isApproved ? 'Official response agency' : 'Agency assignment pending';
  const agencyDisplayDescription = isRejected && !officialAgency.isApproved
    ? 'This report was rejected, so no response agency or station is pending. Use Reopen for review to resume response review.'
    : officialAgency.isApproved
      ? `${officialAgency.fullLabel} is the agency currently recorded as operationally responsible for this incident.`
      : 'No approved response agency is recorded yet. Review the evidence and assign the responsible agency and station in Response.';
  const nextRequiredAction = isRejected
    ? 'No dispatch action — report rejected'
    : hasAssignmentStatusConflict
      ? 'Align the status with the active assignment'
      : incident.status === 'pending'
      ? 'Review the report and assign responders'
      : incident.status === 'assigned' && !leadOfficerId
        ? 'Assign the response team'
        : incident.status === 'assigned'
          ? 'Begin the field response'
          : ['in_progress', 'responding'].includes(incident.status)
            ? 'Monitor the response and update resources'
            : incident.status === 'resolved'
              ? 'Complete the final report and close the record'
              : incident.status === 'closed'
                ? 'No further operational action'
                : 'Review the incident record';
  const proposedStation = effectiveDraftStationId
    ? stations.find((station) => station.id === effectiveDraftStationId)
    : null;
  const proposedLeadOfficer = selectedPrimaryOfficerId
    ? officers.find((officer) => officer.id === selectedPrimaryOfficerId)
    : null;
  const proposedAssignmentConflict = newStatus === 'pending' && Boolean(
    effectiveDraftStationId || selectedOfficerIds.length || selectedResourceIds.length,
  );
  const openResponseManagement = (proposedStatus?: string) => {
    if (proposedStatus) setNewStatus(proposedStatus);
    setFormErrors({});
    setUpdateError(null);
    setActiveTab('management');
  };

  const routingChanged = selectedAgencyType !== initialAgencyType || effectiveDraftStationId !== initialStationId ||
    (['pending', 'received', 'ai_routing'].includes(incident.status) && !!effectiveDraftStationId);
  const teamChanged = hasOfficerChanges() || hasPrimaryOfficerChanges() || hasResourceChanges();
  const savedTeamAssigned = initialOfficerIds.length > 0;
  const canRejectReport = isInIncidentWorkQueue(incident, 'pending') && !hasNamedResponders(incident) && !incident.assigned_resource_ids?.length
    && !stationAssignments.some(team => team.dispatched_at || team.assigned_officer_ids?.length || team.assigned_resource_ids?.length || team.arrived_officer_ids?.length || team.completed_officer_ids?.length)
    && !backupRequests.some(request => ['pending', 'acknowledged', 'assigned'].includes(request.status));
  const nonEmergencyAssessmentKey = `${incident.id}:${agentKAssessmentViewsAdmin?.version}:${agentKAssessmentViewsAdmin?.created_at}`;
  const showNonEmergencyReview = !supportActionsLocked && !agentKAssessmentLoading && !agentKAssessmentError
    && !refreshingDispatchRecommendation && canFlagNonEmergency(agentKAssessmentViewsAdmin)
    && dismissedNonEmergencyAssessment !== nonEmergencyAssessmentKey;
  const renderWorkflowActions = () => <section id="incident-response-actions" tabIndex={-1} aria-label="Incident actions" className="mb-4 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900/50">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <span className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">Current status</span>
      <span className={`inline-flex min-h-8 max-w-full items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold leading-5 ${currentStatus.badge}`}><span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${currentStatus.dot}`} />{currentStatus.label}</span>
    </div>
    {primaryOperationallyReleased && <p className="text-sm leading-6 text-slate-600 dark:text-slate-300">The response team has been released. Its roster is retained in the incident record.</p>}
    {(incident.status === 'assigned' && savedTeamAssigned || ['in_progress', 'responding', 'resolved', 'rejected'].includes(incident.status)) && <div className="flex flex-wrap gap-2">
      {incident.status === 'assigned' && savedTeamAssigned && <button type="button" disabled={updating || !savedTeamAssigned || routingChanged || teamChanged} onClick={() => void handleUpdateStatus('status', 'in_progress')} className="min-h-10 rounded-lg border border-blue-300 bg-white px-3 text-sm font-semibold text-blue-800 disabled:cursor-not-allowed disabled:opacity-50 dark:border-blue-700 dark:bg-slate-800 dark:text-blue-200">Start response</button>}
      {['in_progress', 'responding'].includes(incident.status) && <button type="button" disabled={updating || routingChanged || teamChanged} onClick={() => void handleUpdateStatus('status', 'resolved')} className="min-h-10 rounded-lg border border-emerald-300 bg-white px-3 text-sm font-semibold text-emerald-800 disabled:opacity-50 dark:border-emerald-700 dark:bg-slate-800 dark:text-emerald-200">Resolve incident</button>}
      {incident.status === 'resolved' && <button type="button" onClick={() => setActiveTab('reports')} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">Complete final report</button>}
      {incident.status === 'rejected' && <button type="button" disabled={updating} onClick={() => void handleUpdateStatus('status', 'pending')} className="min-h-10 rounded-lg border border-blue-300 bg-white px-3 text-sm font-semibold text-blue-800 disabled:opacity-50 dark:border-blue-700 dark:bg-slate-800 dark:text-blue-200">Reopen for review</button>}
    </div>}
    {incident.status === 'assigned' && !savedTeamAssigned && <p className="text-sm leading-6 text-slate-600 dark:text-slate-300">{usesStationTeam ? `Choose ${teamUi.article} below to prepare the response.` : 'Choose responders and resources below, then save the team assignment to prepare the response.'}</p>}
    {canRejectReport && <details className="group rounded-lg border border-red-200 bg-white dark:border-red-900 dark:bg-slate-900"><summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-semibold text-red-700 dark:text-red-300 [&::-webkit-details-marker]:hidden"><X size={15} />Reject report<ChevronDown size={15} className="ml-auto group-open:rotate-180" /></summary><div className="space-y-3 border-t border-red-100 p-3 dark:border-red-900"><p className="text-xs leading-5 text-slate-600 dark:text-slate-300">Reject only when the report should not proceed. If another agency should handle it, transfer the report instead.</p><label className="block text-sm font-medium text-slate-800 dark:text-slate-100">Reason (required)<textarea id="incident-rejection-reason" value={rejectionReason} onChange={event => setRejectionReason(event.target.value)} maxLength={1000} rows={3} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-3 text-sm dark:border-slate-600 dark:bg-slate-800" placeholder="Explain why this report cannot proceed" /></label>{formErrors.notes && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{formErrors.notes}</p>}<button type="button" disabled={updating || !rejectionReason.trim()} onClick={() => void handleUpdateStatus('reject')} className="min-h-10 rounded-lg bg-red-700 px-3 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50">Review rejection</button></div></details>}
    {formErrors.status && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{formErrors.status}</p>}
  </section>;

  return (
    <div className="incident-detail-layout incident-detail-readable mx-auto w-full min-w-0 max-w-[1480px] p-4 dark:bg-slate-950 sm:p-6 xl:px-8">
      {/* Header */}
      <div className="mb-2 flex items-center gap-2 px-1 text-xs text-slate-500 dark:text-slate-400">
        <span>Incidents</span><span aria-hidden="true" className="text-slate-300">›</span><span className="font-medium text-slate-700 dark:text-slate-200">Incident details</span>
      </div>


      <section className="w-full rounded-t-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="px-4 py-4 sm:px-5 sm:py-5">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="flex min-w-0 items-start gap-3">
              <button
                onClick={() => navigate('/incidents')}
                aria-label="Back to incidents"
                className="mt-0.5 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 shadow-sm transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-blue-700 dark:hover:bg-blue-900/30"
              >
                <ArrowLeft size={22} />
              </button>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h1 className="min-w-0 truncate text-2xl font-bold tracking-tight text-slate-950 dark:text-white sm:text-[28px]">
                    {getIncidentReference(incident)}
                  </h1>
                  <span className="text-xs font-medium uppercase tracking-[0.12em] text-slate-400 dark:text-slate-500">Incident record</span>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <ContextHint
                    title={agencyDisplayTitle}
                    description={agencyDisplayDescription}
                    ariaLabel={`Explain agency tag: ${agencyDisplayLabel}`}
                  >
                    <span className={`inline-flex min-h-7 items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold ${isRejected && !officialAgency.isApproved ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' : officialAgency.badgeClass}`}>
                      {!officialAgency.isApproved && !isRejected && <HelpCircle size={13} aria-hidden="true" />}
                      {agencyDisplayLabel}
                    </span>
                  </ContextHint>
                  {!isRejected && !officialAgency.isApproved && recommendedAgency?.isApproved && (
                    <ContextHint
                      title="Agent K agency recommendation"
                      description={`${recommendedAgency.fullLabel} is suggested from the available report evidence. This is advisory and does not change the official agency or assign a station.`}
                      ariaLabel={`Explain Agent K recommendation for ${recommendedAgency.shortLabel}`}
                    >
                      <span className="inline-flex min-h-7 items-center gap-1.5 rounded-lg bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700 ring-1 ring-inset ring-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:ring-blue-800">
                        <BrainCircuit size={13} aria-hidden="true" />
                        Suggests {recommendedAgency.shortLabel}
                      </span>
                    </ContextHint>
                  )}

                  <ContextHint
                    title={statusHint.title}
                    description={statusHint.description}
                    ariaLabel={`Explain ${currentStatus.label} status`}
                  >
                    <span className={`inline-flex min-h-7 items-center rounded-lg px-2.5 py-1 text-xs font-semibold ${currentStatus.badge}`}>
                      {currentStatus.label}
                    </span>
                  </ContextHint>
                  {assignedTeamLabel && <span className="inline-flex min-h-7 items-center rounded-lg bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-900 dark:bg-blue-950 dark:text-blue-200">
                    {assignedTeamLabel}{primaryOperationallyReleased ? ' · Released' : ''}
                  </span>}
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                    <Clock size={13} aria-hidden="true" /> Reported {formatIncidentAge(incident.created_at)}
                  </span>
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2 lg:pt-0.5">
              {canReopenIncident && scope.role === 'Admin' && (
                <button
                  onClick={handleReopenIncident}
                  disabled={reopening}
                  className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-amber-200 px-3 py-2 text-sm font-semibold text-amber-700 shadow-sm transition hover:bg-amber-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 disabled:cursor-not-allowed disabled:opacity-60 dark:border-amber-800 dark:text-amber-300 dark:hover:bg-amber-900/20"
                  title="Unlock incident for editing (Admin only)"
                >
                  {reopening ? <Loader2 size={16} className="animate-spin" /> : <Unlock size={16} />}
                  Re-open
                </button>
              )}
              <button
                onClick={handleRefresh}
                disabled={loading}
                className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-blue-200 px-3.5 py-2 text-sm font-semibold text-blue-700 transition-colors hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60 dark:border-blue-700 dark:text-blue-300 dark:hover:bg-blue-900/30"
              >
                <RefreshCcw size={16} />
                Refresh
              </button>
              {lastRefreshed && <span className="hidden text-xs text-slate-500 dark:text-slate-400 xl:inline">Updated {lastRefreshed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}
            </div>
          </div>
          <div className="mt-4 grid gap-2 border-t border-slate-100 pt-4 text-xs dark:border-slate-800 sm:grid-cols-2">
            <div className="flex min-w-0 items-center gap-2 rounded-xl bg-slate-50 px-3 py-2.5 text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
              <Building2 size={15} className="shrink-0 text-slate-400 dark:text-slate-500" />
              <span className="shrink-0 font-semibold text-slate-500 dark:text-slate-400">Response unit</span>
              <span className="truncate font-medium text-slate-800 dark:text-slate-100">{assignedStation ? `${assignedStation.agencies?.short_name?.toUpperCase() || ''} · ${assignedStation.name}` : officialAgency.isApproved ? officialAgency.fullLabel : isRejected ? 'Not dispatched (report rejected)' : 'Agency not assigned'}</span>
            </div>
            <div className="flex min-w-0 items-center gap-2 rounded-xl bg-slate-50 px-3 py-2.5 text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
              <MapPin size={15} className="shrink-0 text-slate-400 dark:text-slate-500" />
              <span className="shrink-0 font-semibold text-slate-500 dark:text-slate-400">Incident location</span>
              <span className="truncate font-medium text-slate-800 dark:text-slate-100">{incident.location_address || 'Location not recorded'}</span>
            </div>
          </div>
        </div>
      </section>
      <section aria-label="Incident reference card" className="sticky top-0 z-20 mb-5 rounded-b-2xl border border-t-0 border-slate-200 bg-slate-50 px-3 py-2.5 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:px-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div role="tablist" aria-label="Incident details" className="grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-700 dark:bg-slate-950 sm:flex sm:w-fit">
              {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  id={`incident-tab-${tab.id}`}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={(event) => handleTabKeyDown(event, tab.id)}
                  role="tab"
                  aria-selected={isActive}
                  aria-controls={`incident-panel-${tab.id}`}
                  tabIndex={isActive ? 0 : -1}
                  className={`flex min-h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:focus-visible:ring-blue-300 ${isActive
                    ? 'bg-white text-blue-700 shadow-sm ring-1 ring-inset ring-slate-200 dark:bg-blue-900/60 dark:text-blue-200 dark:ring-blue-400/50'
                    : 'text-slate-600 hover:bg-white hover:text-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white'
                    }`}
                >
                  <Icon size={15} />
                  {tab.label}
                  {!!tab.badge && <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${isActive ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-200' : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300'}`}>{tab.badge}</span>}
                </button>
              );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" aria-expanded={quickDetailsIncidentId === incident.id} aria-controls="incident-quick-details"
                onClick={() => setQuickDetailsIncidentId(current => current === incident.id ? null : incident.id)}
                className="group inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 shadow-sm hover:border-blue-300 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:border-blue-600">
                <FileText size={15} aria-hidden="true" /> Quick incident details
                <ChevronDown size={15} className="group-aria-expanded:rotate-180" aria-hidden="true" />
              </button>
              {activeTab !== 'overview' && <button
              type="button"
              onClick={openResidentConversation}
              disabled={!incident.reporter_id || isRejected}
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-blue-200 bg-white px-3.5 py-2 text-xs font-semibold text-blue-700 shadow-sm transition hover:border-blue-300 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-blue-800 dark:bg-slate-900 dark:text-blue-300 dark:hover:bg-blue-900/30"
              title={isRejected ? 'Reopen this rejected report to resume resident follow-up' : incident.reporter_id ? 'Open the resident conversation' : 'This report has no signed-in resident account'}
            >
              <Send size={15} aria-hidden="true" />
              Ask reporter
              </button>}
            </div>
          </div>
        <div id="incident-quick-details" hidden={quickDetailsIncidentId !== incident.id}>
        {quickDetailsIncidentId === incident.id && <div className={`mt-2.5 grid max-h-[min(32vh,16rem)] gap-3 overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 ${mediaItems.length ? 'lg:grid-cols-[minmax(0,3fr)_minmax(11rem,1fr)]' : ''}`}>
          <dl className="grid min-w-0 gap-3 break-words sm:grid-cols-3">
            <div className="min-w-0">
              <dt className="font-semibold">Incident location</dt>
              <dd>{incident.location_address || 'Address not recorded'}</dd>
              {incident.latitude != null && incident.longitude != null && (
                <dd className="text-xs tabular-nums text-slate-500 dark:text-slate-400">{Number(incident.latitude).toFixed(6)}, {Number(incident.longitude).toFixed(6)}</dd>
              )}
            </div>
            <div className="min-w-0"><dt className="font-semibold">Description</dt><dd className="whitespace-pre-wrap">{incident.description || 'No written description provided.'}</dd></div>
            <div className="min-w-0">
              <dt className="font-semibold">Reporter</dt>
              <dd>{incident.reporter_name || 'Anonymous'}{incident.reporter_age ? `, age ${incident.reporter_age}` : ''}</dd>
              {(incident.reporter_phone || incident.reporter?.phone_number) && <dd>{incident.reporter_phone || incident.reporter?.phone_number}</dd>}
              {incident.reporter?.email && <dd>{incident.reporter.email}</dd>}
            </div>
          </dl>
          {mediaItems.length > 0 && <div className="border-t border-slate-200 pt-2 dark:border-slate-700 lg:border-l lg:border-t-0 lg:pl-3 lg:pt-0">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold">Photos and videos</h3>
              <button type="button" onClick={() => setSelectedEvidenceIndex(0)} className="min-h-8 shrink-0 rounded px-1.5 text-xs font-semibold text-blue-700 focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-300">View all ({mediaItems.length})</button>
            </div>
            <div className="flex flex-wrap gap-2">
              {mediaItems.slice(0, 3).map((item, index) => (
                <button key={`${item.url}-${index}`} type="button" onClick={() => setSelectedEvidenceIndex(index)} aria-label={`Preview ${item.type === 'video' ? 'video' : 'photo'} ${index + 1}`} className="h-12 w-14 overflow-hidden rounded-md border border-slate-200 bg-slate-100 focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700 dark:bg-slate-800">
                  {item.type === 'video' ? <span className="text-xs font-semibold">▶ Video</span> : <img src={item.url} alt="" loading="lazy" className="h-full w-full object-cover" />}
                </button>
              ))}
            </div>
          </div>}
        </div>}
        </div>
      </section>

      {incidentError && (
        <div role="alert" className="mb-4 flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-200">
          <span>{incidentError}</span>
          <button type="button" onClick={handleRefresh} className="min-h-10 rounded-lg border border-red-300 px-3 font-semibold hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:border-red-700 dark:hover:bg-red-900/40">Retry</button>
        </div>
      )}

        <div id={`incident-panel-${activeTab}`} role="tabpanel" aria-labelledby={`incident-tab-${activeTab}`} tabIndex={0} className={`grid min-w-0 grid-cols-1 gap-6 ${(activeTab === 'overview' || activeTab === 'reports' || activeTab === 'management') ? 'incident-detail-columns' : ''}`}>
        {/* Main Content */}
        <div className="min-w-0 space-y-4">
          {showNonEmergencyReview && ['overview', 'management'].includes(activeTab) && <NonEmergencyReviewCard
            reason={agentKAssessmentViewsAdmin!.overview!}
            canReject={canRejectReport}
            busy={updating}
            onReview={() => { setActiveTab('overview'); window.setTimeout(() => { const evidence = document.getElementById('incident-evidence'); evidence?.scrollIntoView({ behavior: 'smooth', block: 'start' }); evidence?.focus({ preventScroll: true }); }, 0); }}
            onReject={() => void handleUpdateStatus('reject', undefined, '')}
            onDismiss={() => setDismissedNonEmergencyAssessment(nonEmergencyAssessmentKey)}
          />}
          {activeTab === 'overview' && updateError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200">{updateError}</p>}
          {activeTab === 'conversation' && <div className="incident-conversation-grid grid min-w-0 grid-cols-1 gap-4">
            <IncidentTeamChat key={`team:${incident.id}:${scope.userId}`} incidentId={incident.id} readOnly={conversationReadOnly} />
            <IncidentConversation key={`${incident.id}:${scope.userId}`} incidentId={incident.id} actorId={scope.userId} reporterId={incident.reporter_id} readOnly={conversationReadOnly} focusRequest={conversationFocusRequest} draft={conversationDraft} onDraftChange={setConversationDraft} />
          </div>}
          {(activeTab === 'overview' || activeTab === 'management' || activeTab === 'backups') && <IncidentIntakePanel key={`intake:${incident.id}`} incidentId={incident.id}
            actorId={scope.userId} stationId={scope.stationId} isMain={scope.role === 'Admin'} accountRole={scope.role}
            operationallyAssigned={!!incident.assigned_station_id || ['assigned','responding','in_progress'].includes(incident.status)}
            teamAssigned={assignedOfficerIds.length > 0}
            assignedTeamLabel={assignedTeamLabel}
            assignedStationName={assignedStation?.name}
            actionsDisabled={supportActionsLocked}
            operationallyReleased={primaryOperationallyReleased}
            stations={assignableStations.filter((station) => !availableAgencies.some((agency) => agency.id === station.agency_id && agency.routing_role === 'support'))} onChanged={() => { void loadIncident(); void loadAssignmentHistory(); }}
            onAssign={(station) => { setSelectedAgencyType(station.agency); setSelectedStationId(station.id); setStationAssignmentIntent('explicit'); setNewStatus('assigned'); setActiveTab('management'); }}
            onLoaded={setIntakeReview}
            onChat={activeTab !== 'overview' ? openResidentConversation : undefined}
            onCollaborate={() => setActiveTab('backups')}>
            {activeTab !== 'backups' && <IncidentPriorityPanel key={`priority:${incident.id}`} incidentId={incident.id} actorId={scope.userId} disabled={supportActionsLocked} onChanged={() => { void loadIncident(); void loadAssignmentHistory(); }} />}
          </IncidentIntakePanel>}
          {activeTab === 'overview' && (
            <>
              {hasAssignmentStatusConflict && (
                <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-900/20" aria-labelledby="assignment-conflict-title" role="alert">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 items-start gap-3">
                      <AlertTriangle size={20} className="mt-0.5 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
                      <div>
                        <h2 id="assignment-conflict-title" className="text-sm font-semibold text-amber-950 dark:text-amber-100">Status does not match the response assignment</h2>
                        <p className="mt-1 text-sm leading-5 text-amber-900 dark:text-amber-200">
                          {assignedStation?.name || 'A response unit'} is assigned while this incident remains Pending. Review the response plan before further updates.
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <button type="button" onClick={() => openResponseManagement('assigned')} className="min-h-11 rounded-lg bg-amber-700 px-3 py-2 text-sm font-semibold text-white hover:bg-amber-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500">Confirm station assignment</button>
                      <button type="button" onClick={() => openResponseManagement()} className="min-h-11 rounded-lg border border-amber-400 bg-white px-3 py-2 text-sm font-semibold text-amber-900 hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 dark:bg-transparent dark:text-amber-100 dark:hover:bg-amber-900/30">Review assignment</button>
                    </div>
                  </div>
                </section>
              )}
              <section id="incident-evidence" aria-labelledby="incident-narrative-title" tabIndex={-1} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
                <div className="mb-3 flex items-center justify-between gap-3">
                   <h2 id="incident-narrative-title" className="text-base font-semibold text-slate-800 dark:text-white flex items-center gap-2">
                    <FileText size={20} />
                    Incident narrative
                  </h2>
                  <div className="flex items-center gap-2">
                    <span className="text-xs px-2 py-1 bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 rounded">From Reporter</span>
                    {!isLocked && <button type="button" onClick={handleUploadMedia} disabled={uploadingMedia} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                      {uploadingMedia ? <Loader2 size={14} className="animate-spin" /> : <ImageIcon size={14} />} Add media
                    </button>}
                  </div>
                </div>
                <p className="text-slate-700 dark:text-slate-300 whitespace-pre-wrap">{incident.description || 'No written description provided.'}</p>

                {mediaItems.length > 0 && (
                  <div className="mt-4 border-t border-slate-200 pt-4 dark:border-slate-700">
                    <div className="mb-2 flex items-center justify-between">
                      <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400"><ImageIcon size={14} /> Photos and videos</p>
                      <button type="button" onClick={() => setSelectedEvidenceIndex(0)} className="min-h-10 rounded-lg px-2 text-xs font-semibold text-blue-600 hover:bg-blue-50 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-400 dark:hover:bg-blue-900/20">View all</button>
                    </div>
                    <div className="grid max-w-3xl grid-cols-2 items-start gap-3 sm:grid-cols-3 lg:grid-cols-4">
                      {mediaItems.slice(0, 3).map((item, index) => (
                        <button key={`${item.url}-${index}`} type="button" onClick={() => setSelectedEvidenceIndex(index)} aria-label={`Open evidence ${index + 1} of ${mediaItems.length}`} className="group overflow-hidden rounded-lg border border-slate-200 bg-slate-100 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700 dark:bg-slate-900">
                          <span className="relative block aspect-square overflow-hidden">
                            {item.type === 'video' ? <video src={item.url} muted playsInline preload="metadata" className="h-full w-full object-cover" /> : <img src={item.url} alt={`Photo attachment ${index + 1}`} className="h-full w-full object-cover transition-transform group-hover:scale-105" />}
                            {item.provenance && (
                              <span className="absolute inset-x-1 top-1"><ReportPhotoProvenance provenance={item.provenance} /></span>
                            )}
                          </span>
                          {(item.type === 'video' || item.receivedAt || item.capturedAt) && (
                            <span className="block bg-slate-950 px-2.5 py-2 text-sm leading-snug tabular-nums text-white">
                              {item.type === 'video' && <span className="block font-semibold">▶ Video</span>}
                              <ReportMediaTimestamp receivedAt={item.receivedAt} capturedAt={item.capturedAt} compact />
                            </span>
                          )}
                        </button>
                      ))}
                      {mediaItems.length > 3 && <button type="button" onClick={() => setSelectedEvidenceIndex(3)} aria-label={`Open evidence 4 of ${mediaItems.length}`} className="flex aspect-square items-center justify-center rounded-lg border border-slate-200 bg-slate-100 text-center text-sm font-semibold text-slate-700 hover:bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800">+{mediaItems.length - 3} more</button>}
                    </div>
                  </div>
                )}

                {/* Casualties Information */}
                {(incident.casualties_category || incident.casualties_count) && (
                  <div className="mt-4 p-4 bg-red-50 dark:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-800">
                    <h3 className="text-sm font-medium text-red-800 dark:text-red-200 mb-2 flex items-center gap-2">
                      <Users size={16} />
                      Casualties/Affected Persons
                    </h3>
                    <div className="space-y-2">
                      {incident.casualties_category && (
                        <div>
                          <span className="text-xs text-red-600 dark:text-red-400">Category: </span>
                          <span className="text-sm font-medium text-red-700 dark:text-red-300">
                            {incident.casualties_category}
                          </span>
                        </div>
                      )}
                      {incident.casualties_count && (
                        <div>
                          <span className="text-xs text-red-600 dark:text-red-400">Specific Count: </span>
                          <span className="text-sm font-medium text-red-700 dark:text-red-300">
                            {incident.casualties_count} person{incident.casualties_count !== 1 ? 's' : ''}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                )}
                <div className="mt-4 flex flex-col items-start gap-3 border-t border-slate-200 pt-3 dark:border-slate-700 sm:flex-row sm:items-start">
                  {incident.reporter_id && !isRejected && <button type="button" onClick={openResidentConversation} className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:ring-2 focus-visible:ring-blue-500"><MessageCircle size={16} aria-hidden="true" /> Open conversation</button>}
                  <details className="min-w-0 flex-1">
                    <summary className="min-h-10 cursor-pointer py-2 text-sm font-semibold text-slate-700 dark:text-slate-200">Resident report history</summary>
                    <div className="mt-2">{renderResidentReportHistory()}</div>
                  </details>
                </div>
              </section>

              <section id="agentk-advisory" className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800" aria-labelledby="agentk-quick-summary-title">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 id="agentk-quick-summary-title" className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white"><BrainCircuit size={19} aria-hidden="true" /> Agent K advisory</h2>
                    <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{supportActionsLocked ? 'Saved assessment for this incident.' : 'Review these findings before deciding on a response.'}</p>
                  </div>
                  {!supportActionsLocked && <button type="button" disabled={refreshingDispatchRecommendation} onClick={async () => { if (!await refreshDispatchRecommendation()) setAgentKAssessmentError('Reanalysis was not confirmed. Retry when connected.'); }} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-blue-200 px-3 text-sm font-semibold text-blue-700 disabled:opacity-50 dark:border-blue-800 dark:text-blue-300"><RefreshCw size={15} className={refreshingDispatchRecommendation ? 'animate-spin' : ''} />{refreshingDispatchRecommendation ? 'Reanalyzing…' : 'Reanalyze report'}</button>}
                </div>
                {agentKAssessmentLoading && <p role="status" className="text-sm text-slate-500">Refreshing assessment…</p>}
                {agentKAssessmentError && <p role="alert" className="mb-3 text-sm text-amber-800 dark:text-amber-200">{agentKAssessmentError}</p>}
                {agentKAssessmentViewsAdmin ? <ResponseRequirementsPanel
                  assessment={agentKAssessmentViewsAdmin.response_requirements}
                  evidence={agentKAssessmentViewsAdmin}
                  residentDescription={incident.description}
                  historical={supportActionsLocked}
                  onAskQuestion={!supportActionsLocked && incident.reporter_id ? prepareAdvisoryQuestion : undefined}
                  onReviewResponse={!supportActionsLocked ? () => setActiveTab('management') : undefined}
                  onViewEvidence={mediaItems.length ? () => setSelectedEvidenceIndex(0) : undefined}
                /> : !aiReport && !agentKAssessmentLoading && <p className="text-sm text-slate-600 dark:text-slate-300">No Agent K assessment is available for this incident yet.</p>}
                {agentKAssessmentViewsAdmin && (
                  <details id="agentk-assessment-details" className="mt-4 rounded-lg border border-slate-200 dark:border-slate-700">
                    <summary className="min-h-11 cursor-pointer rounded-lg px-3 py-3 text-sm font-semibold text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-slate-700/50">Evidence and assessment details</summary>
                    <div className="space-y-4 border-t border-slate-200 px-3 py-4 dark:border-slate-700">
                      {agentKAssessmentViewsAdmin.response_requirements && <ResponseAssessmentSources assessment={agentKAssessmentViewsAdmin.response_requirements} />}
                      {/* Findings for each attachment */}
                      {(agentKAssessmentViewsAdmin.photo_findings?.length ?? 0) > 0 && (
                        <div>
                          <span className="text-sm text-slate-500 dark:text-slate-400 block mb-2">Evidence for each attachment</span>
                          <ul className="space-y-2">
                            {agentKAssessmentViewsAdmin.photo_findings!.map((finding, photoIndex) => (
                              <li key={finding.media_id} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-sm font-semibold text-slate-700 dark:text-slate-300">Attachment {photoIndex + 1}</span>
                                  <span className={`text-[11px] font-bold uppercase tracking-wide ${finding.accepted ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                                    {finding.accepted ? 'Observation available' : 'Could not assess'}
                                  </span>
                                </div>
                                {finding.headline && <p className="mt-1 text-sm font-medium text-slate-800 dark:text-slate-200">{formatAssessmentText(finding.headline)}</p>}
                                {finding.grounded_description && formatAssessmentText(finding.grounded_description) !== formatAssessmentText(finding.headline) && <p className="mt-0.5 text-sm leading-5 text-slate-600 dark:text-slate-300">{formatAssessmentText(finding.grounded_description)}</p>}
                                {finding.image_quality && <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">Attachment clarity: {formatAssessmentText(finding.image_quality)}</p>}
                                {(finding.incident_signals?.length ?? 0) > 0 && (
                                  <details className="mt-2 text-xs text-slate-600 dark:text-slate-300"><summary className="cursor-pointer font-medium">Image category details</summary><p className="mt-1">Model scores describe image categories, not the chance that the report is true.</p><ul className="mt-2 flex flex-wrap gap-2">
                                    {finding.incident_signals!.map(([type, conf]) => (
                                      <li key={type} className="rounded bg-slate-100 px-2 py-1 text-[11px] text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                                        {formatAssessmentLabel(type)} · {Math.round(conf * 100)}%
                                      </li>
                                    ))}
                                  </ul></details>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {/* Version history */}
                      {(agentKAssessment?.assessments?.length ?? 0) > 0 && (
                        <div className="border-t border-slate-100 pt-3 dark:border-slate-700">
                          <span className="text-sm text-slate-500 dark:text-slate-400 block mb-2">Assessment version history</span>
                          <ul className="space-y-1">
                            {agentKAssessment!.assessments!.map((record) => (
                              <li key={record.assessment_version} className="flex items-center gap-2 text-sm">
                                <span className="font-mono text-xs text-slate-500 dark:text-slate-400">v{record.assessment_version}</span>
                                {record.is_current && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">Current</span>}
                                {!record.is_current && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-500 dark:bg-slate-700 dark:text-slate-300">Superseded</span>}
                                {record.created_at && <span className="text-xs text-slate-600 dark:text-slate-300">{formatDate(record.created_at)}</span>}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      <details className="rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700">
                        <summary className="cursor-pointer rounded py-1 text-sm font-medium text-slate-800 dark:text-slate-100">Additional Agent K notes</summary>
                        <div className="mt-3 space-y-4">
                          {agentKAssessmentViewsAdmin.overview && <p className="text-sm leading-6 text-slate-700 dark:text-slate-200">{formatAssessmentText(agentKAssessmentViewsAdmin.overview)}</p>}
                          <dl className="grid gap-3 rounded-lg bg-slate-50 p-3 text-sm sm:grid-cols-2 dark:bg-slate-900/40">
                            <div><dt className="text-slate-600 dark:text-slate-300">Incident type suggested</dt><dd className="mt-1 font-medium text-slate-900 dark:text-white">{formatIncidentType(agentKAssessmentViewsAdmin.likely_incident_type || '')}</dd></div>
                            <div><dt className="text-slate-600 dark:text-slate-300">Emergency assessment</dt><dd className="mt-1 font-medium text-slate-900 dark:text-white">{formatAssessmentLabel(agentKAssessmentViewsAdmin.emergency_state || '')}</dd></div>
                            <div><dt className="text-slate-600 dark:text-slate-300">Evidence confidence</dt><dd className="mt-1 font-medium capitalize text-slate-900 dark:text-white">{agentKAssessmentViewsAdmin.confidence || 'Unknown'}</dd></div>
                            {!agentKAssessmentViewsAdmin.response_requirements && <>
                              <div><dt className="text-slate-600 dark:text-slate-300">Recorded urgency</dt><dd className="mt-1 font-medium text-slate-900 dark:text-white">{getAssessmentUrgency(agentKAssessmentViewsAdmin.urgency).label}</dd></div>
                              {agentKAssessmentViewsAdmin.severity != null && <div><dt className="text-slate-600 dark:text-slate-300">Apparent impact</dt><dd className="mt-1 font-medium text-slate-900 dark:text-white">{formatAssessmentImpact(agentKAssessmentViewsAdmin.severity)}</dd></div>}
                            </>}
                          </dl>
                          {/* Reasoning */}
                          {(agentKAssessmentViewsAdmin.reasoning?.length ?? 0) > 0 && (
                            <div>
                              <span className="text-sm text-slate-500 dark:text-slate-400 block mb-2">Why this assessment reached its conclusion</span>
                              <ul className="space-y-2">
                                {agentKAssessmentViewsAdmin.reasoning!.map((reason, idx) => (
                                  <li key={idx} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
                                    <p className="text-sm font-semibold text-slate-900 dark:text-white">{formatAssessmentText(reason.conclusion)}</p>
                                    {reason.explanation && <p className="mt-0.5 text-sm leading-5 text-slate-600 dark:text-slate-300">{formatAssessmentText(reason.explanation)}</p>}
                                    {(reason.evidence?.length ?? 0) > 0 && (
                                      <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">Evidence: {reason.evidence.map(formatAssessmentText).join(', ')}</p>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {/* Alternative interpretations */}
                          {(agentKAssessmentViewsAdmin.alternative_interpretations?.length ?? 0) > 0 && (
                            <div>
                              <span className="text-sm text-slate-500 dark:text-slate-400 block mb-2">Alternative interpretations</span>
                              <ul className="flex flex-wrap gap-2">
                                {agentKAssessmentViewsAdmin.alternative_interpretations!.map((alt, idx) => (
                                  <li key={idx} className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">{formatAssessmentText(alt)}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {/* Verification flags */}
                          {(agentKAssessmentViewsAdmin.verification_flags?.length ?? 0) > 0 && (
                            <div>
                              <span className="text-sm text-slate-500 dark:text-slate-400 block mb-2">Information to verify</span>
                              <ul className="space-y-2">
                                {agentKAssessmentViewsAdmin.verification_flags!.map((flag, idx) => (
                                  <li key={idx} className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 dark:border-amber-800 dark:bg-amber-900/20">
                                    <p className="text-sm font-medium text-slate-800 dark:text-slate-200">{formatAssessmentText(flag.message)}</p>
                                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                      {formatAssessmentLabel(flag.code)}{flag.confidence ? ` · ${flag.confidence} confidence` : ''}
                                    </p>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {/* Conflicts / contradictions */}
                          {(agentKAssessmentViewsAdmin.contradictions?.length ?? 0) > 0 && (
                            <div>
                              <span className="text-sm text-slate-500 dark:text-slate-400 block mb-2">Contradictions to resolve</span>
                              <ul className="space-y-1">
                                {agentKAssessmentViewsAdmin.contradictions!.map((item, idx) => (
                                  <li key={idx} className="text-sm text-red-800 dark:text-red-200">· {formatAssessmentText(item)}</li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {/* Agent K recommendations */}
                          {(agentKAssessmentViewsAdmin.recommended_admin_actions?.length ?? 0) > 0 && (
                            <div>
                              <span className="text-sm text-slate-500 dark:text-slate-400 block mb-2">Suggested actions</span>
                              <ul className="space-y-1">
                                {agentKAssessmentViewsAdmin.recommended_admin_actions!.map((action, idx) => (
                                  <li key={idx} className="text-sm text-slate-700 dark:text-slate-200">→ {formatAssessmentText(action)}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {(agentKAssessmentViewsAdmin.responder_considerations?.length ?? 0) > 0 && (
                            <div>
                              <span className="text-sm text-slate-500 dark:text-slate-400 block mb-2">Responder considerations</span>
                              <ul className="space-y-1">
                                {agentKAssessmentViewsAdmin.responder_considerations!.map((item, idx) => (
                                  <li key={idx} className="text-sm text-slate-700 dark:text-slate-200">· {formatAssessmentText(item)}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {[
                            { title: 'Supporting context', items: agentKAssessmentViewsAdmin.supporting_context },
                            { title: 'Questions recorded at the time', items: supportActionsLocked ? agentKAssessmentViewsAdmin.questions_to_improve_confidence : undefined },
                          ].map(({ title, items }) => items?.length ? (
                            <div key={title}>
                              <h3 className="mb-1 text-sm font-medium text-slate-900 dark:text-white">{title}</h3>
                              <ul className="ml-5 list-disc space-y-1 text-sm leading-6 text-slate-700 dark:text-slate-200">
                                {items.map((item, index) => <li key={index}>{formatAssessmentText(item)}</li>)}
                              </ul>
                            </div>
                          ) : null)}
                        </div>
                      </details>
                    </div>
                  </details>
                )}
                {!agentKAssessmentViewsAdmin && aiReport && <details className="mt-4 text-sm text-slate-700 dark:text-slate-200"><summary className="cursor-pointer font-semibold">Earlier assessment record</summary><p className="mt-2">{aiReport.summary}</p><p className="mt-2">Recorded apparent impact · {formatAssessmentImpact(aiReport.severity)}</p></details>}
              </section>

            </>
          )}

{activeTab === 'reports' && (
            <>
              <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800" aria-labelledby="final-report-title">
                {isRejected ? (
                  <div role="status" className="rounded-lg border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-900">
                    <h2 id="final-report-title" className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white"><FileText size={20} />Final report not applicable</h2>
                    <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">This report was rejected before dispatch. The rejection reason and recorded history are its disposition; there is no response final report to prepare or publish.</p>
                  </div>
                ) : <>
                <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 dark:border-slate-700 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <h2 id="final-report-title" className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
                    <FileText size={20} />
                      Official final report
                    </h2>
                    <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{finalReport
                      ? finalReport.approved_by_user_id ? 'Official record approved by the responsible station’s Chief.' : 'Previously published report. Historical approval details are shown only when recorded.'
                      : reportPermissions.explanation}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowEnhancedReportModal(true)}
                    className={`flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${isLocked
                      ? 'bg-slate-600 hover:bg-slate-700'
                      : 'bg-blue-600 hover:bg-blue-700'
                      }`}
                  >
                    {isLocked ? <FileText size={16} /> : <Edit3 size={16} />}
                    {isLocked ? 'View official report' : draftReport ? openDraftLabel : !reportPermissions.canPrepareDraft ? 'View report' : 'Start final report'}
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3 py-4 sm:grid-cols-3" aria-label="Final report workflow status">
                  {[
                    { label: '1. Working report', complete: Boolean(draftReport || finalReport), active: !finalReport && !draftReport },
                    { label: '2. Desk review', complete: Boolean(finalReport || draftReadyForApproval), active: !finalReport && Boolean(draftReport) && !draftReadyForApproval },
                    { label: reportPermissions.canApprovePublish ? '3. Approve and publish' : '3. Chief approval and publication', complete: Boolean(finalReport), active: !finalReport && draftReadyForApproval }
                  ].map((step) => (
                    <div key={step.label} className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${step.active
                      ? 'border-blue-300 bg-blue-50 font-semibold text-blue-800 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-200'
                      : step.complete
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-200'
                        : 'border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-400'
                      }`}>
                      {step.complete ? <CheckCircle2 size={16} /> : <span className="h-4 w-4 rounded-full border border-current" aria-hidden="true" />}
                      {step.label}
                    </div>
                  ))}
                </div>

                {finalReport ? (
                  <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
                    <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 dark:border-slate-700">
                      <div>
                        <span className="inline-flex rounded-full bg-emerald-100 px-2 py-1 text-xs font-semibold text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">Published record</span>
                        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Published {formatDate(finalReport.completed_at)}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleExportPDF()}
                        disabled={pdfExporting}
                        aria-busy={pdfExporting}
                        className="flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        <FileText size={14} />
                        {pdfExporting ? 'Exporting PDF...' : 'Export PDF'}
                      </button>
                    </div>

                    {pdfExportError && <p role="alert" className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/30 dark:text-red-200">{pdfExportError}</p>}
                    {pdfExportNotice && <p role="status" className="mb-4 break-words rounded-lg bg-blue-50 p-3 text-sm text-blue-900 dark:bg-blue-950/30 dark:text-blue-200">{pdfExportNotice}</p>}

                    <dl className="mb-5 grid gap-x-6 gap-y-3 border-b border-slate-200 pb-4 dark:border-slate-700 sm:grid-cols-2" aria-label="Report preparation and approval">
                      {reportAttributionRows(finalReport).map(([label, value]) => <div key={label}>
                        <dt className="text-xs text-slate-500 dark:text-slate-400">{label}</dt>
                        <dd className="mt-1 text-sm text-slate-800 dark:text-slate-200">{value}</dd>
                      </div>)}
                    </dl>
                    {renderPublishedReport(finalReport.report_details)}
                  </div>
                ) : draftReport ? (
                  <div className={`rounded-lg border p-4 ${draftReadyForApproval
                    ? 'border-blue-200 bg-blue-50/60 dark:border-blue-800 dark:bg-blue-900/10'
                    : 'border-amber-200 bg-amber-50/60 dark:border-amber-800 dark:bg-amber-900/10'
                    }`}>
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center gap-2">
                        <span className={`rounded-full px-2 py-1 text-xs font-semibold ${draftReadyForApproval
                          ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300'
                          }`}>
                          {draftStatusLabel}
                        </span>
                        {draftReport.draft_details?.source === 'responder' && (
                          <span className="flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            <Smartphone size={13} /> Responder submission
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        Saved {draftReport.updated_at ? formatDate(draftReport.updated_at) : 'date unavailable'}
                      </span>
                    </div>

                    <p className="mb-3 text-sm text-slate-700 dark:text-slate-300">
                      {draftReadyForApproval
                        ? (reportPermissions.canApprovePublish
                          ? 'The Desk Officer reviewed this version. Open it to approve and publish.'
                          : 'The Desk Officer reviewed this version and sent it to the Chief.')
                        : (reportPermissions.canApprovePublish
                          ? 'The Desk Officer needs to review this version before you can approve it.'
                          : 'The Desk Officer checks the field report and sends this draft to the Chief.')}
                    </p>

                    {draftReport.draft_details?.source === 'responder' && draftReport.draft_details?.title && (
                      <p className="text-sm font-semibold text-slate-800 dark:text-slate-200 mb-3">
                        {draftReport.draft_details.title}
                      </p>
                    )}

                    <div className="grid gap-3 sm:grid-cols-2">
                      {formatReportDetails(draftReport.draft_details)?.slice(0, 3).map(([key, value]) => (
                        <div key={key}>
                          <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1 uppercase text-xs">
                            {formatFieldLabel(key)}
                          </h3>
                          <div className="line-clamp-2 text-sm">
                            {renderReportValue(key, value)}
                          </div>
                        </div>
                      ))}
                      {(!draftReport.draft_details || Object.keys(draftReport.draft_details).length === 0) && (
                        <p className="text-sm text-slate-500 italic">No details entered yet.</p>
                      )}
                    </div>

                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-slate-300 px-4 py-8 text-center text-slate-500 dark:border-slate-600 dark:text-slate-400">
                    <FileText size={36} className="mx-auto mb-3 opacity-50" />
                    <p className="font-medium text-slate-700 dark:text-slate-200">No working report</p>
                    <p className="mt-1 text-sm">Start the agency report and save it before requesting review.</p>
                  </div>
                )}
                </>}
              </section>

            </>
          )}

          {activeTab === 'overview' && (
            <>
              <div className="flex items-center gap-3 px-1 pt-1" aria-hidden="true">
                <span className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400 dark:text-slate-500">Supporting context</span>
                <span className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
              </div>

              {/* Location and nearby response units */}
              <section id="incident-location" className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800" aria-labelledby="location-units-title">
                <h2 id="location-units-title" className="mb-4 flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white"><MapPin size={19} /> Location &amp; nearby response units</h2>
                <div className="grid gap-4 lg:grid-cols-[minmax(0,1.45fr)_180px]">
                  {incident.latitude != null && incident.longitude != null ? (
                    <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
                      <RouteMap incidentLat={Number(incident.latitude)} incidentLng={Number(incident.longitude)} incidentAddress={incident.location_address} stationLat={getAssignedStation()?.latitude} stationLng={getAssignedStation()?.longitude} stationName={getAssignedStation()?.name} showRoute={showRoute} onRouteLoaded={handleRouteLoaded} />
                    </div>
                  ) : <div className="flex min-h-48 items-center justify-center rounded-lg border border-dashed border-slate-300 text-sm text-slate-500 dark:border-slate-600">Map coordinates not available</div>}
                  <div className="flex flex-col">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Incident location</p>
                    <p className="mt-2 text-sm font-semibold leading-5 text-slate-900 dark:text-white">{incident.location_address || 'Address not available'}</p>
                    {incident.latitude != null && incident.longitude != null && <p className="mt-2 text-xs leading-5 text-slate-500 dark:text-slate-400">{Number(incident.latitude).toFixed(6)}, {Number(incident.longitude).toFixed(6)}</p>}
                    {incident.report_context?.occurred_at_text && <p className="mt-3 text-xs leading-5 text-slate-600 dark:text-slate-300">When it happened (resident reported)<br /><span className="font-semibold">{incident.report_context.occurred_at_text}</span></p>}
                    {incident.assigned_station_id && <p className="mt-3 text-xs leading-5 text-slate-600 dark:text-slate-300">Assigned to<br /><span className="font-semibold">{getAssignedStation()?.name || 'Station unavailable'}</span></p>}
                    <button type="button" onClick={() => { if (getAssignedStation()) setShowRoute(true); setMapView('larger'); }} className="mt-5 inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-blue-200 px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-blue-800 dark:text-blue-300 dark:hover:bg-blue-900/20"><MapPin size={14} /> Open in maps</button>
                  </div>
                </div>
                {getNearbyStations().length > 0 && <div className="mt-5">
                  <h3 className="mb-2 text-xs font-semibold text-slate-700 dark:text-slate-300">Nearby response units</h3>
                  <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[560px] text-left text-xs"><thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500 dark:bg-slate-900/60 dark:text-slate-400"><tr><th className="px-2.5 py-2 font-semibold">Unit</th><th className="px-2.5 py-2 font-semibold">Agency</th><th className="px-2.5 py-2 font-semibold">Type</th><th className="px-2.5 py-2 font-semibold">Distance</th></tr></thead><tbody className="divide-y divide-slate-200 dark:divide-slate-700">{getNearbyStations().map((station) => { const agency = station.agencies?.short_name?.toUpperCase() || '—'; const type = agency === 'PNP' ? 'Law enforcement' : agency === 'BFP' ? 'Fire & rescue' : agency === 'MDRRMO' ? 'Disaster response' : 'Response unit'; return <tr key={station.id} className="text-slate-700 dark:text-slate-200"><td className="px-2.5 py-2.5 font-medium">{station.name}</td><td className="px-2.5 py-2.5">{agency}</td><td className="px-2.5 py-2.5">{type}</td><td className="px-2.5 py-2.5">{station.distance.toFixed(1)} km</td></tr>; })}</tbody></table>
                    </div>
                  </div>
                  <button type="button" onClick={() => setMapView('larger')} className="mt-3 text-xs font-semibold text-blue-700 hover:underline dark:text-blue-300">View all units</button>
                </div>}
              </section>

              {/* Legacy map card retained for existing route details, but hidden from the overview. */}


              {/* Media is presented with the reporter narrative above. Keep this legacy
                  gallery markup mounted for its existing links/actions, but avoid showing
                  a second, duplicate media card in the overview. */}


              {/* Assigned Officers */}
              {(incident.assigned_officer_ids?.length || incident.assigned_officer_id) && (
                 <div className="bg-white dark:bg-slate-800 rounded-xl p-4 border border-slate-200 dark:border-slate-700">
                   <h2 className="text-base font-semibold text-slate-800 dark:text-white mb-3 flex items-center gap-2">
                    <UserCheck size={20} />
                    {primaryOperationallyReleased ? 'Recorded response roster (released)' : 'Primary Assigned Officers'} ({incident.assigned_officer_ids?.length || 1})
                  </h2>
                  <div className="space-y-3">
                    {(() => {
                      const assignedIds = incident.assigned_officer_ids?.length
                        ? incident.assigned_officer_ids
                        : incident.assigned_officer_id ? [incident.assigned_officer_id] : [];
                      const assignedOfficers = assignedIds
                        .map(officerId => officers.find(o => o.id === officerId))
                        .filter(Boolean) as Officer[];
                      const orderedOfficers = incident.assigned_officer_id
                        ? [
                          ...assignedOfficers.filter(o => o.id === incident.assigned_officer_id),
                          ...assignedOfficers.filter(o => o.id !== incident.assigned_officer_id)
                        ]
                        : assignedOfficers;

                      return orderedOfficers.map((officer) => (
                        <div
                          key={officer.id}
                          className="flex items-center gap-3 p-3 bg-slate-50 dark:bg-slate-700/50 rounded-lg"
                        >
                          <div className="w-10 h-10 rounded-full bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center">
                            <User size={20} className="text-blue-600 dark:text-blue-400" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="font-medium text-slate-800 dark:text-white truncate">
                              {officer.display_name || officer.email}
                            </p>
                            <p className="text-sm text-slate-500 dark:text-slate-400">
                              {officer.role}
                              {officer.phone_number && ` • ${officer.phone_number}`}
                            </p>
                            <div className="flex items-center gap-2 mt-1">
                              {(() => {
                                const officerStation = stations.find(s => s.id === officer.station_id);
                                const agencyShortName = officerStation?.agencies?.short_name;
                                const stationName = officerStation?.name;
                                return (
                                  <>
                                    {agencyShortName && (
                                      <span className="px-2 py-0.5 text-xs font-medium bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400 rounded">
                                        {agencyShortName.toUpperCase()}
                                      </span>
                                    )}
                                    {stationName && (
                                      <span className="px-2 py-0.5 text-xs font-medium bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-300 rounded">
                                        {stationName}
                                      </span>
                                    )}
                                  </>
                                );
                              })()}
                            </div>
                          </div>
                          {officer.id === incident.assigned_officer_id ? (
                            <span className="px-2 py-1 text-xs font-medium bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400 rounded">
                              Lead
                            </span>
                          ) : (
                            <span className="px-2 py-1 text-xs font-medium bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300 rounded">
                              Supporting
                            </span>
                          )}
                        </div>
                      ));
                    })()}
                    {/* Show placeholder if officers not loaded yet */}
                    {officers.length === 0 && (
                      <p className="text-sm text-slate-500 dark:text-slate-400">Loading officer details...</p>
                    )}
                  </div>
                </div>
              )}

              {/* Unit Reports from Field Officers */}
              {unitReports.length > 0 && (
                <div className="bg-white dark:bg-slate-800 rounded-xl p-4 border border-slate-200 dark:border-slate-700">
                  <h2 className="text-base font-semibold text-slate-800 dark:text-white mb-3 flex items-center gap-2">
                    <FileText size={20} />
                    Field Officer Reports ({unitReports.length})
                  </h2>
                  <div className="space-y-4">
                    {unitReports.map((report) => {
                      // Parse details - handle both string and object formats
                      let details: any = {};
                      if (report.details) {
                        if (typeof report.details === 'string') {
                          try {
                            details = JSON.parse(report.details);
                          } catch {
                            details = { raw: report.details };
                          }
                        } else {
                          details = report.details;
                        }
                      }

                      // Extract media URLs
                      let mediaUrls: string[] = [];
                      if (details.media_urls) {
                        if (typeof details.media_urls === 'string') {
                          try {
                            mediaUrls = JSON.parse(details.media_urls);
                          } catch {
                            // Try to extract URLs from the string
                            const urlMatches = details.media_urls.match(/https?:\/\/[^\s"\\]+/g);
                            if (urlMatches) mediaUrls = urlMatches;
                          }
                        } else if (Array.isArray(details.media_urls)) {
                          mediaUrls = details.media_urls;
                        }
                      }

                      return (
                        <div key={report.id} className="p-4 bg-slate-50 dark:bg-slate-700 rounded-lg">
                          <div className="flex items-center justify-between mb-2">
                            <span className="font-medium text-slate-800 dark:text-white">{report.title}</span>
                            <span className="text-xs px-2 py-1 bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 rounded">
                              {report.agency}
                            </span>
                          </div>
                          <p className="text-sm text-slate-600 dark:text-slate-400 mb-2">
                            By: {report.profiles?.display_name || 'Unknown Officer'}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            Submitted: {formatDate(report.created_at)}
                          </p>

                          {/* Formatted Details */}
                          {report.details && (
                            <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-600">
                              <div className="space-y-2 text-sm">
                                {/* Narrative */}
                                {details.narrative && (
                                  <div>
                                    <span className="font-medium text-slate-700 dark:text-slate-300">Narrative:</span>
                                    <p className="mt-1 text-slate-600 dark:text-slate-400 whitespace-pre-wrap">{details.narrative}</p>
                                  </div>
                                )}

                                {/* Suspects */}
                                {details.suspects && (
                                  <div>
                                    <span className="font-medium text-slate-700 dark:text-slate-300">Suspects:</span>
                                    <p className="mt-1 text-slate-600 dark:text-slate-400">{details.suspects}</p>
                                  </div>
                                )}

                                {/* Victims */}
                                {details.victims && (
                                  <div>
                                    <span className="font-medium text-slate-700 dark:text-slate-300">Victims:</span>
                                    <p className="mt-1 text-slate-600 dark:text-slate-400">{details.victims}</p>
                                  </div>
                                )}

                                {/* Counts */}
                                <div className="flex flex-wrap gap-4 mt-2">
                                  {details.victims_count && (
                                    <span className="text-slate-600 dark:text-slate-400">
                                      <strong>Victims:</strong> {details.victims_count}
                                    </span>
                                  )}
                                  {details.suspects_count && (
                                    <span className="text-slate-600 dark:text-slate-400">
                                      <strong>Suspects:</strong> {details.suspects_count}
                                    </span>
                                  )}
                                  {details.evidence_count && (
                                    <span className="text-slate-600 dark:text-slate-400">
                                      <strong>Evidence:</strong> {details.evidence_count}
                                    </span>
                                  )}
                                </div>

                                {/* Timestamp */}
                                {details.timestamp && (
                                  <p className="text-xs text-slate-500 dark:text-slate-400">
                                    Report Time: {new Date(details.timestamp).toLocaleString()}
                                  </p>
                                )}

                                {/* Media Gallery */}
                                {mediaUrls.length > 0 && (
                                  <div className="mt-3">
                                    <span className="font-medium text-slate-700 dark:text-slate-300 block mb-2">
                                      Attached Media ({mediaUrls.length}):
                                    </span>
                                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                                      {mediaUrls.map((url, idx) => {
                                        const isVideo = url.toLowerCase().includes('.mp4') || url.toLowerCase().includes('.mov') || url.toLowerCase().includes('.webm');
                                        return (
                                          <a
                                            key={idx}
                                            href={url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="relative group aspect-square rounded-lg overflow-hidden bg-slate-200 dark:bg-slate-600 hover:ring-2 hover:ring-blue-500 transition-all"
                                          >
                                            {isVideo ? (
                                              <div className="w-full h-full flex items-center justify-center bg-slate-800">
                                                <video
                                                  src={url}
                                                  className="w-full h-full object-cover"
                                                  muted
                                                  preload="metadata"
                                                />
                                                <div className="absolute inset-0 flex items-center justify-center bg-black/30">
                                                  <div className="w-12 h-12 rounded-full bg-white/80 flex items-center justify-center">
                                                    <div className="w-0 h-0 border-t-8 border-t-transparent border-l-12 border-l-slate-800 border-b-8 border-b-transparent ml-1"></div>
                                                  </div>
                                                </div>
                                              </div>
                                            ) : (
                                              <img
                                                src={url}
                                                alt={`Evidence ${idx + 1}`}
                                                className="w-full h-full object-cover"
                                                onError={(e) => {
                                                  (e.target as HTMLImageElement).src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="%23999"><path d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z"/></svg>';
                                                }}
                                              />
                                            )}
                                            <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/60 to-transparent p-2 opacity-0 group-hover:opacity-100 transition-opacity">
                                              <span className="text-xs text-white">
                                                {isVideo ? 'Video' : 'Photo'}
                                              </span>
                                            </div>
                                          </a>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

            </>
          )}

          {activeTab === 'management' && (
            <>
            <section className="rounded-xl border border-blue-200 bg-blue-50/60 p-4 dark:border-blue-900/60 dark:bg-blue-950/20" aria-labelledby="decision-context-title">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 id="decision-context-title" className="text-sm font-semibold text-slate-900 dark:text-white">Decision context</h2>
                  <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">{getIncidentReference(incident)} · {incident.location_address || 'Location unavailable'}</p>
                </div>
                <button type="button" onClick={() => setActiveTab('overview')} className="shrink-0 text-xs font-semibold text-blue-700 hover:text-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-300">View overview</button>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                <div><span className="block text-slate-500 dark:text-slate-400">Status</span><strong className="mt-0.5 block text-slate-900 dark:text-white">{currentStatus.label}</strong></div>
                <div><span className="block text-slate-500 dark:text-slate-400">Assessment</span><button type="button" onClick={() => { setActiveTab('overview'); window.setTimeout(() => document.getElementById('agentk-advisory')?.scrollIntoView({ behavior: 'smooth' }), 0); }} className="mt-0.5 block font-semibold text-blue-700 dark:text-blue-300">View response advisory</button></div>
                <div><span className="block text-slate-500 dark:text-slate-400">Recommendation</span><strong className="mt-0.5 block text-slate-900 dark:text-white">{recommendedAgency?.shortLabel || officialAgency.shortLabel}</strong></div>
                <div><span className="block text-slate-500 dark:text-slate-400">Evidence</span><strong className="mt-0.5 block text-slate-900 dark:text-white">{mediaItems.length} attachment{mediaItems.length === 1 ? '' : 's'}</strong></div>
              </div>
              {mediaItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedEvidenceIndex(0)}
                  aria-label={`Open evidence, ${mediaItems.length} attachment${mediaItems.length === 1 ? '' : 's'}`}
                  className="mt-3 flex w-full items-center gap-3 rounded-lg border border-blue-200/80 bg-white/70 p-2 text-left transition-colors hover:border-blue-400 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-blue-800/70 dark:bg-slate-900/30 dark:hover:bg-slate-900/60"
                >
                  <span className="relative h-14 w-16 shrink-0 overflow-hidden rounded-md bg-slate-200 dark:bg-slate-800">
                    {mediaItems[0].type === 'video' ? (
                      <video src={mediaItems[0].url} muted preload="metadata" className="h-full w-full object-cover" />
                    ) : (
                      <img src={mediaItems[0].url} alt="First incident evidence" className="h-full w-full object-cover" />
                    )}
                    {mediaItems.length > 1 && (
                      <span className="absolute inset-0 flex items-center justify-center bg-black/50 text-xs font-bold text-white">+{mediaItems.length - 1}</span>
                    )}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-slate-800 dark:text-slate-100">Open evidence preview</span>
                    <span className="mt-0.5 block text-xs text-slate-500 dark:text-slate-400">{mediaItems.length > 1 ? 'View all attachments' : 'View full-size attachment'}</span>
                    <ReportPhotoProvenance provenance={mediaItems[0].provenance} showReason />
                    {(mediaItems[0].receivedAt || mediaItems[0].capturedAt) && (
                      <span className="mt-1 block text-sm tabular-nums text-slate-600 dark:text-slate-300">
                        <ReportMediaTimestamp receivedAt={mediaItems[0].receivedAt} capturedAt={mediaItems[0].capturedAt} compact />
                      </span>
                    )}
                  </span>
                  <ImageIcon size={16} className="ml-auto shrink-0 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                </button>
              )}
              <p className="mt-3 line-clamp-2 text-xs leading-5 text-slate-700 dark:text-slate-300">{incident.description || 'No written description provided.'}</p>
            </section>
            <div className="bg-white dark:bg-slate-800 rounded-xl p-4 shadow-sm border border-slate-100 dark:border-slate-700">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <p className="text-xs font-semibold uppercase text-blue-700 dark:text-blue-300">Dispatch plan</p>
                  <h2 className="mt-0.5 text-base font-semibold text-slate-800 dark:text-white">{primaryOperationallyReleased ? 'Response record' : savedTeamAssigned ? 'Manage responders and resources' : 'Assign responders and resources'}</h2>
                </div>
              </div>

              {renderWorkflowActions()}

              {incident.status === 'pending' && (incident.assigned_station_id || initialOfficerIds.length > 0 || initialResourceIds.length > 0) && (
                <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200" role="alert">
                  <div className="flex items-start gap-2">
                    <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                    <span><strong>Assignment status needs review.</strong> This incident is Pending but already has response assignments.</span>
                  </div>
                  <button type="button" onClick={() => { setNewStatus('assigned'); setFormErrors((current) => ({ ...current, status: undefined })); }} className="ml-5 mt-2 min-h-10 rounded-lg bg-amber-700 px-3 py-1.5 font-semibold text-white hover:bg-amber-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500">Set status to Assigned</button>
                </div>
              )}

              {updateSuccess && (
                 <div className="mb-3 p-2.5 bg-green-50 dark:bg-green-900/30 border border-green-200 dark:border-green-800 rounded-lg text-green-700 dark:text-green-400 text-sm" role="status" aria-live="polite">
                  Response plan updated successfully.
                </div>
              )}

              {updateError && (
                 <div className="mb-3 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/30 dark:text-red-200" role="alert" aria-live="assertive">
                  <AlertTriangle size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <div><p className="font-semibold">Could not save changes</p><p className="mt-0.5">{updateError}</p></div>
                </div>
              )}

              <div className="flex flex-col gap-3">
                <div className="order-last">{renderAIRecommendationPanel()}</div>
                {(newStatus === 'resolved' || newStatus === 'closed') && (initialOfficerIds.length > 0 || initialResourceIds.length > 0) && (
                  <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-100">
                    <p className="font-semibold">{primaryOperationallyReleased ? 'Team released — response roster retained' : 'Teams release automatically when the response ends'}</p>
                    <p className="mt-1 text-xs leading-5">{primaryOperationallyReleased ? 'No further save or unchecking is needed. The selected names record who responded; they do not keep those officers deployed. Current availability is shown beside each name.' : 'Resolving or closing releases remaining teams automatically. Reports and response rosters are preserved.'}</p>
                  </div>
                )}

                <details className="group rounded-xl border border-slate-200 dark:border-slate-700" open={!incident.assigned_station_id}>
                  <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800 [&::-webkit-details-marker]:hidden"><Building2 size={17} />{incident.assigned_station_id ? 'Change agency or station' : 'Route to a station'}<ChevronDown size={16} className="ml-auto group-open:rotate-180" /></summary>
                  <div className="space-y-3 border-t border-slate-200 p-4 dark:border-slate-700">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="md:col-span-2"><h3 className="text-sm font-semibold text-slate-900 dark:text-white">Routing destination</h3><p className="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">Automatic routing already assigns station responsibility. Change these fields only to route the report elsewhere.</p></div>
                {/* Response Agency - explicit dispatcher choice */}
                {getSessionScope().role === 'Admin' && (
                  <div className="md:col-span-2">
                    <label htmlFor="incident-response-agency" className="block text-xs font-semibold uppercase text-slate-700 dark:text-slate-300 mb-1.5">Response agency</label>
                    <select
                      id="incident-response-agency"
                      value={selectedAgencyType}
                      onChange={(event) => {
                        const nextAgency = event.target.value;
                        const clearedPlan = Boolean(selectedStationId || selectedOfficerIds.length || selectedResourceIds.length);
                        setSelectedAgencyType(nextAgency);
                        if (nextAgency && ['pending', 'received'].includes(newStatus)) {
                          setNewStatus('assigned');
                          setFormErrors((current) => ({ ...current, status: undefined }));
                        }
                        setFormErrors((current) => ({ ...current, agency: undefined, station: undefined }));
                        const suggestedStation = stations.find(station => station.id === aiRecommendation?.recommendedStationId && station.agencies?.short_name?.toLowerCase() === nextAgency);
                        setSelectedStationId(suggestedStation?.id || null);
                        setSelectedBfpEngine(null);
                        setStationAssignmentIntent('explicit');
                        setSelectedOfficerIds([]);
                        setSelectedPrimaryOfficerId(null);
                        setSelectedResourceIds([]);
                        setStationReconciliationError(clearedPlan ? 'Response agency changed. The previous station, personnel, and resources were cleared.' : null);
                      }}
                      disabled={assignmentEditingLocked}
                      aria-invalid={Boolean(formErrors.agency)}
                      aria-describedby={formErrors.agency ? 'incident-agency-error' : 'incident-agency-help'}
                      className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white"
                    >
                      <option value="">Select an agency</option>
                      {availableAgencies.map((agency) => {
                        const code = String(agency.short_name || '').toLowerCase();
                        return agency.routing_role !== 'support' ? <option key={agency.id} value={code}>{agency.name} ({code.toUpperCase()}){aiRecommendation?.recommendedAgency === code ? ' — Agent K suggestion' : ''}</option> : null;
                      })}
                    </select>
                    {formErrors.agency && <p id="incident-agency-error" className="mt-1 text-xs text-red-600 dark:text-red-300" role="alert">{formErrors.agency}</p>}
                    <p id="incident-agency-help" className="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">{aiRecommendation?.recommendedAgency ? `Agent K suggests ${aiRecommendation.recommendedAgency.toUpperCase()}. Confirm the agency and station, then save routing.` : 'Choose the agency responsible for the response, then select its receiving station.'}</p>
                  </div>
                )}
                </div>

                {/* Station Assignment - Editable for Admin, read-only for others */}
                <div>
                  <label htmlFor="incident-assigned-station" className="block text-xs font-semibold uppercase text-slate-700 dark:text-slate-300 mb-1.5">
                    Receiving station
                    {incident.assigned_station_id && (
                      <span className="ml-2 text-xs text-green-600 dark:text-green-400">
                        ({primaryOperationallyReleased ? 'Recorded station' : 'Currently assigned'}: Station #{incident.assigned_station_id})
                      </span>
                    )}
                  </label>
                  {(() => {
                    const scope = getSessionScope();
                    const isAdmin = scope.role === 'Admin';

                    if (isAdmin) {
                      // Admin can reassign
                      return (
                        <>
                          <select
                            id="incident-assigned-station"
                             value={stationAssignmentIntent === 'keep' ? 'keep' : stationAssignmentIntent === 'auto' ? 'auto' : selectedStationId?.toString() || ''}
                             onChange={(e) => handleStationChange(e.target.value)}
                            disabled={assignmentEditingLocked}
                            aria-invalid={Boolean(formErrors.station)}
                            aria-describedby={formErrors.station ? 'incident-station-error' : undefined}
                            className={`w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white ${isLocked ? 'opacity-70 cursor-not-allowed' : ''}`}
                          >
                             <option value={incident.assigned_station_id ? 'keep' : 'auto'}>
                               {incident.assigned_station_id ? 'Keep current station' : 'Select a station'}
                             </option>
                            {stations
                              .filter(s => (selectedAgencyType ? s.agencies?.short_name?.toLowerCase() === selectedAgencyType : involvedAgencies.includes(s.agencies?.short_name?.toLowerCase())))
                              .map((station) => {
                                const isPrimary = station.agencies?.short_name?.toLowerCase() === incident.agency_type?.toLowerCase();
                                const agencyRole = incidentAgencies.find(ia =>
                                  ia.agencies?.short_name?.toLowerCase() === station.agencies?.short_name?.toLowerCase()
                                )?.role;
                                const badge = isPrimary ? '(Primary)' : agencyRole ? `(${agencyRole})` : '';
                                return (
                                  <option key={station.id} value={station.id}>
                                    {station.name} - {station.agencies?.short_name?.toUpperCase()} {badge} {station.address ? `- ${station.address}` : ''}
                                  </option>
                                );
                              })}
                            {stations.filter(s => (selectedAgencyType ? s.agencies?.short_name?.toLowerCase() === selectedAgencyType : involvedAgencies.includes(s.agencies?.short_name?.toLowerCase()))).length === 0 && (
                              <option disabled>No stations configured for this agency</option>
                            )}
                          </select>
                          {formErrors.station && <p id="incident-station-error" className="mt-1 text-xs text-red-600 dark:text-red-300" role="alert">{formErrors.station}</p>}
                          <div className="mt-1 flex items-center gap-2 text-xs">
                            <span className="text-slate-500 dark:text-slate-400">Selected Agency:</span>
                            <span className="px-2 py-0.5 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 rounded font-medium">
                              {selectedAgencyType ? selectedAgencyType.toUpperCase() : 'Not selected'}
                            </span>
                          </div>
                   {stationReconciliationError && (
                     <p role="alert" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                       {stationReconciliationError}
                     </p>
                   )}
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                             {stationAssignmentIntent === 'auto'
                               ? newStatus === 'pending' ? 'Choose a station before assigning responders.' : 'Select a station before applying an active assignment.'
                               : stationAssignmentIntent === 'keep' ? (primaryOperationallyReleased ? 'The station remains recorded for reports and history; its team is released.' : 'The current station will remain assigned.') : 'Changing station may remove incompatible responders or resources.'}
                          </p>
                        </>
                      );
                    } else {
                      // Non-admin: read-only
                      return (
                        <>
                          <div className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                            {incident.assigned_station_id ? (
                              (() => {
                                const assignedStation = stations.find(s => s.id === incident.assigned_station_id);
                                if (assignedStation) {
                                  const isPrimary = assignedStation.agencies?.short_name?.toLowerCase() === incident.agency_type?.toLowerCase();
                                  const badge = isPrimary ? '(Primary)' : '(Supporting)';
                                  return `${assignedStation.name} - ${assignedStation.agencies?.short_name?.toUpperCase()} ${badge}`;
                                }
                                return `Station #${incident.assigned_station_id}`;
                              })()
                            ) : (
                              'No station assigned yet'
                            )}
                          </div>
                          <div className="mt-1 flex items-center gap-2 text-xs">
                            <span className="text-slate-500 dark:text-slate-400">Selected Agency:</span>
                            <span className="px-2 py-0.5 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 rounded font-medium">
                              {getAgencyPresentation(incident.agency_type).shortLabel}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-slate-400">
                            Station assignment is locked. Contact admin to reassign.
                          </p>
                        </>
                      );
                    }
                  })()}
                </div>

                <div className="space-y-2 rounded-xl border border-blue-200 bg-blue-50/50 p-3 dark:border-blue-900 dark:bg-blue-950/20">
                  <p className="text-xs leading-5 text-slate-600 dark:text-slate-300">Use this only to select or change the destination. Responders and resources remain a separate manual choice.</p>
                  <button type="button" disabled={updating || assignmentEditingLocked || !routingChanged || !selectedAgencyType || !effectiveDraftStationId} onClick={() => void handleUpdateStatus('routing')} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50"><Building2 size={17} />{updating ? 'Saving…' : incident.assigned_station_id ? 'Apply routing change' : 'Route report'}</button>
                </div>
                  </div>
                </details>
                {officersError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200">{officersError}</p>}
                <div className="border-t border-slate-200 pt-4 dark:border-slate-700"><h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white"><Users size={18} />{savedTeamAssigned ? 'Manage assigned team' : 'Assign response team'}</h3><p className="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">{routingChanged || !initialStationId ? 'Save station routing before assigning the team.' : usesStationTeam ? savedTeamAssigned ? 'Choose a team and save to update the current assignment.' : `Select ${teamUi.article} to assign its vehicle, crew, and lead together.` : 'Select responders and resources manually. Save the team when ready.'}</p></div>
                {/* Agency Filter - Show for all incidents with involved agencies */}
                {incidentAgencies.length > 0 && (
                  <div>
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-600 dark:text-slate-400 mb-1.5">
                      View Officers By Agency
                    </label>
                    <select
                      value={viewAgencyFilter}
                      onChange={(e) => setViewAgencyFilter(e.target.value)}
                      className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white"
                    >
                      <option value="all">All Agencies</option>
                      {incidentAgencies.map((ia) => {
                        const isPrimary = ia.agencies?.short_name?.toLowerCase() === incident.agency_type?.toLowerCase();
                        const badge = isPrimary ? ' (Primary)' : ` (${ia.role || 'Supporting'})`;
                        return (
                          <option key={ia.agency_id} value={ia.agencies?.short_name?.toLowerCase()}>
                            {ia.agencies?.short_name?.toUpperCase()}{badge}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                )}

                <div className={`${viewingSupportingAgency || usesStationTeam ? 'hidden' : 'flex'} items-center gap-2 mt-2 mb-2`}>
                  <input
                    type="checkbox"
                    id="hideBusyToggle"
                    checked={hideBusy}
                    onChange={(e) => setHideBusy(e.target.checked)}
                    className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500 cursor-pointer"
                  />
                  <label htmlFor="hideBusyToggle" className="text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none font-medium">
                    Show only available responders
                  </label>
                </div>


                {viewingSupportingAgency && <JoinedAgencyDispatch
                  incidentId={incident.id} agency={viewAgencyFilter} primaryStationId={incident.assigned_station_id}
                  acknowledged={incidentAgencies.some(agency => agency.agencies?.short_name?.toLowerCase() === viewAgencyFilter && !!agency.acknowledged_at)}
                  stations={assignableStations} officers={officers} resources={resources} locked={supportActionsLocked}
                  assignments={stationAssignments}
                  otherStationAssignments={otherStationAssignments}
                  onDispatched={async () => { await Promise.all([loadIncidentStationAssignments(), loadBackupRequests(), loadOtherIncidents(), loadOfficers(viewAgencyFilter), loadResources()]); }}
                />}
                {usesStationTeam && assignmentEditingLocked && assignedBfpEngine && (
                  <p className="text-sm font-medium text-fg-muted">Assigned {teamUi.unitLower} <strong>{teamUi.unit} {assignedBfpEngine}</strong></p>
                )}
                {usesStationTeam && !assignmentEditingLocked && !viewingSupportingAgency && (
                  <div id="incident-response-personnel" tabIndex={-1} className="space-y-3 rounded-xl border border-border-token bg-surface-subtle p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label htmlFor="incident-bfp-engine" className="flex items-center gap-2 text-sm font-semibold text-fg-strong">
                        <TeamIcon size={16} className={teamUi.iconClass} aria-hidden="true" />
                        {assignedTeamLabel && !primaryOperationallyReleased ? `Change ${teamUi.unitLower}` : teamUi.selectLabel}
                      </label>
                      {assignedBfpEngine && (
                        <span className="rounded-full bg-blue-100 px-2.5 py-0.5 text-xs font-semibold text-blue-900 dark:bg-blue-950 dark:text-blue-200">
                          Assigned: {teamUi.unit} {assignedBfpEngine}
                        </span>
                      )}
                    </div>
                    <select id="incident-bfp-engine" value={selectedBfpEngine?.engine_number ?? ''}
                      disabled={teamEditingLocked || updating || !bfpEngines?.length}
                      onChange={(event) => chooseBfpEngine(event.target.value)}
                      className="block min-h-10 w-full rounded-lg border border-border-token bg-surface px-3 text-sm text-fg-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-60">
                      <option value="">{assignedTeamLabel && !primaryOperationallyReleased ? `Keep ${assignedTeamLabel}` : `Choose ${teamUi.article}`}</option>
                      {bfpEngines?.map((engine) => {
                        const reason = bfpEngineUnavailableReason(engine);
                        return <option key={engine.engine_number} value={engine.engine_number} disabled={Boolean(reason)}>
                          {teamUi.unit} {engine.engine_number}{reason ? ` · ${reason}` : ''}
                        </option>;
                      })}
                    </select>
                    {!teamEditingLocked && (bfpEnginesError
                      ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">Could not load the station’s {teamUi.teamsNoun}. <button type="button" onClick={() => setBfpEngineReload((value) => value + 1)} className="font-semibold underline">Try again</button></p>
                      : !bfpEngines ? <p role="status" className="text-sm text-fg-muted">Loading {teamUi.teamsNoun}…</p>
                      : null)}
                    {bfpEngines && !bfpEnginesError && (
                      <ul aria-label={teamUi.optionsLabel} className="space-y-2">
                        {BFP_ENGINE_NUMBERS.map((number) => {
                          const engine = bfpEngines.find((item) => item.engine_number === number);
                          if (!engine) {
                            return (
                              <li key={number} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border-token bg-surface px-3 py-2.5">
                                <div className="min-w-0">
                                  <p className="text-sm font-semibold text-fg-strong">{teamUi.unit} {number}</p>
                                  <p className="text-xs text-fg-muted">Not set up yet</p>
                                </div>
                                <button type="button" disabled={teamEditingLocked || updating || !initialStationId}
                                  aria-label={`Set up ${teamUi.unit} ${number}`}
                                  onClick={() => setEditingBfpEngine(number)}
                                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border-token bg-surface px-3 text-xs font-semibold text-fg-strong hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50">
                                  <Plus size={14} aria-hidden="true" /> Set up
                                </button>
                              </li>
                            );
                          }
                          const reason = bfpEngineUnavailableReason(engine);
                          const incomplete = engine.officer_ids.length < MIN_BFP_ENGINE_CREW || !engine.lead_officer_id || !engine.officer_ids.includes(engine.lead_officer_id);
                          const isSelected = selectedBfpEngine?.engine_number === engine.engine_number;
                          const isAssigned = Boolean(assignedTeamLabel && !primaryOperationallyReleased && assignedBfpEngine === engine.engine_number);
                          const vehicleName = resources.find((resource) => resource.id === engine.vehicle_id)?.name || 'Vehicle unavailable';
                          const leadName = engine.lead_officer_id
                            ? (officers.find((officer) => officer.id === engine.lead_officer_id)?.display_name || 'Responder unavailable')
                            : null;
                          const crewCountLabel = `${engine.officer_ids.length} ${engine.officer_ids.length === 1 ? 'responder' : 'responders'}`;
                          return (
                            <li key={number} className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5 transition-colors ${isSelected
                              ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500 dark:border-blue-400 dark:bg-blue-950/30 dark:ring-blue-400'
                              : isAssigned ? 'border-blue-300 bg-blue-50/70 dark:border-blue-800 dark:bg-blue-950/30' : 'border-border-token bg-surface'}`}>
                              <button type="button"
                                disabled={Boolean(reason) || teamEditingLocked || updating}
                                onClick={() => chooseBfpEngine(String(engine.engine_number))}
                                className="min-w-0 flex-1 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-75">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-sm font-semibold text-fg-strong">{teamUi.unit} {engine.engine_number}</span>
                                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${isAssigned
                                    ? 'bg-blue-100 text-blue-900 dark:bg-blue-900 dark:text-blue-200' : reason
                                    ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300'
                                    : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'}`}>
                                    {isAssigned ? 'Assigned to this incident' : incomplete ? 'Incomplete' : reason ? 'Unavailable' : 'Ready'}
                                  </span>
                                  {isSelected && <span className="rounded-full bg-blue-600 px-2 py-0.5 text-[11px] font-semibold text-white">Selected for review</span>}
                                </div>
                                <p className="mt-1 text-xs text-fg-muted">{vehicleName} · {crewCountLabel}{leadName ? ` · Lead: ${leadName}` : ''}</p>
                                {reason && <p className="mt-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">{reason}</p>}
                              </button>
                              <button type="button"
                                disabled={teamEditingLocked || updating || !initialStationId}
                                  aria-label={`Edit ${teamUi.unit} ${engine.engine_number}`}
                                onClick={() => setEditingBfpEngine(engine.engine_number)}
                                className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border-token bg-surface px-2.5 text-xs font-semibold text-fg-strong hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50">
                                <Pencil size={13} aria-hidden="true" /> Edit team
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {selectedBfpEngine && (
                      <div className="space-y-2 rounded-lg border border-blue-200 bg-surface p-3 text-sm dark:border-blue-900">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-semibold text-fg-strong">{teamUi.unit} {selectedBfpEngine.engine_number} lineup</p>
                          <span className="text-xs text-fg-muted">{resources.find((resource) => resource.id === selectedBfpEngine.vehicle_id)?.name || 'Vehicle unavailable'} · {selectedBfpEngine.officer_ids.length} responders</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-blue-50 px-3 py-2 text-blue-900 dark:bg-blue-950/60 dark:text-blue-200">
                          <ShieldCheck size={16} aria-hidden="true" />
                          <strong>{selectedBfpEngine.lead_officer_id ? (officers.find((officer) => officer.id === selectedBfpEngine.lead_officer_id)?.display_name || 'Responder unavailable') : 'No lead selected'}</strong>
                          <span className="text-xs">Team lead · Receives assignment</span>
                        </div>
                        <div className="flex items-start gap-2 px-1 text-sm text-fg-muted">
                          <Users size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                          <p>{selectedBfpEngine.officer_ids.filter((officerId) => officerId !== selectedBfpEngine.lead_officer_id)
                            .map((officerId) => officers.find((officer) => officer.id === officerId)?.display_name || 'Responder unavailable').join(', ')}</p>
                        </div>
                      </div>
                    )}
                    {formErrors.officers && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{formErrors.officers}</p>}
                    {initialStationId && teamAgency === 'pnp' && (
                      <PnpPatrolTeamEditorModal
                        stationId={initialStationId}
                        teamNumber={editingBfpEngine}
                        teams={(bfpEngines ?? []).map((team): PnpPatrolTeam => ({
                          station_id: team.station_id, team_number: team.engine_number, vehicle_id: team.vehicle_id,
                          officer_ids: team.officer_ids, lead_officer_id: team.lead_officer_id, revision: team.revision,
                        }))}
                        officers={officers.filter((officer) => officer.station_id === initialStationId && (!officer.role || officer.role === 'Field Officer'))}
                        resources={resources.filter((resource) => resource.station_id === initialStationId)}
                        onClose={() => setEditingBfpEngine(null)}
                        onSaved={(saved) => handleBfpEngineSaved({
                          station_id: saved.station_id, engine_number: saved.team_number, vehicle_id: saved.vehicle_id,
                          officer_ids: saved.officer_ids, lead_officer_id: saved.lead_officer_id, revision: saved.revision,
                        })}
                        onCleared={handleBfpEngineCleared}
                      />
                    )}
                    {initialStationId && teamAgency === 'bfp' && (
                      <BfpEngineEditorModal
                        stationId={initialStationId}
                        engineNumber={editingBfpEngine}
                        teams={bfpEngines ?? []}
                        officers={officers.filter((officer) => officer.station_id === initialStationId && (!officer.role || officer.role === 'Field Officer'))}
                        resources={resources.filter((resource) => resource.station_id === initialStationId)}
                        onClose={() => setEditingBfpEngine(null)}
                        onSaved={handleBfpEngineSaved}
                        onCleared={handleBfpEngineCleared}
                      />
                    )}
                  </div>
                )}
                {(!usesStationTeam || assignmentEditingLocked) && <>
                {/* Officer Assignment */}
                <div id="incident-response-personnel" tabIndex={-1} hidden={viewingSupportingAgency} className="rounded-lg border border-slate-200 dark:border-slate-600 bg-slate-50/70 dark:bg-slate-800/40 p-3">
                  <div className="flex items-center justify-between gap-3 mb-2">
                    <label className="text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-200 flex items-center gap-2">
                      <UserCheck size={14} />
                      Responders
                    </label>
                    <div className="flex items-center gap-2">
                      {selectedOfficerIds.length > 0 && (
                        <span className="text-xs px-2 py-1 rounded-full bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300 font-medium">
                          {selectedOfficerIds.length} selected
                        </span>
                      )}
                      {hasOfficerChanges() && (
                        <span className="text-xs px-2 py-1 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300 font-medium">
                          Modified
                        </span>
                      )}
                    </div>
                  </div>

                  <div className={`border border-slate-200 dark:border-slate-600 rounded-xl max-h-64 overflow-y-auto bg-white dark:bg-slate-700 divide-y divide-slate-100 dark:divide-slate-600`}>
                    {(() => {
                       const targetStationId = effectiveDraftStationId || null;
                       if (!targetStationId) {
                         return <p className="px-4 py-4 text-sm text-slate-600 dark:text-slate-300">Select a response agency and station to view eligible personnel.</p>;
                       }
                       const visibleOfficers = officers.filter(officer => {
                         if (officer.station_id !== targetStationId) return false;
                        // Filter by agency if multi-agency and filter is set
                        if (viewAgencyFilter !== 'all') {
                          const officerStation = stations.find(s => s.id === officer.station_id);
                          const officerAgency = officerStation?.agencies?.short_name?.toLowerCase();
                          if (officerAgency !== viewAgencyFilter) {
                            return false;
                          }
                        }

                        // Check if busy on other incidents
                        const ACTIVE_STATUSES = ['pending', 'assigned', 'in_progress', 'responding'];
                        const isBusyOnOther = otherStationAssignments.some(team => team.incident_id !== id && (team.assigned_officer_ids || []).includes(officer.id) && !team.operational_released_at);

                        const profileUnavailable = Boolean(officer.status && !['available', 'on_duty'].includes(officer.status.toLowerCase()));
                        if (hideBusy && (isBusyOnOther || profileUnavailable) && !initialOfficerIds.includes(officer.id)) {
                          return false;
                        }

                        return true;
                      });

                      if (visibleOfficers.length === 0) {
                        return (
                          <p className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">
                            No responders match this station and availability filter. Try clearing “Show only available responders”.
                          </p>
                        );
                      }

                      return visibleOfficers.map((officer) => {
                        const isCurrentlyAssigned = initialOfficerIds.includes(officer.id);

                        // Check busy status dynamically across all incidents
                        const ACTIVE_STATUSES = ['pending', 'assigned', 'in_progress', 'responding'];
                        const busyIncidents = otherStationAssignments.filter(team => team.incident_id !== id && (team.assigned_officer_ids || []).includes(officer.id) && !team.operational_released_at);

                        const isBusyOnOther = busyIncidents.length > 0;
                         const profileUnavailable = Boolean(officer.status && !['available', 'on_duty'].includes(officer.status.toLowerCase()));
                         // Keep currently assigned officers visible, but prevent adding unavailable officers.
                         const showBusy = !isCurrentlyAssigned && (isBusyOnOther || profileUnavailable);

                        return (
                          <label
                            key={officer.id}
                             className={`flex items-start gap-3 px-3 py-3 ${showBusy ? 'cursor-not-allowed opacity-75' : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-600'} transition-colors ${isCurrentlyAssigned ? 'bg-blue-50 dark:bg-blue-900/20' : ''
                              }`}
                          >
                            <input
                              type="checkbox"
                              checked={selectedOfficerIds.includes(officer.id)}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  const newOfficerIds = [...selectedOfficerIds, officer.id];
                                  setSelectedOfficerIds(newOfficerIds);
                                  if (newStatus === 'pending') setNewStatus('assigned');
                                  if (newOfficerIds.length === 1 || !selectedPrimaryOfficerId) {
                                    setSelectedPrimaryOfficerId(officer.id);
                                  }
                                } else {
                                  const newOfficerIds = selectedOfficerIds.filter(id => id !== officer.id);
                                  setSelectedOfficerIds(newOfficerIds);
                                  if (selectedPrimaryOfficerId === officer.id) {
                                    setSelectedPrimaryOfficerId(newOfficerIds[0] || null);
                                  } else if (newOfficerIds.length === 1) {
                                    setSelectedPrimaryOfficerId(newOfficerIds[0]);
                                  }
                                }
                              }}
                               disabled={showBusy || teamEditingLocked} // Disable if deployed/unavailable or locked
                              className="mt-1 w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500 disabled:opacity-50"
                            />
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-slate-800 dark:text-white flex flex-wrap items-center gap-2">
                                <span className="truncate">{officer.display_name || officer.email}</span>
                                {primaryOperationallyReleased && isCurrentlyAssigned && <span className="text-xs font-medium text-slate-600 dark:text-slate-300">{isBusyOnOther ? 'Assigned elsewhere' : officer.status === 'available' || officer.status === 'on_duty' ? 'Available' : officer.status || 'Availability unknown'}</span>}
                                {isCurrentlyAssigned && (
                                  <span className="text-[11px] px-2 py-0.5 bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300 rounded-full font-medium">
                                    {primaryOperationallyReleased ? 'Released roster' : 'Assigned'}
                                  </span>
                                )}
                                 {showBusy && (
                                   <span title={isBusyOnOther ? `Officer status: ${officer.status || 'unknown'}. Assigned to another active incident.` : `Officer status: ${officer.status}`} className="text-[11px] px-2 py-0.5 bg-orange-100 text-orange-700 dark:bg-orange-900/50 dark:text-orange-300 rounded-full font-medium">
                                     {isBusyOnOther ? 'Assigned elsewhere' : officer.status}
                                   </span>
                                 )}
                              </p>
                              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2">
                                <span>{officer.role}</span>
                                {(() => {
                                  const officerStation = stations.find(s => s.id === officer.station_id);
                                  const agencyShortName = officerStation?.agencies?.short_name;
                                  if (agencyShortName) {
                                    const isPrimary = agencyShortName.toLowerCase() === incident.agency_type?.toLowerCase();
                                    const agencyRole = incidentAgencies.find(ia =>
                                      ia.agencies?.short_name?.toLowerCase() === agencyShortName.toLowerCase()
                                    )?.role;
                                    const badge = isPrimary ? 'Primary' : agencyRole || 'Supporting';
                                    const badgeColor = isPrimary ? 'bg-green-100 text-green-700 dark:bg-green-900/50 dark:text-green-300' : 'bg-purple-100 text-purple-700 dark:bg-purple-900/50 dark:text-purple-300';
                                    return (
                                      <span className={`text-[11px] px-2 py-0.5 rounded-full ${badgeColor}`}>
                                        {agencyShortName.toUpperCase()} ({badge})
                                      </span>
                                    );
                                  }
                                  return null;
                                })()}
                                {officer.phone_number && <span>• {officer.phone_number}</span>}
                              </p>
                            </div>
                          </label>
                        );
                      });
                    })()}
                  </div>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    {primaryOperationallyReleased ? 'Recorded response roster. Released officers can take other assignments; unchecking them is unnecessary.' : 'Select one or more officers to respond to this incident'}
                  </p>
                  {formErrors.officers && <p className="mt-1 text-xs text-red-600 dark:text-red-300" role="alert">{formErrors.officers}</p>}
                </div>


                {!viewingSupportingAgency && selectedOfficerIds.length > 0 && (
                  <div>
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-600 dark:text-slate-400 mb-1.5">
                      Lead Officer
                      {hasPrimaryOfficerChanges() && (
                        <span className="ml-2 text-xs text-blue-600 dark:text-blue-400">
                          (modified)
                        </span>
                      )}
                    </label>
                    <select
                      value={selectedPrimaryOfficerId || ''}
                      onChange={(e) => setSelectedPrimaryOfficerId(e.target.value || null)}
                      disabled={selectedOfficerIds.length === 1 || teamEditingLocked}
                      className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white disabled:opacity-70"
                    >
                      {selectedOfficerIds.map(officerId => {
                        const officer = officers.find(o => o.id === officerId);
                        return (
                          <option key={officerId} value={officerId}>
                            {officer?.display_name || officer?.email || officerId}
                          </option>
                        );
                      })}
                    </select>
                    {formErrors.leadOfficer && <p className="mt-1 text-xs text-red-600 dark:text-red-300" role="alert">{formErrors.leadOfficer}</p>}
                    <p className="mt-1 text-xs text-slate-400">
                      The lead officer is the report owner. If only one officer is assigned, they are automatically the lead.
                    </p>
                  </div>
                )}{/* Assign Resources */}
                <div hidden={viewingSupportingAgency}>
                  <label className="block text-xs font-semibold uppercase text-slate-700 dark:text-slate-300 mb-2">
                    <span className="flex items-center gap-1">
                      <Truck size={14} />
                      Resources
                    </span>
                    {selectedResourceIds.length > 0 && (
                      <span className="ml-2 text-xs text-blue-600 dark:text-blue-400">
                        ({selectedResourceIds.length} selected{hasResourceChanges() ? ' - modified' : ''})
                      </span>
                    )}
                  </label>
                  <div className={`border border-slate-200 dark:border-slate-600 rounded-lg max-h-64 overflow-y-auto bg-white dark:bg-slate-700`}>
                    {(() => {
                       const visibleResources = resources.filter(res => {
                        const targetStationId = effectiveDraftStationId;
                        // Filter by station (must match assigned station)
                        if (targetStationId) {
                          return res.station_id === targetStationId;
                        }
                        // If no station assigned, show all? Or none?
                        // Usually resources belong to a station. If incident has no station, maybe show none until station selected.
                        return false;
                      });

                      if (visibleResources.length === 0) {
                        return (
                          <p className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">
                            {selectedStationId ? 'No resources available at selected station' : 'Select a station to see resources'}
                          </p>
                        );
                      }

                      return visibleResources.map((res) => {
                        const isCurrentlyAssigned = initialResourceIds.includes(res.id);
                        // Source of truth: live `assigned_resource_ids` of active incidents,
                        // not the cached `agency_resources.status` column. Avoids drift when
                        // other clients close incidents without going through the admin
                        // release path. Same approach as StationDetailView.
                        const isHeld = isResourceHeldByOther(res.id);
                        const showBusy = isHeld && !isCurrentlyAssigned;

                        return (
                          <label
                            key={res.id}
                            className={`flex items-center gap-3 px-4 py-2 hover:bg-slate-50 dark:hover:bg-slate-600 cursor-pointer border-b border-slate-100 dark:border-slate-600 last:border-b-0 ${isCurrentlyAssigned ? 'bg-blue-50 dark:bg-blue-900/20' : ''
                              }`}
                          >
                            <input
                              type="checkbox"
                              checked={selectedResourceIds.includes(res.id)}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setSelectedResourceIds([...selectedResourceIds, res.id]);
                                  if (newStatus === 'pending') setNewStatus('assigned');
                                } else {
                                  setSelectedResourceIds(selectedResourceIds.filter(id => id !== res.id));
                                }
                              }}
                              disabled={showBusy || teamEditingLocked}
                              className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500 disabled:opacity-50"
                            />
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-slate-800 dark:text-white truncate flex items-center gap-2">
                                {res.name}
                                {isCurrentlyAssigned && (
                                  <span className="text-xs px-1.5 py-0.5 bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300 rounded">
                                    {primaryOperationallyReleased ? 'Released roster' : 'Assigned'}
                                  </span>
                                )}
                                {showBusy && (
                                  <span className="text-xs px-1.5 py-0.5 bg-orange-100 text-orange-700 dark:bg-orange-900/50 dark:text-orange-300 rounded">
                                    Deployed
                                  </span>
                                )}
                              </p>
                              <p className="text-xs text-slate-500 dark:text-slate-400 capitalize">
                                {res.type}
                              </p>
                            </div>
                          </label>
                        );
                      });
                    })()}
                  </div>
                  {formErrors.resources && <p className="mt-1 text-xs text-red-600 dark:text-red-300" role="alert">{formErrors.resources}</p>}
                </div>
                </>}

                <div>
                   <label htmlFor="incident-operational-note" className="block text-xs font-semibold uppercase text-slate-700 dark:text-slate-300 mb-2">{requiresDecisionNote ? 'Reason / resolution note' : 'Operational record (optional)'}</label>
                  <textarea
                    id="incident-operational-note"
                    value={notes}
                    onChange={(e) => { setNotes(e.target.value); if (e.target.value.trim()) setFormErrors((current) => ({ ...current, notes: undefined })); }}
                    disabled={isLocked}
                    aria-invalid={requiresDecisionNote && Boolean(formErrors.notes)}
                    aria-describedby={requiresDecisionNote && formErrors.notes ? 'incident-note-error' : undefined}
                     placeholder={isLocked ? "Cannot add notes to a locked incident" : requiresDecisionNote ? 'Explain the decision and operational outcome...' : 'Add notes about this status change...'}
                    rows={3}
                    className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none bg-white dark:bg-slate-700 dark:text-white disabled:opacity-70"
                  />
                  {formErrors.notes && <p id="incident-note-error" className="mt-1 text-xs text-red-600 dark:text-red-300" role="alert">{formErrors.notes}</p>}
                </div>

                    <button
                      onClick={() => void handleUpdateStatus('team')}
                       disabled={updating || !hasChanges() || assignmentEditingLocked || routingChanged || !selectedOfficerIds.length ||
                         (usesStationTeam && (viewingSupportingAgency || !bfpEngines || !selectedBfpEngine))}
                      className="incident-inline-save sticky bottom-0 w-full min-h-11 flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors shadow-md"
                >
                  <Send size={18} />
                    {updating ? 'Applying changes...' : hasChanges() ? (savedTeamAssigned ? 'Save team changes' : 'Assign team') : 'No changes to review'}
                </button>
              </div>
            </div>
            </>
          )}
        </div>

        {/* Sidebar */}
        {(activeTab === 'overview' || activeTab === 'reports') && (
          <div className="incident-detail-sidebar flex min-w-0 flex-col gap-4">
            {activeTab === 'overview' && (
              <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800" aria-labelledby="response-context-title">
                <p className="text-xs font-semibold uppercase tracking-wide text-blue-700 dark:text-blue-300">Next action</p>
                <h2 id="response-context-title" className="mt-2 font-semibold text-slate-900 dark:text-white">{nextRequiredAction}</h2>
                <dl className="mt-4 space-y-3 border-t border-slate-200 pt-4 text-sm dark:border-slate-700">
                  <div><dt className="text-xs text-slate-500 dark:text-slate-400">Assigned station</dt><dd className="mt-1 font-medium text-slate-900 dark:text-white">{assignedStation?.name || 'No field team assigned'}</dd></div>
                  <div><dt className="text-xs text-slate-500 dark:text-slate-400">Lead responder</dt><dd className="mt-1 font-medium text-slate-900 dark:text-white">{leadOfficerName || 'Not assigned'}</dd></div>
                  {['assigned', 'responding', 'in_progress'].includes(incident.status) && incident.assigned_officer_id &&
                    <IncidentArrivalEta key={incident.id} incidentId={incident.id} />}
                  <div><dt className="text-xs text-slate-500 dark:text-slate-400">Resources</dt><dd className="mt-1 font-medium text-slate-900 dark:text-white">{incident.assigned_resource_ids?.length || 0} assigned</dd></div>
                </dl>
                {!isLocked && !isRejected && <button type="button" onClick={() => incident.status === 'pending' && !hasOperationalAssignment ? document.querySelector('[aria-label="Station intake"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }) : openResponseManagement()} className="mt-4 inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white">{incident.status === 'pending' && !hasOperationalAssignment ? 'Review desk intake' : 'Open response'}</button>}
                {activeBackupRequests.length > 0 && <button type="button" onClick={() => setActiveTab('backups')} className="mt-3 min-h-10 w-full rounded-lg border border-amber-300 px-3 text-sm font-semibold text-amber-800 dark:text-amber-200">{activeBackupRequests.length} active support request{activeBackupRequests.length === 1 ? '' : 's'}</button>}
              </section>
            )}
            {activeTab === 'reports' && (
              <>
                {renderOperationalTeams()}
                <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800" aria-labelledby="record-context-title">
                  <h2 id="record-context-title" className="mb-3 text-base font-semibold text-slate-900 dark:text-white">Record context</h2>
                  <dl className="space-y-3 text-sm">
                    <div><dt className="text-xs text-slate-500 dark:text-slate-400">Agency decision</dt><dd className="mt-0.5 font-medium text-slate-900 dark:text-white">{getAgencyPresentation(incident.agency_type).fullLabel}</dd></div>
                    <div><dt className="text-xs text-slate-500 dark:text-slate-400">Incident status</dt><dd className="mt-0.5 font-medium capitalize text-slate-900 dark:text-white">{currentStatus.label}</dd></div>
                    <div><dt className="text-xs text-slate-500 dark:text-slate-400">Field reports available</dt><dd className="mt-0.5 font-medium text-slate-900 dark:text-white">{unitReports.length}</dd></div>
                    <div><dt className="text-xs text-slate-500 dark:text-slate-400">Draft attachments</dt><dd className="mt-0.5 font-medium text-slate-900 dark:text-white">{draftMediaUrls.length}</dd></div>
                    <div><dt className="text-xs text-slate-500 dark:text-slate-400">Reporter</dt><dd className="mt-0.5 font-medium text-slate-900 dark:text-white">{incident.reporter_name || 'Anonymous'}</dd></div>
                    <div><dt className="text-xs text-slate-500 dark:text-slate-400">Incident location</dt><dd className="mt-0.5 text-slate-800 dark:text-slate-200">{incident.location_address || 'Not recorded'}</dd></div>
                  </dl>
                </section>
                {!finalReport && <section className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 dark:border-amber-800 dark:bg-amber-900/10" aria-labelledby="publishing-impact-title">
                  <h2 id="publishing-impact-title" className="mb-2 text-base font-semibold text-slate-900 dark:text-white">Publishing impact</h2>
                  <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">Publishing creates the official final record, closes the incident, and releases any remaining teams. Confirm the field reports and supporting evidence before publishing.</p>
                </section>}
              </>
            )}
            {activeTab === 'overview' && triageAssessment?.related_reports && triageAssessment.related_reports.length > 0 && (
              <details className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800"><summary className="cursor-pointer text-sm font-semibold text-slate-800 dark:text-slate-200">Related-report evidence</summary><section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-800" aria-labelledby="related-report-evidence-title">
                <div className="mb-3">
                  <h2 id="related-report-evidence-title" className="text-base font-semibold text-slate-900 dark:text-white">Related-report evidence</h2>
                  <p className="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">Retrieval results support dispatcher assessment. They do not merge reports or determine duplicate status.</p>
                </div>
                <ul className="space-y-2">
                  {triageAssessment.related_reports.map((related) => {
                    const presentation = RELATED_REPORT_PRESENTATION[related.relationship_category];
                    return (
                      <li key={`${related.reference}-${related.relationship_category}`} className={`rounded-lg border p-3 ${presentation.className}`}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-bold uppercase tracking-wide">{presentation.label}</span>
                          <span className="font-mono text-xs">{related.reference}</span>
                        </div>
                        <p className="mt-1 text-sm leading-5">{related.summary}</p>
                        <p className="mt-1 text-[11px] opacity-80">
                          {related.distance_meters != null ? `${Math.round(related.distance_meters)} m away · ` : ''}
                          {Math.round(related.minutes_apart)} min apart
                          {related.visual_similarity == null ? ' · visual similarity not available' : ` · visual match ${Math.round(related.visual_similarity * 100)}%`}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              </section></details>
            )}
            {activeTab === 'overview' && <>
              <section className="order-2 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800" aria-labelledby="reporter-card-title">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-50 text-sm font-bold text-blue-700 dark:bg-blue-900/30 dark:text-blue-300">
                    {(incident.reporter_name || 'A').split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <h2 id="reporter-card-title" className="text-base font-semibold text-slate-900 dark:text-white">Reporter</h2>
                    <div className="mt-1 flex flex-wrap items-center gap-2"><span className="text-sm font-semibold text-slate-800 dark:text-slate-100">{incident.reporter_name || 'Anonymous'}</span><span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:bg-blue-900/30 dark:text-blue-300">Resident</span></div>
                  </div>
                </div>
                <dl className="mt-4 grid grid-cols-[minmax(100px,0.8fr)_minmax(0,1.4fr)] gap-x-4 gap-y-2.5 text-xs">
                  <dt className="text-slate-500 dark:text-slate-400">Age</dt><dd className="font-semibold text-slate-800 dark:text-slate-100">{incident.reporter_age ? `${incident.reporter_age}` : 'Not provided'}</dd>
                  <dt className="text-slate-500 dark:text-slate-400">Contact</dt><dd className="font-semibold text-slate-800 dark:text-slate-100">{incident.reporter_phone || incident.reporter?.phone_number || 'Not provided'}</dd>
                  <dt className="text-slate-500 dark:text-slate-400">Email</dt><dd className="truncate font-semibold text-slate-800 dark:text-slate-100">{incident.reporter?.email || 'Not provided'}</dd>
                  {incident.reporter_location_address && <>
                    <dt className="text-slate-500 dark:text-slate-400">Reported address</dt><dd className="font-semibold leading-4 text-slate-800 dark:text-slate-100">{incident.reporter_location_address}</dd>
                  </>}
                  {incident.reporter_latitude != null && incident.reporter_longitude != null && Number.isFinite(Number(incident.reporter_latitude)) && Number.isFinite(Number(incident.reporter_longitude)) && <>
                    <dt className="text-slate-500 dark:text-slate-400">Device location</dt><dd className="font-semibold text-slate-800 dark:text-slate-100"><DeviceLocation latitude={Number(incident.reporter_latitude)} longitude={Number(incident.reporter_longitude)} /></dd>
                  </>}
                  {incident.report_context?.reporter_device_captured_at && <><dt className="text-slate-500 dark:text-slate-400">Location recorded</dt><dd className="text-slate-800 dark:text-slate-100">{new Date(incident.report_context.reporter_device_captured_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}{incident.report_context.reporter_device_accuracy && ` · ±${Math.round(Number(incident.report_context.reporter_device_accuracy))} m`}</dd></>}
                  <dt className="text-slate-500 dark:text-slate-400">Relationship</dt><dd className="font-semibold text-slate-800 dark:text-slate-100">Reporter</dd>
                  <dt className="text-slate-500 dark:text-slate-400">Preferred contact</dt><dd className="font-semibold text-slate-800 dark:text-slate-100">{incident.reporter_phone || incident.reporter?.phone_number ? 'Phone call' : incident.reporter?.email ? 'Email' : 'Not recorded'}</dd>
                </dl>
              </section>

              <section className="order-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800" aria-labelledby="timeline-card-title">
                <h2 id="timeline-card-title" className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white"><Clock size={18} /> Timeline</h2>
                <div className="relative mt-4 space-y-4 pl-5">
                  <span className="absolute bottom-2 left-[5px] top-2 w-px bg-slate-200 dark:bg-slate-700" aria-hidden="true" />
                  <div className="relative"><span className="absolute -left-[18px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-blue-500 ring-1 ring-slate-300 dark:border-slate-800 dark:ring-slate-600" /><p className="text-xs text-slate-500 dark:text-slate-400">{formatDate(incident.created_at)}</p><p className="mt-1 text-sm font-semibold text-slate-800 dark:text-slate-100">Incident reported</p></div>
                  {(history.length > 0 ? history.slice(0, 2) : [{ id: 'updated', status: incident.status, changed_at: incident.updated_at || incident.created_at, notes: '', changed_by: '' }]).map((entry) => {
                    const statusLabel = STATUS_OPTIONS.find((option) => option.value === entry.status)?.label || entry.status.replace(/_/g, ' ');
                    return <div key={entry.id} className="relative"><span className="absolute -left-[18px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-white ring-1 ring-slate-400 dark:border-slate-800 dark:bg-slate-800 dark:ring-slate-500" /><p className="text-xs text-slate-500 dark:text-slate-400">{formatDate(entry.changed_at)}</p><p className="mt-1 text-sm font-semibold capitalize text-slate-800 dark:text-slate-100">Status updated to {statusLabel}</p>{entry.notes && <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{formatAdminLabel(entry.notes)}</p>}</div>;
                  })}
                </div>
                <button type="button" onClick={() => setActiveTab('management')} className="mt-4 text-xs font-semibold text-blue-700 hover:underline dark:text-blue-300">View full timeline</button>
              </section>
            </>}

            {/* Legacy reporter card retained for backwards-compatible fields, but hidden from the overview. */}
            {activeTab === 'overview' && null}

            {/* Timestamps */}
            {activeTab === 'overview' && null}

          </div>
        )}
        <div className={(activeTab === 'management' || activeTab === 'backups') ? `min-w-0 space-y-4 ${activeTab === 'management' ? 'incident-detail-sidebar' : ''}` : 'hidden'}>
          {activeTab === 'management' && (
            <section className="incident-plan-review min-w-0 rounded-xl border border-blue-200 bg-white p-4 shadow-sm dark:border-blue-900/60 dark:bg-slate-800" aria-labelledby="review-response-plan-title">
              <div className="flex min-w-0 flex-col items-start gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase text-blue-700 dark:text-blue-300">{isRejected && newStatus === 'rejected' ? 'Current outcome' : 'Proposed result'}</p>
                  <h2 id="review-response-plan-title" className="mt-1 text-base font-semibold text-slate-900 dark:text-white">{isRejected && newStatus === 'rejected' ? 'Rejected report' : 'Review response plan'}</h2>
                </div>
                <span className={`inline-flex max-w-full items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold leading-5 ${proposedStatus.badge}`}>
                  <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${proposedStatus.dot}`} />{proposedStatus.label}
                </span>
              </div>

              <dl className="mt-4 divide-y divide-slate-100 border-y border-slate-200 text-sm dark:divide-slate-700 dark:border-slate-700">
                <div className="grid grid-cols-[88px_1fr] gap-2 py-2.5"><dt className="text-slate-600 dark:text-slate-300">Agency</dt><dd className="text-right font-semibold text-slate-900 dark:text-white">{selectedAgencyType ? selectedAgencyType.toUpperCase() : 'Not selected'}</dd></div>
                <div className="grid grid-cols-[88px_1fr] gap-2 py-2.5"><dt className="text-slate-600 dark:text-slate-300">Station</dt><dd className="text-right font-semibold text-slate-900 dark:text-white">{proposedStation?.name || assignedStation?.name || 'Not selected'}</dd></div>
                <div className="grid grid-cols-[88px_1fr] gap-2 py-2.5"><dt className="text-slate-600 dark:text-slate-300">Lead</dt><dd className="text-right font-semibold text-slate-900 dark:text-white">{proposedLeadOfficer?.display_name || proposedLeadOfficer?.email || 'Not assigned'}</dd></div>
                <div className="grid grid-cols-[88px_1fr] gap-2 py-2.5"><dt className="text-slate-600 dark:text-slate-300">Primary officers</dt><dd className="text-right font-semibold text-slate-900 dark:text-white">{selectedOfficerIds.length}</dd></div>
                <div className="grid grid-cols-[88px_1fr] gap-2 py-2.5"><dt className="text-slate-600 dark:text-slate-300">Supporting officers</dt><dd className="text-right font-semibold text-slate-900 dark:text-white">{new Set(stationAssignments.filter(team => team.role === 'supporting' && team.status !== 'released' && !team.operational_released_at).flatMap(team => team.assigned_officer_ids || [])).size}</dd></div>
                <div className="grid grid-cols-[88px_1fr] gap-2 py-2.5"><dt className="text-slate-600 dark:text-slate-300">Resources</dt><dd className="text-right font-semibold text-slate-900 dark:text-white">{selectedResourceIds.length}</dd></div>
              </dl>
              <button type="button" onClick={() => setActiveTab('backups')} className="mt-2 text-xs font-medium text-blue-700 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-300">Review primary and supporting teams</button>


              {proposedAssignmentConflict && (
                <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs leading-5 text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200" role="alert">
                  <AlertTriangle size={15} className="mt-0.5 shrink-0" /> Pending cannot retain an active response plan.
                </div>
              )}

              {isRejected && newStatus === 'rejected' && !hasChanges() && (
                <p className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs leading-5 text-slate-600 dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-300" role="status">
                  No response plan is active. Use Reopen for review to resume routing.
                </p>
              )}

              {hasChanges() ? (
                <div className="mt-3">
                  <p className="text-xs font-semibold uppercase text-slate-600 dark:text-slate-300">Changes</p>
                  <ul className="mt-2 space-y-1.5 text-xs leading-5 text-slate-700 dark:text-slate-200">
                    {changeSummary().slice(0, 5).map((change) => <li key={change} className="flex gap-2"><span className="text-blue-600" aria-hidden="true">•</span><span>{change}</span></li>)}
                  </ul>
                </div>
              ) : <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">No unsaved changes.</p>}

              <button type="button" onClick={() => void handleUpdateStatus('team')} disabled={updating || !hasChanges() || assignmentEditingLocked || routingChanged || !selectedOfficerIds.length || proposedAssignmentConflict || (usesStationTeam && (viewingSupportingAgency || !bfpEngines || !selectedBfpEngine))} className="incident-sidebar-save mt-4 hidden min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50">
                <Send size={17} /> {updating ? 'Applying changes...' : (savedTeamAssigned ? 'Save team changes' : 'Assign team')}
              </button>
            </section>
          )}
          {activeTab === 'management' && (
            <div className="bg-white dark:bg-slate-800 rounded-xl p-4 shadow-sm border border-slate-100 dark:border-slate-700">
              <h2 className="text-base font-semibold text-slate-800 dark:text-white mb-3 flex items-center gap-2">
                <History size={20} />
                Recent status activity
              </h2>
              {historyError && <p role="alert" className="mb-3 text-sm text-amber-700">{historyError}</p>}
              {!historyError && history[0] && history[0].status !== incident.status && <p className="mb-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">Current incident status differs from the latest recorded change. Earlier history may be incomplete.</p>}
              {history.length > 0 ? (
                <div className="space-y-3">
                  {history.slice(0, 5).map(entry => {
                    const next = getIncidentStatus(entry.status);
                    const previous = entry.previous_status ? getIncidentStatus(entry.previous_status).label : null;
                    const actor = formatAdminLabel(entry.profiles?.display_name || entry.changed_by || 'Actor not recorded');
                    return <div key={entry.id} className="flex gap-3 border-b border-slate-100 pb-3 last:border-0 dark:border-slate-700">
                      <span aria-hidden="true" className={`mt-1.5 size-2.5 shrink-0 rounded-full ${next.dot}`} />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 dark:text-white">
                          {previous && previous !== next.label ? `${previous} → ${next.label}` : `Status set to ${next.label}`}
                        </p>
                        <p className="mt-1 break-words text-xs leading-5 text-slate-600 dark:text-slate-300">
                          {actor} · <time dateTime={entry.changed_at}>{formatDate(entry.changed_at)}</time>
                        </p>
                        {entry.notes && <p className="mt-1 break-words text-sm leading-5 text-slate-700 dark:text-slate-200">{formatAdminLabel(entry.notes)}</p>}
                      </div>
                    </div>;
                  })}
                </div>
              ) : (
                <p className="text-slate-500 dark:text-slate-400">{historyError ? 'History unavailable' : 'No status changes recorded'}</p>
              )}
            </div>
          )}
          {activeTab === 'management' && (
            <div className="bg-white dark:bg-slate-800 rounded-xl p-4 shadow-sm border border-slate-100 dark:border-slate-700">
              <h2 className="text-base font-semibold text-slate-800 dark:text-white mb-3 flex items-center gap-2">
                <Truck size={20} />
                Recent assignment activity
              </h2>
              {assignmentHistoryError && <p role="alert" className="mb-3 text-sm text-amber-700">{assignmentHistoryError}</p>}
              {assignmentHistory.length > 0 ? (
                <div className="space-y-4">
                  {assignmentHistory.slice(0, 3).map((entry) => {
                    const officerNames = (entry.previous_officers || []).map(officer => officer.display_name || officer.email || officer.id);
                    const resourceNames = (entry.previous_resources || []).map(resource => resource.name || `Resource #${resource.id}`);
                    const agencyNames = (entry.agencies || []).map(agency => agency.short_name || agency.name || `Agency #${agency.id}`);

                    return (
                      <div key={entry.id} className="p-4 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-700/40">
                        <div className="flex items-start justify-between gap-3 mb-3">
                          <div>
                            <p className="font-medium text-slate-800 dark:text-white capitalize">
                              {/team|responder_(progress|contribution)|support/i.test(entry.action || entry.reason) ? 'Team' : 'Incident'}: {(entry.from_status || 'New').replace(/_/g, ' ')} → {entry.to_status.replace(/_/g, ' ')}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              {(entry.action || entry.reason).replace(/_/g, ' ').replace(/,/g, ' · ')} · {formatAdminLabel(entry.changed_by_label || 'Actor not recorded')} • {formatDate(entry.created_at)}
                            </p>
                          </div>
                        </div>
                        <div className="space-y-2 text-sm">
                          <div>
                            <span className="text-slate-500 dark:text-slate-400">Station: </span>
                            <span className="text-slate-800 dark:text-slate-200">
                               {entry.previous_station?.id === entry.new_station?.id ? (entry.new_station?.name || 'Not recorded') : `${entry.previous_station?.name || 'None'} → ${entry.new_station?.name || 'None'}`}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-500 dark:text-slate-400">Agencies: </span>
                            <span className="text-slate-800 dark:text-slate-200">
                              {agencyNames.length > 0 ? agencyNames.join(', ') : 'None recorded'}
                            </span>
                          </div>
                          <div>
                             <span className="text-slate-500 dark:text-slate-400">Officers: </span>
                            <span className="text-slate-800 dark:text-slate-200">
                               {officerNames.length > 0 ? officerNames.join(', ') : 'None'} → {(entry.new_officers || []).map(officer => officer.display_name || officer.email || officer.id).join(', ') || 'None'}
                            </span>
                          </div>
                          <div>
                             <span className="text-slate-500 dark:text-slate-400">Resources: </span>
                            <span className="text-slate-800 dark:text-slate-200">
                               {resourceNames.length > 0 ? resourceNames.join(', ') : 'None'} → {(entry.new_resources || []).map(resource => resource.name || `Resource #${resource.id}`).join(', ') || 'None'}
                            </span>
                          </div>
                          {entry.notes && (
                            <p className="text-slate-500 dark:text-slate-400 italic">"{formatAdminLabel(entry.notes)}"</p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-slate-500 dark:text-slate-400">No assignment or resource usage history recorded yet</p>
              )}
            </div>
          )}
          {activeTab === 'management' && (incident.assigned_officer_ids?.length || incident.assigned_officer_id) && (
            <div className="bg-white dark:bg-slate-800 rounded-xl p-4 shadow-sm border border-slate-100 dark:border-slate-700">
              <h2 className="text-base font-semibold text-slate-800 dark:text-white mb-3 flex items-center gap-2">
                <UserCheck size={20} />
                {primaryOperationallyReleased ? 'Recorded response roster (released)' : 'Primary Assigned Officers'} ({incident.assigned_officer_ids?.length || 1})
              </h2>
              <div className="space-y-3">
                {(() => {
                  const assignedIds = incident.assigned_officer_ids?.length
                    ? incident.assigned_officer_ids
                    : incident.assigned_officer_id ? [incident.assigned_officer_id] : [];
                  const assignedOfficers = assignedIds
                    .map(officerId => officers.find(o => o.id === officerId))
                    .filter(Boolean) as Officer[];
                  const orderedOfficers = incident.assigned_officer_id
                    ? [
                      ...assignedOfficers.filter(o => o.id === incident.assigned_officer_id),
                      ...assignedOfficers.filter(o => o.id !== incident.assigned_officer_id)
                    ]
                    : assignedOfficers;

                  return orderedOfficers.map((officer) => (
                    <div
                      key={officer.id}
                      className="flex items-center gap-3 p-3 bg-slate-50 dark:bg-slate-700/50 rounded-lg"
                    >
                      <div className="w-9 h-9 rounded-full bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center">
                        <User size={18} className="text-blue-600 dark:text-blue-400" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-slate-800 dark:text-white truncate text-sm">
                          {officer.display_name || officer.email}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {officer.role}
                          {officer.phone_number && ` • ${officer.phone_number}`}
                        </p>
                      </div>
                      {officer.id === incident.assigned_officer_id ? (
                        <span className="px-2 py-0.5 text-xs font-medium bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400 rounded">
                          Lead
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 text-xs font-medium bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300 rounded">
                          Support
                        </span>
                      )}
                    </div>
                  ));
                })()}
                {officers.length === 0 && (
                  <p className="text-sm text-slate-500 dark:text-slate-400">Loading officer details...</p>
                )}
              </div>
            </div>
          )}
          {/* Multi-Agency Coordination */}
          {activeTab === 'management' && (
            <div className="bg-white dark:bg-slate-800 rounded-xl p-4 shadow-sm border border-slate-100 dark:border-slate-700">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-base font-semibold text-slate-800 dark:text-white flex items-center gap-2">
                  <Users size={20} />
                  Agency Coordination
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    loadAvailableAgencies();
                    setShowAddAgencyModal(true);
                  }}
                  disabled={supportActionsLocked}
                  aria-label="Request agency support"
                  className="min-h-10 min-w-10 flex items-center justify-center text-blue-600 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:bg-blue-900/30 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  title={supportActionsLocked ? "Reopen the report before requesting support" : "Request Support"}
                >
                  <Plus size={18} />
                </button>
              </div>

              {/* Primary Agency */}
              <div className="mb-3 p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-200 dark:border-blue-800">
                <div className="flex items-center gap-2">
                  <Building2 size={16} className="text-blue-600 dark:text-blue-400" />
                  <span className="text-sm font-medium text-blue-800 dark:text-blue-300">
                    {getAgencyPresentation(incident.agency_type).shortLabel}
                  </span>
                  <ContextHint
                    title="Primary response agency"
                    description="This agency owns the operational response and final coordination decisions. Supporting agencies assist without replacing that responsibility."
                    ariaLabel="Explain primary agency role"
                  >
                    <span className="rounded bg-blue-600 px-1.5 py-0.5 text-xs text-white">Primary</span>
                  </ContextHint>
                </div>
              </div>

              {/* Supporting Agencies */}
              {incidentAgencies.length > 0 ? (
                <div className="space-y-2">
                  {incidentAgencies.map((ia) => (
                    <div
                      key={ia.id}
                      className={`p-3 rounded-lg border ${ia.acknowledged_at
                        ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800'
                        : 'bg-yellow-50 dark:bg-yellow-900/20 border-yellow-200 dark:border-yellow-800'
                        }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Building2 size={16} className={ia.acknowledged_at ? 'text-green-600' : 'text-yellow-600'} />
                          <span className="text-sm font-medium dark:text-white">
                            {ia.agencies?.short_name || ia.agencies?.name}
                          </span>
                          <ContextHint
                            title={ia.role === 'lead' ? 'Lead coordination role' : 'Supporting agency role'}
                            description={ia.role === 'lead'
                              ? 'This requested agency is expected to lead its part of the coordinated response. The incident\'s official primary agency remains unchanged.'
                              : 'This agency provides requested support while the primary agency retains overall operational responsibility.'}
                            ariaLabel={`Explain ${ia.role || 'supporting'} agency role`}
                          >
                            <span className={`text-xs px-1.5 py-0.5 rounded capitalize ${ia.role === 'lead'
                              ? 'bg-purple-600 text-white'
                              : 'bg-slate-500 text-white'
                              }`}>
                              {ia.role || 'supporting'}
                            </span>
                          </ContextHint>
                        </div>
                        <div className="flex items-center gap-1">
                          {!ia.acknowledged_at && (
                            <button
                               type="button"
                               onClick={() => handleAcknowledgeAgency(ia.id)}
                               disabled={isLocked}
                               aria-label={`Acknowledge ${ia.agencies?.short_name || 'agency'} support request`}
                               className="min-h-10 min-w-10 flex items-center justify-center text-green-600 hover:bg-green-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 dark:hover:bg-green-900/30 rounded disabled:opacity-50"
                              title="Acknowledge"
                            >
                              <Check size={14} />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleRemoveAgency(ia.id)}
                            disabled={isLocked}
                            aria-label={`Remove ${ia.agencies?.short_name || 'agency'} from incident`}
                            className="min-h-10 min-w-10 flex items-center justify-center text-red-600 hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:hover:bg-red-900/30 rounded disabled:opacity-50"
                            title="Remove"
                          >
                            <X size={14} />
                          </button>
                        </div>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                        {ia.acknowledged_at
                          ? `Acknowledged ${formatDate(ia.acknowledged_at)}`
                          : `Requested ${formatDate(ia.requested_at)}`
                        }
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  No other agencies involved. Click + to request support.
                </p>
              )}
            </div>
          )}

          {/* Backup Requests */}
          {activeTab === 'backups' && (
            <div className="bg-white dark:bg-slate-800 rounded-xl p-6 shadow-sm border border-slate-100 dark:border-slate-700">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-semibold text-slate-800 dark:text-white flex items-center gap-2">
                  <AlertTriangle size={20} />
                  Backup Requests
                </h2>
                {backupRequests.some(br => ['pending', 'acknowledged', 'assigned'].includes(br.status)) && (
                  <span className="px-2 py-1 text-xs rounded bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300">
                    Active
                  </span>
                )}
              </div>

              <div className="mb-4">{renderOperationalTeams()}</div>
              <section className="mb-6 rounded-lg border border-slate-200 dark:border-slate-700 p-4" aria-labelledby="station-team-assignments-title">
                <h3 id="station-team-assignments-title" className="text-sm font-semibold text-slate-700 dark:text-slate-300 mb-3">Station teams</h3>
                {stationAssignments.length === 0 ? (
                  <p className="text-sm text-slate-500 dark:text-slate-400">No station-scoped assignments recorded.</p>
                ) : (
                  <div className="space-y-2">
                    {stationAssignments.map((assignment) => {
                      const station = stations.find(item => item.id === assignment.station_id);
                      const teamNames = (assignment.assigned_officer_ids || [])
                        .map((officerId: string) => officers.find(officer => officer.id === officerId)?.display_name || officerId);
                      return (
                        <div key={assignment.id} className="rounded-md bg-slate-50 dark:bg-slate-700/40 px-3 py-2 text-sm">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium text-slate-800 dark:text-white">
                              {assignment.role === 'lead' ? 'Lead' : 'Supporting'} station · {station?.name || `Station ${assignment.station_id}`}
                              {assignment.bfp_engine_number ? ` · Engine ${assignment.bfp_engine_number}` : assignment.pnp_team_number ? ` · Patrol Team ${assignment.pnp_team_number}` : ''}
                            </span>
                            <span className="text-xs capitalize text-slate-600 dark:text-slate-300">{String(assignment.status).replace('_', ' ')}</span>
                            {assignment.role === 'supporting' && ['pending', 'accepted', 'assigned', 'in_progress'].includes(assignment.status)
                              && (scope.role === 'Admin' || (isStationScoped(scope) && (scope.stationId === incident.assigned_station_id || scope.stationId === assignment.station_id))) && (
                              <button type="button" disabled={isLocked || releasingTeamId !== null}
                                onClick={() => void handleReleaseSupportingTeam(assignment)}
                                className="min-h-9 rounded-md border border-red-200 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950/30">
                                {releasingTeamId === assignment.id ? 'Removing…' : 'Remove supporting team'}
                              </button>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                            {teamNames.length ? `Responders: ${teamNames.join(', ')}` : 'No responders selected'}
                            {assignment.assigned_resource_ids?.length ? ` · ${assignment.assigned_resource_ids.length} resource(s)` : ''}
                            {assignment.completed_officer_ids?.length ? ` · ${assignment.completed_officer_ids.length}/${assignment.assigned_officer_ids?.length || 0} reports submitted` : ''}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {normalizeAgency(incident?.agency_type) === 'bfp' && incident?.assigned_station_id && assignedBfpEngine && !supportActionsLocked && (
                <section className="mb-6 rounded-lg border border-slate-200 dark:border-slate-700 p-4" aria-labelledby="same-station-bfp-backup-title">
                  <h3 id="same-station-bfp-backup-title" className="text-sm font-semibold text-slate-800 dark:text-white">
                    Need another fire truck? Dispatch backup BFP Engine
                  </h3>
                  <p className="mt-1 mb-3 text-xs text-slate-600 dark:text-slate-300">
                    Send another engine team (Engine 1–3) from this station without replacing the primary team.
                  </p>
                  <BfpEngineSupportPicker
                    stationId={incident.assigned_station_id}
                    incidentId={incident.id}
                    officers={officers}
                    resources={resources}
                    stationAssignments={stationAssignments}
                    otherStationAssignments={otherStationAssignments}
                    submitLabel="Dispatch backup engine"
                    onDispatch={async (engine) => {
                      await window.api.dispatchBfpEngineSupport({
                        incidentId: incident.id,
                        stationId: incident.assigned_station_id!,
                        engineNumber: engine.engine_number,
                        engineRevision: engine.revision,
                        handledById: scope.userId || undefined,
                      });
                      const [, , , , refreshedOther] = await Promise.all([
                        loadIncidentStationAssignments(),
                        loadBackupRequests(),
                        loadResources(),
                        loadOfficers('bfp'),
                        window.api.getActiveStationAssignments(),
                      ]);
                      setOtherStationAssignments(refreshedOther || []);
                      window.dispatchEvent(new Event('backup-requests-changed'));
                    }}
                  />
                </section>
              )}

                {backupRequests.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-600 p-6 text-center">
                  <AlertTriangle size={28} className="mx-auto mb-2 text-slate-400" />
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No backup requests yet</p>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Requests from responders or supporting agencies will appear here.</p>
                </div>
              ) : (
                <div className="space-y-6">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-300 mb-3">
                      Active Requests ({activeBackupRequests.length})
                    </h3>
                    {activeBackupRequests.length === 0 ? (
                      <p className="text-sm text-slate-500 dark:text-slate-400">No active backup requests.</p>
                    ) : (
                      <div className="space-y-3">
                        {activeBackupRequests.map((request) => {
                          const selectedStationId = backupStationSelection[request.id] || request.target_station_id;
                          const selectedStation = assignableStations.find(station => station.id === selectedStationId);
                          const isIncoming = request.status === 'pending' && !!scope.stationId && request.target_station_id === scope.stationId;
                          const isStationDispatcher = scope.role === 'Chief' || scope.role === 'Desk Officer';
                          const canAccept = !!selectedStationId && (!request.target_station_id || request.target_station_id === selectedStationId)
                            && (scope.role === 'Admin' || (isStationDispatcher && (scope.stationId
                              ? scope.stationId === selectedStationId
                              : scope.agencyId != null && scope.agencyId === selectedStation?.agency_id)));
                          const statusColorMap: Record<BackupRequestStatus, string> = {
                            pending: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-300',
                            acknowledged: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
                            assigned: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300',
                            resolved: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300',
                            cancelled: 'bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-300',
                            rejected: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300',
                          };

                          return (
                            <div key={request.id} className={`p-3 rounded-lg border ${isIncoming ? 'border-amber-400 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/30' : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-700/40'}`}>
                              {isIncoming && <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-200">
                                <AlertTriangle size={16} aria-hidden="true" /> Your station was asked for backup
                              </p>}
                              <div className="flex items-start justify-between gap-3">
                                <div>
                                  <p className="text-sm font-medium text-slate-800 dark:text-white">
                                    {request.requester?.display_name || request.requester?.email || 'Unknown requester'}
                                  </p>
                                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                                    Requested {formatDate(request.created_at)}
                                    {request.requested_agency?.short_name ? ` • ${request.requested_agency.short_name.toUpperCase()}` : ''}
                                    {request.requested_station?.name ? ` • ${request.requested_station.name}` : ''}
                                  </p>
                                </div>
                                <span className={`text-xs px-2 py-1 rounded capitalize ${statusColorMap[request.status]}`}>
                                  {request.status}
                                </span>
                              </div>

                              {request.request_details?.requested_agency && (
                                <p className="mt-2">
                                  <span className="inline-block rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">
                                    Requested: {request.request_details.requested_agency.toLowerCase() === 'bfp'
                                      ? 'BFP (Another fire truck)'
                                      : request.request_details.requested_agency.toUpperCase()}
                                  </span>
                                </p>
                              )}
                              {(request.reason || request.request_details?.reason) && (
                                <p className="mt-2 text-sm text-slate-700 dark:text-slate-300">Reason: {request.reason || request.request_details?.reason}</p>
                              )}
                              {(request.request_details?.display_type || request.request_details?.location) && (
                                <p className="mt-2 text-sm text-slate-700 dark:text-slate-300">
                                  {request.request_details?.display_type ? `Incident: ${request.request_details.display_type}` : 'Incident assistance requested'}
                                  {request.request_details?.location ? ` · ${request.request_details.location}` : ''}
                                  {request.request_details?.coordinates ? ` · ${request.request_details.coordinates}` : ''}
                                </p>
                              )}

                              {request.target_station_id && (
                                <p className="mt-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                                  Receiving station · {request.target_station?.name || stations.find(station => station.id === request.target_station_id)?.name || 'Assigned receiving station'}
                                  {request.target_agency?.short_name && ` · ${request.target_agency.short_name.toUpperCase()}`}
                                </p>
                              )}
                              {request.status === 'pending' && !canAccept && (
                                <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
                                  {request.target_station_id && selectedStationId !== request.target_station_id
                                    ? 'Route the request to the selected station before accepting for that station.'
                                    : 'A Chief or Desk Officer from the receiving station can accept this request.'}
                                </p>
                              )}
                              {backupResponseError?.requestId === request.id && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">{backupResponseError.message}</p>}

                              {request.status === 'pending' && (
                                <div className="mt-3 flex flex-wrap items-center gap-2">
                                  <label className="sr-only" htmlFor={`backup-station-${request.id}`}>Receiving station</label>
                                  <select
                                    id={`backup-station-${request.id}`}
                                    value={backupStationSelection[request.id] || request.target_station_id || ''}
                                    onChange={(event) => setBackupStationSelection(current => ({ ...current, [request.id]: Number(event.target.value) }))}
                                    disabled={updatingBackupRequestId === request.id || supportActionsLocked}
                                    className="rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2 py-1.5 text-xs"
                                  >
                                    <option value="">Select receiving station</option>
                                    {assignableStations.filter(station => {
                                      const stationAgency = station.agencies?.short_name?.toLowerCase();
                                      if (stationAgency === 'bfp') {
                                        const activeBfpEngines = stationAssignments.filter(assignment =>
                                          assignment.station_id === station.id &&
                                          assignment.bfp_engine_number != null &&
                                          assignment.status !== 'released' &&
                                          !assignment.operational_released_at
                                        ).length;
                                        return activeBfpEngines < BFP_ENGINE_NUMBERS.length;
                                      }
                                      return station.id !== (incident?.assigned_station_id || null) &&
                                        !stationAssignments.some(assignment => assignment.station_id === station.id && (assignment.status !== 'released' || assignment.role !== 'supporting'));
                                    }).map(station => {
                                      const isSameLeadStation = station.id === (incident?.assigned_station_id || null);
                                      const agencyLabel = station.agencies?.short_name?.toUpperCase() || 'Agency';
                                      return (
                                        <option key={station.id} value={station.id}>
                                          {station.name} · {isSameLeadStation ? `${agencyLabel} (Additional engine / fire truck)` : agencyLabel}
                                        </option>
                                      );
                                    })}
                                  </select>
                                  <button
                                    onClick={() => handleBackupRequestResponse(request.id, 'routed')}
                                    disabled={updatingBackupRequestId === request.id || supportActionsLocked || !backupStationSelection[request.id]}
                                    className="px-2.5 py-1.5 text-xs rounded border border-blue-600 text-blue-700 dark:text-blue-300 disabled:opacity-50"
                                  >
                                    Route to station
                                  </button>
                                  <button
                                    onClick={() => handleBackupRequestResponse(request.id, 'accepted')}
                                    disabled={updatingBackupRequestId === request.id || supportActionsLocked || !canAccept}
                                    className="px-2.5 py-1.5 text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                                  >
                                    Accept for station
                                  </button>
                                  <button
                                    onClick={() => handleBackupRequestResponse(request.id, 'rejected')}
                                    disabled={updatingBackupRequestId === request.id || supportActionsLocked}
                                    className="px-2.5 py-1.5 text-xs rounded bg-slate-600 text-white hover:bg-slate-700 disabled:opacity-50"
                                  >
                                    Reject
                                  </button>
                                </div>
                              )}

                              {request.status === 'acknowledged' && (() => {
                                const targetStationId = request.target_station_id || backupStationSelection[request.id];
                                const targetStation = assignableStations.find(item => item.id === targetStationId) || stations.find(item => item.id === targetStationId);
                                const targetAgencyShort = (targetStation?.agencies?.short_name || request.target_agency?.short_name || '').toLowerCase();
                                if (targetAgencyShort === 'bfp' && targetStationId) {
                                  return (
                                    <div className="mt-3 rounded-md border border-blue-200 dark:border-blue-900 p-3">
                                      <p className="mb-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                                        Select backup BFP engine for {request.target_station?.name || targetStation?.name || 'the receiving BFP station'}
                                      </p>
                                      <BfpEngineSupportPicker
                                        stationId={targetStationId}
                                        incidentId={incident.id}
                                        officers={officers}
                                        resources={resources}
                                        stationAssignments={stationAssignments}
                                        otherStationAssignments={otherStationAssignments}
                                        disabled={updatingBackupRequestId === request.id || supportActionsLocked}
                                        submitLabel="Dispatch BFP backup engine"
                                        onDispatch={async (engine) => {
                                          setUpdatingBackupRequestId(request.id);
                                          try {
                                            await window.api.dispatchBfpEngineBackup({
                                              id: request.id,
                                              stationId: targetStationId,
                                              engineNumber: engine.engine_number,
                                              engineRevision: engine.revision,
                                              handledById: scope.userId || undefined,
                                            });
                                            const [, , , , refreshedOther] = await Promise.all([
                                              loadBackupRequests(),
                                              loadIncidentStationAssignments(),
                                              loadResources(),
                                              loadOfficers('bfp'),
                                              window.api.getActiveStationAssignments(),
                                            ]);
                                            setOtherStationAssignments(refreshedOther || []);
                                            window.dispatchEvent(new Event('backup-requests-changed'));
                                          } finally {
                                            setUpdatingBackupRequestId(null);
                                          }
                                        }}
                                      />
                                    </div>
                                  );
                                }
                                const stationOfficers = officers.filter(officer =>
                                  officer.station_id === targetStationId && ['available', 'on_duty'].includes(officer.status || 'available')
                                );
                                const selected = backupOfficerSelection[request.id] || [];
                                return (
                                  <div className="mt-3 rounded-md border border-blue-200 dark:border-blue-900 p-3">
                                    <p className="text-xs font-medium text-slate-700 dark:text-slate-300">Select responders for {request.target_station?.name || stations.find(item => item.id === targetStationId)?.name || 'the receiving station'}</p>
                                    {stationOfficers.length === 0 ? (
                                      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">No responders are available for this station in the current officer list.</p>
                                    ) : (
                                      <div className="mt-2 grid gap-1 sm:grid-cols-2">
                                        {stationOfficers.map(officer => (
                                          <label key={officer.id} className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                                            <input
                                              type="checkbox"
                                              checked={selected.includes(officer.id)}
                                              disabled={updatingBackupRequestId === request.id || supportActionsLocked}
                                              onChange={(event) => setBackupOfficerSelection(current => ({
                                                ...current,
                                                [request.id]: event.target.checked
                                                  ? [...new Set([...(current[request.id] || []), officer.id])]
                                                  : (current[request.id] || []).filter(id => id !== officer.id),
                                              }))}
                                            />
                                            {officer.display_name}
                                          </label>
                                        ))}
                                      </div>
                                    )}
                                    {resources.filter(resource => resource.station_id === targetStationId && resource.status === 'available').length > 0 && (
                                      <div className="mt-3">
                                        <p className="text-xs font-medium text-slate-700 dark:text-slate-300">Available resources (optional)</p>
                                        <div className="mt-2 grid gap-1 sm:grid-cols-2">
                                          {resources.filter(resource => resource.station_id === targetStationId && resource.status === 'available').map(resource => {
                                            const selectedResources = backupResourceSelection[request.id] || [];
                                            return (
                                              <label key={resource.id} className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                                                <input
                                                  type="checkbox"
                                                  checked={selectedResources.includes(resource.id)}
                                                  disabled={updatingBackupRequestId === request.id || supportActionsLocked}
                                                  onChange={(event) => setBackupResourceSelection(current => ({
                                                    ...current,
                                                    [request.id]: event.target.checked
                                                      ? [...new Set([...(current[request.id] || []), resource.id])]
                                                      : (current[request.id] || []).filter(id => id !== resource.id),
                                                  }))}
                                                />
                                                {resource.name} · {resource.type}
                                              </label>
                                            );
                                          })}
                                        </div>
                                      </div>
                                    )}
                                    {selected.length>0 && <label className="mt-3 block text-xs font-medium text-slate-700 dark:text-slate-300">Station team lead · Records arrival and submits the team report
                                      <select value={selected[0]} disabled={updatingBackupRequestId===request.id||supportActionsLocked} onChange={e=>{const lead=e.target.value;setBackupOfficerSelection(current=>({...current,[request.id]:[lead,...(current[request.id]||[]).filter(id=>id!==lead)]}));}} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2 dark:border-slate-600 dark:bg-slate-800">
                                        {selected.map(id=><option key={id} value={id}>{officers.find(o=>o.id===id)?.display_name||id}</option>)}
                                      </select>
                                    </label>}
                                    <button
                                      onClick={() => handleDispatchBackupRequest(request)}
                                      disabled={updatingBackupRequestId === request.id || supportActionsLocked || selected.length === 0}
                                      className="mt-3 px-2.5 py-1.5 text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                                    >
                                      Dispatch supporting team
                                    </button>
                                  </div>
                                );
                              })()}

                              {request.status === 'assigned' && (
                                <p className="mt-3 text-xs text-green-700 dark:text-green-300">
                                  Supporting team dispatched. Its responders can submit their own contributions and complete their assignment in Responder.
                                </p>
                              )}

                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div>
                    <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-300 mb-3">
                      History ({historicalBackupRequests.length})
                    </h3>
                    {historicalBackupRequests.length === 0 ? (
                      <p className="text-sm text-slate-500 dark:text-slate-400">No completed backup request history.</p>
                    ) : (
                      <div className="space-y-3">
                        {historicalBackupRequests.map((request) => {
                          const statusColorMap: Record<BackupRequestStatus, string> = {
                            pending: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-300',
                            acknowledged: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
                            assigned: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300',
                            resolved: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300',
                            cancelled: 'bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-300',
                            rejected: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300',
                          };

                          return (
                            <div key={request.id} className="p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-700/40">
                              <div className="flex items-start justify-between gap-3">
                                <div>
                                  <p className="text-sm font-medium text-slate-800 dark:text-white">
                                    {request.requester?.display_name || request.requester?.email || 'Unknown requester'}
                                  </p>
                                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                                    Requested {formatDate(request.created_at)}
                                    {request.requested_agency?.short_name ? ` • ${request.requested_agency.short_name.toUpperCase()}` : ''}
                                    {request.requested_station?.name ? ` • ${request.requested_station.name}` : ''}
                                  </p>
                                </div>
                                <span className={`text-xs px-2 py-1 rounded capitalize ${statusColorMap[request.status]}`}>
                                  {request.status}
                                </span>
                              </div>
                              {request.reason && (
                                <p className="mt-2 text-sm text-slate-700 dark:text-slate-300">Reason: {request.reason}</p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}


        </div>
      </div>

      {selectedEvidenceIndex !== null && selectedEvidence && (
        <div
          className="fixed inset-0 z-[140] flex items-center justify-center bg-slate-950/80 p-4"
          role="presentation"
          onClick={() => setSelectedEvidenceIndex(null)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setSelectedEvidenceIndex(null);
            if (event.key === 'ArrowLeft') setSelectedEvidenceIndex((current) => current === null ? 0 : (current - 1 + mediaItems.length) % mediaItems.length);
            if (event.key === 'ArrowRight') setSelectedEvidenceIndex((current) => current === null ? 0 : (current + 1) % mediaItems.length);
          }}
        >
          <div role="dialog" aria-modal="true" aria-label={`Evidence ${selectedEvidenceIndex + 1} of ${mediaItems.length}`} className="relative flex max-h-[90vh] w-full max-w-5xl flex-col items-center gap-3" onClick={(event) => event.stopPropagation()}>
            <div className="flex w-full items-center justify-between text-sm text-white">
              <span>{selectedEvidence.type === 'video' ? 'Video' : 'Photo'} · Attachment {selectedEvidenceIndex + 1} of {mediaItems.length}</span>
              <button type="button" onClick={() => setSelectedEvidenceIndex(null)} aria-label="Close evidence viewer" className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg bg-white/10 text-2xl hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">×</button>
            </div>
            {selectedEvidence.provenance && (
              <div className="flex w-full flex-wrap items-center gap-2 text-white">
                <ReportPhotoProvenance provenance={selectedEvidence.provenance} showReason />
              </div>
            )}
            <div className="relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden rounded-xl bg-black/30">
              {selectedEvidence.type === 'video' ? (
                <div className="w-full text-center">
                  <div className={selectedEvidence.receivedAt ? 'relative mx-auto w-fit max-w-full' : undefined}>
                    <video key={selectedEvidence.url} src={selectedEvidence.url} controls playsInline preload="metadata"
                      onError={() => setFailedVideoUrl(selectedEvidence.url)} onLoadedData={() => setFailedVideoUrl(null)}
                      className={`mx-auto block max-h-[70vh] max-w-full rounded-lg bg-black ${selectedEvidence.receivedAt ? '' : 'w-full'}`} />
                    {selectedEvidence.receivedAt && (
                      <div className="pointer-events-none absolute inset-x-2 top-2 text-left">
                        <div className="w-fit max-w-full break-words rounded-md bg-slate-950/90 px-2 py-1 text-xs leading-snug tabular-nums text-white sm:text-sm">
                          <ReportMediaTimestamp receivedAt={selectedEvidence.receivedAt} />
                        </div>
                      </div>
                    )}
                  </div>
                  {failedVideoUrl === selectedEvidence.url && <p role="alert" className="p-4 text-sm text-white">This video could not play here. <a href={selectedEvidence.url} target="_blank" rel="noopener noreferrer" className="font-semibold underline">Open the original video</a></p>}
                </div>
              ) : (
                <figure className="relative max-w-full overflow-hidden rounded-lg">
                  <img src={selectedEvidence.url} alt={`Evidence ${selectedEvidenceIndex + 1}`} className="block max-h-[78vh] max-w-full object-contain" />
                  {(selectedEvidence.receivedAt || selectedEvidence.capturedAt) && (
                    <figcaption className="absolute inset-x-0 bottom-0 break-words bg-slate-950/90 px-3 py-2 text-xs leading-snug tabular-nums text-white sm:text-sm">
                      <ReportMediaTimestamp receivedAt={selectedEvidence.receivedAt} capturedAt={selectedEvidence.capturedAt} />
                    </figcaption>
                  )}
                </figure>
              )}
              {mediaItems.length > 1 && (
                <>
                  <button type="button" onClick={() => setSelectedEvidenceIndex((current) => current === null ? 0 : (current - 1 + mediaItems.length) % mediaItems.length)} aria-label="Previous evidence" className="absolute left-3 inline-flex min-h-11 min-w-11 items-center justify-center rounded-full bg-black/60 text-2xl text-white hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">‹</button>
                  <button type="button" onClick={() => setSelectedEvidenceIndex((current) => current === null ? 0 : (current + 1) % mediaItems.length)} aria-label="Next evidence" className="absolute right-3 inline-flex min-h-11 min-w-11 items-center justify-center rounded-full bg-black/60 text-2xl text-white hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">›</button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {showFinalReportModal && !isRejected && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" role="presentation">
          <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto" role="dialog" aria-modal="true" aria-labelledby="final-report-title">
            <div className="sticky top-0 bg-white dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 px-6 py-4 flex items-center justify-between">
               <h2 id="final-report-title" className="text-xl font-semibold text-slate-800 dark:text-white flex items-center gap-2">
                <FileText size={24} />
                Final Report - Close Incident
              </h2>
              <button
                onClick={() => setShowFinalReportModal(false)}
                className="p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-4">
                <p className="text-sm text-yellow-800 dark:text-yellow-200">
                  You are about to close this incident. Please complete the final report before proceeding.
                </p>
              </div>

              {/* Common Fields */}
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Summary <span className="text-red-500">*</span>
                </label>
                <textarea
                  value={finalReportData.summary}
                  onChange={(e) => setFinalReportData(prev => ({ ...prev, summary: e.target.value }))}
                  placeholder="Brief summary of the incident and resolution..."
                  rows={3}
                  className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Actions Taken <span className="text-red-500">*</span>
                </label>
                <textarea
                  value={finalReportData.actionsTaken}
                  onChange={(e) => setFinalReportData(prev => ({ ...prev, actionsTaken: e.target.value }))}
                  placeholder="List all actions taken to resolve this incident..."
                  rows={3}
                  className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Outcome <span className="text-red-500">*</span>
                </label>
                <textarea
                  value={finalReportData.outcome}
                  onChange={(e) => setFinalReportData(prev => ({ ...prev, outcome: e.target.value }))}
                  placeholder="Final outcome and current status..."
                  rows={2}
                  className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white"
                />
              </div>

              {/* Agency-Specific Fields */}
              {incident?.agency_type?.toLowerCase() === 'pnp' && (
                <div className="border-t border-slate-200 dark:border-slate-700 pt-4 mt-4">
                  <h3 className="text-sm font-semibold text-blue-600 dark:text-blue-400 mb-3">PNP Specific Details</h3>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm text-slate-600 dark:text-slate-400 mb-1">Case Number</label>
                      <input
                        type="text"
                        value={finalReportData.caseNumber || ''}
                        onChange={(e) => setFinalReportData(prev => ({ ...prev, caseNumber: e.target.value }))}
                        placeholder="e.g., PNP-2024-001234"
                        className="w-full px-3 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm text-slate-600 dark:text-slate-400 mb-1">Suspects</label>
                      <input
                        type="text"
                        value={finalReportData.suspects || ''}
                        onChange={(e) => setFinalReportData(prev => ({ ...prev, suspects: e.target.value }))}
                        placeholder="Suspect information if any"
                        className="w-full px-3 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white text-sm"
                      />
                    </div>
                  </div>
                  <div className="mt-3">
                    <label className="block text-sm text-slate-600 dark:text-slate-400 mb-1">Evidence Collected</label>
                    <input
                      type="text"
                      value={finalReportData.evidence || ''}
                      onChange={(e) => setFinalReportData(prev => ({ ...prev, evidence: e.target.value }))}
                      placeholder="List of evidence collected"
                      className="w-full px-3 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white text-sm"
                    />
                  </div>
                </div>
              )}

              {incident?.agency_type?.toLowerCase() === 'bfp' && (
                <div className="border-t border-slate-200 dark:border-slate-700 pt-4 mt-4">
                  <h3 className="text-sm font-semibold text-red-600 dark:text-red-400 mb-3">BFP Specific Details</h3>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm text-slate-600 dark:text-slate-400 mb-1">Fire Origin</label>
                      <input
                        type="text"
                        value={finalReportData.fireOrigin || ''}
                        onChange={(e) => setFinalReportData(prev => ({ ...prev, fireOrigin: e.target.value }))}
                        placeholder="Determined origin of fire"
                        className="w-full px-3 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm text-slate-600 dark:text-slate-400 mb-1">Estimated Damage</label>
                      <input
                        type="text"
                        value={finalReportData.estimatedDamage || ''}
                        onChange={(e) => setFinalReportData(prev => ({ ...prev, estimatedDamage: e.target.value }))}
                        placeholder="e.g., ₱500,000"
                        className="w-full px-3 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white text-sm"
                      />
                    </div>
                  </div>
                  <div className="mt-3">
                    <label className="block text-sm text-slate-600 dark:text-slate-400 mb-1">Casualties</label>
                    <input
                      type="text"
                      value={finalReportData.casualties || ''}
                      onChange={(e) => setFinalReportData(prev => ({ ...prev, casualties: e.target.value }))}
                      placeholder="Injuries or fatalities if any"
                      className="w-full px-3 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white text-sm"
                    />
                  </div>
                </div>
              )}

              {incident?.agency_type?.toLowerCase() === 'mdrrmo' && (
                <div className="border-t border-slate-200 dark:border-slate-700 pt-4 mt-4">
                  <h3 className="text-sm font-semibold text-orange-600 dark:text-orange-400 mb-3">MDRRMO Specific Details</h3>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm text-slate-600 dark:text-slate-400 mb-1">Affected Families</label>
                      <input
                        type="text"
                        value={finalReportData.affectedFamilies || ''}
                        onChange={(e) => setFinalReportData(prev => ({ ...prev, affectedFamilies: e.target.value }))}
                        placeholder="Number of families affected"
                        className="w-full px-3 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-sm text-slate-600 dark:text-slate-400 mb-1">Evacuees</label>
                      <input
                        type="text"
                        value={finalReportData.evacuees || ''}
                        onChange={(e) => setFinalReportData(prev => ({ ...prev, evacuees: e.target.value }))}
                        placeholder="Number of evacuees"
                        className="w-full px-3 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white text-sm"
                      />
                    </div>
                  </div>
                  <div className="mt-3">
                    <label className="block text-sm text-slate-600 dark:text-slate-400 mb-1">Assistance Provided</label>
                    <input
                      type="text"
                      value={finalReportData.assistanceProvided || ''}
                      onChange={(e) => setFinalReportData(prev => ({ ...prev, assistanceProvided: e.target.value }))}
                      placeholder="Relief goods, shelter, etc."
                      className="w-full px-3 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white text-sm"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Recommendations (optional)
                </label>
                <textarea
                  value={finalReportData.recommendations || ''}
                  onChange={(e) => setFinalReportData(prev => ({ ...prev, recommendations: e.target.value }))}
                  placeholder="Any recommendations for future prevention or follow-up..."
                  rows={2}
                  className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white"
                />
              </div>
            </div>

            <div className="sticky bottom-0 bg-white dark:bg-slate-800 border-t border-slate-200 dark:border-slate-700 px-6 py-4 flex justify-end gap-3">
              <button
                onClick={() => setShowFinalReportModal(false)}
                className="px-4 py-2 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleSubmitFinalReport}
                disabled={savingFinalReport || !reportPermissions.canApprovePublish}
                className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center gap-2"
              >
                {savingFinalReport ? (
                  <>
                    <Loader2 size={18} className="animate-spin" aria-hidden="true" />
                    Saving...
                  </>
                ) : (
                  <>
                    <FileText size={18} />
                    Approve and publish reviewed report
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Enhanced Final Report Modal (with drafts) */}
      <FinalReportModal
        isOpen={showEnhancedReportModal && !isRejected}
        onClose={() => setShowEnhancedReportModal(false)}
        incident={incident}
        agencyConfiguration={availableAgencies.find((agency) => normalizeAgency(agency.short_name) === normalizeAgency(incident?.agency_type))}
        existingFinalReport={finalReport}
        readOnly={isLocked}
        canPrepareDraft={reportPermissions.canPrepareDraft}
        canSubmitForChiefReview={reportPermissions.canSubmitForChiefReview}
        canApprovePublish={reportPermissions.canApprovePublish}
        latestUnitReport={unitReports.length > 0 ? unitReports[0] : null}
        unitReports={unitReports}
        onReportPublished={() => {
          loadFinalReport();
          loadDraft();
          loadIncident(); // status might change
          loadIncidentStationAssignments();
          loadResources();
          loadHistory();
          loadAssignmentHistory();
        }}
        onDraftSaved={() => {
          loadDraft();
        }}
      />

      {/* Add Agency Modal */}
      {showAddAgencyModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" role="presentation">
          <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl max-w-md w-full" role="dialog" aria-modal="true" aria-labelledby="support-dialog-title">
            <div className="border-b border-slate-200 dark:border-slate-700 px-6 py-4 flex items-center justify-between">
               <h2 id="support-dialog-title" className="text-lg font-semibold text-slate-800 dark:text-white flex items-center gap-2">
                <Users size={20} />
                Request Agency Support
              </h2>
              <button
                onClick={() => {
                  setShowAddAgencyModal(false);
                  setSelectedAgencyToAdd(null);
                }}
                aria-label="Close support request dialog"
                className="min-h-10 min-w-10 flex items-center justify-center p-1 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:bg-slate-700 rounded"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                  Select Agency
                </label>
                <select
                  value={selectedAgencyToAdd || ''}
                  onChange={(e) => setSelectedAgencyToAdd(e.target.value ? Number(e.target.value) : null)}
                  className="w-full px-4 py-2 border border-slate-200 dark:border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-700 dark:text-white"
                >
                  <option value="">Choose an agency...</option>
                  {availableAgencies.filter((agency) => selectedAgencyRole === 'lead' ? agency.routing_role !== 'support' : agency.routing_role !== 'primary').map((agency) => (
                    <option key={agency.id} value={agency.id}>
                      {agency.short_name} - {agency.name}
                    </option>
                  ))}
                </select>
                {availableAgencies.length === 0 && (
                  <p className="text-sm text-slate-500 mt-1">All agencies are already involved in this incident.</p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
                  Role
                </label>
                <div className="flex gap-4">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="agencyRole"
                      value="supporting"
                      checked={selectedAgencyRole === 'supporting'}
                      onChange={() => { setSelectedAgencyRole('supporting'); setSelectedAgencyToAdd(null); }}
                      className="w-4 h-4 text-blue-600"
                    />
                    <span className="text-sm text-slate-700 dark:text-slate-300">Supporting</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="agencyRole"
                      value="lead"
                      checked={selectedAgencyRole === 'lead'}
                      onChange={() => { setSelectedAgencyRole('lead'); setSelectedAgencyToAdd(null); }}
                      className="w-4 h-4 text-purple-600"
                    />
                    <span className="text-sm text-slate-700 dark:text-slate-300">Lead Coordinator</span>
                  </label>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  {selectedAgencyRole === 'lead'
                    ? 'This agency will coordinate the multi-agency response.'
                    : 'This agency will provide support to the primary agency.'
                  }
                </p>
              </div>
            </div>

            <div className="border-t border-slate-200 dark:border-slate-700 px-6 py-4 flex justify-end gap-3">
              <button
                onClick={() => {
                  setShowAddAgencyModal(false);
                  setSelectedAgencyToAdd(null);
                }}
                className="px-4 py-2 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleAddAgency}
                disabled={!selectedAgencyToAdd || addingAgency}
                className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center gap-2"
              >
                {addingAgency ? (
                  <>
                    <RefreshCcw size={16} className="animate-spin" />
                    Adding...
                  </>
                ) : (
                  <>
                    <Plus size={16} />
                    Request Support
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Re-open Confirmation Modal */}
      {showReopenConfirmModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100] animate-in fade-in duration-200" role="presentation">
          <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-2xl w-full max-w-md mx-4 overflow-hidden border border-slate-100 dark:border-slate-700 animate-in zoom-in-95 duration-200" role="dialog" aria-modal="true" aria-labelledby="reopen-dialog-title">
            <div className="p-6">
              <div className="flex items-center gap-4 mb-4">
                <div className="w-12 h-12 rounded-full bg-amber-100 dark:bg-amber-900/40 flex items-center justify-center flex-shrink-0">
                  <Unlock className="w-6 h-6 text-amber-600 dark:text-amber-400" />
                </div>
                <div>
                   <h3 id="reopen-dialog-title" className="text-xl font-bold text-slate-900 dark:text-white">Re-open incident?</h3>
                  <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                    Available previous responders will be restored and the report will return to In Progress. If none are available, it returns to Pending for a new response assignment.
                  </p>
                </div>
              </div>

              <div className="bg-slate-50 dark:bg-slate-900/50 rounded-xl p-4 mb-6 text-sm text-slate-600 dark:text-slate-400 border border-slate-100 dark:border-slate-800">
                <p>Note: This action will be recorded in the audit logs and status history.</p>
              </div>

              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => setShowReopenConfirmModal(false)}
                  className="flex-1 px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-200 font-medium hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={confirmReopenIncident}
                  className="flex-1 px-4 py-3 rounded-xl bg-amber-600 text-white font-medium hover:bg-amber-700 transition-colors shadow-lg shadow-amber-600/20"
                >
                  Confirm Re-open
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={releaseConfirmation !== null}
        onCancel={() => { if (releasingTeamId === null) setReleaseConfirmation(null); }}
        onConfirm={() => void confirmOperationalRelease()}
        title="Release station team?"
        confirmLabel={releasingTeamId !== null ? 'Releasing…' : 'Release team'}
        tone="default"
        busy={releasingTeamId !== null}
        description={<>
          <span className="block font-semibold">{releaseConfirmation?.stationName}</span>
          <span className="mt-2 block">Confirm this team has finished its response. Its officers and deployed resources will become available for other incidents.</span>
          <span className="mt-2 block text-sm text-fg-muted">Reports and roster history will be kept. Releasing the last active team marks the incident Resolved when no assistance requests are awaiting action. Final report publication and closure remain separate.</span>
          {releaseError && <span role="alert" className="mt-3 block text-red-700 dark:text-red-300">{releaseError}</span>}
        </>}
      />

      <ConfirmDialog
        isOpen={showChangeReview && pendingResponseChange !== null}
        onCancel={() => { if (!updating) setShowChangeReview(false); }}
        onConfirm={() => void confirmChangeReview()}
        busy={updating}
        tone={pendingResponseChange?.mode === 'reject' ? 'danger' : 'default'}
        confirmDisabled={pendingResponseChange?.mode === 'reject' && (!pendingResponseChange.notes.trim() || !canRejectReport)}
        title={pendingResponseChange?.mode === 'reject' ? 'Reject this report?' : pendingResponseChange?.mode === 'routing' ? 'Change report routing' : pendingResponseChange?.mode === 'team' ? 'Confirm response team' : 'Confirm incident action'}
        confirmLabel={pendingResponseChange?.mode === 'reject' ? 'Confirm rejection' : pendingResponseChange?.mode === 'routing' ? 'Apply routing change' : pendingResponseChange?.mode === 'team' ? 'Save team assignment' : 'Confirm action'}
        description={<>
          <span className="block text-sm leading-6 text-slate-600 dark:text-slate-300">{pendingResponseChange?.mode === 'routing' ? 'This saves station responsibility. It does not dispatch a team.' : pendingResponseChange?.mode === 'reject' ? 'The resident will be notified. The reason remains in the incident history.' : 'Review these changes before saving.'}</span>
          <ul className="mt-3 max-h-72 space-y-2 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm dark:border-slate-700 dark:bg-slate-900">{changeSummary(pendingResponseChange?.mode === 'reject' ? { ...pendingResponseChange, notes: '' } : pendingResponseChange).map(change => <li key={change} className="break-words">{change}</li>)}</ul>
          {pendingResponseChange?.mode === 'reject' && <label className="mt-4 block text-sm font-semibold text-slate-800 dark:text-slate-100">Rejection reason (required)
            <textarea required maxLength={1000} rows={4} value={pendingResponseChange.notes} onChange={event => { const reason = event.target.value; setRejectionReason(reason); setPendingResponseChange(current => current ? { ...current, notes: reason } : current); }} className="mt-2 block w-full rounded-lg border border-slate-300 bg-white p-3 font-normal text-slate-900 focus:outline-none focus:ring-2 focus:ring-red-500 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100" placeholder="Explain your decision after reviewing the resident’s report and evidence" />
            <span className="mt-2 block text-xs font-normal leading-5 text-slate-600 dark:text-slate-300">Confirm only after reviewing the evidence. AI classification alone does not establish that a report is false.</span>
          </label>}
          {pendingResponseChange?.status === 'resolved' && <span className="mt-3 block text-sm text-emerald-800 dark:text-emerald-200">Resolving releases remaining teams and resources. Response records are preserved.</span>}
        </>}
      />

    </div>
  );
}

export default IncidentDetail;
