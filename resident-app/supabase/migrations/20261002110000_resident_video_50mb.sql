-- Accept short resident video clips up to 50 MiB; retain existing MIME restrictions.
UPDATE storage.buckets SET file_size_limit = 52428800 WHERE id = 'incident-media';
