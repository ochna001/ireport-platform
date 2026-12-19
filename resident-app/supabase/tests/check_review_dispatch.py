from pathlib import Path
from uuid import uuid4
import json
import re
import psycopg

root=Path('C:/Projects')
env={}
for line in (root/'ireport-admin/.env').read_text().splitlines():
 k,s,v=line.partition('=')
 if s and not k.lstrip().startswith('#'): env[k.strip()]=v.strip().strip('"').strip("'")
conn=psycopg.connect((root/'ireport_v1/supabase/.temp/pooler-url').read_text().strip(),password=env['SUPABASE_DB_PASSWORD'],sslmode='require',connect_timeout=15)
path=root/'ireport_v1/supabase/migrations/20261018170000_review_and_dispatch.sql'
sql=path.read_text().strip()
assert sql.startswith('BEGIN;') and sql.endswith('COMMIT;')
if conn.execute("SELECT to_regclass('public.dispatch_review_settings')").fetchone()[0] is None:
 conn.execute(sql[len('BEGIN;'):-len('COMMIT;')],prepare=False)
# Exercise the current source definitions even when the migration was applied.
for statement in re.findall(r'CREATE(?: OR REPLACE)? FUNCTION public\.[\s\S]*?\$\$;',sql):
 conn.execute(statement.replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION',1),prepare=False)
initial=(root/'ireport_v1/supabase/migrations/20261017210000_station_intake_routing.sql').read_text(encoding='utf-8')
record=re.search(r'CREATE FUNCTION public\.intake_record_change[\s\S]*?\$\$;',initial).group().replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION',1)
conn.execute(record,prepare=False)
override_sql=(root/'ireport_v1/supabase/migrations/20261018180000_explicit_dispatcher_intake_override.sql').read_text(encoding='utf-8').strip()
conn.execute(override_sql[len('BEGIN;'):-len('COMMIT;')].replace('CREATE FUNCTION public.','CREATE OR REPLACE FUNCTION public.'),prepare=False)
checks=[]
try:
 conn.execute('SET LOCAL session_replication_role=replica')
 conn.execute('UPDATE agency_stations SET intake_enabled=false')
 conn.execute('UPDATE dispatch_review_settings SET general_station_id=NULL,acknowledgment_minutes=5 WHERE id')
 assert 1 < conn.execute('SELECT calculate_distance(14.0,122.0,14.01,122.0)').fetchone()[0] < 1.2
 agencies=dict(conn.execute("SELECT lower(short_name),id FROM agencies WHERE lower(short_name) IN ('bfp','pnp','mdrrmo')").fetchall())
 stations=[]
 for agency,offset in [('bfp',0),('bfp',.04),('pnp',.0001),('mdrrmo',.1)]:
  stations.append(conn.execute("INSERT INTO agency_stations(agency_id,name,latitude,longitude,intake_enabled) VALUES(%s,'[rollback-only review test]',%s,122.9553,true) RETURNING id",(agencies[agency],14.1122+offset)).fetchone()[0])
 main=conn.execute("SELECT id FROM profiles WHERE email='pin-admin@system.ireport.local' LIMIT 1").fetchone()[0]
 actors=[]
 for role,station,agency in [('Resident',None,None),('Desk Officer',stations[0],'bfp'),('Desk Officer',stations[1],'bfp'),('Desk Officer',stations[2],'pnp'),('Desk Officer',stations[3],'mdrrmo'),('Field Officer',stations[0],'bfp')]:
  actor=uuid4();actors.append(actor)
  conn.execute("INSERT INTO auth.users(id,aud,role,email) VALUES(%s,'authenticated','authenticated',%s)",(actor,str(actor)+'@review-test.invalid'))
  conn.execute("INSERT INTO profiles(id,role,station_id,agency_id,status) VALUES(%s,%s,%s,%s,'available')",(actor,role,station,agencies.get(agency)))
 conn.execute('ALTER TABLE incidents ENABLE ALWAYS TRIGGER intake_dispatch_boundary')
 conn.execute('ALTER TABLE incidents ENABLE ALWAYS TRIGGER intake_follow_field_transfer')
 conn.execute('ALTER TABLE incident_assignment_history ENABLE ALWAYS TRIGGER workflow_assignment_history_compat')
 def val(query,args=()): return conn.execute(query,args).fetchone()[0]
 def claims(actor,role='authenticated'):
  conn.execute("SELECT set_config('request.jwt.claims',%s,true)",(json.dumps({'sub':str(actor),'role':role}),))
 def deny(query,args,label):
  conn.execute('SAVEPOINT denied')
  try: conn.execute(query,args)
  except psycopg.Error: conn.execute('ROLLBACK TO SAVEPOINT denied')
  else: raise AssertionError(label+' was allowed')
  conn.execute('RELEASE SAVEPOINT denied');checks.append(label)
 serial=99010
 def incident():
  global serial
  serial+=1
  item=uuid4()
  conn.execute("INSERT INTO incidents(id,reporter_id,reporter_name,reporter_age,description,latitude,longitude,location_address,agency_type,status,reference_year,reference_number) VALUES(%s,%s,'Review test',25,'Synthetic report',14.1123,122.9553,'Synthetic test location','unknown','pending',2026,%s)",(item,actors[0],serial))
  return item
 claims(main,'service_role')
 unclear=incident()
 assert val('SELECT route_incident_intake(%s,NULL)',(unclear,))['station_id'] is None
 checks.append('unclear reports default to main dispatcher, not nearest specialist')
 val('SELECT save_dispatch_review_settings(%s,%s,3)',(main,stations[3]))
 unclear_designated=incident()
 assert val('SELECT route_incident_intake(%s,NULL)',(unclear_designated,))['station_id']==stations[3]
 checks.append('configured general review desk receives unclear reports')
 conn.execute('UPDATE agency_stations SET intake_enabled=false WHERE id=%s',(stations[3],))
 assert val('SELECT route_incident_intake(%s,NULL)',(incident(),))['station_id'] is None
 checks.append('paused general review desk falls back to main dispatcher')
 conn.execute('UPDATE agency_stations SET intake_enabled=true WHERE id=%s',(stations[3],))
 claims(actors[1])
 deny('SELECT save_dispatch_review_settings(%s,NULL,5)',(actors[1],),'station desk cannot change routing policy')
 claims(main,'service_role')
 conn.execute('SAVEPOINT main_dispatch_probe')
 stamp=val('SELECT updated_at FROM incidents WHERE id=%s',(unclear,))
 assert val("SELECT override_review_and_dispatch_incident(p_incident_id=>%s,p_status=>'assigned',p_expected_updated_at=>%s,p_actor_id=>%s,p_station_id=>%s,p_officer_ids=>%s,p_primary_officer_id=>%s,p_agency_type=>'bfp',p_intake_revision=>1,p_override_reason=>'Confirmed with station by radio')",
  (unclear,stamp,main,stations[0],[actors[5]],actors[5]))['success']
 assert val('SELECT state FROM incident_intake_routes WHERE incident_id=%s',(unclear,))=='accepted'
 conn.execute('ROLLBACK TO SAVEPOINT main_dispatch_probe')
 conn.execute('RELEASE SAVEPOINT main_dispatch_probe')
 checks.append('main dispatcher can explicitly override and dispatch in one save with a reason')
 clear=incident()
 assert val("SELECT route_incident_intake(%s,'bfp')",(clear,))['station_id']==stations[0]
 checks.append('clear report goes to closest appropriate agency desk')
 # Administrative authority cannot masquerade as the receiving station.
 deny("SELECT manage_incident_intake(%s,'accept',1,%s)",(clear,main),'main dispatcher cannot use ordinary station acknowledgment')
 deny("SELECT manage_incident_intake(%s,'decline',1,%s)",(clear,main),'main dispatcher cannot use the station return button')
 deny("SELECT manage_incident_intake(%s,'override_accept',1,%s,NULL,'   ')",(clear,main),'standalone override requires a nonblank reason')
 stamp=val('SELECT updated_at FROM incidents WHERE id=%s',(clear,))
 direct="SELECT dispatch_incident_assignment(p_incident_id=>%s,p_status=>'assigned',p_expected_updated_at=>%s,p_actor_id=>%s,p_station_id=>%s,p_officer_ids=>%s,p_primary_officer_id=>%s,p_agency_type=>'bfp')"
 dispatch_args=(clear,stamp,main,stations[0],[actors[5]],actors[5])
 deny(direct,dispatch_args,'old dispatch RPC cannot bypass acknowledgment')
 standard=direct.replace('dispatch_incident_assignment','review_and_dispatch_incident').replace("p_agency_type=>'bfp')","p_agency_type=>'bfp',p_intake_revision=>1)")
 deny(standard,dispatch_args,'ordinary combined acceptance rejects main dispatcher')
 override=standard.replace('review_and_dispatch_incident','override_review_and_dispatch_incident').replace('p_intake_revision=>1)','p_intake_revision=>1,p_override_reason=>%s)')
 deny(override,dispatch_args+('',),'combined override requires a reason')
 claims(actors[1])
 deny("SELECT manage_incident_intake(%s,'override_accept',1,%s,NULL,'Station request')",(clear,actors[1]),'station accounts cannot invoke the main-dispatcher override')
 claims(main,'service_role')
 conn.execute('SAVEPOINT explicit_override_probe')
 val("SELECT manage_incident_intake(%s,'override_accept',1,%s,NULL,'BFP confirmed by radio')",(clear,main))
 record=val('SELECT basis FROM incident_intake_routes WHERE incident_id=%s',(clear,))
 assert record['acceptance_authority']=='main_dispatcher_override' and record['accepted_by']==str(main)
 assert record['override_reason']=='BFP confirmed by radio'
 history=conn.execute('SELECT action,actor_id,notes FROM incident_intake_history WHERE incident_id=%s ORDER BY revision DESC LIMIT 1',(clear,)).fetchone()
 assert history[0]=='main_dispatcher_override_accepted' and history[1]==main and 'Main Dispatcher accepted on behalf of' in history[2]
 assert 'BFP confirmed by radio' in history[2]
 assert val("SELECT bool_or(body LIKE 'Main Dispatcher accepted on behalf of%%') FROM notifications WHERE incident_id=%s",(clear,))
 assert val('SELECT status FROM incidents WHERE id=%s',(clear,))=='pending'
 conn.execute('ROLLBACK TO SAVEPOINT explicit_override_probe');conn.execute('RELEASE SAVEPOINT explicit_override_probe')
 checks.append('standalone override preserves actor, reason, station and pending status in history and notifications')
 conn.execute('SAVEPOINT failed_override_probe')
 conn.execute('UPDATE profiles SET station_id=%s WHERE id=%s',(stations[1],actors[5]))
 deny(override,dispatch_args+('Radio confirmation',),'invalid responder rolls back combined override')
 assert val('SELECT revision FROM incident_intake_routes WHERE incident_id=%s',(clear,))==1
 assert val('SELECT count(*) FROM incident_intake_history WHERE incident_id=%s',(clear,))==1
 conn.execute('ROLLBACK TO SAVEPOINT failed_override_probe');conn.execute('RELEASE SAVEPOINT failed_override_probe')
 # Main dispatcher accepts its own queue without a station-override claim.
 own=incident()
 before=val('SELECT get_dispatch_review_queue(%s)',(main,))['total']
 val("SELECT manage_incident_intake(%s,'accept',0,%s)",(own,main))
 assert val('SELECT get_dispatch_review_queue(%s)',(main,))['total']==before-1
 own_route=val('SELECT get_incident_intake(%s,%s)',(own,main))
 assert own_route['state']=='main_dispatcher' and own_route['accepted_at']
 assert own_route['basis']['acceptance_authority']=='main_dispatcher'
 assert own_route['history'][0]['action']=='main_dispatcher_acknowledged'
 checks.append('main dispatcher can normally acknowledge its own review queue without overdue escalation')
 conn.execute("UPDATE profiles SET status='off_duty' WHERE id=%s",(actors[1],))
 assert val("SELECT route_incident_intake(%s,'bfp')",(incident(),))['station_id']==stations[1]
 conn.execute("UPDATE profiles SET status='available' WHERE id=%s",(actors[1],))
 checks.append('off-duty desk is excluded from automatic agency routing')
 conn.execute('UPDATE agency_stations SET intake_radius_km=.001 WHERE id=%s',(stations[0],))
 assert val("SELECT route_incident_intake(%s,'bfp')",(incident(),))['station_id']==stations[1]
 checks.append('configured coverage excludes closer out-of-area desk')
 conn.execute('UPDATE agency_stations SET intake_radius_km=NULL WHERE id=%s',(stations[0],))
 claims(actors[3])
 stamp=val('SELECT updated_at FROM incidents WHERE id=%s',(clear,))
 query="SELECT review_and_dispatch_incident(p_incident_id=>%s,p_status=>'assigned',p_expected_updated_at=>%s,p_actor_id=>%s,p_station_id=>%s,p_officer_ids=>%s,p_primary_officer_id=>%s,p_agency_type=>'bfp',p_intake_revision=>%s)"
 args=(clear,stamp,actors[3],stations[0],[actors[5]],actors[5],1)
 deny(query,args,'unrelated desk cannot acknowledge and dispatch')
 claims(actors[1])
 args=(clear,stamp,actors[1],stations[0],[actors[5]],actors[5],0)
 deny(query,args,'stale review revision rejected')
 args=(clear,stamp,actors[1],stations[0],[actors[5]],actors[5],1)
 conn.execute("UPDATE profiles SET station_id=%s WHERE id=%s",(stations[1],actors[5]))
 deny(query,args,'invalid responder rolls back acknowledgment and dispatch together')
 assert val('SELECT state FROM incident_intake_routes WHERE incident_id=%s',(clear,))=='awaiting_acceptance'
 assert val('SELECT revision FROM incident_intake_routes WHERE incident_id=%s',(clear,))==1
 assert val('SELECT count(*) FROM incident_intake_history WHERE incident_id=%s',(clear,))==1
 checks.append('failed dispatch leaves review ownership, revision and history unchanged')
 conn.execute("UPDATE profiles SET station_id=%s WHERE id=%s",(stations[0],actors[5]))
 assert val(query,args)['success']
 assert val('SELECT status FROM incidents WHERE id=%s',(clear,))=='assigned'
 assert val('SELECT owner_station_id FROM incident_intake_routes WHERE incident_id=%s',(clear,))==stations[0]
 assert val('SELECT count(*) FROM incident_status_history WHERE incident_id=%s AND status=\'assigned\'',(clear,))==1
 checks.append('one transaction accepts desk responsibility and assigns named responder')
 queue=val('SELECT get_dispatch_review_queue(%s)',(actors[1],))
 assert not any(x['id']==str(clear) for x in queue['items'])
 claims(actors[0])
 deny('SELECT get_dispatch_review_queue(%s)',(actors[0],),'resident cannot read dispatch review queue')
 claims(main,'service_role')
 conn.execute("UPDATE incident_intake_routes SET updated_at=now()-interval '10 minutes' WHERE incident_id=%s",(unclear_designated,))
 assert val('SELECT get_dispatch_review_queue(%s)',(main,))['overdue']>0
 claims(actors[4])
 assert any(x['id']==str(unclear_designated) and x['overdue'] for x in val('SELECT get_dispatch_review_queue(%s)',(actors[4],))['items'])
 checks.append('main dispatcher and receiving desk can see overdue reports')
 claims(main,'service_role')
 val('SELECT escalate_unacknowledged_reports()')
 first=val("SELECT count(*) FROM notifications WHERE incident_id=%s AND title='Review overdue'",(unclear_designated,))
 assert first>0
 assert val('SELECT escalate_unacknowledged_reports()')==0
 assert val("SELECT count(*) FROM notifications WHERE incident_id=%s AND title='Review overdue'",(unclear_designated,))==first
 checks.append('overdue escalation alerts main dispatcher once per review revision')
 assert not val("SELECT has_function_privilege('authenticated','escalate_unacknowledged_reports()','EXECUTE')")
 checks.append('escalation worker is not callable by resident/station sessions')
 print(json.dumps({'passed':len(checks),'checks':checks},indent=2))
finally:
 conn.rollback()
 conn.close()
