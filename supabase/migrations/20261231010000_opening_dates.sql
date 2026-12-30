-- 2.6.1. Allow a deadline on the first stage in default and saved plans.
-- Keep finish reserved for the proposed/agreed opening date.
create or replace function app_private.outline_has(p_partner uuid,p_project text,p_id text,p_task boolean)
returns boolean language plpgsql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
declare steps jsonb := app_private.outline_for(p_partner,p_project)->'steps';
begin
  if steps='null'::jsonb then
    if p_task then
      return p_id in ('location_requirements','location_options','location_review','island_brief','island_design',
        'purchase_list','launch_learning','island_installed','kit_received','team_ready');
    end if;
    return p_id in ('start','location','island','purchase','team');
  end if;
  return exists(select 1 from jsonb_array_elements(steps) s where s->>'hidden' is distinct from 'true'
    and case when p_task then exists(select 1 from jsonb_array_elements(s->'tasks') t
        where t->>'id'=p_id and t->>'hidden' is distinct from 'true')
      else s->>'id'=p_id and p_id <> 'finish' end);
end $$;
