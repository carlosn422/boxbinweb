begin;

-- Durable, service-only outbox. A receipt contains no email or inventory content.
-- The opaque actor/owner tombstone prevents stale JWTs and late jobs restoring data.
create table public.account_deletions (
  id uuid primary key,
  actor uuid not null unique,
  owner_id text not null unique,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create table public.account_deletion_tasks (
  id bigint generated always as identity primary key,
  deletion_id uuid not null references public.account_deletions(id) on delete cascade,
  kind text not null check(kind in ('stripe','apple','storage')),
  payload jsonb not null,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease uuid,
  lease_until timestamptz,
  last_error text
);
create index account_deletion_tasks_due on public.account_deletion_tasks(next_attempt_at);

-- Imported files have no Storage owner. Freeze their existing associations;
-- never let a client claim an arbitrary old file by submitting its URL later.
create table public.account_legacy_storage (
  bucket_id text not null,
  name text not null,
  owner_id text not null,
  primary key(bucket_id,name,owner_id)
);
-- Keep URL parsing strict, including the project hostname.
insert into public.account_legacy_storage
select distinct o.bucket_id,o.name,i."userId"
from storage.objects o join public.items i on
  i."imageUrl" in (
    'https://xfqmknrtozlxoscotcqa.supabase.co/storage/v1/object/public/'||o.bucket_id||'/'||o.name,
    'https://xfqmknrtozlxoscotcqa.supabase.co/storage/v1/object/public/'||o.bucket_id||'/'||replace(o.name,' ','%20'))
where i."userId" is not null and o.owner_id is null
on conflict do nothing;

do $$ declare t text; begin
  foreach t in array array['account_deletions','account_deletion_tasks','account_legacy_storage'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated',t);
    execute format('grant all on public.%I to service_role',t);
  end loop;
end $$;
grant usage,select on sequence public.account_deletion_tasks_id_seq to service_role;

create function public.account_is_active() returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
  select exists(select 1 from auth.users where id=auth.uid())
$$;
revoke all on function public.account_is_active() from public;
grant execute on function public.account_is_active() to authenticated;
-- Access tokens can outlive auth.users. Close that window on existing RLS tables.
do $$ declare t record; begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind='r' and c.relrowsecurity loop
    execute format('create policy account_must_exist on public.%I as restrictive for all to authenticated using ((select public.account_is_active())) with check ((select public.account_is_active()))',t.relname);
  end loop;
end $$;
create policy account_must_exist on storage.objects as restrictive for all to authenticated
using ((select public.account_is_active())) with check ((select public.account_is_active()));

-- Also stop already-running service jobs from resurrecting a deleted legacy owner.
create function public.account_reject_deleted_owner() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare doc jsonb:=to_jsonb(new); key text;
begin
  foreach key in array TG_ARGV loop
    if exists(select 1 from public.account_deletions d where d.owner_id=doc->>key or d.actor::text=doc->>key) then
      raise exception 'ACCOUNT_DELETED';
    end if;
  end loop;
  return new;
end $$;
revoke all on function public.account_reject_deleted_owner() from public,anon,authenticated;
do $$ declare t text; begin
  foreach t in array array['bins','items','locations','subscriptions','token_purchases','qrcodes','smartlabels',
    'image_requests','video_requests','video_processing_jobs','user_gamification'] loop
    if to_regclass('public.'||t) is not null then
      execute format('create trigger account_no_resurrection before insert or update on public.%I for each row execute function public.account_reject_deleted_owner(''userId'')',t);
    end if;
  end loop;
end $$;
create trigger account_no_resurrection before insert or update on public.users for each row
execute function public.account_reject_deleted_owner('id','uid','auth_user_id');
create trigger account_no_resurrection before insert or update on public.user_tokens for each row
execute function public.account_reject_deleted_owner('id');
create trigger account_no_resurrection before insert or update on public.shared_access for each row
execute function public.account_reject_deleted_owner('ownerUserId','grantedUserId');
create trigger account_no_resurrection before insert or update on public.item_sales for each row
execute function public.account_reject_deleted_owner('owner_id');

create function public.account_reject_deleted_storage() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if exists(select 1 from public.account_deletions d where d.actor::text=new.owner_id
    or (new.bucket_id='binventory-storage' and d.owner_id=split_part(new.name,'/',1))) then
    raise exception 'ACCOUNT_DELETED';
  end if;
  return new;
end $$;
revoke all on function public.account_reject_deleted_storage() from public,anon,authenticated;
create trigger account_no_resurrection before insert or update of name,owner_id on storage.objects
for each row execute function public.account_reject_deleted_storage();

create function public.account_delete(p_actor uuid,p_request uuid,p_apple jsonb default null)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare owner text; aliases text[]; request uuid; t text; apple_required boolean;
begin
  -- Called only by the Edge Function after verifying the user's JWT and confirmation.
  -- This function, including Auth deletion and all outbox writes, is ONE transaction.
  perform pg_advisory_xact_lock(hashtextextended('account-delete:'||p_actor::text,0));
  select id into request from public.account_deletions where actor=p_actor;
  if found then return request; end if;
  perform 1 from auth.users where id=p_actor for update;
  if not found then raise exception 'ACCOUNT_UNAUTHORIZED'; end if;
  owner:=public.copilot_owner(p_actor);
  aliases:=array[owner,p_actor::text];
  if exists(select 1 from auth.users u where u.id<>p_actor and public.copilot_owner(u.id)=owner) then
    raise exception 'ACCOUNT_SHARED_IDENTITY';
  end if;
  select exists(select 1 from auth.identities where user_id=p_actor and provider='apple') into apple_required;
  if apple_required and (p_apple is null or not (p_apple ? 'ciphertext')) then raise exception 'ACCOUNT_APPLE_REQUIRED'; end if;

  -- No active checkout may be racing this transaction.
  perform pg_advisory_xact_lock(hashtextextended('subscription:'||owner,0));
  if exists(select 1 from public.billing_checkout_locks where owner_id=owner and expires_at>now()) then
    raise exception 'ACCOUNT_CHECKOUT_BUSY';
  end if;
  -- Block concurrent legacy writes while the manifest is collected and removed.
  foreach t in array array['bins','items','locations','users','subscriptions','shared_access',
    'user_tokens','qrcodes','smartlabels','image_requests','video_requests','video_processing_jobs',
    'user_gamification','token_purchases','item_sales','account_legacy_storage','billing_checkout_locks'] loop
    if to_regclass('public.'||t) is not null then
      execute format('lock table public.%I in share row exclusive mode',t);
    end if;
  end loop;
  lock table storage.objects in share row exclusive mode;
  insert into public.account_deletions(id,actor,owner_id) values(p_request,p_actor,owner);

  insert into public.account_deletion_tasks(deletion_id,kind,payload)
  select p_request,'stripe',jsonb_build_object('customer',customer)
  from (
    select stripe_customer_id customer from public.billing_payment_customers where actor=p_actor
    union select "stripeCustomerId" from public.subscriptions where "userId"=any(aliases)
    union select payload->>'customerId' from public.billing_subscription_checkouts where actor=p_actor
  ) c where customer ~ '^cus_[A-Za-z0-9]+$';
  if exists(select 1 from public.account_deletion_tasks t where t.deletion_id=p_request and t.kind='stripe'
    and (exists(select 1 from public.subscriptions s where s."stripeCustomerId"=t.payload->>'customer' and not(s."userId"=any(aliases)))
      or exists(select 1 from public.billing_payment_customers c where c.stripe_customer_id=t.payload->>'customer' and c.actor<>p_actor))) then
    raise exception 'ACCOUNT_SHARED_IDENTITY';
  end if;
  insert into public.account_deletion_tasks(deletion_id,kind,payload)
  select p_request,'stripe',jsonb_build_object('subscription',"stripeSubscriptionId")
    from public.subscriptions where "userId"=any(aliases) and "stripeSubscriptionId" ~ '^sub_[A-Za-z0-9]+$';
  if p_apple is not null then
    insert into public.account_deletion_tasks(deletion_id,kind,payload) values(p_request,'apple',p_apple);
  end if;
  insert into public.account_deletion_tasks(deletion_id,kind,payload)
  select p_request,'storage',jsonb_build_object('bucket',o.bucket_id,'name',o.name)
  from storage.objects o where
    (o.owner_id=p_actor::text or (o.bucket_id='binventory-storage' and split_part(o.name,'/',1)=any(aliases))
      or exists(select 1 from public.account_legacy_storage m where m.bucket_id=o.bucket_id and m.name=o.name and m.owner_id=any(aliases)))
    and not exists(select 1 from public.account_legacy_storage m where m.bucket_id=o.bucket_id and m.name=o.name and not(m.owner_id=any(aliases)));
  delete from public.account_legacy_storage where owner_id=any(aliases);

  -- Remove QR rows BEFORE bin triggers would unlink them. Preserve other owners.
  delete from public.qrcodes where "userId"=any(aliases);
  delete from public.items where "userId"=any(aliases);
  delete from public.bins where "userId"=any(aliases);
  delete from public.locations where "userId"=any(aliases);
  delete from public.shared_access where "ownerUserId"=any(aliases) or "grantedUserId"=any(aliases);
  delete from public.item_sales where owner_id=any(aliases);
  update public.item_sales set actor=null where actor=p_actor;
  foreach t in array array['smartlabels','image_requests','video_requests','video_processing_jobs','user_gamification','token_purchases','subscriptions'] loop
    if to_regclass('public.'||t) is not null then
      execute format('delete from public.%I where "userId"::text=any($1)',t) using aliases;
    end if;
  end loop;
  delete from public.user_tokens where id=any(aliases);
  delete from public.billing_checkout_locks where owner_id=owner;
  delete from public.billing_receipts where actor=p_actor;
  delete from public.billing_subscription_checkouts where actor=p_actor;
  delete from public.billing_token_usage where actor=p_actor;
  delete from public.processing_token_usage where actor=p_actor;
  delete from public.users where id=any(aliases) or uid=any(aliases) or auth_user_id=p_actor;
  -- Auth FK cascades delete identities, sessions, AI chats/history/usage/settings,
  -- checkout handoffs and saved-customer references. Unknown restrictive FKs fail
  -- the WHOLE transaction rather than leaving an incompletely removed account.
  delete from auth.users where id=p_actor;
  if not found then raise exception 'ACCOUNT_DELETE_FAILED'; end if;
  if not exists(select 1 from public.account_deletion_tasks where deletion_id=p_request) then
    update public.account_deletions set completed_at=now() where id=p_request;
  end if;
  return p_request;
end $$;
revoke all on function public.account_delete(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.account_delete(uuid,uuid,jsonb) to service_role;

create function public.account_deletion_claim(p_lease uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare task public.account_deletion_tasks%rowtype;
begin
  select * into task from public.account_deletion_tasks where next_attempt_at<=now()
    and (lease_until is null or lease_until<now())
    order by case kind when 'stripe' then 0 when 'apple' then 1 else 2 end,id
    for update skip locked limit 1;
  if not found then return null; end if;
  update public.account_deletion_tasks set lease=p_lease,lease_until=now()+interval '2 minutes',attempts=attempts+1 where id=task.id;
  return to_jsonb(task);
end $$;
create function public.account_deletion_finish(p_task bigint,p_lease uuid,p_error text default null) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare task public.account_deletion_tasks%rowtype;
begin
  select * into task from public.account_deletion_tasks where id=p_task and lease=p_lease for update;
  if not found then raise exception 'ACCOUNT_LEASE_LOST'; end if;
  -- Serialize completion of sibling tasks. Otherwise two workers can both see
  -- the other's uncommitted last task and leave a zero-task job pending forever.
  perform 1 from public.account_deletions where id=task.deletion_id for update;
  if p_error is not null then
    update public.account_deletion_tasks set lease=null,lease_until=null,last_error=left(p_error,80),
      next_attempt_at=now()+make_interval(secs=>least(3600,30*power(2,least(attempts,7))::integer)) where id=p_task;
  else
    -- Erase credentials and file paths immediately after successful cleanup.
    delete from public.account_deletion_tasks where id=p_task;
    update public.account_deletions set completed_at=now() where id=task.deletion_id
      and not exists(select 1 from public.account_deletion_tasks where deletion_id=task.deletion_id);
  end if;
end $$;
revoke all on function public.account_deletion_claim(uuid),public.account_deletion_finish(bigint,uuid,text) from public,anon,authenticated;
grant execute on function public.account_deletion_claim(uuid),public.account_deletion_finish(bigint,uuid,text) to service_role;
commit;
