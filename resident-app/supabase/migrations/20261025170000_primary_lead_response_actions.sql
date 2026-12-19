BEGIN;

-- Accept is an acknowledgement, separate from arrival and incident progress.
CREATE UNIQUE INDEX incident_assignment_ack_once ON public.incident_assignment_history(station_assignment_id,actor_id)
 WHERE action='responder_assignment_acknowledged';

CREATE OR REPLACE FUNCTION public.get_my_field_report_permission(p_incident_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE actor uuid:=auth.uid(); i incidents%ROWTYPE; a incident_station_assignments%ROWTYPE;
 member boolean:=false; lead boolean:=false; active_member boolean:=false; editable boolean:=false;
 ack timestamptz; reason text:='Sign in with your responder account.';
BEGIN
 IF actor IS NULL OR coalesce(auth.role(),'')<>'authenticated' OR NOT EXISTS(
  SELECT 1 FROM profiles WHERE id=actor AND role='Field Officer' AND NOT account_disabled) THEN
  RETURN jsonb_build_object('can_submit',false,'reason',reason,'is_lead',false,'can_save_draft',false,
   'can_update_progress',false,'can_edit_report',false,'can_upload_media',false,'can_acknowledge',false,
   'acknowledged_at',NULL,'lead_officer_id',NULL,'station_assignment_id',NULL);
 END IF;
 SELECT * INTO i FROM incidents WHERE id=p_incident_id;
 SELECT * INTO a FROM incident_station_assignments x WHERE x.incident_id=p_incident_id
  AND actor=ANY(x.assigned_officer_ids) AND x.status IN('accepted','assigned','in_progress','completed','released')
  AND EXISTS(SELECT 1 FROM profiles p WHERE p.id=actor AND p.station_id=x.station_id AND p.agency_id=x.agency_id)
  ORDER BY CASE WHEN x.role='lead' AND x.station_id=i.assigned_station_id THEN 0 ELSE 1 END,x.id LIMIT 1;
 member:=FOUND;
 lead:=coalesce(member AND i.assigned_officer_id=actor AND a.role='lead' AND a.station_id=i.assigned_station_id,false);
 active_member:=coalesce(member AND i.status NOT IN('closed','rejected','cancelled')
  AND a.status IN('accepted','assigned','in_progress') AND a.operational_released_at IS NULL,false);
 editable:=active_member AND lead AND NOT(actor=ANY(a.completed_officer_ids));
 IF member THEN
  SELECT created_at INTO ack FROM incident_assignment_history WHERE station_assignment_id=a.id AND actor_id=actor
   AND action='responder_assignment_acknowledged' ORDER BY created_at LIMIT 1;
 END IF;
 IF NOT member THEN reason:='This incident is not assigned to your current team.';
 ELSIF NOT active_member THEN reason:='This incident is available for viewing only.';
 ELSIF NOT lead THEN reason:='Only the assigned lead can make updates. You can accept and view.';
 ELSIF actor=ANY(a.completed_officer_ids) THEN reason:='Your field report has already been submitted.';
 ELSIF NOT(actor=ANY(a.arrived_officer_ids)) THEN reason:='Mark yourself as arrived before submitting.';
 ELSE reason:='You can submit the field officer report.';
 END IF;
 RETURN jsonb_build_object('can_submit',editable AND actor=ANY(a.arrived_officer_ids),'reason',reason,
  'is_lead',lead,'can_save_draft',editable,'can_update_progress',editable,'can_edit_report',editable,
  'can_upload_media',editable,'can_acknowledge',active_member,'acknowledged_at',ack,
  'lead_officer_id',CASE WHEN member THEN i.assigned_officer_id END,
  'station_assignment_id',CASE WHEN member THEN a.id END);
END $$;

CREATE FUNCTION public.acknowledge_my_incident_assignment(p_incident_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE permission jsonb; assignment_id bigint; acknowledged timestamptz;
BEGIN
 PERFORM 1 FROM incidents WHERE id=p_incident_id FOR UPDATE;
 PERFORM 1 FROM profiles WHERE id=auth.uid() FOR SHARE;
 permission:=get_my_field_report_permission(p_incident_id);
 IF NOT coalesce((permission->>'can_acknowledge')::boolean,false) THEN
  RAISE EXCEPTION 'assignment_unavailable: This account cannot accept the assignment' USING ERRCODE='42501';
 END IF;
 assignment_id:=(permission->>'station_assignment_id')::bigint;
 INSERT INTO incident_assignment_history(incident_id,station_assignment_id,action,after_state,actor_id)
 VALUES(p_incident_id,assignment_id,'responder_assignment_acknowledged',
  jsonb_build_object('acknowledged_at',now(),'station_assignment_id',assignment_id),auth.uid())
 ON CONFLICT(station_assignment_id,actor_id) WHERE action='responder_assignment_acknowledged' DO NOTHING;
 SELECT created_at INTO acknowledged FROM incident_assignment_history WHERE station_assignment_id=assignment_id
  AND actor_id=auth.uid() AND action='responder_assignment_acknowledged';
 RETURN jsonb_build_object('success',true,'acknowledged_at',acknowledged,'station_assignment_id',assignment_id);
END $$;
REVOKE ALL ON FUNCTION public.acknowledge_my_incident_assignment(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.acknowledge_my_incident_assignment(uuid) TO authenticated;

CREATE FUNCTION public.workflow_require_primary_lead_action(p_incident_id uuid,p_action text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE permission jsonb; allowed boolean;
BEGIN
 PERFORM workflow_require_lead_field_report(p_incident_id);
 permission:=get_my_field_report_permission(p_incident_id);
 allowed:=CASE p_action WHEN 'progress' THEN (permission->>'can_update_progress')::boolean
  WHEN 'report' THEN (permission->>'can_edit_report')::boolean WHEN 'media' THEN (permission->>'can_upload_media')::boolean END;
 IF NOT coalesce(allowed,false) THEN
  RAISE EXCEPTION 'primary_lead_required: Only the current active lead can make this update' USING ERRCODE='42501';
 END IF;
END $$;
REVOKE ALL ON FUNCTION public.workflow_require_primary_lead_action(uuid,text) FROM PUBLIC,anon,authenticated,service_role;

DO $migration$
DECLARE signature regprocedure; definition text; marker text;
BEGIN
 FOREACH signature IN ARRAY ARRAY['public.update_my_station_progress(uuid,text,numeric,numeric)'::regprocedure,
  'public.request_incident_assistance(uuid,text,text,jsonb)'::regprocedure,
  'public.complete_my_station_assignment(uuid,integer)'::regprocedure] LOOP
  SELECT replace(pg_get_functiondef(signature),chr(13),'') INTO definition;
  marker:='  IF v_user_id IS NULL THEN RAISE EXCEPTION ''Authentication required'' USING ERRCODE = ''42501''; END IF;';
  IF strpos(definition,marker)=0 THEN RAISE EXCEPTION 'Inspect responder action boundary: %',signature; END IF;
  definition:=replace(definition,marker,marker||CASE WHEN signature='public.complete_my_station_assignment(uuid,integer)'::regprocedure
   THEN E'\n  PERFORM public.workflow_require_lead_field_report(p_incident_id);'
   ELSE E'\n  PERFORM public.workflow_require_primary_lead_action(p_incident_id,''progress'');' END);
  EXECUTE definition;
 END LOOP;
END $migration$;

CREATE OR REPLACE FUNCTION public.guard_responder_draft_submission()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  -- A successful submit already removes its draft; repeated cleanup is safe.
  -- A current lead may remove their leftover private copy after completion.
  IF OLD.author_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'Draft belongs to another account' USING ERRCODE='42501'; END IF;
  PERFORM workflow_require_lead_field_report(OLD.incident_id);
  RETURN OLD;
 END IF;
 IF NEW.author_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'Draft author must match the authenticated lead' USING ERRCODE='42501'; END IF;
 PERFORM workflow_require_primary_lead_action(NEW.incident_id,'report');
 IF NEW.status='ready_for_review' AND NOT coalesce((get_my_field_report_permission(NEW.incident_id)->>'can_submit')::boolean,false) THEN
  RAISE EXCEPTION 'lead_report_required: Mark yourself as arrived before submitting' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER responder_draft_submission_boundary ON public.responder_report_drafts;
CREATE TRIGGER responder_draft_submission_boundary BEFORE INSERT OR UPDATE OR DELETE ON public.responder_report_drafts
 FOR EACH ROW EXECUTE FUNCTION public.guard_responder_draft_submission();
CREATE POLICY responder_drafts_current_lead_delete ON public.responder_report_drafts AS RESTRICTIVE FOR DELETE TO authenticated
 USING(coalesce((public.get_my_field_report_permission(incident_id)->>'is_lead')::boolean,false));

CREATE FUNCTION public.guard_primary_lead_incident_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=auth.uid() AND role='Field Officer') THEN
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION 'Responder accounts accept and view assigned incidents' USING ERRCODE='42501'; END IF;
 PERFORM workflow_require_lead_field_report(OLD.id);
 IF OLD.status IN('closed','rejected','cancelled') THEN RAISE EXCEPTION 'Incident is available for viewing only' USING ERRCODE='42501'; END IF;
 IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status NOT IN('in_progress','responding','resolved') THEN
  RAISE EXCEPTION 'Chief approval is required to close the incident; responders update progress only' USING ERRCODE='42501';
 END IF;
 IF NEW.status='resolved' AND OLD.status<>'resolved' AND NOT EXISTS(
  SELECT 1 FROM unit_reports WHERE incident_id=OLD.id AND responder_id=auth.uid()) THEN
  RAISE EXCEPTION 'Submit the lead field report before completing response progress' USING ERRCODE='42501';
 END IF;
 -- Generated references are NULL in a BEFORE trigger and are rebuilt by the
 -- database; the search trigger also refreshes its derived vector on progress.
 IF (to_jsonb(NEW)-ARRAY['status','first_response_at','responder_latitude','responder_longitude','resolved_at','updated_at','updated_by','search_vector','short_code','incident_reference'])
   IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','first_response_at','responder_latitude','responder_longitude','resolved_at','updated_at','updated_by','search_vector','short_code','incident_reference']) THEN
  RAISE EXCEPTION 'Lead responders update response progress; dispatchers manage the incident record' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER primary_lead_incident_write BEFORE INSERT OR UPDATE OR DELETE ON public.incidents
 FOR EACH ROW EXECUTE FUNCTION public.guard_primary_lead_incident_write();

-- Also cover legacy definer functions that mutate a team without touching the
-- incident row. Direct authenticated team writes have no permissive RLS policy.
CREATE FUNCTION public.guard_primary_lead_team_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=auth.uid() AND role='Field Officer') THEN
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION 'Responders cannot change the assigned response team' USING ERRCODE='42501'; END IF;
 PERFORM workflow_require_lead_field_report(OLD.incident_id);
 IF (to_jsonb(NEW)-ARRAY['status','arrived_officer_ids','responder_latitude','responder_longitude','revision',
   'completed_officer_ids','completed_at','operational_released_at','operational_released_by','updated_by','updated_at'])
  IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','arrived_officer_ids','responder_latitude','responder_longitude','revision',
   'completed_officer_ids','completed_at','operational_released_at','operational_released_by','updated_by','updated_at']) THEN
  RAISE EXCEPTION 'Dispatchers manage the assigned team and resources' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER primary_lead_team_write BEFORE INSERT OR UPDATE OR DELETE ON public.incident_station_assignments
 FOR EACH ROW EXECUTE FUNCTION public.guard_primary_lead_team_write();

CREATE POLICY incident_updates_primary_lead_write ON public.incident_updates AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK(NOT EXISTS(SELECT 1 FROM profiles WHERE id=auth.uid() AND role='Field Officer')
  OR coalesce((public.get_my_field_report_permission(incident_id)->>'can_edit_report')::boolean,false));
CREATE POLICY backup_primary_lead_insert ON public.backup_requests AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK(NOT EXISTS(SELECT 1 FROM profiles WHERE id=auth.uid() AND role='Field Officer')
  OR coalesce((public.get_my_field_report_permission(incident_id)->>'can_update_progress')::boolean,false));
CREATE POLICY backup_primary_lead_update ON public.backup_requests AS RESTRICTIVE FOR UPDATE TO authenticated
 USING(NOT EXISTS(SELECT 1 FROM profiles WHERE id=auth.uid() AND role='Field Officer')
  OR coalesce((public.get_my_field_report_permission(incident_id)->>'can_update_progress')::boolean,false))
 WITH CHECK(NOT EXISTS(SELECT 1 FROM profiles WHERE id=auth.uid() AND role='Field Officer')
  OR coalesce((public.get_my_field_report_permission(incident_id)->>'can_update_progress')::boolean,false));
CREATE POLICY backup_primary_lead_delete ON public.backup_requests AS RESTRICTIVE FOR DELETE TO authenticated
 USING(NOT EXISTS(SELECT 1 FROM profiles WHERE id=auth.uid() AND role='Field Officer')
  OR coalesce((public.get_my_field_report_permission(incident_id)->>'can_update_progress')::boolean,false));

-- Ordinary human chat already excludes field staff, but an old reporter account
-- later promoted to Field Officer must not become a non-lead writing bypass.
DO $migration$
DECLARE definition text; marker text:=' IF NOT incident_chat_can_access(p_incident_id,u) THEN';
BEGIN
 SELECT pg_get_functiondef('public.send_incident_message(uuid,uuid,text,text[],uuid)'::regprocedure) INTO definition;
 IF strpos(definition,marker)=0 THEN RAISE EXCEPTION 'Inspect incident-message authorization boundary'; END IF;
 definition:=replace(definition,marker,
  ' IF EXISTS(SELECT 1 FROM profiles WHERE id=u AND role=''Field Officer'') THEN
     PERFORM public.workflow_require_primary_lead_action(p_incident_id,''report'');
   END IF;'||E'\n'||marker);
 EXECUTE definition;
END $migration$;

-- Only responder uploads need a new scoped name. Resident/Admin media paths
-- retain their existing policy; published files remain readable.
CREATE FUNCTION public.field_officer_can_write_media(p_bucket text,p_name text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE parts text[]; incident_id uuid;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=auth.uid() AND role='Field Officer') THEN RETURN true; END IF;
 IF p_bucket<>'incident-media' THEN RETURN true; END IF;
 parts:=string_to_array(p_name,'/');
 IF parts[1]<>'field-reports' OR parts[3] IS DISTINCT FROM auth.uid()::text OR parts[4] IS NULL
  OR p_name~'(^|/)\.\.(/|$)' OR parts[2]!~'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN RETURN false; END IF;
 incident_id:=parts[2]::uuid;
 RETURN coalesce((get_my_field_report_permission(incident_id)->>'can_upload_media')::boolean,false);
END $$;
REVOKE ALL ON FUNCTION public.field_officer_can_write_media(text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.field_officer_can_write_media(text,text) TO authenticated;
CREATE POLICY field_officer_media_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
 WITH CHECK(public.field_officer_can_write_media(bucket_id,name));
CREATE POLICY field_officer_media_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
 USING(public.field_officer_can_write_media(bucket_id,name)) WITH CHECK(public.field_officer_can_write_media(bucket_id,name));
CREATE POLICY field_officer_media_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
 USING(public.field_officer_can_write_media(bucket_id,name));

NOTIFY pgrst,'reload schema';
COMMIT;
