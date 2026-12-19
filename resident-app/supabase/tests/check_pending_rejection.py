"""Exercise rejection with synthetic records; always roll back every test write."""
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

conn = psycopg.connect(
    (root / 'ireport_v1/supabase/.temp/pooler-url').read_text().strip(),
    password=env['SUPABASE_DB_PASSWORD'], sslmode='require', connect_timeout=15,
)
checks = []
try:
    # Suppress external notifications from rollback-only synthetic fixtures.
    conn.execute('SET LOCAL session_replication_role=replica')
    main = conn.execute("SELECT id FROM profiles WHERE email='pin-admin@system.ireport.local'").fetchone()[0]
    resident = uuid4()
    conn.execute("INSERT INTO auth.users(id,aud,role,email) VALUES(%s,'authenticated','authenticated',%s)",
                 (resident, f'{resident}@rejection-test.invalid'))
    conn.execute("INSERT INTO profiles(id,role,status) VALUES(%s,'Resident','available')", (resident,))
    item = uuid4()
    conn.execute("""INSERT INTO incidents(id,reporter_id,reporter_name,reporter_age,
      description,latitude,longitude,location_address,agency_type,status,reference_year,reference_number)
      VALUES(%s,%s,'Rollback-only test',25,'Synthetic rejection test',14.11,122.95,
      'Synthetic location','unknown','pending',2026,%s)""", (item, resident, 100000000 + item.int % 800000000))
    stamp = conn.execute('SELECT updated_at FROM incidents WHERE id=%s', (item,)).fetchone()[0]

    def claims(actor, role='service_role'):
        conn.execute("SELECT set_config('request.jwt.claims',%s,true)",
                     (json.dumps({'sub': str(actor), 'role': role}),))

    def reject(actor=main, notes='Normal situation; no emergency response needed.', revision=stamp, **extra):
        arguments = dict(p_incident_id=item, p_status='rejected', p_expected_updated_at=revision,
                         p_actor_id=actor, p_notes=notes, **extra)
        return conn.execute('SELECT dispatch_incident_assignment(' + ','.join(
            f'{key}=>%s' for key in arguments) + ')', tuple(arguments.values())).fetchone()[0]

    def denied(call, expected):
        conn.execute('SAVEPOINT expected_failure')
        try:
            call()
        except psycopg.Error as error:
            conn.execute('ROLLBACK TO SAVEPOINT expected_failure')
            assert expected.lower() in str(error).lower(), str(error)
        else:
            raise AssertionError(f'Expected denial: {expected}')
        conn.execute('RELEASE SAVEPOINT expected_failure')
        checks.append(expected)

    claims(main)
    current = conn.execute("SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='dispatch_incident_assignment'").fetchone()[0]
    if 'rejection_reason_required' not in current:
        denied(reject, 'Unsupported incident status')
    migration = (root / 'ireport_v1/supabase/migrations/20261018220000_reject_pending_without_dispatch.sql').read_text()
    conn.execute(migration.strip()[len('BEGIN;'):-len('COMMIT;')], prepare=False)
    denied(lambda: reject(notes='  '), 'rejection_reason_required')
    denied(lambda: reject(revision='2000-01-01T00:00:00Z'), 'incident_revision_conflict')
    denied(lambda: reject(p_officer_ids=[resident]), 'rejection_assignment_conflict')
    claims(resident, 'authenticated')
    denied(lambda: reject(actor=resident), 'verified dispatcher')
    claims(main)
    conn.execute("UPDATE incidents SET status='resolved' WHERE id=%s", (item,))
    denied(reject, 'rejection_status_conflict')
    conn.execute("UPDATE incidents SET status='pending' WHERE id=%s", (item,))
    result = reject()
    assert result['success'] and result['status'] == 'rejected'
    row = conn.execute('SELECT status,agency_type,assigned_station_id,assigned_officer_id,assigned_officer_ids,assigned_resource_ids FROM incidents WHERE id=%s', (item,)).fetchone()
    assert row[0:4] == ('rejected', 'unknown', None, None) and not row[4] and not row[5]
    history = conn.execute("SELECT notes,changed_by,actor_provenance FROM incident_status_history WHERE incident_id=%s AND status='rejected'", (item,)).fetchall()
    assert history == [('Normal situation; no emergency response needed.', str(main), 'verified_workflow')]
    assert conn.execute('SELECT count(*) FROM incident_station_assignments WHERE incident_id=%s', (item,)).fetchone()[0] == 0
    checks.append('pending unknown report rejected with reason and actor, without creating an assignment')
    print(f'PASS: {len(checks)} rejection checks; all test writes rolled back.')
finally:
    conn.rollback()
    conn.close()
