ALTER TABLE "inventory_movements"
  ADD COLUMN "related_order_item_id" uuid;
--> statement-breakpoint
ALTER TABLE "inventory_movements"
  ADD CONSTRAINT "inventory_movements_related_order_item_id_order_items_id_fk"
  FOREIGN KEY ("related_order_item_id") REFERENCES "order_items"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX "inventory_movements_order_item_idx"
  ON "inventory_movements" USING btree ("related_order_item_id");
--> statement-breakpoint
ALTER TABLE "operational_expenses" ADD COLUMN "station_id" uuid;
--> statement-breakpoint
ALTER TABLE "operational_expenses"
  ADD CONSTRAINT "operational_expenses_branch_station_fk"
  FOREIGN KEY ("branch_id", "station_id") REFERENCES "stations"("branch_id", "id") ON DELETE NO ACTION;
--> statement-breakpoint
CREATE INDEX "operational_expenses_station_date_idx"
  ON "operational_expenses" USING btree ("branch_id", "station_id", "expense_date");
--> statement-breakpoint
ALTER TABLE "recurring_operational_expenses" ADD COLUMN "station_id" uuid;
--> statement-breakpoint
ALTER TABLE "recurring_operational_expenses"
  ADD CONSTRAINT "recurring_operational_expenses_branch_station_fk"
  FOREIGN KEY ("branch_id", "station_id") REFERENCES "stations"("branch_id", "id") ON DELETE NO ACTION;
