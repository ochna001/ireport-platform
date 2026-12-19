"""Incident-action regressions using isolated, rollback-only synthetic records."""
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
        sql = (root / 'ireport_v1/supabase/migrations/20261018223000_align_incident_action_workflows.sql').read_text().strip()
        conn.execute(sql[len('BEGIN;'):-len('COMMIT;')], prepare=False)

    def manual_flow():
        item = incident()
        assert dispatch(item, 'assigned', [officers[0]], stations[0])['success']
        assert dispatch(item, 'in_progress', [officers[0]], stations[0])['success']
        assert value('SELECT status FROM incidents WHERE id=%s', (item,)) == 'in_progress'
    check('manual assignment and start response', manual_flow)

    def return_pending():
        item = incident('assigned', assigned=True)
        assert dispatch(item, 'pending')['success']
        assert value('SELECT assigned_station_id FROM incidents WHERE id=%s', (item,)) is None
    check('return to pending after clearing the team', return_pending)

    for status in ['resolved', 'rejected']:
        def terminal_note(status=status):
            item = incident(status)
            assert dispatch(item, status)['success']
            assert value('SELECT status FROM incidents WHERE id=%s', (item,)) == status
            assert value("SELECT notes FROM incident_assignment_history WHERE incident_id=%s AND action='incident_note_added'", (item,)) == 'Synthetic audit decision'
            assert value('SELECT count(*) FROM incident_station_assignments WHERE incident_id=%s', (item,)) == 0
            denied(lambda: dispatch(item, status, [officers[0]], stations[0]), 'terminal_assignment_locked')
        check(f'{status} accepts notes without reassigning a team', terminal_note)

    def ai_approval():
        item = incident()
        resource = value("INSERT INTO agency_resources(station_id,name,type,status) VALUES(%s,'Audit vehicle','vehicle','available') RETURNING id", (stations[0],))
        conn.execute("UPDATE profiles SET status='on_duty' WHERE id=%s", (officers[0],))
        recommendation = value("INSERT INTO dispatch_recommendations(incident_id,state,expires_at) VALUES(%s,'ready',now()+interval '1 hour') RETURNING id", (item,))
        assert value('SELECT approve_dispatch_recommendation(%s,%s,%s,%s,%s,%s,%s)',
                     (recommendation, item, stations[0], [officers[0]], [resource], main, 'Synthetic approval'))['success']
        assert value("SELECT count(*) FROM incident_station_assignments WHERE incident_id=%s AND role='lead' AND status='assigned'", (item,)) == 1, 'Approval did not create the operational station team'
        assert value("SELECT count(*) FROM incident_status_history WHERE incident_id=%s AND status='assigned'", (item,)) == 1, 'Approval did not record attributed status history'
        assert value('SELECT count(*) FROM resource_reservations WHERE incident_id=%s AND resource_id=%s', (item, resource)) == 1
        assert value('SELECT status FROM agency_resources WHERE id=%s', (resource,)) == 'deployed'
    check('AI approval creates the same team/history as manual dispatch', ai_approval)

    def reopen(available):
        item = incident('resolved', assigned=True, released=True)
        conn.execute('UPDATE profiles SET status=%s WHERE id=%s', ('available' if available else 'busy', officers[0]))
        assert value('SELECT reopen_incident(%s,%s,%s)', (item, main, 'Synthetic reopen'))['success']
        if available:
            assert value('SELECT operational_released_at FROM incident_station_assignments WHERE incident_id=%s', (item,)) is None, 'Reopened team still marked operationally released'
        else:
            assert value('SELECT status FROM incidents WHERE id=%s', (item,)) == 'pending', 'No responders available: expected pending review'
            assert value('SELECT assigned_station_id FROM incidents WHERE id=%s', (item,)) is None
    check('reopen clears old operational release markers', lambda: reopen(True))
    check('reopen without available responders returns to pending', lambda: reopen(False))

    def reassign_released():
        item = incident()
        conn.execute("""INSERT INTO incident_station_assignments(incident_id,station_id,agency_id,role,status,
          assigned_officer_ids,operational_released_at,created_by,updated_by)
          VALUES(%s,%s,%s,'lead','released',%s,now(),%s,%s)""", (item, stations[0], agency, [officers[0]], main, main))
        assert dispatch(item, 'assigned', [officers[0]], stations[0])['success']
        assert value('SELECT operational_released_at FROM incident_station_assignments WHERE incident_id=%s', (item,)) is None
    check('manual redispatch clears an earlier release marker', reassign_released)

    def support_again():
        item = incident('assigned', assigned=True)
        conn.execute("""INSERT INTO incident_station_assignments(incident_id,station_id,agency_id,role,status,
          assigned_officer_ids,operational_released_at,created_by,updated_by)
          VALUES(%s,%s,%s,'supporting','released',%s,now(),%s,%s)""", (item, stations[1], agency, [officers[1]], main, main))
        request = value("INSERT INTO backup_requests(incident_id,requested_by,status) VALUES(%s,%s,'pending') RETURNING id", (item, main))
        assert value('SELECT route_backup_request(%s,%s,%s,NULL)', (request, stations[1], main))['target_station_id'] == stations[1]
        value("SELECT respond_to_backup_request(%s,'accepted',%s,%s,NULL)", (request, stations[1], main))
        value('SELECT dispatch_backup_request(%s,%s,%s,%s,%s)', (request, stations[1], [officers[1]], [], main))
        assert value('SELECT operational_released_at FROM incident_station_assignments WHERE incident_id=%s AND station_id=%s', (item, stations[1])) is None
    check('released supporting station can be routed and dispatched again', support_again)

    for status in ['resolved', 'rejected', 'closed']:
        def terminal_actions(status=status):
            item = incident(status)
            request = value("INSERT INTO backup_requests(incident_id,requested_by,target_station_id,target_agency_id,status) VALUES(%s,%s,%s,%s,'pending') RETURNING id", (item, main, stations[1], agency))
            denied(lambda: value('SELECT route_backup_request(%s,%s,%s,NULL)', (request, stations[1], main)))
            denied(lambda: value("SELECT respond_to_backup_request(%s,'accepted',%s,%s,NULL)", (request, stations[1], main)))
            conn.execute("UPDATE backup_requests SET status='acknowledged' WHERE id=%s", (request,))
            denied(lambda: value('SELECT dispatch_backup_request(%s,%s,%s,%s,%s)', (request, stations[1], [officers[1]], [], main)))
            denied(lambda: value('SELECT dispatch_joined_agency_team(%s,%s,%s,%s,%s)', (item, stations[1], [officers[1]], [], main)))
        check(f'{status} blocks new support routing, acceptance and dispatch', terminal_actions)

    print(json.dumps([{'check': name, 'passed': passed, **({'error': error} if error else {})} for name, passed, error in results], indent=2))
    print(f'{sum(passed for _, passed, _ in results)}/{len(results)} action scenarios passed; all test writes rolled back.')
    failed = any(not passed for _, passed, _ in results)
finally:
    conn.rollback()
    conn.close()
if failed:
    sys.exit(1)
