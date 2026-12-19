-- Add casualties fields to incidents table for PDRRMO reports
-- Migration: add_casualties_fields.sql

-- Add casualties_category column (text field for category selection)
ALTER TABLE public.incidents 
ADD COLUMN IF NOT EXISTS casualties_category TEXT;

-- Add casualties_count column (integer for specific count)
ALTER TABLE public.incidents 
ADD COLUMN IF NOT EXISTS casualties_count INTEGER;

-- Add comment to document the columns
COMMENT ON COLUMN public.incidents.casualties_category IS 'Category of casualties/affected persons (e.g., "1-10 persons", "11-50 persons") - used for PDRRMO reports';
COMMENT ON COLUMN public.incidents.casualties_count IS 'Specific count of casualties/affected persons if known - used for PDRRMO reports';
