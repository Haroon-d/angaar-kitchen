import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { db } from "@/db/client.server";
import { getTrendGranularity } from "@/lib/dashboard-trends";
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
  businessDayStartTime: string;
  datePreset: "today" | "week" | "month" | "year" | "custom";
  includeUsage: boolean;
}) {
  await requireBranchRole(input.userId, input.branchId);

  const trendGranularity = getTrendGranularity(input.datePreset, input.startDate, input.endDate);

  const orderRowsQuery = db
    .select({
      id: orders.id,
      orderNo: orders.orderNo,
      diningType: orders.diningType,
      status: orders.status,
      grandTotal: orders.grandTotal,
      createdAt: orders.createdAt,
      customerName: orders.customerName,
      tableLabel: orders.tableLabel,
    })
    .from(orders)
    .where(
      and(
        eq(orders.branchId, input.branchId),
        gte(orders.createdAt, new Date(input.startAt)),
        lt(orders.createdAt, new Date(input.endAt)),
      ),
    )
    .orderBy(desc(orders.createdAt))
    .limit(12);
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
    .leftJoin(orderItems, eq(orderItems.id, inventoryMovements.relatedOrderItemId))
    .leftJoin(
      inventoryFifoConsumptions,
      eq(inventoryFifoConsumptions.movementId, inventoryMovements.id),
    )
    .where(
      and(
        eq(inventoryMovements.branchId, input.branchId),
        eq(inventoryMovements.movementType, "sale"),
        or(isNull(inventoryMovements.relatedOrderItemId), isNull(orderItems.voidedAt)),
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
  const recentOrderIdsQuery = db
    .select({ id: orders.id })
    .from(orders)
    .where(and(
      eq(orders.branchId, input.branchId),
      gte(orders.createdAt, new Date(input.startAt)),
      lt(orders.createdAt, new Date(input.endAt)),
    ))
    .orderBy(desc(orders.createdAt))
    .limit(12);
  const inventoryCostQuery = db
    .select({ total: sql<string>`coalesce(sum(${movementCosts.lineCost}), 0)` })
    .from(movementCosts);
  const costRowsQuery = db
    .select({
      relatedOrderId: movementCosts.relatedOrderId,
      totalCost: sql<string>`sum(${movementCosts.lineCost})`,
    })
    .from(movementCosts)
    .where(inArray(movementCosts.relatedOrderId, recentOrderIdsQuery))
    .groupBy(movementCosts.relatedOrderId);
  const unallocatedInventoryCostQuery = db
    .select({ total: sql<string>`coalesce(sum(${movementCosts.lineCost}) filter (where ${movementCosts.relatedOrderItemId} is null), 0)` })
    .from(movementCosts);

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
          isNull(orderItems.voidedAt),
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
          isNull(orderItems.voidedAt),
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
        .select({
          method: payments.method,
          amount: sql<string>`coalesce(sum(${payments.amount}), 0)`,
          collected: sql<string>`coalesce(sum(${payments.amount}) filter (where ${payments.amount} > 0), 0)`,
          refunded: sql<string>`coalesce(sum(abs(${payments.amount})) filter (where ${payments.amount} < 0), 0)`,
        })
        .from(payments)
        .innerJoin(orders, eq(orders.id, payments.orderId))
        .where(and(
          eq(orders.branchId, input.branchId),
          eq(orders.status, "completed"),
          gte(orders.createdAt, new Date(input.startAt)),
          lt(orders.createdAt, new Date(input.endAt)),
        ))
        .groupBy(payments.method);
  const [startHour = 0, startMinute = 0] = input.businessDayStartTime.split(":").map(Number);
  const businessDayOffset =
    (Number.isFinite(startHour) ? startHour : 0) * 60 +
    (Number.isFinite(startMinute) ? startMinute : 0);
  const trendMode = trendGranularity;
  const shiftedOrderTime = sql`(${orders.createdAt} at time zone 'Asia/Karachi') - make_interval(mins => ${businessDayOffset})`;
  const orderBucketExpression = trendMode === "hour"
    ? sql<string>`to_char(date_trunc('hour', ${shiftedOrderTime}), 'YYYY-MM-DD#HH24')`
    : trendMode === "week"
      ? sql<string>`to_char(date_trunc('week', ${shiftedOrderTime}), 'YYYY-MM-DD')`
      : trendMode === "month"
        ? sql<string>`to_char(date_trunc('month', ${shiftedOrderTime}), 'YYYY-MM')`
        : sql<string>`to_char((${shiftedOrderTime})::date, 'YYYY-MM-DD')`;
  const orderBucket = orderBucketExpression.as("bucket_key");
  const orderTrendQuery = db
    .select({
      bucketKey: orderBucket,
      sales: sql<string>`coalesce(sum(${orders.grandTotal}) filter (where ${orders.status} = 'completed'), 0)`,
      completedCount: sql<number>`count(*) filter (where ${orders.status} = 'completed')::int`,
      openCount: sql<number>`count(*) filter (where ${orders.status} not in ('completed', 'cancelled', 'voided', 'refunded'))::int`,
      family: sql<number>`count(*) filter (where ${orders.diningType} = 'dine_in' and ${orders.status} not in ('cancelled', 'voided', 'refunded') and lower(trim(coalesce(${orders.tableLabel}, ''))) ~ '^(f[- ]?[0-9]+|family hall)')::int`,
      main: sql<number>`count(*) filter (where ${orders.diningType} = 'dine_in' and ${orders.status} not in ('cancelled', 'voided', 'refunded') and lower(trim(coalesce(${orders.tableLabel}, ''))) ~ '^(m[- ]?[0-9]+|main hall)')::int`,
    })
    .from(orders)
    .where(and(
      eq(orders.branchId, input.branchId),
      gte(orders.createdAt, new Date(input.startAt)),
      lt(orders.createdAt, new Date(input.endAt)),
    ))
    .groupBy(orderBucket)
    .orderBy(orderBucket);
  const shiftedPaymentTime = sql`(${payments.paidAt} at time zone 'Asia/Karachi') - make_interval(mins => ${businessDayOffset})`;
  const paymentBucketExpression = trendMode === "hour"
    ? sql<string>`to_char(date_trunc('hour', ${shiftedPaymentTime}), 'YYYY-MM-DD#HH24')`
    : trendMode === "week"
      ? sql<string>`to_char(date_trunc('week', ${shiftedPaymentTime}), 'YYYY-MM-DD')`
      : trendMode === "month"
        ? sql<string>`to_char(date_trunc('month', ${shiftedPaymentTime}), 'YYYY-MM')`
        : sql<string>`to_char((${shiftedPaymentTime})::date, 'YYYY-MM-DD')`;
  const paymentBucket = paymentBucketExpression
    .as("bucket_key");
  const paymentTrendQuery = db
    .select({
      bucketKey: paymentBucket,
      amount: sql<string>`coalesce(sum(${payments.amount}), 0)`,
    })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    .where(and(
      eq(orders.branchId, input.branchId),
      ne(payments.kind, "void_adjustment"),
      gte(payments.paidAt, new Date(input.startAt)),
      lt(payments.paidAt, new Date(input.endAt)),
    ))
    .groupBy(paymentBucket)
    .orderBy(paymentBucket);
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
    orderTrendRows,
    costRows,
    [inventoryCostRow],
    [unallocatedInventoryCostRow],
    stationRows,
    stationExpenseRows,
    paymentRows,
    [expenseTotal],
    [lowStock],
    stationBreakdownRows,
    topItemsRows,
    paymentTrendRows,
  ] = await Promise.all([
    orderRowsQuery,
    orderTrendQuery,
    costRowsQuery,
    inventoryCostQuery,
    unallocatedInventoryCostQuery,
    stationRowsQuery,
    stationExpenseRowsQuery,
    paymentRowsQuery,
    expenseTotalQuery,
    lowStockQuery,
    stationBreakdownQuery,
    topItemsQuery,
    paymentTrendQuery,
  ]);

  const inventoryCost = Number(inventoryCostRow?.total ?? 0);
  const costByOrder: Record<string, number> = {};
  const unallocatedInventoryCost = Number(unallocatedInventoryCostRow?.total ?? 0);
  for (const row of costRows) {
    const totalCost = Number(row.totalCost || 0);
    if (row.relatedOrderId) {
      costByOrder[row.relatedOrderId] = (costByOrder[row.relatedOrderId] ?? 0) + totalCost;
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

  const orderPaymentNet = paymentRows.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
  const orderPaymentCollected = paymentRows.reduce((sum, payment) => sum + Number(payment.collected || 0), 0);
  const orderPaymentRefunded = paymentRows.reduce((sum, payment) => sum + Number(payment.refunded || 0), 0);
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
      table_label: order.tableLabel,
    })),
    inventoryCost,
    costByOrder,
    otherCosts: Number(expenseTotal?.total ?? 0),
    stationBreakdown,
    stationCosts,
    unallocatedInventoryCost,
    topItems,
    paymentMethods: [...paymentMethodsByName.entries()].map(([method, amount]) => ({ method, amount })),
    paymentTrend: paymentTrendRows.map((row) => ({
      bucket_key: row.bucketKey,
      amount: Number(row.amount ?? 0),
    })),
    orderTrend: orderTrendRows.map((row) => ({
      bucket_key: row.bucketKey,
      sales: Number(row.sales ?? 0),
      family: Number(row.family ?? 0),
      main: Number(row.main ?? 0),
    })),
    completedCount: orderTrendRows.reduce((sum, row) => sum + Number(row.completedCount ?? 0), 0),
    completedRevenue: orderTrendRows.reduce((sum, row) => sum + Number(row.sales ?? 0), 0),
    openOrderCount: orderTrendRows.reduce((sum, row) => sum + Number(row.openCount ?? 0), 0),
    trendGranularity,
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
        isNull(orderItems.voidedAt),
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
