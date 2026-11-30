-- The assistant is always named BoxBin; custom names are no longer allowed.
update public.copilot_preferences set assistant_name = 'BoxBin', updated_at = now()
where assistant_name is distinct from 'BoxBin';

alter table public.copilot_preferences
  drop constraint if exists copilot_preferences_assistant_name_check;
alter table public.copilot_preferences
  add constraint copilot_preferences_assistant_name_check check (assistant_name = 'BoxBin');

create or replace function public.copilot_get_assistant_name(p_actor uuid)
returns text
language plpgsql
stable security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if p_actor is null then raise exception 'COPILOT_UNAUTHORIZED'; end if;
  return 'BoxBin';
end $function$;

create or replace function public.copilot_set_assistant_name(p_actor uuid, p_name text)
returns text
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if p_actor is null then raise exception 'COPILOT_UNAUTHORIZED'; end if;
  return 'BoxBin';
end $function$;

-- Keep inserts using the column default consistent with the fixed-name constraint.
alter table public.copilot_preferences alter column assistant_name set default 'BoxBin';
