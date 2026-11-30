import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/db/client.server";
import {
  menuCategories,
  menuItems,
  operationalExpenses,
  recurringOperationalExpenses,
  stations,
} from "@/db/schema";
import { MANAGER_ROLES, requireBranchRole } from "@/services/authorization.service.server";

const MAX_BULK_ITEMS = 100;

export async function listStations(actorId: string, branchId: string) {
  await requireBranchRole(actorId, branchId, MANAGER_ROLES);

  const rows = await db
    .select()
    .from(stations)
    .where(eq(stations.branchId, branchId))
    .orderBy(asc(stations.sortOrder), asc(stations.name));
  const stationIds = rows.map((row) => row.id);
  const assignments = stationIds.length
    ? await db
        .select({ id: menuCategories.id, stationId: menuCategories.stationId })
        .from(menuCategories)
        .where(inArray(menuCategories.stationId, stationIds))
    : [];
  const categoryIdsByStation = new Map<string, string[]>();

  for (const assignment of assignments) {
    if (!assignment.stationId) continue;
    const categoryIds = categoryIdsByStation.get(assignment.stationId) ?? [];
    categoryIds.push(assignment.id);
    categoryIdsByStation.set(assignment.stationId, categoryIds);
  }

  return rows.map((row) => ({
    ...row,
    categoryIds: categoryIdsByStation.get(row.id) ?? [],
  }));
}

export async function createStation(
  actorId: string,
  branchId: string,
  input: { name: string; sortOrder: number },
) {
  await requireBranchRole(actorId, branchId, MANAGER_ROLES);
  const name = normalizeStationName(input.name);

  const [station] = await db
    .insert(stations)
    .values({ branchId, name, sortOrder: input.sortOrder })
    .returning();

  return station;
}

export async function updateStation(
  actorId: string,
  stationId: string,
  input: { name?: string; sortOrder?: number },
) {
  const [existing] = await db.select().from(stations).where(eq(stations.id, stationId)).limit(1);
  if (!existing) throw new Error("Station was not found.");
  await requireBranchRole(actorId, existing.branchId, MANAGER_ROLES);

  const [station] = await db
    .update(stations)
    .set({
      ...(input.name === undefined ? {} : { name: normalizeStationName(input.name) }),
      ...(input.sortOrder === undefined ? {} : { sortOrder: input.sortOrder }),
      updatedAt: new Date(),
    })
    .where(eq(stations.id, stationId))
    .returning();

  return station;
}

export async function deleteStation(actorId: string, stationId: string) {
  const [existing] = await db.select().from(stations).where(eq(stations.id, stationId)).limit(1);
  if (!existing) throw new Error("Station was not found.");
  await requireBranchRole(actorId, existing.branchId, MANAGER_ROLES);

  const [expense] = await db
    .select({ id: operationalExpenses.id })
    .from(operationalExpenses)
    .where(eq(operationalExpenses.stationId, stationId))
    .limit(1);
  const [recurringExpense] = await db
    .select({ id: recurringOperationalExpenses.id })
    .from(recurringOperationalExpenses)
    .where(eq(recurringOperationalExpenses.stationId, stationId))
    .limit(1);
  if (expense || recurringExpense) {
    throw new Error("This station has linked expenses. Reassign them before deleting the station.");
  }

  await db.transaction(async (tx) => {
    await tx
      .update(menuCategories)
      .set({ stationId: null, updatedAt: new Date() })
      .where(
        and(
          eq(menuCategories.branchId, existing.branchId),
          eq(menuCategories.stationId, stationId),
        ),
      );
    await tx.delete(stations).where(eq(stations.id, stationId));
  });

  return { id: stationId };
}

export async function setStationCategories(
  actorId: string,
  stationId: string,
  requestedCategoryIds: string[],
) {
  const categoryIds = [...new Set(requestedCategoryIds)];
  if (categoryIds.length > MAX_BULK_ITEMS) {
    throw new Error(`Select no more than ${MAX_BULK_ITEMS} categories at a time.`);
  }

  const [existing] = await db.select().from(stations).where(eq(stations.id, stationId)).limit(1);
  if (!existing) throw new Error("Station was not found.");
  await requireBranchRole(actorId, existing.branchId, MANAGER_ROLES);

  return db.transaction(async (tx) => {
    const [lockedStation] = await tx
      .select()
      .from(stations)
      .where(eq(stations.id, stationId))
      .for("update")
      .limit(1);
    if (!lockedStation) throw new Error("Station was not found.");

    const selected = categoryIds.length
      ? await tx
          .select({ id: menuCategories.id, stationId: menuCategories.stationId })
          .from(menuCategories)
          .where(
            and(
              eq(menuCategories.branchId, lockedStation.branchId),
              inArray(menuCategories.id, categoryIds),
            ),
          )
          .for("update")
      : [];

    if (selected.length !== categoryIds.length) {
      throw new Error("One or more selected categories do not belong to this branch.");
    }

    if (selected.some((category) => category.stationId && category.stationId !== stationId)) {
      throw new Error("A selected category is assigned to another station. Remove it there first.");
    }

    await tx
      .update(menuCategories)
      .set({ stationId: null, updatedAt: new Date() })
      .where(
        and(
          eq(menuCategories.branchId, lockedStation.branchId),
          eq(menuCategories.stationId, stationId),
        ),
      );

    if (categoryIds.length) {
      await tx
        .update(menuCategories)
        .set({ stationId, updatedAt: new Date() })
        .where(
          and(
            eq(menuCategories.branchId, lockedStation.branchId),
            inArray(menuCategories.id, categoryIds),
          ),
        );
    }

    return { stationId, categoryIds };
  });
}

export async function moveMenuItemsToCategory(
  actorId: string,
  branchId: string,
  categoryId: string | null,
  requestedItemIds: string[],
) {
  const itemIds = [...new Set(requestedItemIds)];
  if (itemIds.length === 0) throw new Error("Select at least one menu item.");
  if (itemIds.length > MAX_BULK_ITEMS) {
    throw new Error(`Select no more than ${MAX_BULK_ITEMS} menu items at a time.`);
  }

  await requireBranchRole(actorId, branchId, MANAGER_ROLES);

  return db.transaction(async (tx) => {
    if (categoryId) {
      const [category] = await tx
        .select({ id: menuCategories.id })
        .from(menuCategories)
        .where(and(eq(menuCategories.id, categoryId), eq(menuCategories.branchId, branchId)))
        .for("share")
        .limit(1);
      if (!category) throw new Error("Destination category does not belong to this branch.");
    }

    const selectedItems = await tx
      .select({ id: menuItems.id, categoryId: menuItems.categoryId })
      .from(menuItems)
      .where(and(eq(menuItems.branchId, branchId), inArray(menuItems.id, itemIds)))
      .for("update");
    if (selectedItems.length !== itemIds.length) {
      throw new Error("One or more selected items do not belong to this branch.");
    }

    const itemsToMove = selectedItems
      .filter((item) => item.categoryId !== categoryId)
      .map((item) => item.id);
    if (!itemsToMove.length) return { moved: 0, unchanged: selectedItems.length };

    const updated = await tx
      .update(menuItems)
      .set({ categoryId, updatedAt: new Date() })
      .where(and(eq(menuItems.branchId, branchId), inArray(menuItems.id, itemsToMove)))
      .returning({ id: menuItems.id });

    return { moved: updated.length, unchanged: selectedItems.length - updated.length };
  });
}

function normalizeStationName(value: string) {
  const normalizedName = value.trim();
  if (!normalizedName || normalizedName.length > 60) {
    throw new Error("Station name must be between 1 and 60 characters.");
  }
  return normalizedName;
}
