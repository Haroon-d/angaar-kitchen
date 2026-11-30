import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requirePostgresAuth } from "@/integrations/postgres/auth-middleware";
import {
  createStation,
  deleteStation,
  listStations,
  moveMenuItemsToCategory,
  setStationCategories,
  updateStation,
} from "@/services/station.service.server";

const BranchSchema = z.object({ branchId: z.string().uuid() });
const StationSchema = BranchSchema.extend({
  name: z.string().trim().min(1).max(60),
  sortOrder: z.number().int(),
});
const StationUpdateSchema = z
  .object({
    stationId: z.string().uuid(),
    name: z.string().trim().min(1).max(60).optional(),
    sortOrder: z.number().int().optional(),
  })
  .refine((value) => value.name !== undefined || value.sortOrder !== undefined, {
    message: "Provide at least one station field to update.",
  });
const StationIdSchema = z.object({ stationId: z.string().uuid() });
const StationCategoriesSchema = StationIdSchema.extend({
  categoryIds: z.array(z.string().uuid()).max(100),
});
const MoveItemsSchema = BranchSchema.extend({
  categoryId: z.string().uuid().nullable(),
  itemIds: z.array(z.string().uuid()).min(1).max(100),
});

export const listStationsPostgres = createServerFn({ method: "GET" })
  .middleware([requirePostgresAuth])
  .inputValidator((input) => BranchSchema.parse(input))
  .handler(async ({ data, context }) => {
    const auth = requireAuthContext(context);
    const rows = await listStations(auth.userId, data.branchId);
    return rows.map((row) => ({
      id: row.id,
      branch_id: row.branchId,
      name: row.name,
      sort_order: row.sortOrder,
      category_ids: row.categoryIds,
    }));
  });

export const createStationPostgres = createServerFn({ method: "POST" })
  .middleware([requirePostgresAuth])
  .inputValidator((input) => StationSchema.parse(input))
  .handler(async ({ data, context }) => {
    const auth = requireAuthContext(context);
    const station = await createStation(auth.userId, data.branchId, {
      name: data.name,
      sortOrder: data.sortOrder,
    });
    return {
      id: station.id,
      branch_id: station.branchId,
      name: station.name,
      sort_order: station.sortOrder,
      category_ids: [],
    };
  });

export const updateStationPostgres = createServerFn({ method: "POST" })
  .middleware([requirePostgresAuth])
  .inputValidator((input) => StationUpdateSchema.parse(input))
  .handler(async ({ data, context }) => {
    const auth = requireAuthContext(context);
    const station = await updateStation(auth.userId, data.stationId, {
      name: data.name,
      sortOrder: data.sortOrder,
    });
    return {
      id: station.id,
      branch_id: station.branchId,
      name: station.name,
      sort_order: station.sortOrder,
    };
  });

export const deleteStationPostgres = createServerFn({ method: "POST" })
  .middleware([requirePostgresAuth])
  .inputValidator((input) => StationIdSchema.parse(input))
  .handler(async ({ data, context }) => {
    const auth = requireAuthContext(context);
    return deleteStation(auth.userId, data.stationId);
  });

export const setStationCategoriesPostgres = createServerFn({ method: "POST" })
  .middleware([requirePostgresAuth])
  .inputValidator((input) => StationCategoriesSchema.parse(input))
  .handler(async ({ data, context }) => {
    const auth = requireAuthContext(context);
    return setStationCategories(auth.userId, data.stationId, data.categoryIds);
  });

export const moveMenuItemsToCategoryPostgres = createServerFn({ method: "POST" })
  .middleware([requirePostgresAuth])
  .inputValidator((input) => MoveItemsSchema.parse(input))
  .handler(async ({ data, context }) => {
    const auth = requireAuthContext(context);
    return moveMenuItemsToCategory(auth.userId, data.branchId, data.categoryId, data.itemIds);
  });

function requireAuthContext(context: { userId: string } | undefined) {
  if (!context) throw new Response("Unauthorized", { status: 401 });
  return context;
}
