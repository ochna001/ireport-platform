type JsonObject = Record<string, any>;

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject
    : null;
}

function plainContradictions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    if (typeof item === 'string') return item.trim();
    const entry = asObject(item);
    const desc = String(entry?.description || '').trim();
    const items = Array.isArray(entry?.items)
      ? entry.items.map((part) => String(part || '').trim()).filter(Boolean)
      : [];
    return desc && items.length ? `${desc} (${items.join('; ')})` : desc;
  }).filter(Boolean);
}

function photoFindings(observations: JsonObject[]): JsonObject[] {
  return observations.map((observation, order) => {
    const facts = Array.isArray(observation.candidate_facts) ? observation.candidate_facts : [];
    const firstFact = asObject(facts[0]);
    const signals = Array.isArray(observation.incident_type_signals)
      ? observation.incident_type_signals.map(asObject).filter((item): item is JsonObject => item !== null)
      : [];
    return {
      media_id: observation.media_id,
      order,
      accepted: Boolean(observation.accepted),
      analysis_unavailable: !observation.grounded_description && !facts.length && Array.isArray(observation.uncertainty_reasons) && observation.uncertainty_reasons.some((reason: JsonObject) => reason?.code === 'provider_error'),
      grounded_description: observation.grounded_description || null,
      image_quality: observation.image_quality || null,
      incident_signals: signals
        .filter((signal) => signal.incident_type && Number.isFinite(Number(signal.confidence)))
        .map((signal) => [String(signal.incident_type), Number(signal.confidence)]),
      headline: observation.grounded_description?.trim() || (firstFact?.key && firstFact?.value
        ? `${firstFact.key}: ${firstFact.value}`
        : null),
    };
  });
}

export function buildStoredAgentKAssessmentResponse(
  incidentId: string,
  rows: JsonObject[] | null | undefined,
) {
  const ordered = Array.isArray(rows)
    ? [...rows].sort((left, right) => Number(left.assessment_version) - Number(right.assessment_version))
    : [];
  const assessments = ordered.map((row) => {
    const evidence = asObject(row.evidence) || {};
    return {
      incident_id: incidentId,
      assessment_version: Number(row.assessment_version),
      created_at: row.created_at || null,
      is_current: Boolean(row.is_current),
      assessment: asObject(evidence.agent_k_assessment),
      photo_observations: Array.isArray(evidence.agent_k_photo_observations)
        ? evidence.agent_k_photo_observations
        : [],
    };
  });
  const current = assessments.find((record) => record.is_current) || assessments[assessments.length - 1];
  const assessment = asObject(current?.assessment);
  const currentRow = ordered.find(row => row.is_current) || ordered[ordered.length - 1];
  const responseStale = Boolean(currentRow?.evidence?.agent_k_response_requirements_stale);
  const observations = Array.isArray(current?.photo_observations)
    ? current.photo_observations.map(asObject).filter((item): item is JsonObject => item !== null)
    : [];
  const admin = assessment && current ? {
    version: current.assessment_version,
    is_current: current.is_current,
    created_at: current.created_at,
    accepted: assessment.accepted ?? null,
    analysis_unavailable: (!assessment.accepted && Array.isArray(assessment.uncertainty_reasons) && assessment.uncertainty_reasons.some((reason: JsonObject) => reason?.code === 'provider_error')) || photoFindings(observations).some(photo => photo.analysis_unavailable),
    overview: assessment.overview || null,
    likely_incident_type: assessment.likely_incident_type || null,
    recommended_agency: assessment.recommended_agency || null,
    required_capabilities: assessment.required_capabilities || [],
    alternative_interpretations: assessment.alternative_interpretations || [],
    emergency_state: assessment.emergency_state || null,
    response_requirements: responseStale ? null : (assessment.response_requirements || null),
    severity: assessment.response_requirements ? null : (assessment.severity || null),
    urgency: responseStale ? 'unknown' : (assessment.urgency || null),
    confidence: assessment.confidence || null,
    people_potentially_affected: assessment.people_potentially_affected || [],
    visible_hazards: assessment.visible_hazards || [],
    supporting_context: assessment.supporting_context || [],
    contradictions: plainContradictions(assessment.contradictions),
    missing_information: assessment.missing_information || [],
    questions_to_improve_confidence: assessment.questions_to_improve_confidence || [],
    recommended_admin_actions: assessment.recommended_admin_actions || [],
    responder_considerations: assessment.responder_considerations || [],
    verification_flags: assessment.verification_flags || [],
    reasoning: assessment.reasoning || [],
    photo_findings: photoFindings(observations),
    related_reports: [],
    source: 'agent-k-v2-supabase-fallback',
  } : undefined;

  return {
    incident_id: incidentId,
    assessments,
    views: admin ? { admin } : {},
    related_reports: [],
    advisory_only: true as const,
    source: 'agent-k-v2-supabase-fallback',
  };
}
