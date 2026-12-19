-- Emit station-scoped admin_notification_events when a final report draft
-- transitions between Desk Officer submission (ready_for_review) and Chief
-- return for revision (ready_for_review -> draft).

CREATE OR REPLACE FUNCTION public.save_final_report_draft(
  p_incident_id uuid,
  p_agency_type text,
  p_draft_details jsonb,
  p_status text,
  p_author_id uuid,
  p_expected_revision integer DEFAULT NULL::integer
)
 RETURNS TABLE(
   id bigint,
   incident_id uuid,
   agency_type text,
   draft_details jsonb,
   status text,
   author_id uuid,
   updated_at timestamp with time zone,
   revision integer
 )
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  i incidents%ROWTYPE;
  d final_report_drafts%ROWTYPE;
  preparer uuid;
  normalized_agency text;
  author_role text;
  v_prev_status text;
  v_new_revision integer;
  v_ref text;
  v_station_ids integer[];
BEGIN
  PERFORM workflow_require_dispatch_actor(p_incident_id,p_author_id);
  SELECT * INTO i FROM incidents WHERE incidents.id=p_incident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident not found'; END IF;
  SELECT p.role INTO author_role FROM profiles p WHERE p.id=auth.uid();
  IF author_role IS NULL OR author_role NOT IN('Chief','Desk Officer') THEN
    RAISE EXCEPTION 'report_role_required: A responsible station Chief or Desk Officer must prepare the final report' USING ERRCODE='42501';
  END IF;
  PERFORM workflow_require_station_report_actor(p_incident_id,p_author_id,author_role);
  IF i.status='rejected' THEN RAISE EXCEPTION 'rejected_report_final_report_unavailable: Rejected reports do not have a response final report'; END IF;
  SELECT * INTO d FROM final_report_drafts f WHERE f.incident_id=p_incident_id FOR UPDATE;
  IF i.status='closed' THEN
    IF FOUND AND d.status='published' AND d.published_by_user_id=p_author_id AND p_expected_revision IN(d.revision,d.revision-1) THEN
      RETURN QUERY SELECT f.id,f.incident_id,f.agency_type,f.draft_details,f.status,f.author_id,f.updated_at,f.revision
        FROM final_report_drafts f WHERE f.id=d.id;
      RETURN;
    END IF;
    RAISE EXCEPTION 'incident_is_locked: Closed incidents cannot be edited';
  END IF;
  IF p_status NOT IN('draft','ready_for_review') OR p_status IS NULL OR jsonb_typeof(p_draft_details) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid report draft';
  END IF;
  normalized_agency:=CASE lower(btrim(p_agency_type)) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(btrim(p_agency_type)) END;
  IF d.id IS NOT NULL AND (p_expected_revision IS NULL OR p_expected_revision<>d.revision) THEN
    RAISE EXCEPTION 'draft_revision_conflict: Reload the report before saving' USING ERRCODE='40001';
  ELSIF d.id IS NULL AND coalesce(p_expected_revision,0)<>0 THEN
    RAISE EXCEPTION 'draft_revision_conflict: Reload the report before saving' USING ERRCODE='40001';
  END IF;
  IF p_status='ready_for_review' THEN
    PERFORM workflow_require_station_report_actor(p_incident_id,p_author_id,'Desk Officer');
  END IF;
  v_prev_status := d.status;
  preparer:=CASE WHEN d.id IS NOT NULL AND d.draft_details=p_draft_details AND d.agency_type=normalized_agency
    THEN coalesce(d.prepared_by_user_id,d.author_id) ELSE p_author_id END;
  IF d.id IS NULL THEN
    v_new_revision := 1;
    INSERT INTO final_report_drafts(incident_id,agency_type,draft_details,status,author_id,prepared_by_user_id,revision,
      reviewed_by_user_id,reviewed_at,reviewed_revision)
    VALUES(p_incident_id,normalized_agency,p_draft_details,p_status,p_author_id,preparer,1,
      CASE WHEN p_status='ready_for_review' THEN auth.uid() END,
      CASE WHEN p_status='ready_for_review' THEN now() END,CASE WHEN p_status='ready_for_review' THEN 1 END);
  ELSE
    v_new_revision := d.revision + 1;
    UPDATE final_report_drafts f SET agency_type=normalized_agency,draft_details=p_draft_details,status=p_status,
      author_id=p_author_id,prepared_by_user_id=preparer,revision=f.revision+1,updated_at=now(),published_at=NULL,published_by_user_id=NULL,
      reviewed_by_user_id=CASE WHEN p_status='ready_for_review' THEN auth.uid() END,
      reviewed_at=CASE WHEN p_status='ready_for_review' THEN now() END,
      reviewed_revision=CASE WHEN p_status='ready_for_review' THEN f.revision+1 END WHERE f.id=d.id;
  END IF;

  -- Emit station-scoped admin notification for Desk Officer <-> Chief review handoff.
  v_station_ids := CASE WHEN i.assigned_station_id IS NULL THEN '{}'::integer[] ELSE ARRAY[i.assigned_station_id] END;
  v_ref := NULLIF(btrim(i.incident_reference), '');

  IF p_status = 'ready_for_review' AND v_prev_status IS DISTINCT FROM 'ready_for_review' THEN
    BEGIN
      INSERT INTO admin_notification_events(
        event_key, incident_id, title, body, created_at, station_ids, source_kind
      )
      VALUES (
        'final_report_review:' || p_incident_id::text || ':rev:' || v_new_revision::text || ':ready_for_review',
        p_incident_id,
        'Final report ready for approval',
        CASE
          WHEN v_ref IS NOT NULL THEN 'Desk Officer submitted the final report draft (' || v_ref || ') for Chief verification.'
          ELSE 'Desk Officer submitted the final report draft for Chief verification.'
        END,
        now(),
        v_station_ids,
        'final_report_review'
      )
      ON CONFLICT (event_key) DO NOTHING;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  ELSIF v_prev_status = 'ready_for_review' AND p_status = 'draft' THEN
    BEGIN
      INSERT INTO admin_notification_events(
        event_key, incident_id, title, body, created_at, station_ids, source_kind
      )
      VALUES (
        'final_report_review:' || p_incident_id::text || ':rev:' || v_new_revision::text || ':returned_to_draft',
        p_incident_id,
        'Final report returned for revision',
        CASE
          WHEN v_ref IS NOT NULL THEN 'Chief returned the final report draft (' || v_ref || ') to the Desk Officer for changes.'
          ELSE 'Chief returned the final report draft to the Desk Officer for changes.'
        END,
        now(),
        v_station_ids,
        'final_report_review'
      )
      ON CONFLICT (event_key) DO NOTHING;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;

  RETURN QUERY SELECT f.id,f.incident_id,f.agency_type,f.draft_details,f.status,f.author_id,f.updated_at,f.revision
    FROM final_report_drafts f WHERE f.incident_id=p_incident_id;
END $function$;
