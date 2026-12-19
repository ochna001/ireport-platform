-- Joined agencies dispatch through a separate station team, never the lead plan.
CREATE OR REPLACE FUNCTION public.dispatch_joined_agency_team(
  p_incident_id uuid,p_station_id integer,p_officer_ids uuid[],p_resource_ids integer[],p_actor_id uuid
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  v_incident public.incidents%ROWTYPE;
  v_agency_id integer; v_source_agency integer; v_request public.backup_requests%ROWTYPE;
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_key text := 'joined-agency:' || p_incident_id::text || ':station:' || p_station_id::text;
BEGIN
  PERFORM public.workflow_require_actor_identity(p_actor_id);
  SELECT * INTO v_incident FROM public.incidents WHERE id=p_incident_id FOR UPDATE;
  IF NOT FOUND OR v_incident.status='closed' THEN RAISE EXCEPTION 'Incident is missing or closed'; END IF;
  IF NOT public.workflow_actor_is_station_dispatcher(p_station_id,p_actor_id) THEN
    RAISE EXCEPTION 'The receiving station dispatcher or System Admin must dispatch this supporting team' USING ERRCODE='42501';
  END IF;
  SELECT agency_id INTO v_agency_id FROM public.agency_stations WHERE id=p_station_id;
  IF NOT FOUND OR p_station_id=v_incident.assigned_station_id THEN RAISE EXCEPTION 'Choose a supporting station'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.incident_agencies WHERE incident_id=p_incident_id AND agency_id=v_agency_id
    AND acknowledged_at IS NOT NULL) THEN RAISE EXCEPTION 'This supporting agency must accept its invitation before dispatch'; END IF;
  SELECT * INTO v_request FROM public.backup_requests WHERE request_key=v_key FOR UPDATE;
  IF FOUND AND v_request.status='assigned' THEN
    SELECT * INTO v_assignment FROM public.incident_station_assignments WHERE id=v_request.dispatch_assignment_id;
    IF v_assignment.assigned_officer_ids @> COALESCE(p_officer_ids,'{}')
      AND COALESCE(p_officer_ids,'{}') @> v_assignment.assigned_officer_ids
      AND v_assignment.assigned_resource_ids @> COALESCE(p_resource_ids,'{}')
      AND COALESCE(p_resource_ids,'{}') @> v_assignment.assigned_resource_ids THEN
      RETURN jsonb_build_object('request',to_jsonb(v_request),'assignment',to_jsonb(v_assignment));
    END IF;
    RAISE EXCEPTION 'This station already dispatched a different team. Reload its assignment before making changes.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.incident_station_assignments WHERE incident_id=p_incident_id AND station_id=p_station_id) THEN
    RAISE EXCEPTION 'This station already has a team for this incident. Review its existing station assignment.';
  END IF;
  IF v_request.id IS NULL THEN
    SELECT agency_id INTO v_source_agency FROM public.agency_stations WHERE id=v_incident.assigned_station_id;
    INSERT INTO public.backup_requests(incident_id,requested_by,requested_agency_id,requested_station_id,
      target_agency_id,target_station_id,status,request_key,request_details,routing_state,acknowledged_at,acknowledged_by)
    VALUES(p_incident_id,p_actor_id,v_source_agency,v_incident.assigned_station_id,v_agency_id,p_station_id,
      'acknowledged',v_key,'{"source":"joined_agency"}','accepted',now(),p_actor_id) RETURNING * INTO v_request;
  ELSIF v_request.status<>'acknowledged' THEN
    RAISE EXCEPTION 'This supporting request is no longer awaiting dispatch';
  END IF;
  RETURN public.dispatch_backup_request(v_request.id,p_station_id,p_officer_ids,p_resource_ids,p_actor_id);
END;
$$;
REVOKE ALL ON FUNCTION public.dispatch_joined_agency_team(uuid,integer,uuid[],integer[],uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.dispatch_joined_agency_team(uuid,integer,uuid[],integer[],uuid) TO authenticated,service_role;
