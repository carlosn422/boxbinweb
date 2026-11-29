begin;

-- Allow granting shared access by exact username OR email (case-insensitive, optional leading @).
create or replace function public.app_grant_access(p_username text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  owner_id text;
  recipient text;
  target public.users%rowtype;
  share_id text;
  needle text := lower(ltrim(trim(coalesce(p_username, '')), '@'));
  match_count integer;
begin
  if auth.uid() is null then raise exception 'APP_UNAUTHORIZED'; end if;
  if length(needle) not between 1 and 150 then raise exception 'APP_INVALID_USERNAME'; end if;
  owner_id := public.copilot_owner(auth.uid());

  select count(*) into match_count
  from public.users
  where lower(trim(coalesce(username, ''))) = needle
     or lower(trim(coalesce(email, ''))) = needle;

  if match_count <> 1 then raise exception 'APP_USER_NOT_FOUND'; end if;

  select * into target
  from public.users
  where lower(trim(coalesce(username, ''))) = needle
     or lower(trim(coalesce(email, ''))) = needle
  limit 1;

  recipient := case when target.auth_user_id is not null then public.copilot_owner(target.auth_user_id) else target.uid end;
  if recipient is null or recipient = owner_id then raise exception 'APP_INVALID_RECIPIENT'; end if;

  perform pg_advisory_xact_lock(hashtextextended('share:' || owner_id || ':' || recipient, 0));
  select id into share_id
  from public.shared_access
  where "ownerUserId" = owner_id and "grantedUserId" = recipient
  order by id
  limit 1;

  if share_id is null then
    insert into public.shared_access("ownerUserId", "grantedUserId", "createdAt")
    values (owner_id, recipient, now()::text)
    returning id into share_id;
  end if;

  return jsonb_build_object('id', share_id);
end $$;

revoke all on function public.app_grant_access(text) from public;
grant execute on function public.app_grant_access(text) to authenticated;

-- Single-query RPC returning sharedWithMe and sharedByMe enriched with only safe public profile fields.
create or replace function public.app_list_shared_access() returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare
  owner_id text;
  with_me jsonb;
  by_me jsonb;
begin
  if auth.uid() is null then raise exception 'APP_UNAUTHORIZED'; end if;
  owner_id := public.copilot_owner(auth.uid());

  select coalesce(jsonb_agg(
    to_jsonb(s) || jsonb_build_object(
      'ownerUsername', coalesce(nullif(trim(u.username), ''), 'Unknown'),
      'ownerDisplayName', coalesce(nullif(trim(u."displayName"), ''), nullif(trim(u.username), ''), 'Unknown')
    )
    order by s."createdAt" desc nulls last, s.id desc
  ), '[]'::jsonb)
  into with_me
  from public.shared_access s
  left join lateral (
    select usr.username, usr."displayName"
    from public.users usr
    where usr.uid = s."ownerUserId"
    order by (usr.auth_user_id is not null) desc, usr.id
    limit 1
  ) u on true
  where s."grantedUserId" = owner_id;

  select coalesce(jsonb_agg(
    to_jsonb(s) || jsonb_build_object(
      'grantedUsername', coalesce(nullif(trim(u.username), ''), 'Unknown'),
      'grantedDisplayName', coalesce(nullif(trim(u."displayName"), ''), nullif(trim(u.username), ''), 'Unknown')
    )
    order by s."createdAt" desc nulls last, s.id desc
  ), '[]'::jsonb)
  into by_me
  from public.shared_access s
  left join lateral (
    select usr.username, usr."displayName"
    from public.users usr
    where usr.uid = s."grantedUserId"
    order by (usr.auth_user_id is not null) desc, usr.id
    limit 1
  ) u on true
  where s."ownerUserId" = owner_id;

  return jsonb_build_object(
    'sharedWithMe', with_me,
    'sharedByMe', by_me
  );
end $$;

revoke all on function public.app_list_shared_access() from public;
grant execute on function public.app_list_shared_access() to authenticated;

commit;
