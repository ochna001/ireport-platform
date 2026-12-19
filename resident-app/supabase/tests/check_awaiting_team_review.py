"""Verify station-only review with synthetic records in one rollback transaction."""
from pathlib import Path
from uuid import uuid4
import json
import psycopg

root = Path('C:/Projects')
env = {}
for line in (root / 'ireport-admin/.env').read_text().splitlines():
    key, separator, value = line.partition('=')
    if separator and not key.lstrip().startswith('#'):
        env[key.strip()] = value.strip().strip('"').strip("'")
conn = psycopg.connect((root / 'ireport_v1/supabase/.temp/pooler-url').read_text().strip(),
                      password=env['SUPABASE_DB_PASSWORD'], sslmode='require', connect_timeout=15)
checks = []
try:
    conn.execute("SET LOCAL lock_timeout='5s'")
    # No outbound notifications, AI calls or real-incident writes during tests.
    conn.execute('SET LOCAL session_replication_role=replica')
    migration = (root / 'ireport_v1/supabase/migrations/20261023020000_awaiting_team_review.sql').read_text()
    conn.execute(migration.strip()[len('BEGIN;'):-len('COMMIT;')], prepare=False)
    admin = conn.execute("SELECT id FROM profiles WHERE email='pin-admin@system.ireport.local'").fetchone()[0]
    station, agency = conn.execute('SELECT id,agency_id FROM agency_stations WHERE id=7').fetchone()
    item, officer, desk, other_desk = uuid4(), uuid4(), uuid4(), uuid4()
    conn.execute("INSERT INTO auth.users(id,aud,role,email) VALUES(%s,'authenticated','authenticated',%s)", (officer, f'{officer}@review-test.invalid'))
    conn.execute("INSERT INTO profiles(id,role,status,station_id,agency_id) VALUES(%s,'Field Officer','available',%s,%s)", (officer, station, agency))
    for actor, actor_station in [(desk, station), (other_desk, 5)]:
        conn.execute("INSERT INTO auth.users(id,aud,role,email) VALUES(%s,'authenticated','authenticated',%s)", (actor, f'{actor}@review-test.invalid'))
        actor_agency = conn.execute('SELECT agency_id FROM agency_stations WHERE id=%s', (actor_station,)).fetchone()[0]
        conn.execute("INSERT INTO profiles(id,role,status,station_id,agency_id) VALUES(%s,'Desk Officer','available',%s,%s)", (actor, actor_station, actor_agency))
    conn.execute("""INSERT INTO incidents(id,reporter_name,reporter_age,description,latitude,longitude,
        location_address,agency_type,status,assigned_station_id,reference_year,reference_number)
        VALUES(%s,'Rollback-only fixture',25,'Synthetic review test',14.11,122.95,'Synthetic location',
        'mdrrmo','assigned',%s,9999,%s)""", (item, station, 100000000 + item.int % 800000000))
    conn.execute("SELECT set_config('request.jwt.claims',%s,true)", (json.dumps({'sub': str(admin), 'role': 'service_role'}),))
    conn.execute("SELECT set_config('request.jwt.claim.role','service_role',true)")
    conn.execute("SELECT set_config('request.jwt.claim.sub',%s,true)", (str(admin),))
    def stamp():
        return conn.execute('SELECT updated_at FROM incidents WHERE id=%s', (item,)).fetchone()[0]
    def reject(notes='Review confirmed this report should not proceed.', revision=None, actor=admin):
        return conn.execute("""SELECT dispatch_incident_assignment(p_incident_id=>%s,p_status=>'rejected',
            p_expected_updated_at=>%s,p_actor_id=>%s,p_station_id=>%s,p_officer_ids=>'{}',
            p_primary_officer_id=>NULL,p_resource_ids=>'{}',p_notes=>%s)""", (item, revision or stamp(), actor, station, notes)).fetchone()[0]
    def denied(label, call, expected):
        conn.execute('SAVEPOINT expected_failure')
        try:
            call()
        except psycopg.Error as error:
            conn.execute('ROLLBACK TO SAVEPOINT expected_failure')
            assert expected.lower() in str(error).lower(), str(error)
        else:
            raise AssertionError(f'Expected denial: {label}')
        conn.execute('RELEASE SAVEPOINT expected_failure')
        checks.append(label)
    before = conn.execute('SELECT get_dispatch_review_queue(%s)', (admin,)).fetchone()[0]['total']
    conn.execute("UPDATE incidents SET assigned_officer_id=%s,assigned_officer_ids=%s WHERE id=%s", (officer,[officer],item))
    assert conn.execute('SELECT get_dispatch_review_queue(%s)', (admin,)).fetchone()[0]['total'] == before - 1
    denied('named team cannot be rejected', reject, 'rejection_assignment_conflict')
    conn.execute("UPDATE incidents SET assigned_officer_id=NULL,assigned_officer_ids='{}',assigned_resource_ids='{999999}' WHERE id=%s", (item,))
    denied('resources prevent rejection', reject, 'rejection_assignment_conflict')
    conn.execute("UPDATE incidents SET assigned_resource_ids='{}' WHERE id=%s", (item,))
    checks.append('queue includes station-only reports and excludes staffed reports')
    conn.execute("INSERT INTO incident_station_assignments(incident_id,station_id,agency_id,role,status,assigned_officer_ids) VALUES(%s,%s,%s,'lead','assigned',%s)", (item,station,agency,[officer]))
    denied('station roster prevents rejection', reject, 'rejection_assignment_conflict')
    conn.execute("UPDATE incident_station_assignments SET assigned_officer_ids='{}' WHERE incident_id=%s", (item,))
    conn.execute("INSERT INTO backup_requests(incident_id,requested_by,status) VALUES(%s,%s,'pending')", (item,admin))
    denied('active assistance prevents rejection', reject, 'rejection_assignment_conflict')
    conn.execute('DELETE FROM backup_requests WHERE incident_id=%s', (item,))
    denied('reason required', lambda: reject(notes=' '), 'rejection_reason_required')
    denied('stale revision refused', lambda: reject(revision='2000-01-01T00:00:00Z'), 'incident_revision_conflict')
    denied('field officer cannot reject', lambda: reject(actor=officer), 'verified dispatcher')
    denied('another station cannot reject', lambda: reject(actor=other_desk), 'verified dispatcher')
    conn.execute("SELECT set_config('request.jwt.claims',%s,true)", (json.dumps({'sub': str(desk), 'role': 'authenticated'}),))
    conn.execute("SELECT set_config('request.jwt.claim.role','authenticated',true)")
    conn.execute("SELECT set_config('request.jwt.claim.sub',%s,true)", (str(desk),))
    result = reject(actor=desk)
    assert result['success'] and result['status'] == 'rejected'
    assert conn.execute('SELECT assigned_station_id FROM incidents WHERE id=%s', (item,)).fetchone()[0] == station
    history = conn.execute("SELECT notes,changed_by FROM incident_status_history WHERE incident_id=%s AND status='rejected'", (item,)).fetchall()
    assert history == [('Review confirmed this report should not proceed.', str(desk))]
    checks.append('responsible desk can reject; responsibility, reason and actor remain recorded')
    print(f'PASS: {len(checks)} awaiting-team workflow checks; all writes rolled back.')
finally:
    conn.rollback()
    conn.close()
