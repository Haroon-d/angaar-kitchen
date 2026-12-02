import { and, eq, gte, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db/client.server";
import { orderItems, orders } from "@/db/schema";
import { MANAGER_ROLES, requireBranchRole } from "@/services/authorization.service.server";

export async function getStationSales(input: {
  userId: string;
  branchId: string;
  startAt: string;
  endAt: string;
  businessDayStartTime: string;
}) {
  await requireBranchRole(input.userId, input.branchId, MANAGER_ROLES);

  const [hours = 0, minutes = 0] = input.businessDayStartTime.split(":").map(Number);
  const businessStartMinutes =
    (Number.isFinite(hours) ? hours : 0) * 60 + (Number.isFinite(minutes) ? minutes : 0);
  const businessDate = sql<string>`
    (
      (${orders.createdAt} at time zone 'Asia/Karachi')
      - make_interval(mins => ${businessStartMinutes})
    )::date
  `.as("business_date");

  const orderLines = db
    .select({
      businessDate,
      station: sql<string>`
        case
          when ${orderItems.categoryNameSnapshot} is not null
            then coalesce(${orderItems.stationNameSnapshot}, 'Unassigned')
          else 'Historical attribution unavailable'
        end
      `.as("station"),
      stationKey: sql<string>`
        case
          when ${orderItems.categoryNameSnapshot} is not null
            and ${orderItems.stationIdSnapshot} is not null
            then 'station:' || ${orderItems.stationIdSnapshot}::text || ':'
              || coalesce(${orderItems.stationNameSnapshot}, '')
          when ${orderItems.categoryNameSnapshot} is not null
            then 'unassigned'
          else 'historical-unassigned'
        end
      `.as("station_key"),
      quantity: orderItems.qty,
      sales: sql<string>`${orderItems.lineSubtotal} + ${orderItems.addonsTotal}`.as("sales"),
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(
      and(
        eq(orders.branchId, input.branchId),
        eq(orders.status, "completed"),
        isNull(orderItems.voidedAt),
        gte(orders.createdAt, new Date(input.startAt)),
        lt(orders.createdAt, new Date(input.endAt)),
      ),
    )
    .as("order_lines");

  const rows = await db
    .select({
      business_date: orderLines.businessDate,
      station: sql<string>`coalesce(${orderLines.station}, 'unassigned')`,
      station_key: orderLines.stationKey,
      quantity: sql<string>`coalesce(sum(${orderLines.quantity}), 0)`,
      sales: sql<string>`coalesce(sum(${orderLines.sales}), 0)`,
    })
    .from(orderLines)
    .groupBy(orderLines.businessDate, orderLines.station, orderLines.stationKey)
    .orderBy(orderLines.businessDate, orderLines.station, orderLines.stationKey)
    .catch((error: unknown) => {
      console.error("Station sales aggregation failed:", error);
      throw new Error("Station sales report could not be loaded.");
    });

  return rows.map((row) => ({
    business_date: row.business_date,
    station: row.station,
    station_key: row.station_key,
    quantity: Number(row.quantity),
    sales: Number(row.sales),
  }));
}
