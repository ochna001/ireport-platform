begin;
create temp table agency_pass_results(scenario text,checks jsonb);
do $$
declare scenario text; code text; st integer; ag integer; lead_id uuid; member_id uuid; desk uuid; chief uuid; inc uuid; team bigint; payload jsonb; report jsonb; draft_record record; revision integer; op uuid; published jsonb; denied boolean; resource integer;
begin
 foreach scenario in array array['BFP','PNP','MDRRMO_MEDICAL','MDRRMO_DISASTER'] loop
  code:=case when scenario like 'MDRRMO%' then 'mdrrmo' else lower(scenario) end;
  select s.id,s.agency_id into st,ag from agency_stations s join agencies g on g.id=s.agency_id where lower(g.short_name)=code order by s.id limit 1;
  select id into lead_id from profiles p where role='Field Officer' and station_id=st and status in ('available','on_duty') and not account_disabled and not exists(select 1 from incident_station_assignments a where a.operational_released_at is null and a.status<>'released' and p.id=any(a.assigned_officer_ids)) order by id limit 1;
  select id into member_id from profiles p where role='Field Officer' and station_id=st and status in ('available','on_duty') and id<>lead_id and not account_disabled and not exists(select 1 from incident_station_assignments a where a.operational_released_at is null and a.status<>'released' and p.id=any(a.assigned_officer_ids)) order by id limit 1;
  select id into desk from profiles where role='Desk Officer' and station_id=st and not account_disabled limit 1;
  select id into chief from profiles where role='Chief' and station_id=st and not account_disabled limit 1;
  assert lead_id is not null and desk is not null and chief is not null,'Scenario actors unavailable';
  select r.id into resource from agency_resources r where station_id=st and status='available' and not exists(select 1 from incident_station_assignments a where a.operational_released_at is null and a.status<>'released' and r.id=any(a.assigned_resource_ids)) order by r.id limit 1;
  inc:=gen_random_uuid();op:=gen_random_uuid();
  payload:=case scenario
   when 'BFP' then '{"fireLocation":"DEVICE TEST - synthetic station location","classOfFire":"Class A","areaOwnership":"Government","alarmType":"First alarm","number_of_victims":"0"}'::jsonb
   when 'PNP' then '{"narrative":"DEVICE TEST ONLY. Synthetic incident response and desk investigation for validation.","casualties_count":"0","evidence_count":"1","caseNumber":"DEVICE-TEST","suspects_data":[{"first_name":"Test","last_name":"Subject"}],"victims_data":[{"first_name":"Test","last_name":"Person"}]}'::jsonb
   when 'MDRRMO_MEDICAL' then '{"natureOfCall":"Emergency","emergencyType":"Medical","incidentLocation":"DEVICE TEST - synthetic location","narrative":"DEVICE TEST ONLY. Synthetic assessed patient and handover.","time_call":"10:00","time_dispatch":"10:05","time_scene":"10:15","facilityName":"TEST FACILITY","patients":[{"name":"TEST PATIENT","age":"25","sex":"Unknown","bp":{"t1":"120/80","t2":"118/80","t3":"116/78"},"pulse_rate":{"t1":"80"},"spo2":{"t1":"98"},"gcs_eye":"4","gcs_verbal":"5","gcs_motor":"6","gcs_total":"15"}]}'::jsonb
   else '{"report_type":"DISASTER","disaster_type":"Flooding","affected_area":"DEVICE TEST - synthetic barangay","casualties_dead":"0","casualties_injured":"2","casualties_missing":"0","casualties_count":"2","casualties_category":"1-2","families_affected":"3","individuals_affected":"10","damage_level":"Minor","narrative":"DEVICE TEST ONLY. Synthetic flood evacuation and assistance."}'::jsonb end;
  perform set_config('request.jwt.claims','{}',true);
  insert into incidents(id,reporter_name,reporter_age,description,latitude,longitude,location_address,agency_type,status,assigned_station_id,assigned_officer_id,assigned_officer_ids,assigned_resource_ids,ai_status,report_context)
  values(inc,'FULL PASS - rollback only',21,'DEVICE TEST ONLY - '||scenario,14.1,122.9,'DEVICE TEST - synthetic location',code,'assigned',st,null,'{}','{}','completed',jsonb_build_object('test_run','agency-full-pass','scenario',scenario));
  perform set_config('request.jwt.claims',jsonb_build_object('sub',desk,'role','authenticated')::text,true);
  perform dispatch_incident_assignment(p_incident_id=>inc,p_status=>'assigned',p_expected_updated_at=>(select updated_at from incidents where id=inc),p_actor_id=>desk,p_station_id=>st,p_officer_ids=>array_remove(array[lead_id,member_id],null),p_primary_officer_id=>lead_id,p_resource_ids=>case when resource is null then '{}'::integer[] else array[resource] end,p_notes=>'DEVICE TEST - manual dispatch');
  select id into team from incident_station_assignments where incident_id=inc and station_id=st;
  assert team is not null,'Dispatcher did not create station team';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',lead_id,'role','authenticated')::text,true);
  assert not(get_my_field_report_permission(inc)->>'can_submit')::boolean,'Report allowed before arrival';
  denied:=false;begin perform update_my_station_progress(inc,'responding',15.1,123.9);exception when others then denied:=true;end;assert denied,'Arrival accepted outside radius';
  perform update_my_station_progress(inc,'responding',14.1,122.9);
  assert (get_my_field_report_permission(inc)->>'can_submit')::boolean,'Report locked after arrival';
  insert into responder_report_drafts(incident_id,agency_type,author_id,draft_details,status) values(inc,code,lead_id,payload,'draft');
  assert (select draft_details=payload from responder_report_drafts where incident_id=inc),'Responder draft did not restore';
  report:=submit_responder_contribution(inc,code,'DEVICE TEST - '||scenario,payload);
  assert (report->>'team_completed')::boolean,'Team documentation incomplete';
  assert (select details=payload from unit_reports where incident_id=inc),'Field data changed during storage';
  assert not exists(select 1 from responder_report_drafts where incident_id=inc),'Submitted draft not cleaned up';
  assert (submit_responder_contribution(inc,code,'Retry',payload)->'report'->>'id')=(report->'report'->>'id'),'Submission retry duplicated report';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',desk,'role','authenticated')::text,true);
  if scenario='MDRRMO_DISASTER' and member_id is not null then update incidents set assigned_officer_id=member_id where id=inc;end if;
  perform release_station_operational_team(team,(select a.revision from incident_station_assignments a where a.id=team),desk,'DEVICE TEST release');
  select * into draft_record from save_final_report_draft(inc,code,payload,'draft',desk,0);revision:=draft_record.revision;
  assert (select draft_details=payload from final_report_drafts where incident_id=inc),'Desk draft lost field data';
  denied:=false;begin perform publish_final_report(inc,revision,op,desk,null);exception when insufficient_privilege then denied:=true;end;assert denied,'Desk published without Chief';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',chief,'role','authenticated')::text,true);
  denied:=false;begin perform publish_final_report(inc,revision,op,chief,null);exception when others then denied:=true;end;assert denied,'Chief bypassed desk review';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',desk,'role','authenticated')::text,true);
  select * into draft_record from save_final_report_draft(inc,code,payload,'ready_for_review',desk,revision);revision:=draft_record.revision;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',chief,'role','authenticated')::text,true);
  published:=publish_final_report(inc,revision,op,chief,null);
  assert published->'report_details'=payload,'Published data lost fields';
  assert (select status='closed' from incidents where id=inc),'Publication did not close incident';
  assert (select count(*)=1 from final_report_versions where incident_id=inc),'Publication history missing';
  assert (publish_final_report(inc,revision,op,chief,null)->>'id')=(published->>'id'),'Publish retry duplicated';
  assert (published->'publication_attribution'->>'reviewed_by_user_id')=desk::text and (published->'publication_attribution'->>'approved_by_user_id')=chief::text,'Attribution incorrect';
  insert into agency_pass_results values(scenario,jsonb_build_object('assignment',true,'gps_arrival',true,'responder_draft_restore',true,'submission_and_retry',true,'desk_review_gate',true,'chief_publication',true,'data_preserved',true,'version_history',true,'publication_retry',true,'resource_included',resource is not null));
 end loop;
end $$;
select * from agency_pass_results;
rollback;
