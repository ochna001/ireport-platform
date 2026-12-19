"""Rollback-only primary lead actions; normal workflow triggers remain enabled."""
from pathlib import Path
from uuid import uuid4
import argparse
import json
import psycopg

ROOT=Path(__file__).resolve().parents[3]


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--apply-source',action='store_true');args=parser.parse_args()
    env={}
    for line in (ROOT/'ireport-admin/.env').read_text().splitlines():
        key,sep,value=line.partition('=')
        if sep and not key.lstrip().startswith('#'):env[key.strip()]=value.strip().strip('"').strip("'")
    c=psycopg.connect((ROOT/'ireport_v1/supabase/.temp/pooler-url').read_text().strip(),
        password=env['SUPABASE_DB_PASSWORD'],sslmode='require',connect_timeout=15)
    results=[]
    try:
        c.execute("SET LOCAL lock_timeout='5s'");c.execute("SET LOCAL statement_timeout='45s'")
        if args.apply_source:
            sql=(ROOT/'ireport_v1/supabase/migrations/20261025170000_primary_lead_response_actions.sql').read_text().strip()
            c.execute(sql[len('BEGIN;'):-len('COMMIT;')],prepare=False)
        c.execute('ALTER TABLE incidents DISABLE TRIGGER "Trigger AI Triage"')
        c.execute('ALTER TABLE notifications DISABLE TRIGGER notify_push_on_insert')
        assert c.execute('SHOW session_replication_role').fetchone()[0]=='origin'
        admin=c.execute("SELECT id FROM profiles WHERE email='pin-admin@system.ireport.local'").fetchone()[0]
        agency=c.execute("SELECT id FROM agencies WHERE lower(short_name)='bfp' LIMIT 1").fetchone()[0]
        stations=(-251701,-251702);people={n:uuid4() for n in ('lead','member','support','chief','desk')}
        for s in stations:c.execute("INSERT INTO agency_stations(id,agency_id,name,latitude,longitude) VALUES(%s,%s,'Rollback lead action station',14.11,122.95)",(s,agency))
        for n,p in people.items():
            role='Chief' if n=='chief' else 'Desk Officer' if n=='desk' else 'Field Officer'
            c.execute("INSERT INTO auth.users(id,aud,role,email) VALUES(%s,'authenticated','authenticated',%s)",(p,f'{p}@lead-action.invalid'))
            c.execute("INSERT INTO profiles(id,role,display_name,agency_id,station_id,status) VALUES(%s,%s,%s,%s,%s,'available')",(p,role,'Fixture '+n,agency,stations[1] if n=='support' else stations[0]))

        def value(sql,parameters=()):return c.execute(sql,parameters).fetchone()[0]
        def actor(n):
            p=admin if n=='admin' else people[n]
            value("SELECT set_config('request.jwt.claims',%s,true)",(json.dumps({'sub':str(p),'role':'authenticated'}),))
            return p
        def fixture():
            actor('admin');item=uuid4()
            c.execute("""INSERT INTO incidents(id,reporter_name,reporter_age,description,latitude,longitude,location_address,
             agency_type,status,reference_year,reference_number,assigned_station_id,assigned_officer_id,assigned_officer_ids)
             VALUES(%s,'Synthetic fixture',25,'Synthetic incident',14.11,122.95,'Synthetic location','bfp','assigned',9997,%s,%s,%s,%s)""",
             (item,10000000+item.int%80000000,stations[0],people['lead'],[people['lead'],people['member']]))
            c.execute("INSERT INTO incident_intake_routes(incident_id,state,owner_station_id,accepted_at) VALUES(%s,'accepted',%s,now())",(item,stations[0]))
            for s,ids,role in ((stations[0],[people['lead'],people['member']],'lead'),(stations[1],[people['support']],'supporting')):
                c.execute("""INSERT INTO incident_station_assignments(incident_id,station_id,agency_id,role,status,assigned_officer_ids,created_by,updated_by)
                 VALUES(%s,%s,%s,%s,'assigned',%s,%s,%s)""",(item,s,agency,role,ids,admin,admin))
            return item
        def denied(call):
            c.execute('SAVEPOINT denied')
            try:call()
            except psycopg.Error as error:
                c.execute('ROLLBACK TO SAVEPOINT denied')
                assert error.sqlstate=='42501',f'Expected permission denial, got {error.sqlstate}: {str(error).splitlines()[0]}'
            else:raise AssertionError('Unexpected mutation success')
            finally:c.execute('RELEASE SAVEPOINT denied')
        def check(name,call):
            c.execute('SAVEPOINT scenario')
            try:call()
            except Exception as e:
                c.execute('ROLLBACK TO SAVEPOINT scenario');results.append({'check':name,'passed':False,'error':str(e).splitlines()[0][:300]})
            else:c.execute('ROLLBACK TO SAVEPOINT scenario');results.append({'check':name,'passed':True})
            c.execute('RELEASE SAVEPOINT scenario')
        def permission(item,n):actor(n);return value('SELECT get_my_field_report_permission(%s)',(item,))
        def progress(item,n='lead'):actor(n);return value("SELECT update_my_station_progress(%s,'in_progress',14.11,122.95)",(item,))
        def draft(item,n='lead'):actor(n);return value("SELECT save_responder_report_draft(%s,'bfp','{\"narrative\":\"Private draft\"}','draft')",(item,))
        def submit(item):actor('lead');return value("SELECT submit_responder_contribution(%s,'BFP','Lead report','{\"narrative\":\"Synthetic response\"}')",(item,))
        def media_path(item,n='lead'):return f'field-reports/{item}/{people[n]}/{uuid4()}.jpg'
        def insert_media(path):return value("INSERT INTO storage.objects(bucket_id,name,owner) VALUES('incident-media',%s,%s) RETURNING id",(path,people['lead']))

        def accept_only():
            item=fixture();p=permission(item,'member')
            assert p['can_acknowledge'] and not any(p[k] for k in ('can_update_progress','can_edit_report','can_upload_media','can_save_draft','can_submit'))
            before=value('SELECT to_jsonb(i) FROM incidents i WHERE id=%s',(item,))
            team=value('SELECT to_jsonb(a) FROM incident_station_assignments a WHERE incident_id=%s AND station_id=%s',(item,stations[0]))
            first=value('SELECT acknowledge_my_incident_assignment(%s)',(item,));second=value('SELECT acknowledge_my_incident_assignment(%s)',(item,))
            assert first==second and first['acknowledged_at']
            assert value('SELECT to_jsonb(i) FROM incidents i WHERE id=%s',(item,))==before
            assert value('SELECT to_jsonb(a) FROM incident_station_assignments a WHERE incident_id=%s AND station_id=%s',(item,stations[0]))==team
            assert permission(item,'member')['acknowledged_at']
            c.execute('SET LOCAL ROLE authenticated')
            assert value('SELECT count(*) FROM incidents WHERE id=%s',(item,))==1
            assert value('SELECT count(*) FROM incident_assignment_history WHERE incident_id=%s',(item,))==1
            c.execute('RESET ROLE')
        check('Assigned member accepts idempotently and reads without changing progress or arrival',accept_only)

        def members_denied():
            item=fixture()
            for n in ('member','support'):
                denied(lambda:progress(item,n));denied(lambda:draft(item,n))
                actor(n);denied(lambda:value('SELECT complete_my_station_assignment(%s,NULL)',(item,)))
                denied(lambda:value("SELECT request_incident_assistance(%s,NULL,%s,'{}')",(item,f'{item}:{people[n]}:backup')))
                denied(lambda:c.execute('UPDATE incidents SET responder_latitude=14.12 WHERE id=%s',(item,)))
                denied(lambda:c.execute("UPDATE incident_station_assignments SET status='in_progress' WHERE incident_id=%s",(item,)))
                denied(lambda:value("SELECT send_incident_message(%s,%s,'Bypass','{}',NULL)",(item,uuid4())))
            assert value('SELECT count(*) FROM unit_reports WHERE incident_id=%s',(item,))==0
        check('Members and support officers cannot update progress, draft, assistance, direct rows or chat',members_denied)

        def lead_workflow():
            item=fixture();p=permission(item,'lead')
            assert all(p[k] for k in ('can_update_progress','can_edit_report','can_upload_media','can_save_draft')) and not p['can_submit']
            denied(lambda:c.execute("UPDATE incidents SET status='closed' WHERE id=%s",(item,)))
            denied(lambda:c.execute("UPDATE incidents SET status='resolved' WHERE id=%s",(item,)))
            denied(lambda:c.execute("UPDATE incidents SET description='Bypass content edit' WHERE id=%s",(item,)))
            draft(item);actor('lead');c.execute('SET LOCAL ROLE authenticated')
            insert_media(media_path(item));denied(lambda:insert_media(f'legacy/{uuid4()}.jpg'))
            c.execute('RESET ROLE');progress(item)
            assert permission(item,'lead')['can_submit']
            assert value('SELECT arrived_officer_ids FROM incident_station_assignments WHERE incident_id=%s AND station_id=%s',(item,stations[0]))==[people['lead']]
            submit(item)
            assert value('SELECT count(*) FROM responder_report_drafts WHERE incident_id=%s',(item,))==0
            c.execute('SET LOCAL ROLE authenticated');c.execute('DELETE FROM responder_report_drafts WHERE incident_id=%s AND author_id=%s',(item,people['lead']));c.execute('RESET ROLE')
            assert not permission(item,'lead')['can_edit_report']
        check('Lead edits/uploads before arrival, marks arrival, submits, and cleanup is harmless',lead_workflow)

        def media_denied():
            item=fixture();actor('member');c.execute('SET LOCAL ROLE authenticated')
            denied(lambda:insert_media(media_path(item,'member')))
            denied(lambda:insert_media(media_path(item,'lead')))
            denied(lambda:insert_media(f'incidents/{item}/{uuid4()}.jpg'))
            c.execute('RESET ROLE')
        check('Non-lead cannot bypass storage policy with own, lead or legacy object paths',media_denied)

        def stale_lead():
            item=fixture();draft(item);actor('admin')
            c.execute('UPDATE incidents SET assigned_officer_id=%s WHERE id=%s',(people['member'],item))
            p=permission(item,'lead');assert not p['is_lead'] and not p['can_edit_report']
            denied(lambda:progress(item));denied(lambda:draft(item))
            actor('lead');denied(lambda:c.execute('DELETE FROM responder_report_drafts WHERE incident_id=%s',(item,)))
            assert value('SELECT count(*) FROM responder_report_drafts WHERE incident_id=%s',(item,))==1
            c.execute('SET LOCAL ROLE authenticated');denied(lambda:insert_media(media_path(item)));c.execute('RESET ROLE')
        check('Lead handover immediately removes old lead progress, draft, deletion and media rights',stale_lead)

        def transferred():
            item=fixture();actor('admin')
            c.execute('UPDATE profiles SET station_id=%s WHERE id=%s',(stations[1],people['lead']))
            p=permission(item,'lead');assert not p['can_acknowledge'] and not p['can_update_progress']
            denied(lambda:value('SELECT acknowledge_my_incident_assignment(%s)',(item,)))
            denied(lambda:progress(item))
        check('Transferred profile cannot accept or mutate its stale assignment',transferred)

        def chief_compatible():
            item=fixture();progress(item);submit(item)
            details=json.dumps({'summary':'Synthetic final report','outcome':'Synthetic outcome'})
            chief=actor('chief');revision=c.execute("SELECT * FROM save_final_report_draft(%s,'bfp',%s,'draft',%s,0)",(item,details,chief)).fetchone()[-1]
            desk=actor('desk');revision=c.execute("SELECT * FROM save_final_report_draft(%s,'bfp',%s,'ready_for_review',%s,%s)",(item,details,desk,revision)).fetchone()[-1]
            actor('chief');published=value('SELECT publish_final_report(%s,%s,%s,%s,NULL)',(item,revision,uuid4(),chief))
            assert published['approved_by_user_id']==str(chief)
            assert value('SELECT status FROM incidents WHERE id=%s',(item,))=='closed'
            assert value('SELECT count(*) FROM incident_station_assignments WHERE incident_id=%s AND operational_released_at IS NULL',(item,))==0
        check('Lead submission still reaches Desk review and Chief publication with normal triggers',chief_compatible)
        outcome='fixture writes and staged source rolled back' if args.apply_source else 'fixture writes rolled back; applied schema unchanged'
        print(json.dumps(results,indent=2));print(f"{sum(r['passed'] for r in results)}/{len(results)} passed; {outcome}.")
    finally:c.rollback();c.close()
    return 0 if all(r['passed'] for r in results) else 1


if __name__=='__main__':raise SystemExit(main())
