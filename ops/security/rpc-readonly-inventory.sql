-- Geo Rafidain RPC inventory. READ ONLY. No user rows, secrets or function bodies emitted.
-- Execute against the intended project using a verified connection with read-only transaction.
BEGIN READ ONLY;
WITH watched(name) AS (
  VALUES ('admin_delete_request_step'), ('admin_register_request_deliverable'),
  ('admin_send_service_quote'), ('admin_set_geo_resource_published'),
  ('admin_upsert_geo_resource'), ('mark_notifications_read'),
  ('respond_to_service_quote'), ('send_request_message')
)
SELECT w.name AS rpc,
       count(p.oid) AS overloads,
       bool_and(p.prosecdef) FILTER (WHERE p.oid IS NOT NULL) AS security_definer,
       bool_and(p.proconfig::text LIKE '%search_path=%') FILTER (WHERE p.oid IS NOT NULL) AS explicit_search_path,
       bool_or(has_function_privilege('anon',p.oid,'EXECUTE')) AS anon_can_execute,
       bool_or(has_function_privilege('authenticated',p.oid,'EXECUTE')) AS authenticated_can_execute
FROM watched w
LEFT JOIN pg_proc p ON p.proname=w.name AND p.pronamespace='public'::regnamespace
GROUP BY w.name ORDER BY w.name;
SELECT n.nspname AS schema, c.relname AS table_name, c.relrowsecurity AS rls_enabled,
       has_table_privilege('authenticated', c.oid, 'UPDATE') AS authenticated_can_update,
       has_table_privilege('authenticated', c.oid, 'INSERT') AS authenticated_can_insert
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relkind IN ('r','p')
AND c.relname IN ('profiles','service_requests','request_deliverables','request_messages','user_notifications','geo_resources')
ORDER BY c.relname;
COMMIT;
