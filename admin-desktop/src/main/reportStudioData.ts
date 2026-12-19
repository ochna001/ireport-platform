import { cleanBfpStatistics } from '../shared/bfpReporting';
import type { SupabaseClient } from '@supabase/supabase-js';
import { REPORT_FIELDS, splitCategories, validateStudioRequest, type StudioData, type StudioRequest, type StudioRecord } from '../shared/reportStudio';
import { MDRRMO_TALLY_CATEGORIES } from '../shared/mdrrmoTally';
import { isVerifiedPinReportAdmin } from './reportIdentity';

const text = (v: any) => typeof v === 'string' && v.trim() ? v.trim() : null;
const number = (v: any) => (typeof v === 'number' || typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim())) && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null;
const currency = (v: any): number | null => typeof v === 'string' && /^(?:\u20b1|PHP)?\s*(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/i.test(v.trim()) ? number(v.trim().replace(/^(?:\u20b1|PHP)\s*/i, '').replace(/,/g, '')) : number(v);
const decoded = (v: any) => {
  for (let i = 0; i < 3 && typeof v === 'string'; i++) {
    try {
      v = JSON.parse(v);
    } catch {
      return {};
    }
  }
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
};
const pht = (v: any) => text(v) && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v) + 288e5).toISOString().replace('T', ' ').slice(0, 19) : null;

export function studioRecord(incident: any, report: any, station: string, agency: string): StudioRecord {
  const d = decoded(report?.report_details);
  const out = Object.fromEntries(REPORT_FIELDS.map((f) => [f[0], null])) as StudioRecord;
  const isDisaster = String(d.report_type || '').toUpperCase() === 'DISASTER' || Boolean(text(d.disaster_type ?? d.disasterType));
  const disasterType = text(d.disaster_type ?? d.disasterType);
  const multiTypes = agency === 'PNP' || Array.isArray(d.incident_types) ? splitCategories(d.incident_types ?? d.incident_type) : [];
  const rawCategory = text(d.emergencyType ?? d.emergency_type ?? d.disaster_type ?? d.disasterType ?? d.incident_type);
  const aliases: Record<string, string> = {
    'medical': 'Medical Attention',
    'medical emergency': 'Medical Attention',
    'fire': 'Fire Incident',
    'road crash': 'Vehicular Accident',
    'drowning': 'Drowning Incident',
  };
  let category: string | null;
  if (multiTypes.length > 0 && (agency === 'PNP' || Array.isArray(d.incident_types))) {
    category = multiTypes.join(', ');
  } else if (agency === 'MDRRMO' && isDisaster && disasterType) {
    category = disasterType.replace(/_/g, ' ');
  } else {
    category = MDRRMO_TALLY_CATEGORIES.find((c) => c.key === d.tally_category)?.label.toLowerCase().replace(/\b\w/g, (x) => x.toUpperCase())
      || (rawCategory ? aliases[rawCategory.toLowerCase()] || rawCategory.replace(/_/g, ' ') : null);
  }

  const reviewedLocation = text(
    d.fireLocation ?? d.fire_location ??
    d.incidentLocation ?? d.incident_location ??
    d.affected_area ?? d.affectedArea
  );
  const individuals = number(d.individuals_affected ?? d.individualsAffected);
  const victims = number(d.victims_count ?? d.victimsCount ?? d.number_of_victims) ?? individuals;

  Object.assign(out, {
    reference: text(incident.incident_reference) || text(incident.short_code) || incident.id,
    agency,
    station,
    received: pht(incident.created_at),
    published: pht(report?.completed_at),
    publicationStatus: report?.completed_at ? 'Published' : report?.is_draft ? 'Draft (unpublished)' : 'Unpublished',
    status: ({ assigned: 'Station assigned', in_progress: 'Response in progress', responding: 'Responding', closed: 'Closed', resolved: 'Resolved', pending: 'Pending', rejected: 'Rejected' } as Record<string, string>)[incident.status] || 'Not recorded',
    location: reviewedLocation || text(incident.location_address),
    category: category || null,
    narrative: text(d.narrative),
    actions: text(d.actionsTaken ?? d.actions_taken),
    outcome: text(d.outcome),
    caseNumber: text(d.caseNumber ?? d.case_number),
    suspects: number(d.suspects_count),
    victims,
    casualties: number(d.casualties_count ?? d.casualtiesCount),
    evidence: number(d.evidence_count),
    fireClass: text(d.classOfFire ?? d.class_of_fire),
    alarm: text(d.alarmType ?? d.alarm_type),
    cause: text(d.rootCause ?? d.root_cause),
    damage: currency(d.estimatedDamage ?? d.estimated_damage),
    injured: number(d.peopleInjured ?? d.casualties_injured ?? d.casualtiesInjured),
    deaths: number(d.casualties_dead ?? d.casualtiesDead),
    patients: number(d.patients_count ?? d.patientsCount),
    facility: text(d.facilityName ?? d.facility_name),
    call: text(d.time_call ?? d.timeCall),
    dispatch: text(d.time_dispatch ?? d.timeDispatch),
    arrival: text(d.time_scene ?? d.timeScene),
    families: number(d.families_affected ?? d.familiesAffected),
    individuals,
    missing: number(d.casualties_missing ?? d.casualtiesMissing),
  });

  const isBfp = agency.toUpperCase() === 'BFP';
  const hasBfpStats = Boolean(d.bfp_statistics && typeof d.bfp_statistics === 'object' && !Array.isArray(d.bfp_statistics));
  const bfpStats = (isBfp || hasBfpStats) ? cleanBfpStatistics(d.bfp_statistics) : null;

  if (isBfp && bfpStats) {
    Object.assign(out, bfpStats);
    const start = out.callReceivedAt, end = out.sceneArrivalAt;
    if (typeof start === 'string' && typeof end === 'string') {
      const minutes = (Date.parse(end) - Date.parse(start)) / 60000;
      if (Number.isFinite(minutes) && minutes >= 0) out.responseMinutes = minutes;
    }
  }
  if (bfpStats) {
    if (out.injured === null) {
      const civInjured = number(bfpStats.civilianInjured);
      const ffInjured = number(bfpStats.firefighterInjured);
      if (civInjured !== null || ffInjured !== null) {
        out.injured = (civInjured ?? 0) + (ffInjured ?? 0);
      }
    }
    if (out.deaths === null) {
      const civDeaths = number(bfpStats.civilianDeaths);
      const ffDeaths = number(bfpStats.firefighterDeaths);
      if (civDeaths !== null || ffDeaths !== null) {
        out.deaths = (civDeaths ?? 0) + (ffDeaths ?? 0);
      }
    }
    if (!out.category) {
      const bfpCategory = text(bfpStats.fireGroup)
        || text(bfpStats.rescueType)
        || text(bfpStats.operation)
        || (isBfp ? text(d.classOfFire ?? d.class_of_fire) : null);
      if (bfpCategory) out.category = bfpCategory;
    }
  }
  return out;
}

export function recordCategoryTokens(record: StudioRecord): string[] {
  const tokens: string[] = [...splitCategories(record.category)];
  if (record.agency === 'BFP') {
    for (const candidate of [record.operation, record.fireGroup, record.rescueType]) {
      if (typeof candidate === 'string' && candidate.trim()) tokens.push(candidate.trim());
    }
    if (!record.operation && (record.fireClass || record.alarm || record.cause || record.damage !== null)) {
      tokens.push('Fire');
    }
  }
  const seen = new Set<string>();
  return tokens.filter(token => {
    const key = token.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function pages(make: () => any) {
  const all: any[] = [];
  for (let offset = 0; ; offset += 1e3) {
    const { data, error } = await make().range(offset, offset + 999);
    if (error || !Array.isArray(data)) throw new Error('Report data could not be loaded. Reconnect and try again.');
    all.push(...data);
    if (data.length < 1e3) return all;
  }
}

export async function loadReportStudio(client: Pick<SupabaseClient, 'auth' | 'from'>, input: StudioRequest): Promise<StudioData> {
  const request = validateStudioRequest(input);
  const includeUnpublished = Boolean(request.includeUnpublished);
  const dateBasis = includeUnpublished ? 'received' : (request.dateBasis || 'received');

  const { data: identity, error } = await client.auth.getUser();
  if (error || !identity.user) throw new Error('Sign in to generate reports.');
  const { data: profile, error: profileError } = await client.from('profiles').select('id,role,station_id,agency_id,account_disabled').eq('id', identity.user.id).single();
  if (profileError || !profile || profile.id !== identity.user.id || profile.account_disabled || !['Admin', 'Chief', 'Desk Officer'].includes(profile.role)) throw new Error('An active Admin, Chief, or Desk Officer account is required.');
  const isAdmin = profile.role === 'Admin' || isVerifiedPinReportAdmin(identity.user) && profile.role === 'Chief';
  const agencies = await pages(() => client.from('agencies').select('id,short_name').order('id'));
  const names = new Map(agencies.map((a) => [Number(a.id), String(a.short_name).toUpperCase().replace('PDRRMO', 'MDRRMO')]));
  const stations = await pages(() => client.from('agency_stations').select('id,name,agency_id').order('id'));
  if (!isAdmin && !stations.some((s) => s.id === profile.station_id && s.agency_id === profile.agency_id)) throw new Error('Your assigned station could not be verified.');
  let scoped = stations.filter((s) => (isAdmin || s.id === profile.station_id && s.agency_id === profile.agency_id) && (request.template.agency === 'all' || names.get(Number(s.agency_id)) === request.template.agency));
  if (request.stationId !== undefined) {
    scoped = scoped.filter(s => s.id === request.stationId);
    if (!scoped.length) throw new Error('Choose a station within your reporting access.');
  }

  const scopedIds = new Set(scoped.map(s => Number(s.id)));
  const baseScope = request.stationId !== undefined
    ? scoped[0].name
    : isAdmin
      ? request.template.agency === 'all' ? 'All stations' : `All ${request.template.agency} stations`
      : stations.find((s) => s.id === profile.station_id).name;

  const output: StudioData = {
    scope: baseScope,
    fromDate: request.fromDate,
    toDate: request.toDate,
    generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    records: [],
    ...(dateBasis !== 'received' ? { dateBasis } : {}),
    ...(includeUnpublished ? { includeUnpublished: true } : {}),
  };

  const fromIso = `${request.fromDate}T00:00:00+08:00`;
  const toIso = new Date(Date.parse(`${request.toDate}T00:00:00+08:00`) + 864e5).toISOString();
  const latest = new Map<string, any>();

  for (let i = 0; i < scoped.length; i += 100) {
    const batch = scoped.slice(i, i + 100);
    const rows = await pages(() => {
      const q = client
        .from('final_reports')
        .select('id,incident_id,report_details,completed_at,incidents!inner(id,incident_reference,short_code,created_at,status,location_address,assigned_station_id)')
        .in('incidents.assigned_station_id', batch.map((s) => s.id));
      return (dateBasis === 'published'
        ? q.gte('completed_at', fromIso).lt('completed_at', toIso)
        : q.gte('incidents.created_at', fromIso).lt('incidents.created_at', toIso)
      ).order('id');
    });

    for (const row of rows) {
      const incident = Array.isArray(row.incidents) ? row.incidents[0] : row.incidents;
      const details = decoded(row.report_details);
      const pinnedStationId = number(details.published_station_id);
      const effectiveStationId = pinnedStationId !== null && Number.isSafeInteger(pinnedStationId) && scopedIds.has(pinnedStationId)
        ? pinnedStationId
        : pinnedStationId !== null && Number.isSafeInteger(pinnedStationId)
          ? null
          : incident?.assigned_station_id;
      const station = effectiveStationId !== null ? scoped.find((s) => Number(s.id) === Number(effectiveStationId)) : null;
      const publishedPht = pht(row.completed_at);
      const comparisonDate = dateBasis === 'published' ? publishedPht?.slice(0, 10) : pht(incident?.created_at)?.slice(0, 10);
      if (!station || !incident || incident.id !== row.incident_id || !publishedPht || !comparisonDate || comparisonDate < request.fromDate || comparisonDate > request.toDate) continue;
      const prior = latest.get(incident.id);
      if (!prior || Date.parse(row.completed_at) > Date.parse(prior.completed_at)) {
        const stationName = text(details.published_station_name) && pinnedStationId === Number(station.id) ? text(details.published_station_name)! : station.name;
        latest.set(incident.id, { ...row, record: studioRecord(incident, row, stationName, names.get(Number(station.agency_id)) || 'Not recorded') });
      }
    }
  }

  if (includeUnpublished) {
    const unpublishedIncidents: any[] = [];
    for (let i = 0; i < scoped.length; i += 100) {
      const batch = scoped.slice(i, i + 100);
      const incRows = await pages(() =>
        client
          .from('incidents')
          .select('id,incident_reference,short_code,created_at,status,location_address,assigned_station_id,agency_type')
          .in('assigned_station_id', batch.map((s) => s.id))
          .gte('created_at', fromIso)
          .lt('created_at', toIso)
          .order('id')
      );
      for (const inc of incRows) {
        if (!inc?.id || latest.has(inc.id)) continue;
        if (String(inc.status || '').toLowerCase() === 'rejected') continue;
        const station = batch.find((s) => Number(s.id) === Number(inc.assigned_station_id));
        const receivedDate = pht(inc.created_at)?.slice(0, 10);
        if (!station || !receivedDate || receivedDate < request.fromDate || receivedDate > request.toDate) continue;
        unpublishedIncidents.push({ inc, station });
      }
    }

    const draftsByIncident = new Map<string, any>();
    if (unpublishedIncidents.length > 0) {
      try {
        for (let i = 0; i < unpublishedIncidents.length; i += 100) {
          const idBatch = unpublishedIncidents.slice(i, i + 100).map(item => item.inc.id);
          const draftRows = await pages(() =>
            client
              .from('final_report_drafts')
              .select('incident_id,draft_details,updated_at')
              .in('incident_id', idBatch)
              .order('updated_at', { ascending: false })
          );
          for (const draft of draftRows) {
            if (draft?.incident_id && !draftsByIncident.has(draft.incident_id)) {
              draftsByIncident.set(draft.incident_id, draft.draft_details);
            }
          }
        }
      } catch {
        // Draft enrichment is optional; continue with base incident records if unavailable.
      }
    }

    for (const { inc, station } of unpublishedIncidents) {
      const draftDetails = draftsByIncident.get(inc.id);
      const draftWrapper = draftDetails ? { completed_at: null, is_draft: true, report_details: draftDetails } : null;
      latest.set(inc.id, {
        record: studioRecord(inc, draftWrapper, station.name, names.get(Number(station.agency_id)) || 'Not recorded'),
      });
    }
    output.scope += ' · Includes unpublished incidents';
  }

  const allRecords = [...latest.values()]
    .map((v: any) => v.record as StudioRecord)
    .sort((a, b) => {
      const leftDate = String((dateBasis === 'published' ? a.published || a.received : a.received) ?? '');
      const rightDate = String((dateBasis === 'published' ? b.published || b.received : b.received) ?? '');
      return leftDate.localeCompare(rightDate) || String(a.reference).localeCompare(String(b.reference));
    });

  output.availableCategories = [...new Set(allRecords.flatMap(recordCategoryTokens))].sort();
  output.records = allRecords;

  if (request.category) {
    const wanted = request.category.toLowerCase();
    output.records = output.records.filter(r => recordCategoryTokens(r).some(token => token.toLowerCase() === wanted));
    output.scope += ` · ${request.category}`;
  }

  return output;
}
