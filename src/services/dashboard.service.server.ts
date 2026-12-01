import { and, desc, eq, gte, isNotNull, lt, lte, ne, sql } from "drizzle-orm";
import { db } from "@/db/client.server";
import {
  inventoryItems,
  inventoryFifoConsumptions,
  inventoryMovements,
  operationalExpenses,
  orderItems,
  orders,
  payments,
  stations,
} from "@/db/schema";
import { requireBranchRole } from "@/services/authorization.service.server";

export async function getDashboardSummary(input: {
  userId: string;
  branchId: string;
  startAt: string;
  endAt: string;
  startDate: string;
  endDate: string;
  includeUsage: boolean;
}) {
  await requireBranchRole(input.userId, input.branchId);

  const orderRowsQuery = db
    .select({
      id: orders.id,
      orderNo: orders.orderNo,
      diningType: orders.diningType,
      status: orders.status,
      grandTotal: orders.grandTotal,
      createdAt: orders.createdAt,
      customerName: orders.customerName,
    })
    .from(orders)
    .where(
      and(
        eq(orders.branchId, input.branchId),
        gte(orders.createdAt, new Date(input.startAt)),
        lt(orders.createdAt, new Date(input.endAt)),
      ),
    )
    .orderBy(desc(orders.createdAt));

  const movementCosts = db
    .select({
      relatedOrderId: inventoryMovements.relatedOrderId,
      relatedOrderItemId: inventoryMovements.relatedOrderItemId,
      lineCost: sql<string>`case
        when count(${inventoryFifoConsumptions.id}) > 0
          then coalesce(sum(${inventoryFifoConsumptions.totalCost}), 0)
        else abs(${inventoryMovements.quantityDelta}) * ${inventoryMovements.unitCost}
      end`.as("line_cost"),
    })
    .from(inventoryMovements)
    .innerJoin(orders, eq(orders.id, inventoryMovements.relatedOrderId))
    .leftJoin(
      inventoryFifoConsumptions,
      eq(inventoryFifoConsumptions.movementId, inventoryMovements.id),
    )
    .where(
      and(
        eq(inventoryMovements.branchId, input.branchId),
        eq(inventoryMovements.movementType, "sale"),
        eq(orders.branchId, input.branchId),
        eq(orders.status, "completed"),
        gte(orders.createdAt, new Date(input.startAt)),
        lt(orders.createdAt, new Date(input.endAt)),
      ),
    )
    .groupBy(
      inventoryMovements.id,
      inventoryMovements.relatedOrderId,
      inventoryMovements.relatedOrderItemId,
      inventoryMovements.quantityDelta,
      inventoryMovements.unitCost,
    )
    .as("movement_costs");

  const costByOrderItem = db
    .select({
      relatedOrderItemId: movementCosts.relatedOrderItemId,
      totalCost: sql<string>`sum(${movementCosts.lineCost})`.as("total_cost"),
    })
    .from(movementCosts)
    .where(isNotNull(movementCosts.relatedOrderItemId))
    .groupBy(movementCosts.relatedOrderItemId)
    .as("cost_by_order_item");
  const costRowsQuery = db
    .select({
      relatedOrderId: movementCosts.relatedOrderId,
      relatedOrderItemId: movementCosts.relatedOrderItemId,
      totalCost: sql<string>`sum(${movementCosts.lineCost})`,
    })
    .from(movementCosts)
    .groupBy(movementCosts.relatedOrderId, movementCosts.relatedOrderItemId);

  const stationBreakdownQuery = input.includeUsage
    ? db
        .select({
          stationId: orderItems.stationIdSnapshot,
          stationName: orderItems.stationNameSnapshot,
          categoryName: orderItems.categoryNameSnapshot,
          quantity: sql<string>`coalesce(sum(${orderItems.qty}), 0)`,
          sales: sql<string>`coalesce(sum(${orderItems.lineSubtotal} + ${orderItems.addonsTotal}), 0)`,
          inventoryCost: sql<string>`coalesce(sum(${costByOrderItem.totalCost}), 0)`,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orders.id, orderItems.orderId))
        .leftJoin(costByOrderItem, eq(costByOrderItem.relatedOrderItemId, orderItems.id))
        .where(and(
          eq(orders.branchId, input.branchId),
          eq(orders.status, "completed"),
          gte(orders.createdAt, new Date(input.startAt)),
          lt(orders.createdAt, new Date(input.endAt)),
        ))
        .groupBy(orderItems.stationIdSnapshot, orderItems.stationNameSnapshot, orderItems.categoryNameSnapshot)
    : Promise.resolve([]);
  const topItemsQuery = input.includeUsage
    ? db
        .select({
          item_name: orderItems.nameSnapshot,
          quantity: sql<string>`coalesce(sum(${orderItems.qty}), 0)`,
          sales: sql<string>`coalesce(sum(${orderItems.lineSubtotal} + ${orderItems.addonsTotal}), 0)`,
          order_count: sql<string>`count(distinct ${orders.id})`,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orders.id, orderItems.orderId))
        .where(and(
          eq(orders.branchId, input.branchId),
          eq(orders.status, "completed"),
          gte(orders.createdAt, new Date(input.startAt)),
          lt(orders.createdAt, new Date(input.endAt)),
        ))
        .groupBy(orderItems.nameSnapshot)
        .orderBy(sql`sum(${orderItems.qty}) desc`)
        .limit(5)
    : Promise.resolve([]);
  const stationRowsQuery = input.includeUsage
    ? db.select({ id: stations.id, name: stations.name }).from(stations).where(eq(stations.branchId, input.branchId))
    : Promise.resolve([]);
  const stationExpenseRowsQuery = input.includeUsage
    ? db
        .select({ stationId: operationalExpenses.stationId, total: sql<string>`coalesce(sum(${operationalExpenses.amount}), 0)` })
        .from(operationalExpenses)
        .where(and(
          eq(operationalExpenses.branchId, input.branchId),
          gte(operationalExpenses.expenseDate, input.startDate),
          lte(operationalExpenses.expenseDate, input.endDate),
          ne(operationalExpenses.status, "void"),
        ))
        .groupBy(operationalExpenses.stationId)
    : Promise.resolve([]);
  const paymentRowsQuery = db
        .select({ kind: payments.kind, method: payments.method, amount: payments.amount })
        .from(payments)
        .innerJoin(orders, eq(orders.id, payments.orderId))
        .where(and(
          eq(orders.branchId, input.branchId),
          eq(orders.status, "completed"),
          gte(orders.createdAt, new Date(input.startAt)),
          lt(orders.createdAt, new Date(input.endAt)),
        ));
  const expenseTotalQuery = db
    .select({ total: sql<string>`coalesce(sum(${operationalExpenses.amount}), 0)` })
    .from(operationalExpenses)
    .where(and(
      eq(operationalExpenses.branchId, input.branchId),
      gte(operationalExpenses.expenseDate, input.startDate),
      lte(operationalExpenses.expenseDate, input.endDate),
      ne(operationalExpenses.status, "void"),
    ));
  const lowStockQuery = db
    .select({ count: sql<number>`count(*)::int` })
    .from(inventoryItems)
    .where(and(
      eq(inventoryItems.branchId, input.branchId),
      eq(inventoryItems.isActive, true),
      sql`${inventoryItems.currentQty} <= ${inventoryItems.reorderLevel}`,
    ));
  const [
    orderRows,
    costRows,
    stationRows,
    stationExpenseRows,
    paymentRows,
    [expenseTotal],
    [lowStock],
    stationBreakdownRows,
    topItemsRows,
  ] = await Promise.all([
    orderRowsQuery,
    costRowsQuery,
    stationRowsQuery,
    stationExpenseRowsQuery,
    paymentRowsQuery,
    expenseTotalQuery,
    lowStockQuery,
    stationBreakdownQuery,
    topItemsQuery,
  ]);

  let inventoryCost = 0;
  const costByOrder: Record<string, number> = {};
  let unallocatedInventoryCost = 0;
  for (const row of costRows) {
    const totalCost = Number(row.totalCost || 0);
    inventoryCost += totalCost;
    if (row.relatedOrderId) {
      costByOrder[row.relatedOrderId] = (costByOrder[row.relatedOrderId] ?? 0) + totalCost;
    }
    if (!row.relatedOrderItemId) {
      unallocatedInventoryCost += totalCost;
    }
  }

  const topItems = topItemsRows.map((item) => ({
    item_name: item.item_name,
    quantity: Number(item.quantity ?? 0),
    sales: Number(item.sales ?? 0),
    order_count: Number(item.order_count ?? 0),
  }));

  const stationNames = new Map<string, string>();
  for (const station of stationRows) stationNames.set(station.id, station.name);

  const stationBreakdown = stationBreakdownRows.map((row) => {
    const stationId = row.stationId ?? null;
    const stationName = row.stationName
      ?? (stationId ? stationNames.get(stationId) : null)
      ?? (row.categoryName ? "Unassigned station" : "Historical station attribution unavailable");
    return {
      station_id: stationId,
      station_name: stationName,
      category_name: row.categoryName ?? "Historical category unavailable",
      quantity: Number(row.quantity ?? 0),
      sales: Number(row.sales ?? 0),
      inventory_cost: Number(row.inventoryCost ?? 0),
    };
  });

  const stationCosts = stationExpenseRows.map((row) => ({
    station_id: row.stationId,
    station_name: row.stationId ? (stationNames.get(row.stationId) ?? "Station") : "Shared / unassigned",
    amount: Number(row.total ?? 0),
  }));

  const orderPaymentNet = paymentRows.reduce(
    (sum, payment) => sum + Number(payment.amount || 0),
    0,
  );
  const orderPaymentCollected = paymentRows.reduce(
    (sum, payment) => sum + Math.max(0, Number(payment.amount || 0)),
    0,
  );
  const orderPaymentRefunded = paymentRows.reduce(
    (sum, payment) => sum + Math.abs(Math.min(0, Number(payment.amount || 0))),
    0,
  );
  const paymentMethodsByName = new Map<string, number>();
  for (const payment of paymentRows) {
    const name = payment.method ?? "other";
    paymentMethodsByName.set(name, (paymentMethodsByName.get(name) ?? 0) + Number(payment.amount || 0));
  }

  const summary = {
    orders: orderRows.map((order) => ({
      id: order.id,
      order_no: order.orderNo,
      dining_type: order.diningType,
      status: order.status,
      grand_total: order.grandTotal,
      created_at: order.createdAt.toISOString(),
      customer_name: order.customerName,
    })),
    inventoryCost,
    costByOrder,
    otherCosts: Number(expenseTotal?.total ?? 0),
    stationBreakdown,
    stationCosts,
    unallocatedInventoryCost,
    topItems,
    paymentMethods: [...paymentMethodsByName.entries()].map(([method, amount]) => ({ method, amount })),
    orderPaymentNet,
    orderPaymentCollected,
    orderPaymentRefunded,
    lowStockCount: Number(lowStock?.count ?? 0),
    usageRows: [],
  };
  return summary;
}

export async function getDashboardItemUsage(input: {
  userId: string;
  branchId: string;
  startAt: string;
  endAt: string;
}) {
  await requireBranchRole(input.userId, input.branchId);
  return getItemUsage(input.branchId, input.startAt, input.endAt);
}

async function getItemUsage(branchId: string, startAt: string, endAt: string) {
  const menuUsage = await db
    .select({
      reportType: sql<"menu_item">`'menu_item'`,
      itemId: orderItems.itemId,
      itemName: orderItems.nameSnapshot,
      category: orderItems.categoryNameSnapshot,
      unit: sql<string | null>`null`,
      quantity: sql<string>`coalesce(sum(${orderItems.qty}), 0)`,
      completedQuantity: sql<string>`coalesce(sum(case when ${orders.status} = 'completed' then ${orderItems.qty} else 0 end), 0)`,
      activeQuantity: sql<string>`coalesce(sum(case when ${orders.status} not in ('completed', 'cancelled', 'voided', 'refunded') then ${orderItems.qty} else 0 end), 0)`,
      revenue: sql<string>`coalesce(sum(${orderItems.lineSubtotal} + ${orderItems.addonsTotal}), 0)`,
      cost: sql<string>`0`,
      orderCount: sql<string>`count(distinct ${orders.id})`,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(
      and(
        eq(orders.branchId, branchId),
        gte(orders.createdAt, new Date(startAt)),
        lt(orders.createdAt, new Date(endAt)),
      ),
    )
    .groupBy(orderItems.itemId, orderItems.nameSnapshot, orderItems.categoryNameSnapshot)
    .orderBy(sql`sum(${orderItems.qty}) desc`);

  const inventoryUsage = await db
    .select({
      reportType: sql<"inventory_item">`'inventory_item'`,
      itemId: inventoryMovements.inventoryItemId,
      itemName: inventoryItems.name,
      category: inventoryItems.category,
      unit: inventoryItems.baseUnit,
      quantity: sql<string>`coalesce(sum(abs(${inventoryMovements.quantityDelta})), 0)`,
      completedQuantity: sql<string>`coalesce(sum(abs(${inventoryMovements.quantityDelta})), 0)`,
      activeQuantity: sql<string>`0`,
      revenue: sql<string>`0`,
      cost: sql<string>`coalesce(sum(abs(${inventoryMovements.quantityDelta}) * ${inventoryMovements.unitCost}), 0)`,
      orderCount: sql<string>`count(distinct ${inventoryMovements.relatedOrderId})`,
    })
    .from(inventoryMovements)
    .innerJoin(inventoryItems, eq(inventoryItems.id, inventoryMovements.inventoryItemId))
    .where(
      and(
        eq(inventoryMovements.branchId, branchId),
        eq(inventoryMovements.movementType, "sale"),
        gte(inventoryMovements.createdAt, new Date(startAt)),
        lt(inventoryMovements.createdAt, new Date(endAt)),
      ),
    )
    .groupBy(
      inventoryMovements.inventoryItemId,
      inventoryItems.name,
      inventoryItems.category,
      inventoryItems.baseUnit,
    )
    .orderBy(sql`sum(abs(${inventoryMovements.quantityDelta})) desc`);

  return [...menuUsage, ...inventoryUsage].map((row) => ({
    report_type: row.reportType,
    item_id: row.itemId,
    item_name: row.itemName,
    category: row.category,
    unit: row.unit,
    quantity: Number(row.quantity ?? 0),
    completed_quantity: Number(row.completedQuantity ?? 0),
    active_quantity: Number(row.activeQuantity ?? 0),
    revenue: Number(row.revenue ?? 0),
    cost: Number(row.cost ?? 0),
    order_count: Number(row.orderCount ?? 0),
  }));
}
