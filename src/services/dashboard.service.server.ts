import { and, desc, eq, gte, inArray, lt, lte, ne, sql } from "drizzle-orm";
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

  const orderRows = await db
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

  const completedOrderIds = orderRows
    .filter((order) => order.status === "completed")
    .map((order) => order.id);

  const saleMovements = completedOrderIds.length
    ? await db
        .select({
          id: inventoryMovements.id,
          relatedOrderId: inventoryMovements.relatedOrderId,
          relatedOrderItemId: inventoryMovements.relatedOrderItemId,
          quantityDelta: inventoryMovements.quantityDelta,
          unitCost: inventoryMovements.unitCost,
        })
        .from(inventoryMovements)
        .where(
          and(
            eq(inventoryMovements.branchId, input.branchId),
            eq(inventoryMovements.movementType, "sale"),
            inArray(inventoryMovements.relatedOrderId, completedOrderIds),
          ),
        )
    : [];

  const fifoRows = saleMovements.length
    ? await db
        .select({ movementId: inventoryFifoConsumptions.movementId, totalCost: inventoryFifoConsumptions.totalCost })
        .from(inventoryFifoConsumptions)
        .where(inArray(inventoryFifoConsumptions.movementId, saleMovements.map((row) => row.id)))
    : [];
  const fifoCostByMovement = new Map<string, number>();
  for (const row of fifoRows) {
    fifoCostByMovement.set(
      row.movementId,
      (fifoCostByMovement.get(row.movementId) ?? 0) + Number(row.totalCost || 0),
    );
  }

  let inventoryCost = 0;
  const costByOrder: Record<string, number> = {};
  const costByOrderItem: Record<string, number> = {};
  let unallocatedInventoryCost = 0;
  for (const movement of saleMovements) {
    const lineCost = fifoCostByMovement.has(movement.id)
      ? fifoCostByMovement.get(movement.id)!
      : Math.abs(Number(movement.quantityDelta || 0)) * Number(movement.unitCost || 0);
    inventoryCost += lineCost;
    if (movement.relatedOrderId) {
      costByOrder[movement.relatedOrderId] = (costByOrder[movement.relatedOrderId] ?? 0) + lineCost;
    }
    if (movement.relatedOrderItemId) {
      costByOrderItem[movement.relatedOrderItemId] =
        (costByOrderItem[movement.relatedOrderItemId] ?? 0) + lineCost;
    } else {
      unallocatedInventoryCost += lineCost;
    }
  }

  const stationItemRows = input.includeUsage && completedOrderIds.length
    ? await db
        .select({
          id: orderItems.id,
          orderId: orderItems.orderId,
          itemName: orderItems.nameSnapshot,
          stationId: orderItems.stationIdSnapshot,
          stationName: orderItems.stationNameSnapshot,
          categoryName: orderItems.categoryNameSnapshot,
          quantity: orderItems.qty,
          sales: sql<string>`${orderItems.lineSubtotal} + ${orderItems.addonsTotal}`,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orders.id, orderItems.orderId))
        .where(and(eq(orders.branchId, input.branchId), eq(orders.status, "completed"), inArray(orders.id, completedOrderIds)))
    : [];

  const topItemsByName = new Map<string, { item_name: string; quantity: number; sales: number; orderIds: Set<string> }>();
  for (const row of stationItemRows) {
    const item = topItemsByName.get(row.itemName) ?? {
      item_name: row.itemName,
      quantity: 0,
      sales: 0,
      orderIds: new Set<string>(),
    };
    item.quantity += Number(row.quantity || 0);
    item.sales += Number(row.sales || 0);
    item.orderIds.add(row.orderId);
    topItemsByName.set(row.itemName, item);
  }
  const topItems = [...topItemsByName.values()]
    .map(({ orderIds, ...item }) => ({ ...item, order_count: orderIds.size }))
    .sort((a, b) => b.quantity - a.quantity)
    .slice(0, 5);

  const stationNames = new Map<string, string>();
  const stationRows = input.includeUsage
    ? await db.select({ id: stations.id, name: stations.name }).from(stations).where(eq(stations.branchId, input.branchId))
    : [];
  for (const station of stationRows) stationNames.set(station.id, station.name);

  const stationBreakdownByKey = new Map<string, {
    station_id: string | null;
    station_name: string;
    category_name: string;
    quantity: number;
    sales: number;
    inventory_cost: number;
  }>();
  for (const row of stationItemRows) {
    const stationId = row.stationId ?? null;
    const stationName =
      row.stationName ??
      (stationId ? stationNames.get(stationId) : null) ??
      (row.categoryName ? "Unassigned station" : "Historical station attribution unavailable");
    const categoryName = row.categoryName ?? "Historical category unavailable";
    const key = `${stationId ?? stationName}\u0000${categoryName}`;
    const aggregate = stationBreakdownByKey.get(key) ?? {
      station_id: stationId,
      station_name: stationName,
      category_name: categoryName,
      quantity: 0,
      sales: 0,
      inventory_cost: 0,
    };
    aggregate.quantity += Number(row.quantity || 0);
    aggregate.sales += Number(row.sales || 0);
    aggregate.inventory_cost += costByOrderItem[row.id] ?? 0;
    stationBreakdownByKey.set(key, aggregate);
  }

  const stationExpenseRows = input.includeUsage
    ? await db
        .select({ stationId: operationalExpenses.stationId, total: sql<string>`coalesce(sum(${operationalExpenses.amount}), 0)` })
        .from(operationalExpenses)
        .where(and(
          eq(operationalExpenses.branchId, input.branchId),
          gte(operationalExpenses.expenseDate, input.startDate),
          lte(operationalExpenses.expenseDate, input.endDate),
          ne(operationalExpenses.status, "void"),
        ))
        .groupBy(operationalExpenses.stationId)
    : [];
  const stationCosts = stationExpenseRows.map((row) => ({
    station_id: row.stationId,
    station_name: row.stationId ? (stationNames.get(row.stationId) ?? "Station") : "Shared / unassigned",
    amount: Number(row.total ?? 0),
  }));

  const [expenseTotal] = await db
    .select({
      total: sql<string>`coalesce(sum(${operationalExpenses.amount}), 0)`,
    })
    .from(operationalExpenses)
    .where(
      and(
        eq(operationalExpenses.branchId, input.branchId),
        gte(operationalExpenses.expenseDate, input.startDate),
        lte(operationalExpenses.expenseDate, input.endDate),
        ne(operationalExpenses.status, "void"),
      ),
    );

  const paymentRows = completedOrderIds.length
    ? await db
        .select({
          kind: payments.kind,
          method: payments.method,
          amount: payments.amount,
        })
        .from(payments)
        .innerJoin(orders, eq(orders.id, payments.orderId))
        .where(and(eq(orders.branchId, input.branchId), inArray(orders.id, completedOrderIds)))
    : [];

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

  const [lowStock] = await db
    .select({
      count: sql<number>`count(*)::int`,
    })
    .from(inventoryItems)
    .where(
      and(
        eq(inventoryItems.branchId, input.branchId),
        eq(inventoryItems.isActive, true),
        sql`${inventoryItems.currentQty} <= ${inventoryItems.reorderLevel}`,
      ),
    );

  const usageRows = input.includeUsage
    ? await getItemUsage(input.branchId, input.startAt, input.endAt)
    : [];

  return {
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
    stationBreakdown: [...stationBreakdownByKey.values()],
    stationCosts,
    unallocatedInventoryCost,
    topItems,
    paymentMethods: [...paymentMethodsByName.entries()].map(([method, amount]) => ({ method, amount })),
    orderPaymentNet,
    orderPaymentCollected,
    orderPaymentRefunded,
    lowStockCount: Number(lowStock?.count ?? 0),
    usageRows,
  };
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
