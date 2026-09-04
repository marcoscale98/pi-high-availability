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

/** Single-choice picker over model IDs, filtered by substring as the user types. */
export class ModelPickerComponent extends Container {
  private readonly input = new Input();
  private readonly listContainer = new Container();
  private list: SelectList | undefined;
  private query = "";
  private isFocused = false;

  constructor(
    private readonly tui: TUI,
    private readonly theme: Theme,
    private readonly keybindings: KeybindingsManager,
    private readonly options: string[],
    title: string,
    private readonly done: (choice: string | undefined) => void,
  ) {
    super();
    this.addChild(new Text(theme.fg("accent", theme.bold(title)), 1, 0));
    this.addChild(new Text(theme.fg("dim", "type to filter · ↑↓ move · enter select · esc cancel"), 1, 0));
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
    const needle = this.query.toLowerCase();
    const matches = this.options.filter((option) => option.toLowerCase().includes(needle));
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
