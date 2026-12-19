begin;

create or replace function public.can_access_incident_team_chat(p_incident_id uuid, p_actor_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from profiles p join incidents i on i.id = p_incident_id
    where p.id = p_actor_id and not p.account_disabled and (
      p.role = 'Admin'
      or (
        p.role = 'Chief'
        and p.email = 'pin-admin@system.ireport.local'
        and auth.uid() = p.id
        and auth.jwt() -> 'app_metadata' -> 'ireport_pin_admin' = 'true'::jsonb
      )
      or (p.role in ('Chief', 'Desk Officer') and (
        p.station_id = i.assigned_station_id or exists (
          select 1 from incident_station_assignments a
          where a.incident_id = i.id and a.station_id = p.station_id and a.agency_id = p.agency_id
            and a.status in ('accepted', 'assigned', 'in_progress', 'completed', 'released')
        )
      ))
      or (p.role = 'Field Officer' and exists (
        select 1 from incident_station_assignments a
        where a.incident_id = i.id and a.station_id = p.station_id and a.agency_id = p.agency_id
          and p.id = any(a.assigned_officer_ids)
          and a.status in ('accepted', 'assigned', 'in_progress', 'completed', 'released')
      ))
    )
  );
$$;

commit;
