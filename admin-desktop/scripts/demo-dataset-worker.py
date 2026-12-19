"""Process authenticated shared-dataset requests independently of the Admin app."""

import argparse
import hashlib
import importlib.util
import json
import re
import time
from pathlib import Path

from psycopg2 import Error as DatabaseError


WORKER = 'ireport_demo_control.switch_worker'
REQUESTS = 'ireport_demo_control.switch_requests'


def load_switcher():
    spec = importlib.util.spec_from_file_location('dataset_switch', Path(__file__).with_name('demo-dataset-switch.py'))
    switcher = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(switcher)
    return switcher


def update_status(cur, key_hash, status):
    cur.execute(f'''insert into {WORKER} (singleton, key_hash, snapshot, heartbeat_at)
        values (true, %s, %s::jsonb, clock_timestamp())
        on conflict (singleton) do update set key_hash=excluded.key_hash,
          snapshot=excluded.snapshot, heartbeat_at=excluded.heartbeat_at''',
                (key_hash, json.dumps(status)))


def snapshot(cur, helper, switcher, initial_hash):
    active, _ = switcher.read_state(cur, initial_hash)
    counts = helper.state(cur)
    return {'active': active, 'canResetDemo': True,
            'counts': {key: counts[key] for key in ('incidents', 'residents', 'field_officers')}}


def claim(cur):
    cur.execute(f"""update {REQUESTS} set state='failed', error='The demo host did not pick up this request.'
        where state='queued' and created_at < now() - interval '45 seconds'""")
    # A running request left by a crashed worker has no committed switch.
    cur.execute(f"""update {REQUESTS} set state='running', stage='prepare'
        where state in ('queued','running') returning id::text, operation, expected, target""")
    return cur.fetchone()


def process_request(conn, helper, switcher, request, folder, initial_hash, key_hash):
    request_id, operation, expected, target = request

    def progress(stage):
        connection = helper.connection()
        try:
            with connection, connection.cursor() as cur:
                cur.execute(f"update {REQUESTS} set stage=%s where id=%s and state='running'", (stage, request_id))
                cur.execute(f'update {WORKER} set heartbeat_at=clock_timestamp() where singleton')
        finally:
            connection.close()

    try:
        with conn, conn.cursor() as cur:
            cur.execute('select pg_try_advisory_xact_lock(190466911, 1)')
            if not cur.fetchone()[0]:
                raise RuntimeError('A dataset switch is already in progress.')
            active, archives = switcher.read_state(cur, initial_hash)
            if active != expected:
                raise RuntimeError('The active dataset changed. Refresh Settings and try again.')
            if operation == 'reset_demo':
                switcher.reset_demo(cur, helper, folder, active, archives, [], progress)
            else:
                switcher.switch(cur, helper, folder, active, archives, target, [], progress)
            result = snapshot(cur, helper, switcher, initial_hash)
            update_status(cur, key_hash, result)
            cur.execute(f"update {REQUESTS} set state='succeeded', result=%s::jsonb where id=%s",
                        (json.dumps(result), request_id))
    except Exception as error:
        # If the connection broke, let the next worker reclaim the request.
        if conn.closed:
            raise
        message = str(error) if type(error) is RuntimeError else 'The demo host could not complete the switch. Refresh and retry.'
        with conn, conn.cursor() as cur:
            cur.execute(f"update {REQUESTS} set state='failed', error=%s where id=%s and state='running'",
                        (message, request_id))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True, type=Path)
    parser.add_argument('--key-file', required=True, type=Path)
    args = parser.parse_args()
    config = json.loads(args.config.read_text(encoding='utf-8-sig'))
    key = args.key_file.read_text(encoding='utf-8-sig').strip()
    if not re.fullmatch(r'[A-Za-z0-9_-]{43}', key):
        raise SystemExit('Invalid dataset service key.')
    key_hash = hashlib.sha256(key.encode()).digest()
    folder = Path(config['backupFolder'])
    initial_hash = config['initialHash']
    switcher = load_switcher()
    helper = switcher.load_backup_helper(folder)
    while True:
        conn = None
        try:
            conn = helper.connection()
            with conn, conn.cursor() as cur:
                cur.execute('select pg_try_advisory_lock(190466911, 2)')
                owns_worker_lock = cur.fetchone()[0]
            if not owns_worker_lock:
                conn.close()
                return
            while True:
                with conn, conn.cursor() as cur:
                    update_status(cur, key_hash, snapshot(cur, helper, switcher, initial_hash))
                    request = claim(cur)
                if request:
                    process_request(conn, helper, switcher, request, folder, initial_hash, key_hash)
                else:
                    time.sleep(4)
        except DatabaseError:
            time.sleep(5)
        finally:
            if conn is not None:
                conn.close()


if __name__ == '__main__':
    main()
