-- Check available http functions in pg_net
SELECT 
  n.nspname as schema,
  p.proname as function_name,
  pg_get_function_arguments(p.oid) as arguments
FROM pg_proc p
JOIN pg_namespace n ON p.pronamespace = n.oid
WHERE n.nspname IN ('net', 'extensions', 'public')
  AND p.proname LIKE '%http%'
ORDER BY n.nspname, p.proname;
