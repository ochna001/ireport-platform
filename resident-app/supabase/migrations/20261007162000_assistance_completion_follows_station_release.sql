BEGIN;

-- Assistance completion follows operational release, not document submission.
DO $$
DECLARE v_definition text; v_old text; v_new text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO STRICT v_definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='submit_responder_contribution';
  IF position('IF v_assignment.backup_request_id IS NOT NULL THEN' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Submission assistance completion changed; review before migrating';
  END IF;
  v_definition := replace(v_definition, 'IF v_assignment.backup_request_id IS NOT NULL THEN',
    'IF v_assignment.backup_request_id IS NOT NULL AND v_assignment.operational_released_at IS NOT NULL THEN');
  EXECUTE v_definition;

  SELECT pg_get_functiondef(p.oid) INTO STRICT v_definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='release_station_operational_team';
  v_old := '  INSERT INTO public.incident_assignment_history';
  IF position(v_old IN v_definition)=0 THEN RAISE EXCEPTION 'Release history changed; review before migrating'; END IF;
  v_new := '  UPDATE public.backup_requests SET status=''resolved'',resolved_at=now(),resolved_by=p_actor_id
    WHERE id=a.backup_request_id AND status=''assigned'';
  INSERT INTO public.incident_assignment_history';
  EXECUTE replace(v_definition,v_old,v_new);

  SELECT replace(pg_get_functiondef(p.oid),chr(13),'') INTO STRICT v_definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='publish_final_report';
  v_old := $old$  UPDATE public.backup_requests
    SET status = 'resolved', resolved_at = now(), resolved_by = p_publisher_id
    WHERE incident_id = p_incident_id AND status IN ('pending', 'acknowledged', 'assigned');$old$;
  v_new := $new$  UPDATE public.backup_requests SET status='cancelled',cancelled_at=now(),cancelled_by=p_publisher_id,
      admin_notes='Incident record closed before assistance was dispatched'
    WHERE incident_id=p_incident_id AND status IN ('pending','acknowledged');
  UPDATE public.backup_requests b SET status='resolved',resolved_at=now(),resolved_by=p_publisher_id
    WHERE b.incident_id=p_incident_id AND b.status='assigned'
      AND NOT EXISTS (SELECT 1 FROM public.incident_station_assignments a
        WHERE a.backup_request_id=b.id AND a.operational_released_at IS NULL AND a.status <> 'released');$new$;
  IF position(v_old IN v_definition)=0 THEN RAISE EXCEPTION 'Publication assistance completion changed; review before migrating'; END IF;
  EXECUTE replace(v_definition,v_old,v_new);
END $$;

COMMIT;
