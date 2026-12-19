export type PipelineJson = Record<string, any>;

export interface AgentKPipelineAssessment {
  assessments?: Array<{
    assessment?: PipelineJson | null;
    photo_observations?: PipelineJson[] | null;
    is_current?: boolean;
  }>;
  views?: {
    admin?: PipelineJson | null;
  };
}

export interface AgentKPipelineDisplay {
  report: PipelineJson;
  admin: PipelineJson | null;
  assessment: PipelineJson | null;
  photoObservations: PipelineJson[];
}

function asObject(value: unknown): PipelineJson | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as PipelineJson
    : null;
}

function firstText(...values: unknown[]): string | null {
  return values.find((value) => typeof value === 'string' && value.trim()) as string | null || null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
}

function providerList(photoObservations: PipelineJson[]): PipelineJson[] {
  return photoObservations.flatMap((observation) => [
    ...(Array.isArray(observation.provider_provenance)
      ? observation.provider_provenance.map(asObject).filter((item): item is PipelineJson => item !== null)
      : []),
    ...(asObject(observation.provider) ? [asObject(observation.provider)!] : []),
  ]);
}

export function mergeAgentKPipelineReport(
  report: PipelineJson | null,
  response: AgentKPipelineAssessment | null,
): AgentKPipelineDisplay {
  const admin = asObject(response?.views?.admin);
  const records = Array.isArray(response?.assessments) ? response.assessments : [];
  const currentRecord = records.find((item) => item?.is_current) || records[records.length - 1];
  const assessment = asObject(currentRecord?.assessment);
  const photoObservations = Array.isArray(currentRecord?.photo_observations)
    ? currentRecord.photo_observations.map(asObject).filter((item): item is PipelineJson => item !== null)
    : [];

  if (!admin && !assessment && photoObservations.length === 0) {
    return { report: report || {}, admin: null, assessment: null, photoObservations: [] };
  }

  const existingRaw = asObject(report?.raw_vlm_output) || {};
  const existingMetadata = asObject(report?.model_metadata) || {};
  const provider = asObject(assessment?.provider);
  const photoProviders = providerList(photoObservations);
  const visionProvider = photoProviders.find((item) =>
    String(item.provider || '').toLowerCase().includes('siglip'),
  );
  const sceneProvider = photoProviders.find((item) =>
    !String(item.provider || '').toLowerCase().includes('siglip'),
  );
  const reasoning = Array.isArray(admin?.reasoning) ? admin.reasoning : [];
  const reasoningText = reasoning
    .map((item) => {
      const reason = asObject(item);
      return [reason?.conclusion, reason?.explanation].filter(
        (part): part is string => typeof part === 'string' && part.trim().length > 0,
      ).join(': ');
    })
    .filter(Boolean)
    .join('\n\n');
  const visibleHazards = stringList(admin?.visible_hazards);
  const photoDescriptions = photoObservations
    .map((item) => item.grounded_description)
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  const overview = firstText(admin?.overview, assessment?.overview, report?.summary);
  const incidentType = firstText(
    admin?.likely_incident_type,
    assessment?.likely_incident_type,
  ) || 'unknown';
  const visualConfirmation = visibleHazards.length > 0
    ? visibleHazards
    : photoDescriptions;

  const mergedRaw = {
    ...existingRaw,
    source: firstText(admin?.source, assessment?.source, existingRaw.source) || 'agent-k-v2',
    incident_type: incidentType,
    summary: overview || existingRaw.summary || report?.summary,
    image_description: firstText(
      existingRaw.image_description,
      photoDescriptions[0],
      overview,
    ),
    visual_confirmation: existingRaw.visual_confirmation || visualConfirmation,
    agency_reasoning: firstText(existingRaw.agency_reasoning, reasoningText),
  };
  const mergedMetadata = {
    ...existingMetadata,
    source: 'agent-k-v2',
    incident_type: incidentType,
    emergency_state: firstText(admin?.emergency_state, assessment?.emergency_state, existingMetadata.emergency_state),
    assessment_accepted: typeof admin?.accepted === 'boolean' ? admin.accepted : existingMetadata.assessment_accepted,
    confidence: firstText(admin?.confidence, assessment?.confidence, existingMetadata.confidence),
    vlm_provider: firstText(provider?.provider, existingMetadata.vlm_provider),
    vlm_model: firstText(provider?.model, existingMetadata.vlm_model),
    vision_model: firstText(visionProvider?.model, existingMetadata.vision_model, photoObservations.length > 0 ? 'siglip2' : null),
    vision_provider: firstText(sceneProvider?.provider, existingMetadata.vision_provider),
    vision_provider_model: firstText(sceneProvider?.model, existingMetadata.vision_provider_model),
    vision_provider_retry_count: sceneProvider?.retry_count ?? existingMetadata.vision_provider_retry_count,
    provider_latency_ms: provider?.latency_ms ?? existingMetadata.provider_latency_ms,
    provider_retry_count: provider?.retry_count ?? existingMetadata.provider_retry_count,
    provider_notes: Array.isArray(provider?.notes) ? provider.notes : existingMetadata.provider_notes,
  };

  return {
    report: {
      ...(report || {}),
      status: report?.status || 'completed',
      severity: admin?.severity ?? assessment?.severity ?? report?.severity,
      summary: overview || report?.summary,
      hazards: visibleHazards.length > 0 ? visibleHazards : report?.hazards || [],
      raw_vlm_output: mergedRaw,
      model_metadata: mergedMetadata,
    },
    admin,
    assessment,
    photoObservations,
  };
}
