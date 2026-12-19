-- ============================================================================
-- FIX: Agency and Station RLS Policies
-- Purpose: Enable SELECT access for authenticated users on agencies and 
--          agency_stations tables to fix profile display issues
-- ============================================================================

-- Step 1: Check current RLS status
SELECT 
    tablename,
    rowsecurity as rls_enabled
FROM pg_tables
WHERE schemaname = 'public' 
  AND tablename IN ('agencies', 'agency_stations')
ORDER BY tablename;

-- Step 2: Check existing policies
SELECT 
    tablename,
    policyname,
    permissive,
    roles,
    cmd,
    qual
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('agencies', 'agency_stations')
ORDER BY tablename, policyname;

-- Step 3: Verify data exists in tables
SELECT 'agencies' as table_name, COUNT(*) as record_count FROM public.agencies
UNION ALL
SELECT 'agency_stations', COUNT(*) FROM public.agency_stations;

-- Step 4: Sample data check
SELECT id, name, short_name FROM public.agencies ORDER BY id LIMIT 10;
SELECT id, agency_id, name FROM public.agency_stations ORDER BY id LIMIT 10;

-- ============================================================================
-- FIX: Drop existing restrictive policies if they exist
-- ============================================================================

-- Drop any existing policies that might be blocking access
DROP POLICY IF EXISTS "Allow authenticated users to read agencies" ON public.agencies;
DROP POLICY IF EXISTS "Allow authenticated users to read agency_stations" ON public.agency_stations;

-- ============================================================================
-- FIX: Create new permissive SELECT policies
-- ============================================================================

-- Allow all authenticated users to read agencies table
CREATE POLICY "Allow authenticated users to read agencies"
ON public.agencies
FOR SELECT
TO authenticated
USING (true);

-- Allow all authenticated users to read agency_stations table
CREATE POLICY "Allow authenticated users to read agency_stations"
ON public.agency_stations
FOR SELECT
TO authenticated
USING (true);

-- ============================================================================
-- VERIFICATION: Confirm policies are created
-- ============================================================================

SELECT 
    tablename,
    policyname,
    cmd,
    roles,
    qual
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('agencies', 'agency_stations')
  AND policyname LIKE '%authenticated users to read%'
ORDER BY tablename;

-- ============================================================================
-- TEST: Verify access as authenticated user
-- ============================================================================

-- Test query as if you were an authenticated user
-- This should return results if policies are working
SELECT 
    p.id,
    p.display_name,
    p.agency_id,
    a.name as agency_name,
    a.short_name as agency_short_name,
    p.station_id,
    s.name as station_name
FROM public.profiles p
LEFT JOIN public.agencies a ON p.agency_id = a.id
LEFT JOIN public.agency_stations s ON p.station_id = s.id
WHERE p.id = auth.uid()
LIMIT 1;
