export type TrendGranularity = "hour" | "day" | "week" | "month";

export type DashboardTrendOrder = {
  status: string;
  dining_type: string;
  created_at: string;
  table_label?: string | null;
  grand_total?: number | string | null;
};

export type SalesTrendRow = { label: string; periodLabel: string; sales: number; payments: number };
export type HallTrendRow = { label: string; periodLabel: string; family: number; main: number };
export type DashboardTrendBucket = { bucket_key: string; sales: number; family: number; main: number };

const BUSINESS_DATE_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Karachi",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const BUSINESS_TIME_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Karachi",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function getTrendGranularity(preset: string, startDate: string, endDate: string): TrendGranularity {
  if (preset === "today") return "hour";
  if (preset === "week" || preset === "month") return "day";
  if (preset === "year") return "month";

  const start = new Date(`${startDate}T00:00:00.000Z`);
  const end = new Date(`${endDate}T00:00:00.000Z`);
  const days = Math.max(1, Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1);
  return days <= 1 ? "hour" : days <= 45 ? "day" : days <= 180 ? "week" : "month";
}

function shiftDateInput(value: string, amount: number) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function businessDateForOrder(value: string, startTime: string) {
  const parts = Object.fromEntries(BUSINESS_DATE_FORMATTER.formatToParts(new Date(value)).map((part) => [part.type, part.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return `${parts.hour}:${parts.minute}` < startTime ? shiftDateInput(date, -1) : date;
}

function businessHourIndex(value: string, businessDayStart: string) {
  const parts = Object.fromEntries(BUSINESS_TIME_FORMATTER.formatToParts(new Date(value)).map((part) => [part.type, part.value]));
  const [startHour = 0, startMinute = 0] = businessDayStart.split(":").map(Number);
  let elapsed = Number(parts.hour) * 60 + Number(parts.minute) - startHour * 60 - startMinute;
  if (elapsed < 0) elapsed += 24 * 60;
  return Math.min(23, Math.floor(elapsed / 60));
}

function trendBuckets(startDate: string, endDate: string, mode: TrendGranularity, businessDayStart: string) {
  const start = new Date(`${startDate}T00:00:00.000Z`);
  const end = new Date(`${endDate}T00:00:00.000Z`);
  const buckets: Array<{ key: string; label: string; periodLabel: string }> = [];

  if (mode === "hour") {
    const [startHour = 0, startMinute = 0] = businessDayStart.split(":").map(Number);
    for (let index = 0; index < 24; index += 1) {
      const totalMinutes = startHour * 60 + startMinute + index * 60;
      const hour = Math.floor(totalMinutes / 60) % 24;
      const minute = totalMinutes % 60;
      const label = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
      buckets.push({ key: `${startDate}#${String(index).padStart(2, "0")}`, label, periodLabel: `${startDate} · hour starting ${label}` });
    }
  } else if (mode === "month") {
    const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
    while (cursor <= end) {
      const key = cursor.toISOString().slice(0, 7);
      const label = cursor.toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" });
      buckets.push({ key, label, periodLabel: key });
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
  } else if (mode === "week") {
    const startDay = start.toISOString().slice(0, 10);
    const endDay = end.toISOString().slice(0, 10);
    const firstMonday = shiftDateInput(startDay, -((start.getUTCDay() + 6) % 7));
    for (let monday = firstMonday; monday <= endDay; monday = shiftDateInput(monday, 7)) {
      const weekEnd = shiftDateInput(monday, 6);
      const visibleStart = monday < startDay ? startDay : monday;
      const visibleEnd = weekEnd > endDay ? endDay : weekEnd;
      buckets.push({
        key: monday,
        label: `${visibleStart.slice(5).replace("-", "/")}–${visibleEnd.slice(5).replace("-", "/")}`,
        periodLabel: `${visibleStart} – ${visibleEnd}`,
      });
    }
  } else {
    const cursor = new Date(start);
    while (cursor <= end) {
      const key = cursor.toISOString().slice(0, 10);
      buckets.push({ key, label: key.slice(5).replace("-", "/"), periodLabel: key });
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
  }

  const keyFor = (date: string, hourIndex?: number) => mode === "hour"
    ? `${date}#${String(hourIndex ?? 0).padStart(2, "0")}`
    : mode === "month"
      ? date.slice(0, 7)
      : mode === "week"
        ? shiftDateInput(date, -((new Date(`${date}T00:00:00.000Z`).getUTCDay() + 6) % 7))
        : date;
  return { buckets, keyFor, mode };
}

function trimToRecordedActivity<T>(rows: T[], hasActivity: (row: T) => boolean): T[] {
  const first = rows.findIndex(hasActivity);
  if (first < 0) return [];
  let last = rows.length - 1;
  while (last > first && !hasActivity(rows[last]!)) last -= 1;
  return rows.slice(first, last + 1);
}

export function makeSalesTrend(
  orders: DashboardTrendOrder[],
  paymentRows: { bucket_key: string; amount: number }[],
  startDate: string,
  endDate: string,
  businessDayStart: string,
  granularity: TrendGranularity,
): SalesTrendRow[] {
  const { buckets, keyFor, mode } = trendBuckets(startDate, endDate, granularity, businessDayStart);
  const rows = new Map(buckets.map((bucket) => [bucket.key, { label: bucket.label, periodLabel: bucket.periodLabel, sales: 0, payments: 0 }]));
  for (const order of orders) {
    if (order.status !== "completed") continue;
    const key = keyFor(businessDateForOrder(order.created_at, businessDayStart), mode === "hour" ? businessHourIndex(order.created_at, businessDayStart) : undefined);
    const row = rows.get(key);
    if (row) row.sales += Number(order.grand_total || 0);
  }
  for (const payment of paymentRows) {
    const row = rows.get(payment.bucket_key);
    if (row) row.payments += Number(payment.amount || 0);
  }
  return trimToRecordedActivity([...rows.values()], (row) => row.sales !== 0 || row.payments !== 0);
}

export function makeHallTrend(
  orders: DashboardTrendOrder[],
  startDate: string,
  endDate: string,
  businessDayStart: string,
  granularity: TrendGranularity,
): HallTrendRow[] {
  const { buckets, keyFor, mode } = trendBuckets(startDate, endDate, granularity, businessDayStart);
  const rows = new Map(buckets.map((bucket) => [bucket.key, { label: bucket.label, periodLabel: bucket.periodLabel, family: 0, main: 0 }]));
  for (const order of orders) {
    if (order.dining_type !== "dine_in" || ["cancelled", "voided", "refunded"].includes(order.status)) continue;
    const label = order.table_label?.trim().toLowerCase() ?? "";
    const hall = /^(f[- ]?\d+|family hall)/.test(label) ? "family" : /^(m[- ]?\d+|main hall)/.test(label) ? "main" : null;
    if (!hall) continue;
    const row = rows.get(keyFor(businessDateForOrder(order.created_at, businessDayStart), mode === "hour" ? businessHourIndex(order.created_at, businessDayStart) : undefined));
    if (row) row[hall] += 1;
  }
  return trimToRecordedActivity([...rows.values()], (row) => row.family !== 0 || row.main !== 0);
}

export function makeSalesTrendFromBuckets(
  orderBuckets: DashboardTrendBucket[],
  paymentRows: { bucket_key: string; amount: number }[],
  startDate: string,
  endDate: string,
  businessDayStart: string,
  granularity: TrendGranularity,
): SalesTrendRow[] {
  const { buckets } = trendBuckets(startDate, endDate, granularity, businessDayStart);
  const rows = new Map(buckets.map((bucket) => [bucket.key, {
    label: bucket.label,
    periodLabel: bucket.periodLabel,
    sales: 0,
    payments: 0,
  }]));
  for (const bucket of orderBuckets) {
    const row = rows.get(bucket.bucket_key);
    if (row) row.sales += bucket.sales;
  }
  for (const payment of paymentRows) {
    const row = rows.get(payment.bucket_key);
    if (row) row.payments += payment.amount;
  }
  return trimToRecordedActivity([...rows.values()], (row) => row.sales !== 0 || row.payments !== 0);
}

export function makeHallTrendFromBuckets(
  orderBuckets: DashboardTrendBucket[],
  startDate: string,
  endDate: string,
  businessDayStart: string,
  granularity: TrendGranularity,
): HallTrendRow[] {
  const { buckets } = trendBuckets(startDate, endDate, granularity, businessDayStart);
  const rows = new Map(buckets.map((bucket) => [bucket.key, {
    label: bucket.label,
    periodLabel: bucket.periodLabel,
    family: 0,
    main: 0,
  }]));
  for (const bucket of orderBuckets) {
    const row = rows.get(bucket.bucket_key);
    if (!row) continue;
    row.family += bucket.family;
    row.main += bucket.main;
  }
  return trimToRecordedActivity([...rows.values()], (row) => row.family !== 0 || row.main !== 0);
}
