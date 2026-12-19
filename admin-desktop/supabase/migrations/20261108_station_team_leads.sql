begin;
alter table public.incident_station_assignments add column if not exists lead_officer_id uuid references public.profiles(id) on delete set null;
create or replace function public.set_station_report_lead() returns trigger language plpgsql security definer set search_path=public as $$
declare primary_id uuid;
begin
 if new.role='lead' then select assigned_officer_id into primary_id from incidents where id=new.incident_id and assigned_station_id=new.station_id;end if;
 new.lead_officer_id:=case when primary_id=any(new.assigned_officer_ids) then primary_id else new.assigned_officer_ids[1] end;
 return new;
end $$;
drop trigger if exists station_report_lead on public.incident_station_assignments;
create trigger station_report_lead before insert or update of assigned_officer_ids,role,station_id on public.incident_station_assignments for each row execute function public.set_station_report_lead();
update public.incident_station_assignments a set lead_officer_id=case when a.role='lead' and i.assigned_officer_id=any(a.assigned_officer_ids) then i.assigned_officer_id else a.assigned_officer_ids[1] end from public.incidents i where i.id=a.incident_id;
create or replace function public.sync_primary_station_report_lead() returns trigger language plpgsql security definer set search_path=public as $$
begin
 update incident_station_assignments set lead_officer_id=new.assigned_officer_id where incident_id=new.id and station_id=new.assigned_station_id and role='lead' and new.assigned_officer_id=any(assigned_officer_ids) and lead_officer_id is distinct from new.assigned_officer_id;
 return new;
end $$;
drop trigger if exists sync_primary_station_report_lead on public.incidents;
create trigger sync_primary_station_report_lead after update of assigned_officer_id,assigned_station_id on public.incidents for each row execute function public.sync_primary_station_report_lead();
create or replace function public.get_my_field_report_permission(p_incident_id uuid) returns jsonb language plpgsql security definer set search_path=public as $$
declare actor uuid:=auth.uid(); i incidents%rowtype; a incident_station_assignments%rowtype;
 member boolean:=false; lead boolean:=false; primary_lead boolean:=false; active_member boolean:=false; editable boolean:=false; own_report boolean:=false; has_report boolean:=false; ack timestamptz; reason text:='Sign in with your responder account.';
begin
 if actor is null or coalesce(auth.role(),'')<>'authenticated' or not exists(select 1 from profiles where id=actor and role='Field Officer' and not account_disabled) then
 return jsonb_build_object('is_lead',false,'is_incident_lead',false,'can_submit',false,'can_save_draft',false,'can_update_progress',false,'can_edit_report',false,'can_upload_media',false,'can_acknowledge',false,'can_request_backup',false,'can_view_report',false,'reason',reason);end if;
 select * into i from incidents where id=p_incident_id;
 select * into a from incident_station_assignments x where x.incident_id=p_incident_id and actor=any(x.assigned_officer_ids) and x.status in('accepted','assigned','in_progress','completed','released') and exists(select 1 from profiles p where p.id=actor and p.station_id=x.station_id and p.agency_id=x.agency_id)
 order by case when x.role='lead' and x.station_id=i.assigned_station_id then 0 else 1 end,x.id limit 1;
 member:=found;lead:=coalesce(member and a.lead_officer_id=actor,false);
 primary_lead:=coalesce(lead and a.role='lead' and a.station_id=i.assigned_station_id and i.assigned_officer_id=actor,false);
 active_member:=coalesce(member and i.status not in('closed','rejected','cancelled','resolved') and a.status in('accepted','assigned','in_progress','completed') and a.operational_released_at is null,false);
 select exists(select 1 from unit_reports where incident_id=p_incident_id and responder_id=actor) into own_report;
 select exists(select 1 from unit_reports where station_assignment_id=a.id) into has_report;
 editable:=active_member and lead and not has_report and not(actor=any(a.completed_officer_ids));
 if member then select created_at into ack from incident_assignment_history where station_assignment_id=a.id and actor_id=actor and action='responder_assignment_acknowledged' order by created_at limit 1;end if;
 if not member then reason:='This incident is not assigned to your current team.';
 elsif not active_member then reason:='This incident is available for viewing only.';
 elsif not lead then reason:='Your station team lead records arrival and submits the team report. You can view updates and use team chat.';
 elsif has_report then reason:='Your station team report has already been submitted.';
 elsif not(actor=any(a.arrived_officer_ids)) then reason:='Mark your team as arrived before submitting.';
 else reason:='You can submit your station team report.';end if;
 return jsonb_build_object('is_lead',lead,'is_incident_lead',primary_lead,'can_submit',editable and actor=any(a.arrived_officer_ids),'can_save_draft',editable,'can_update_progress',active_member and lead and not has_report,'can_edit_report',editable,'can_upload_media',editable,'can_acknowledge',active_member,'acknowledged_at',ack,'can_request_backup',active_member and primary_lead,'can_view_report',own_report,'lead_officer_id',case when member then a.lead_officer_id end,'station_assignment_id',case when member then a.id end,'reason',reason);
end $$;
CREATE OR REPLACE FUNCTION public.update_my_station_progress(p_incident_id uuid, p_new_status text, p_latitude numeric DEFAULT NULL::numeric, p_longitude numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_incident public.incidents%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  PERFORM public.workflow_require_primary_lead_action(p_incident_id,'progress');
  IF p_new_status NOT IN ('responding', 'in_progress') THEN RAISE EXCEPTION 'Unsupported responder progress state'; END IF;
  SELECT * INTO v_incident FROM public.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND OR v_incident.status = 'closed' THEN RAISE EXCEPTION 'incident_is_locked: Incident is closed'; END IF;
  SELECT * INTO v_assignment FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND v_user_id = ANY(a.assigned_officer_ids)
      AND a.status IN ('accepted', 'assigned', 'in_progress')
      AND NOT (v_user_id = ANY(a.completed_officer_ids))
    ORDER BY CASE WHEN a.role = 'lead' THEN 0 ELSE 1 END LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident is not assigned to this responder' USING ERRCODE = '42501'; END IF;
  IF p_latitude IS NULL OR p_longitude IS NULL OR p_latitude NOT BETWEEN -90 AND 90 OR p_longitude NOT BETWEEN -180 AND 180 OR v_incident.latitude IS NULL OR v_incident.longitude IS NULL THEN
    RAISE EXCEPTION 'arrival_location_required: Confirm your location before marking arrival';
  END IF;
  IF 6371000 * 2 * asin(sqrt(least(1.0,
    power(sin(radians(p_latitude-v_incident.latitude)/2),2) +
    cos(radians(v_incident.latitude))*cos(radians(p_latitude))*power(sin(radians(p_longitude-v_incident.longitude)/2),2)))) > 20 THEN
    RAISE EXCEPTION 'arrival_too_far: Move within 20 meters before marking arrival';
  END IF;
  UPDATE public.incident_station_assignments SET status = 'in_progress',
    arrived_officer_ids = CASE WHEN v_user_id=ANY(arrived_officer_ids) THEN arrived_officer_ids ELSE array_append(arrived_officer_ids,v_user_id) END,
    responder_latitude = COALESCE(p_latitude, responder_latitude),
    responder_longitude = COALESCE(p_longitude, responder_longitude),
    revision = revision + 1, updated_by = v_user_id, updated_at = v_now
    WHERE id = v_assignment.id RETURNING * INTO v_assignment;
  IF v_assignment.role='lead' THEN
  UPDATE public.incidents SET
    status = CASE WHEN status IN ('pending', 'assigned') THEN 'in_progress' ELSE status END,
    first_response_at = COALESCE(first_response_at, v_now),
    responder_latitude = CASE WHEN v_assignment.role = 'lead' THEN COALESCE(p_latitude, responder_latitude) ELSE responder_latitude END,
    responder_longitude = CASE WHEN v_assignment.role = 'lead' THEN COALESCE(p_longitude, responder_longitude) ELSE responder_longitude END,
    updated_at = v_now, updated_by = v_user_id::text WHERE id = p_incident_id;
  END IF;
  INSERT INTO public.incident_assignment_history(incident_id, station_assignment_id, action, after_state, actor_id)
    VALUES (p_incident_id, v_assignment.id, 'responder_progress_updated', to_jsonb(v_assignment), v_user_id);
  IF v_assignment.role='lead' AND v_incident.status IN ('pending', 'assigned') THEN
    PERFORM public.workflow_record_status_history(p_incident_id, 'in_progress', 'Responder marked arrival/progress', v_user_id, v_now);
  END IF;
  RETURN jsonb_build_object('success', true, 'assignment', to_jsonb(v_assignment));
END;
$function$
;
CREATE OR REPLACE FUNCTION public.request_incident_assistance(p_incident_id uuid, p_display_code text DEFAULT NULL::text, p_request_key text DEFAULT NULL::text, p_request_details jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_assignment public.incident_station_assignments%ROWTYPE;
  v_incident public.incidents%ROWTYPE;
  v_agency_id integer;
  v_request public.backup_requests%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF NOT coalesce((public.get_my_field_report_permission(p_incident_id)->>'can_request_backup')::boolean,false) THEN RAISE EXCEPTION 'Only the primary incident lead can request backup' USING ERRCODE='42501';END IF;
  SELECT * INTO v_incident FROM public.incidents WHERE id = p_incident_id AND status <> 'closed' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident is not open for assistance requests'; END IF;
  SELECT * INTO v_assignment FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND v_user_id = ANY(a.assigned_officer_ids)
      AND a.status IN ('accepted', 'assigned', 'in_progress', 'completed')
      AND a.operational_released_at IS NULL
    ORDER BY CASE WHEN a.role = 'lead' THEN 0 ELSE 1 END LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident is not assigned to this responder' USING ERRCODE = '42501'; END IF;
  IF p_request_key IS NULL OR length(btrim(p_request_key)) < 16 THEN RAISE EXCEPTION 'A stable request key is required'; END IF;
  SELECT * INTO v_request FROM public.backup_requests WHERE request_key = p_request_key;
  IF FOUND THEN
    IF v_request.incident_id IS DISTINCT FROM p_incident_id
       OR v_request.requested_by IS DISTINCT FROM v_user_id THEN
      RAISE EXCEPTION 'request_key_conflict: Request key belongs to a different request';
    END IF;
    RETURN to_jsonb(v_request);
  END IF;
  SELECT * INTO v_request FROM backup_requests WHERE incident_id=p_incident_id AND status IN('pending','acknowledged','assigned') ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN RETURN to_jsonb(v_request);END IF;
  SELECT agency_id INTO v_agency_id FROM public.agency_stations WHERE id = v_assignment.station_id;
  INSERT INTO public.backup_requests (
    incident_id, requested_by, requested_agency_id, requested_station_id,
    target_agency_id, target_station_id, status, request_key, request_details, routing_state, created_at
  ) VALUES (
    p_incident_id, v_user_id, v_agency_id, v_assignment.station_id,
    NULL, NULL, 'pending', p_request_key, COALESCE(p_request_details, '{}'::jsonb), 'dispatcher_queue', now()
  ) RETURNING * INTO v_request;
  RETURN to_jsonb(v_request);
END;
$function$
;
create or replace function public.submit_responder_contribution(p_incident_id uuid,p_agency text,p_title text,p_details jsonb) returns jsonb language plpgsql security definer set search_path=public as $$
declare actor uuid:=auth.uid(); assignment_id bigint; a incident_station_assignments%rowtype; r unit_reports%rowtype; permission jsonb;
begin
 assignment_id:=workflow_require_lead_field_report(p_incident_id);
 select * into a from incident_station_assignments where id=assignment_id for update;
 select * into r from unit_reports where station_assignment_id=a.id order by created_at limit 1;
 if found then return jsonb_build_object('report',to_jsonb(r),'team_completed',true);end if;
 permission:=get_my_field_report_permission(p_incident_id);
 if not coalesce((permission->>'can_submit')::boolean,false) then raise exception 'team_report_unavailable: %',permission->>'reason' using errcode='42501';end if;
 if jsonb_typeof(p_details) is distinct from 'object' or p_details='{}'::jsonb then raise exception 'Report documentation cannot be empty';end if;
 if not exists(select 1 from agencies where id=a.agency_id and case lower(short_name) when 'pdrrmo' then 'mdrrmo' else lower(short_name) end=case lower(btrim(p_agency)) when 'pdrrmo' then 'mdrrmo' else lower(btrim(p_agency)) end) then raise exception 'Report agency does not match your station';end if;
 insert into unit_reports(incident_id,responder_id,agency,title,details,submission_key,station_assignment_id,submitted_at,created_at,updated_at)
 values(p_incident_id,actor,p_agency,p_title,p_details,p_incident_id::text||':'||actor::text||':'||lower(p_agency),a.id,now(),now(),now()) returning * into r;
 delete from responder_report_drafts where incident_id=p_incident_id and author_id=actor;
 update incident_station_assignments set completed_officer_ids=assigned_officer_ids,status='completed',completed_at=coalesce(completed_at,now()),revision=revision+1,updated_by=actor,updated_at=now() where id=a.id;
 insert into incident_assignment_history(incident_id,station_assignment_id,action,after_state,actor_id) values(p_incident_id,a.id,'station_team_report_submitted',to_jsonb(r),actor);
 -- Documentation completion does not release personnel or resources. Dispatch confirms release separately.
 return jsonb_build_object('report',to_jsonb(r),'team_completed',true);
end $$;
create or replace function public.complete_my_station_assignment(p_incident_id uuid,p_expected_revision integer default null) returns jsonb language plpgsql security definer set search_path=public as $$
declare assignment_id bigint; a incident_station_assignments%rowtype;
begin
 assignment_id:=workflow_require_lead_field_report(p_incident_id);
 select * into a from incident_station_assignments where id=assignment_id for update;
 if not exists(select 1 from unit_reports where station_assignment_id=a.id) then raise exception 'Submit your station team report before completing documentation';end if;
 if a.status in('completed','released') then return jsonb_build_object('success',true,'assignment',to_jsonb(a),'team_completed',true);end if;
 if p_expected_revision is not null and p_expected_revision<>a.revision then raise exception 'assignment_revision_conflict: Refresh your team';end if;
 update incident_station_assignments set completed_officer_ids=assigned_officer_ids,status='completed',completed_at=coalesce(completed_at,now()),revision=revision+1,updated_by=auth.uid(),updated_at=now() where id=a.id returning * into a;
 return jsonb_build_object('success',true,'assignment',to_jsonb(a),'team_completed',true);
end $$;
-- Repair already-submitted station reports that were waiting for non-lead members.
with repaired as (
 update incident_station_assignments a set completed_officer_ids=a.assigned_officer_ids,status='completed',completed_at=coalesce(a.completed_at,(select min(submitted_at) from unit_reports r where r.station_assignment_id=a.id),now()),revision=a.revision+1,updated_at=now()
 where a.status in('accepted','assigned','in_progress') and a.operational_released_at is null and exists(select 1 from unit_reports r where r.station_assignment_id=a.id) returning a.*)
insert into incident_assignment_history(incident_id,station_assignment_id,action,after_state,notes) select incident_id,id,'station_report_completion_reconciled',to_jsonb(repaired),'One station report completes team documentation; operational release remains separate' from repaired;
create or replace function public.send_incident_team_message(p_incident_id uuid,p_client_message_id uuid,p_body text,p_actor_id uuid default null)
returns uuid language plpgsql security definer set search_path=public as $$
declare actor uuid:=team_chat_actor(p_actor_id); p profiles%rowtype; result uuid; old_incident uuid;
begin
 if not can_access_incident_team_chat(p_incident_id,actor) then raise exception 'This incident is not assigned to your team' using errcode='42501';end if;
 select id,incident_id into result,old_incident from incident_team_messages where sender_id=actor and client_message_id=p_client_message_id;
 if found then if old_incident<>p_incident_id then raise exception 'Message key belongs to another incident';end if;return result;end if;
 if p_client_message_id is null or p_body is null or length(btrim(p_body)) not between 1 and 2000 then raise exception 'Enter a message of 1 to 2000 characters';end if;
 if not exists(select 1 from incidents where id=p_incident_id and status not in('closed','rejected','cancelled')) then raise exception 'This incident chat is read only';end if;
 select * into p from profiles where id=actor;
 if p.role='Field Officer' and not exists(select 1 from incident_station_assignments a where a.incident_id=p_incident_id and a.station_id=p.station_id and actor=any(a.assigned_officer_ids) and a.status in('accepted','assigned','in_progress','completed') and a.operational_released_at is null) then raise exception 'Your team has been released; chat is read only';end if;
 insert into incident_team_messages(incident_id,sender_id,sender_name,sender_role,station_name,was_lead,body,client_message_id)
 values(p_incident_id,actor,coalesce(nullif(p.display_name,''),'Staff'),p.role,(select name from agency_stations where id=p.station_id),
 exists(select 1 from incident_station_assignments a where a.incident_id=p_incident_id and a.lead_officer_id=actor and actor=any(a.assigned_officer_ids)),btrim(p_body),p_client_message_id)
 on conflict(sender_id,client_message_id) do nothing returning id into result;
 if result is null then select id into result from incident_team_messages where sender_id=actor and client_message_id=p_client_message_id and incident_id=p_incident_id;end if;
 if result is null then raise exception 'Message key conflict';end if;
 return result;
end $$;

CREATE OR REPLACE FUNCTION public.guard_primary_lead_incident_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM profiles WHERE id=auth.uid() AND role='Field Officer') THEN
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION 'Responder accounts accept and view assigned incidents' USING ERRCODE='42501'; END IF;
 PERFORM workflow_require_lead_field_report(OLD.id);
 IF NOT coalesce((get_my_field_report_permission(OLD.id)->>'is_incident_lead')::boolean,false) THEN RAISE EXCEPTION 'Only the primary incident lead updates incident-wide progress' USING ERRCODE='42501';END IF;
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
END $function$
;
commit;
