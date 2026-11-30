import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Save, Trash2 } from "lucide-react";
import { z } from "zod";
import { toast } from "sonner";
import { appDb as supabase } from "@/lib/app-db";
import { useActiveBranch } from "@/hooks/use-active-branch";
import { useMyRoles, isAdmin } from "@/hooks/use-auth";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { WEEKDAYS } from "@/lib/format";
import { usePrinterSettings } from "@/lib/print/settings";
import { PrintService } from "@/lib/print/print-service";
import { renderReceiptText } from "@/lib/print/text-render";
import { ReceiptTemplate } from "@/components/receipt/ReceiptTemplate";
import type { PaperSize, ReceiptData } from "@/lib/print/types";
import { Printer } from "lucide-react";

export const Route = createFileRoute("/_authenticated/settings")({ component: SettingsPage });

function SettingsPage() {
  const { restaurant, branch } = useActiveBranch();
  const { data: roles } = useMyRoles();
  const admin = isAdmin(roles);

  if (!admin) {
    return (
      <div className="p-8">
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            Only owners and admins can access settings.
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-8 space-y-6">
      <div>
        <h1 className="font-display text-3xl">Settings</h1>
        <p className="text-sm text-muted-foreground">
          Configure your restaurant, taxes, and operating hours.
        </p>
      </div>
      <Tabs defaultValue="profile">
        <TabsList>
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="taxes">Taxes</TabsTrigger>
          <TabsTrigger value="service-charge">Service charge</TabsTrigger>
          <TabsTrigger value="delivery">Delivery</TabsTrigger>
          <TabsTrigger value="hours">Hours</TabsTrigger>
          <TabsTrigger value="printer">Printer</TabsTrigger>
        </TabsList>
        <TabsContent value="profile" className="mt-6">
          <ProfileTab />
        </TabsContent>
        <TabsContent value="taxes" className="mt-6">
          <TaxesTab />
        </TabsContent>
        <TabsContent value="service-charge" className="mt-6">
          {branch ? (
            <ServiceChargeTab />
          ) : (
            <p className="text-muted-foreground">Select a branch.</p>
          )}
        </TabsContent>
        <TabsContent value="delivery" className="mt-6">
          {branch ? <DeliveryTab /> : <p className="text-muted-foreground">Select a branch.</p>}
        </TabsContent>
        <TabsContent value="hours" className="mt-6">
          {branch ? (
            <HoursTab branchId={branch.id} />
          ) : (
            <p className="text-muted-foreground">Select a branch.</p>
          )}
        </TabsContent>
        <TabsContent value="printer" className="mt-6">
          <PrinterTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

const ProfileSchema = z.object({
  name: z.string().min(2).max(80),
  legal_name: z.string().max(120).optional().nullable(),
  phone: z.string().max(40).optional().nullable(),
  email: z.string().email().optional().or(z.literal("")).nullable(),
  address: z.string().max(200).optional().nullable(),
  currency: z.string().min(2).max(8),
  currency_symbol: z.string().min(1).max(4),
});

type OperatingHourRow = {
  id: string;
  branch_id: string;
  weekday: number;
  open_time: string | null;
  close_time: string | null;
  is_closed: boolean;
};

const DeliverySchema = z.object({
  delivery_fee: z.coerce.number().min(0).max(100000),
});

const DEFAULT_OPEN_TIME = "10:00";
const DEFAULT_CLOSE_TIME = "22:00";

function ProfileTab() {
  const { restaurant, refetch } = useActiveBranch();
  const [f, setF] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (restaurant) setF({ ...restaurant });
  }, [restaurant]);
  if (!f) return null;

  async function save() {
    const p = ProfileSchema.safeParse(f);
    if (!p.success) {
      toast.error(p.error.issues[0].message);
      return;
    }
    setLoading(true);
    const { error } = await supabase.from("restaurants").update(p.data).eq("id", restaurant!.id);
    setLoading(false);
    if (error) toast.error(error.message);
    else {
      toast.success("Saved");
      refetch();
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Restaurant profile</CardTitle>
        <CardDescription>Public information about your business.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label>Name</Label>
            <Input value={f.name ?? ""} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label>Legal name</Label>
            <Input
              value={f.legal_name ?? ""}
              onChange={(e) => setF({ ...f, legal_name: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Phone</Label>
            <Input value={f.phone ?? ""} onChange={(e) => setF({ ...f, phone: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label>Email</Label>
            <Input
              type="email"
              value={f.email ?? ""}
              onChange={(e) => setF({ ...f, email: e.target.value })}
            />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label>Address</Label>
            <Input
              value={f.address ?? ""}
              onChange={(e) => setF({ ...f, address: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Currency code</Label>
            <Input
              value={f.currency}
              onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })}
              maxLength={8}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Symbol</Label>
            <Input
              value={f.currency_symbol}
              onChange={(e) => setF({ ...f, currency_symbol: e.target.value })}
              maxLength={4}
            />
          </div>
        </div>
        <Button onClick={save} disabled={loading}>
          {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          <Save className="mr-2 h-4 w-4" />
          Save changes
        </Button>
      </CardContent>
    </Card>
  );
}

function TaxesTab() {
  const { restaurant } = useActiveBranch();
  const qc = useQueryClient();
  const taxesQ = useQuery({
    queryKey: ["taxes", restaurant?.id],
    enabled: !!restaurant,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("taxes")
        .select("*")
        .eq("restaurant_id", restaurant!.id)
        .order("created_at");
      if (error) throw error;
      return data ?? [];
    },
  });
  const [f, setF] = useState({ name: "", rate: "15", is_inclusive: false, apply_by_default: true });
  const [loading, setLoading] = useState(false);

  async function add() {
    const rate = Number(f.rate);
    if (!f.name.trim() || !Number.isFinite(rate) || rate < 0 || rate > 100) {
      toast.error("Enter valid name and rate (0-100)");
      return;
    }
    setLoading(true);
    const { error } = await supabase.from("taxes").insert({
      restaurant_id: restaurant!.id,
      name: f.name.trim(),
      rate,
      is_inclusive: f.is_inclusive,
      apply_by_default: f.apply_by_default,
    });
    setLoading(false);
    if (error) toast.error(error.message);
    else {
      toast.success("Tax added");
      setF({ name: "", rate: "15", is_inclusive: false, apply_by_default: true });
      qc.invalidateQueries({ queryKey: ["taxes"] });
    }
  }
  async function del(id: string) {
    const { error } = await supabase.from("taxes").delete().eq("id", id);
    if (error) toast.error(error.message);
    else {
      qc.invalidateQueries({ queryKey: ["taxes"] });
      toast.success("Removed");
    }
  }
  async function toggle(id: string, field: "is_active" | "apply_by_default", val: boolean) {
    const patch: { is_active?: boolean; apply_by_default?: boolean } = {};
    patch[field] = val;
    await supabase.from("taxes").update(patch).eq("id", id);
    qc.invalidateQueries({ queryKey: ["taxes"] });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Taxes</CardTitle>
        <CardDescription>Define taxes that can be applied to orders.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid gap-3 sm:grid-cols-5 items-end rounded-lg border border-border p-4">
          <div className="space-y-1.5 sm:col-span-2">
            <Label>Name</Label>
            <Input
              placeholder="GST"
              value={f.name}
              onChange={(e) => setF({ ...f, name: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Rate %</Label>
            <Input
              type="number"
              step="0.01"
              value={f.rate}
              onChange={(e) => setF({ ...f, rate: e.target.value })}
            />
          </div>
          <div className="flex items-center gap-2">
            <Switch
              checked={f.is_inclusive}
              onCheckedChange={(v) => setF({ ...f, is_inclusive: v })}
            />
            <Label>Inclusive</Label>
          </div>
          <Button onClick={add} disabled={loading}>
            <Plus className="mr-2 h-4 w-4" />
            Add
          </Button>
        </div>
        <div className="space-y-2">
          {taxesQ.data?.length === 0 && (
            <p className="text-sm text-muted-foreground">No taxes yet.</p>
          )}
          {taxesQ.data?.map((t: any) => (
            <div
              key={t.id}
              className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3"
            >
              <div className="flex-1 min-w-[150px]">
                <div className="font-medium">{t.name}</div>
                <div className="text-xs text-muted-foreground">
                  {t.is_inclusive ? "Inclusive" : "Added on top"}
                </div>
              </div>
              <div className="font-mono">{Number(t.rate).toFixed(2)}%</div>
              <div className="flex items-center gap-2">
                <Switch
                  checked={t.apply_by_default}
                  onCheckedChange={(v) => toggle(t.id, "apply_by_default", v)}
                />
                <span className="text-xs text-muted-foreground">Default</span>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  checked={t.is_active}
                  onCheckedChange={(v) => toggle(t.id, "is_active", v)}
                />
                <span className="text-xs text-muted-foreground">Active</span>
              </div>
              <Button variant="ghost" size="sm" onClick={() => del(t.id)}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function ServiceChargeTab() {
  const { branch, refetch } = useActiveBranch();
  const serviceBranch = branch as typeof branch & {
    service_charge_enabled?: boolean;
    service_charge_rate?: number | string | null;
  };
  const [enabled, setEnabled] = useState(false);
  const [rate, setRate] = useState("0");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (serviceBranch) {
      setEnabled(Boolean(serviceBranch.service_charge_enabled));
      setRate(String(Number(serviceBranch.service_charge_rate ?? 0)));
    }
  }, [serviceBranch]);

  async function save() {
    if (!branch) return;
    const parsedRate = Number(rate);
    if (!Number.isFinite(parsedRate) || parsedRate < 0 || parsedRate > 100) {
      toast.error("Service charge must be between 0 and 100.");
      return;
    }

    setLoading(true);
    const { error } = await supabase
      .from("branches")
      .update({
        service_charge_enabled: enabled,
        service_charge_rate: parsedRate.toFixed(2),
      })
      .eq("id", branch.id);
    setLoading(false);

    if (error) toast.error(error.message);
    else {
      toast.success("Service charge settings saved");
      refetch();
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Service charge</CardTitle>
        <CardDescription>
          Configure a percentage for dine-in orders. The cashier can accept or skip it when
          punching the order.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center gap-3">
          <Switch checked={enabled} onCheckedChange={setEnabled} />
          <div>
            <Label>Active at {branch?.name}</Label>
            <p className="text-xs text-muted-foreground">
              When active, the POS asks whether to apply the charge to dine-in orders.
            </p>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>Rate (%)</Label>
            <Input
              type="number"
              min="0"
              max="100"
              step="0.01"
              value={rate}
              onChange={(event) => setRate(event.target.value)}
            />
          </div>
          <div className="rounded-md border border-border p-3 text-sm text-muted-foreground">
            Calculated on subtotal after discounts. The charge is added before tax and included in
            the order total.
          </div>
        </div>
        <Button onClick={save} disabled={loading || !branch}>
          {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          <Save className="mr-2 h-4 w-4" />
          Save service charge
        </Button>
      </CardContent>
    </Card>
  );
}

function DeliveryTab() {
  const { branch, refetch } = useActiveBranch();
  const [deliveryFee, setDeliveryFee] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (branch) setDeliveryFee(String(Number(branch.delivery_fee ?? 0)));
  }, [branch]);

  async function save() {
    if (!branch) return;
    const parsed = DeliverySchema.safeParse({ delivery_fee: deliveryFee });
    if (!parsed.success) {
      toast.error("Enter a valid delivery fee.");
      return;
    }

    setLoading(true);
    const { error } = await supabase
      .from("branches")
      .update({ delivery_fee: parsed.data.delivery_fee.toFixed(2) })
      .eq("id", branch.id);
    setLoading(false);

    if (error) toast.error(error.message);
    else {
      toast.success("Delivery settings saved");
      refetch();
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Delivery</CardTitle>
        <CardDescription>
          Fee for delivery orders at the active branch. It is added only when the order type is
          delivery.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>Active branch</Label>
            <Input value={branch?.name ?? ""} disabled />
          </div>
          <div className="space-y-1.5">
            <Label>Delivery fee</Label>
            <Input
              type="number"
              min="0"
              step="1"
              value={deliveryFee}
              onChange={(event) => setDeliveryFee(event.target.value)}
              placeholder="0"
            />
          </div>
        </div>
        <Button onClick={save} disabled={loading || !branch}>
          {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          <Save className="mr-2 h-4 w-4" />
          Save delivery settings
        </Button>
      </CardContent>
    </Card>
  );
}

function HoursTab({ branchId }: { branchId: string }) {
  const { branch, refetch } = useActiveBranch();
  const qc = useQueryClient();
  const [ensuringHours, setEnsuringHours] = useState(false);
  const [businessDayStart, setBusinessDayStart] = useState("10:00");
  const [savingBusinessDay, setSavingBusinessDay] = useState(false);

  useEffect(() => {
    const value = (branch as { business_day_start_time?: string } | null)?.business_day_start_time;
    if (value) setBusinessDayStart(value.slice(0, 5));
  }, [branch]);

  const hoursQ = useQuery<OperatingHourRow[]>({
    queryKey: ["hours", branchId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("operating_hours")
        .select("*")
        .eq("branch_id", branchId)
        .order("weekday");
      if (error) throw error;
      return data ?? [];
    },
  });

  useEffect(() => {
    if (!hoursQ.data || ensuringHours) return;
    const existingDays = new Set(hoursQ.data.map((row) => row.weekday));
    const missingRows = Array.from({ length: 7 }, (_, weekday) => weekday)
      .filter((weekday) => !existingDays.has(weekday))
      .map((weekday) => ({
        branch_id: branchId,
        weekday,
        open_time: DEFAULT_OPEN_TIME,
        close_time: DEFAULT_CLOSE_TIME,
        is_closed: false,
      }));

    if (!missingRows.length) return;

    async function createMissingHours() {
      setEnsuringHours(true);
      const { error } = await supabase
        .from("operating_hours")
        .upsert(missingRows, { onConflict: "branch_id,weekday" });
      setEnsuringHours(false);
      if (error) {
        toast.error(error.message);
        return;
      }
      qc.invalidateQueries({ queryKey: ["hours", branchId] });
      qc.invalidateQueries({ queryKey: ["customer-menu"] });
    }

    void createMissingHours();
  }, [branchId, ensuringHours, hoursQ.data, qc]);

  const save = useMutation({
    mutationFn: async (row: OperatingHourRow) => {
      const { error } = await supabase
        .from("operating_hours")
        .update({
          open_time: row.open_time,
          close_time: row.close_time,
          is_closed: row.is_closed,
        })
        .eq("id", row.id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Hours updated");
      qc.invalidateQueries({ queryKey: ["hours"] });
      qc.invalidateQueries({ queryKey: ["customer-menu"] });
    },
    onError: (e: any) => toast.error(e.message),
  });

  async function saveBusinessDayStart() {
    if (!branch) return;
    setSavingBusinessDay(true);
    const { error } = await supabase
      .from("branches")
      .update({ business_day_start_time: businessDayStart })
      .eq("id", branch.id);
    setSavingBusinessDay(false);
    if (error) toast.error(error.message);
    else {
      toast.success("Business day start saved");
      refetch();
      qc.invalidateQueries({ queryKey: ["dashboard-today"] });
      qc.invalidateQueries({ queryKey: ["orders-list"] });
      qc.invalidateQueries({ queryKey: ["operational-expenses"] });
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Operating hours</CardTitle>
        <CardDescription>
          Set the daily schedule for this branch. The customer website open/closed status uses
          these hours.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="mb-4 rounded-lg border border-border bg-background/40 p-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[220px] flex-1">
              <Label className="mb-2 block">Business day starts at</Label>
              <Input
                type="time"
                value={businessDayStart}
                onChange={(event) => setBusinessDayStart(event.target.value)}
              />
            </div>
            <Button onClick={saveBusinessDayStart} disabled={savingBusinessDay || !branch}>
              {savingBusinessDay && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save shift start
            </Button>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Reports and day-end cash should use this restaurant day, so late-night orders do not
            get split incorrectly at 12 AM.
          </p>
        </div>
        {(hoursQ.isLoading || ensuringHours) && (
          <div className="flex items-center gap-2 rounded-lg border border-border p-4 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            Preparing branch hours...
          </div>
        )}
        {hoursQ.data?.map((h) => (
          <div
            key={h.id}
            className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3"
          >
            <div className="w-28 font-medium">{WEEKDAYS[h.weekday]}</div>
            <div className="flex items-center gap-2">
              <Switch
                checked={!h.is_closed}
                onCheckedChange={(v) => save.mutate({ ...h, is_closed: !v })}
              />
              <span className="text-xs text-muted-foreground">
                {h.is_closed ? "Closed" : "Open"}
              </span>
            </div>
            {!h.is_closed && (
              <>
                <Input
                  type="time"
                  className="w-32"
                  value={h.open_time?.slice(0, 5) ?? DEFAULT_OPEN_TIME}
                  onChange={(e) => save.mutate({ ...h, open_time: e.target.value })}
                />
                <span className="text-muted-foreground">to</span>
                <Input
                  type="time"
                  className="w-32"
                  value={h.close_time?.slice(0, 5) ?? DEFAULT_CLOSE_TIME}
                  onChange={(e) => save.mutate({ ...h, close_time: e.target.value })}
                />
              </>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function PrinterTab() {
  const { restaurant, branch } = useActiveBranch();
  const { settings, update } = usePrinterSettings(branch?.id);
  const symbol = restaurant?.currency_symbol ?? "₨";

  const sample: ReceiptData = {
    brandName: restaurant?.name ?? "Angaar Kitchen",
    legalName: restaurant?.legal_name ?? null,
    address: branch?.address ?? restaurant?.address ?? null,
    phone: branch?.phone ?? restaurant?.phone ?? null,
    taxId: settings.taxId || null,
    logoUrl: restaurant?.logo_url ?? null,
    orderNo: "AK-PREVIEW-0001",
    orderId: "preview",
    diningType: "dine_in",
    tableLabel: "T-04",
    customerName: "Test Customer",
    customerPhone: null,
    customerAddress: null,
    cashierName: "Cashier",
    createdAt: new Date().toISOString(),
    currencySymbol: symbol,
    items: [
      { name: "Angaar Signature Beef Tikka", qty: 2, unit_price: 1200, line_total: 2400 },
      { name: "Smoked Chicken Burger", qty: 1, unit_price: 950, line_total: 950, notes: "No mayo" },
      { name: "Mint Margarita", qty: 2, unit_price: 350, line_total: 700 },
    ],
    subtotal: 4050,
    discount: 0,
    taxes: [{ name: "GST", rate: 15, amount: 607.5 }],
    grandTotal: 4657.5,
    payments: [{ method: "cash", amount: 4657.5 }],
    amountReceived: 5000,
    changeReturned: 342.5,
    footerNote: settings.footerNote,
  };

  async function testPrint() {
    try {
      const driverId = await PrintService.activeDriverId();
      const textWidth = settings.paperSize === "58mm" ? 32 : 42;
      const body =
        driverId === "network"
          ? renderReceiptText(sample, textWidth)
          : PrintService.renderHtml(<ReceiptTemplate data={sample} paperSize={settings.paperSize} />);
      await PrintService.print({ html: body, kind: "receipt", paperSize: settings.paperSize });
      toast.success("Print job sent");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Print failed");
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      <Card>
        <CardHeader>
          <CardTitle>Printer & Receipt</CardTitle>
          <CardDescription>Configure how receipts and KOTs are printed.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Paper size</Label>
              <Select
                value={settings.paperSize}
                onValueChange={(v: PaperSize) => update({ paperSize: v })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="80mm">80 mm thermal</SelectItem>
                  <SelectItem value="58mm">58 mm thermal</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Driver</Label>
              <Select
                value={settings.driver}
                onValueChange={(v: "browser" | "qz" | "network") => update({ driver: v })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="browser">Browser / OS Printer</SelectItem>
                  <SelectItem value="qz">QZ Tray (USB / local thermal)</SelectItem>
                  <SelectItem value="network">Network thermal (TCP / ESC-POS)</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Browser uses the OS print dialog. QZ Tray prints silently to USB / Bluetooth thermal
                printers (requires the QZ Tray app). Network mode streams ESC/POS bytes over TCP and
                is only suitable when your app server runs inside the same local network as the
                printer.
              </p>
            </div>
          </div>

          {settings.driver === "qz" && (
            <div className="grid gap-4 sm:grid-cols-2 rounded-lg border border-border p-4">
              <div className="space-y-1.5">
                <Label>Receipt printer name</Label>
                <Input
                  value={settings.receiptPrinter ?? ""}
                  onChange={(e) => update({ receiptPrinter: e.target.value })}
                  placeholder="e.g. EPSON TM-T20"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Kitchen printer name</Label>
                <Input
                  value={settings.kitchenPrinter ?? ""}
                  onChange={(e) => update({ kitchenPrinter: e.target.value })}
                  placeholder="e.g. XPrinter XP-58"
                />
              </div>
              <p className="sm:col-span-2 text-xs text-muted-foreground">
                These names must match the OS-level printer names exposed by QZ Tray. Open QZ Tray
                on the cashier machine to confirm.
              </p>
            </div>
          )}

          {settings.driver === "network" && (
            <div className="grid gap-4 sm:grid-cols-[1fr_120px] rounded-lg border border-border p-4">
              <div className="space-y-1.5">
                <Label>Printer host / IP</Label>
                <Input
                  value={settings.networkHost ?? ""}
                  onChange={(e) => update({ networkHost: e.target.value })}
                  placeholder="192.168.1.50"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Port</Label>
                <Input
                  type="number"
                  value={settings.networkPort ?? 9100}
                  onChange={(e) => update({ networkPort: Number(e.target.value) || 9100 })}
                />
              </div>
              <p className="sm:col-span-2 text-xs text-muted-foreground">
                Standard ESC/POS thermal printers listen on port 9100 (RAW). The printer must be
                reachable from the server.
              </p>
            </div>
          )}

          <div className="space-y-1.5">
            <Label>Tax / GST registration ID (optional)</Label>
            <Input
              value={settings.taxId}
              onChange={(e) => update({ taxId: e.target.value })}
              placeholder="e.g. NTN 1234567-8"
            />
          </div>

          <div className="space-y-1.5">
            <Label>KOT copies per print</Label>
            <Input
              type="number"
              min={1}
              max={5}
              value={settings.printKotCopies}
              onChange={(e) =>
                update({ printKotCopies: Math.min(5, Math.max(1, Number(e.target.value) || 1)) })
              }
            />
          </div>

          <div className="space-y-1.5">
            <Label>Receipt footer message</Label>
            <Textarea
              rows={2}
              value={settings.footerNote}
              onChange={(e) => update({ footerNote: e.target.value })}
              placeholder="Thank you for dining with us!"
            />
          </div>

          <Button onClick={testPrint}>
            <Printer className="mr-2 h-4 w-4" /> Test print
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Live preview</CardTitle>
          <CardDescription>Mock receipt at {settings.paperSize}.</CardDescription>
        </CardHeader>
        <CardContent className="flex justify-center bg-coal-gradient rounded-b-xl py-6">
          <div className="w-full max-w-[340px]">
            <ReceiptTemplate data={sample} paperSize={settings.paperSize} preview />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
