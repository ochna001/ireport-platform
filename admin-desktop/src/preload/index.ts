import type { IncidentPriority, PriorityDecisionInput } from '../shared/incidentIntake';
import type { AgencyConfigurationInput, DispatchCapability } from '../shared/agency';
import type { ResponderActivity, ResponderActivityRequest } from '../shared/responderActivity';
import type { IncidentIntake, IntakeAction, DispatchReviewSettings, DispatchReviewQueue, ChiefReviewAction, ChiefSupervisionDashboard } from "../shared/incidentIntake";
import { contextBridge, ipcRenderer } from 'electron';
import type { IncidentChatMessage, IncidentChatRequest, SendIncidentChatRequest } from '../shared/incidentChat';
import type { DemoDatasetMode, DemoDatasetStage, DemoDatasetStatus } from '../main/demoDatasetSwitch';
import type { DispatchIncidentInput } from '../main/incidentWorkflow';
import type { DeviceLocationAddress } from '../main/deviceLocationAddress';
import type { SyncStatus } from '../main/sync';
import type { BfpEngine, ClearBfpEngineInput, SaveBfpEngineInput } from '../shared/bfpEngines';
import type { ClearPnpPatrolTeamInput, PnpPatrolTeam, SavePnpPatrolTeamInput } from '../shared/pnpPatrolTeams';

type UpdateIncidentInput = DispatchIncidentInput & { updatedBy: string; updatedById?: string };

// Expose protected methods to renderer
contextBridge.exposeInMainWorld('api', {
  playNotificationSound: () => ipcRenderer.invoke('notifications:playSound'),
  getDemoDatasetStatus: () => ipcRenderer.invoke('demoDataset:status'),
  switchDemoDataset: (request: { expected: DemoDatasetMode; target: DemoDatasetMode }) => ipcRenderer.invoke('demoDataset:switch', request),
  resetDemoDataset: () => ipcRenderer.invoke('demoDataset:reset'),
  onDemoDatasetProgress: (callback: (stage: DemoDatasetStage) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, stage: DemoDatasetStage) => callback(stage);
    ipcRenderer.on('demoDataset:progress', listener);
    return () => ipcRenderer.removeListener('demoDataset:progress', listener);
  },
  localRoleSwitcherAvailable: () => ipcRenderer.invoke('localRoles:available'),
  getLocalRoleState: () => ipcRenderer.invoke('localRoles:state'),
  unlockLocalRoles: (pin: string) => ipcRenderer.invoke('localRoles:unlock', pin),
  registerStationRoleLogins: (password: string) => ipcRenderer.invoke('localRoles:register', password),
  openLocalRoleSwitcher: () => ipcRenderer.invoke('localRoles:open'),
  listLocalRoleStations: () => ipcRenderer.invoke('localRoles:list'),
  switchLocalRole: (input: { stationId?: number; role: 'Admin' | 'Chief' | 'Desk Officer' }) => ipcRenderer.invoke('localRoles:switch', input),
  onLocalRoleChanged: (callback: (profile: any) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, profile: any) => callback(profile);
    ipcRenderer.on('localRoles:changed', listener);
    return () => { ipcRenderer.removeListener('localRoles:changed', listener); };
  },
  getIncidentPriority: (params: { incidentId: string; actorId: string }) => ipcRenderer.invoke('priority:get', params),
  setIncidentPriority: (params: PriorityDecisionInput) => ipcRenderer.invoke('priority:set', params),
  getIncidentIntake: (params: { incidentId: string; actorId: string }) => ipcRenderer.invoke("incidents:getIntake", params),
  manageIncidentIntake: (params: IntakeAction) => ipcRenderer.invoke("incidents:manageIntake", params),
  getDispatchReviewSettings: (actorId: string) => ipcRenderer.invoke("dispatch:getReviewSettings", actorId),
  saveDispatchReviewSettings: (params: DispatchReviewSettings & { actorId: string }) => ipcRenderer.invoke("dispatch:saveReviewSettings", params),
  getDispatchReviewQueue: (actorId: string) => ipcRenderer.invoke("dispatch:getReviewQueue", actorId),
  getChiefSupervisionDashboard: (actorId: string) => ipcRenderer.invoke('chief:getSupervision', actorId),
  manageChiefIncidentReview: (params: ChiefReviewAction) => ipcRenderer.invoke('chief:manageReview', params),
  // Database operations
  getIncidents: (filters?: { agency?: string; status?: string; statuses?: string[]; workQueue?: import('../shared/incidentAssignment').IncidentWorkQueue; multiAgency?: boolean; municipality?: string; barangay?: string; incident_type?: string; limit?: number; stationId?: number; page?: number; pageSize?: number; search?: string; sortBy?: string; sortDirection?: 'asc' | 'desc'; from?: string; to?: string }) =>
    ipcRenderer.invoke('db:getIncidents', filters),

  getIncident: (id: string) =>
    ipcRenderer.invoke('db:getIncident', id),
  getIncidentArrivalEta: (id: string) =>
    ipcRenderer.invoke('incidents:getArrivalEta', id),

  requestResidentClarification: (params: { incidentId: string; question: string; requestedById?: string }) =>
    ipcRenderer.invoke('incidents:requestResidentClarification', params),
  getResidentConversation: (incidentId: string) =>
    ipcRenderer.invoke('incidents:getResidentConversation', incidentId),
  getTeamMessages: (incidentId: string) => ipcRenderer.invoke('teamChat:list', incidentId),
  sendTeamMessage: (params: { incidentId: string; clientMessageId: string; body: string }) => ipcRenderer.invoke('teamChat:send', params),
  getIncidentMessages: (params: IncidentChatRequest) => ipcRenderer.invoke('incidents:getMessages', params),
  sendIncidentMessage: (params: SendIncidentChatRequest) => ipcRenderer.invoke('incidents:sendMessage', params),

  getIncidentAIReport: (incidentId: string) =>
    ipcRenderer.invoke('db:getIncidentAIReport', incidentId),

  getIncidentTriageAssessment: (incidentId: string) =>
    ipcRenderer.invoke('db:getIncidentTriageAssessment', incidentId),
  getDispatchRecommendation: (incidentId: string) =>
    ipcRenderer.invoke('db:getDispatchRecommendation', incidentId),
  persistDerivedDispatchRecommendation: (params: { incidentId: string; recommendedAgency?: string | null; recommendedStatus?: string | null; stationId?: number | null; stationName?: string | null; resourceIds?: number[]; officerIds?: string[]; requiredCapabilities?: string[]; reasonCodes?: string[]; confidence?: number | null; emergencyState?: string | null; dispatchPriority?: number | null; incidentType?: string | null; assessmentOverview?: string | null; assessmentReasoning?: unknown[]; recommendedAdminActions?: string[] }) =>
    ipcRenderer.invoke('db:persistDerivedDispatchRecommendation', params),
  approveDispatchRecommendation: (params: { recommendationId: string; incidentId: string; stationId: number; officerIds?: string[]; resourceIds?: number[]; approvedBy: string; overrideReason?: string }) =>
    ipcRenderer.invoke('db:approveDispatchRecommendation', params),
  recordDispatchReviewFeedback: (params: { incidentId: string; recommendationId?: string | null; reviewerId: string; verdict: 'accepted' | 'modified' | 'rejected' | 'not_applicable'; actualIncidentType?: string; actualSeverity?: number | null; actualAgencyCodes?: string[]; finalCapabilities?: string[]; reasonCodes?: string[]; notes?: string }) =>
    ipcRenderer.invoke('db:recordDispatchReviewFeedback', params),
  getAIWeeklyMetrics: () => ipcRenderer.invoke('db:getAIWeeklyMetrics'),

  getBfpEngines: (stationId: number) => ipcRenderer.invoke('bfpEngines:list', stationId),
  saveBfpEngine: (params: SaveBfpEngineInput) => ipcRenderer.invoke('bfpEngines:save', params),
  clearBfpEngine: (params: ClearBfpEngineInput) => ipcRenderer.invoke('bfpEngines:clear', params),
  getPnpPatrolTeams: (stationId: number) => ipcRenderer.invoke('pnpPatrolTeams:list', stationId),
  savePnpPatrolTeam: (params: SavePnpPatrolTeamInput) => ipcRenderer.invoke('pnpPatrolTeams:save', params),
  clearPnpPatrolTeam: (params: ClearPnpPatrolTeamInput) => ipcRenderer.invoke('pnpPatrolTeams:clear', params),
  updateIncidentStatus: (params: UpdateIncidentInput) =>
    ipcRenderer.invoke('db:updateIncidentStatus', params),

  reopenIncident: (params: { id: string; updatedBy: string; updatedById?: string; notes?: string }) =>
    ipcRenderer.invoke('incidents:reopen', params),

  getStats: (filters?: { from?: string; to?: string; skipCache?: boolean; stationId?: number; agency?: string }) =>
    ipcRenderer.invoke('db:getStats', filters),

  getAuditLog: (incidentId: string) =>
    ipcRenderer.invoke('db:getAuditLog', incidentId),

  getIncidentAssignmentHistory: (incidentId: string) =>
    ipcRenderer.invoke('db:getIncidentAssignmentHistory', incidentId),

  getAgencyStations: () =>
    ipcRenderer.invoke('db:getAgencyStations'),

  getNearbyServices: (params: { latitude: number; longitude: number; radius?: number }) =>
    ipcRenderer.invoke('db:getNearbyServices', params),
  getDeviceLocationAddress: (params: { latitude: number; longitude: number }) =>
    ipcRenderer.invoke('location:deviceAddress', params),

  // Sync operations
  getSyncStatus: () =>
    ipcRenderer.invoke('sync:status'),

  syncNow: () =>
    ipcRenderer.invoke('sync:now'),

  // User management
  getUsers: (filters?: { role?: string; agency?: string; stationId?: number; search?: string; includeDisabled?: boolean; needsAssignment?: boolean }) =>
    ipcRenderer.invoke('users:getAll', filters),
  getPendingResponderCount: () => ipcRenderer.invoke('users:getPendingResponderCount'),

  getUserById: (id: string) =>
    ipcRenderer.invoke('users:getById', id),
  getResponderActivity: (params: ResponderActivityRequest) => ipcRenderer.invoke('users:getResponderActivity', params),

  updateUser: (params: { id: string; updates: any }) =>
    ipcRenderer.invoke('users:update', params),

  getDispatchCapabilities: () => ipcRenderer.invoke('agencies:getCapabilities'),

  getAgencies: () =>
    ipcRenderer.invoke('users:getAgencies'),

  createAgency: (data: AgencyConfigurationInput) =>
    ipcRenderer.invoke('agencies:create', data),

  updateAgency: (params: { id: number; updates: AgencyConfigurationInput }) =>
    ipcRenderer.invoke('agencies:update', params),

  deleteAgency: (id: number) =>
    ipcRenderer.invoke('agencies:delete', id),

  // Stations
  createStation: (data: any) =>
    ipcRenderer.invoke('stations:create', data),

  updateStation: (params: { id: number; updates: any }) =>
    ipcRenderer.invoke('stations:update', params),

  deleteStation: (id: number) =>
    ipcRenderer.invoke('stations:delete', id),

  // Resources
  getResources: () =>
    ipcRenderer.invoke('resources:getAll'),

  createResource: (data: any) =>
    ipcRenderer.invoke('resources:create', data),

  updateResource: (params: { id: number; updates: any }) =>
    ipcRenderer.invoke('resources:update', params),

  deleteResource: (id: number) =>
    ipcRenderer.invoke('resources:delete', id),

  // Officers
  getOfficersByAgency: (agencyType: string) =>
    ipcRenderer.invoke('officers:getByAgency', agencyType),

  // Final Reports
  createFinalReport: (params: { incidentId: string; reportDetails: any; completedBy: string }) =>
    ipcRenderer.invoke('finalReports:create', params),

  getFinalReport: (incidentId: string) =>
    ipcRenderer.invoke('finalReports:get', incidentId),

  // Security Logging
  logSecurityAction: (params: { action: string; details: any; userId?: string; userEmail?: string; entityType?: string; entityId?: string }) =>
    ipcRenderer.invoke('security:log', params),

  getSecurityLogs: (filters?: { limit?: number; action?: string }) =>
    ipcRenderer.invoke('security:getLogs', filters),

  getActivityLogs: (filters?: { fromDate?: string; toDate?: string; entityType?: string; action?: string; userEmail?: string; search?: string; offset?: number; limit?: number }) =>
    ipcRenderer.invoke('security:getActivityLogs', filters),

  // User Creation
  createUser: (userData: { email: string; password: string; displayName: string; role: string; agencyId?: number; stationId?: number; phoneNumber?: string; dateOfBirth?: string }) =>
    ipcRenderer.invoke('users:create', userData),

  deleteUser: (userId: string) =>
    ipcRenderer.invoke('users:delete', userId),
  getOfficerAvailabilityReset: () => ipcRenderer.invoke('officers:availabilityResetInfo'),
  resetOfficerAvailability: () => ipcRenderer.invoke('officers:resetAvailability'),
  resetOfficerAssignments: () => ipcRenderer.invoke('officers:resetAssignments'),
  revertOfficerAvailability: (resetId: string) => ipcRenderer.invoke('officers:revertAvailability', resetId),

  resetUserPassword: (params: { userId: string; newPassword: string }) =>
    ipcRenderer.invoke('users:resetPassword', params),

  // Auth
  loginPin: () => ipcRenderer.invoke('auth:loginPin'),
  hasAuthSession: () => ipcRenderer.invoke('auth:hasSession'),
  loginChief: (params: { email: string; password: string }) =>
    ipcRenderer.invoke('auth:loginChief', params),
  loginOfficer: (params: { email: string; password: string }) =>
    ipcRenderer.invoke('auth:loginOfficer', params),

  logout: () =>
    ipcRenderer.invoke('auth:logout'),

  previewReportStudio: (request: import('../shared/reportStudio').StudioRequest) => ipcRenderer.invoke('reports:studio-preview', request),
  exportReportStudio: (request: import('../shared/reportStudio').StudioRequest & import('../shared/reportStudio').StudioExportOptions & { format: 'xlsx' | 'csv' | 'pdf' }) => ipcRenderer.invoke('reports:studio-export', request),
  // Export
  getMdrrmoTally: (request: import('../shared/mdrrmoTally').MdrrmoTallyRequest) => ipcRenderer.invoke('reports:mdrrmo-tally', request),
  exportMdrrmoTally: (request: import('../shared/mdrrmoTally').MdrrmoTallyExportRequest) => ipcRenderer.invoke('reports:export-mdrrmo-tally', request),
  exportIncidents: (params: { format: 'csv' | 'json'; filters?: any }) =>
    ipcRenderer.invoke('export:incidents', params),

  savePdf: (params: { html: string; filename: string }) =>
    ipcRenderer.invoke('report:save-pdf', params),

  savePdfBytes: (params: import('../shared/pdfExport').PdfBytesRequest) =>
    ipcRenderer.invoke('report:save-pdf-bytes', params),

  previewPdf: (params: { html: string; filename: string }) =>
    ipcRenderer.invoke('report:preview-pdf', params),

  openExternal: (url: string) =>
    ipcRenderer.invoke('app:openExternal', url),

  // Unit Reports
  getUnitReportsByIncident: (incidentId: string) =>
    ipcRenderer.invoke('unitReports:getByIncident', incidentId),

  // Media
  uploadMedia: (params: { incidentId: string; filePath: string; fileName: string; mediaType: 'photo' | 'video' }) =>
    ipcRenderer.invoke('media:upload', params),
  getMediaByIncident: (incidentId: string) =>
    ipcRenderer.invoke('media:getByIncident', incidentId),
  deleteMedia: (params: { mediaId: number; storagePath: string }) =>
    ipcRenderer.invoke('media:delete', params),
  openFileDialog: (options?: { filters?: any[] }) =>
    ipcRenderer.invoke('dialog:openFile', options),

  // Notifications
  getNotificationsByUser: (userId: string) =>
    ipcRenderer.invoke('notifications:getByUser', userId),
  getNotificationsPage: (params: { userId: string; offset: number; limit: number; search?: string; unreadOnly?: boolean }) =>
    ipcRenderer.invoke('notifications:getPage', params),
  markNotificationAsRead: (notificationId: number, userId?: string) =>
    ipcRenderer.invoke('notifications:markAsRead', notificationId, userId),
  markIncidentNotificationsAsRead: (incidentId: string, userId: string) => ipcRenderer.invoke('notifications:markIncidentRead', incidentId, userId),
  markAllNotificationsAsRead: (userId: string) =>
    ipcRenderer.invoke('notifications:markAllAsRead', userId),
  getUnreadNotificationCount: (userId: string) =>
    ipcRenderer.invoke('notifications:getUnreadCount', userId),

  // Incident Agencies (Multi-Agency Coordination)
  getIncidentAgencies: (incidentId: string) =>
    ipcRenderer.invoke('incidentAgencies:get', incidentId),
  getIncidentStationAssignments: (incidentId: string) =>
    ipcRenderer.invoke('incidentStationAssignments:get', incidentId),
  getActiveStationAssignments: (stationId?: number) =>
    ipcRenderer.invoke('incidentStationAssignments:getActiveByStation', stationId),
  releaseStationOperationalTeam: (params: { assignmentId: number; expectedRevision: number; actorId?: string }) =>
    ipcRenderer.invoke('incidentStationAssignments:releaseOperational', params),
  releaseSupportingStationTeam: (params: { assignmentId: number; expectedRevision: number; actorId?: string }) =>
    ipcRenderer.invoke('incidentStationAssignments:release', params),
  addIncidentAgency: (params: { incidentId: string; agencyId: number; role: 'primary' | 'lead' | 'supporting' }) =>
    ipcRenderer.invoke('incidentAgencies:add', params),
  updateIncidentAgencyRole: (params: { id: number; role: 'primary' | 'lead' | 'supporting' }) =>
    ipcRenderer.invoke('incidentAgencies:updateRole', params),
  acknowledgeIncidentAgency: (id: number) =>
    ipcRenderer.invoke('incidentAgencies:acknowledge', id),
  removeIncidentAgency: (id: number) =>
    ipcRenderer.invoke('incidentAgencies:remove', id),
  getAvailableAgencies: (incidentId: string) =>
    ipcRenderer.invoke('incidentAgencies:getAvailable', incidentId),

  // Backup Requests (Phase 2 Workflow)
  getIncomingStationBackupRequests: () =>
    ipcRenderer.invoke('backupRequests:getIncomingForStation'),
  getBackupRequestsByIncident: (incidentId: string) =>
    ipcRenderer.invoke('backupRequests:getByIncident', incidentId),
  respondToBackupRequest: (params: { id: number; decision: 'accepted' | 'rejected' | 'routed'; targetStationId?: number | null; handledById?: string; notes?: string }) =>
    ipcRenderer.invoke('backupRequests:respond', params),
  dispatchBackupRequest: (params: { id: number; stationId: number; officerIds: string[]; resourceIds?: number[]; handledById?: string }) =>
    ipcRenderer.invoke('backupRequests:dispatch', params),
  dispatchBfpEngineBackup: (params: { id: number; stationId: number; engineNumber: number; engineRevision: number; handledById?: string }) =>
    ipcRenderer.invoke('backupRequests:dispatchBfpEngine', params),
  dispatchJoinedAgencyTeam: (params: { incidentId: string; stationId: number; officerIds: string[]; resourceIds: number[]; handledById?: string }) =>
    ipcRenderer.invoke('incidentAgencies:dispatchTeam', params),
  dispatchBfpEngineSupport: (params: { incidentId: string; stationId: number; engineNumber: number; engineRevision: number; handledById?: string }) =>
    ipcRenderer.invoke('incidentAgencies:dispatchBfpEngineSupport', params),
  updateBackupRequestStatus: (params: { id: number; status: 'pending' | 'acknowledged' | 'assigned' | 'resolved' | 'cancelled' | 'rejected'; handledById?: string; notes?: string; targetAgencyId?: number | null; targetStationId?: number | null }) =>
    ipcRenderer.invoke('backupRequests:updateStatus', params),

  // Final Report Drafts
  getFinalReportDraft: (incidentId: string) =>
    ipcRenderer.invoke('finalReportDrafts:get', incidentId),
  saveFinalReportDraft: (params: { incidentId: string; agencyType: string; draftDetails: any; status?: string; authorId?: string; expectedRevision?: number }) =>
    ipcRenderer.invoke('finalReportDrafts:save', params),
  promoteFinalReportDraft: (params: { incidentId: string; authorId?: string; expectedRevision: number; overrideReason?: string }) =>
    ipcRenderer.invoke('finalReportDrafts:promote', params),
  deleteFinalReportDraft: (incidentId: string, expectedRevision: number) =>
    ipcRenderer.invoke('finalReportDrafts:delete', incidentId, expectedRevision),
  listFinalReportDrafts: (filters?: { agencyType?: string; status?: string; stationId?: number }) =>
    ipcRenderer.invoke('finalReportDrafts:list', filters),

  // Settings
  getSettings: () =>
    ipcRenderer.invoke('settings:get'),

  updateSettings: (settings: any) =>
    ipcRenderer.invoke('settings:update', settings),

  // Debug Mode
  setDebugMode: (enabled: boolean) =>
    ipcRenderer.invoke('app:setDebugMode', enabled),

  getDebugMode: () =>
    ipcRenderer.invoke('app:getDebugMode'),

  // Window Focus
  focusWindow: () =>
    ipcRenderer.invoke('app:focusWindow'),

  confirm: (params: { message: string; detail?: string; title?: string }) =>
    ipcRenderer.invoke('app:confirm', params),

  // Event listeners
  onSyncStatus: (callback: (status: SyncStatus) => void) => {
    const listener = (_: Electron.IpcRendererEvent, status: SyncStatus) => callback(status);
    ipcRenderer.on('sync-status', listener);
    return () => ipcRenderer.removeListener('sync-status', listener);
  },

  onIncidentUpdated: (callback: (incident: any) => void) => {
    const listener = (_: any, incident: any) => callback(incident);
    ipcRenderer.on('incident-updated', listener);
    return () => ipcRenderer.removeListener('incident-updated', listener);
  },

  onNewNotification: (callback: (notification: { id: number; title: string; body: string; incident_id?: string; created_at: string }) => void) => {
    const listener = (_: any, notification: any) => callback(notification);
    ipcRenderer.on('new-notification', listener);
    return () => ipcRenderer.removeListener('new-notification', listener);
  },

  // Remove listeners
  off: (channel: string, listener: (...args: any[]) => void) => {
    ipcRenderer.removeListener(channel, listener);
  },

  removeAllListeners: (channel: string) => {
    ipcRenderer.removeAllListeners(channel);
  },

  // AI Worker
  getAIWorkerUrl: () => ipcRenderer.invoke('ai:getWorkerUrl'),
  getAIFallbackWorkerUrl: () => ipcRenderer.invoke('ai:getFallbackWorkerUrl'),
  checkAIWorkerHealth: () => ipcRenderer.invoke('ai:checkWorkerHealth'),
  getAIAnalysisRecords: (filters?: { status?: string; search?: string; page?: number; limit?: number }) =>
    ipcRenderer.invoke('ai:getRecords', filters),
  listAIAnalysisIncidents: (filters?: { search?: string; limit?: number }) =>
    ipcRenderer.invoke('ai:listIncidents', filters),
  triggerAIReanalysis: (incidentId: string) => ipcRenderer.invoke('ai:triggerReanalysis', incidentId),
  checkAgentKAdminHealth: () => ipcRenderer.invoke('ai:v2:checkHealth'),
reanalyzeIncidentV2: (incidentId: string) => ipcRenderer.invoke('ai:v2:reanalyzeIncident', incidentId),
  getIncidentTriageV2: (incidentId: string) => ipcRenderer.invoke('ai:v2:getIncidentTriage', incidentId),
  getIncidentAssessmentV2: (incidentId: string) => ipcRenderer.invoke('ai:v2:getIncidentAssessment', incidentId),
  getAgentKConversationTranscript: (incidentId: string) => ipcRenderer.invoke('ai:v2:getIncidentConversationTranscript', incidentId),
  getAIModelConfig: () => ipcRenderer.invoke('ai:getModelConfig'),
  setAIModelConfig: (config: any) => ipcRenderer.invoke('ai:setModelConfig', config),
  sendAIChatPrompt: (payload: any) => ipcRenderer.invoke('ai:sendChatPrompt', payload),
  summarizeCallTranscript: (payload: {
    transcript: Array<{ speaker?: string; text?: string }> | string;
    reporter_name?: string;
    reporter_phone?: string;
    incident_location?: string;
    reporter_location?: string;
    dispatcher_notes?: string;
    call_started_at?: string;
    call_ended_at?: string;
  }) => ipcRenderer.invoke('ai:summarizeCallTranscript', payload),
  summarizeCallTranscriptV2: (payload: {
    transcript: Array<{ speaker?: string; text?: string }> | string;
    reporter_name?: string;
    reporter_phone?: string;
    incident_location?: string;
    reporter_location?: string;
    dispatcher_notes?: string;
    call_started_at?: string;
    call_ended_at?: string;
  }) => ipcRenderer.invoke('ai:v2:summarizeCallTranscript', payload),
  createIncidentFromCallDraft: (payload: {
    callSessionId: string;
    summary: {
      description?: string;
      hazards?: string[];
      severity?: number;
      confidence?: number;
      missing_info?: string[];
    };
    reporter_name?: string;
    reporter_age?: number;
    reporter_phone?: string;
    incident_latitude?: number;
    incident_longitude?: number;
    reporter_latitude?: number;
    reporter_longitude?: number;
    location_address?: string;
    dispatcher_notes?: string;
  }) => ipcRenderer.invoke('ai:createIncidentFromCallDraft', payload),

  // Call pipeline
  getCallActor: () => ipcRenderer.invoke('calls:getActor'),
  listCallSessions: (filters?: { status?: string; limit?: number }) =>
    ipcRenderer.invoke('calls:listSessions', filters),
  updateCallSessionStatus: (payload: {
    sessionId: string;
    status: 'initiated' | 'ringing' | 'active' | 'ended' | 'cancelled' | 'failed';
    receiverUserId?: string;
  }) => ipcRenderer.invoke('calls:updateSessionStatus', payload),
  listCallTranscripts: (payload: { sessionId: string }) =>
    ipcRenderer.invoke('calls:listTranscripts', payload),
  addCallTranscriptLine: (payload: {
    sessionId: string;
    room?: string;
    speaker: 'caller' | 'receiver' | 'dispatcher' | 'system';
    text: string;
    isFinal?: boolean;
  }) => ipcRenderer.invoke('calls:addTranscriptLine', payload),
  getCallTranscriptText: (payload: { sessionId: string }) =>
    ipcRenderer.invoke('calls:getTranscriptText', payload),

});

// Type definitions for renderer
export interface ElectronAPI {
  playNotificationSound: () => Promise<void>;
  getDemoDatasetStatus: () => Promise<DemoDatasetStatus | null>;
  switchDemoDataset: (request: { expected: DemoDatasetMode; target: DemoDatasetMode }) => Promise<DemoDatasetStatus | null>;
  resetDemoDataset: () => Promise<DemoDatasetStatus | null>;
  onDemoDatasetProgress: (callback: (stage: DemoDatasetStage) => void) => () => void;
  localRoleSwitcherAvailable: () => Promise<boolean>;
  getLocalRoleState: () => Promise<{ unlocked: boolean }>;
  unlockLocalRoles: (pin: string) => Promise<{ unlocked: boolean }>;
  registerStationRoleLogins: (password: string) => Promise<{ registered: number }>;
  openLocalRoleSwitcher: () => Promise<void>;
  listLocalRoleStations: () => Promise<any[]>;
  switchLocalRole: (input: { stationId?: number; role: 'Admin' | 'Chief' | 'Desk Officer' }) => Promise<{ role: string; stationName: string | null; displayName: string }>;
  onLocalRoleChanged: (callback: (profile: any) => void) => () => void;
  getDispatchReviewSettings: (actorId: string) => Promise<DispatchReviewSettings>;
  saveDispatchReviewSettings: (params: DispatchReviewSettings & { actorId: string }) => Promise<DispatchReviewSettings>;
  getDispatchReviewQueue: (actorId: string) => Promise<DispatchReviewQueue>;
  // Incidents
  getChiefSupervisionDashboard: (actorId: string) => Promise<ChiefSupervisionDashboard>;
  manageChiefIncidentReview: (params: ChiefReviewAction) => Promise<{ success: boolean }>;
  getIncidentPriority: (params: { incidentId: string; actorId: string }) => Promise<IncidentPriority>;
  setIncidentPriority: (params: PriorityDecisionInput) => Promise<IncidentPriority>;
  getIncidentIntake: (params: { incidentId: string; actorId: string }) => Promise<IncidentIntake | null>;
  manageIncidentIntake: (params: IntakeAction) => Promise<{ success: boolean }>;
  getIncidents: (filters?: { agency?: string; status?: string; statuses?: string[]; workQueue?: import('../shared/incidentAssignment').IncidentWorkQueue; multiAgency?: boolean; municipality?: string; barangay?: string; incident_type?: string; limit?: number; stationId?: number; page?: number; pageSize?: number; search?: string; sortBy?: string; sortDirection?: 'asc' | 'desc'; from?: string; to?: string }) => Promise<any[]>;
  getIncident: (id: string) => Promise<any>;
  getIncidentArrivalEta: (id: string) => Promise<import('../shared/incidentArrivalEta').IncidentArrivalEta | null>;
  requestResidentClarification: (params: { incidentId: string; question: string; requestedById?: string }) => Promise<{ success: boolean; update: any }>;
  getResidentConversation: (incidentId: string) => Promise<any[]>;
  getTeamMessages: (incidentId: string) => Promise<import('../shared/incidentChat').TeamChatMessage[]>;
  sendTeamMessage: (params: { incidentId: string; clientMessageId: string; body: string }) => Promise<string>;
  getIncidentMessages: (params: IncidentChatRequest) => Promise<IncidentChatMessage[]>;
  sendIncidentMessage: (params: SendIncidentChatRequest) => Promise<IncidentChatMessage>;
  getIncidentAIReport: (id: string) => Promise<any>;
  getBfpEngines: (stationId: number) => Promise<BfpEngine[]>;
  saveBfpEngine: (params: SaveBfpEngineInput) => Promise<BfpEngine>;
  clearBfpEngine: (params: ClearBfpEngineInput) => Promise<{ success: boolean }>;
  getPnpPatrolTeams: (stationId: number) => Promise<PnpPatrolTeam[]>;
  savePnpPatrolTeam: (params: SavePnpPatrolTeamInput) => Promise<PnpPatrolTeam>;
  clearPnpPatrolTeam: (params: ClearPnpPatrolTeamInput) => Promise<{ success: boolean }>;
  updateIncidentStatus: (params: UpdateIncidentInput) => Promise<{ success: boolean }>;
  reopenIncident: (params: { id: string; updatedBy: string; updatedById?: string; notes?: string }) => Promise<{ success: boolean; restoredOfficerIds?: string[]; restoredResourceIds?: number[]; unavailableOfficerIds?: string[]; unavailableResourceIds?: number[] }>;
  getStats: (filters?: { from?: string; to?: string; skipCache?: boolean; stationId?: number; agency?: string }) => Promise<any>;
  getAuditLog: (incidentId: string) => Promise<any[]>;
  getIncidentAssignmentHistory: (incidentId: string) => Promise<any[]>;
  getAgencyStations: () => Promise<any[]>;
  getNearbyServices: (params: { latitude: number; longitude: number; radius?: number }) => Promise<any[]>;
  getDeviceLocationAddress: (params: { latitude: number; longitude: number }) => Promise<DeviceLocationAddress | null>;

  // Sync
  getSyncStatus: () => Promise<SyncStatus>;
  syncNow: () => Promise<{ success: boolean }>;

  // Users
  getUsers: (filters?: { role?: string; agency?: string; stationId?: number; search?: string; includeDisabled?: boolean; needsAssignment?: boolean }) => Promise<any[]>;
  getPendingResponderCount: () => Promise<number>;
  getUserById: (id: string) => Promise<any>;
  getResponderActivity: (params: ResponderActivityRequest) => Promise<ResponderActivity>;
  updateUser: (params: { id: string; updates: any }) => Promise<{ success: boolean }>;
  getDispatchCapabilities: () => Promise<DispatchCapability[]>;
  getAgencies: () => Promise<any[]>;
  createAgency: (data: AgencyConfigurationInput) => Promise<any>;
  updateAgency: (params: { id: number; updates: AgencyConfigurationInput }) => Promise<{ success: boolean }>;
  deleteAgency: (id: number) => Promise<{ success: boolean }>;

  // Stations
  createStation: (data: any) => Promise<any>;
  updateStation: (params: { id: number; updates: any }) => Promise<{ success: boolean }>;
  deleteStation: (id: number) => Promise<{ success: boolean }>;

  // Resources
  getResources: () => Promise<any[]>;
  createResource: (data: any) => Promise<any>;
  updateResource: (params: { id: number; updates: any }) => Promise<{ success: boolean }>;
  deleteResource: (id: number) => Promise<{ success: boolean }>;

  // Officers
  getOfficersByAgency: (agencyType: string) => Promise<any[]>;

  // Final Reports
  createFinalReport: (params: { incidentId: string; reportDetails: any; completedBy: string }) => Promise<any>;
  getFinalReport: (incidentId: string) => Promise<any>;

  // Unit Reports
  getUnitReportsByIncident: (incidentId: string) => Promise<any[]>;

  // Media
  uploadMedia: (params: { incidentId: string; filePath: string; fileName: string; mediaType: 'photo' | 'video' }) => Promise<{ success: boolean; storagePath: string; publicUrl: string; mediaId?: number }>;
  getMediaByIncident: (incidentId: string) => Promise<any[]>;
  deleteMedia: (params: { mediaId: number; storagePath: string }) => Promise<{ success: boolean }>;
  openFileDialog: (options?: { filters?: any[] }) => Promise<{ canceled: boolean; filePath?: string; error?: string }>;

  // Notifications
  getNotificationsByUser: (userId: string) => Promise<any[]>;
  getNotificationsPage: (params: { userId: string; offset: number; limit: number; search?: string; unreadOnly?: boolean }) => Promise<{ data: any[]; hasMore: boolean; unreadCount?: number }>;
  markNotificationAsRead: (notificationId: number, userId?: string) => Promise<{ success: boolean }>;
  markIncidentNotificationsAsRead: (incidentId: string, userId: string) => Promise<unknown>;
  markAllNotificationsAsRead: (userId: string) => Promise<{ success: boolean }>;
  getUnreadNotificationCount: (userId: string) => Promise<number>;

  // Incident Agencies (Multi-Agency Coordination)
  getIncidentAgencies: (incidentId: string) => Promise<any[]>;
  getIncidentStationAssignments: (incidentId: string) => Promise<any[]>;
  getActiveStationAssignments: (stationId?: number) => Promise<any[]>;
  releaseStationOperationalTeam: (params: { assignmentId: number; expectedRevision: number; actorId?: string }) => Promise<any>;
  releaseSupportingStationTeam: (params: { assignmentId: number; expectedRevision: number; actorId?: string }) => Promise<any>;
  addIncidentAgency: (params: { incidentId: string; agencyId: number; role: 'primary' | 'lead' | 'supporting' }) => Promise<any>;
  updateIncidentAgencyRole: (params: { id: number; role: 'primary' | 'lead' | 'supporting' }) => Promise<{ success: boolean }>;
  acknowledgeIncidentAgency: (id: number) => Promise<{ success: boolean }>;
  removeIncidentAgency: (id: number) => Promise<{ success: boolean }>;
  getAvailableAgencies: (incidentId: string) => Promise<any[]>;

  // Backup Requests (Phase 2 Workflow)
  getIncomingStationBackupRequests: () => Promise<{
    total: number;
    items: { id: number; incidentId: string; reference: string | null; requestingStation: string | null }[];
  }>;
  getBackupRequestsByIncident: (incidentId: string) => Promise<any[]>;
  respondToBackupRequest: (params: { id: number; decision: 'accepted' | 'rejected' | 'routed'; targetStationId?: number | null; handledById?: string; notes?: string }) => Promise<any>;
  dispatchBackupRequest: (params: { id: number; stationId: number; officerIds: string[]; resourceIds?: number[]; handledById?: string }) => Promise<any>;
  dispatchBfpEngineBackup: (params: { id: number; stationId: number; engineNumber: number; engineRevision: number; handledById?: string }) => Promise<any>;
  dispatchJoinedAgencyTeam: (params: { incidentId: string; stationId: number; officerIds: string[]; resourceIds: number[]; handledById?: string }) => Promise<any>;
  dispatchBfpEngineSupport: (params: { incidentId: string; stationId: number; engineNumber: number; engineRevision: number; handledById?: string }) => Promise<any>;
  updateBackupRequestStatus: (params: { id: number; status: 'pending' | 'acknowledged' | 'assigned' | 'resolved' | 'cancelled' | 'rejected'; handledById?: string; notes?: string; targetAgencyId?: number | null; targetStationId?: number | null }) => Promise<{ success: boolean }>;

  // Final Report Drafts
  getFinalReportDraft: (incidentId: string) => Promise<any | null>;
  saveFinalReportDraft: (params: { incidentId: string; agencyType: string; draftDetails: any; status?: string; authorId?: string; expectedRevision?: number }) => Promise<{ success: boolean; draft: any }>;
  promoteFinalReportDraft: (params: { incidentId: string; authorId?: string; expectedRevision: number; overrideReason?: string }) => Promise<{ success: boolean; report?: any }>;
  deleteFinalReportDraft: (incidentId: string, expectedRevision: number) => Promise<{ success: boolean }>;
  listFinalReportDrafts: (filters?: { agencyType?: string; status?: string; stationId?: number }) => Promise<any[]>;

  // Security Logging
  logSecurityAction: (params: { action: string; details: any; userId?: string; userEmail?: string; entityType?: string; entityId?: string }) => Promise<{ success: boolean }>;
  getSecurityLogs: (filters?: { limit?: number; action?: string }) => Promise<any[]>;
  getActivityLogs: (filters?: { fromDate?: string; toDate?: string; entityType?: string; action?: string; userEmail?: string; search?: string; offset?: number; limit?: number }) => Promise<{ data: any[]; total: number }>;

  // User Creation
  createUser: (userData: { email: string; password: string; displayName: string; role: string; agencyId?: number; stationId?: number; phoneNumber?: string; dateOfBirth?: string }) => Promise<{ success: boolean; userId: string }>;
  deleteUser: (userId: string) => Promise<{ success: boolean }>;
  getOfficerAvailabilityReset: () => Promise<{ id: string; created_at: string; count: number; releases_assignments?: boolean; assignments?: number } | null>;
  resetOfficerAvailability: () => Promise<{ id: string | null; created_at?: string; count: number }>;
  resetOfficerAssignments: () => Promise<{ id: string; created_at: string; count: number; releases_assignments: boolean; assignments: number }>;
  revertOfficerAvailability: (resetId: string) => Promise<{ restored: number; skipped: number; already_reverted?: boolean }>;
  resetUserPassword: (params: { userId: string; newPassword: string }) => Promise<{ success: boolean }>;

  // Auth
  loginPin: () => Promise<{ success: boolean }>;
  hasAuthSession: () => Promise<boolean>;
  loginChief: (params: { email: string; password: string }) => Promise<any>;
  loginOfficer: (params: { email: string; password: string }) => Promise<any>;
  logout: () => Promise<{ success: boolean }>;

  // Export
  previewReportStudio: (request: import('../shared/reportStudio').StudioRequest) => Promise<import('../shared/reportStudio').StudioData>;
  exportReportStudio: (request: import('../shared/reportStudio').StudioRequest & import('../shared/reportStudio').StudioExportOptions & { format: 'xlsx' | 'csv' | 'pdf' }) => Promise<{ canceled?: boolean; path?: string }>;
  getMdrrmoTally: (request: import('../shared/mdrrmoTally').MdrrmoTallyRequest) => Promise<import('../shared/mdrrmoTally').MdrrmoTallyData>;
  exportMdrrmoTally: (request: import('../shared/mdrrmoTally').MdrrmoTallyExportRequest) => Promise<import('../shared/mdrrmoTally').MdrrmoTallySaveResult>;
  exportIncidents: (params: { format: 'csv' | 'json'; filters?: any }) => Promise<string>;
  savePdf: (params: { html: string; filename: string }) => Promise<import('../shared/pdfExport').PdfSaveResult>;
  savePdfBytes: (params: import('../shared/pdfExport').PdfBytesRequest) => Promise<import('../shared/pdfExport').PdfSaveResult>;
  previewPdf: (params: { html: string; filename: string }) => Promise<import('../shared/pdfExport').PdfSaveResult>;
  openExternal: (url: string) => Promise<void>;

  // Settings
  getSettings: () => Promise<any>;
  updateSettings: (settings: any) => Promise<{ success: boolean }>;

  // Debug Mode
  setDebugMode: (enabled: boolean) => Promise<{ success: boolean; debugMode: boolean }>;
  getDebugMode: () => Promise<{ debugMode: boolean }>;

  // AI Worker
  getIncidentTriageAssessment: (incidentId: string) => Promise<any | null>;
  getDispatchRecommendation: (incidentId: string) => Promise<any | null>;
  persistDerivedDispatchRecommendation: (params: { incidentId: string; recommendedAgency?: string | null; recommendedStatus?: string | null; stationId?: number | null; stationName?: string | null; resourceIds?: number[]; officerIds?: string[]; requiredCapabilities?: string[]; reasonCodes?: string[]; confidence?: number | null; emergencyState?: string | null; dispatchPriority?: number | null; incidentType?: string | null; assessmentOverview?: string | null; assessmentReasoning?: unknown[]; recommendedAdminActions?: string[] }) => Promise<any | null>;
  approveDispatchRecommendation: (params: { recommendationId: string; incidentId: string; stationId: number; officerIds?: string[]; resourceIds?: number[]; approvedBy: string; overrideReason?: string }) => Promise<any>;
  recordDispatchReviewFeedback: (params: { incidentId: string; recommendationId?: string | null; reviewerId: string; verdict: 'accepted' | 'modified' | 'rejected' | 'not_applicable'; actualIncidentType?: string; actualSeverity?: number | null; actualAgencyCodes?: string[]; finalCapabilities?: string[]; reasonCodes?: string[]; notes?: string }) => Promise<string>;
  getAIWeeklyMetrics: () => Promise<any[]>;
  getAIWorkerUrl: () => Promise<string>;
  getAIFallbackWorkerUrl: () => Promise<string>;
  checkAIWorkerHealth: () => Promise<any>;
  getAIAnalysisRecords: (filters?: { status?: string; search?: string; page?: number; limit?: number }) => Promise<{ data: any[]; total: number }>;
  listAIAnalysisIncidents: (filters?: { search?: string; limit?: number }) => Promise<any[]>;
  triggerAIReanalysis: (incidentId: string) => Promise<{ success: boolean }>;
  checkAgentKAdminHealth: () => Promise<any>;
  reanalyzeIncidentV2: (incidentId: string) => Promise<{ advisory_only: true; triage: any }>;
  getIncidentTriageV2: (incidentId: string) => Promise<{ advisory_only: true; triage: any }>;
  getIncidentAssessmentV2: (incidentId: string) => Promise<import('../main/agentKAdminClient').AgentKAssessmentResponse>;
  getAgentKConversationTranscript: (incidentId: string) => Promise<import('../main/agentKAdminClient').AgentKConversationResponse>;
  getAIModelConfig: () => Promise<any>;
  setAIModelConfig: (config: any) => Promise<{ success: boolean }>;
  sendAIChatPrompt: (payload: any) => Promise<any>;
  summarizeCallTranscript: (payload: {
    transcript: Array<{ speaker?: string; text?: string }> | string;
    reporter_name?: string;
    reporter_phone?: string;
    incident_location?: string;
    reporter_location?: string;
    dispatcher_notes?: string;
    call_started_at?: string;
    call_ended_at?: string;
  }) => Promise<any>;
  summarizeCallTranscriptV2: (payload: {
    transcript: Array<{ speaker?: string; text?: string }> | string;
    reporter_name?: string;
    reporter_phone?: string;
    incident_location?: string;
    reporter_location?: string;
    dispatcher_notes?: string;
    call_started_at?: string;
    call_ended_at?: string;
  }) => Promise<any>;
  createIncidentFromCallDraft: (payload: {
    callSessionId: string;
    summary: {
      description?: string;
      hazards?: string[];
      severity?: number;
      confidence?: number;
      missing_info?: string[];
    };
    reporter_name?: string;
    reporter_age?: number;
    reporter_phone?: string;
    incident_latitude?: number;
    incident_longitude?: number;
    reporter_latitude?: number;
    reporter_longitude?: number;
    location_address?: string;
    dispatcher_notes?: string;
  }) => Promise<any>;

  // Calls
  getCallActor: () => Promise<string>;
  listCallSessions: (filters?: { status?: string; limit?: number }) => Promise<any[]>;
  updateCallSessionStatus: (payload: {
    sessionId: string;
    status: 'initiated' | 'ringing' | 'active' | 'ended' | 'cancelled' | 'failed';
    receiverUserId?: string;
  }) => Promise<any>;
  listCallTranscripts: (payload: { sessionId: string }) => Promise<any[]>;
  addCallTranscriptLine: (payload: {
    sessionId: string;
    room?: string;
    speaker: 'caller' | 'receiver' | 'dispatcher' | 'system';
    text: string;
    isFinal?: boolean;
  }) => Promise<any>;
  getCallTranscriptText: (payload: { sessionId: string }) => Promise<{
    sessionId: string;
    transcript: string;
    lines: Array<{ speaker?: string; text?: string; created_at?: string }>;
  }>;

  // Window Focus
  focusWindow: () => Promise<{ success: boolean }>;

  confirm: (params: { message: string; detail?: string; title?: string }) => Promise<{ confirmed: boolean }>;

  // Events
  onSyncStatus: (callback: (status: SyncStatus) => void) => () => void;
  onIncidentUpdated: (callback: (incident: any) => void) => () => void;
  onNewNotification: (callback: (notification: { id: number; recipient_id?: string; title: string; body: string; incident_id?: string; created_at: string }) => void) => () => void;
  off: (channel: string, listener: (...args: any[]) => void) => void;
  removeAllListeners: (channel: string) => void;
}

declare global {
  interface Window {
    api: ElectronAPI;
  }
}
