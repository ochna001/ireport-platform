BEGIN;

CREATE OR REPLACE FUNCTION public.release_supporting_station_team(
 p_assignment_id bigint, p_expected_revision integer, p_actor_id uuid,
 p_notes text DEFAULT 'Supporting team removed by dispatcher'
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE a public.incident_station_assignments%ROWTYPE; i public.incidents%ROWTYPE;
 before_team jsonb; v_now timestamptz:=now();
BEGIN
 PERFORM public.workflow_require_actor_identity(p_actor_id);
 SELECT * INTO a FROM public.incident_station_assignments WHERE id=p_assignment_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Station team not found'; END IF;
 SELECT * INTO i FROM public.incidents WHERE id=a.incident_id FOR UPDATE;
 IF NOT public.workflow_actor_is_dispatcher(a.incident_id,p_actor_id)
   AND NOT public.workflow_actor_is_station_dispatcher(a.station_id,p_actor_id) THEN
  RAISE EXCEPTION 'A lead or receiving station dispatcher is required' USING ERRCODE='42501';
 END IF;
 SELECT * INTO a FROM public.incident_station_assignments WHERE id=p_assignment_id FOR UPDATE;
 IF a.role<>'supporting' THEN RAISE EXCEPTION 'Use the response plan to edit the primary team'; END IF;
 IF a.status='released' THEN RETURN to_jsonb(a); END IF;
 IF i.status='closed' THEN RAISE EXCEPTION 'Incident is closed'; END IF;
 IF p_expected_revision IS NULL OR a.revision<>p_expected_revision THEN
  RAISE EXCEPTION 'assignment_conflict: Team changed. Refresh before removing it.' USING ERRCODE='40001';
 END IF;
 IF a.status='completed' THEN RAISE EXCEPTION 'This team already completed its reports'; END IF;
 before_team:=to_jsonb(a);
 UPDATE public.incident_station_assignments SET status='released',assigned_officer_ids='{}',
  completed_officer_ids='{}',assigned_resource_ids='{}',completed_at=v_now,
  revision=revision+1,updated_by=p_actor_id,updated_at=v_now WHERE id=a.id;
 UPDATE public.backup_requests SET status='cancelled',cancelled_at=v_now,cancelled_by=p_actor_id,
  admin_notes=p_notes WHERE id=a.backup_request_id AND status IN ('pending','acknowledged','assigned');
 UPDATE public.profiles p SET status='available' WHERE p.id=ANY(a.assigned_officer_ids)
  AND NOT EXISTS(SELECT 1 FROM public.incident_station_assignments x
   WHERE x.status IN ('accepted','assigned','in_progress') AND p.id=ANY(x.assigned_officer_ids));
 UPDATE public.agency_resources r SET status='available',updated_at=v_now WHERE r.id=ANY(a.assigned_resource_ids)
  AND NOT EXISTS(SELECT 1 FROM public.incident_station_assignments x
   WHERE x.status IN ('accepted','assigned','in_progress') AND r.id=ANY(x.assigned_resource_ids));
 INSERT INTO public.incident_assignment_history(incident_id,station_assignment_id,action,before_state,after_state,actor_id,notes)
  SELECT incident_id,id,'supporting_team_released',before_team,to_jsonb(x),p_actor_id,p_notes
  FROM public.incident_station_assignments x WHERE id=a.id;
 IF NOT EXISTS(SELECT 1 FROM public.incident_station_assignments x WHERE x.incident_id=i.id
    AND x.status IN ('pending','accepted','assigned','in_progress'))
  AND NOT EXISTS(SELECT 1 FROM public.backup_requests b WHERE b.incident_id=i.id AND b.status IN ('pending','acknowledged'))
  AND EXISTS(SELECT 1 FROM public.incident_station_assignments x WHERE x.incident_id=i.id AND x.role='lead' AND x.status='completed')
  AND i.status<>'resolved' THEN
  UPDATE public.incidents SET status='resolved',resolved_at=COALESCE(resolved_at,v_now),updated_at=v_now,
   updated_by=p_actor_id::text WHERE id=i.id;
  PERFORM public.workflow_record_status_history(i.id,'resolved','Remaining participating teams completed',p_actor_id,v_now);
 END IF;
 SELECT * INTO a FROM public.incident_station_assignments WHERE id=p_assignment_id;
 RETURN to_jsonb(a);
END $$;

CREATE OR REPLACE FUNCTION public.remove_incident_support_agency(p_record_id bigint,p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r public.incident_agencies%ROWTYPE; a public.incident_station_assignments%ROWTYPE;
 v_released integer:=0;
BEGIN
 SELECT * INTO r FROM public.incident_agencies WHERE id=p_record_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Agency participation not found. Refresh the incident.'; END IF;
 PERFORM public.workflow_require_dispatch_actor(r.incident_id,p_actor_id);
 PERFORM 1 FROM public.incidents WHERE id=r.incident_id AND status<>'closed' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Incident is closed'; END IF;
 SELECT * INTO r FROM public.incident_agencies WHERE id=p_record_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Agency participation changed. Refresh the incident.'; END IF;
 IF r.role IN ('primary','lead') OR EXISTS(SELECT 1 FROM public.incident_station_assignments x
  WHERE x.incident_id=r.incident_id AND x.agency_id=r.agency_id AND x.role='lead' AND x.status<>'released') THEN
  RAISE EXCEPTION 'Use the response plan to change the primary agency';
 END IF;
 FOR a IN SELECT * FROM public.incident_station_assignments x WHERE x.incident_id=r.incident_id
  AND x.agency_id=r.agency_id AND x.role='supporting' AND x.status IN ('pending','accepted','assigned','in_progress') ORDER BY id
 LOOP
  PERFORM public.release_supporting_station_team(a.id,a.revision,p_actor_id,'Supporting agency removed by dispatcher');
  v_released:=v_released+1;
 END LOOP;
 UPDATE public.backup_requests SET status='cancelled',cancelled_at=now(),cancelled_by=p_actor_id,
  admin_notes='Supporting agency removed by dispatcher'
  WHERE incident_id=r.incident_id AND COALESCE(target_agency_id,requested_agency_id)=r.agency_id
  AND status IN ('pending','acknowledged');
 DELETE FROM public.incident_agencies WHERE id=p_record_id;
 INSERT INTO public.incident_assignment_history(incident_id,action,before_state,actor_id,notes)
 VALUES(r.incident_id,'supporting_agency_removed',to_jsonb(r),p_actor_id,'Released active station teams and cancelled open requests');
 RETURN jsonb_build_object('success',true,'released_teams',v_released);
END $$;

REVOKE ALL ON FUNCTION public.release_supporting_station_team(bigint,integer,uuid,text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.remove_incident_support_agency(bigint,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.release_supporting_station_team(bigint,integer,uuid,text) TO authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.remove_incident_support_agency(bigint,uuid) TO authenticated,service_role;
COMMIT;
