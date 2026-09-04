import { getSelectListTheme, type Theme } from "@earendil-works/pi-coding-agent";
import {
  Container,
  Input,
  SelectList,
  Spacer,
  Text,
  type KeybindingsManager,
  type TUI,
} from "@earendil-works/pi-tui";

const MAX_VISIBLE = 12;

/** One switchable list of model IDs, e.g. the model scope or every logged-in model. */
export interface PickerView {
  label: string;
  options: string[];
}

/** Single-choice picker over model IDs, filtered by substring, with tab switching views. */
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
    this.addChild(new Text(theme.fg("accent", theme.bold(title)), 1, 0));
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
    keys.push("esc cancel");
    this.hint.setText(this.theme.fg("dim", `${view.label} · ${keys.join(" · ")}`));

    const needle = this.query.toLowerCase();
    const matches = view.options.filter((option) => option.toLowerCase().includes(needle));
    this.listContainer.clear();

    if (matches.length === 0) {
      this.list = undefined;
      this.listContainer.addChild(new Text(this.theme.fg("warning", `  No model matches '${this.query}'`), 1, 0));
      return;
    }

    const list = new SelectList(
      matches.map((option) => ({ value: option, label: option })),
      Math.min(matches.length, MAX_VISIBLE),
      getSelectListTheme(),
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
