import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  createStationPostgres,
  deleteStationPostgres,
  listStationsPostgres,
  setStationCategoriesPostgres,
  updateStationPostgres,
} from "@/lib/station.postgres.functions";

type Category = { id: string; name: string; station_id?: string | null };
type Station = {
  id: string;
  name: string;
  sort_order: number;
  category_ids: string[];
};

export function StationManagement({
  branchId,
  categories,
}: {
  branchId: string;
  categories: Category[];
}) {
  const queryClient = useQueryClient();
  const stationsQuery = useQuery({
    queryKey: ["stations", branchId],
    queryFn: () => listStationsPostgres({ data: { branchId } }),
  });
  const stations = (stationsQuery.data ?? []) as Station[];
  const [savingStationId, setSavingStationId] = useState<string | null>(null);
  const [categoryDrafts, setCategoryDrafts] = useState<Record<string, string[]>>({});

  async function saveCategoryAssignments(station: Station) {
    const categoryIds = categoryDrafts[station.id] ?? station.category_ids;
    setSavingStationId(station.id);
    try {
      await setStationCategoriesPostgres({ data: { stationId: station.id, categoryIds } });
      setCategoryDrafts((drafts) => {
        const nextDrafts = { ...drafts };
        delete nextDrafts[station.id];
        return nextDrafts;
      });
      await queryClient.invalidateQueries({ queryKey: ["stations", branchId] });
      await queryClient.invalidateQueries({ queryKey: ["categories", branchId] });
      toast.success("Station categories saved.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save station categories.");
    } finally {
      setSavingStationId(null);
    }
  }

  async function deleteStation(station: Station) {
    if (!window.confirm(`Delete "${station.name}"? Its categories will be unassigned.`)) return;
    try {
      await deleteStationPostgres({ data: { stationId: station.id } });
      await queryClient.invalidateQueries({ queryKey: ["stations", branchId] });
      await queryClient.invalidateQueries({ queryKey: ["categories", branchId] });
      toast.success("Station deleted. Categories and menu items were preserved.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete the station.");
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <div>
          <CardTitle className="text-base">Stations</CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            Group menu categories by the station that prepares them.
          </p>
        </div>
        <StationForm
          branchId={branchId}
          onSaved={() => queryClient.invalidateQueries({ queryKey: ["stations", branchId] })}
        />
      </CardHeader>
      <CardContent className="space-y-4">
        {stationsQuery.isLoading ? (
          <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading stations...
          </div>
        ) : stationsQuery.isError ? (
          <p role="alert" className="py-2 text-sm text-destructive">
            {stationsQuery.error instanceof Error
              ? stationsQuery.error.message
              : "Could not load stations."}
          </p>
        ) : stations.length === 0 ? (
          <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
            No stations yet. Create one to organize categories.
          </p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {stations.map((station) => {
              const selectedIds = new Set(categoryDrafts[station.id] ?? station.category_ids);
              const hasDraft = categoryDrafts[station.id] !== undefined;
              const isSaving = savingStationId === station.id;
              return (
                <section key={station.id} className="rounded-lg border p-4">
                  <div className="mb-3 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="truncate font-medium">{station.name}</h3>
                      <p className="text-xs text-muted-foreground">
                        {station.category_ids.length}{" "}
                        {station.category_ids.length === 1 ? "category" : "categories"}
                      </p>
                    </div>
                    <div className="flex shrink-0">
                      <StationForm
                        branchId={branchId}
                        station={station}
                        onSaved={() =>
                          queryClient.invalidateQueries({ queryKey: ["stations", branchId] })
                        }
                      />
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={`Delete ${station.name}`}
                        onClick={() => void deleteStation(station)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                  {categories.length === 0 ? (
                    <p className="text-sm text-muted-foreground">Create a category to assign it.</p>
                  ) : (
                    <div className="max-h-44 space-y-2 overflow-y-auto rounded-md bg-muted/30 p-2">
                      {categories.map((category) => {
                        const assignedElsewhere =
                          category.station_id != null && category.station_id !== station.id;
                        const checked = selectedIds.has(category.id);
                        return (
                          <label
                            key={category.id}
                            className="flex items-center gap-2 text-sm"
                            title={assignedElsewhere ? "Assigned to another station" : undefined}
                          >
                            <Checkbox
                              checked={checked}
                              disabled={isSaving || assignedElsewhere}
                              onCheckedChange={(value) => {
                                const nextIds = new Set(selectedIds);
                                if (value === true) nextIds.add(category.id);
                                else nextIds.delete(category.id);
                                setCategoryDrafts((drafts) => ({
                                  ...drafts,
                                  [station.id]: [...nextIds],
                                }));
                              }}
                            />
                            <span className="truncate">{category.name}</span>
                            {assignedElsewhere && (
                              <span className="ml-auto text-xs text-muted-foreground">
                                Assigned elsewhere
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  )}
                  {hasDraft && (
                    <Button
                      type="button"
                      size="sm"
                      className="mt-3"
                      disabled={isSaving}
                      onClick={() => void saveCategoryAssignments(station)}
                    >
                      {isSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                      Save categories
                    </Button>
                  )}
                  {isSaving && (
                    <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                      <Loader2 className="h-3 w-3 animate-spin" /> Saving assignments...
                    </p>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function StationForm({
  branchId,
  station,
  onSaved,
}: {
  branchId: string;
  station?: Station;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(station?.name ?? "");
  const [sortOrder, setSortOrder] = useState(String(station?.sort_order ?? 0));
  const [isSaving, setIsSaving] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsedSortOrder = Number(sortOrder);
    if (!Number.isInteger(parsedSortOrder)) {
      toast.error("Sort order must be a whole number.");
      return;
    }

    setIsSaving(true);
    try {
      if (station) {
        await updateStationPostgres({
          data: { stationId: station.id, name: name.trim(), sortOrder: parsedSortOrder },
        });
      } else {
        await createStationPostgres({
          data: { branchId, name: name.trim(), sortOrder: parsedSortOrder },
        });
      }
      onSaved();
      toast.success(station ? "Station updated." : "Station created.");
      setOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the station.");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) {
          setName(station?.name ?? "");
          setSortOrder(String(station?.sort_order ?? 0));
        }
      }}
    >
      <DialogTrigger asChild>
        {station ? (
          <Button type="button" size="icon" variant="ghost" aria-label={`Edit ${station.name}`}>
            <Pencil className="h-4 w-4" />
          </Button>
        ) : (
          <Button type="button" size="sm">
            <Plus className="mr-2 h-4 w-4" /> Add station
          </Button>
        )}
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{station ? "Edit station" : "Create station"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor={`station-name-${station?.id ?? "new"}`}>Name</Label>
              <Input
                id={`station-name-${station?.id ?? "new"}`}
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={60}
                required
                autoFocus
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor={`station-order-${station?.id ?? "new"}`}>Display order</Label>
              <Input
                id={`station-order-${station?.id ?? "new"}`}
                type="number"
                step="1"
                value={sortOrder}
                onChange={(event) => setSortOrder(event.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={isSaving || !name.trim()}>
              {isSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              {station ? "Save changes" : "Create station"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
