import { getResidentIncidentTypeLabel } from './residentReportPresentation';

export interface LegacyResidentDraftLike {
  description?: string | null;
  media?: unknown[] | null;
  createdAt?: number | null;
}

export interface GuidedResidentDraftLike {
  userDescription?: string | null;
  pendingImages?: unknown[] | null;
  classification?: { incident_type?: string | null } | null;
  updatedAt?: number | null;
}

export interface ResidentDraftSummary {
  hasDraft: boolean;
  title: string;
  updatedAt: number;
  source: 'legacy' | 'guided' | null;
}

/**
 * Keeps the Report home and guided chat consistent when they use different
 * persisted draft shapes. Guided-chat drafts must be surfaced on the home
 * screen or residents can unknowingly resume an old report.
 */
export function summarizeResidentDraft(
  legacy: LegacyResidentDraftLike,
  guided?: GuidedResidentDraftLike | null,
  guidedHasDraft = false,
): ResidentDraftSummary {
  const legacyHasDraft = Boolean(
    legacy.description?.trim() || (legacy.media?.length || 0) > 0,
  );

  if (legacyHasDraft) {
    const mediaCount = legacy.media?.length || 0;
    return {
      hasDraft: true,
      title: legacy.description?.trim()
        || (mediaCount > 0 ? `${mediaCount} photo${mediaCount === 1 ? '' : 's'} attached` : 'Untitled report'),
      updatedAt: legacy.createdAt || 0,
      source: 'legacy',
    };
  }

  if (guidedHasDraft && guided) {
    const mediaCount = guided.pendingImages?.length || 0;
    return {
      hasDraft: true,
      title: guided.userDescription?.trim()
        || (guided.classification?.incident_type?.trim() ? getResidentIncidentTypeLabel(guided.classification.incident_type) : '')
        || (mediaCount > 0 ? `${mediaCount} photo${mediaCount === 1 ? '' : 's'} attached` : 'Unfinished report'),
      updatedAt: guided.updatedAt || 0,
      source: 'guided',
    };
  }

  return { hasDraft: false, title: '', updatedAt: 0, source: null };
}
