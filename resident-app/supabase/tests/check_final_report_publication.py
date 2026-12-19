"""Final-report publication/reopening regressions; every test write rolls back."""
from pathlib import Path
from uuid import uuid4
import json
import sys
import psycopg

root = Path('C:/Projects')
env = {}
for line in (root / 'ireport-admin/.env').read_text().splitlines():
    key, separator, value = line.partition('=')
    if separator and not key.lstrip().startswith('#'):
        env[key.strip()] = value.strip().strip('"').strip("'")
conn = psycopg.connect((root / 'ireport_v1/supabase/.temp/pooler-url').read_text().strip(),
    password=env['SUPABASE_DB_PASSWORD'], sslmode='require', connect_timeout=15)
results = []
try:
    conn.execute('SET LOCAL session_replication_role=replica')
    # Keep workflow boundary/history/release triggers, suppress outward notifications.
    for table, trigger in [('incidents', 'intake_dispatch_boundary'),
                           ('incidents', 'release_teams_on_terminal_incident'),
                           ('incident_assignment_history', 'workflow_assignment_history_compat')]:
        exists = conn.execute('SELECT 1 FROM pg_trigger WHERE tgrelid=%s::regclass AND tgname=%s',
                              ('public.' + table, trigger)).fetchone()
        if exists:
            conn.execute(f'ALTER TABLE {table} ENABLE ALWAYS TRIGGER {trigger}')
    main = conn.execute("SELECT id FROM profiles WHERE email='pin-admin@system.ireport.local'").fetchone()[0]
    conn.execute("SELECT set_config('request.jwt.claims',%s,true)",
                 (json.dumps({'sub': str(main), 'role': 'service_role'}),))
    agency = conn.execute("SELECT id FROM agencies WHERE lower(short_name)='bfp' LIMIT 1").fetchone()[0]
    stations = [conn.execute("INSERT INTO agency_stations(agency_id,name,latitude,longitude) VALUES(%s,'Rollback-only audit station',14.11,122.95) RETURNING id", (agency,)).fetchone()[0] for _ in range(2)]
    officers = []
    for station in stations:
        actor = uuid4()
        conn.execute("INSERT INTO auth.users(id,aud,role,email) VALUES(%s,'authenticated','authenticated',%s)", (actor, f'{actor}@action-audit.invalid'))
        conn.execute("INSERT INTO profiles(id,role,agency_id,station_id,status) VALUES(%s,'Field Officer',%s,%s,'available')", (actor, agency, station))
        officers.append(actor)

    def value(query, arguments=()):
        return conn.execute(query, arguments).fetchone()[0]

    def incident(status='pending', assigned=False, released=False):
        item = uuid4()
        conn.execute("""INSERT INTO incidents(id,reporter_name,reporter_age,description,latitude,longitude,
          location_address,agency_type,status,reference_year,reference_number,assigned_station_id,
          assigned_officer_id,assigned_officer_ids) VALUES(%s,'Audit fixture',25,'Synthetic report',14.11,122.95,
          'Synthetic location','bfp',%s,2026,%s,%s,%s,%s)""", (item, status,
          100000000 + item.int % 800000000, stations[0] if assigned else None,
          officers[0] if assigned else None, [officers[0]] if assigned else []))
        conn.execute("INSERT INTO incident_intake_routes(incident_id,state,owner_station_id,accepted_at) VALUES(%s,'accepted',%s,now())", (item, stations[0]))
        if assigned:
            conn.execute("""INSERT INTO incident_station_assignments(incident_id,station_id,agency_id,role,status,
              assigned_officer_ids,operational_released_at,created_by,updated_by)
              VALUES(%s,%s,%s,'lead',%s,%s,CASE WHEN %s THEN now() END,%s,%s)""",
              (item, stations[0], agency, 'released' if released else 'assigned', [officers[0]], released, main, main))
        return item

    def dispatch(item, status, officer_ids=None, station=None):
        return value("""SELECT dispatch_incident_assignment(p_incident_id=>%s,p_status=>%s,
          p_expected_updated_at=>%s,p_actor_id=>%s,p_agency_type=>'bfp',p_station_id=>%s,
          p_officer_ids=>%s,p_resource_ids=>'{}',p_notes=>'Synthetic audit decision')""",
          (item, status, value('SELECT updated_at FROM incidents WHERE id=%s', (item,)), main,
           station, officer_ids if officer_ids is not None else []))

    def check(name, run):
        conn.execute('SAVEPOINT audit_case')
        try:
            run()
        except Exception as error:
            results.append((name, False, str(error).splitlines()[0]))
        else:
            results.append((name, True, ''))
        conn.execute('ROLLBACK TO SAVEPOINT audit_case')
        conn.execute('RELEASE SAVEPOINT audit_case')

    def denied(call, token='terminal_incident'):
        conn.execute('SAVEPOINT denied')
        try:
            call()
        except psycopg.Error as error:
            conn.execute('ROLLBACK TO SAVEPOINT denied')
            assert token in str(error), str(error).splitlines()[0]
        else:
            raise AssertionError('Action unexpectedly succeeded')
        finally:
            conn.execute('RELEASE SAVEPOINT denied')


    if '--apply-source' in sys.argv:
        migration=(root/'ireport_v1/supabase/migrations/20261018230000_version_republished_final_reports.sql').read_text().strip()
        conn.execute(migration[len('BEGIN;'):-len('COMMIT;')],prepare=False)

    def ready(item, revision=0, summary='Synthetic incident final report'):
        return conn.execute("SELECT * FROM save_final_report_draft(%s,'bfp',%s::jsonb,'ready_for_review',%s,%s)",
            (item,json.dumps({'summary':summary,'actionsTaken':'Synthetic response','outcome':'Synthetic outcome'}),main,revision)).fetchone()[-1]

    def publication_fixture():
        item=incident('in_progress',assigned=True)
        conn.execute("INSERT INTO unit_reports(incident_id,responder_id,agency,title,details) VALUES(%s,%s,'BFP','Synthetic lead report','{}')",(item,officers[0]))
        revision=ready(item)
        return item,revision

    def publish(item,revision,operation):
        return value('SELECT publish_final_report(%s,%s,%s,%s,NULL)',(item,revision,operation,main))

    def normal_publish():
        item,revision=publication_fixture()
        report=publish(item,revision,uuid4())
        assert report['incident_id']==str(item)
        assert value('SELECT status FROM incidents WHERE id=%s',(item,))=='closed'
        assert value('SELECT status FROM final_report_drafts WHERE incident_id=%s',(item,))=='published'
        assert value('SELECT operational_released_at IS NOT NULL FROM incident_station_assignments WHERE incident_id=%s',(item,))
    check('normal final publication closes the incident and releases its team',normal_publish)

    def retry_publish():
        item,revision=publication_fixture(); operation=uuid4()
        first=publish(item,revision,operation); second=publish(item,revision,operation)
        assert first['id']==second['id']
        assert value('SELECT count(*) FROM final_reports WHERE incident_id=%s',(item,))==1
    check('publication retry is idempotent',retry_publish)

    def stale_publish():
        item,revision=publication_fixture()
        ready(item,revision,'Updated from another session')
        denied(lambda:publish(item,revision,uuid4()),'draft_revision_conflict')
        assert value('SELECT count(*) FROM final_reports WHERE incident_id=%s',(item,))==0
    check('stale publication is rejected without creating a report',stale_publish)

    def missing_lead():
        item=incident('in_progress',assigned=True); revision=ready(item)
        denied(lambda:publish(item,revision,uuid4()),'lead_report_required')
        assert value('SELECT status FROM final_report_drafts WHERE incident_id=%s',(item,))=='ready_for_review'
    check('missing lead documentation preserves the working draft',missing_lead)

    def republish_after_reopen():
        item,revision=publication_fixture()
        original_operation=uuid4()
        original=publish(item,revision,original_operation)
        assert value('SELECT reopen_incident(%s,%s,%s)',(item,main,'Synthetic reopen'))['success']
        current=value('SELECT revision FROM final_report_drafts WHERE incident_id=%s',(item,))
        revision=ready(item,current,'Updated after reopening')
        revised=publish(item,revision,uuid4())
        assert revised['report_details']['summary']=='Updated after reopening'
        snapshots=conn.execute('SELECT publication_version,report FROM final_report_versions WHERE incident_id=%s ORDER BY publication_version',(item,)).fetchall()
        assert len(snapshots)==2 and snapshots[0][0]==1 and snapshots[1][0]==2
        assert snapshots[0][1]['report_details']['summary']=='Synthetic incident final report'
        assert snapshots[1][1]['report_details']['summary']=='Updated after reopening'
        assert publish(item,1,original_operation)['report_details']['summary']=='Synthetic incident final report'
        assert value('SELECT report_details FROM final_reports WHERE incident_id=%s',(item,))['summary']=='Updated after reopening'
        assert value('SELECT count(*) FROM final_reports WHERE incident_id=%s',(item,))==1
        assert value('SELECT status FROM incidents WHERE id=%s',(item,))=='closed'
    check('reopened published incident can publish its revised report',republish_after_reopen)

    def closed_status_after_reopen():
        item,revision=publication_fixture(); publish(item,revision,uuid4())
        value('SELECT reopen_incident(%s,%s,%s)',(item,main,'Synthetic reopen'))
        # The UI offers Resolved -> Closed and skips its report modal if an old
        # final report exists. That save still goes through dispatchIncident.
        conn.execute("UPDATE incidents SET status='resolved' WHERE id=%s",(item,))
        denied(lambda:dispatch(item,'closed',[officers[0]],stations[0]),'final_report_required')
    check('direct Closed update remains forbidden; closure requires publication',closed_status_after_reopen)

    def received_notes():
        item=incident('ai_routing')
        # loadIncident leaves newStatus at ai_routing when only notes change.
        assert dispatch(item,'ai_routing')['success']
    check('notes can be saved while a report is still Received',received_notes)

    def snapshot_access():
        assert not value("SELECT has_table_privilege('authenticated','public.final_report_versions','UPDATE')")
        assert not value("SELECT has_table_privilege('service_role','public.final_report_versions','DELETE')")
        assert value("SELECT relrowsecurity FROM pg_class WHERE oid='public.final_report_versions'::regclass")
    check('published snapshots cannot be edited or deleted through app roles',snapshot_access)

    print(json.dumps([{'check':name,'passed':passed,**({'error':error} if error else {})} for name,passed,error in results],indent=2))
    print(f'{sum(passed for _,passed,_ in results)}/{len(results)} scenarios passed; all test writes rolled back.')
finally:
    conn.rollback()
    conn.close()

if any(not passed for _,passed,_ in results):
    sys.exit(1)
