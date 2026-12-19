-- Integration checks run in a rolled-back transaction; no test messages or requests remain.
begin;
do $$
declare lead_id uuid; backup_id uuid; outsider uuid; admin_id uuid; lead_station integer; lead_agency integer;
 backup_station integer; backup_agency integer; incident uuid:=gen_random_uuid(); first_request bigint; msg uuid; denied boolean; n integer;
begin
 select id,station_id,agency_id into lead_id,lead_station,lead_agency from profiles where role='Field Officer' and station_id is not null and agency_id is not null and not account_disabled and not exists(select 1 from incident_station_assignments a where profiles.id=any(a.assigned_officer_ids) and a.status in('accepted','assigned','in_progress') and a.operational_released_at is null) order by id limit 1;
 select id,station_id,agency_id into backup_id,backup_station,backup_agency from profiles where role='Field Officer' and station_id<>lead_station and not account_disabled and not exists(select 1 from incident_station_assignments a where profiles.id=any(a.assigned_officer_ids) and a.status in('accepted','assigned','in_progress') and a.operational_released_at is null) order by id limit 1;
 select id into outsider from profiles where role='Resident' and not account_disabled limit 1;
 select id into admin_id from profiles where role='Desk Officer' and station_id=lead_station and not account_disabled limit 1;
 assert lead_id is not null and backup_id is not null and outsider is not null and admin_id is not null,'Test actors unavailable';
 insert into incidents(id,reporter_name,reporter_age,description,latitude,longitude,agency_type,status,assigned_station_id,assigned_officer_id,assigned_officer_ids,assigned_resource_ids,ai_status,report_context)
 values(incident,'DEVICE TEST - rollback only',21,'Team chat and backup integration test',14.1,122.9,'mdrrmo','in_progress',lead_station,lead_id,array[lead_id],'{}','completed','{"test_only":true}');
 insert into incident_station_assignments(incident_id,station_id,agency_id,role,status,assigned_officer_ids,arrived_officer_ids,assigned_resource_ids)
 values(incident,lead_station,lead_agency,'lead','in_progress',array[lead_id],array[lead_id],'{}');
 perform set_config('request.jwt.claims',jsonb_build_object('sub',lead_id,'role','authenticated')::text,true);
 first_request:=(request_incident_assistance(incident,'TEST',gen_random_uuid()::text,'{}')->>'id')::bigint;
 perform request_incident_assistance(incident,'TEST',gen_random_uuid()::text,'{}');
 select count(*) into n from backup_requests where incident_id=incident;assert n=1,'Backup duplicated';
 assert exists(select 1 from notifications where incident_id=incident),'Dispatcher backup notification missing';
 msg:=send_incident_team_message(incident,'00000000-0000-4000-8000-000000000001','Team test');
 assert msg=send_incident_team_message(incident,'00000000-0000-4000-8000-000000000001','Team test'),'Retry duplicated message';
 assert (select was_lead from incident_team_messages where id=msg),'Lead attribution missing';
 perform set_config('request.jwt.claims',jsonb_build_object('sub',outsider,'role','authenticated')::text,true);
 denied:=false;begin perform get_incident_team_messages(incident);exception when insufficient_privilege then denied:=true;end;assert denied,'Resident read staff chat';
 denied:=false;begin perform send_incident_team_message(incident,gen_random_uuid(),'Spoofed',lead_id);exception when insufficient_privilege then denied:=true;end;assert denied,'Actor spoof accepted';
 perform set_config('request.jwt.claims',jsonb_build_object('sub',backup_id,'role','authenticated')::text,true);
 denied:=false;begin perform get_incident_team_messages(incident);exception when insufficient_privilege then denied:=true;end;assert denied,'Unassigned backup accessed chat';
 perform set_config('request.jwt.claims','{}',true);
 insert into incident_station_assignments(incident_id,station_id,agency_id,role,status,assigned_officer_ids,arrived_officer_ids,assigned_resource_ids)
 values(incident,backup_station,backup_agency,'supporting','assigned',array[backup_id],'{}','{}');
 perform set_config('request.jwt.claims',jsonb_build_object('sub',backup_id,'role','authenticated')::text,true);
 select count(*) into n from get_incident_team_messages(incident);assert n=1,'Assigned backup cannot read team history';
 perform send_incident_team_message(incident,gen_random_uuid(),'Backup joining');
 perform set_config('request.jwt.claims',jsonb_build_object('sub',admin_id,'role','authenticated')::text,true);
 perform send_incident_team_message(incident,gen_random_uuid(),'Dispatcher received');
 update backup_requests set status='resolved' where id=first_request;
 perform set_config('request.jwt.claims',jsonb_build_object('sub',lead_id,'role','authenticated')::text,true);
 assert (request_incident_assistance(incident,'TEST',gen_random_uuid()::text,'{}')->>'id')::bigint<>first_request,'New backup request reused resolved request';
 select count(*) into n from get_incident_team_messages(incident);assert n=3,'Conversation incomplete';
 perform set_config('request.jwt.claims','{}',true);
 update incidents set status='closed' where id=incident;
 perform set_config('request.jwt.claims',jsonb_build_object('sub',lead_id,'role','authenticated')::text,true);
 denied:=false;begin perform send_incident_team_message(incident,gen_random_uuid(),'After close');exception when others then denied:=true;end;assert denied,'Closed incident allowed sending';
 raise notice 'PASS: backup queue and notifications, deduplication, renewed requests, chat membership, backup access, actor protection, lead attribution and closed chat';
end $$;
rollback;



