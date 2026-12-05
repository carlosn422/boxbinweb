-- Short-lived, single-use app -> browser checkout handoffs. No session tokens.
create table public.checkout_handoffs (
  code_hash text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  actor uuid not null references auth.users(id) on delete cascade,
  checkout jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default (clock_timestamp() + interval '2 minutes'),
  consumed_at timestamptz
);
create index checkout_handoffs_actor_created on public.checkout_handoffs(actor, created_at);
alter table public.checkout_handoffs enable row level security;
revoke all on public.checkout_handoffs from public, anon, authenticated;

create function public.issue_checkout_handoff(p_actor uuid, p_hash text, p_checkout jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('checkout-handoff:' || p_actor::text, 0));
  if p_checkout->>'account' is distinct from p_actor::text
    or coalesce(p_checkout->>'kind', '') not in ('tokens','subscription','manage','payment-method') then
    raise exception 'HANDOFF_INVALID';
  end if;
  if (select count(*) from checkout_handoffs where actor=p_actor and created_at > clock_timestamp()-interval '1 minute') >= 6 then
    raise exception 'HANDOFF_RATE_LIMIT';
  end if;
  delete from checkout_handoffs where expires_at < clock_timestamp()-interval '1 day';
  insert into checkout_handoffs(code_hash, actor, checkout) values(p_hash, p_actor, p_checkout);
end;
$$;

create function public.consume_checkout_handoff(p_hash text, p_checkout jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare result jsonb;
begin
  update checkout_handoffs set consumed_at=clock_timestamp()
    where code_hash=p_hash and consumed_at is null and expires_at > clock_timestamp() and checkout=p_checkout
    returning jsonb_build_object('actor', actor, 'checkout', checkout) into result;
  return result;
end;
$$;
revoke all on function public.issue_checkout_handoff(uuid,text,jsonb) from public,anon,authenticated;
revoke all on function public.consume_checkout_handoff(text,jsonb) from public,anon,authenticated;
grant execute on function public.issue_checkout_handoff(uuid,text,jsonb) to service_role;
grant execute on function public.consume_checkout_handoff(text,jsonb) to service_role;
