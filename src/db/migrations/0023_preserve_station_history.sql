DROP TRIGGER IF EXISTS "menu_items_station_snapshot_backfill" ON "menu_items";
--> statement-breakpoint
DROP FUNCTION IF EXISTS public.backfill_order_item_station_snapshot();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.set_order_item_station_snapshot()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT coalesce(
      (SELECT "station" FROM public.menu_items WHERE "id" = NEW."item_id"),
      'unassigned'
    ) INTO NEW."station_snapshot";
  ELSIF NEW."item_id" IS DISTINCT FROM OLD."item_id" THEN
    SELECT coalesce(
      (SELECT "station" FROM public.menu_items WHERE "id" = NEW."item_id"),
      'unassigned'
    ) INTO NEW."station_snapshot";
  ELSE
    NEW."station_snapshot" := OLD."station_snapshot";
  END IF;

  RETURN NEW;
END;
$$;
