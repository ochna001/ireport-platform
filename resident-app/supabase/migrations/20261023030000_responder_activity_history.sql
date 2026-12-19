BEGIN;

-- Read-only projection over existing records. No inferred individual arrivals
-- from a team's status, and no changes to older clients' event contracts.
CREATE OR REPLACE FUNCTION public.get_responder_activity(
 p_actor_id uuid, p_responder_id uuid, p_from timestamptz DEFAULT NULL,
 p_to timestamptz DEFAULT NULL, p_search text DEFAULT NULL,
 p_kind text DEFAULT NULL, p_offset integer DEFAULT 0
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE actor profiles%ROWTYPE; responder profiles%ROWTYPE; result jsonb; is_main boolean;
BEGIN
 PERFORM workflow_require_actor_identity(p_actor_id);
 SELECT * INTO actor FROM profiles WHERE id=p_actor_id AND NOT account_disabled;
 IF NOT FOUND OR actor.role NOT IN ('Admin','Chief','Desk Officer') THEN
  RAISE EXCEPTION 'A dispatcher account is required' USING ERRCODE='42501'; END IF;
 is_main:=intake_actor_is_main(p_actor_id);
 SELECT * INTO responder FROM profiles WHERE id=p_responder_id AND role='Field Officer';
 IF NOT FOUND THEN RAISE EXCEPTION 'Responder profile not found'; END IF;
 IF NOT is_main AND (actor.station_id IS NULL OR actor.station_id IS DISTINCT FROM responder.station_id) THEN
  RAISE EXCEPTION 'Only responders in your station are available' USING ERRCODE='42501'; END IF;
 IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from>=p_to THEN RAISE EXCEPTION 'Choose a valid date range'; END IF;
 IF p_kind IS NOT NULL AND p_kind NOT IN ('assignment','arrival','report','release','team') THEN RAISE EXCEPTION 'Unknown activity type'; END IF;

 WITH raw_history AS (
  SELECT h.*,coalesce(a.station_id,h.new_station_id,h.previous_station_id,
   CASE WHEN h.after_state->>'station_id' ~ '^\d+$' THEN (h.after_state->>'station_id')::int END,
   CASE WHEN h.before_state->>'station_id' ~ '^\d+$' THEN (h.before_state->>'station_id')::int END) AS event_station_id,
   (coalesce(h.before_state->'assigned_officer_ids','[]'::jsonb) @> jsonb_build_array(p_responder_id::text)
    OR p_responder_id=ANY(coalesce(h.previous_officer_ids,'{}'))) AS was_member,
   (coalesce(h.after_state->'assigned_officer_ids','[]'::jsonb) @> jsonb_build_array(p_responder_id::text)
    OR p_responder_id=ANY(coalesce(h.new_officer_ids,'{}'))) AS is_member
  FROM incident_assignment_history h LEFT JOIN incident_station_assignments a ON a.id=h.station_assignment_id
 ), history AS (
  SELECT * FROM raw_history h WHERE (is_main OR h.event_station_id=actor.station_id)
   AND CASE WHEN h.action IN ('responder_progress_updated','responder_contribution_submitted')
    THEN h.actor_id=p_responder_id ELSE h.was_member OR h.is_member END
 ), event_rows AS (
  SELECT 'history:'||h.id AS id,h.incident_id,h.event_station_id AS station_id,h.created_at,
   h.action,coalesce(h.actor_id,h.changed_by) AS actor_id,
   coalesce(nullif(h.notes,''),nullif(h.reason,'')) AS notes,
   CASE WHEN h.action='responder_progress_updated' THEN 'arrival'
    WHEN h.action='responder_contribution_submitted' THEN 'report'
    WHEN h.action LIKE '%released%' OR (h.was_member AND NOT h.is_member) THEN 'release'
    WHEN NOT h.was_member AND h.is_member THEN 'assignment' ELSE 'team' END AS kind,
   CASE WHEN h.action='responder_progress_updated' THEN 'Individual progress recorded'
    WHEN h.action='responder_contribution_submitted' THEN 'Accomplishment report submitted'
    WHEN h.action LIKE '%released%' THEN 'Team released'
    WHEN h.was_member AND NOT h.is_member THEN 'Removed from response team'
    WHEN NOT h.was_member AND h.is_member THEN 'Assigned to response team'
    WHEN h.action LIKE '%station_changed%' THEN 'Response team reassigned' ELSE 'Response team updated' END AS label,
   CASE WHEN h.action IN ('responder_progress_updated','responder_contribution_submitted') THEN 'individual' ELSE 'team' END AS scope,
   coalesce(h.after_state->>'status',h.to_status) AS recorded_status,
   coalesce(h.changed_by_label,CASE WHEN h.action='incident_terminal_team_released' AND h.actor_id IS NULL THEN 'System' END) AS recorded_actor_label
  FROM history h
  UNION ALL
  SELECT 'report:'||u.id,u.incident_id,a.station_id,coalesce(u.submitted_at,u.created_at),
   'unit_report_recorded',u.responder_id,u.title,'report','Accomplishment report submitted','individual',NULL,NULL
  FROM unit_reports u LEFT JOIN incident_station_assignments a ON a.id=u.station_assignment_id
  WHERE u.responder_id=p_responder_id AND (is_main OR a.station_id=actor.station_id)
   AND NOT EXISTS(SELECT 1 FROM history h WHERE h.action='responder_contribution_submitted' AND h.after_state->>'id'=u.id::text)
 ), events AS (
  SELECT e.id,e.incident_id,i.incident_reference AS reference,i.status AS incident_status,e.created_at,
   e.action,e.kind,e.scope,e.recorded_status,e.notes,s.name AS station,
   CASE WHEN e.action='responder_progress_updated' AND e.recorded_status='in_progress' THEN 'Arrival recorded' ELSE e.label END AS label,
   coalesce(nullif(p.display_name,''),nullif(e.recorded_actor_label,''),'Actor not recorded') AS actor_label
  FROM event_rows e JOIN incidents i ON i.id=e.incident_id
  LEFT JOIN agency_stations s ON s.id=e.station_id LEFT JOIN profiles p ON p.id=e.actor_id
  WHERE (p_from IS NULL OR e.created_at>=p_from) AND (p_to IS NULL OR e.created_at<p_to)
   AND (nullif(btrim(p_search),'') IS NULL OR i.incident_reference ILIKE '%'||btrim(p_search)||'%')
   AND (p_kind IS NULL OR e.kind=p_kind)
 ), involvement AS (
  SELECT a.incident_id,a.station_id,coalesce(a.dispatched_at,a.created_at) AS recorded_at,a.role AS team_role
  FROM incident_station_assignments a WHERE p_responder_id=ANY(a.assigned_officer_ids)
   AND (is_main OR a.station_id=actor.station_id)
  UNION ALL SELECT h.incident_id,h.event_station_id,h.created_at,coalesce(h.after_state->>'role',h.before_state->>'role') FROM history h
  UNION ALL SELECT u.incident_id,a.station_id,coalesce(u.submitted_at,u.created_at),a.role
   FROM unit_reports u LEFT JOIN incident_station_assignments a ON a.id=u.station_assignment_id
   WHERE u.responder_id=p_responder_id AND (is_main OR a.station_id=actor.station_id)
  UNION ALL SELECT i.id,i.assigned_station_id,i.updated_at,'lead' FROM incidents i
   WHERE (i.assigned_officer_id=p_responder_id OR p_responder_id=ANY(i.assigned_officer_ids))
    AND (is_main OR i.assigned_station_id=actor.station_id)
 ), past AS (
  SELECT i.id AS incident_id,i.incident_reference AS reference,i.description,i.status,
   min(v.recorded_at) AS first_recorded_at,max(v.recorded_at) AS last_activity_at,
   string_agg(DISTINCT s.name,', ') AS stations,string_agg(DISTINCT v.team_role,', ') AS roles
  FROM involvement v JOIN incidents i ON i.id=v.incident_id LEFT JOIN agency_stations s ON s.id=v.station_id
  WHERE nullif(btrim(p_search),'') IS NULL OR i.incident_reference ILIKE '%'||btrim(p_search)||'%'
  GROUP BY i.id
  HAVING (p_from IS NULL OR max(v.recorded_at)>=p_from) AND (p_to IS NULL OR max(v.recorded_at)<p_to)
 ), current_teams AS (
  SELECT a.incident_id,i.incident_reference AS reference,i.status AS incident_status,s.name AS station,a.role,
   p_responder_id=ANY(a.arrived_officer_ids) AS arrived,
   p_responder_id=ANY(a.completed_officer_ids) AS report_completed
  FROM incident_station_assignments a JOIN incidents i ON i.id=a.incident_id JOIN agency_stations s ON s.id=a.station_id
  WHERE p_responder_id=ANY(a.assigned_officer_ids) AND a.operational_released_at IS NULL
   AND a.status<>'released' AND i.status NOT IN ('resolved','closed','rejected','cancelled')
   AND (is_main OR a.station_id=actor.station_id)
  UNION ALL
  SELECT i.id,i.incident_reference,i.status,s.name,'lead',false,false FROM incidents i
   LEFT JOIN agency_stations s ON s.id=i.assigned_station_id
   WHERE (i.assigned_officer_id=p_responder_id OR p_responder_id=ANY(i.assigned_officer_ids))
    AND i.status IN ('assigned','in_progress','responding')
    AND (is_main OR i.assigned_station_id=actor.station_id)
    AND NOT EXISTS(SELECT 1 FROM incident_station_assignments a WHERE a.incident_id=i.id AND p_responder_id=ANY(a.assigned_officer_ids))
 ) SELECT jsonb_build_object(
  'profile',jsonb_build_object('id',responder.id,'name',responder.display_name,'status',responder.status,'disabled',responder.account_disabled,
   'station',(SELECT name FROM agency_stations WHERE id=responder.station_id),'agency',(SELECT short_name FROM agencies WHERE id=responder.agency_id)),
  'current',coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.reference) FROM current_teams c),'[]'::jsonb),
  'events_total',(SELECT count(*) FROM events),
  'events',coalesce((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.created_at DESC,e.id DESC) FROM
    (SELECT * FROM events ORDER BY created_at DESC,id DESC LIMIT 25 OFFSET greatest(0,coalesce(p_offset,0))) e),'[]'::jsonb),
  'incidents_total',(SELECT count(*) FROM past),
  'incidents',coalesce((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.last_activity_at DESC,i.incident_id) FROM
    (SELECT * FROM past ORDER BY last_activity_at DESC,incident_id LIMIT 25 OFFSET greatest(0,coalesce(p_offset,0))) i),'[]'::jsonb)
 ) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.get_responder_activity(uuid,uuid,timestamptz,timestamptz,text,text,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_responder_activity(uuid,uuid,timestamptz,timestamptz,text,text,integer) TO authenticated,service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
