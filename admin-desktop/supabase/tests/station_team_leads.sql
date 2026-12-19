begin;
create temp table lead_audit_results(finding text,evidence jsonb);
do $$
declare lead_id uuid; member_id uuid; support_id uuid; st integer; ag integer; bst integer; bag integer;
 inc uuid:=gen_random_uuid(); result jsonb; denied boolean; agency_name text; old_lead uuid; report_id uuid; team_id bigint; support_team bigint; desk uuid; support_desk uuid;
begin
 select p.station_id,p.agency_id into st,ag from profiles p where p.role='Field Officer' and not p.account_disabled and p.station_id is not null and not exists(select 1 from incident_station_assignments a where p.id=any(a.assigned_officer_ids) and a.status<>'released' and a.operational_released_at is null)
 group by p.station_id,p.agency_id having count(*)>=2 order by count(*) desc limit 1;
 select id into lead_id from profiles p where p.role='Field Officer' and not p.account_disabled and p.station_id=st and not exists(select 1 from incident_station_assignments a where p.id=any(a.assigned_officer_ids) and a.status<>'released' and a.operational_released_at is null) order by id limit 1;
 select id into member_id from profiles p where p.role='Field Officer' and not p.account_disabled and p.station_id=st and p.id<>lead_id and not exists(select 1 from incident_station_assignments a where p.id=any(a.assigned_officer_ids) and a.status<>'released' and a.operational_released_at is null) order by id limit 1;
 select id,station_id,agency_id into support_id,bst,bag from profiles p where p.role='Field Officer' and not p.account_disabled and p.station_id<>st and not exists(select 1 from incident_station_assignments a where p.id=any(a.assigned_officer_ids) and a.status<>'released' and a.operational_released_at is null) order by id limit 1;
 assert lead_id is not null and member_id is not null and support_id is not null,'Free test actors missing';
 select lower(short_name) into agency_name from agencies where id=ag;
 insert into incidents(id,reporter_name,reporter_age,description,latitude,longitude,agency_type,status,assigned_station_id,assigned_officer_id,assigned_officer_ids,assigned_resource_ids,ai_status,report_context)
 values(inc,'AUDIT - rollback only',21,'Lead/member behavior audit',14.1,122.9,agency_name,'in_progress',st,lead_id,array[lead_id,member_id],'{}','completed','{"test_only":true}');
 insert into incident_station_assignments(incident_id,station_id,agency_id,role,status,assigned_officer_ids,arrived_officer_ids,assigned_resource_ids)
 values(inc,st,ag,'lead','in_progress',array[lead_id,member_id],array[lead_id],'{}'),(inc,bst,bag,'supporting','assigned',array[support_id],array[support_id],'{}');

 select id into team_id from incident_station_assignments where incident_id=inc and station_id=st;
 select id into support_team from incident_station_assignments where incident_id=inc and station_id=bst;
 assert (select lead_officer_id=lead_id from incident_station_assignments where id=team_id),'Primary lead not set';
 assert (select lead_officer_id=support_id from incident_station_assignments where id=support_team),'Supporting lead default missing';
 perform set_config('request.jwt.claims',jsonb_build_object('sub',member_id,'role','authenticated')::text,true);
 result:=get_my_field_report_permission(inc);assert not(result->>'is_lead')::boolean,'Member became lead';
 denied:=false;begin perform update_my_station_progress(inc,'responding',14.1,122.9);exception when insufficient_privilege then denied:=true;end;assert denied,'Regular member changed progress';
 perform set_config('request.jwt.claims',jsonb_build_object('sub',support_id,'role','authenticated')::text,true);
 result:=get_my_field_report_permission(inc);assert (result->>'is_lead')::boolean and not(result->>'is_incident_lead')::boolean,'Supporting lead identity incorrect';
 assert (result->>'can_submit')::boolean,'Supporting lead cannot submit';
 denied:=false;begin perform request_incident_assistance(inc,'TEST',gen_random_uuid()::text,'{}');exception when insufficient_privilege then denied:=true;end;assert denied,'Supporting lead requested incident-wide backup';
 -- The real arrival RPC must operate for a supporting lead too.
 perform update_my_station_progress(inc,'responding',14.1,122.9);
 result:=submit_responder_contribution(inc,(select lower(short_name) from agencies where id=bag),'ROLLBACK ONLY','{"narrative":"Supporting station work, synthetic rollback test"}');
 assert (result->>'team_completed')::boolean,'Supporting report did not complete documentation';
 assert (select operational_released_at is null from incident_station_assignments where id=support_team),'Submission released supporting resources';
 perform send_incident_team_message(inc,gen_random_uuid(),'ROLLBACK ONLY - documentation done but team still deployed');
 perform set_config('request.jwt.claims',jsonb_build_object('sub',lead_id,'role','authenticated')::text,true);
 result:=submit_responder_contribution(inc,agency_name,'ROLLBACK ONLY','{"narrative":"Primary station work, synthetic rollback test"}');
 report_id:=(result->'report'->>'id')::uuid;
 assert (result->>'team_completed')::boolean,'Multi-member team did not complete';
 assert (select assigned_officer_ids<@completed_officer_ids and status='completed' from incident_station_assignments where id=team_id),'Not all members covered by team report';
 assert (select status='in_progress' from incidents where id=inc),'Submission resolved incident before station release';
 assert (select operational_released_at is null from incident_station_assignments where id=team_id),'Submission released primary resources';
 result:=submit_responder_contribution(inc,agency_name,'Retry','{"narrative":"Changed retry text"}');assert (result->'report'->>'id')::uuid=report_id,'Retry created another report';
 assert (select details->>'narrative'='Primary station work, synthetic rollback test' from unit_reports where id=report_id),'Retry overwrote report';
 assert (complete_my_station_assignment(inc)->>'team_completed')::boolean,'Completion retry failed';
 -- Primary lead still coordinates backup after documentation, while deployed.
 result:=request_incident_assistance(inc,'TEST',gen_random_uuid()::text,'{}');assert result->>'status'='pending','Primary backup request failed after report';
 perform set_config('request.jwt.claims','{}',true);
 update backup_requests set status='cancelled' where incident_id=inc and status='pending';
 update incidents set assigned_officer_id=member_id where id=inc;
 assert (select lead_officer_id=member_id from incident_station_assignments where id=team_id),'Primary handover did not synchronize';
 perform set_config('request.jwt.claims',jsonb_build_object('sub',lead_id,'role','authenticated')::text,true);
 result:=get_my_field_report_permission(inc);assert not(result->>'is_lead')::boolean and (result->>'can_view_report')::boolean,'Former author lost read-only history';
 assert not(result->>'can_edit_report')::boolean,'Former author retained editing';
 perform set_config('request.jwt.claims',jsonb_build_object('sub',member_id,'role','authenticated')::text,true);
 assert not(get_my_field_report_permission(inc)->>'can_submit')::boolean,'Handover allowed a second station report';
 select id into desk from profiles where role='Desk Officer' and station_id=st and not account_disabled limit 1;
 select id into support_desk from profiles where role='Desk Officer' and station_id=bst and not account_disabled limit 1;
 assert desk is not null and support_desk is not null,'Station dispatchers missing';
 perform set_config('request.jwt.claims',jsonb_build_object('sub',desk,'role','authenticated')::text,true);
 perform release_station_operational_team(team_id,(select revision from incident_station_assignments where id=team_id),desk,'ROLLBACK test release');
 assert (select status='in_progress' from incidents where id=inc),'Incident resolved before supporting station released';
 perform set_config('request.jwt.claims',jsonb_build_object('sub',support_desk,'role','authenticated')::text,true);
 perform release_station_operational_team(support_team,(select revision from incident_station_assignments where id=support_team),support_desk,'ROLLBACK test release');
 assert (select status='resolved' from incidents where id=inc),'All-team release did not resolve incident';
 insert into lead_audit_results values('PASS',jsonb_build_object('station_leads',true,'member_denied',true,'supporting_arrival_and_report',true,'one_report_completes_team',true,'no_premature_release',true,'immutable_retry',true,'handover_history',true,'backup_scope',true,'explicit_release_resolves',true));
end $$;
select * from lead_audit_results;
rollback;
