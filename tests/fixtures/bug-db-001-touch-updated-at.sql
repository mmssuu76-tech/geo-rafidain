-- REVIEW ONLY: BUG-DB-001. Not applied to production.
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
