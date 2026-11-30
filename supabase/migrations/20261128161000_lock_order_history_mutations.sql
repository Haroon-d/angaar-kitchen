DROP POLICY IF EXISTS orders_member_insert ON public.orders;
DROP POLICY IF EXISTS orders_member_update ON public.orders;
DROP POLICY IF EXISTS orders_manager_insert ON public.orders;
DROP POLICY IF EXISTS orders_manager_update ON public.orders;
DROP POLICY IF EXISTS oi_all ON public.order_items;
DROP POLICY IF EXISTS oia_all ON public.order_item_addons;
DROP POLICY IF EXISTS ot_all ON public.order_taxes;
DROP POLICY IF EXISTS pay_all ON public.payments;

CREATE OR REPLACE FUNCTION public.record_payment(
  _order_id uuid,
  _method payment_method,
  _amount numeric,
  _reference text DEFAULT NULL
) RETURNS TABLE(payment_id uuid, new_amount_paid numeric, new_payment_status payment_status_t)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _user uuid := auth.uid();
  _order record;
  _pay_id uuid := gen_random_uuid();
  _new_paid numeric(12,2);
  _new_status payment_status_t;
  _remaining numeric(12,2);
BEGIN
  IF _user IS NULL THEN RAISE EXCEPTION 'auth required'; END IF;
  IF _amount IS NULL OR _amount <= 0 THEN RAISE EXCEPTION 'invalid amount'; END IF;

  SELECT o.id, o.branch_id, o.grand_total, o.amount_paid, o.payment_status, o.status
    INTO _order FROM public.orders o WHERE o.id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found'; END IF;
  IF NOT public.can_access_branch(_user, _order.branch_id) THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF _order.status IN ('cancelled', 'voided', 'refunded') THEN
    RAISE EXCEPTION 'cannot record payment for % order', _order.status;
  END IF;
  IF _order.payment_status IN ('paid', 'refunded') THEN
    RAISE EXCEPTION 'order has no payable balance';
  END IF;

  _remaining := greatest(_order.grand_total - coalesce(_order.amount_paid, 0), 0);
  IF _amount > _remaining THEN RAISE EXCEPTION 'payment exceeds remaining balance'; END IF;

  INSERT INTO public.payments(id, order_id, method, amount, reference, received_by)
    VALUES (_pay_id, _order_id, _method, _amount, NULLIF(trim(_reference),''), _user);

  _new_paid := round(_order.amount_paid + _amount, 2);
  IF _new_paid >= _order.grand_total THEN
    _new_status := 'paid';
  ELSIF _new_paid > 0 THEN
    _new_status := 'partial';
  ELSE
    _new_status := 'pending';
  END IF;

  UPDATE public.orders
     SET amount_paid = _new_paid,
         payment_status = _new_status,
         status = CASE WHEN _new_status = 'paid' THEN 'completed'::order_status ELSE status END,
         completed_at = CASE WHEN _new_status = 'paid' AND completed_at IS NULL THEN now() ELSE completed_at END,
         updated_at = now()
   WHERE id = _order_id;

  INSERT INTO public.audit_log(restaurant_id, branch_id, actor_id, entity, entity_id, action, meta)
    SELECT b.restaurant_id, _order.branch_id, _user, 'payment', _pay_id, 'recorded',
           jsonb_build_object('order_id', _order_id, 'amount', _amount, 'method', _method, 'new_status', _new_status)
      FROM public.branches b WHERE b.id = _order.branch_id;

  payment_id := _pay_id;
  new_amount_paid := _new_paid;
  new_payment_status := _new_status;
  RETURN NEXT;
END
$function$;

CREATE OR REPLACE FUNCTION public.prevent_completed_order_financial_edit()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF OLD.status::text = 'completed' OR OLD.completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Financial totals cannot be changed after order completion.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS orders_prevent_completed_financial_edit ON public.orders;
CREATE TRIGGER orders_prevent_completed_financial_edit
BEFORE UPDATE OF subtotal, discount_total, tax_total, grand_total, delivery_fee, service_charge_total
ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.prevent_completed_order_financial_edit();

CREATE OR REPLACE FUNCTION public.delete_order_admin(
  _order_id uuid,
  _reason text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _user uuid := auth.uid();
  _order record;
  _restaurant uuid;
  _reason_clean text := NULLIF(trim(COALESCE(_reason, '')), '');
  _reversed integer;
BEGIN
  IF _user IS NULL THEN RAISE EXCEPTION 'auth required'; END IF;
  IF _reason_clean IS NULL THEN RAISE EXCEPTION 'delete reason required'; END IF;

  SELECT o.*
    INTO _order
    FROM public.orders o
    WHERE o.id = _order_id
    FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'order not found'; END IF;

  SELECT b.restaurant_id INTO _restaurant
    FROM public.branches b
    WHERE b.id = _order.branch_id;
  IF _restaurant IS NULL THEN RAISE EXCEPTION 'branch not found'; END IF;
  IF NOT public.is_restaurant_admin(_user, _restaurant) THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF _order.status NOT IN ('cancelled', 'voided', 'refunded') THEN
    RAISE EXCEPTION 'only cancelled, voided, or refunded orders can be deleted';
  END IF;

  IF _order.completed_at IS NOT NULL
    OR COALESCE(_order.amount_paid, 0) <> 0
    OR _order.payment_status <> 'pending'
    OR EXISTS (SELECT 1 FROM public.order_items WHERE order_id = _order_id)
    OR EXISTS (SELECT 1 FROM public.payments WHERE order_id = _order_id)
    OR EXISTS (SELECT 1 FROM public.order_taxes WHERE order_id = _order_id)
    OR EXISTS (SELECT 1 FROM public.coupon_redemptions WHERE order_id = _order_id)
    OR EXISTS (SELECT 1 FROM public.customer_reviews WHERE order_id = _order_id)
    OR EXISTS (SELECT 1 FROM public.customer_events WHERE order_id = _order_id)
    OR EXISTS (SELECT 1 FROM public.inventory_movements WHERE related_order_id = _order_id)
    OR EXISTS (
      SELECT 1
      FROM public.audit_log
      WHERE entity = 'order' AND entity_id = _order_id
    ) THEN
    RAISE EXCEPTION 'orders with completion, payment, item, inventory, or audit history cannot be deleted';
  END IF;

  _reversed := public.reverse_order_inventory(
    _order_id, _order.branch_id, _user, concat('Deleted order ', _order.order_no)
  );

  DELETE FROM public.orders o WHERE o.id = _order_id;

  INSERT INTO public.audit_log(restaurant_id, branch_id, actor_id, entity, entity_id, action, meta)
    VALUES (
      _restaurant, _order.branch_id, _user, 'order', _order_id, 'deleted',
      jsonb_build_object(
        'order_no', _order.order_no,
        'status', _order.status,
        'payment_status', _order.payment_status,
        'grand_total', _order.grand_total,
        'amount_paid', _order.amount_paid,
        'inventory_reversal_count', _reversed,
        'reason', _reason_clean
      )
    );
END
$function$;
