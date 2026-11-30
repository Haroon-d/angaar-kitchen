-- The PostgreSQL application schema also depends on service-charge settings.
-- These fields were introduced in the Supabase migration stream but were not
-- present in the production Neon database restored for this migration run.
ALTER TABLE public.branches
  ADD COLUMN IF NOT EXISTS service_charge_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS service_charge_rate numeric(5, 2) NOT NULL DEFAULT 0;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'branches_service_charge_rate_check'
      AND conrelid = 'public.branches'::regclass
  ) THEN
    ALTER TABLE public.branches
      ADD CONSTRAINT branches_service_charge_rate_check
      CHECK (service_charge_rate >= 0 AND service_charge_rate <= 100);
  END IF;
END;
$$;
--> statement-breakpoint
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS service_charge_total numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS service_charge_rate_snapshot numeric(5, 2) NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE "stations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "branch_id" uuid NOT NULL,
  "name" text NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "stations_branch_id_branches_id_fk"
    FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX "stations_branch_name_unique"
  ON "stations" USING btree ("branch_id", lower("name"));
--> statement-breakpoint
CREATE UNIQUE INDEX "stations_branch_id_id_unique"
  ON "stations" USING btree ("branch_id", "id");
--> statement-breakpoint
ALTER TABLE "menu_categories" ADD COLUMN "station_id" uuid;
--> statement-breakpoint
CREATE INDEX "menu_categories_station_idx" ON "menu_categories" USING btree ("station_id");
--> statement-breakpoint
ALTER TABLE "menu_categories"
  ADD CONSTRAINT "menu_categories_branch_station_fk"
  FOREIGN KEY ("branch_id", "station_id")
  REFERENCES "stations"("branch_id", "id")
  ON DELETE NO ACTION;
--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "category_id_snapshot" uuid;
--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "category_name_snapshot" text;
--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "station_id_snapshot" uuid;
--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "station_name_snapshot" text;
--> statement-breakpoint
CREATE FUNCTION public.capture_order_item_category_station_snapshot()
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
--> statement-breakpoint
CREATE TRIGGER "order_items_category_station_snapshot"
BEFORE INSERT OR UPDATE OF
  "category_id_snapshot",
  "category_name_snapshot",
  "station_id_snapshot",
  "station_name_snapshot",
  "item_id",
  "order_id"
ON "order_items"
FOR EACH ROW
EXECUTE FUNCTION public.capture_order_item_category_station_snapshot();
--> statement-breakpoint
CREATE FUNCTION public.protect_order_item_history_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  order_status text;
  order_completed_at timestamp with time zone;
  order_amount_paid numeric;
  order_payment_status text;
BEGIN
  IF OLD.item_id IS NOT NULL AND NEW.item_id IS NULL THEN
    IF pg_trigger_depth() > 1
      AND NEW.order_id IS NOT DISTINCT FROM OLD.order_id
      AND (to_jsonb(NEW) - 'item_id') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'item_id') THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'A menu item may only be detached by its foreign-key deletion action.'
      USING ERRCODE = '23514';
  END IF;

  SELECT
    order_record.status::text,
    order_record.completed_at,
    order_record.amount_paid,
    order_record.payment_status::text
  INTO
    order_status,
    order_completed_at,
    order_amount_paid,
    order_payment_status
  FROM public.orders AS order_record
  WHERE order_record.id = OLD.order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order must exist before updating an order item.'
      USING ERRCODE = '23503';
  END IF;

  IF order_status IN ('completed', 'cancelled', 'voided', 'refunded')
    OR order_completed_at IS NOT NULL
    OR coalesce(order_amount_paid, 0) > 0
    OR order_payment_status IN ('partial', 'paid', 'refunded')
    OR EXISTS (
      SELECT 1
      FROM public.payments AS payment
      WHERE payment.order_id = OLD.order_id
    ) THEN
    RAISE EXCEPTION 'Historical order items cannot be updated.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "order_items_preserve_history_update"
BEFORE UPDATE ON "order_items"
FOR EACH ROW
EXECUTE FUNCTION public.protect_order_item_history_update();
--> statement-breakpoint
CREATE FUNCTION public.protect_order_item_history_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  order_status text;
  order_completed_at timestamp with time zone;
  order_amount_paid numeric;
  order_payment_status text;
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;

  SELECT
    order_record.status::text,
    order_record.completed_at,
    order_record.amount_paid,
    order_record.payment_status::text
  INTO
    order_status,
    order_completed_at,
    order_amount_paid,
    order_payment_status
  FROM public.orders AS order_record
  WHERE order_record.id = OLD.order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order must exist before deleting an order item.'
      USING ERRCODE = '23503';
  END IF;

  IF order_status IN ('completed', 'cancelled', 'voided', 'refunded')
    OR order_completed_at IS NOT NULL
    OR coalesce(order_amount_paid, 0) > 0
    OR order_payment_status IN ('partial', 'paid', 'refunded')
    OR EXISTS (
      SELECT 1
      FROM public.payments AS payment
      WHERE payment.order_id = OLD.order_id
    ) THEN
    RAISE EXCEPTION 'Order items cannot be deleted from a completed or paid order.'
      USING ERRCODE = '23514';
  END IF;

  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "order_items_preserve_history_delete"
BEFORE DELETE ON "order_items"
FOR EACH ROW
EXECUTE FUNCTION public.protect_order_item_history_delete();
--> statement-breakpoint
CREATE FUNCTION public.preserve_order_history_state()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.completed_at IS NOT NULL
    AND NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
    RAISE EXCEPTION 'An order completion timestamp cannot be changed.'
      USING ERRCODE = '23514';
  END IF;

  IF OLD.completed_at IS NULL
    AND NEW.completed_at IS NOT NULL
    AND NEW.status <> 'completed' THEN
    RAISE EXCEPTION 'Only completed orders may receive a completion timestamp.'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.status = 'completed' AND OLD.status <> 'completed' THEN
    NEW.completed_at := coalesce(OLD.completed_at, now());
  END IF;

  IF OLD.status = 'completed' THEN
    IF NEW.status IN ('open', 'placed', 'preparing', 'ready') THEN
      RAISE EXCEPTION 'A completed order must be reopened through the served workflow.'
        USING ERRCODE = '23514';
    END IF;
    NEW.completed_at := coalesce(OLD.completed_at, now());
  ELSIF OLD.status IN ('cancelled', 'voided', 'refunded')
    AND NEW.status NOT IN ('cancelled', 'voided', 'refunded') THEN
    RAISE EXCEPTION 'A closed order cannot be reopened.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "orders_preserve_history_state"
BEFORE UPDATE OF "status", "completed_at" ON "orders"
FOR EACH ROW
EXECUTE FUNCTION public.preserve_order_history_state();
--> statement-breakpoint
CREATE FUNCTION public.prevent_completed_order_financial_edit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status::text = 'completed' OR OLD.completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Financial totals cannot be changed after order completion.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "orders_prevent_completed_financial_edit"
BEFORE UPDATE OF
  "subtotal",
  "discount_total",
  "tax_total",
  "grand_total",
  "delivery_fee",
  "service_charge_total"
ON "orders"
FOR EACH ROW
EXECUTE FUNCTION public.prevent_completed_order_financial_edit();
--> statement-breakpoint
CREATE FUNCTION public.prevent_order_history_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status::text NOT IN ('cancelled', 'voided', 'refunded')
    OR OLD.completed_at IS NOT NULL
    OR coalesce(OLD.amount_paid, 0) <> 0
    OR OLD.payment_status::text <> 'pending'
    OR EXISTS (SELECT 1 FROM public.order_items WHERE order_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.payments WHERE order_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.order_taxes WHERE order_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.coupon_redemptions WHERE order_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.customer_reviews WHERE order_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.customer_events WHERE order_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.inventory_movements WHERE related_order_id = OLD.id)
    OR EXISTS (
      SELECT 1
      FROM public.audit_log
      WHERE entity = 'order' AND entity_id = OLD.id
    ) THEN
    RAISE EXCEPTION 'Orders with completion, payment, item, inventory, or audit history cannot be deleted.'
      USING ERRCODE = '23514';
  END IF;

  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "orders_prevent_history_delete"
BEFORE DELETE ON "orders"
FOR EACH ROW
EXECUTE FUNCTION public.prevent_order_history_delete();
