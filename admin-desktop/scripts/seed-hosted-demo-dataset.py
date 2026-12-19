"""Import the inactive dataset from the current demo host into private Supabase tables."""

import argparse
import hashlib
import importlib.util
import io
import json
import re
import zipfile
from pathlib import Path

from psycopg2 import sql


def import_backup(cursor, folder, slot, source, project):
    filename = source['file']
    if not re.fullmatch(r'(?:restore-before-demo|(?:old|demo)-[0-9a-f]{32})\.zip', filename):
        raise RuntimeError('The saved dataset filename is invalid.')
    path = folder / filename
    if hashlib.sha256(path.read_bytes()).hexdigest() != source['sha256']:
        raise RuntimeError('The saved dataset checksum did not match.')

    cursor.execute('SELECT relation, ireport_demo_control.archive_columns(relation) FROM ireport_demo_control.archive_scope()')
    current = dict(cursor.fetchall())
    with zipfile.ZipFile(path) as archive:
        manifest = json.loads(archive.read('manifest.json'))
        if manifest['project'] != project:
            raise RuntimeError('The saved dataset belongs to another Supabase project.')
        entries = {f"{entry['schema']}.{entry['table']}": entry for entry in manifest['tables']}
        if len(entries) != len(manifest['tables']) or not {'auth.users', 'public.profiles', 'public.incidents'} <= entries.keys():
            raise RuntimeError('The saved dataset manifest is incomplete.')
        if not entries.keys() <= current.keys():
            raise RuntimeError('The saved dataset contains tables outside the current switch scope.')
        for relation, entry in entries.items():
            names = entry['columns']
            if not names or len(set(names)) != len(names) or not set(names) <= set(current[relation]):
                raise RuntimeError(f'The saved columns do not match {relation}.')
            table = sql.Identifier(entry['schema'], entry['table'])
            columns = sql.SQL(', ').join(map(sql.Identifier, names))
            cursor.execute(sql.SQL('CREATE TEMP TABLE hosted_import ON COMMIT DROP AS SELECT {} FROM {} WITH NO DATA')
                           .format(columns, table))
            stream = io.StringIO(archive.read(entry['file']).decode('utf-8'), newline='')
            command = sql.SQL('COPY pg_temp.hosted_import ({}) FROM STDIN WITH (FORMAT CSV)').format(columns)
            cursor.copy_expert(command.as_string(cursor), stream)
            cursor.execute("""INSERT INTO ireport_demo_control.cloud_archives(slot, relation, columns, rows)
                SELECT %s, %s, %s, coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) FROM pg_temp.hosted_import r""",
                           (slot, relation, names))
            cursor.execute('DROP TABLE pg_temp.hosted_import')
    return len(entries)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backup-folder', required=True, type=Path)
    args = parser.parse_args()
    spec = importlib.util.spec_from_file_location('dataset_backup', args.backup_folder / 'demo-reset-restore.py')
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    connection = helper.connection()
    try:
        with connection, connection.cursor() as cursor:
            cursor.execute('SELECT pg_try_advisory_xact_lock(190466911,1),pg_try_advisory_xact_lock(190466911,3)')
            if not all(cursor.fetchone()):
                raise RuntimeError('A dataset operation is already running.')
            cursor.execute('SELECT active, archives FROM ireport_demo_control.dataset_state WHERE singleton FOR UPDATE')
            active, sources = cursor.fetchone()
            if sources.get('hosted'):
                print('The shared dataset is already hosted.')
                return
            cursor.execute("SELECT count(*) FROM ireport_demo_control.switch_requests WHERE state IN ('queued','running')")
            if cursor.fetchone()[0]:
                raise RuntimeError('The previous worker has an open request.')
            inactive = 'demo' if active == 'old' else 'old'
            count = import_backup(cursor, args.backup_folder, inactive, sources[inactive], helper.PROJECT)
            cursor.execute('UPDATE ireport_demo_control.dataset_state SET archives=%s::jsonb WHERE singleton',
                           (json.dumps({'hosted': True, 'legacy': sources}),))
            cursor.execute("""REVOKE EXECUTE ON FUNCTION public.demo_dataset_api(text,text,uuid,text,text)
                              FROM PUBLIC, anon, authenticated, service_role""")
        print(f'Imported {count} tables for {inactive}. {active} is still active.')
    finally:
        connection.close()


if __name__ == '__main__':
    main()
