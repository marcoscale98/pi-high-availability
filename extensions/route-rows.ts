import { summarizeRoutes } from "./ha-core.ts";

/** A selectable spot in the edit grid: a fallback model, or a control next to the route. */
export type RouteCell =
  | { kind: "fallback"; source: string; index: number; /** Position in the displayed chain. */ column: number }
  | { kind: "add"; source: string }
  | { kind: "mirror"; source: string }
  | { kind: "delete"; source: string }
  /** Actions on the whole configuration, in the last row, which has no models. */
  | { kind: "add-route" | "replace-model" | "delete-model"; source: "" };

export interface RouteRow {
  models: string[];
  mirrored: boolean;
  cells: RouteCell[];
}

/** The `/ha` rows with what can be selected in each one, then the general actions. In `A ↔ B` each side is the other's fallback. */
export function routeRows(routes: Record<string, string[]>): RouteRow[] {
  const rows = summarizeRoutes(routes).map(({ models, mirrored }): RouteRow => {
    const [source, ...targets] = models as [string, ...string[]];
    const cells: RouteCell[] = targets.map((_, index) => ({ kind: "fallback", source, index, column: index + 1 }));
    if (mirrored) cells.unshift({ kind: "fallback", source: targets[0]!, index: 0, column: 0 });
    cells.push({ kind: "add", source });
    if (targets.length === 1) cells.push({ kind: "mirror", source });
    cells.push({ kind: "delete", source });
    return { models, mirrored, cells };
  });
  const actions: RouteCell[] = [{ kind: "add-route", source: "" }];
  if (rows.length > 0) actions.push({ kind: "replace-model", source: "" }, { kind: "delete-model", source: "" });
  return [...rows, { models: [], mirrored: false, cells: actions }];
}

const sameCell = (a: RouteCell, b: RouteCell) =>
  a.kind === b.kind && a.source === b.source && (a.kind !== "fallback" || a.index === (b as typeof a).index);

/** The cell to select in a row when arriving from another one: the same control or the closest model. */
function closestCell(row: RouteRow, from: RouteCell | undefined): RouteCell {
  const control = from && from.kind !== "fallback" && row.cells.find((cell) => cell.kind === from.kind);
  if (control) return control;
  const column = from?.kind === "fallback" ? from.column : 1;
  const models = row.cells.filter((cell) => cell.kind === "fallback");
  return models.toSorted((a, b) => Math.abs(a.column - column) - Math.abs(b.column - column))[0] ?? row.cells[0]!;
}

/** Find the focused cell after the routes changed, staying on its route when the cell is gone. */
export function resolveRouteFocus(rows: RouteRow[], focus: RouteCell | undefined): RouteCell | undefined {
  if (focus) {
    const exact = rows.flatMap((row) => row.cells).find((cell) => sameCell(cell, focus));
    if (exact) return exact;
    const row = rows.find((candidate) => candidate.cells.some((cell) => cell.source === focus.source));
    if (row) return closestCell(row, focus);
  }
  return rows[0] && closestCell(rows[0], undefined);
}

export function moveRouteFocus(
  rows: RouteRow[],
  focus: RouteCell,
  direction: "up" | "down" | "left" | "right",
): RouteCell {
  const rowIndex = rows.findIndex((row) => row.cells.some((cell) => sameCell(cell, focus)));
  const row = rows[rowIndex];
  if (!row) return focus;
  if (direction === "up" || direction === "down") {
    const step = direction === "up" ? -1 : 1;
    return closestCell(rows[(rowIndex + step + rows.length) % rows.length]!, focus);
  }
  const cellIndex = row.cells.findIndex((cell) => sameCell(cell, focus));
  return row.cells[cellIndex + (direction === "left" ? -1 : 1)] ?? focus;
}
