ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS "voided_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "void_reason" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "order_items_active_order_idx"
  ON public.order_items USING btree ("order_id", "id")
  WHERE "voided_at" IS NULL;
