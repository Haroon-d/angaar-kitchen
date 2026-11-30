import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChefHat, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { appDb } from "@/lib/app-db";
import { optimizeCloudinaryImageUrl } from "@/lib/image-delivery";
import { moveMenuItemsToCategoryPostgres } from "@/lib/station.postgres.functions";

type Category = { id: string; name: string };
type MenuItem = {
  id: string;
  category_id: string | null;
  name: string;
  image_url: string | null;
};

const UNCATEGORIZED = "__uncategorized__";

export function BulkCategoryItems({
  branchId,
  categories,
  activeCategoryId,
}: {
  branchId: string;
  categories: Category[];
  activeCategoryId: string | null;
}) {
  const queryClient = useQueryClient();
  const [targetCategoryId, setTargetCategoryId] = useState(activeCategoryId ?? "");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [isMoving, setIsMoving] = useState(false);
  const itemsQuery = useQuery({
    queryKey: ["items-all", branchId],
    queryFn: async () => {
      const { data, error } = await appDb
        .from("menu_items")
        .select("*")
        .eq("branch_id", branchId)
        .order("sort_order")
        .order("name");
      if (error) throw new Error(error.message);
      return (data ?? []) as MenuItem[];
    },
  });
  const filteredItems = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return (itemsQuery.data ?? []).filter((item) =>
      query ? item.name.toLocaleLowerCase().includes(query) : true,
    );
  }, [itemsQuery.data, search]);
  const categoryNameById = useMemo(
    () => new Map(categories.map((category) => [category.id, category.name])),
    [categories],
  );

  async function moveSelectedItems() {
    if (!selectedIds.size || !targetCategoryId) return;
    setIsMoving(true);
    try {
      const result = await moveMenuItemsToCategoryPostgres({
        data: {
          branchId,
          categoryId: targetCategoryId === UNCATEGORIZED ? null : targetCategoryId,
          itemIds: [...selectedIds],
        },
      });
      setSelectedIds(new Set());
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["items", branchId] }),
        queryClient.invalidateQueries({ queryKey: ["items-all", branchId] }),
      ]);
      const destination = targetCategoryId === UNCATEGORIZED
        ? "All items (uncategorized)"
        : categoryNameById.get(targetCategoryId) ?? "the selected category";
      if (result.moved === 0) {
        toast.message(
          `No items moved. ${result.unchanged} selected item${result.unchanged === 1 ? " is" : "s are"} already in ${destination}.`,
        );
      } else if (targetCategoryId === UNCATEGORIZED) {
        toast.success(
          `${result.moved} menu item${result.moved === 1 ? "" : "s"} removed from categor${result.moved === 1 ? "y" : "ies"} and kept in All items.`,
        );
      } else {
        toast.success(
          `${result.moved} menu item${result.moved === 1 ? "" : "s"} moved to ${destination}.${result.unchanged ? ` ${result.unchanged} already there.` : ""}`,
        );
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not move selected menu items.");
    } finally {
      setIsMoving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="text-base">Organize menu items</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              Select items from anywhere in the menu, move them to a category, or remove their
              category assignment. Removed items stay available under All items. A category assigned
              to a station routes future sales there. Move up to 100 at a time.
            </p>
          </div>
          <Badge variant="outline">{selectedIds.size} selected</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="Search menu items"
              className="pl-9"
              placeholder="Search menu items..."
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <Select value={targetCategoryId} onValueChange={setTargetCategoryId}>
            <SelectTrigger className="sm:w-64" aria-label="Destination category">
              <SelectValue placeholder="Choose destination category" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={UNCATEGORIZED}>Remove category (keep in All items)</SelectItem>
              {categories.map((category) => (
                <SelectItem key={category.id} value={category.id}>
                  {category.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            disabled={!selectedIds.size || !targetCategoryId || isMoving}
            onClick={() => void moveSelectedItems()}
          >
            {isMoving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {targetCategoryId === UNCATEGORIZED ? "Remove from category" : "Move selected"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!selectedIds.size || isMoving}
            onClick={() => setSelectedIds(new Set())}
          >
            Clear selection
          </Button>
        </div>

        {itemsQuery.isLoading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading menu items...
          </div>
        ) : itemsQuery.isError ? (
          <p role="alert" className="py-6 text-center text-sm text-destructive">
            {itemsQuery.error instanceof Error
              ? itemsQuery.error.message
              : "Could not load menu items."}
          </p>
        ) : filteredItems.length === 0 ? (
          <div className="py-10 text-center text-sm text-muted-foreground">
            {itemsQuery.data?.length ? "No menu items match this search." : "No menu items yet."}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {filteredItems.map((item) => {
              const selected = selectedIds.has(item.id);
              const currentCategory = item.category_id
                ? (categoryNameById.get(item.category_id) ?? "Uncategorized")
                : "Uncategorized";
              return (
                <button
                  type="button"
                  key={item.id}
                  aria-pressed={selected}
                  onClick={() => {
                    if (!selected && selectedIds.size >= 100) {
                      toast.error("Select no more than 100 items at a time.");
                      return;
                    }
                    setSelectedIds((previous) => {
                      const next = new Set(previous);
                      if (next.has(item.id)) next.delete(item.id);
                      else next.add(item.id);
                      return next;
                    });
                  }}
                  className={`group relative overflow-hidden rounded-lg border text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    selected ? "border-primary ring-2 ring-primary/40" : "hover:border-primary/50"
                  }`}
                >
                  <div className="relative aspect-[4/3] bg-muted">
                    {item.image_url ? (
                      <img
                        src={
                          optimizeCloudinaryImageUrl(item.image_url, {
                            width: 420,
                            height: 320,
                          }) ?? item.image_url
                        }
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center text-muted-foreground">
                        <ChefHat className="h-8 w-8" />
                      </div>
                    )}
                    <span
                      className={`absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full border ${
                        selected
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-white/80 bg-background/90 text-transparent"
                      }`}
                    >
                      {selected ? <Check className="h-4 w-4" /> : null}
                    </span>
                  </div>
                  <div className="p-2.5">
                    <p className="truncate text-sm font-medium">{item.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{currentCategory}</p>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
