alter table public.branches
  add column if not exists service_charge_enabled boolean not null default false,
  add column if not exists service_charge_rate numeric(5,2) not null default 0;

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'branches_service_charge_rate_check'
       and conrelid = 'public.branches'::regclass
  ) then
    alter table public.branches
      add constraint branches_service_charge_rate_check
      check (service_charge_rate >= 0 and service_charge_rate <= 100);
  end if;
end;
$$;

alter table public.orders
  add column if not exists service_charge_total numeric(12,2) not null default 0,
  add column if not exists service_charge_rate_snapshot numeric(5,2) not null default 0;

create or replace function public.set_order_service_charge(
  _order_id uuid,
  _apply boolean
) returns table(order_id uuid, service_charge numeric, grand_total numeric)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  _user uuid := auth.uid();
  _order record;
  _restaurant uuid;
  _branch_enabled boolean := false;
  _branch_rate numeric(5,2) := 0;
  _discounted_subtotal numeric(12,2);
  _service_total numeric(12,2) := 0;
  _service_rate numeric(5,2) := 0;
  _taxable numeric(12,2);
  _tax_total numeric(12,2) := 0;
  _old_service_total numeric(12,2) := 0;
  _old_tax_total numeric(12,2) := 0;
  _grand numeric(12,2);
  _tax record;
  _tax_amount numeric(12,2);
begin
  if _user is null then
    raise exception 'auth required';
  end if;

  select o.id, o.branch_id, o.dining_type, o.status, o.payment_status,
         o.amount_paid, o.subtotal, o.discount_total, o.delivery_fee, o.grand_total,
         o.service_charge_total, o.tax_total
    into _order
    from public.orders o
    where o.id = _order_id
    for update;

  if not found then
    raise exception 'order not found';
  end if;
  _old_service_total := coalesce(_order.service_charge_total, 0);
  _old_tax_total := coalesce(_order.tax_total, 0);
  if not public.can_manage_branch(_user, _order.branch_id) then
    raise exception 'forbidden';
  end if;
  if _order.status in ('completed', 'cancelled', 'voided', 'refunded') then
    raise exception 'cannot change service charge for % order', _order.status;
  end if;
  if _order.payment_status <> 'pending' or coalesce(_order.amount_paid, 0) > 0 then
    raise exception 'paid or partially paid orders cannot be changed';
  end if;

  select b.restaurant_id, b.service_charge_enabled, b.service_charge_rate
    into _restaurant, _branch_enabled, _branch_rate
    from public.branches b
    where b.id = _order.branch_id;

  if _order.dining_type = 'dine_in' and coalesce(_apply, false) and _branch_enabled then
    _service_rate := coalesce(_branch_rate, 0);
    _discounted_subtotal := greatest(
      0,
      round(coalesce(_order.subtotal, 0) - coalesce(_order.discount_total, 0), 2)
    );
    _service_total := round(_discounted_subtotal * _service_rate / 100, 2);
  end if;

  _discounted_subtotal := greatest(
    0,
    round(coalesce(_order.subtotal, 0) - coalesce(_order.discount_total, 0), 2)
  );
  _taxable := _discounted_subtotal + _service_total;

  delete from public.order_taxes where order_id = _order_id;

  for _tax in
    select t.id, t.name, t.rate, t.is_inclusive
      from public.taxes t
      where t.restaurant_id = _restaurant
        and t.is_active
        and t.apply_by_default
  loop
    if _tax.is_inclusive then
      _tax_amount := round(_taxable - (_taxable / (1 + _tax.rate / 100)), 2);
    else
      _tax_amount := round(_taxable * _tax.rate / 100, 2);
      _tax_total := _tax_total + _tax_amount;
    end if;

    insert into public.order_taxes(order_id, tax_id, name_snapshot, rate_snapshot, amount)
      values (_order_id, _tax.id, _tax.name, _tax.rate, _tax_amount);
  end loop;

  _grand := round(
    coalesce(_order.grand_total, 0)
    - _old_service_total
    - _old_tax_total
    + _service_total
    + _tax_total,
    2
  );

  update public.orders
    set service_charge_total = _service_total,
        service_charge_rate_snapshot = _service_rate,
        tax_total = _tax_total,
        grand_total = _grand,
        updated_at = now()
    where id = _order_id;

  order_id := _order_id;
  service_charge := _service_total;
  grand_total := _grand;
  return next;
end;
$function$;

revoke all on function public.set_order_service_charge(uuid, boolean) from public, anon;
grant execute on function public.set_order_service_charge(uuid, boolean) to authenticated;

notify pgrst, 'reload schema';
