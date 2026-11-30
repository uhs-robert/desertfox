import { define } from "../shared/registry/builtin.ts";
import { RuntimeRefusal } from "../shared/command.ts";

// The keys of the devtools mode, for Firefox's DevTools. The extension writes them into the browser module's state (`keymap_mode_rows_of`). It has no focus in DevTools, so a run from the extension always refuses.
const refuse = () => {
  throw new RuntimeRefusal("Works only in DevTools");
};

define("devtools.move", {
  name: "devtools_move",
  completion: "hidden",
  modes: ["devtools"],
  label: "Move in the list",
  intent: "Move to another row of the focused DevTools list or tree. The directions are the next or previous row, out of or into a branch, and the first or last row.",
  params: [
    {
      name: "direction",
      type: "enum",
      values: ["down", "up", "collapse", "expand", "first", "last"],
      value_labels: { down: "down", up: "up", collapse: "collapse", expand: "expand", first: "first", last: "last" },
      description: { down: "Go to the next row.", up: "Go to the previous row.", collapse: "Collapse the row, or go to its parent.", expand: "Expand the row, or go to its first child.", first: "Go to the first row.", last: "Go to the last row." },
    },
  ],
  bridge: false,
  runs_in: "background",
  run: refuse,
});

define("devtools.hints", {
  name: "devtools_hints",
  completion: "hidden",
  modes: ["devtools"],
  label: "Hints in DevTools",
  intent: "Label the tabs, buttons, rows and panes of DevTools.",
  bridge: false,
  runs_in: "background",
  run: refuse,
});

define("devtools.visual", {
  name: "devtools_visual",
  completion: "hidden",
  modes: ["devtools"],
  label: "Visual mode in DevTools",
  intent: "Start visual mode in the focused DevTools text area.",
  bridge: false,
  runs_in: "background",
  run: refuse,
});

define("devtools.search", {
  name: "devtools_search",
  completion: "hidden",
  modes: ["devtools"],
  label: "Search the Inspector",
  intent: "Search the HTML in the Inspector. The steps focus the search box, or go to the next or previous match.",
  params: [
    {
      name: "step",
      type: "enum",
      values: ["focus", "next", "prev"],
      value_labels: { focus: "focus", next: "next", prev: "previous" },
      description: { focus: "Focus the search box.", next: "Go to the next match.", prev: "Go to the previous match." },
    },
  ],
  bridge: false,
  runs_in: "background",
  run: refuse,
});

define("devtools.tool", {
  name: "devtools_tool",
  completion: "hidden",
  modes: ["devtools"],
  label: "Switch the DevTools tool",
  intent: "Switch to the next or previous DevTools tool. It wraps at the ends.",
  params: [
    {
      name: "direction",
      type: "enum",
      values: ["next", "prev"],
      value_labels: { next: "next", prev: "previous" },
      description: { next: "Go to the next tool.", prev: "Go to the previous tool." },
    },
  ],
  bridge: false,
  runs_in: "background",
  run: refuse,
});
