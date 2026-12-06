begin;

-- Private integration state. All access goes through authenticated Edge Functions.
create table public.ebay_connections (
 id uuid primary key default gen_random_uuid(),
 actor uuid not null references auth.users(id) on delete cascade,
 owner_id text not null,
 environment text not null check(environment in ('sandbox','production')),
 ebay_user_id text not null,
 username text,
 token_cipher text,
 connected_at timestamptz not null default now(),
 last_sync_at timestamptz,
 last_attempt_at timestamptz,
 sync_error text,
 lease_id uuid,
 lease_until timestamptz,
 unique(owner_id,environment), unique(ebay_user_id,environment)
);
create table public.ebay_oauth_states (
 state_hash text primary key,
 actor uuid not null references auth.users(id) on delete cascade,
 owner_id text not null,
 environment text not null check(environment in ('sandbox','production')),
 destination text not null check(destination in ('web','app')),
 expires_at timestamptz not null default now()+interval '10 minutes',
 created_at timestamptz not null default now()
);
create table public.ebay_listings (
 id uuid primary key default gen_random_uuid(),
 connection_id uuid not null references public.ebay_connections(id) on delete cascade,
 item_id text not null,
 sku text not null,
 offer_id text,
 listing_id text,
 state text not null default 'draft' check(state in ('draft','publishing','active','withdrawn')),
 draft jsonb,
 created_at timestamptz not null default now(),
 unique(connection_id,item_id), unique(connection_id,sku)
);
create table public.ebay_order_lines (
 connection_id uuid not null references public.ebay_connections(id) on delete cascade,
 line_id text not null,
 order_id text not null,
 listing_id uuid not null references public.ebay_listings(id) on delete cascade,
 sale_id uuid references public.item_sales(id),
 quantity integer not null check(quantity>0),
 unit_price numeric(18,2) not null check(unit_price>=0),
 canceled boolean not null default false,
 primary key(connection_id,line_id)
);
alter table public.item_sales add column total_amount numeric(18,2) check(total_amount>=0);
alter table public.item_sales add column source text not null default 'manual' check(source in ('manual','ebay'));

alter table public.ebay_connections enable row level security;
alter table public.ebay_oauth_states enable row level security;
alter table public.ebay_listings enable row level security;
alter table public.ebay_order_lines enable row level security;
revoke all on public.ebay_connections,public.ebay_oauth_states,public.ebay_listings,public.ebay_order_lines from public,anon,authenticated;
grant all on public.ebay_connections,public.ebay_oauth_states,public.ebay_listings,public.ebay_order_lines to service_role;

-- Serialize reconnects against seller operations and against another callback.
create function public.ebay_store_connection(p_id uuid,p_actor uuid,p_owner text,p_environment text,p_user text,p_name text,p_cipher text) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare c ebay_connections%rowtype;
begin
 if public.copilot_owner(p_actor) is distinct from p_owner then raise exception 'EBAY_FORBIDDEN'; end if;
 perform pg_advisory_xact_lock(hashtextextended('ebay-connect:'||p_owner||':'||p_environment,0));
 select * into c from ebay_connections where owner_id=p_owner and environment=p_environment for update;
 if found then
   if c.id<>p_id or c.lease_until>now() then raise exception 'EBAY_BUSY'; end if;
   if c.ebay_user_id<>p_user then raise exception 'EBAY_DIFFERENT_ACCOUNT'; end if;
 end if;
 insert into ebay_connections(id,actor,owner_id,environment,ebay_user_id,username,token_cipher)
 values(p_id,p_actor,p_owner,p_environment,p_user,p_name,p_cipher)
 on conflict(owner_id,environment) do update set token_cipher=excluded.token_cipher,actor=excluded.actor,username=excluded.username;
end $$;
revoke all on function public.ebay_store_connection(uuid,uuid,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.ebay_store_connection(uuid,uuid,text,text,text,text,text) to service_role;

create function public.ebay_take_lease(p_connection uuid,p_lease uuid) returns boolean
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 update ebay_connections set lease_id=p_lease,lease_until=now()+interval '3 minutes',last_attempt_at=now()
 where id=p_connection and (lease_until is null or lease_until<now());
 return found;
end $$;
create function public.ebay_release_lease(p_connection uuid,p_lease uuid) returns void
language sql security definer set search_path=public,pg_temp as $$
 update ebay_connections set lease_id=null,lease_until=null where id=p_connection and lease_id=p_lease;
$$;

-- Reserve an item before sending any publication request. The item lock and the
-- managed-stock trigger serialize this reservation against ordinary item edits.
create function public.ebay_reserve_listing(p_connection uuid,p_item text,p_quantity integer,p_draft jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare c ebay_connections%rowtype; i items%rowtype; l ebay_listings%rowtype; available numeric;
begin
 select * into c from ebay_connections where id=p_connection;
 if not found then raise exception 'EBAY_DISCONNECTED'; end if;
 select * into i from items where id=p_item and "userId"=c.owner_id for update;
 if not found then raise exception 'EBAY_ITEM_UNAVAILABLE'; end if;
 available:=coalesce(i.quantity::text,i.cuantity::text,'0')::numeric;
 if p_quantity is null or p_quantity<=0 or p_quantity>available then raise exception 'EBAY_STOCK_CHANGED'; end if;
 select * into l from ebay_listings where connection_id=c.id and item_id=i.id for update;
 if found and l.state in ('publishing','active') then return to_jsonb(l); end if;
 -- A withdrawn offer is terminal in this first version. Reusing it may reset
 -- eBay's historical sold quantities; require a new inventory item instead.
 if found and l.state='withdrawn' then raise exception 'EBAY_WITHDRAWN'; end if;
 insert into ebay_listings(connection_id,item_id,sku,state,draft)
 values(c.id,i.id,'boxbin-'||gen_random_uuid()::text,'publishing',p_draft)
 on conflict(connection_id,item_id) do update set state='publishing',draft=excluded.draft
 returning * into l;
 return to_jsonb(l);
end $$;

create function public.ebay_stock_guard() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if coalesce(current_setting('boxbin.ebay_sync',true),'')='on' then
   if TG_OP='DELETE' then return old; else return new; end if;
 end if;
 if exists(select 1 from ebay_listings l join ebay_connections c on c.id=l.connection_id
   where l.item_id=old.id and c.owner_id=old."userId" and c.environment='production' and l.state in ('publishing','active')) then
   if TG_OP='DELETE' then raise exception 'SALES_EBAY_MANAGED'; end if;
   if new.quantity is distinct from old.quantity or new.cuantity is distinct from old.cuantity
      or new.sale_status is distinct from old.sale_status or new.sale_price is distinct from old.sale_price then
     raise exception 'SALES_EBAY_MANAGED';
   end if;
 end if;
 if TG_OP='DELETE' then return old; else return new; end if;
end $$;
create trigger aa_ebay_stock_guard before update or delete on public.items for each row execute function public.ebay_stock_guard();

create function public.ebay_sale_guard() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if old.source='ebay' and coalesce(current_setting('boxbin.ebay_sync',true),'')<>'on' then raise exception 'SALES_EBAY_MANAGED'; end if;
 if TG_OP='DELETE' then return old; else return new; end if;
end $$;
create trigger ebay_sale_guard before update or delete on public.item_sales for each row execute function public.ebay_sale_guard();

-- One durable sale per eBay order line. Only paid lines or confirmed full
-- cancellations reach this function. Refunds alone never restock inventory.
create function public.ebay_apply_order_line(p_connection uuid,p_sku text,p_order text,p_line text,p_quantity integer,p_unit_price numeric,p_sold_at timestamptz,p_canceled boolean,p_total numeric default null)
returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare c ebay_connections%rowtype; l ebay_listings%rowtype; i items%rowtype; o ebay_order_lines%rowtype; available numeric; receipt uuid;
begin
 select * into c from ebay_connections where id=p_connection for update;
 if not found then raise exception 'EBAY_DISCONNECTED'; end if;
 select * into l from ebay_listings where connection_id=c.id and sku=p_sku;
 if not found then return 'untracked'; end if;
 if p_quantity is null or p_quantity<=0 or p_quantity>1000000000 or p_unit_price is null
   or p_unit_price<0 or p_unit_price>1000000000 or p_unit_price<>round(p_unit_price,2)
   or (p_total is not null and (p_total<0 or p_total>1000000000 or p_total<>round(p_total,2)))
   or nullif(p_order,'') is null or nullif(p_line,'') is null or p_canceled is null then raise exception 'EBAY_INVALID_ORDER'; end if;
 select * into i from items where id=l.item_id and "userId"=c.owner_id for update;
 if not found then raise exception 'EBAY_ITEM_UNAVAILABLE'; end if;
 select * into o from ebay_order_lines where connection_id=c.id and line_id=p_line for update;
 if found then
   if o.order_id<>p_order or o.quantity<>p_quantity or o.listing_id<>l.id then raise exception 'EBAY_ORDER_CHANGED'; end if;
   if o.canceled or not p_canceled then return 'duplicate'; end if;
   perform set_config('boxbin.ebay_sync','on',true);
   if o.sale_id is not null then
     available:=coalesce(i.quantity::text,i.cuantity::text,'0')::numeric;
     i:=jsonb_populate_record(i,jsonb_build_object('quantity',available+o.quantity,'cuantity',(available+o.quantity)::text));
     update items set quantity=i.quantity,cuantity=i.cuantity,sale_status=case when sale_status='sold' then 'for_sale' else sale_status end,sold_at=null,"updatedAt"=now()::text where id=i.id;
     update item_sales set reversed_at=now() where id=o.sale_id;
   end if;
   update ebay_order_lines set canceled=true where connection_id=c.id and line_id=p_line;
   perform set_config('boxbin.ebay_sync','',true);
   return 'canceled';
 end if;
 receipt:=null;
 if c.environment='production' and not p_canceled then
   available:=coalesce(i.quantity::text,i.cuantity::text,'0')::numeric;
   if available<p_quantity then raise exception 'EBAY_STOCK_CONFLICT'; end if;
   insert into item_sales(item_id,owner_id,actor,item_name,quantity,unit_price,listing_url,sold_at,source,total_amount)
     values(i.id,c.owner_id,c.actor,coalesce(i.name,''),p_quantity,p_unit_price,'https://www.ebay.com/itm/'||l.listing_id,coalesce(p_sold_at,now()),'ebay',coalesce(p_total,p_quantity*p_unit_price)) returning id into receipt;
   perform set_config('boxbin.ebay_sync','on',true);
   perform set_config('boxbin.sale_operation','record',true);
   i:=jsonb_populate_record(i,jsonb_build_object('quantity',available-p_quantity,'cuantity',(available-p_quantity)::text));
   update items set quantity=i.quantity,cuantity=i.cuantity,sale_status=case when available=p_quantity then 'sold' else 'for_sale' end,
     sold_at=case when available=p_quantity then coalesce(p_sold_at,now()) else null end,"updatedAt"=now()::text where id=i.id;
   perform set_config('boxbin.sale_operation','',true);
   perform set_config('boxbin.ebay_sync','',true);
 end if;
 insert into ebay_order_lines(connection_id,line_id,order_id,listing_id,sale_id,quantity,unit_price,canceled)
   values(c.id,p_line,p_order,l.id,receipt,p_quantity,p_unit_price,p_canceled);
 return case when c.environment='sandbox' then 'sandbox' when p_canceled then 'canceled' else 'recorded' end;
end $$;

-- Receipt totals remain in BoxBin, but all eBay identifiers and credentials are
-- removed on verified marketplace deletion. This operation is replay-safe.
create function public.ebay_delete_account(p_user text,p_environment text) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 perform set_config('boxbin.ebay_sync','on',true);
 update item_sales set listing_url=null where id in (
   select o.sale_id from ebay_order_lines o join ebay_connections c on c.id=o.connection_id where c.ebay_user_id=p_user and c.environment=p_environment);
 delete from ebay_oauth_states where owner_id in (select owner_id from ebay_connections where ebay_user_id=p_user and environment=p_environment) and environment=p_environment;
 delete from ebay_connections where ebay_user_id=p_user and environment=p_environment;
 perform set_config('boxbin.ebay_sync','',true);
end $$;

create function public.ebay_finish_listing(p_listing uuid,p_offer text,p_external text) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare l ebay_listings%rowtype; c ebay_connections%rowtype;
begin
 if p_offer !~ '^\d+$' or p_external !~ '^\d+$' then raise exception 'EBAY_INVALID'; end if;
 select * into l from ebay_listings where id=p_listing for update;
 if not found then raise exception 'EBAY_ITEM_UNAVAILABLE'; end if;
 select * into c from ebay_connections where id=l.connection_id;
 perform set_config('boxbin.ebay_sync','on',true);
 update ebay_listings set offer_id=p_offer,listing_id=p_external,state='active' where id=l.id;
 if c.environment='production' then
   update items set sale_status='for_sale',sale_price=l.draft->>'price',sale_url='https://www.ebay.com/itm/'||p_external
   where id=l.item_id and "userId"=c.owner_id;
 end if;
 perform set_config('boxbin.ebay_sync','',true);
end $$;
revoke all on function public.ebay_finish_listing(uuid,text,text) from public,anon,authenticated;
grant execute on function public.ebay_finish_listing(uuid,text,text) to service_role;

revoke all on function public.ebay_take_lease(uuid,uuid),public.ebay_release_lease(uuid,uuid),public.ebay_reserve_listing(uuid,text,integer,jsonb),public.ebay_apply_order_line(uuid,text,text,text,integer,numeric,timestamptz,boolean,numeric),public.ebay_delete_account(text,text),public.ebay_stock_guard(),public.ebay_sale_guard() from public,anon,authenticated;
grant execute on function public.ebay_take_lease(uuid,uuid),public.ebay_release_lease(uuid,uuid),public.ebay_reserve_listing(uuid,text,integer,jsonb),public.ebay_apply_order_line(uuid,text,text,text,integer,numeric,timestamptz,boolean,numeric),public.ebay_delete_account(text,text) to service_role;
notify pgrst,'reload schema';
commit;
