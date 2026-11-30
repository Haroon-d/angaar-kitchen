import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { BarChart3, Calendar, RotateCcw } from "lucide-react";
import { POSTGRES_SESSION_STORAGE_KEY } from "@/integrations/postgres/auth-middleware";
import { appDb } from "@/lib/app-db";
import { isPostgresAuthEnabled } from "@/lib/auth-backend";
import { useActiveBranch } from "@/hooks/use-active-branch";
import { useAuth } from "@/hooks/use-auth";
import {
  businessDateInputValue,
  businessDateRangeUtcBounds,
  formatMoney,
  formatPakistanDateLabel,
} from "@/lib/format";
import { getStationSalesPostgres } from "@/lib/station-sales.postgres.functions";
import { listStationsPostgres } from "@/lib/station.postgres.functions";
import { MENU_STATIONS } from "@/lib/stations";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/_authenticated/station-sales")({
  component: StationSalesPage,
});

type StationSalesRow = {
  business_date: string;
  station: string;
  station_key: string;
  quantity: number;
  sales: number;
};

type ReportStation = { key: string; label: string };

function StationSalesPage() {
  const { branch, restaurant } = useActiveBranch();
  const { session } = useAuth();
  const postgresEnabled = isPostgresAuthEnabled();
  const businessDayStart = (
    (branch as { business_day_start_time?: string } | null)?.business_day_start_time ?? "10:00"
  ).slice(0, 5);
  const today = businessDateInputValue(businessDayStart);
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const stationsQuery = useQuery({
    queryKey: ["stations", branch?.id],
    enabled: postgresEnabled && !!branch && !!session,
    queryFn: async () => {
      const token =
        session?.access_token ??
        (typeof window === "undefined"
          ? null
          : window.localStorage.getItem(POSTGRES_SESSION_STORAGE_KEY));
      return listStationsPostgres({
        data: { branchId: branch!.id },
        headers: authHeaders(token),
      });
    },
  });

  const salesQuery = useQuery({
    queryKey: ["station-sales", branch?.id, startDate, endDate, businessDayStart, postgresEnabled],
    enabled: !!branch && (!postgresEnabled || !!session),
    queryFn: async () => {
      const bounds = businessDateRangeUtcBounds(startDate, endDate, businessDayStart);
      if (postgresEnabled) {
        const token =
          session?.access_token ??
          (typeof window === "undefined"
            ? null
            : window.localStorage.getItem(POSTGRES_SESSION_STORAGE_KEY));
        return getStationSalesPostgres({
          data: {
            branchId: branch!.id,
            startAt: bounds.start,
            endAt: bounds.end,
            businessDayStartTime: businessDayStart,
          },
          headers: authHeaders(token),
        });
      }

      const { data, error } = await appDb.rpc("get_station_sales_report", {
        _branch_id: branch!.id,
        _start_at: bounds.start,
        _end_at: bounds.end,
        _business_day_start: businessDayStart,
      });
      if (error) throw new Error(error.message);
      return parseStationSalesRows(data);
    },
  });

  const rows = salesQuery.data ?? [];
  const reportStations = new Map<string, ReportStation>();
  if (postgresEnabled) {
    for (const station of stationsQuery.data ?? []) {
      const key = `station:${station.id}:${station.name}`;
      reportStations.set(key, { key, label: station.name });
    }
  } else {
    for (const station of MENU_STATIONS) {
      const key = `legacy:${station.value}`;
      reportStations.set(key, { key, label: station.label });
    }
  }
  for (const row of rows) {
    if (!reportStations.has(row.station_key)) {
      reportStations.set(row.station_key, {
        key: row.station_key,
        label: stationDisplayLabel(row, postgresEnabled),
      });
    }
  }
  reportStations.set("unassigned", { key: "unassigned", label: "Unassigned" });
  const reportStationList = [...reportStations.values()];
  const stationTotals = new Map(
    reportStationList.map(({ key }) => [key, { sales: 0, quantity: 0 }]),
  );
  const dailyTotals = new Map<string, Map<string, { sales: number; quantity: number }>>();
  for (const row of rows) {
    const station = stationTotals.get(row.station_key) ?? { sales: 0, quantity: 0 };
    station.sales += row.sales;
    station.quantity += row.quantity;
    stationTotals.set(row.station_key, station);

    const day = dailyTotals.get(row.business_date) ?? new Map();
    const dayStation = day.get(row.station_key) ?? { sales: 0, quantity: 0 };
    dayStation.sales += row.sales;
    dayStation.quantity += row.quantity;
    day.set(row.station_key, dayStation);
    dailyTotals.set(row.business_date, day);
  }

  const totalSales = rows.reduce((sum, row) => sum + row.sales, 0);
  const totalQuantity = rows.reduce((sum, row) => sum + row.quantity, 0);
  const currencySymbol = restaurant?.currency_symbol ?? "Rs";
  const isToday = startDate === endDate && startDate === today;
  const reportIsError = salesQuery.isError || (postgresEnabled && stationsQuery.isError);
  const reportIsLoading = salesQuery.isLoading || (postgresEnabled && stationsQuery.isLoading);

  function resetDates() {
    const date = businessDateInputValue(businessDayStart);
    setStartDate(date);
    setEndDate(date);
  }

  if (!branch) {
    return (
      <div className="p-4 sm:p-8">
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            Select a branch to view station sales.
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6 p-4 sm:p-6 lg:p-8">
      <div className="border-b border-border/60 pb-5">
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-primary">
          {branch.name}
        </p>
        <h1 className="font-display text-3xl leading-tight">Station sales</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Completed menu-item sales by preparation station and business day.
        </p>
      </div>

      <Card className="bg-card/64">
        <CardContent className="p-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[200px] flex-1">
              <Label
                htmlFor="station-sales-start"
                className="mb-2 block text-xs font-semibold uppercase tracking-wide text-muted-foreground"
              >
                From
              </Label>
              <div className="flex items-center gap-2">
                <Calendar className="h-4 w-4 text-muted-foreground" />
                <Input
                  id="station-sales-start"
                  type="date"
                  value={startDate}
                  max={endDate}
                  onChange={(event) => setStartDate(event.target.value)}
                />
              </div>
            </div>
            <div className="min-w-[200px] flex-1">
              <Label
                htmlFor="station-sales-end"
                className="mb-2 block text-xs font-semibold uppercase tracking-wide text-muted-foreground"
              >
                To
              </Label>
              <div className="flex items-center gap-2">
                <Calendar className="h-4 w-4 text-muted-foreground" />
                <Input
                  id="station-sales-end"
                  type="date"
                  value={endDate}
                  min={startDate}
                  onChange={(event) => setEndDate(event.target.value)}
                />
              </div>
            </div>
            <Button variant="outline" size="sm" onClick={resetDates} className="gap-2">
              <RotateCcw className="h-4 w-4" />
              Today
            </Button>
          </div>
        </CardContent>
      </Card>

      {reportIsError && (
        <Card className="border-destructive/50">
          <CardContent className="py-4 text-sm text-destructive" role="alert">
            Could not load station sales. Refresh the report and try again; if the problem persists,
            contact support.
          </CardContent>
        </Card>
      )}

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {reportStationList.map((station) => {
          const totals = stationTotals.get(station.key) ?? { sales: 0, quantity: 0 };
          return (
            <Card key={station.key}>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">{station.label}</CardTitle>
                <BarChart3 className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="font-display text-2xl">
                  {reportIsError
                    ? "Unavailable"
                    : reportIsLoading
                      ? "Loading…"
                      : formatMoney(totals.sales, currencySymbol)}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {reportIsError
                    ? "Report unavailable"
                    : reportIsLoading
                      ? " "
                      : `${totals.quantity} items sold`}
                </p>
              </CardContent>
            </Card>
          );
        })}
      </section>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="text-lg">
              {isToday ? "Today" : "Daily station breakdown"}
            </CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {startDate === endDate
                ? formatPakistanDateLabel(startDate, {
                    weekday: "long",
                    day: "numeric",
                    month: "long",
                  })
                : `${formatPakistanDateLabel(startDate)} to ${formatPakistanDateLabel(endDate)}`}
            </p>
          </div>
          <div className="text-right">
            <div className="font-mono text-lg font-semibold">
              {reportIsError
                ? "Unavailable"
                : reportIsLoading
                  ? "Loading…"
                  : formatMoney(totalSales, currencySymbol)}
            </div>
            <p className="text-xs text-muted-foreground">
              {reportIsError
                ? "Report unavailable"
                : reportIsLoading
                  ? " "
                  : `${totalQuantity} items sold`}
            </p>
          </div>
        </CardHeader>
        <CardContent>
          {reportIsLoading ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Loading station sales…</p>
          ) : reportIsError ? null : dailyTotals.size === 0 ? (
            <div className="py-10 text-center text-muted-foreground">
              <BarChart3 className="mx-auto mb-3 h-8 w-8" />
              No completed item sales in this period.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] text-sm">
                <thead>
                  <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="py-3 pr-4">Business day</th>
                    {reportStationList.map((station) => (
                      <th key={station.key} className="px-3 py-3 text-right">
                        {station.label}
                      </th>
                    ))}
                    <th className="py-3 pl-3 text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {[...dailyTotals.entries()]
                    .sort(([left], [right]) => left.localeCompare(right))
                    .map(([date, stations]) => {
                      const daySales = [...stations.values()].reduce(
                        (sum, value) => sum + value.sales,
                        0,
                      );
                      return (
                        <tr key={date} className="border-b last:border-0">
                          <td className="py-3 pr-4 font-medium">
                            {formatPakistanDateLabel(date, {
                              weekday: "short",
                              day: "numeric",
                              month: "short",
                              year: "numeric",
                            })}
                          </td>
                          {reportStationList.map((station) => (
                            <td key={station.key} className="px-3 py-3 text-right font-mono">
                              {formatMoney(stations.get(station.key)?.sales ?? 0, currencySymbol)}
                            </td>
                          ))}
                          <td className="py-3 pl-3 text-right font-mono font-semibold">
                            {formatMoney(daySales, currencySymbol)}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 font-semibold">
                    <td className="py-3 pr-4">Period total</td>
                    {reportStationList.map((station) => (
                      <td key={station.key} className="px-3 py-3 text-right font-mono">
                        {formatMoney(stationTotals.get(station.key)?.sales ?? 0, currencySymbol)}
                      </td>
                    ))}
                    <td className="py-3 pl-3 text-right font-mono">
                      {formatMoney(totalSales, currencySymbol)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          <p className="mt-4 text-xs text-muted-foreground">
            Item totals exclude order-level discounts, taxes, and delivery fees. Unassigned includes
            items without a station set when they were sold.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

function parseStationSalesRows(data: unknown): StationSalesRow[] {
  if (!Array.isArray(data)) {
    throw new Error("The station sales report returned an invalid response.");
  }

  return data.map((value) => {
    if (!value || typeof value !== "object") {
      throw new Error("The station sales report returned an invalid row.");
    }

    const row = value as Record<string, unknown>;
    const businessDate =
      typeof row.business_date === "string"
        ? row.business_date.slice(0, 10)
        : row.business_date instanceof Date
          ? row.business_date.toISOString().slice(0, 10)
          : null;
    const quantity = Number(row.quantity);
    const sales = Number(row.sales);
    if (!businessDate || !row.station || !Number.isFinite(quantity) || !Number.isFinite(sales)) {
      throw new Error("The station sales report returned incomplete data.");
    }
    const station = String(row.station);
    const normalizedStation = station.trim().toLocaleLowerCase();
    const stationKey =
      typeof row.station_key === "string"
        ? row.station_key
        : normalizedStation === "unassigned"
          ? "unassigned"
          : `legacy:${normalizedStation}`;

    return {
      business_date: businessDate,
      station,
      station_key: stationKey,
      quantity,
      sales,
    };
  });
}

function stationDisplayLabel(row: StationSalesRow, postgresEnabled: boolean) {
  if (row.station_key === "unassigned") return "Unassigned";
  if (row.station_key.startsWith("legacy:")) {
    const legacyValue = row.station_key.slice("legacy:".length);
    const label =
      MENU_STATIONS.find((station) => station.value === legacyValue)?.label ?? row.station;
    return postgresEnabled ? `${label} (legacy)` : label;
  }
  return row.station;
}

function authHeaders(token: string | null | undefined): HeadersInit {
  return token ? { Authorization: `Bearer ${token}` } : {};
}
