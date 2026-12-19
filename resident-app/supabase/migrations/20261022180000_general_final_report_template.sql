BEGIN;
-- General documentation retains an unknown agency; it does not invent a police
-- assignment. Existing author, revision, lead-report and publication guards stay.
ALTER TABLE public.final_report_drafts DROP CONSTRAINT final_report_drafts_agency_type_check;
ALTER TABLE public.final_report_drafts ADD CONSTRAINT final_report_drafts_agency_type_check
 CHECK(agency_type IN ('pnp','bfp','pdrrmo','mdrrmo','unknown'));
NOTIFY pgrst,'reload schema';
COMMIT;
