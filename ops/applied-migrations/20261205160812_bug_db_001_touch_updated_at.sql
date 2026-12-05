DO $bug_db_001$
DECLARE
  candidate constant text := $approved_candidate$-- REVIEW ONLY: BUG-DB-001. Not applied to production.
-- Replace only the shared trigger function; preserve its existing signature and privileges.
-- Do not replay security-hardening.sql or archived migrations on production.
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  -- Completion tracking applies only to service requests.
  if TG_TABLE_SCHEMA = 'public' and TG_TABLE_NAME = 'service_requests' then
    if new.status = 'completed' and old.status is distinct from 'completed' then
      new.completed_at := now();
    elsif new.status <> 'completed' then
      new.completed_at := null;
    end if;
  end if;
  return new;
end;
$$;
$approved_candidate$;
  before_meta jsonb;
  before_links jsonb;
  before_policies jsonb;
BEGIN
  PERFORM set_config('lock_timeout','3s',true);
  PERFORM set_config('statement_timeout','30s',true);
  IF encode(sha256(convert_to(candidate,'UTF8')),'hex') <> '3ee6d82407e13496646705130112ed7f79c1b17fd971df537f91f4acbac0d1b4' THEN
    RAISE EXCEPTION 'BUG-DB-001: reviewed candidate checksum mismatch';
  END IF;
  SELECT to_jsonb(p)-'prosrc' INTO STRICT before_meta FROM pg_proc p
    WHERE p.oid=to_regprocedure('public.touch_updated_at()')
      AND p.oid=17633 AND pg_get_userbyid(p.proowner)='postgres' AND NOT p.prosecdef
      AND p.proacl IS NULL
      AND md5(replace(p.prosrc,E'\r\n',E'\n'))='2c14fed2096f23c077c58114c192b719';
  IF md5(before_meta::text)<>'74ecccd87b806b436cbec4a52529192f' THEN RAISE EXCEPTION 'BUG-DB-001: metadata changed since review'; END IF;
  SELECT jsonb_agg(to_jsonb(t) ORDER BY t.oid) INTO before_links FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgfoid=to_regprocedure('public.touch_updated_at()');
  IF jsonb_array_length(before_links) IS DISTINCT FROM 2 OR md5(before_links::text) IS DISTINCT FROM '53d37a05738f0d6000042c088958f0bd' THEN RAISE EXCEPTION 'BUG-DB-001: trigger bindings changed since review'; END IF;
  SELECT jsonb_agg(to_jsonb(p) ORDER BY p.schemaname,p.tablename,p.policyname) INTO before_policies FROM pg_policies p WHERE schemaname='public' AND tablename IN ('geo_resources','service_requests');
  IF md5(before_policies::text) IS DISTINCT FROM '811369fe67fd24fb0a87c3a669781a88' THEN RAISE EXCEPTION 'BUG-DB-001: policies changed since review'; END IF;
  EXECUTE candidate;
  IF before_meta IS DISTINCT FROM (SELECT to_jsonb(p)-'prosrc' FROM pg_proc p WHERE p.oid=to_regprocedure('public.touch_updated_at()'))
     OR before_links IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.oid) FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgfoid=to_regprocedure('public.touch_updated_at()'))
     OR before_policies IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.schemaname,p.tablename,p.policyname) FROM pg_policies p WHERE schemaname='public' AND tablename IN ('geo_resources','service_requests'))
     OR (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid=to_regprocedure('public.touch_updated_at()')) IS DISTINCT FROM 'a59830b43577f9335e35656597801b73'
  THEN RAISE EXCEPTION 'BUG-DB-001: post-migration invariant failed'; END IF;
END;
$bug_db_001$;
