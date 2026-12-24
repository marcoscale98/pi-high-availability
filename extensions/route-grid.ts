import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  Container,
  Input,
  type KeybindingsManager,
  Spacer,
  Text,
  type TUI,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { moveRouteFocus, resolveRouteFocus, type RouteCell, type RouteRow } from "./route-rows.ts";

const MAX_VISIBLE = 12;
const GAP = "  ";

export interface RouteGridOptions {
  title: string;
  /** Outcome of the last change, or why the grid was opened. */
  note?: string;
  rows: RouteRow[];
  focus?: RouteCell;
  /** Format a model the way `/ha` does. */
  show: (model: string) => string;
}

/** The `/ha` view with a cursor: up/down change route, left/right change model or control. */
export class RouteGridComponent extends Container {
  private readonly input = new Input();
  private rows: RouteRow[];
  private focus: RouteCell | undefined;
  private query = "";
  private isFocused = false;

  constructor(
    private readonly tui: TUI,
    private readonly theme: Theme,
    private readonly keybindings: KeybindingsManager,
    private readonly options: RouteGridOptions,
    private readonly done: (cell: RouteCell | undefined) => void,
  ) {
    super();
    this.rows = options.rows;
    this.focus = resolveRouteFocus(this.rows, options.focus);
    this.addChild(new Text(theme.fg("accent", theme.bold(options.title)), 1, 0));
    if (options.note) this.addChild(new Text(options.note, 1, 0));
    const keys = ["↑↓ route", "←→ model", "enter change", "type to filter", "esc close"];
    this.addChild(new Text(theme.fg("dim", keys.join(" · ")), 1, 0));
    this.addChild(this.input);
    this.addChild(new Spacer(1));
    this.addChild({ render: (width: number) => this.renderRows(width), invalidate() {} });
  }

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(value: boolean) {
    this.isFocused = value;
    this.input.focused = value;
  }

  private renderChain({ models, mirrored, cells }: RouteRow): string {
    return models
      .map((model, column) => {
        const cell = cells.find((candidate) => candidate.kind === "fallback" && candidate.column === column);
        return this.highlight(cell, this.options.show(model));
      })
      .join(mirrored ? " ↔ " : " → ");
  }

  private renderControls({ models, mirrored, cells }: RouteRow): string {
    const labels = {
      add: "+ add",
      mirror: `[${mirrored ? "x" : " "}] mirror`,
      delete: "✕ delete",
      "add-route": "+ Add route",
      "replace-model": "⇄ Replace model",
      "delete-model": "✕ Delete model",
    };
    const controls = cells
      .filter((cell) => cell.kind !== "fallback")
      .map((cell) => {
        const label = labels[cell.kind];
        if (cell === this.focus) return this.highlight(cell, label);
        return models.length === 0 ? label : this.theme.fg("dim", label);
      });
    // Longer chains have no mirror control: keep "delete" in the same column.
    if (models.length > 0 && controls.length === 2) controls.splice(1, 0, " ".repeat(labels.mirror.length));
    return controls.join(GAP);
  }

  private highlight(cell: RouteCell | undefined, text: string): string {
    return cell && cell === this.focus ? `\x1b[7m${text}\x1b[27m` : text;
  }

  private renderRows(width: number): string[] {
    const focused = this.rows.findIndex((row) => row.cells.includes(this.focus!));
    const start = Math.max(0, Math.min(focused - Math.floor(MAX_VISIBLE / 2), this.rows.length - MAX_VISIBLE));
    const visible = this.rows.slice(start, start + MAX_VISIBLE).map((row) => ({
      row,
      chain: this.renderChain(row),
      controls: this.renderControls(row),
    }));
    // Align the controls in a column when every row fits; otherwise long rows wrap.
    const chainWidth = Math.max(...visible.map(({ chain }) => visibleWidth(chain)));
    const controlsWidth = Math.max(
      ...visible.map(({ row, controls }) => (row.models.length > 0 ? visibleWidth(controls) : 0)),
    );
    const available = Math.max(1, width - 5);
    const aligned = chainWidth + GAP.length + controlsWidth <= available;

    const lines = visible.flatMap(({ row, chain, controls }) => {
      const marker = row === this.rows[focused] ? this.theme.fg("accent", "❯") : " ";
      if (row.models.length === 0) return ["", ` ${marker} ${controls}`];
      const padding = aligned ? " ".repeat(chainWidth - visibleWidth(chain)) : "";
      return wrapTextWithAnsi(`${chain}${padding}${GAP}${controls}`, available)
        .map((line, index) => (index === 0 ? ` ${marker} ${line}` : `     ${line}`));
    });
    if (this.rows.length > MAX_VISIBLE) lines.push(this.theme.fg("dim", `   (${focused + 1}/${this.rows.length})`));
    return lines;
  }

  handleInput(data: string): void {
    const matches = (key: Parameters<KeybindingsManager["matches"]>[1]) => this.keybindings.matches(data, key);
    if (matches("tui.select.cancel")) return this.done(undefined);
    if (this.focus && (matches("tui.select.confirm") || (this.focus.kind === "mirror" && data === " "))) {
      return this.done(this.focus);
    }

    const direction = matches("tui.select.up") ? "up"
      : matches("tui.select.down") ? "down"
      : matches("tui.editor.cursorLeft") ? "left"
      : matches("tui.editor.cursorRight") ? "right"
      : undefined;
    if (direction) {
      if (this.focus) this.focus = moveRouteFocus(this.rows, this.focus, direction);
    } else {
      this.input.handleInput(data);
      const query = this.input.getValue().trim();
      if (query === this.query) return this.tui.requestRender();
      this.query = query;
      const needle = query.toLowerCase();
      this.rows = this.options.rows.filter(
        // The general actions stay reachable whatever the filter.
        (row) => row.models.length === 0 || row.models.some((model) => model.toLowerCase().includes(needle)),
      );
      // Typing looks for a route: leave the general actions for the first match.
      this.focus = resolveRouteFocus(this.rows, this.focus?.source === "" ? undefined : this.focus);
    }
    this.tui.requestRender();
  }
}
