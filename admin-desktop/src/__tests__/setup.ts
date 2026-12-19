/**
 * Test Setup for iReport Admin
 * Configures the testing environment with mocks and utilities
 */

import { vi, beforeEach } from 'vitest';

// Mock Electron IPC
vi.mock('electron', () => ({
  ipcRenderer: {
    invoke: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
  },
  ipcMain: {
    handle: vi.fn(),
    on: vi.fn(),
  },
}));

// Mock window.api for renderer tests
const mockApi = {
  getIncidents: vi.fn(),
  getIncident: vi.fn(),
  getResidentConversation: vi.fn(),
  updateIncidentStatus: vi.fn(),
  getBfpEngines: vi.fn().mockResolvedValue([]),
  saveBfpEngine: vi.fn(),
  clearBfpEngine: vi.fn().mockResolvedValue({ success: true }),
  getPnpPatrolTeams: vi.fn().mockResolvedValue([]),
  savePnpPatrolTeam: vi.fn(),
  clearPnpPatrolTeam: vi.fn().mockResolvedValue({ success: true }),
  getUsers: vi.fn(),
  createUser: vi.fn(),
  deleteUser: vi.fn(),
  resetUserPassword: vi.fn(),
  getAgencies: vi.fn(),
  createAgency: vi.fn(),
  updateAgency: vi.fn(),
  deleteAgency: vi.fn(),
  getAgencyStations: vi.fn(),
  createStation: vi.fn(),
  updateStation: vi.fn(),
  getResources: vi.fn(),
  createResource: vi.fn(),
  updateResource: vi.fn(),
  deleteStation: vi.fn(),
  deleteResource: vi.fn(),
  logSecurityAction: vi.fn(),
  getSecurityLogs: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  getCurrentUser: vi.fn(),
  getStats: vi.fn(),
  getAuditLog: vi.fn(),
  getNearbyServices: vi.fn(),
  getDeviceLocationAddress: vi.fn().mockResolvedValue(null),
  getSyncStatus: vi.fn(),
  getAIWeeklyMetrics: vi.fn().mockResolvedValue([]),
  reanalyzeIncidentV2: vi.fn(),
  getIncidentTriageV2: vi.fn(),
  getIncidentAssessmentV2: vi.fn(),
  getAgentKConversationTranscript: vi.fn(),
  getIncidentAIReport: vi.fn().mockResolvedValue(null),
  getDispatchRecommendation: vi.fn().mockResolvedValue(null),
  getIncidentTriageAssessment: vi.fn().mockResolvedValue(null),
  getIncidentAssignmentHistory: vi.fn().mockResolvedValue([]),
  getOfficersByAgency: vi.fn().mockResolvedValue([]),
  getFinalReport: vi.fn().mockResolvedValue(null),
  getFinalReportDraft: vi.fn().mockResolvedValue(null),
  getUnitReportsByIncident: vi.fn().mockResolvedValue([]),
  getIncidentAgencies: vi.fn().mockResolvedValue([]),
  getAvailableAgencies: vi.fn().mockResolvedValue([]),
  getBackupRequestsByIncident: vi.fn().mockResolvedValue([]),
  getIncidentStationAssignments: vi.fn().mockResolvedValue([]),
  getActiveStationAssignments: vi.fn().mockResolvedValue([]),
  respondToBackupRequest: vi.fn(),
  dispatchBackupRequest: vi.fn(),
  dispatchBfpEngineBackup: vi.fn(),
  dispatchJoinedAgencyTeam: vi.fn(),
  dispatchBfpEngineSupport: vi.fn(),
  getAgencyStations: vi.fn().mockResolvedValue([]),
  onIncidentUpdated: vi.fn(() => () => undefined),
};

// Attach the mock api to the EXISTING jsdom window rather than replacing it.
// Replacing window with a bare object breaks react-dom's renderer (component
// tests fail with "Should not already be working."). Augmenting preserves the
// real DOM while still exposing window.api for renderer tests.
if (typeof (globalThis as any).window === 'undefined') {
  (globalThis as any).window = {};
}
(globalThis as any).window.api = mockApi;

export { mockApi };

// Reset all mocks before each test
beforeEach(() => {
  vi.clearAllMocks();
});
