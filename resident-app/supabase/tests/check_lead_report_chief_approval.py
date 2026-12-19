"""Rollback-only enforcement checks. --apply-source also rolls back the migration.

Run after reviewing the source migration; the default checks an already migrated DB.
No notifications/providers are called, and the outer transaction always rolls back.
"""
from pathlib import Path
from uuid import uuid4
import argparse
import json

import psycopg

ROOT = Path(__file__).resolve().parents[3]
MIGRATION = ROOT / "ireport_v1/supabase/migrations/20261025150000_lead_reports_and_chief_approval.sql"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply-source", action="store_true")
    args = parser.parse_args()
    env = {}
    for raw in (ROOT / "ireport-admin/.env").read_text().splitlines():
        key, sep, value = raw.partition("=")
        if sep and not key.lstrip().startswith("#"):
            env[key.strip()] = value.strip().strip('"').strip("'")
    conn = psycopg.connect((ROOT / "ireport_v1/supabase/.temp/pooler-url").read_text().strip(),
        password=env["SUPABASE_DB_PASSWORD"], sslmode="require", connect_timeout=15)
    results = []
    try:
        conn.execute("SET LOCAL lock_timeout='5s'")
        conn.execute("SET LOCAL statement_timeout='45s'")
        if args.apply_source:
            source = MIGRATION.read_text().strip()
            assert source.startswith("BEGIN;") and source.endswith("COMMIT;")
            conn.execute(source[len("BEGIN;"):-len("COMMIT;")], prepare=False)
        # Exercise all normal workflow triggers. Suppress only external delivery;
        # transactional notification/history rows still run and later roll back.
        conn.execute('ALTER TABLE public.incidents DISABLE TRIGGER "Trigger AI Triage"')
        conn.execute('ALTER TABLE public.notifications DISABLE TRIGGER notify_push_on_insert')
        assert conn.execute("SHOW session_replication_role").fetchone()[0] == "origin"
        main_admin = conn.execute("SELECT id FROM profiles WHERE email='pin-admin@system.ireport.local'").fetchone()[0]
        agency = conn.execute("SELECT id FROM agencies WHERE lower(short_name)='bfp' LIMIT 1").fetchone()[0]
        stations = (-251501, -251502)
        assert not conn.execute("SELECT 1 FROM agency_stations WHERE id=ANY(%s)", (list(stations),)).fetchone()
        for station in stations:
            conn.execute("INSERT INTO agency_stations(id,agency_id,name,latitude,longitude) VALUES(%s,%s,'Rollback-only approval fixture',14.11,122.95)", (station,agency))
        people = {name: uuid4() for name in ("lead", "member", "support", "desk", "chief", "other_chief")}
        for name, person in people.items():
            role = "Chief" if "chief" in name else "Desk Officer" if name == "desk" else "Field Officer"
            station = stations[1] if name in {"support", "other_chief"} else stations[0]
            conn.execute("INSERT INTO auth.users(id,aud,role,email) VALUES(%s,'authenticated','authenticated',%s)", (person,f'{person}@approval-fixture.invalid'))
            conn.execute("INSERT INTO profiles(id,role,display_name,agency_id,station_id,status) VALUES(%s,%s,%s,%s,%s,'available')", (person,role,f'Fixture {name}',agency,station))

        def actor(name, jwt_role="authenticated"):
            person = main_admin if name == "admin" else people[name]
            conn.execute("SELECT set_config('request.jwt.claims',%s,true)", (json.dumps({"sub":str(person),"role":jwt_role}),))
            return person

        def value(sql, params=()):
            return conn.execute(sql,params).fetchone()[0]

        def fixture(arrived=True):
            actor("admin")
            item = uuid4()
            conn.execute("""INSERT INTO incidents(id,reporter_name,reporter_age,description,latitude,longitude,
              location_address,agency_type,status,reference_year,reference_number,assigned_station_id,assigned_officer_id,assigned_officer_ids)
              VALUES(%s,'Synthetic fixture',25,'Synthetic incident',14.11,122.95,'Synthetic location','bfp','in_progress',9998,%s,%s,%s,%s)""",
              (item,10000000+item.int%80000000,stations[0],people['lead'],[people['lead'],people['member']]))
            conn.execute("INSERT INTO incident_intake_routes(incident_id,state,owner_station_id,accepted_at) VALUES(%s,'accepted',%s,now())", (item,stations[0]))
            for station, members, role in ((stations[0],[people['lead'],people['member']],'lead'),(stations[1],[people['support']],'supporting')):
                conn.execute("""INSERT INTO incident_station_assignments(incident_id,station_id,agency_id,role,status,
                  assigned_officer_ids,arrived_officer_ids,created_by,updated_by)
                  VALUES(%s,%s,%s,%s,'in_progress',%s,%s,%s,%s)""",
                  (item,station,agency,role,members,members if arrived else [],main_admin,main_admin))
            return item

        def denied(call, token=None):
            conn.execute("SAVEPOINT denied")
            try:
                call()
            except psycopg.Error as error:
                conn.execute("ROLLBACK TO SAVEPOINT denied")
                assert token is None or token in str(error), str(error).splitlines()[0]
            else:
                raise AssertionError("Action unexpectedly succeeded")
            finally:
                conn.execute("RELEASE SAVEPOINT denied")

        def check(name, run):
            conn.execute("SAVEPOINT scenario")
            try:
                run()
            except Exception as error:
                conn.execute("ROLLBACK TO SAVEPOINT scenario")
                results.append({"check":name,"passed":False,"error_type":type(error).__name__,"error":str(error).splitlines()[0][:350]})
            else:
                conn.execute("ROLLBACK TO SAVEPOINT scenario")
                results.append({"check":name,"passed":True})
            conn.execute("RELEASE SAVEPOINT scenario")

        def submit(item, name="lead", agency_code="BFP"):
            actor(name)
            return value("SELECT submit_responder_contribution(%s,%s,'Synthetic lead report','{\"narrative\":\"Synthetic response\"}')", (item,agency_code))

        details = {"summary":"Synthetic final report","actionsTaken":"Synthetic response","outcome":"Synthetic outcome"}

        def save(item, who, status="draft", revision=0, body=None):
            person=actor(who)
            return conn.execute("SELECT * FROM save_final_report_draft(%s,'bfp',%s::jsonb,%s,%s,%s)", (item,json.dumps(details if body is None else body),status,person,revision)).fetchone()[-1]

        def reviewed():
            item=fixture(); submit(item)
            revision=save(item,"chief")
            revision=save(item,"desk","ready_for_review",revision)
            return item,revision

        def publish(item, revision, who="chief", operation=None, passed_actor=None):
            person=actor(who)
            return value("SELECT publish_final_report(%s,%s,%s,%s,NULL)", (item,revision,operation or uuid4(),passed_actor or person))

        def member_draft():
            item=fixture(); actor("member")
            assert value("SELECT save_responder_report_draft(%s,'bfp','{\"narrative\":\"Private draft\"}','draft')",(item,))==1
            denied(lambda:value("SELECT save_responder_report_draft(%s,'bfp','{\"narrative\":\"Draft\"}','ready_for_review')",(item,)),"lead_report_required")
            denied(lambda:submit(item,"member"),"lead_report_required")
            denied(lambda:submit(item,"support"),"lead_report_required")
        check("Members keep private drafts but cannot submit or request final field review",member_draft)

        def arrival_and_agency():
            item=fixture(False); actor("lead")
            permission=value("SELECT get_my_field_report_permission(%s)",(item,))
            assert permission['is_lead'] and not permission['can_submit']
            denied(lambda:submit(item),"arrival_required")
            conn.execute("UPDATE incident_station_assignments SET arrived_officer_ids=assigned_officer_ids WHERE incident_id=%s",(item,))
            denied(lambda:submit(item,agency_code="PNP"),"report_agency_mismatch")
            assert submit(item)['report']['responder_id']==str(people['lead'])
        check("Current lead still requires individual arrival and matching agency",arrival_and_agency)

        def stale_lead():
            item=fixture(); first=submit(item)
            assert submit(item)['report']['id']==first['report']['id']
            actor("admin")
            conn.execute("UPDATE incidents SET assigned_officer_id=%s WHERE id=%s",(people['member'],item))
            denied(lambda:submit(item,"lead"),"lead_report_required")
            assert value("SELECT details FROM unit_reports WHERE incident_id=%s AND responder_id=%s",(item,people['lead']))=={'narrative':'Synthetic response'}
        check("Old lead retries cannot mutate completion after lead changes",stale_lead)

        def current_profile():
            item=fixture(); actor("lead")
            conn.execute("UPDATE profiles SET station_id=%s WHERE id=%s",(stations[1],people['lead']))
            permission=value("SELECT get_my_field_report_permission(%s)",(item,))
            assert not permission['is_lead'] and not permission['can_submit'] and not permission['can_save_draft']
            denied(lambda:submit(item),"lead_report_required")
            actor("admin")
            conn.execute("UPDATE profiles SET station_id=%s,account_disabled=true WHERE id=%s",(stations[0],people['lead']))
            denied(lambda:submit(item),"lead_report_required")
        check("Transferred or disabled lead loses current report permission",current_profile)

        def inactive_team():
            item=fixture(); actor("lead")
            conn.execute("UPDATE incident_station_assignments SET status='released' WHERE incident_id=%s",(item,))
            permission=value("SELECT get_my_field_report_permission(%s)",(item,))
            assert permission['is_lead'] and not permission['can_submit'] and not permission['can_save_draft']
            denied(lambda:submit(item),"lead_report_unavailable")
        check("Released assignment does not permit a new field submission",inactive_team)

        def readonly_retry():
            item=fixture(); original=submit(item)
            actor("admin")
            conn.execute("UPDATE incident_station_assignments SET status='released',completed_officer_ids='{}',updated_by=%s WHERE incident_id=%s",(main_admin,item))
            before=value("SELECT to_jsonb(a) FROM incident_station_assignments a WHERE incident_id=%s AND station_id=%s",(item,stations[0]))
            repeated=submit(item)
            assert repeated['report']==original['report']
            assert value("SELECT to_jsonb(a) FROM incident_station_assignments a WHERE incident_id=%s AND station_id=%s",(item,stations[0]))==before
        check("Committed report retries only return receipt without completion or release writes",readonly_retry)

        def direct_rows():
            item=fixture(); actor("member")
            conn.execute("SET LOCAL ROLE authenticated")
            denied(lambda:conn.execute("INSERT INTO unit_reports(incident_id,responder_id,agency,title,details) VALUES(%s,%s,'BFP','Bypass','{}')",(item,people['member'])))
            conn.execute("RESET ROLE")
            actor("lead"); report=submit(item)['report']
            denied(lambda:conn.execute("UPDATE unit_reports SET details='{\"narrative\":\"Changed\"}' WHERE id=%s",(report['id'],)),"report_immutable")
            denied(lambda:conn.execute("DELETE FROM unit_reports WHERE id=%s",(report['id'],)),"report_immutable")
        check("Direct inserts cannot bypass the RPC and submitted report rows are immutable",direct_rows)

        def desk_and_chief():
            item,revision=reviewed()
            denied(lambda:save(item,"admin","draft",revision),"report_role_required")
            denied(lambda:publish(item,revision,"desk"),"report_role_required")
            denied(lambda:publish(item,revision,"admin"),"report_role_required")
            denied(lambda:publish(item,revision,"other_chief"),"report_role_required")
            denied(lambda:publish(item,revision,"desk",passed_actor=people['chief']),"report_role_required")
            actor("chief","service_role")
            denied(lambda:value("SELECT publish_final_report(%s,%s,%s,%s,NULL)",(item,revision,uuid4(),people['chief'])),"report_role_required")
            denied(lambda:save(item,"chief","ready_for_review",revision),"report_role_required")
            operation=uuid4(); result=publish(item,revision,operation=operation)
            assert publish(item,revision,operation=operation)['id']==result['id']
            assert result['approved_by_user_id']==str(people['chief'])
            assert result['reviewed_by_user_id']==str(people['desk'])
            assert result['prepared_by_user_id']==str(people['chief'])
            assert result['publication_attribution']['reviewed_by_name']=='Fixture desk'
            assert result['publication_attribution']['approved_by_name']=='Fixture chief'
        check("Only authenticated responsible Chief publishes an exact Desk-reviewed draft",desk_and_chief)

        def stale_review():
            item,revision=reviewed()
            current=save(item,"chief","draft",revision,{**details,'outcome':'Correction requested'})
            denied(lambda:publish(item,revision),"draft_revision_conflict")
            denied(lambda:publish(item,current),"desk_review_required")
            row=conn.execute("SELECT reviewed_by_user_id,reviewed_at,reviewed_revision FROM final_report_drafts WHERE incident_id=%s",(item,)).fetchone()
            assert row==(None,None,None)
            current=save(item,"desk","ready_for_review",current,{**details,'outcome':'Correction requested'})
            assert publish(item,current)['prepared_by_user_id']==str(people['chief'])
        check("Any draft edit invalidates review and requires fresh Desk review",stale_review)

        def immutable_attribution():
            item,revision=reviewed(); publish(item,revision)
            actor("admin")
            conn.execute("UPDATE profiles SET display_name='Renamed later' WHERE id=ANY(%s)",([people['desk'],people['chief']],))
            snapshot=value("SELECT report FROM final_report_versions WHERE incident_id=%s",(item,))
            assert snapshot['publication_attribution']['reviewed_by_name']=='Fixture desk'
            assert snapshot['publication_attribution']['approved_by_name']=='Fixture chief'
            assert not value("SELECT has_table_privilege('authenticated','public.final_report_versions','UPDATE')")
            assert not value("SELECT has_table_privilege('service_role','public.final_report_versions','DELETE')")
        check("Publication attribution names stay fixed in immutable snapshots",immutable_attribution)

        def direct_publication():
            item,revision=reviewed(); actor("chief")
            conn.execute("SET LOCAL ROLE authenticated")
            denied(lambda:conn.execute("INSERT INTO final_reports(incident_id,report_details,completed_by_user_id) VALUES(%s,'{}',%s)",(item,people['chief'])))
            denied(lambda:conn.execute("UPDATE final_report_drafts SET reviewed_revision=revision WHERE incident_id=%s",(item,)))
            conn.execute("RESET ROLE")
        check("Direct final-report and review-metadata writes cannot bypass the workflow",direct_publication)

        def controlled_delete():
            item=fixture(); revision=save(item,"chief")
            def remove(who, expected):
                person=actor(who)
                return value("SELECT delete_final_report_draft(%s,%s,%s)",(item,expected,person))
            denied(lambda:remove("other_chief",revision),"report_role_required")
            denied(lambda:remove("admin",revision),"report_role_required")
            denied(lambda:remove("desk",revision-1),"draft_revision_conflict")
            assert remove("desk",revision)
            assert value("SELECT count(*) FROM final_report_drafts WHERE incident_id=%s",(item,))==0
            conn.execute("UPDATE incident_station_assignments SET status='released' WHERE incident_id=%s",(item,))
            item,revision=reviewed(); publish(item,revision)
            revision=value("SELECT revision FROM final_report_drafts WHERE incident_id=%s",(item,))
            denied(lambda:remove("desk",revision),"incident_is_locked")
            assert value("SELECT count(*) FROM final_report_versions WHERE incident_id=%s",(item,))==1
        check("Controlled draft deletion rejects wrong roles, stale revisions and published reports",controlled_delete)
        print(json.dumps(results,indent=2))
        outcome = "source migration and fixtures rolled back" if args.apply_source else "all fixture writes rolled back; existing migrated schema unchanged"
        print(f"{sum(r['passed'] for r in results)}/{len(results)} scenarios passed; {outcome}.")
    finally:
        conn.rollback()
        conn.close()
    return 0 if all(r['passed'] for r in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
