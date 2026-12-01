import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Banknote,
  Receipt,
  TrendingUp,
  ChefHat,
  Plus,
  Package,
  RotateCcw,
  WalletCards,
  Coins,
  Percent,
  Activity,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { POSTGRES_SESSION_STORAGE_KEY } from "@/integrations/postgres/auth-middleware";
import { appDb as supabase } from "@/lib/app-db";
import { useActiveBranch } from "@/hooks/use-active-branch";
import { useAuth, useMyRoles, isAdmin, isManager } from "@/hooks/use-auth";
import { isPostgresAuthEnabled } from "@/lib/auth-backend";
import {
  getTrendGranularity,
  makeHallTrend,
  makeHallTrendFromBuckets,
  makeSalesTrend,
  makeSalesTrendFromBuckets,
  type HallTrendRow,
  type SalesTrendRow,
} from "@/lib/dashboard-trends";
import { getDashboardItemUsagePostgres, getDashboardSummaryPostgres } from "@/lib/dashboard.postgres.functions";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  formatMoney,
  formatDate,
  formatPakistanDateLabel,
  businessDateInputValue,
  businessDateRangeUtcBounds,
} from "@/lib/format";
import { useState } from "react";

export const Route = createFileRoute("/_authenticated/dashboard")({ component: DashboardPage });

const TERMINAL_ORDER_STATUSES = ["completed", "cancelled", "voided", "refunded"];

type UsageReportRow = {
  report_type: "menu_item" | "inventory_item";
  item_id: string | null;
  item_name: string;
  category: string | null;
  unit: string | null;
  quantity: number;
  completed_quantity: number;
  active_quantity: number;
  revenue: number;
  cost: number;
  order_count: number;
};

type DashboardOrderRow = {
  id: string;
  order_no: string;
  dining_type: string;
  status: string;
  grand_total: number | string | null;
  created_at: string;
  customer_name: string | null;
  table_label?: string | null;
};

type DashboardExpenseRow = {
  amount: number | string | null;
};

function DashboardPage() {
  const { branch, restaurant } = useActiveBranch();
  const { session } = useAuth();
  const { data: roles } = useMyRoles();
  const admin = isAdmin(roles);
  const manager = isManager(roles);
  const postgresEnabled = isPostgresAuthEnabled();
  const symbol = restaurant?.currency_symbol ?? "Rs";
  const nav = useNavigate();

  const businessDayStart =
    ((branch as { business_day_start_time?: string } | null)?.business_day_start_time ?? "10:00").slice(0, 5);
  const todayValue = businessDateInputValue(businessDayStart);
  // Start with the current year so a newly restored or newly installed workspace
  // shows its existing recorded activity instead of an empty current day.
  const yearStart = `${todayValue.slice(0, 4)}-01-01`;
  const [startDate, setStartDate] = useState<string>(yearStart);
  const [endDate, setEndDate] = useState<string>(todayValue);
  const [includeInventoryCost, setIncludeInventoryCost] = useState(false);
  const [includeExpenses, setIncludeExpenses] = useState(true);
  const [datePreset, setDatePreset] = useState("year");
  const trendGranularity = getTrendGranularity(datePreset, startDate, endDate);

  const todayQ = useQuery({
    queryKey: ["dashboard-today", branch?.id, startDate, endDate, businessDayStart, datePreset, trendGranularity],
    enabled: !!branch && (!postgresEnabled || !!session),
    staleTime: 30_000,
    refetchInterval: startDate === todayValue && endDate === todayValue ? 60_000 : false,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const bounds = businessDateRangeUtcBounds(startDate, endDate, businessDayStart);
      if (postgresEnabled) {
        return getDashboardSummaryPostgres({
          data: {
            branchId: branch!.id,
            startAt: bounds.start,
            endAt: bounds.end,
            startDate,
            endDate,
            businessDayStartTime: businessDayStart,
            datePreset: datePreset as "today" | "week" | "month" | "year" | "custom",
            includeUsage: admin || manager,
          },
          headers: authHeaders(session?.access_token ?? readPostgresToken()),
        });
      }

      const { data, error } = await supabase
        .from("orders")
        .select(
          `
          id, order_no, dining_type, status, grand_total, created_at, customer_name, table_label
        `,
        )
        .eq("branch_id", branch!.id)
        .gte("created_at", bounds.start)
        .lt("created_at", bounds.end)
        .order("created_at", { ascending: false });
      if (error) throw error;

      const orders = (data ?? []) as DashboardOrderRow[];
      const completedOrderIds = orders.filter((o) => o.status === "completed").map((o) => o.id);

      let inventoryCost = 0;
      const costByOrder: Record<string, number> = {};
      if (completedOrderIds.length > 0) {
        const { data: movements, error: movementError } = await supabase
          .from("inventory_movements")
          .select("related_order_id, quantity_delta, unit_cost")
          .eq("branch_id", branch!.id)
          .eq("movement_type", "sale")
          .in("related_order_id", completedOrderIds);
        if (movementError) throw movementError;
        for (const movement of movements ?? []) {
          const lineCost =
            Math.abs(Number(movement.quantity_delta || 0)) * Number(movement.unit_cost || 0);
          inventoryCost += lineCost;
          if (movement.related_order_id) {
            costByOrder[movement.related_order_id] =
              (costByOrder[movement.related_order_id] ?? 0) + lineCost;
          }
        }
      }

      const { data: expenses, error: expensesError } = await supabase
        .from("operational_expenses")
        .select("amount")
        .eq("branch_id", branch!.id)
        .gte("expense_date", startDate)
        .lte("expense_date", endDate)
        .neq("status", "void");
      if (expensesError) throw expensesError;

      const otherCosts = ((expenses ?? []) as DashboardExpenseRow[]).reduce(
        (sum: number, expense: DashboardExpenseRow) => sum + Number(expense.amount || 0),
        0,
      );

      return {
        orders,
        inventoryCost,
        costByOrder,
        otherCosts,
        stationBreakdown: [],
        stationCosts: [],
        unallocatedInventoryCost: inventoryCost,
        topItems: [],
        paymentMethods: [],
        paymentTrend: [],
        orderPaymentNet: 0,
        orderPaymentCollected: 0,
        orderPaymentRefunded: 0,
        lowStockCount: 0,
        usageRows: [],
      };
    },
  });
  const lowStockQ = useQuery({
    queryKey: ["dashboard-low-stock", branch?.id],
    enabled: !!branch && !postgresEnabled,
    queryFn: async () => {
      const { count, error } = await supabase
        .from("inventory_low_stock")
        .select("id", { count: "exact", head: true })
        .eq("branch_id", branch!.id);
      if (error) throw error;
      return count ?? 0;
    },
  });
  const usageQ = useQuery({
    queryKey: ["item-usage-report", branch?.id, startDate, endDate, businessDayStart],
    enabled: !!branch && (admin || manager) && (!postgresEnabled || !!session),
    queryFn: async () => {
      const bounds = businessDateRangeUtcBounds(startDate, endDate, businessDayStart);
      if (postgresEnabled) {
        const rows = await getDashboardItemUsagePostgres({
          data: {
            branchId: branch!.id,
            startAt: bounds.start,
            endAt: bounds.end,
          },
          headers: authHeaders(session?.access_token ?? readPostgresToken()),
        });
        return toUsageReportRows(rows);
      }
      const rpcCall = supabase.rpc.bind(supabase) as unknown as (
        fn: string,
        args: Record<string, unknown>,
      ) => Promise<{ data: unknown; error: { message?: string } | null }>;
      const { data, error } = await rpcCall("get_item_usage_report", {
        _branch_id: branch!.id,
        _start_at: bounds.start,
        _end_at: bounds.end,
      });
      if (error) throw error;
      return toUsageReportRows(data);
    },
  });

  const orders = todayQ.data?.orders ?? [];
  const completed = orders.filter((o) => o.status === "completed");
  const open = orders.filter((o) => !TERMINAL_ORDER_STATUSES.includes(o.status));
  const postgresSummary = todayQ.data && "completedCount" in todayQ.data ? todayQ.data : undefined;
  const completedCount = postgresEnabled ? Number(postgresSummary?.completedCount ?? 0) : completed.length;
  const revenue = postgresEnabled
    ? Number(postgresSummary?.completedRevenue ?? 0)
    : completed.reduce((sum, order) => sum + Number(order.grand_total || 0), 0);
  const openCount = postgresEnabled ? Number(postgresSummary?.openOrderCount ?? 0) : open.length;
  const avg = completedCount ? revenue / completedCount : 0;

  const inventoryCost = todayQ.data?.inventoryCost ?? 0;
  const otherCosts = todayQ.data?.otherCosts ?? 0;
  const orderPaymentNet = todayQ.data?.orderPaymentNet ?? 0;
  const orderPaymentRefunded = todayQ.data?.orderPaymentRefunded ?? 0;
  const collectionGap = orderPaymentNet - revenue;
  const totalCosts = (includeInventoryCost ? inventoryCost : 0) + (includeExpenses ? otherCosts : 0);
  const totalProfit = revenue - totalCosts;
  const profitMargin = revenue > 0 ? (totalProfit / revenue) * 100 : 0;
  const costByOrder = todayQ.data?.costByOrder ?? {};
  const stationBreakdown = todayQ.data?.stationBreakdown ?? [];
  const stationCosts = todayQ.data?.stationCosts ?? [];
  const unallocatedInventoryCost = todayQ.data?.unallocatedInventoryCost ?? 0;
  const topItems = todayQ.data?.topItems ?? [];
  const paymentMethods = todayQ.data?.paymentMethods ?? [];
  const lowStockCount = postgresEnabled ? (todayQ.data?.lowStockCount ?? 0) : (lowStockQ.data ?? 0);
  const usageRows = usageQ.data ?? [];
  const menuUsage = usageRows.filter((row) => row.report_type === "menu_item");
  const inventoryUsage = usageRows.filter((row) => row.report_type === "inventory_item");
  const effectiveGranularity = postgresSummary?.trendGranularity ?? trendGranularity;
  const salesTrend = postgresSummary
    ? makeSalesTrendFromBuckets(postgresSummary.orderTrend ?? [], postgresSummary.paymentTrend ?? [], startDate, endDate, businessDayStart, effectiveGranularity)
    : makeSalesTrend(orders, [], startDate, endDate, businessDayStart, effectiveGranularity);
  const hallTrend = postgresSummary
    ? makeHallTrendFromBuckets(postgresSummary.orderTrend ?? [], startDate, endDate, businessDayStart, effectiveGranularity)
    : makeHallTrend(orders, startDate, endDate, businessDayStart, effectiveGranularity);

  const handleResetDates = () => {
    const dateStr = businessDateInputValue(businessDayStart);
    setStartDate(dateStr);
    setEndDate(dateStr);
    setDatePreset("today");
  };

  const applyDatePreset = (preset: "today" | "week" | "month" | "year") => {
    const end = todayValue;
    const weekday = new Date(`${end}T00:00:00Z`).getUTCDay();
    const start = preset === "today"
      ? end
      : preset === "week"
        ? shiftDateInput(end, -((weekday + 6) % 7))
        : preset === "month"
          ? `${end.slice(0, 7)}-01`
          : `${end.slice(0, 4)}-01-01`;
    setStartDate(start);
    setEndDate(end);
    setDatePreset(preset);
  };

  const isToday = startDate === endDate && startDate === todayValue;

  if (!branch) {
    return (
      <div className="p-6 sm:p-10">
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            Angaar Kitchen location is being prepared. Please refresh in a moment.
          </CardContent>
        </Card>
      </div>
    );
  }

  if (todayQ.isLoading) {
    return (
      <div className="ak-dashboard min-h-full p-4 sm:p-5 lg:p-6">
        <Card>
          <CardContent className="py-10 text-center">
            <p className="font-semibold">Loading dashboard figures…</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Waiting for this branch&apos;s sales and cost data.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const reportingError = todayQ.isError
    || (!postgresEnabled && lowStockQ.isError)
    || (!postgresEnabled && (admin || manager) && usageQ.isError);
  if (reportingError) {
    return (
      <div className="ak-dashboard min-h-full p-4 sm:p-5 lg:p-6">
        <Card className="border-destructive/35">
          <CardContent className="flex flex-wrap items-center justify-between gap-4 py-6">
            <div>
              <p className="font-semibold">Dashboard data could not be loaded</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Figures are hidden so a database or reporting error is not shown as zero sales or costs.
              </p>
            </div>
            <Button
              variant="outline"
              onClick={() => void Promise.all([todayQ.refetch(), lowStockQ.refetch(), usageQ.refetch()])}
            >
              Retry
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="ak-dashboard min-h-full space-y-2 p-3 sm:p-3 lg:p-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div>
          <h1 className="font-sans text-2xl font-bold leading-tight tracking-tight">Dashboard</h1>
          <p className="mt-1 text-sm text-muted-foreground">Financial &amp; Operations Overview · {branch.name} · {startDate === endDate ? formatPakistanDateLabel(startDate, { weekday: "long", day: "numeric", month: "long" }) : `${formatPakistanDateLabel(startDate)} to ${formatPakistanDateLabel(endDate)}`}</p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
            {(["today", "week", "month", "year"] as const).map((preset) => (
              <Button key={preset} size="sm" className="h-8 px-2.5" variant={datePreset === preset ? "default" : "outline"} onClick={() => applyDatePreset(preset)}>
                {preset === "today" ? "Today" : preset === "week" ? "This week" : preset === "month" ? "This month" : "This year"}
              </Button>
            ))}
            <Button size="sm" className="h-8 px-2.5" variant={datePreset === "custom" ? "default" : "outline"} onClick={() => setDatePreset("custom")}>Custom</Button>
            {datePreset === "custom" && <>
              <div><Label htmlFor="start-date" className="sr-only">From date</Label><Input className="h-8 w-[142px] px-2 text-xs" id="start-date" type="date" aria-label="From date" value={startDate} max={endDate} onChange={(event) => { setStartDate(event.target.value); setDatePreset("custom"); }} /></div>
              <div><Label htmlFor="end-date" className="sr-only">To date</Label><Input className="h-8 w-[142px] px-2 text-xs" id="end-date" type="date" aria-label="To date" value={endDate} min={startDate} onChange={(event) => { setEndDate(event.target.value); setDatePreset("custom"); }} /></div>
              <Button variant="ghost" size="icon" onClick={handleResetDates} aria-label="Reset date range" className="h-8 w-8"><RotateCcw className="h-4 w-4" /></Button>
            </>}
            <Button asChild size="sm" className="ml-1 h-8 shadow-sm"><Link to="/pos"><Plus className="mr-1.5 h-4 w-4" />New order</Link></Button>
        </div>
      </div>

      {admin && (
        <Card className="dashboard-cost-selector">
          <CardContent className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-1.5">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <p className="text-xs font-semibold" title="Billed order totals include taxes, delivery, and service charges.">Include in total costs</p>
              <p className="text-[11px] text-muted-foreground">Estimated profit = billed sales less selected tracked costs.</p>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-1">
              <label className="flex cursor-pointer items-center gap-2 text-xs"><Switch checked={includeInventoryCost} onCheckedChange={setIncludeInventoryCost} /><span>Inventory / food cost <span className="text-muted-foreground">({formatMoney(inventoryCost, symbol)})</span></span></label>
              <label className="flex cursor-pointer items-center gap-2 text-xs"><Switch checked={includeExpenses} onCheckedChange={setIncludeExpenses} /><span>Operating expenses <span className="text-muted-foreground">({formatMoney(otherCosts, symbol)})</span></span></label>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="ak-dashboard-kpis grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <Stat icon={Banknote} label={`Billed sales ${isToday ? "today" : "in period"}`} value={formatMoney(revenue, symbol)} highlight />
        {admin && <Stat icon={Coins} label="Total costs" value={formatMoney(totalCosts, symbol)} to="/expenses" />}
        {admin && <Stat icon={TrendingUp} label="Estimated profit" value={formatMoney(totalProfit, symbol)} />}
        {admin && <Stat icon={Percent} label="Estimated margin" value={`${profitMargin.toFixed(1)}%`} />}
        {!admin && <Stat icon={TrendingUp} label="Average ticket" value={formatMoney(avg, symbol)} />}
      </div>

      <div className="ak-dashboard-secondary-kpis grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {admin && postgresEnabled && <Stat icon={WalletCards} label="Collected sales" value={formatMoney(orderPaymentNet, symbol)} to="/expenses" highlight={orderPaymentRefunded > 0} />}
        {admin && !postgresEnabled && <Stat icon={TrendingUp} label="Average ticket" value={formatMoney(avg, symbol)} />}
        <Stat icon={Receipt} label="Orders completed" value={String(completedCount)} to="/orders" />
        <Stat icon={ChefHat} label="Open tickets" value={String(openCount)} to="/orders" highlight={openCount > 0} />
        <Stat icon={Package} label="Low stock items" value={String(lowStockCount)} to="/inventory" highlight={lowStockCount > 0} />
      </div>

      {(admin || manager) && (
        <>
          <div className="grid min-w-0 gap-3 xl:grid-cols-12">
            <div className="min-w-0 xl:col-span-7"><SalesTrendChart rows={salesTrend} symbol={symbol} /></div>
            <div className="min-w-0 xl:col-span-5"><StationSalesDonut rows={stationBreakdown} symbol={symbol} /></div>
          </div>
          <div className="grid min-w-0 gap-3 xl:grid-cols-12">
            <div className="min-w-0 xl:col-span-7"><HallOrdersTrendChart rows={hallTrend} /></div>
            <div className="min-w-0 xl:col-span-5"><TopSellingDishes rows={topItems} symbol={symbol} /></div>
          </div>
          {admin && <StationPerformance rows={stationBreakdown} stationCosts={stationCosts} unallocatedInventoryCost={unallocatedInventoryCost} includeInventoryCost={includeInventoryCost} includeExpenses={includeExpenses} symbol={symbol} />}
          {admin && <div className="grid gap-3 xl:grid-cols-3">
            <FinancialBreakdown inventoryCost={inventoryCost} expenses={otherCosts} profit={totalProfit} includeInventoryCost={includeInventoryCost} includeExpenses={includeExpenses} selectedCosts={totalCosts} symbol={symbol} />
            <PaymentMethodsCard rows={paymentMethods} symbol={symbol} />
            <OperationsHighlights lowStockCount={lowStockCount} openOrders={openCount} collectionGap={postgresEnabled ? collectionGap : undefined} symbol={symbol} />
          </div>}
          {!admin && <OperationsHighlights lowStockCount={lowStockCount} openOrders={openCount} symbol={symbol} />}
        </>
      )}

      {(admin || manager) && (
        <Card>
          <CardHeader className="space-y-1">
            <CardTitle className="text-lg">Item accountability</CardTitle>
            <p className="text-sm text-muted-foreground">
              Sold menu quantities and stock consumed in this period. Active quantities are still
              open, placed, preparing, ready, or served, so they need payment follow-up.
            </p>
          </CardHeader>
          <CardContent className="grid gap-6 lg:grid-cols-2">
            <UsageTable
              title="Menu items sold or in progress"
              emptyText="No menu items moved in this period."
              loading={usageQ.isLoading}
              rows={menuUsage}
              metricLabel="Qty"
              moneyLabel="Sales"
              symbol={symbol}
              showMoney
            />
            <UsageTable
              title="Inventory consumed"
              emptyText="No recipe stock consumed in this period."
              loading={usageQ.isLoading}
              rows={inventoryUsage}
              metricLabel="Used"
              moneyLabel="Cost"
              symbol={symbol}
              showMoney={admin}
            />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <CardTitle className="text-lg">Recent orders</CardTitle>
          <Button variant="ghost" size="sm" asChild>
            <Link to="/pos">Open POS</Link>
          </Button>
        </CardHeader>
        <CardContent>
          {orders.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              No orders {isToday ? "yet today" : "in this period"}.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <tr className="border-b border-border/70">
                    <th className="py-3 pr-4">Order</th>
                    <th className="pr-4">Type</th>
                    <th className="pr-4">Customer</th>
                    <th className="pr-4">Status</th>
                    <th className="pr-4">Time</th>
                    <th className="text-right">Total</th>
                    {admin && <th className="text-right">Billed less stock cost</th>}
                  </tr>
                </thead>
                <tbody>
                  {orders.slice(0, 12).map((o) => {
                    const profit =
                      o.status === "completed"
                        ? Number(o.grand_total || 0) - Number(costByOrder[o.id] || 0)
                        : 0;
                    return (
                      <tr
                        key={o.id}
                        onClick={() =>
                          nav({
                            to: "/receipt/$orderId",
                            params: { orderId: o.id },
                            search: { placed: false },
                          })
                        }
                        className="cursor-pointer border-b border-border/45 hover:bg-muted/35"
                      >
                        <td className="py-3 pr-4 font-mono text-xs text-foreground">
                          {o.order_no}
                        </td>
                        <td className="pr-4 capitalize">{o.dining_type.replace("_", " ")}</td>
                        <td className="pr-4">{o.customer_name ?? "-"}</td>
                        <td className="pr-4">
                          <StatusPill status={o.status} />
                        </td>
                        <td className="pr-4 text-muted-foreground">{formatDate(o.created_at)}</td>
                        <td className="text-right font-mono">
                          {formatMoney(o.grand_total, symbol)}
                        </td>
                        {admin && (
                          <td className="text-right font-mono">{formatMoney(profit, symbol)}</td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function UsageTable({
  title,
  emptyText,
  loading,
  rows,
  metricLabel,
  moneyLabel,
  symbol,
  showMoney,
}: {
  title: string;
  emptyText: string;
  loading: boolean;
  rows: UsageReportRow[];
  metricLabel: string;
  moneyLabel: string;
  symbol: string;
  showMoney: boolean;
}) {
  return (
    <div className="min-w-0">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="font-semibold">{title}</h2>
        <span className="rounded-md bg-secondary px-2 py-1 text-xs text-muted-foreground">
          Top {rows.length}
        </span>
      </div>
      {rows.length === 0 ? (
        <div className="rounded-md border border-border/70 py-10 text-center text-sm text-muted-foreground">
          {loading ? "Loading item details…" : emptyText}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-md border border-border/70">
          <table className="w-full text-sm">
            <thead className="bg-muted/25 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Item</th>
                <th className="px-3 py-2 text-right">{metricLabel}</th>
                <th className="px-3 py-2 text-right">Completed</th>
                <th className="px-3 py-2 text-right">Active</th>
                {showMoney && <th className="px-3 py-2 text-right">{moneyLabel}</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={`${row.report_type}-${row.item_id ?? row.item_name}-${row.category ?? "uncategorized"}-${row.item_name}`}
                  className="border-t border-border/50"
                >
                  <td className="min-w-[180px] px-3 py-2">
                    <div className="font-medium">{row.item_name}</div>
                    <div className="text-xs text-muted-foreground">
                      {row.category ?? "Uncategorized"} · {row.order_count} orders
                    </div>
                  </td>
                  <td className="px-3 py-2 text-right font-mono">
                    {formatQuantity(row.quantity, row.unit)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-success">
                    {formatQuantity(row.completed_quantity, row.unit)}
                  </td>
                  <td
                    className={`px-3 py-2 text-right font-mono ${
                      row.active_quantity > 0 ? "text-primary" : "text-muted-foreground"
                    }`}
                  >
                    {formatQuantity(row.active_quantity, row.unit)}
                  </td>
                  {showMoney && (
                    <td className="px-3 py-2 text-right font-mono">
                      {formatMoney(
                        row.report_type === "menu_item" ? row.revenue : row.cost,
                        symbol,
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function formatQuantity(value: number, unit?: string | null) {
  const normalized = Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(2);
  const trimmed = normalized.replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
  return unit && unit !== "qty" ? `${trimmed} ${unit}` : trimmed;
}

function toUsageReportRows(data: unknown): UsageReportRow[] {
  if (!Array.isArray(data)) return [];
  return data.map((raw) => {
    const row = raw as Partial<Record<keyof UsageReportRow, unknown>>;
    return {
      report_type: row.report_type === "inventory_item" ? "inventory_item" : "menu_item",
      item_id: typeof row.item_id === "string" ? row.item_id : null,
      item_name: typeof row.item_name === "string" ? row.item_name : "Unknown item",
      category: typeof row.category === "string" ? row.category : null,
      unit: typeof row.unit === "string" ? row.unit : null,
      quantity: Number(row.quantity || 0),
      completed_quantity: Number(row.completed_quantity || 0),
      active_quantity: Number(row.active_quantity || 0),
      revenue: Number(row.revenue || 0),
      cost: Number(row.cost || 0),
      order_count: Number(row.order_count || 0),
    };
  });
}

function authHeaders(token: string | null | undefined): HeadersInit {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

type StationBreakdownRow = {
  station_id: string | null;
  station_name: string;
  category_name: string;
  quantity: number;
  sales: number;
  inventory_cost: number;
};

type StationCostRow = { station_id: string | null; station_name: string; amount: number };

type TopItemRow = { item_name: string; quantity: number; sales: number; order_count: number };
type PaymentMethodRow = { method: string; amount: number };
const CHART_COLORS = ["#7f1d32", "#e7a73d", "#6c6584", "#c8832e", "#9aa3b0", "#ba5c38", "#3d806c"];

function StationSalesDonut({ rows, symbol }: { rows: StationBreakdownRow[]; symbol: string }) {
  const dataMap = new Map<string, { name: string; sales: number }>();
  for (const row of rows) {
    if (!row.station_id) continue;
    const value = dataMap.get(row.station_id) ?? { name: row.station_name, sales: 0 };
    value.sales += row.sales;
    dataMap.set(row.station_id, value);
  }
  const data = [...dataMap.values()].sort((a, b) => b.sales - a.sales);
  const total = data.reduce((sum, row) => sum + row.sales, 0);
  return <Card className="dashboard-chart-card h-full"><CardHeader className="pb-1"><CardTitle className="text-base">Station sales mix</CardTitle><p className="text-xs text-muted-foreground">Order-time station snapshots; historical sales stay unassigned</p></CardHeader><CardContent>
    {data.length ? <div className="grid min-h-[245px] min-w-0 grid-cols-1 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]">
      <div className="relative h-[230px]"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={data} dataKey="sales" nameKey="name" innerRadius={67} outerRadius={100} paddingAngle={3} stroke="none">{data.map((entry, index) => <Cell key={entry.name} fill={CHART_COLORS[index % CHART_COLORS.length]} />)}</Pie><Tooltip formatter={(value) => formatMoney(Number(value), symbol)} /></PieChart></ResponsiveContainer><div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"><span className="text-[10px] uppercase tracking-wide text-muted-foreground">Attributed</span><strong className="text-sm">{formatMoney(total, symbol)}</strong></div></div>
      <div className="space-y-3">{data.slice(0, 6).map((entry, index) => <div key={entry.name} className="flex items-center gap-2 text-xs"><span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: CHART_COLORS[index % CHART_COLORS.length] }} /><span className="min-w-0 flex-1 truncate font-medium">{entry.name}</span><span className="font-mono text-foreground">{total ? `${(entry.sales / total * 100).toFixed(1)}%` : "0%"}</span></div>)}</div>
    </div> : <div className="flex min-h-[245px] flex-col items-center justify-center gap-2 px-4 text-center"><span className="text-sm font-medium">No station-attributed sales yet</span><span className="max-w-sm text-xs text-muted-foreground">New orders will appear after their menu categories are assigned to a station. Older orders remain unchanged.</span></div>}
  </CardContent></Card>;
}

function TopSellingDishes({ rows, symbol }: { rows: TopItemRow[]; symbol: string }) {
  return <Card className="min-w-0"><CardHeader className="flex-row flex-wrap items-center justify-between gap-2 pb-2"><div><CardTitle className="text-base">Top selling dishes</CardTitle><p className="mt-1 text-xs text-muted-foreground">Completed orders</p></div><Link to="/orders" className="text-xs font-semibold text-primary">View orders →</Link></CardHeader><CardContent>
    {rows.length ? <ol className="divide-y divide-border/60">{rows.map((row, index) => <li key={`${row.item_name}-${index}`} className="flex items-center gap-2 py-3"><span className="w-5 text-xs text-muted-foreground">{index + 1}</span><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{row.item_name}</p><p className="text-xs text-muted-foreground">{row.order_count} orders · {formatQuantity(row.quantity)} items</p></div><span className="whitespace-nowrap text-xs font-mono">{formatMoney(row.sales, symbol)}</span></li>)}</ol> : <div className="flex h-[210px] items-center justify-center text-center text-sm text-muted-foreground">No completed menu-item sales in this period.</div>}
  </CardContent></Card>;
}

function SalesTrendChart({ rows, symbol }: { rows: SalesTrendRow[]; symbol: string }) {
  return <Card className="dashboard-chart-card h-full"><CardHeader className="pb-1"><CardTitle className="text-base">Sales &amp; payments</CardTitle><p className="text-xs text-muted-foreground">Billed order sales compared with payments received by business day</p></CardHeader><CardContent>
    {rows.length ? <div className="h-[250px]"><ResponsiveContainer width="100%" height="100%"><LineChart data={rows} margin={{ top: 12, right: 16, left: -8, bottom: 4 }}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="label" tick={{ fontSize: 10 }} minTickGap={18} /><YAxis tick={{ fontSize: 10 }} tickFormatter={(value) => compactMoney(Number(value))} /><Tooltip labelFormatter={(label) => rows.find((row) => row.label === label)?.periodLabel ?? String(label)} formatter={(value) => formatMoney(Number(value), symbol)} /><Legend verticalAlign="top" height={32} /><Line type="monotone" dataKey="sales" name="Completed sales" stroke="#ff7445" strokeWidth={3} dot={false} activeDot={{ r: 5 }} /><Line type="monotone" dataKey="payments" name="Net payments" stroke="#43c6a5" strokeWidth={2.5} dot={false} activeDot={{ r: 5 }} /></LineChart></ResponsiveContainer></div> : <div className="flex h-[250px] items-center justify-center text-sm text-muted-foreground">No sales or payments recorded in this period.</div>}
  </CardContent></Card>;
}

function HallOrdersTrendChart({ rows }: { rows: HallTrendRow[] }) {
  return <Card className="dashboard-chart-card h-full"><CardHeader className="pb-1"><CardTitle className="text-base">Dining hall demand</CardTitle><p className="text-xs text-muted-foreground">Dine-in orders assigned to a saved Family Hall or Main Hall table</p></CardHeader><CardContent>
    {rows.length ? <div className="h-[240px]"><ResponsiveContainer width="100%" height="100%"><LineChart data={rows} margin={{ top: 12, right: 16, left: -18, bottom: 4 }}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="label" tick={{ fontSize: 10 }} minTickGap={18} /><YAxis allowDecimals={false} tick={{ fontSize: 10 }} /><Tooltip labelFormatter={(label) => rows.find((row) => row.label === label)?.periodLabel ?? String(label)} /><Legend verticalAlign="top" height={32} /><Line type="monotone" dataKey="family" name="Family Hall" stroke="#eab54f" strokeWidth={2.5} dot={false} activeDot={{ r: 5 }} /><Line type="monotone" dataKey="main" name="Main Hall" stroke="#68a9e8" strokeWidth={2.5} dot={false} activeDot={{ r: 5 }} /></LineChart></ResponsiveContainer></div> : <div className="flex h-[240px] flex-col items-center justify-center gap-2 text-center"><span className="text-sm font-medium">Hall trend will appear with labeled dine-in orders</span><span className="max-w-sm text-xs text-muted-foreground">Saved hall table labels identify these orders; delivery and takeaway are excluded.</span></div>}
  </CardContent></Card>;
}

function FinancialBreakdown({ inventoryCost, expenses, profit, includeInventoryCost, includeExpenses, selectedCosts, symbol }: { inventoryCost: number; expenses: number; profit: number; includeInventoryCost: boolean; includeExpenses: boolean; selectedCosts: number; symbol: string }) {
  const data = [
    ...(includeInventoryCost ? [{ name: "Inventory / food cost", value: inventoryCost }] : []),
    ...(includeExpenses ? [{ name: "Operating expenses", value: expenses }] : []),
    ...(profit > 0 ? [{ name: "Estimated profit", value: profit }] : []),
  ].filter((row) => row.value > 0);
  return <Card className="min-w-0"><CardHeader className="pb-2"><CardTitle className="text-base">Financial breakdown</CardTitle></CardHeader><CardContent className="grid min-w-0 grid-cols-[minmax(84px,0.8fr)_minmax(0,1.2fr)] items-center gap-2 sm:gap-3">
    <div className="relative h-[140px]">{data.length ? <><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={data} dataKey="value" nameKey="name" innerRadius={35} outerRadius={62} stroke="none">{data.map((row, index) => <Cell key={row.name} fill={CHART_COLORS[index % CHART_COLORS.length]} />)}</Pie><Tooltip formatter={(value) => formatMoney(Number(value), symbol)} /></PieChart></ResponsiveContainer></> : <div className="flex h-full items-center justify-center text-xs text-muted-foreground">No costs</div>}</div>
    <div className="space-y-2 text-xs">{data.map((row, index) => <div key={row.name} className="flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ backgroundColor: CHART_COLORS[index % CHART_COLORS.length] }} /><span className="min-w-0 flex-1">{row.name}</span><span className="font-mono">{formatMoney(row.value, symbol)}</span></div>)}<div className="border-t pt-2"><div className="flex justify-between gap-2"><span>Selected total costs</span><b>{formatMoney(selectedCosts, symbol)}</b></div></div></div>
  </CardContent></Card>;
}

function PaymentMethodsCard({ rows, symbol }: { rows: PaymentMethodRow[]; symbol: string }) {
  const labels: Record<string, string> = { cash: "Cash", card: "Card", upi: "UPI", wallet: "Wallet", other: "Other" };
  const positive = rows.filter((row) => row.amount > 0).sort((a, b) => b.amount - a.amount);
  const total = positive.reduce((sum, row) => sum + row.amount, 0);
  return <Card><CardHeader className="pb-2"><CardTitle className="text-base">Payment methods</CardTitle></CardHeader><CardContent className="space-y-4">
    {positive.length ? positive.map((row, index) => <div key={row.method} className="space-y-1.5"><div className="flex justify-between gap-2 text-xs"><span>{labels[row.method] ?? row.method}</span><span className="font-mono">{formatMoney(row.amount, symbol)}{total ? ` · ${(row.amount / total * 100).toFixed(1)}%` : ""}</span></div><div className="h-2 rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: `${total ? Math.max(2, row.amount / total * 100) : 0}%`, backgroundColor: CHART_COLORS[index % CHART_COLORS.length] }} /></div></div>) : <p className="py-12 text-center text-sm text-muted-foreground">Payment method details are unavailable for this period.</p>}
  </CardContent></Card>;
}

function OperationsHighlights({ lowStockCount, openOrders, collectionGap, symbol }: { lowStockCount: number; openOrders: number; collectionGap?: number; symbol?: string }) {
  const alerts = [
    { label: "Low stock items", value: String(lowStockCount), detail: lowStockCount ? "Review inventory" : "No items below reorder level", to: "/inventory" as const, alert: lowStockCount > 0 },
    { label: "Open orders", value: String(openOrders), detail: openOrders ? "Orders still need follow-up" : "No open tickets", to: "/orders" as const, alert: openOrders > 0 },
    ...(collectionGap == null ? [] : [{ label: "Collection gap", value: formatMoney(collectionGap, symbol ?? "Rs"), detail: collectionGap < 0 ? "Completed sales not yet collected" : collectionGap > 0 ? "Collections exceed completed sales" : "Collections match sales", to: "/expenses" as const, alert: collectionGap !== 0 }]),
  ];
  return <Card><CardHeader className="pb-2"><CardTitle className="text-base">Business alerts</CardTitle></CardHeader><CardContent className="divide-y divide-border/60">{alerts.map((row) => <Link key={row.label} to={row.to} className="flex items-center gap-3 py-3 first:pt-1 last:pb-1"><span className={`flex h-8 w-8 items-center justify-center rounded-full ${row.alert ? "bg-amber-500/15 text-amber-700" : "bg-muted text-muted-foreground"}`}><Activity className="h-4 w-4" /></span><span className="min-w-0 flex-1"><span className="block text-sm font-medium">{row.label}</span><span className="block truncate text-xs text-muted-foreground">{row.detail}</span></span><span className="text-sm font-semibold">{row.value}</span></Link>)}</CardContent></Card>;
}

function compactMoney(value: number) {
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(0)}k`;
  return String(Math.round(value));
}

function shiftDateInput(value: string, amount: number) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function StationPerformance({
  rows,
  stationCosts,
  unallocatedInventoryCost,
  includeInventoryCost,
  includeExpenses,
  symbol,
}: {
  rows: StationBreakdownRow[];
  stationCosts: StationCostRow[];
  unallocatedInventoryCost: number;
  includeInventoryCost: boolean;
  includeExpenses: boolean;
  symbol: string;
}) {
  const summaries = new Map<string, {
    station_id: string | null;
    station_name: string;
    sales: number;
    inventory_cost: number;
  }>();
  for (const row of rows) {
    const key = row.station_id ?? `legacy:${row.station_name}`;
    const summary = summaries.get(key) ?? {
      station_id: row.station_id,
      station_name: row.station_name,
      sales: 0,
      inventory_cost: 0,
    };
    summary.sales += row.sales;
    if (includeInventoryCost) summary.inventory_cost += row.inventory_cost;
    summaries.set(key, summary);
  }
  for (const cost of stationCosts) {
    if (!includeExpenses || !cost.station_id) continue;
    const summary = summaries.get(cost.station_id) ?? {
      station_id: cost.station_id,
      station_name: cost.station_name,
      sales: 0,
      inventory_cost: 0,
    };
    summaries.set(cost.station_id, summary);
  }

  const directCostByStation = new Map(
    stationCosts.filter((row) => includeExpenses && row.station_id).map((row) => [row.station_id!, row.amount]),
  );
  const sharedCosts = includeExpenses ? stationCosts.find((row) => !row.station_id)?.amount ?? 0 : 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Station sales and direct costs</CardTitle>
        <p className="text-sm text-muted-foreground">
          Sales follow the station and category saved on each order line. Contribution uses only
          the cost types selected above; shared expenses and older unlinked inventory costs stay separate.
        </p>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-sm">
            <thead className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="py-3 pr-3">Station</th>
                <th className="px-3 py-3 text-right">Item sales</th>
                <th className="px-3 py-3 text-right">Recipe cost</th>
                <th className="px-3 py-3 text-right">Direct expense</th>
                <th className="py-3 pl-3 text-right">Contribution*</th>
              </tr>
            </thead>
            <tbody>
              {[...summaries.values()].sort((a, b) => a.station_name.localeCompare(b.station_name)).map((row) => {
                const directExpense = row.station_id ? (directCostByStation.get(row.station_id) ?? 0) : 0;
                return (
                  <tr key={row.station_id ?? row.station_name} className="border-b last:border-0">
                    <td className="py-3 pr-3 font-medium">{row.station_name}</td>
                    <td className="px-3 py-3 text-right font-mono">{formatMoney(row.sales, symbol)}</td>
                    <td className="px-3 py-3 text-right font-mono">{formatMoney(row.inventory_cost, symbol)}</td>
                    <td className="px-3 py-3 text-right font-mono">{formatMoney(directExpense, symbol)}</td>
                    <td className="py-3 pl-3 text-right font-mono font-semibold">
                      {formatMoney(row.sales - row.inventory_cost - directExpense, symbol)}
                    </td>
                  </tr>
                );
              })}
              {!summaries.size && (
                <tr><td colSpan={5} className="py-8 text-center text-muted-foreground">No station-attributed sales or expenses in this period.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <p className="mb-2 text-sm font-semibold">Category sales by station</p>
            <table className="w-full min-w-[540px] text-sm">
              <thead className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr><th className="py-2 pr-3">Station</th><th className="px-3 py-2">Category</th><th className="px-3 py-2 text-right">Items</th><th className="px-3 py-2 text-right">Sales</th><th className="py-2 pl-3 text-right">Recipe cost</th></tr>
              </thead>
              <tbody>{rows.map((row, index) => (
                <tr key={`${row.station_id ?? row.station_name}:${row.category_name}:${index}`} className="border-b last:border-0">
                  <td className="py-2 pr-3">{row.station_name}</td><td className="px-3 py-2">{row.category_name}</td>
                  <td className="px-3 py-2 text-right font-mono">{row.quantity}</td>
                  <td className="px-3 py-2 text-right font-mono">{formatMoney(row.sales, symbol)}</td>
                  <td className="py-2 pl-3 text-right font-mono">{formatMoney(includeInventoryCost ? row.inventory_cost : 0, symbol)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}

        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <div className="rounded-md border p-3">
            <p className="text-muted-foreground">Shared / unassigned expenses {includeExpenses ? "(selected)" : "(excluded)"}</p>
            <p className="mt-1 font-mono font-semibold">{formatMoney(sharedCosts, symbol)}</p>
          </div>
          <div className="rounded-md border p-3">
            <p className="text-muted-foreground">Historical unallocated inventory cost {includeInventoryCost ? "(selected)" : "(excluded)"}</p>
            <p className="mt-1 font-mono font-semibold">{formatMoney(includeInventoryCost ? unallocatedInventoryCost : 0, symbol)}</p>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          *Station contribution uses item totals before order-level discounts, taxes, delivery, and service charges. It excludes shared expenses and historical inventory movements recorded before order-line cost attribution. Those costs remain included in branch profit when selected.
        </p>
      </CardContent>
    </Card>
  );
}

function readPostgresToken() {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(POSTGRES_SESSION_STORAGE_KEY);
}

function Stat({
  icon: Icon,
  label,
  value,
  to,
  highlight,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  to?: "/orders" | "/inventory" | "/expenses" | "/pos";
  highlight?: boolean;
}) {
  const hasCurrency = value.startsWith("Rs");
  const amountText = hasCurrency ? value.slice(2) : value;

  const inner = (
    <Card
      className={`dashboard-stat relative overflow-hidden ${to ? "cursor-pointer hover:border-primary/50" : ""} ${highlight ? "border-primary/45 bg-primary/5" : ""}`}
    >
      <CardContent className="p-3">
        <div className="flex items-center justify-between">
          <div className="min-w-0 pr-1">
            <p className="truncate whitespace-nowrap text-xs font-medium text-muted-foreground" title={label}>{label}</p>
            <p className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-1 text-[clamp(0.9rem,2.2vw,1.5rem)] font-bold leading-tight tracking-tight">
              {hasCurrency && <span className="shrink-0 text-[10px] sm:text-[11px]">Rs</span>}
              <span className="min-w-0 break-words [overflow-wrap:anywhere]">{amountText}</span>
            </p>
          </div>
          <div
            className={`ml-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${highlight ? "bg-primary/15 text-primary" : "bg-secondary text-primary"}`}
          >
            <Icon className="h-5 w-5" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
  return to ? <Link to={to}>{inner}</Link> : inner;
}

function StatusPill({ status }: { status: string }) {
  const map: Record<string, string> = {
    completed: "bg-success/15 text-success",
    cancelled: "bg-destructive/15 text-destructive",
    open: "bg-muted text-muted-foreground",
    placed: "bg-primary/15 text-primary",
    preparing: "bg-warning/15 text-warning",
    ready: "bg-accent/15 text-accent",
    served: "bg-success/15 text-success",
    voided: "bg-destructive/15 text-destructive",
    refunded: "bg-muted text-muted-foreground",
  };
  return (
    <span
      className={`inline-flex rounded-md px-2 py-1 text-[11px] font-semibold capitalize ${map[status] ?? "bg-muted"}`}
    >
      {status}
    </span>
  );
}
