-- Enable the push notification trigger
ALTER TABLE public.notifications ENABLE TRIGGER notify_push_on_insert;

-- Verify it's enabled
SELECT 
  tgname as trigger_name,
  tgrelid::regclass as table_name,
  CASE tgenabled
    WHEN 'O' THEN 'enabled'
    WHEN 'D' THEN 'disabled'
    WHEN 'R' THEN 'replica'
    WHEN 'A' THEN 'always'
    ELSE 'unknown'
  END as status
FROM pg_trigger
WHERE tgrelid = 'public.notifications'::regclass
  AND tgisinternal = false;
