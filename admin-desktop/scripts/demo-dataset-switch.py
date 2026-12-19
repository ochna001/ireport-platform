"""Switch the shared iReport dataset using the verified reset/restore helper on this PC."""

import argparse
import csv
import hashlib
import importlib.util
import io
import json
import re
import sys
import uuid
import zipfile
from pathlib import Path

from psycopg2 import sql


MODES = ('demo', 'old')
CONTROL = 'ireport_demo_control.dataset_state'


def progress(stage):
    print(f'iReport-progress: {stage}', file=sys.stderr, flush=True)


def load_backup_helper(folder):
    spec = importlib.util.spec_from_file_location('ireport_backup', folder / 'demo-reset-restore.py')
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    return helper


def checksum(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_state(cur, initial_hash):
    cur.execute('select to_regclass(%s)', (CONTROL,))
    if cur.fetchone()[0] is not None:
        cur.execute(f'select active, archives from {CONTROL} where singleton')
        row = cur.fetchone()
        if row is not None:
            return row
    return 'demo', {'old': {'file': 'restore-before-demo.zip', 'sha256': initial_hash}}


def write_state(cur, active, archives):
    cur.execute('create schema if not exists ireport_demo_control')
    cur.execute('revoke all on schema ireport_demo_control from public, anon, authenticated, service_role')
    cur.execute(f'''create table if not exists {CONTROL} (
        singleton boolean primary key check (singleton),
        active text not null check (active in ('demo', 'old')),
        archives jsonb not null
    )''')
    cur.execute(f'''insert into {CONTROL} (singleton, active, archives) values (true, %s, %s::jsonb)
        on conflict (singleton) do update set active=excluded.active, archives=excluded.archives''',
                (active, json.dumps(archives)))


def validate_foreign_keys(cur, entries):
    """COPY restores with triggers off. Verify foreign keys before exposing the result."""
    tables = [f"{entry['schema']}.{entry['table']}" for entry in entries]
    cur.execute('''select con.conname, cn.nspname, c.relname, pn.nspname, p.relname,
        array(select a.attname from unnest(con.conkey) with ordinality k(num,pos)
              join pg_attribute a on a.attrelid=c.oid and a.attnum=k.num order by k.pos),
        array(select a.attname from unnest(con.confkey) with ordinality k(num,pos)
              join pg_attribute a on a.attrelid=p.oid and a.attnum=k.num order by k.pos)
        from pg_constraint con join pg_class c on c.oid=con.conrelid
        join pg_namespace cn on cn.oid=c.relnamespace join pg_class p on p.oid=con.confrelid
        join pg_namespace pn on pn.oid=p.relnamespace
        where con.contype='f' and (cn.nspname||'.'||c.relname)=any(%s)''', (tables,))
    checks = []
    for constraint, child_schema, child, parent_schema, parent, columns, references in cur.fetchall():
        present = sql.SQL(' and ').join(sql.SQL('c.{} is not null').format(sql.Identifier(col)) for col in columns)
        match = sql.SQL(' and ').join(sql.SQL('c.{} = p.{}').format(sql.Identifier(col), sql.Identifier(ref))
                                     for col, ref in zip(columns, references))
        checks.append(sql.SQL('select {} where exists (select 1 from {} c where {} '
                              'and not exists (select 1 from {} p where {}))').format(
            sql.Literal(constraint), sql.Identifier(child_schema, child), present,
            sql.Identifier(parent_schema, parent), match))
    if checks:
        cur.execute(sql.SQL(' union all ').join(checks) + sql.SQL(' limit 1'))
        broken = cur.fetchone()
        if broken:
            raise RuntimeError(f'Restore depends on missing shared records ({broken[0]}).')


def save_and_clear(cur, helper, folder, active, created, on_progress):
    cur.execute('drop table if exists pg_temp.ireport_demo_removed_users, pg_temp.ireport_resources_to_restore')
    operational = helper.catalog(cur)
    helper.lock_scope(cur, operational)
    cur.execute("select exists(select 1 from public.call_sessions where status in ('ringing','active'))")
    if cur.fetchone()[0]:
        raise RuntimeError('End active or ringing calls before changing datasets.')
    save = folder / f'{active}-{uuid.uuid4().hex}.zip'
    on_progress('backup')
    helper.SNAPSHOT = save
    helper.capture(cur, operational)
    created.append(save)
    before = helper.state(cur)
    on_progress('load')
    removed = helper.reset(cur, operational)
    helper.assert_empty(cur, before, removed)
    return operational, save


def reset_demo(cur, helper, folder, active, archives, created, on_progress=progress):
    if active != 'demo':
        raise RuntimeError('Switch to Demo dataset before resetting it.')
    _, backup = save_and_clear(cur, helper, folder, active, created, on_progress)
    on_progress('verify')
    archives['demo_before_reset'] = {'file': backup.name, 'sha256': checksum(backup)}
    write_state(cur, 'demo', archives)


def switch(cur, helper, folder, active, archives, target, created, on_progress=progress):
    if target == active:
        return
    previous = archives.get(target)
    if not previous or not re.fullmatch(r'(?:restore-before-demo|(?:old|demo)-[0-9a-f]{32})\.zip', previous['file']):
        raise RuntimeError('The saved dataset is unavailable on this PC.')
    source = folder / previous['file']
    if checksum(source) != previous['sha256']:
        raise RuntimeError('The saved dataset checksum did not match.')
    operational, save = save_and_clear(cur, helper, folder, active, created, on_progress)
    with zipfile.ZipFile(source) as archive:
        manifest = json.loads(archive.read('manifest.json'))
        helper.restore(cur, operational, archive)
        on_progress('verify')
        users = next(entry for entry in manifest['tables'] if entry['file'] == 'auth.users.csv')
        rows = csv.DictReader(io.StringIO(archive.read(users['file']).decode('utf-8')), fieldnames=users['columns'])
        ids = [row['id'] for row in rows]
        cur.execute('truncate pg_temp.ireport_demo_removed_users')
        cur.execute('insert into pg_temp.ireport_demo_removed_users select unnest(%s::uuid[])', (ids,))
        for entry in manifest['tables']:
            if (entry['schema'], entry['table']) == helper.RESOURCE:
                cur.execute('''select exists(select 1 from pg_temp.ireport_resources_to_restore s
                    left join public.agency_resources a on a.id=s.id
                    where a.id is null or (a.status,a.updated_at) is distinct from (s.status,s.updated_at))''')
                if cur.fetchone()[0]:
                    raise RuntimeError('The saved resource availability could not be restored.')
                continue
            if helper.copy_out(cur, entry, filtered=True) != archive.read(entry['file']):
                raise RuntimeError(f"Restored rows differ in {entry['schema']}.{entry['table']}.")
        validate_foreign_keys(cur, manifest['tables'])
    archives[active] = {'file': save.name, 'sha256': checksum(save)}
    write_state(cur, target, archives)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['status', 'switch', 'rehearse'])
    parser.add_argument('--backup-folder', required=True, type=Path)
    parser.add_argument('--initial-hash', required=True)
    parser.add_argument('--target', choices=MODES)
    parser.add_argument('--expected', choices=MODES)
    args = parser.parse_args()
    helper = load_backup_helper(args.backup_folder)
    created = []
    with helper.connection() as conn, conn.cursor() as cur:
        if args.action != 'status':
            cur.execute('select pg_try_advisory_xact_lock(190466911, 1)')
            if not cur.fetchone()[0]:
                raise RuntimeError('A dataset switch is already in progress.')
        active, archives = read_state(cur, args.initial_hash)
        if args.action == 'switch':
            if args.expected != active or args.target not in MODES:
                raise RuntimeError('The active dataset changed. Refresh Settings and try again.')
            switch(cur, helper, args.backup_folder, active, archives, args.target, created)
            active = args.target
        elif args.action == 'rehearse':
            other = 'old' if active == 'demo' else 'demo'
            initial = helper.state(cur)
            switch(cur, helper, args.backup_folder, active, archives, other, created)
            switched = helper.state(cur)
            switch(cur, helper, args.backup_folder, other, archives, active, created)
            if helper.state(cur) != initial:
                raise RuntimeError('Round trip changed the active dataset totals.')
            conn.rollback()
            for path in created:
                path.unlink()
            print(json.dumps({'rehearsed': True, 'initial': initial, 'other': switched}), flush=True)
            return
        result = {'active': active, 'counts': helper.state(cur)}
        conn.commit()
        print(json.dumps(result), flush=True)


if __name__ == '__main__':
    try:
        main()
    except RuntimeError as error:
        raise SystemExit(f'iReport: {error}') from None
