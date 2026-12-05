-- TEST / REVIEW ONLY. Existing-schema privilege candidate; not a deployment source.
revoke insert, update on table public.research_projects from authenticated;
revoke insert (id, user_id, title, summary, study_area, stage, workspace_data, version, created_at, updated_at),
       update (id, user_id, title, summary, study_area, stage, workspace_data, version, created_at, updated_at)
  on table public.research_projects from authenticated;
grant insert (user_id, title, summary, study_area, stage, workspace_data)
  on table public.research_projects to authenticated;
grant update (title, summary, study_area, stage, workspace_data)
  on table public.research_projects to authenticated;
