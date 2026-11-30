import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Loader2, Trash2, Pencil, ChefHat, FolderPlus } from "lucide-react";
import { z } from "zod";
import { toast } from "sonner";
import { appDb as supabase } from "@/lib/app-db";
import { useActiveBranch } from "@/hooks/use-active-branch";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatMoney } from "@/lib/format";
import { MENU_STATIONS, stationLabel } from "@/lib/stations";
import { cloudinaryImageSrcSet, optimizeCloudinaryImageUrl } from "@/lib/image-delivery";
import { isPostgresAuthEnabled } from "@/lib/auth-backend";
import { BulkCategoryItems } from "@/components/menu/bulk-category-items";
import { StationManagement } from "@/components/menu/station-management";

export const Route = createFileRoute("/_authenticated/menu")({ component: MenuPage });

const UNCATEGORIZED = "__uncategorized__";

function MenuPage() {
  const { branch, restaurant } = useActiveBranch();
  const qc = useQueryClient();
  const symbol = restaurant?.currency_symbol ?? "₨";
  const [activeCat, setActiveCat] = useState<string | null>(null);

  const catsQ = useQuery({
    queryKey: ["categories", branch?.id],
    enabled: !!branch,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("menu_categories")
        .select("*")
        .eq("branch_id", branch!.id)
        .order("sort_order")
        .order("name");
      if (error) throw error;
      return data ?? [];
    },
  });
  const itemsQ = useQuery({
    queryKey: ["items", branch?.id, activeCat],
    enabled: !!branch,
    queryFn: async () => {
      let q = supabase
        .from("menu_items")
        .select("*")
        .eq("branch_id", branch!.id)
        .order("sort_order")
        .order("name");
      if (activeCat && activeCat !== UNCATEGORIZED) q = q.eq("category_id", activeCat);
      const { data, error } = await q;
      if (error) throw error;
      return data ?? [];
    },
  });
  const costsQ = useQuery({
    queryKey: ["inventory-food-costs", branch?.id],
    enabled: !!branch,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("inventory_food_cost_by_menu_item")
        .select("*")
        .eq("branch_id", branch!.id);
      if (error) throw error;
      return data ?? [];
    },
  });
  const costByItem = new Map((costsQ.data ?? []).map((row: any) => [row.menu_item_id, row]));
  const menuDataError = catsQ.isError || itemsQ.isError || costsQ.isError;
  const visibleItems =
    activeCat === UNCATEGORIZED
      ? (itemsQ.data ?? []).filter((item: any) => item.category_id == null)
      : itemsQ.data ?? [];

  async function retryMenuData() {
    await Promise.all([catsQ.refetch(), itemsQ.refetch(), costsQ.refetch()]);
  }

  if (!branch)
    return <div className="p-8 text-center text-muted-foreground">Select a branch first.</div>;

  return (
    <div className="p-4 sm:p-8 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl">Menu</h1>
          <p className="text-sm text-muted-foreground">
            Manage categories and items for {branch.name}.
          </p>
        </div>
        <div className="flex gap-2">
          <CategoryDialog
            branchId={branch.id}
            onSaved={() => qc.invalidateQueries({ queryKey: ["categories"] })}
          />
          <ItemDialog
            branchId={branch.id}
            categories={catsQ.data ?? []}
            onSaved={() => qc.invalidateQueries({ queryKey: ["items"] })}
          />
        </div>
      </div>

      {menuDataError && (
        <Card role="alert" className="border-destructive/40">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div>
              <p className="font-medium">Some menu data could not be loaded.</p>
              <p className="text-sm text-muted-foreground">
                The lists or food-cost figures may be incomplete. Try loading them again.
              </p>
            </div>
            <Button type="button" variant="outline" onClick={() => void retryMenuData()}>
              Retry
            </Button>
          </CardContent>
        </Card>
      )}

      {isPostgresAuthEnabled() && (
        <StationManagement branchId={branch.id} categories={catsQ.data ?? []} />
      )}

      {isPostgresAuthEnabled() &&
        activeCat &&
        (activeCat === UNCATEGORIZED || catsQ.data?.some((category: any) => category.id === activeCat)) && (
          <BulkCategoryItems
            key={activeCat}
            branchId={branch.id}
            categories={catsQ.data ?? []}
            activeCategoryId={activeCat}
          />
        )}

      <div className="grid min-w-0 gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-base">Categories</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            <button
              onClick={() => setActiveCat(null)}
              className={`w-full rounded-md px-3 py-2 text-left text-sm ${!activeCat ? "bg-primary/15 text-primary" : "hover:bg-muted"}`}
            >
              All items
            </button>
            <button
              onClick={() => setActiveCat(UNCATEGORIZED)}
              className={`w-full rounded-md px-3 py-2 text-left text-sm ${activeCat === UNCATEGORIZED ? "bg-primary/15 text-primary" : "hover:bg-muted"}`}
            >
              Uncategorized
            </button>
            {catsQ.data?.length === 0 && (
              <p className="px-3 py-4 text-sm text-muted-foreground">No categories yet.</p>
            )}
            {catsQ.data?.map((c: any) => (
              <div key={c.id} className="group flex items-center">
                <button
                  onClick={() => setActiveCat(c.id)}
                  className={`flex-1 rounded-md px-3 py-2 text-left text-sm ${activeCat === c.id ? "bg-primary/15 text-primary" : "hover:bg-muted"}`}
                >
                  {c.name}
                </button>
                <CategoryDialog
                  branchId={branch.id}
                  category={c}
                  onSaved={() => qc.invalidateQueries({ queryKey: ["categories"] })}
                />
              </div>
            ))}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-base">
              {activeCat === UNCATEGORIZED
                ? "Uncategorized"
                : activeCat
                  ? catsQ.data?.find((c: any) => c.id === activeCat)?.name
                  : "All items"}
            </CardTitle>
          </CardHeader>
          <CardContent className="min-w-0">
            {itemsQ.isLoading ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : visibleItems.length === 0 ? (
              <div className="py-12 text-center text-muted-foreground">
                <ChefHat className="mx-auto mb-3 h-8 w-8" />
                No items yet.
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {visibleItems.map((it: any) => {
                  const cost = costByItem.get(it.id) as any;
                  const recipeCost = Number(cost?.recipe_cost ?? 0);
                  const foodPct = Number(cost?.food_cost_percent ?? 0);
                  return (
                    <div key={it.id} className="min-w-0 rounded-lg border border-border bg-card p-4">
                      {it.image_url ? (
                        <img
                          src={
                            optimizeCloudinaryImageUrl(it.image_url, {
                              width: 520,
                              height: 360,
                            }) ?? it.image_url
                          }
                          srcSet={cloudinaryImageSrcSet(it.image_url, [320, 520, 760])}
                          sizes="(min-width: 1280px) 25vw, (min-width: 640px) 50vw, 100vw"
                          alt={it.name}
                          loading="lazy"
                          decoding="async"
                          className="mb-3 h-32 w-full rounded-md object-cover"
                        />
                      ) : null}
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium truncate">{it.name}</div>
                          {it.description && (
                            <div className="mt-0.5 text-xs text-muted-foreground line-clamp-2">
                              {it.description}
                            </div>
                          )}
                        </div>
                        <div className="shrink-0 whitespace-nowrap font-mono text-sm">
                          {formatMoney(it.base_price, symbol)}
                        </div>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                        {!isPostgresAuthEnabled() && (
                          <Badge variant="outline">{stationLabel(it.station)}</Badge>
                        )}
                        <Badge
                          variant="outline"
                          className={
                            recipeCost > 0
                              ? "border-success/30 bg-success/10 text-success"
                              : "border-muted bg-muted/40 text-muted-foreground"
                          }
                        >
                          Food cost {formatMoney(recipeCost, symbol)}
                        </Badge>
                        {recipeCost > 0 && (
                          <span className="font-mono text-muted-foreground">
                            {foodPct.toFixed(1)}%
                          </span>
                        )}
                      </div>
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs ${it.is_available ? "bg-success/15 text-success" : "bg-muted text-muted-foreground"}`}
                        >
                          {it.is_available ? "Available" : "Unavailable"}
                        </span>
                        <div className="flex shrink-0 flex-wrap justify-end gap-1">
                          <Button variant="ghost" size="sm" asChild>
                            <Link to="/inventory">Recipe</Link>
                          </Button>
                          <ItemDialog
                            branchId={branch.id}
                            categories={catsQ.data ?? []}
                            item={it}
                            onSaved={() => qc.invalidateQueries({ queryKey: ["items"] })}
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={async () => {
                              const { error } = await supabase
                                .from("menu_items")
                                .delete()
                                .eq("id", it.id);
                              if (error) toast.error(error.message);
                              else {
                                toast.success("Deleted");
                                qc.invalidateQueries({ queryKey: ["items"] });
                              }
                            }}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

const CatSchema = z.object({
  name: z.string().min(1).max(60),
  sort_order: z.number().int(),
  is_active: z.boolean(),
});

function CategoryDialog({
  branchId,
  category,
  onSaved,
}: {
  branchId: string;
  category?: any;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({
    name: category?.name ?? "",
    sort_order: category?.sort_order ?? 0,
    is_active: category?.is_active ?? true,
  });
  const [loading, setLoading] = useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    const p = CatSchema.safeParse({ ...f, sort_order: Number(f.sort_order) });
    if (!p.success) {
      toast.error(p.error.issues[0].message);
      return;
    }
    setLoading(true);
    const { error } = category
      ? await supabase.from("menu_categories").update(p.data).eq("id", category.id)
      : await supabase.from("menu_categories").insert({ ...p.data, branch_id: branchId });
    setLoading(false);
    if (error) toast.error(error.message);
    else {
      toast.success("Saved");
      onSaved();
      setOpen(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {category ? (
          <Button variant="ghost" size="sm" className="opacity-0 group-hover:opacity-100">
            <Pencil className="h-3.5 w-3.5" />
          </Button>
        ) : (
          <Button variant="outline">
            <FolderPlus className="mr-2 h-4 w-4" />
            Category
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{category ? "Edit category" : "New category"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <div className="space-y-1.5">
            <Label>Name</Label>
            <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Sort order</Label>
              <Input
                type="number"
                value={f.sort_order}
                onChange={(e) => setF({ ...f, sort_order: Number(e.target.value) })}
              />
            </div>
            <div className="flex items-center gap-2 pt-6">
              <Switch checked={f.is_active} onCheckedChange={(v) => setF({ ...f, is_active: v })} />
              <Label>Active</Label>
            </div>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={loading}>
              {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const ItemSchema = z.object({
  category_id: z.string().uuid().nullable(),
  name: z.string().min(1).max(80),
  description: z.string().max(500).optional().nullable(),
  image_url: z.string().url().optional().nullable(),
  base_price: z.number().min(0),
  is_available: z.boolean(),
  is_veg: z.boolean().nullable(),
  station: z.enum(["bbq", "bread", "kitchen"]).nullable(),
  is_best_seller: z.boolean(),
  is_chef_recommended: z.boolean(),
  is_popular: z.boolean(),
  is_new_item: z.boolean(),
  spice_level: z.string().max(40).optional().nullable(),
  serving_size: z.string().max(60).optional().nullable(),
  prep_time_min: z.number().int().min(0).max(240),
});

function ItemDialog({
  branchId,
  categories,
  item,
  onSaved,
}: {
  branchId: string;
  categories: any[];
  item?: any;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({
    category_id: item?.category_id ?? (categories[0]?.id ?? UNCATEGORIZED),
    name: item?.name ?? "",
    description: item?.description ?? "",
    image_url: item?.image_url ?? "",
    base_price: String(item?.base_price ?? "0"),
    is_available: item?.is_available ?? true,
    is_veg: item?.is_veg ?? null,
    station: item?.station ?? "unassigned",
    is_best_seller: item?.is_best_seller ?? false,
    is_chef_recommended: item?.is_chef_recommended ?? false,
    is_popular: item?.is_popular ?? false,
    is_new_item: item?.is_new_item ?? false,
    spice_level: item?.spice_level ?? "",
    serving_size: item?.serving_size ?? "",
    prep_time_min: String(item?.prep_time_min ?? "15"),
  });
  const [loading, setLoading] = useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    const p = ItemSchema.safeParse({
      ...f,
      category_id: f.category_id === UNCATEGORIZED ? null : f.category_id,
      base_price: Number(f.base_price),
      prep_time_min: Number(f.prep_time_min),
      description: f.description || null,
      image_url: f.image_url || null,
      is_veg: f.is_veg,
      station: f.station === "unassigned" ? null : f.station,
      spice_level: f.spice_level || null,
      serving_size: f.serving_size || null,
    });
    if (!p.success) {
      toast.error(p.error.issues[0].message);
      return;
    }
    setLoading(true);
    const { error } = item
      ? await supabase.from("menu_items").update(p.data).eq("id", item.id)
      : await supabase.from("menu_items").insert({ ...p.data, branch_id: branchId });
    setLoading(false);
    if (error) toast.error(error.message);
    else {
      toast.success("Saved");
      onSaved();
      setOpen(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {item ? (
          <Button variant="ghost" size="sm">
            <Pencil className="h-4 w-4" />
          </Button>
        ) : (
          <Button>
            <Plus className="mr-2 h-4 w-4" />
            Item
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{item ? "Edit item" : "New item"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <div className="space-y-1.5">
            <Label>Category</Label>
            <Select value={f.category_id} onValueChange={(v) => setF({ ...f, category_id: v })}>
              <SelectTrigger>
                <SelectValue placeholder="Select category" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={UNCATEGORIZED}>Uncategorized</SelectItem>
                {categories.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Name</Label>
            <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
          </div>
          {!isPostgresAuthEnabled() && (
            <div className="space-y-1.5">
              <Label>Preparation station</Label>
              <Select value={f.station} onValueChange={(station) => setF({ ...f, station })}>
                <SelectTrigger>
                  <SelectValue placeholder="Choose a station" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="unassigned">Unassigned</SelectItem>
                  {MENU_STATIONS.map((station) => (
                    <SelectItem key={station.value} value={station.value}>
                      {station.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1.5">
            <Label>Description</Label>
            <Textarea
              value={f.description}
              onChange={(e) => setF({ ...f, description: e.target.value })}
              rows={2}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Image URL</Label>
            <Input
              value={f.image_url}
              onChange={(e) => setF({ ...f, image_url: e.target.value })}
              placeholder="Paste Cloudinary image URL"
            />
            <p className="text-xs leading-5 text-muted-foreground">
              Design menu item images at 1200 x 800 px. Paste the normal Cloudinary URL; the
              website will resize and optimize it automatically.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Base price</Label>
              <Input
                type="number"
                step="0.01"
                value={f.base_price}
                onChange={(e) => setF({ ...f, base_price: e.target.value })}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label>Prep time (min)</Label>
              <Input
                type="number"
                value={f.prep_time_min}
                onChange={(e) => setF({ ...f, prep_time_min: e.target.value })}
              />
            </div>
            <div className="flex items-center gap-2">
              <Switch
                checked={f.is_available}
                onCheckedChange={(v) => setF({ ...f, is_available: v })}
              />
              <Label>Available</Label>
            </div>
            <div className="flex items-center gap-2">
              <Switch
                checked={f.is_veg === true}
                onCheckedChange={(v) => setF({ ...f, is_veg: v ? true : null })}
              />
              <Label>Veg</Label>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Spice level</Label>
              <Input
                value={f.spice_level}
                onChange={(e) => setF({ ...f, spice_level: e.target.value })}
                placeholder="Mild, normal, spicy"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Serving size</Label>
              <Input
                value={f.serving_size}
                onChange={(e) => setF({ ...f, serving_size: e.target.value })}
                placeholder="Half, full, 2 persons"
              />
            </div>
          </div>
          <div className="grid gap-3 rounded-md border border-border p-3 sm:grid-cols-2">
            <BadgeSwitch
              label="Best seller"
              checked={f.is_best_seller}
              onCheckedChange={(is_best_seller) => setF({ ...f, is_best_seller })}
            />
            <BadgeSwitch
              label="Chef recommendation"
              checked={f.is_chef_recommended}
              onCheckedChange={(is_chef_recommended) => setF({ ...f, is_chef_recommended })}
            />
            <BadgeSwitch
              label="Popular"
              checked={f.is_popular}
              onCheckedChange={(is_popular) => setF({ ...f, is_popular })}
            />
            <BadgeSwitch
              label="New item"
              checked={f.is_new_item}
              onCheckedChange={(is_new_item) => setF({ ...f, is_new_item })}
            />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={loading}>
              {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function BadgeSwitch({
  label,
  checked,
  onCheckedChange,
}: {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-3 rounded-md bg-background/35 px-3 py-2">
      <span className="text-sm font-medium">{label}</span>
      <Switch checked={checked} onCheckedChange={onCheckedChange} />
    </label>
  );
}
