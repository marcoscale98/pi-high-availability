import { getSelectListTheme, type Theme } from "@earendil-works/pi-coding-agent";
import {
  Container,
  Input,
  SelectList,
  Spacer,
  Text,
  type KeybindingsManager,
  type TUI,
  truncateToWidth,
} from "@earendil-works/pi-tui";

const MAX_VISIBLE = 12;

/** One switchable list of model IDs, e.g. the model scope or every logged-in model. */
export interface PickerView {
  label: string;
  /** A plain option is both the returned value and the text shown and filtered. */
  options: (string | { value: string; label: string })[];
  /** What esc does, when it is not going back one screen. */
  escLabel?: string;
}

/**
 * Single-choice picker over model IDs or routes, filtered by substring, with tab switching views.
 * Title lines after the first are shown as plain details.
 */
export class ModelPickerComponent extends Container {
  private readonly input = new Input();
  private readonly hint = new Text("", 1, 0);
  private readonly listContainer = new Container();
  private list: SelectList | undefined;
  private viewIndex = 0;
  private query = "";
  private isFocused = false;

  constructor(
    private readonly tui: TUI,
    private readonly theme: Theme,
    private readonly keybindings: KeybindingsManager,
    private readonly views: PickerView[],
    title: string,
    private readonly done: (choice: string | undefined) => void,
  ) {
    super();
    const [heading, ...details] = title.split("\n");
    this.addChild(new Text(theme.fg("accent", theme.bold(heading!)), 1, 0));
    if (details.length > 0) this.addChild(new Text(details.join("\n"), 1, 0));
    this.addChild(this.hint);
    this.addChild(this.input);
    this.addChild(new Spacer(1));
    this.addChild(this.listContainer);
    this.showMatches();
  }

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(value: boolean) {
    this.isFocused = value;
    this.input.focused = value;
  }

  private showMatches(): void {
    const view = this.views[this.viewIndex]!;
    const keys = ["type to filter", "↑↓ move", "enter select"];
    if (this.views.length > 1) keys.push(`tab ${this.views[(this.viewIndex + 1) % this.views.length]!.label}`);
    keys.push(`esc ${view.escLabel ?? "back"}`);
    this.hint.setText(this.theme.fg("dim", `${view.label} · ${keys.join(" · ")}`));

    const needle = this.query.toLowerCase();
    const matches = view.options
      .map((option) => (typeof option === "string" ? { value: option, label: option } : option))
      .filter((option) => option.label.toLowerCase().includes(needle));
    this.listContainer.clear();

    if (matches.length === 0) {
      this.list = undefined;
      this.listContainer.addChild(new Text(this.theme.fg("warning", `  Nothing matches '${this.query}'`), 1, 0));
      return;
    }

    const list = new SelectList(
      matches,
      Math.min(matches.length, MAX_VISIBLE),
      getSelectListTheme(),
      { truncatePrimary: ({ text, maxWidth }) => truncateToWidth(text, maxWidth, "…") },
    );
    list.onSelect = (item) => this.done(item.value);
    list.onCancel = () => this.done(undefined);
    this.list = list;
    this.listContainer.addChild(list);
  }

  handleInput(data: string): void {
    if (this.keybindings.matches(data, "tui.select.cancel")) {
      this.done(undefined);
      return;
    }

    if (this.views.length > 1 && this.keybindings.matches(data, "tui.input.tab")) {
      this.viewIndex = (this.viewIndex + 1) % this.views.length;
      this.showMatches();
      this.tui.requestRender();
      return;
    }

    if (
      this.keybindings.matches(data, "tui.select.up") ||
      this.keybindings.matches(data, "tui.select.down") ||
      this.keybindings.matches(data, "tui.select.confirm")
    ) {
      this.list?.handleInput(data);
      this.tui.requestRender();
      return;
    }

    this.input.handleInput(data);
    const query = this.input.getValue().trim();
    if (query !== this.query) {
      this.query = query;
      this.showMatches();
    }
    this.tui.requestRender();
  }
}
