import { define } from "../shared/registry/builtin.ts";
import { RuntimeRefusal } from "../shared/command.ts";

// The keys of the popup mode. The browser module walks Firefox's own menus and panels by them, from the rows the extension writes into its state (`keymap_mode_rows_of`). The extension has no focus there, so a run from the extension always refuses.
const refuse = () => {
  throw new RuntimeRefusal("Works only in a menu or panel");
};

define("popup.move", {
  name: "popup_move",
  completion: "hidden",
  modes: ["popup"],
  label: "Move in the menu",
  intent: "Move to another item of the open menu or panel. The directions are the next or previous item, into or out of a submenu, and the first or last item.",
  params: [
    {
      name: "direction",
      type: "enum",
      values: ["down", "up", "left", "right", "first", "last"],
      value_labels: { down: "down", up: "up", left: "left", right: "right", first: "first", last: "last" },
      description: { down: "Go to the next item.", up: "Go to the previous item.", left: "Back out of a submenu.", right: "Open the submenu.", first: "Go to the first item.", last: "Go to the last item." },
    },
  ],
  bridge: false,
  runs_in: "background",
  run: refuse,
});

define("popup.activate", {
  name: "popup_activate",
  completion: "hidden",
  modes: ["popup"],
  label: "Activate the item",
  intent: "Activate the focused item of the menu, as Enter does.",
  bridge: false,
  runs_in: "background",
  run: refuse,
});

define("popup.close", {
  name: "popup_close",
  completion: "hidden",
  modes: ["popup"],
  label: "Close the menu",
  intent: "Close the open menu or panel.",
  bridge: false,
  runs_in: "background",
  run: refuse,
});
