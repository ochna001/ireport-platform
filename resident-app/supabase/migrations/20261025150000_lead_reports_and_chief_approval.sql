BEGIN;

-- Personal responder drafts remain private working copies. A submitted field
-- report belongs to the explicitly selected primary lead, never an array guess.
CREATE OR REPLACE FUNCTION public.get_my_field_report_permission(p_incident_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  actor uuid:=auth.uid(); i incidents%ROWTYPE; a incident_station_assignments%ROWTYPE;
  member boolean:=false; lead boolean:=false; can_draft boolean:=false;
  reason text:='Sign in with your responder account to submit a report.';
BEGIN
  IF actor IS NULL OR coalesce(auth.role(),'')<>'authenticated' OR NOT EXISTS(
    SELECT 1 FROM profiles p WHERE p.id=actor AND p.role='Field Officer' AND NOT coalesce(p.account_disabled,false)
  ) THEN
    RETURN jsonb_build_object('can_submit',false,'reason',reason,'is_lead',false,'can_save_draft',false,
      'lead_officer_id',NULL,'station_assignment_id',NULL);
  END IF;
  SELECT * INTO i FROM incidents WHERE id=p_incident_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('can_submit',false,'reason','This incident is not available.',
      'is_lead',false,'can_save_draft',false,'lead_officer_id',NULL,'station_assignment_id',NULL);
  END IF;
  SELECT * INTO a FROM incident_station_assignments x
    WHERE x.incident_id=i.id AND actor=ANY(x.assigned_officer_ids)
      AND x.status IN ('accepted','assigned','in_progress','completed','released')
      AND EXISTS(SELECT 1 FROM profiles p WHERE p.id=actor AND p.station_id=x.station_id AND p.agency_id=x.agency_id)
    ORDER BY CASE WHEN x.role='lead' AND x.station_id=i.assigned_station_id THEN 0 ELSE 1 END,x.id LIMIT 1;
  member:=FOUND;
  lead:=coalesce(member AND i.assigned_officer_id=actor AND a.role='lead' AND a.station_id=i.assigned_station_id,false);
  can_draft:=member AND i.status NOT IN ('closed','rejected','cancelled')
    AND a.status IN ('accepted','assigned','in_progress')
    AND NOT (actor=ANY(a.completed_officer_ids));
  IF NOT member THEN reason:='This incident is not assigned to your response team.';
  ELSIF NOT lead THEN reason:='Only the assigned lead responder can submit the field officer report.';
  ELSIF i.status IN ('closed','rejected','cancelled') THEN reason:='This incident no longer accepts field reports.';
  ELSIF a.status IN ('completed','released') THEN reason:='Your response team is no longer active for this incident.';
  ELSIF actor=ANY(a.completed_officer_ids) THEN reason:='Your field report has already been submitted.';
  ELSIF NOT (actor=ANY(a.arrived_officer_ids)) THEN reason:='Mark yourself as arrived before submitting the field report.';
  ELSE reason:='You can submit the field officer report.';
  END IF;
  RETURN jsonb_build_object('can_submit',lead AND can_draft AND actor=ANY(a.arrived_officer_ids),
    'reason',reason,'is_lead',coalesce(lead,false),'can_save_draft',can_draft,
    'lead_officer_id',CASE WHEN member THEN i.assigned_officer_id ELSE NULL END,
    'station_assignment_id',CASE WHEN member THEN a.id ELSE NULL END);
END $$;
REVOKE ALL ON FUNCTION public.get_my_field_report_permission(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_my_field_report_permission(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.workflow_require_lead_field_report(p_incident_id uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE permission jsonb; assignment_id bigint;
BEGIN
  PERFORM 1 FROM incidents WHERE id=p_incident_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident not found'; END IF;
  PERFORM 1 FROM profiles WHERE id=auth.uid() FOR SHARE;
  permission:=get_my_field_report_permission(p_incident_id);
  -- Replaying an already committed report remains read-only. A stale former
  -- lead must never enter the existing RPC's completion/release retry branch.
  IF NOT coalesce((permission->>'is_lead')::boolean,false) THEN
    RAISE EXCEPTION 'lead_report_required: %',permission->>'reason' USING ERRCODE='42501';
  END IF;
  assignment_id:=(permission->>'station_assignment_id')::bigint;
  PERFORM 1 FROM incident_station_assignments WHERE id=assignment_id FOR UPDATE;
  RETURN assignment_id;
END $$;
REVOKE ALL ON FUNCTION public.workflow_require_lead_field_report(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.guard_lead_unit_report()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE assignment_id bigint;
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'report_immutable: Submitted field reports cannot be changed or deleted' USING ERRCODE='42501';
  END IF;
  assignment_id:=workflow_require_lead_field_report(NEW.incident_id);
  IF NEW.responder_id IS DISTINCT FROM auth.uid() OR NEW.station_assignment_id IS DISTINCT FROM assignment_id THEN
    RAISE EXCEPTION 'report_actor_mismatch: Use the authenticated lead and current station assignment' USING ERRCODE='42501';
  END IF;
  IF NOT (get_my_field_report_permission(NEW.incident_id)->>'can_submit')::boolean THEN
    RAISE EXCEPTION 'lead_report_unavailable: %',get_my_field_report_permission(NEW.incident_id)->>'reason' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM incident_station_assignments a JOIN agencies g ON g.id=a.agency_id
    WHERE a.id=assignment_id AND lower(g.short_name)=CASE lower(btrim(NEW.agency)) WHEN 'pdrrmo' THEN 'mdrrmo' ELSE lower(btrim(NEW.agency)) END) THEN
    RAISE EXCEPTION 'report_agency_mismatch: Use your current response team agency' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lead_unit_report_boundary BEFORE INSERT OR UPDATE OR DELETE ON public.unit_reports
FOR EACH ROW EXECUTE FUNCTION public.guard_lead_unit_report();
REVOKE INSERT,UPDATE,DELETE ON public.unit_reports FROM PUBLIC,anon,authenticated,service_role;
DROP POLICY IF EXISTS unit_reports_field_officer_own_rows ON public.unit_reports;
CREATE POLICY unit_reports_field_officer_read_own ON public.unit_reports FOR SELECT TO authenticated
USING(responder_id=auth.uid() AND EXISTS(SELECT 1 FROM profiles WHERE id=auth.uid() AND role='Field Officer'));

-- Guard the existing submission before its idempotency branch. Its original
-- report content, arrival, agency, operational release and history logic stays.
DO $migration$
DECLARE definition text; marker text:='  IF v_user_id IS NULL THEN RAISE EXCEPTION ''Authentication required'' USING ERRCODE = ''42501''; END IF;';
BEGIN
  SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT definition FROM pg_proc
    WHERE oid='public.submit_responder_contribution(uuid,text,text,jsonb)'::regprocedure;
  IF strpos(definition,marker)=0 THEN RAISE EXCEPTION 'Inspect the current field-report submission boundary'; END IF;
  definition:=replace(definition,marker,marker||E'\n  PERFORM public.workflow_require_lead_field_report(p_incident_id);');
  marker:='  SELECT * INTO v_report FROM public.unit_reports WHERE submission_key = v_key;';
  IF strpos(definition,marker)=0 THEN RAISE EXCEPTION 'Inspect committed field-report retry boundary'; END IF;
  definition:=replace(definition,marker,marker||$retry$
  IF FOUND THEN
    RETURN jsonb_build_object('report',to_jsonb(v_report),'team_completed',coalesce((
      SELECT a.status='completed' FROM public.incident_station_assignments a WHERE a.id=v_report.station_assignment_id),false));
  END IF;
$retry$);
  EXECUTE definition;
END $migration$;

CREATE OR REPLACE FUNCTION public.guard_responder_draft_submission()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF NEW.author_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Draft author must match the authenticated responder' USING ERRCODE='42501';
  END IF;
  IF NOT coalesce((get_my_field_report_permission(NEW.incident_id)->>'can_save_draft')::boolean,false) THEN
    RAISE EXCEPTION 'responder_draft_unavailable: Your current response assignment does not allow draft changes' USING ERRCODE='42501';
  END IF;
  IF NEW.status='ready_for_review' THEN
    PERFORM workflow_require_lead_field_report(NEW.incident_id);
    IF NOT coalesce((get_my_field_report_permission(NEW.incident_id)->>'can_submit')::boolean,false) THEN
      RAISE EXCEPTION 'lead_report_required: %',get_my_field_report_permission(NEW.incident_id)->>'reason' USING ERRCODE='42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER responder_draft_submission_boundary BEFORE INSERT OR UPDATE ON public.responder_report_drafts
FOR EACH ROW EXECUTE FUNCTION public.guard_responder_draft_submission();
REVOKE INSERT,UPDATE ON public.responder_report_drafts FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE public.final_report_drafts
  ADD COLUMN prepared_by_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN reviewed_by_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN reviewed_at timestamptz,
  ADD COLUMN reviewed_revision integer;
ALTER TABLE public.final_reports
  ADD COLUMN prepared_by_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN reviewed_by_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN reviewed_at timestamptz,
  ADD COLUMN approved_by_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN approved_at timestamptz,
  ADD COLUMN publication_attribution jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE OR REPLACE FUNCTION public.workflow_require_station_report_actor(p_incident_id uuid,p_actor_id uuid,p_role text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  PERFORM 1 FROM incidents WHERE id=p_incident_id FOR UPDATE;
  PERFORM 1 FROM profiles WHERE id=auth.uid() FOR SHARE;
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_actor_id OR coalesce(auth.role(),'')<>'authenticated'
    OR NOT EXISTS(SELECT 1 FROM profiles p JOIN incidents i ON i.id=p_incident_id
      JOIN agency_stations s ON s.id=i.assigned_station_id
      WHERE p.id=auth.uid() AND p.role=p_role AND NOT coalesce(p.account_disabled,false)
        AND p.station_id=s.id AND p.agency_id=s.agency_id) THEN
    RAISE EXCEPTION 'report_role_required: An authenticated % from the responsible station is required',p_role USING ERRCODE='42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.workflow_require_station_report_actor(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.save_final_report_draft(
  p_incident_id uuid,p_agency_type text,p_draft_details jsonb,p_status text,p_author_id uuid,p_expected_revision integer DEFAULT NULL)
RETURNS TABLE(id bigint,incident_id uuid,agency_type text,draft_details jsonb,status text,author_id uuid,updated_at timestamptz,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE i incidents%ROWTYPE; d final_report_drafts%ROWTYPE; preparer uuid; normalized_agency text; author_role text;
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
  preparer:=CASE WHEN d.id IS NOT NULL AND d.draft_details=p_draft_details AND d.agency_type=normalized_agency
    THEN coalesce(d.prepared_by_user_id,d.author_id) ELSE p_author_id END;
  IF d.id IS NULL THEN
    INSERT INTO final_report_drafts(incident_id,agency_type,draft_details,status,author_id,prepared_by_user_id,revision,
      reviewed_by_user_id,reviewed_at,reviewed_revision)
    VALUES(p_incident_id,normalized_agency,p_draft_details,p_status,p_author_id,preparer,1,
      CASE WHEN p_status='ready_for_review' THEN auth.uid() END,
      CASE WHEN p_status='ready_for_review' THEN now() END,CASE WHEN p_status='ready_for_review' THEN 1 END);
  ELSE
    UPDATE final_report_drafts f SET agency_type=normalized_agency,draft_details=p_draft_details,status=p_status,
      author_id=p_author_id,prepared_by_user_id=preparer,revision=f.revision+1,updated_at=now(),published_at=NULL,published_by_user_id=NULL,
      reviewed_by_user_id=CASE WHEN p_status='ready_for_review' THEN auth.uid() END,
      reviewed_at=CASE WHEN p_status='ready_for_review' THEN now() END,
      reviewed_revision=CASE WHEN p_status='ready_for_review' THEN f.revision+1 END WHERE f.id=d.id;
  END IF;
  RETURN QUERY SELECT f.id,f.incident_id,f.agency_type,f.draft_details,f.status,f.author_id,f.updated_at,f.revision
    FROM final_report_drafts f WHERE f.incident_id=p_incident_id;
END $$;
REVOKE INSERT,UPDATE,DELETE ON public.final_report_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.delete_final_report_draft(p_incident_id uuid,p_expected_revision integer,p_actor_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE actor_role text; incident_status text; d final_report_drafts%ROWTYPE;
BEGIN
  SELECT role INTO actor_role FROM profiles WHERE id=auth.uid();
  IF actor_role IS NULL OR actor_role NOT IN('Chief','Desk Officer') THEN
    RAISE EXCEPTION 'report_role_required: A responsible station Chief or Desk Officer must manage the draft' USING ERRCODE='42501';
  END IF;
  PERFORM workflow_require_station_report_actor(p_incident_id,p_actor_id,actor_role);
  SELECT status INTO incident_status FROM incidents WHERE id=p_incident_id FOR UPDATE;
  SELECT * INTO d FROM final_report_drafts WHERE incident_id=p_incident_id FOR UPDATE;
  IF incident_status='closed' OR d.status='published' THEN
    RAISE EXCEPTION 'incident_is_locked: Published reports and their history cannot be deleted' USING ERRCODE='42501';
  END IF;
  IF d.id IS NULL OR p_expected_revision IS NULL OR d.revision<>p_expected_revision THEN
    RAISE EXCEPTION 'draft_revision_conflict: Reload the draft before deleting it' USING ERRCODE='40001';
  END IF;
  DELETE FROM final_report_drafts WHERE id=d.id;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.delete_final_report_draft(uuid,integer,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.delete_final_report_draft(uuid,integer,uuid) TO authenticated;

-- Preserve the current publication/versioning function, adding role and exact
-- review-revision guards before it writes anything. Never infer old approvals.
DO $migration$
DECLARE definition text; marker text; addition text;
BEGIN
  SELECT replace(pg_get_functiondef(oid),chr(13),'') INTO STRICT definition FROM pg_proc
    WHERE oid='public.publish_final_report(uuid,integer,uuid,uuid,text)'::regprocedure;
  marker:='  PERFORM public.workflow_require_dispatch_actor(p_incident_id, p_publisher_id);';
  IF strpos(definition,marker)=0 THEN RAISE EXCEPTION 'Inspect publication actor boundary'; END IF;
  definition:=replace(definition,marker,'  PERFORM public.workflow_require_station_report_actor(p_incident_id,p_publisher_id,''Chief'');');
  marker:='  IF v_draft.status <> ''ready_for_review'' THEN';
  IF strpos(definition,marker)=0 THEN RAISE EXCEPTION 'Inspect publication review boundary'; END IF;
  addition:=$guard$  IF v_draft.reviewed_by_user_id IS NULL OR v_draft.reviewed_at IS NULL
     OR v_draft.reviewed_revision IS DISTINCT FROM v_draft.revision
     OR v_draft.reviewed_revision IS DISTINCT FROM p_expected_revision THEN
    RAISE EXCEPTION 'desk_review_required: A Desk Officer must review this exact draft revision before Chief approval';
  END IF;
$guard$;
  definition:=replace(definition,marker,addition||marker);
  marker:='  SELECT coalesce(max(publication_version),0)+1 INTO v_publication_version';
  IF strpos(definition,marker)=0 THEN RAISE EXCEPTION 'Inspect immutable publication snapshot boundary'; END IF;
  addition:=$stamp$  UPDATE public.final_reports SET
    prepared_by_user_id=coalesce(v_draft.prepared_by_user_id,v_draft.author_id),
    reviewed_by_user_id=v_draft.reviewed_by_user_id,reviewed_at=v_draft.reviewed_at,
    approved_by_user_id=auth.uid(),approved_at=now(),
    publication_attribution=jsonb_build_object(
      'prepared_by_user_id',coalesce(v_draft.prepared_by_user_id,v_draft.author_id),
      'prepared_by_name',(SELECT display_name FROM profiles WHERE id=coalesce(v_draft.prepared_by_user_id,v_draft.author_id)),
      'reviewed_by_user_id',v_draft.reviewed_by_user_id,
      'reviewed_by_name',(SELECT display_name FROM profiles WHERE id=v_draft.reviewed_by_user_id),
      'reviewed_at',v_draft.reviewed_at,'reviewed_revision',v_draft.reviewed_revision,
      'approved_by_user_id',auth.uid(),'approved_by_name',(SELECT display_name FROM profiles WHERE id=auth.uid()),
      'approved_at',now())
    WHERE id=v_report.id RETURNING * INTO v_report;
$stamp$;
  definition:=replace(definition,marker,addition||marker);
  EXECUTE definition;
END $migration$;

CREATE OR REPLACE FUNCTION public.guard_chief_report_publication()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Published reports retain their version history' USING ERRCODE='42501'; END IF;
  PERFORM workflow_require_station_report_actor(NEW.incident_id,auth.uid(),'Chief');
  IF NOT EXISTS(SELECT 1 FROM final_report_drafts d WHERE d.incident_id=NEW.incident_id AND d.status='ready_for_review'
    AND d.reviewed_by_user_id IS NOT NULL AND d.reviewed_at IS NOT NULL AND d.reviewed_revision=d.revision) THEN
    RAISE EXCEPTION 'desk_review_required: A current Desk Officer review is required before publication' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER chief_report_publication_boundary BEFORE INSERT OR UPDATE OR DELETE ON public.final_reports
FOR EACH ROW EXECUTE FUNCTION public.guard_chief_report_publication();
REVOKE INSERT,UPDATE,DELETE ON public.final_reports FROM PUBLIC,anon,authenticated,service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
