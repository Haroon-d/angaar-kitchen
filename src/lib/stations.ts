export const MENU_STATIONS = [
  { value: "bbq", label: "BBQ" },
  { value: "bread", label: "Bread station" },
  { value: "kitchen", label: "Kitchen" },
] as const;

export type MenuStation = (typeof MENU_STATIONS)[number]["value"];

export function stationLabel(value: string | null | undefined) {
  return MENU_STATIONS.find((station) => station.value === value)?.label ?? "Unassigned";
}
