-- Allow menu items to be deliberately uncategorized without deleting them.
ALTER TABLE public.menu_items ALTER COLUMN category_id DROP NOT NULL;
--> statement-breakpoint
DO $$
DECLARE
  foreign_key record;
BEGIN
  FOR foreign_key IN
    SELECT constraint_row.conname
    FROM pg_constraint AS constraint_row
    WHERE constraint_row.conrelid = 'public.menu_items'::regclass
      AND constraint_row.contype = 'f'
      AND constraint_row.conkey = ARRAY[(
        SELECT column_row.attnum
        FROM pg_attribute AS column_row
        WHERE column_row.attrelid = 'public.menu_items'::regclass
          AND column_row.attname = 'category_id'
          AND NOT column_row.attisdropped
      )]::smallint[]
  LOOP
    EXECUTE format('ALTER TABLE public.menu_items DROP CONSTRAINT %I', foreign_key.conname);
  END LOOP;
END;
$$;
--> statement-breakpoint
ALTER TABLE public.menu_items
  ADD CONSTRAINT menu_items_category_id_menu_categories_id_fk
  FOREIGN KEY (category_id) REFERENCES public.menu_categories(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.capture_order_item_category_station_snapshot()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  order_branch_id uuid;
  item_branch_id uuid;
  category_branch_id uuid;
  item_category_id uuid;
  category_station_id uuid;
  category_snapshot_id uuid;
  category_snapshot_name text;
  station_snapshot_id uuid;
  station_snapshot_name text;
  order_status text;
  order_completed_at timestamp with time zone;
  order_amount_paid numeric;
  order_payment_status text;
  source_order_status text;
  source_order_completed_at timestamp with time zone;
  source_order_amount_paid numeric;
  source_order_payment_status text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.item_id IS NOT NULL
      AND NEW.item_id IS NULL
      AND pg_trigger_depth() <= 1 THEN
      RAISE EXCEPTION 'A menu item may only be detached by its foreign-key deletion action.'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.category_id_snapshot IS DISTINCT FROM OLD.category_id_snapshot
      OR NEW.category_name_snapshot IS DISTINCT FROM OLD.category_name_snapshot
      OR NEW.station_id_snapshot IS DISTINCT FROM OLD.station_id_snapshot
      OR NEW.station_name_snapshot IS DISTINCT FROM OLD.station_name_snapshot THEN
      RAISE EXCEPTION 'Order item category and station snapshots are immutable.'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.item_id IS NOT DISTINCT FROM OLD.item_id
      AND NEW.order_id IS NOT DISTINCT FROM OLD.order_id THEN
      RETURN NEW;
    END IF;

    IF NEW.item_id IS NULL
      AND NEW.order_id IS NOT DISTINCT FROM OLD.order_id THEN
      RETURN NEW;
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.order_id IS DISTINCT FROM OLD.order_id THEN
    PERFORM order_record.id
    FROM public.orders AS order_record
    WHERE order_record.id IN (OLD.order_id, NEW.order_id)
    ORDER BY order_record.id
    FOR UPDATE;

    SELECT
      order_record.status::text,
      order_record.completed_at,
      order_record.amount_paid,
      order_record.payment_status::text
    INTO
      source_order_status,
      source_order_completed_at,
      source_order_amount_paid,
      source_order_payment_status
    FROM public.orders AS order_record
    WHERE order_record.id = OLD.order_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Source order must exist before moving an order item.'
        USING ERRCODE = '23503';
    END IF;

    IF source_order_status IN ('completed', 'cancelled', 'voided', 'refunded')
      OR source_order_completed_at IS NOT NULL
      OR coalesce(source_order_amount_paid, 0) > 0
      OR source_order_payment_status IN ('partial', 'paid', 'refunded')
      OR EXISTS (
        SELECT 1
        FROM public.payments AS payment
        WHERE payment.order_id = OLD.order_id
      ) THEN
      RAISE EXCEPTION 'Order items cannot be moved from a completed or paid order.'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    PERFORM order_record.id
    FROM public.orders AS order_record
    WHERE order_record.id = NEW.order_id
    FOR UPDATE;
  END IF;

  SELECT
    order_record.status::text,
    order_record.completed_at,
    order_record.amount_paid,
    order_record.payment_status::text,
    order_record.branch_id
  INTO
    order_status,
    order_completed_at,
    order_amount_paid,
    order_payment_status,
    order_branch_id
  FROM public.orders AS order_record
  WHERE order_record.id = NEW.order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order must exist before capturing order item snapshots.'
      USING ERRCODE = '23503';
  END IF;

  IF order_status IN ('completed', 'cancelled', 'voided', 'refunded')
    OR order_completed_at IS NOT NULL
    OR coalesce(order_amount_paid, 0) > 0
    OR order_payment_status IN ('partial', 'paid', 'refunded')
    OR EXISTS (
      SELECT 1
      FROM public.payments AS payment
      WHERE payment.order_id = NEW.order_id
    ) THEN
    RAISE EXCEPTION 'Order item snapshots cannot be changed for a completed or paid order.'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.item_id IS NOT NULL THEN
    NEW.category_id_snapshot := NULL;
    NEW.category_name_snapshot := NULL;
    NEW.station_id_snapshot := NULL;
    NEW.station_name_snapshot := NULL;

    SELECT item.branch_id, item.category_id
    INTO item_branch_id, item_category_id
    FROM public.menu_items AS item
    WHERE item.id = NEW.item_id
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Menu item must exist before capturing order item snapshots.'
        USING ERRCODE = '23503';
    END IF;

    IF order_branch_id IS DISTINCT FROM item_branch_id THEN
      RAISE EXCEPTION 'Order and menu item must belong to the same branch.'
        USING ERRCODE = '23514';
    END IF;

    IF item_category_id IS NULL THEN
      category_snapshot_name := 'Uncategorized';
    ELSE
      SELECT category.branch_id, category.id, category.name, category.station_id
      INTO category_branch_id, category_snapshot_id, category_snapshot_name, category_station_id
      FROM public.menu_categories AS category
      WHERE category.id = item_category_id
      FOR SHARE;

      IF NOT FOUND OR category_branch_id IS DISTINCT FROM item_branch_id THEN
        RAISE EXCEPTION 'Menu item category must exist in the menu item branch.'
          USING ERRCODE = '23514';
      END IF;

      IF category_station_id IS NOT NULL THEN
        SELECT station.name
        INTO station_snapshot_name
        FROM public.stations AS station
        WHERE station.id = category_station_id
          AND station.branch_id = category_branch_id
        FOR SHARE;

        IF NOT FOUND THEN
          RAISE EXCEPTION 'Assigned station must exist in the category branch.'
            USING ERRCODE = '23514';
        END IF;

        station_snapshot_id := category_station_id;
      END IF;
    END IF;

    NEW.category_id_snapshot := category_snapshot_id;
    NEW.category_name_snapshot := category_snapshot_name;
    NEW.station_id_snapshot := station_snapshot_id;
    NEW.station_name_snapshot := station_snapshot_name;
  ELSIF TG_OP = 'INSERT' THEN
    NEW.category_id_snapshot := NULL;
    NEW.category_name_snapshot := NULL;
    NEW.station_id_snapshot := NULL;
    NEW.station_name_snapshot := NULL;
  END IF;

  RETURN NEW;
END;
$$;
