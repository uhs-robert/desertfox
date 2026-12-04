// The keys panel of list mode, a lazy chunk of the command line page. `?` shows all the keys of the row kind, and a held prefix shows the keys that follow it. It draws with the which-key panel's own element tree and sheet.

import type { TreeBranch } from "../shared/prefix_tree.ts";
import type { WhichKeyPanel } from "../shared/messages/content.ts";
import { list_mode_rows, panel_after_prefix } from "../shared/whichkey/rows.ts";
import { fit_chip, render_panel } from "../shared/whichkey/render.ts";
import { STYLE } from "../shared/whichkey/style.ts";
import { create_which_key_timer } from "../shared/whichkey/timer.ts";
import { watch_stored } from "../shared/storage_watch.ts";
import { FIRST_READ_DEADLINE_MS, THEME_STORAGE_KEY } from "../shared/theme/apply.ts";
import type { StoredTheme } from "../shared/theme/apply.ts";
import { KEYS_PANEL_GLOBAL } from "./keys_panel_types.ts";
import type { KeysPanel, KeysPanelDeps } from "./keys_panel_types.ts";

// The columns come from a fixed height, not the frame's: the frame is as tall as the line and grows with the panel. 272 px leaves room for 8 rows in a column.
const COLUMN_HEIGHT_PX = 272;

// The structure sheet is the page panel's, with the floating position taken out. The panel never takes a click or the focus, so the input keeps the caret, and the body does not scroll, because Firefox makes a scroller reachable by keyboard.
const IN_LINE_STYLE = `
.desertfox-whichkey { position: static; width: fit-content; max-width: none; margin: 6px 12px; pointer-events: none; user-select: none; }
.body { max-height: calc(12 * 22px * var(--desertfox-font-scale, 1) + 72px); overflow: hidden; }`;

function create_keys_panel(deps: KeysPanelDeps): KeysPanel {
  const root = deps.host_.attachShadow({ mode: "open" });
  const surface = Object.assign(document.createElement("div"), { className: "desertfox-whichkey" });
  // The look is the ui style's panels text from the stored record, the same text the page panels draw with. The panel stays hidden until the first read returns or the deadline passes, so no frame shows it unstyled.
  const look = document.createElement("style");
  if (typeof browser !== "undefined") {
    surface.style.visibility = "hidden";
    // A read that never returns cannot hide the panel for good, as for the page surfaces.
    setTimeout(() => (surface.style.visibility = ""), FIRST_READ_DEADLINE_MS);
  }
  watch_stored<StoredTheme>(THEME_STORAGE_KEY, (theme) => {
    look.textContent = theme?.ui_style?.panels ?? "";
    surface.style.visibility = "";
  });
  root.append(Object.assign(document.createElement("style"), { textContent: STYLE + IN_LINE_STYLE }), look, surface);
  const list_modes = deps.opened_.list_modes as Record<string, TreeBranch | undefined>;
  const kind_tree = () => list_modes[deps.mode_name_()]!;
  const find_command = (id: string) => deps.opened_.commands.find((command) => command.id === id);
  const title = () => `${deps.mode_name_().replace(/^list_/, "")} keys`;
  const footer = [...(deps.close_key_ ? [[deps.close_key_, "close"] as const] : []), ["ESC", "close"] as const];
  const border = deps.keymap_?.which_key_border ?? "square";
  // The full panel stays until its key or Escape, and a prefix panel drawn over it gives it back when the prefix ends. A prefix panel alone goes with the typed keys.
  let full_open = false;
  let shown: "all" | "prefix" | undefined;
  const draw = (kind: "all" | "prefix", panel: WhichKeyPanel) => {
    const { parts, chip } = render_panel(document, panel, footer, COLUMN_HEIGHT_PX);
    surface.replaceChildren(...parts);
    deps.host_.hidden = false;
    shown = kind;
    fit_chip(chip, panel.title);
    deps.resized_();
  };
  const hide = () => {
    if (!shown) return;
    shown = undefined;
    deps.host_.hidden = true;
    surface.replaceChildren();
    deps.resized_();
  };
  const show_full = () => draw("all", { title: [title()], rows: list_mode_rows(kind_tree(), list_modes.list, find_command), border: border });
  const follow = create_which_key_timer(
    () => deps.keymap_?.which_key_delay_ms,
    (prefix, _is_current, drawn) => {
      if (!prefix) return shown === "prefix" ? (full_open ? show_full() : hide()) : undefined;
      const panel = panel_after_prefix(kind_tree(), prefix.typed_, find_command, border);
      if (panel.rows.length === 0) return;
      draw("prefix", panel);
      drawn();
    },
    () => deps.keymap_?.which_key_skip,
  );
  return {
    show_all_: () => {
      full_open = true;
      show_full();
    },
    follow_prefix_: (typed) => follow(typed && { typed_: typed }),
    close_: () => {
      full_open = false;
      follow(undefined);
      hide();
    },
    is_open_: () => full_open,
    is_shown_: () => shown !== undefined,
  };
}

(globalThis as Record<string, unknown>)[KEYS_PANEL_GLOBAL] = create_keys_panel;
