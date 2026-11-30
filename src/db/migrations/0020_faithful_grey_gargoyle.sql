ALTER TABLE "menu_items" ADD COLUMN "station" text;
--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "station_snapshot" text;
--> statement-breakpoint
ALTER TABLE "menu_items"
  ADD CONSTRAINT "menu_items_station_check"
  CHECK ("station" IS NULL OR "station" IN ('bbq', 'bread', 'kitchen'));
--> statement-breakpoint
ALTER TABLE "order_items"
  ADD CONSTRAINT "order_items_station_snapshot_check"
  CHECK ("station_snapshot" IS NULL OR "station_snapshot" IN ('bbq', 'bread', 'kitchen', 'unassigned'));
--> statement-breakpoint
CREATE FUNCTION public.set_order_item_station_snapshot()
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
--> statement-breakpoint
CREATE TRIGGER "order_items_station_snapshot"
BEFORE INSERT OR UPDATE ON "order_items"
FOR EACH ROW
EXECUTE FUNCTION public.set_order_item_station_snapshot();
