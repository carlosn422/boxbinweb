begin;

-- Only Stripe customer references live here. Card and billing details stay in Stripe.
create table public.billing_payment_customers (
  id uuid primary key default gen_random_uuid(),
  actor uuid not null references auth.users(id) on delete cascade,
  stripe_customer_id text unique check (stripe_customer_id ~ '^cus_[A-Za-z0-9]+$'),
  is_primary boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index billing_payment_primary on public.billing_payment_customers(actor) where is_primary;
alter table public.billing_payment_customers enable row level security;
revoke all on public.billing_payment_customers from public, anon, authenticated;
grant all on public.billing_payment_customers to service_role;

create function public.billing_payment_customers_for_actor(p_actor uuid) returns jsonb
language sql security definer set search_path=public,pg_temp as $$
  select coalesce(jsonb_agg(stripe_customer_id order by created_at) filter (where stripe_customer_id is not null),'[]'::jsonb)
  from public.billing_payment_customers where actor=p_actor;
$$;
create function public.billing_reserve_payment_customer(p_actor uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare r public.billing_payment_customers%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('payment-customer:'||p_actor::text,0));
  select * into r from public.billing_payment_customers where actor=p_actor order by is_primary desc,created_at limit 1;
  if r.id is null then
    insert into public.billing_payment_customers(actor,is_primary) values(p_actor,true) returning * into r;
  end if;
  return jsonb_build_object('id',r.id,'customerId',r.stripe_customer_id);
end $$;
create function public.billing_link_payment_customer(p_actor uuid,p_customer text,p_reservation uuid default null) returns text
language plpgsql security definer set search_path=public,pg_temp as $$
declare customer text; owner uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('payment-customer:'||p_actor::text,0));
  select actor into owner from public.billing_payment_customers where stripe_customer_id=p_customer;
  if owner is not null and owner<>p_actor then raise exception 'BILLING_FORBIDDEN'; end if;
  if p_reservation is not null then
    select stripe_customer_id into customer from public.billing_payment_customers where id=p_reservation and actor=p_actor for update;
    if not found then raise exception 'BILLING_FORBIDDEN'; end if;
    if customer is not null then return customer; end if;
    update public.billing_payment_customers set stripe_customer_id=p_customer where id=p_reservation and actor=p_actor;
  else
    insert into public.billing_payment_customers(actor,stripe_customer_id) values(p_actor,p_customer)
      on conflict(stripe_customer_id) do nothing;
    select actor into owner from public.billing_payment_customers where stripe_customer_id=p_customer;
    if owner<>p_actor then raise exception 'BILLING_FORBIDDEN'; end if;
  end if;
  return p_customer;
end $$;
revoke all on function public.billing_payment_customers_for_actor(uuid), public.billing_reserve_payment_customer(uuid), public.billing_link_payment_customer(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.billing_payment_customers_for_actor(uuid), public.billing_reserve_payment_customer(uuid), public.billing_link_payment_customer(uuid,text,uuid) to service_role;
commit;
