-- Assign the existing zero-cost plan during authenticated profile initialization.
-- No bulk backfill and no changes to any existing subscription or token balance.
begin;
create or replace function public.app_sync_profile() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare actor uuid:=auth.uid(); owner_id text; u auth.users%rowtype; profile_id text; label text;
begin
  if actor is null then raise exception 'APP_UNAUTHORIZED'; end if;
  owner_id:=public.copilot_owner(actor);
  perform pg_advisory_xact_lock(hashtextextended('profile:'||actor::text,0));
  select * into u from auth.users where id=actor;
  select id into profile_id from public.users where auth_user_id=actor
    or (uid=owner_id and auth_user_id is null) order by (auth_user_id=actor) desc nulls last,id limit 1 for update;
  label:=coalesce(u.raw_user_meta_data->>'displayName',u.raw_user_meta_data->>'full_name',u.raw_user_meta_data->>'name',split_part(u.email,'@',1),'User');
  if profile_id is null then
    profile_id:=gen_random_uuid()::text;
    insert into public.users(id,uid,auth_user_id,email,"displayName","photoURL",username,"createdAt","lastLogin")
    values(profile_id,owner_id,actor,coalesce(u.email,''),label,coalesce(u.raw_user_meta_data->>'avatar_url',u.raw_user_meta_data->>'picture',''),
      'user_'||replace(actor::text,'-',''),to_jsonb(now()::text),to_jsonb(now()::text));
  else
    update public.users set auth_user_id=actor,email=coalesce(u.email,''),"displayName"=label,
      "photoURL"=coalesce(u.raw_user_meta_data->>'avatar_url',u.raw_user_meta_data->>'picture',''),"lastLogin"=to_jsonb(now()::text)
    where id=profile_id;
  end if;
  -- Same lock used by verified Stripe fulfillment: signup must never overwrite
  -- a paid, canceled, incomplete or existing free subscription.
  perform pg_advisory_xact_lock(hashtextextended('subscription:'||owner_id,0));
  if not exists(select 1 from public.subscriptions where "userId"=owner_id) then
    -- Existing production Free Trial price: USD 0, 10 bins/items/locations.
    -- This creates a local entitlement only; it never starts a Stripe charge.
    insert into public.subscriptions(id,"userId","planId",status,"createdAt")
    values(gen_random_uuid()::text,owner_id,'price_1RsS0YFYljVxujDOoN45sOct','active',now()::text);
  end if;
  return jsonb_build_object('id',profile_id);
end $$;
revoke all on function public.app_sync_profile() from public;
grant execute on function public.app_sync_profile() to authenticated;

commit;
