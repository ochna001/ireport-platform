export interface FinalReportActorScope {
  role?: string | null;
  stationId?: number | null;
}

export function isFinalReportReadyForApproval(draft?: {
  status?: string;
  reviewed_by_user_id?: string | null;
  reviewed_at?: string | null;
  reviewed_revision?: number | string | null;
  revision?: number | string | null;
} | null): boolean {
  return draft?.status === 'ready_for_review' &&
    Boolean(draft.reviewed_by_user_id && draft.reviewed_at) &&
    draft.reviewed_revision != null && draft.revision != null &&
    Number(draft.reviewed_revision) === Number(draft.revision);
}

/** Display permissions only. The main process and database verify the actor. */
export function getFinalReportPermissions(scope: FinalReportActorScope, responsibleStationId?: number | null) {
  const sameStation = Number.isInteger(Number(responsibleStationId)) && Number(responsibleStationId) > 0
    && Number(scope.stationId) === Number(responsibleStationId);
  const chief = sameStation && scope.role === 'Chief';
  const desk = sameStation && scope.role === 'Desk Officer';
  return {
    // Desk Officer prepares & edits the draft; Chief remains view-only until Desk Officer submits for verification.
    canPrepareDraft: desk,
    canSubmitForChiefReview: desk,
    canApprovePublish: chief,
    canReturnToDesk: chief,
    explanation: 'The lead officer submits the field report. The Desk Officer prepares and sends the final draft for verification. The station Chief verifies and approves or returns it.',
  };
}
