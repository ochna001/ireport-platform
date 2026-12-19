begin;
-- Staff-only incident conversation. Residents keep their existing conversation.
create table if not exists public.incident_team_messages (
 id uuid primary key default gen_random_uuid(), incident_id uuid not null references public.incidents(id) on delete cascade,
 sender_id uuid references public.profiles(id) on delete set null,
 sender_name text not null, sender_role text not null, station_name text,
 was_lead boolean not null default false, body text not null check(length(btrim(body)) between 1 and 2000),
 client_message_id uuid not null, created_at timestamptz not null default now(),
 unique(sender_id,client_message_id)
);
create index if not exists incident_team_messages_order on public.incident_team_messages(incident_id,created_at,id);
alter table public.incident_team_messages enable row level security;
revoke all on public.incident_team_messages from anon,authenticated;
create or replace function public.team_chat_actor(p_actor_id uuid default null) returns uuid
language plpgsql stable security definer set search_path=public as $$
declare actor uuid:=auth.uid();
begin
 if auth.role()='service_role' then actor:=p_actor_id;
 elsif auth.role()<>'authenticated' or (p_actor_id is not null and p_actor_id is distinct from actor) then raise exception 'Sign in to use team chat' using errcode='42501'; end if;
 if actor is null or not exists(select 1 from profiles where id=actor and not account_disabled) then raise exception 'Account unavailable' using errcode='42501';end if;
 return actor;
end $$;
create or replace function public.can_access_incident_team_chat(p_incident_id uuid,p_actor_id uuid) returns boolean
language sql stable security definer set search_path=public as $$
 select exists(select 1 from profiles p join incidents i on i.id=p_incident_id where p.id=p_actor_id and not p.account_disabled and (
 p.role='Admin' or (p.role in('Chief','Desk Officer') and (p.station_id=i.assigned_station_id or exists(
 select 1 from incident_station_assignments a where a.incident_id=i.id and a.station_id=p.station_id and a.agency_id=p.agency_id and a.status in('accepted','assigned','in_progress','completed','released'))))
 or (p.role='Field Officer' and exists(select 1 from incident_station_assignments a where a.incident_id=i.id and a.station_id=p.station_id and a.agency_id=p.agency_id and p.id=any(a.assigned_officer_ids) and a.status in('accepted','assigned','in_progress','completed','released')))
 ));
$$;
create or replace function public.get_incident_team_messages(p_incident_id uuid,p_actor_id uuid default null)
returns setof public.incident_team_messages language plpgsql security definer set search_path=public as $$
declare actor uuid:=team_chat_actor(p_actor_id);
begin
 if not can_access_incident_team_chat(p_incident_id,actor) then raise exception 'This incident is not assigned to your team' using errcode='42501';end if;
 return query select * from (select * from incident_team_messages where incident_id=p_incident_id order by created_at desc,id desc limit 200) m order by created_at,id;
end $$;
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
 if p.role='Field Officer' and not exists(select 1 from incident_station_assignments a where a.incident_id=p_incident_id and a.station_id=p.station_id and actor=any(a.assigned_officer_ids) and a.status in('accepted','assigned','in_progress') and a.operational_released_at is null) then raise exception 'Your team has been released; chat is read only';end if;
 insert into incident_team_messages(incident_id,sender_id,sender_name,sender_role,station_name,was_lead,body,client_message_id)
 values(p_incident_id,actor,coalesce(nullif(p.display_name,''),'Staff'),p.role,(select name from agency_stations where id=p.station_id),
 exists(select 1 from incidents where id=p_incident_id and assigned_officer_id=actor),btrim(p_body),p_client_message_id)
 on conflict(sender_id,client_message_id) do nothing returning id into result;
 if result is null then select id into result from incident_team_messages where sender_id=actor and client_message_id=p_client_message_id and incident_id=p_incident_id;end if;
 if result is null then raise exception 'Message key conflict';end if;
 return result;
end $$;
revoke all on function public.team_chat_actor(uuid),public.can_access_incident_team_chat(uuid,uuid),public.get_incident_team_messages(uuid,uuid),public.send_incident_team_message(uuid,uuid,text,uuid) from public,anon;
grant execute on function public.team_chat_actor(uuid),public.can_access_incident_team_chat(uuid,uuid),public.get_incident_team_messages(uuid,uuid),public.send_incident_team_message(uuid,uuid,text,uuid) to authenticated,service_role;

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
  PERFORM public.workflow_require_primary_lead_action(p_incident_id,'progress');
  SELECT * INTO v_incident FROM public.incidents WHERE id = p_incident_id AND status <> 'closed' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Incident is not open for assistance requests'; END IF;
  SELECT * INTO v_assignment FROM public.incident_station_assignments a
    WHERE a.incident_id = p_incident_id AND v_user_id = ANY(a.assigned_officer_ids)
      AND a.status IN ('accepted', 'assigned', 'in_progress')
      AND NOT (v_user_id = ANY(a.completed_officer_ids))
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
  SELECT * INTO v_request FROM public.backup_requests WHERE incident_id=p_incident_id AND status IN ('pending','acknowledged','assigned') ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN RETURN to_jsonb(v_request); END IF;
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
commit;
