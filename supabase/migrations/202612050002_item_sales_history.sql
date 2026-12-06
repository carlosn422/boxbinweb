begin;

-- Sale snapshots survive removal from the list and deletion of an inventory item.
create table public.item_sales (
  id uuid primary key default gen_random_uuid(),
  item_id text not null,
  owner_id text not null,
  actor uuid,
  item_name text not null,
  quantity numeric(18,4) not null check(quantity > 0),
  unit_price numeric(18,2) not null check(unit_price >= 0),
  currency text not null default 'USD' check(currency='USD'),
  listing_url text,
  sold_at timestamptz not null default now(),
  reversed_at timestamptz,
  stock_applied boolean not null default true
);
create index item_sales_owner_date on public.item_sales(owner_id,sold_at desc,id);
alter table public.item_sales enable row level security;
revoke all on public.item_sales from anon,authenticated;
grant select on public.item_sales to authenticated;
grant all on public.item_sales to service_role;
create policy sales_read on public.item_sales for select to authenticated using(
  owner_id=(select public.inventory_current_owner()) or exists(
    select 1 from public.shared_access s where s."ownerUserId"=owner_id and s."grantedUserId"=(select public.inventory_current_owner())
  )
);

-- Import existing manual sold markers without changing their inventory quantities.
insert into public.item_sales(item_id,owner_id,item_name,quantity,unit_price,listing_url,sold_at,stock_applied)
select id,"userId",coalesce(name,''),
  case when coalesce(nullif(quantity::text,''),cuantity::text,'1') ~ '^\d+(\.\d{1,4})?$'
    and coalesce(nullif(quantity::text,''),cuantity::text,'1')::numeric > 0
    then least(coalesce(nullif(quantity::text,''),cuantity::text,'1')::numeric,1000000000) else 1 end,
  case when coalesce(nullif(sale_price,''),trim(both '"' from value::text),'0') ~ '^\d+(\.\d{1,2})?$'
    then least(coalesce(nullif(sale_price,''),trim(both '"' from value::text),'0')::numeric,1000000000) else 0 end,
  sale_url,coalesce(sold_at,now()),false
from public.items where sale_status='sold' and "userId" is not null;

create function public.inventory_sale_transition() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare qty numeric; price numeric; changed boolean;
begin
  changed:=case when TG_OP='INSERT' then true else new.sale_price is distinct from old.sale_price end;
  if changed and new.sale_price is not null and new.sale_price !~ '^\d{1,10}(\.\d{1,2})?$' then raise exception 'SALES_INVALID_PRICE'; end if;
  if coalesce(current_setting('boxbin.sale_operation',true),'')='record' then return new; end if;
  if new.sale_status='sold' and (case when TG_OP='INSERT' then true else old.sale_status is distinct from 'sold' end) then
    if auth.uid() is not null and new."userId" is distinct from public.inventory_current_owner() then raise exception 'SALES_FORBIDDEN'; end if;
    if coalesce(new.quantity::text,new.cuantity::text,'1') !~ '^\d{1,10}(\.\d{1,4})?$' then raise exception 'SALES_INVALID_QUANTITY'; end if;
    qty:=coalesce(new.quantity::text,new.cuantity::text,'1')::numeric;
    if qty<=0 then raise exception 'SALES_INVALID_QUANTITY'; end if;
    if coalesce(new.sale_price,trim(both '"' from new.value::text),'0') !~ '^\d{1,10}(\.\d{1,2})?$' then raise exception 'SALES_INVALID_PRICE'; end if;
    price:=coalesce(new.sale_price,trim(both '"' from new.value::text),'0')::numeric;
    insert into public.item_sales(item_id,owner_id,actor,item_name,quantity,unit_price,listing_url)
      values(new.id,new."userId",auth.uid(),coalesce(new.name,''),qty,price,new.sale_url);
    new:=jsonb_populate_record(new,jsonb_build_object('quantity',0,'cuantity','0','sold_at',now()));
  end if;
  return new;
end $$;
revoke all on function public.inventory_sale_transition() from public,anon,authenticated;
create trigger inventory_sale_transition before insert or update on public.items
for each row execute function public.inventory_sale_transition();

create function public.inventory_record_sale(p_item text,p_quantity numeric,p_unit_price numeric,p_request uuid,p_expected_quantity numeric)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i public.items%rowtype; receipt public.item_sales%rowtype; available numeric; owner text:=public.inventory_current_owner();
begin
  if auth.uid() is null then raise exception 'APP_UNAUTHORIZED'; end if;
  if p_request is null or p_quantity is null or p_quantity<=0 or p_quantity>1000000000 or p_quantity<>round(p_quantity,4) then raise exception 'SALES_INVALID_QUANTITY'; end if;
  if p_unit_price is null or p_unit_price<0 or p_unit_price>1000000000 or p_unit_price<>round(p_unit_price,2) then raise exception 'SALES_INVALID_PRICE'; end if;
  select * into i from public.items where id=p_item and "userId"=owner for update;
  if not found then raise exception 'SALES_FORBIDDEN'; end if;
  select * into receipt from public.item_sales where id=p_request;
  if found then
    if receipt.owner_id<>owner or receipt.item_id<>p_item or receipt.quantity<>p_quantity or receipt.unit_price<>p_unit_price then raise exception 'SALES_REQUEST_MISMATCH'; end if;
    return to_jsonb(i);
  end if;
  if coalesce(i.quantity::text,i.cuantity::text,'1') !~ '^\d{1,10}(\.\d{1,4})?$' then raise exception 'SALES_INVALID_QUANTITY'; end if;
  available:=coalesce(i.quantity::text,i.cuantity::text,'1')::numeric;
  if p_expected_quantity is distinct from available then raise exception 'SALES_STOCK_CHANGED'; end if;
  if p_quantity>available or i.sale_status is distinct from 'for_sale' then raise exception 'SALES_INVALID_QUANTITY'; end if;
  insert into public.item_sales(id,item_id,owner_id,actor,item_name,quantity,unit_price,listing_url)
    values(p_request,i.id,owner,auth.uid(),coalesce(i.name,''),p_quantity,p_unit_price,i.sale_url);
  perform set_config('boxbin.sale_operation','record',true);
  i:=jsonb_populate_record(i,jsonb_build_object('quantity',available-p_quantity,'cuantity',(available-p_quantity)::text));
  update public.items set quantity=i.quantity,cuantity=i.cuantity,
    sale_status=case when available=p_quantity then 'sold' else 'for_sale' end,
    sold_at=case when available=p_quantity then now() else null end,"updatedAt"=now()::text
    where id=i.id returning * into i;
  perform set_config('boxbin.sale_operation','',true);
  return to_jsonb(i);
end $$;
revoke all on function public.inventory_record_sale(text,numeric,numeric,uuid,numeric) from public,anon;
grant execute on function public.inventory_record_sale(text,numeric,numeric,uuid,numeric) to authenticated;

create function public.inventory_reverse_sale(p_sale uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare receipt public.item_sales%rowtype; i public.items%rowtype; available numeric; owner text:=public.inventory_current_owner();
begin
  if auth.uid() is null then raise exception 'APP_UNAUTHORIZED'; end if;
  select * into receipt from public.item_sales where id=p_sale and owner_id=owner;
  if not found then raise exception 'SALES_FORBIDDEN'; end if;
  -- Same lock order as a new sale: item first, then receipt.
  select * into i from public.items where id=receipt.item_id and "userId"=owner for update;
  if not found then raise exception 'SALES_ITEM_REMOVED'; end if;
  select * into receipt from public.item_sales where id=p_sale for update;
  if receipt.reversed_at is not null then return to_jsonb(i); end if;
  if coalesce(i.quantity::text,i.cuantity::text,'1') !~ '^\d{1,10}(\.\d{1,4})?$' then raise exception 'SALES_INVALID_QUANTITY'; end if;
  available:=coalesce(i.quantity::text,i.cuantity::text,'1')::numeric;
  i:=jsonb_populate_record(i,jsonb_build_object('quantity',available+case when receipt.stock_applied then receipt.quantity else 0 end,
    'cuantity',(available+case when receipt.stock_applied then receipt.quantity else 0 end)::text));
  update public.item_sales set reversed_at=now() where id=p_sale;
  update public.items set quantity=i.quantity,cuantity=i.cuantity,
    sale_status=case when sale_status='sold' then 'for_sale' else sale_status end,
    sold_at=case when sale_status='sold' then null else sold_at end,"updatedAt"=now()::text
    where id=i.id returning * into i;
  return to_jsonb(i);
end $$;
revoke all on function public.inventory_reverse_sale(uuid) from public,anon;
grant execute on function public.inventory_reverse_sale(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
