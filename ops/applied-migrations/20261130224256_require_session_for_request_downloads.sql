-- REVIEW ONLY until the authenticated-download frontend is deployed to production.
-- Retain the existing ownership and MFA policies on both private buckets.
create policy request_objects_disable_download_signing
on storage.objects as restrictive for select to public
using (
  bucket_id not in ('request-files', 'request-deliverables')
  or not storage.allow_any_operation(array['storage.object.sign', 'storage.object.sign_many'])
);
