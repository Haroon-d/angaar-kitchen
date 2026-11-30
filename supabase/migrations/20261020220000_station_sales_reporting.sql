ALTER TABLE public.menu_items
  ADD COLUMN IF NOT EXISTS station text;

ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS station_snapshot text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'menu_items_station_check'
      AND conrelid = 'public.menu_items'::regclass
  ) THEN
    ALTER TABLE public.menu_items
      ADD CONSTRAINT menu_items_station_check
      CHECK (station IS NULL OR station IN ('bbq', 'bread', 'kitchen'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'order_items_station_snapshot_check'
      AND conrelid = 'public.order_items'::regclass
  ) THEN
    ALTER TABLE public.order_items
      ADD CONSTRAINT order_items_station_snapshot_check
      CHECK (station_snapshot IS NULL OR station_snapshot IN ('bbq', 'bread', 'kitchen', 'unassigned'));
  END IF;
END;
$$;

UPDATE public.order_items AS order_item
SET station_snapshot = menu_item.station
FROM public.menu_items AS menu_item
WHERE order_item.item_id = menu_item.id
  AND order_item.station_snapshot IS NULL;

CREATE OR REPLACE FUNCTION public.set_order_item_station_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT coalesce(
      (SELECT station FROM public.menu_items WHERE id = NEW.item_id),
      'unassigned'
    ) INTO NEW.station_snapshot;
  ELSIF NEW.item_id IS DISTINCT FROM OLD.item_id THEN
    SELECT coalesce(
      (SELECT station FROM public.menu_items WHERE id = NEW.item_id),
      'unassigned'
    ) INTO NEW.station_snapshot;
  ELSIF OLD.station_snapshot IS NULL THEN
    SELECT station
    INTO NEW.station_snapshot
    FROM public.menu_items
    WHERE id = NEW.item_id;
  ELSE
    NEW.station_snapshot := OLD.station_snapshot;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS order_items_station_snapshot ON public.order_items;
CREATE TRIGGER order_items_station_snapshot
BEFORE INSERT OR UPDATE ON public.order_items
FOR EACH ROW
EXECUTE FUNCTION public.set_order_item_station_snapshot();

CREATE OR REPLACE FUNCTION public.backfill_order_item_station_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.station IS NOT NULL AND OLD.station IS DISTINCT FROM NEW.station THEN
    UPDATE public.order_items
    SET station_snapshot = NEW.station
    WHERE item_id = NEW.id
      AND station_snapshot IS NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS menu_items_station_snapshot_backfill ON public.menu_items;
CREATE TRIGGER menu_items_station_snapshot_backfill
AFTER UPDATE OF station ON public.menu_items
FOR EACH ROW
EXECUTE FUNCTION public.backfill_order_item_station_snapshot();

CREATE OR REPLACE FUNCTION public.get_station_sales_report(
  _branch_id uuid,
  _start_at timestamptz,
  _end_at timestamptz,
  _business_day_start time
)
RETURNS TABLE (
  business_date date,
  station text,
  quantity bigint,
  sales numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF _start_at >= _end_at THEN
    RAISE EXCEPTION 'The report start must be before its end.';
  END IF;

  IF NOT public.can_manage_branch(auth.uid(), _branch_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
  SELECT
    (
      (order_row.created_at AT TIME ZONE restaurant.timezone)
      - make_interval(
          hours => extract(hour FROM _business_day_start)::integer,
          mins => extract(minute FROM _business_day_start)::integer
        )
    )::date,
    coalesce(order_item.station_snapshot, 'unassigned'),
    sum(order_item.qty)::bigint,
    sum(order_item.line_subtotal + order_item.addons_total)
  FROM public.orders AS order_row
  JOIN public.order_items AS order_item ON order_item.order_id = order_row.id
  JOIN public.branches AS branch ON branch.id = order_row.branch_id
  JOIN public.restaurants AS restaurant ON restaurant.id = branch.restaurant_id
  WHERE order_row.branch_id = _branch_id
    AND order_row.status = 'completed'
    AND order_row.created_at >= _start_at
    AND order_row.created_at < _end_at
  GROUP BY 1, 2
  ORDER BY 1, 2;
END;
$$;

REVOKE ALL ON FUNCTION public.set_order_item_station_snapshot() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.backfill_order_item_station_snapshot() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_station_sales_report(uuid, timestamptz, timestamptz, time) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.set_order_item_station_snapshot() FROM anon;
    REVOKE ALL ON FUNCTION public.backfill_order_item_station_snapshot() FROM anon;
    REVOKE ALL ON FUNCTION public.get_station_sales_report(uuid, timestamptz, timestamptz, time) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.set_order_item_station_snapshot() FROM authenticated;
    REVOKE ALL ON FUNCTION public.backfill_order_item_station_snapshot() FROM authenticated;
    GRANT EXECUTE ON FUNCTION public.get_station_sales_report(uuid, timestamptz, timestamptz, time) TO authenticated;
  END IF;
END;
$$;
