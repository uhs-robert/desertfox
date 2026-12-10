import { LIST_KIND_MODES } from "../shared/command.ts";
import { define } from "../shared/registry/builtin.ts";
import { WHERE, WHERE_SHORT } from "./open_target.ts";

const INTO_LIST = { name: "into_list", type: "bool", default: false, description: "Start list mode when the rows have actions." } as const;

define("cmdline.open", {
  completion: "hidden",
  label: "Command line",
  intent: "Open the command line, with text already typed if given.",
  params: [{ name: "text", type: "string", optional: true, description: "Put this text in the line." }],
  bridge: false,
  runs_in: "content",
  repeatable: false,
  bundle: "cmdline",
  modes: ["normal", "media", "item", "devtools"],
});

define("cmdline.next_completion", {
  completion: "hidden",
  label: "Next completion",
  intent: "Select the next completion in the command line. With into_list, on rows that have actions it also starts list mode.",
  params: [INTO_LIST],
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["cmdline", "list", ...LIST_KIND_MODES],
  bundle: "cmdline",
});

define("cmdline.prev_completion", {
  completion: "hidden",
  label: "Previous completion",
  intent: "Select the previous completion in the command line. With into_list, on rows that have actions it also starts list mode.",
  params: [INTO_LIST],
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["cmdline", "list", ...LIST_KIND_MODES],
  bundle: "cmdline",
});

define("cmdline.submit", {
  completion: "hidden",
  label: "Submit",
  intent: "Run the text typed in the command line. With where, a command that opens a page opens it there instead of where the text says.",
  params: [{ name: "where", type: "enum", values: WHERE, optional: true, short: WHERE_SHORT, description: { here: "Open here.", tab: "Open in a new tab.", background: "Open in a background tab.", window: "Open in a new window." } }],
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["cmdline", "list", ...LIST_KIND_MODES],
  bundle: "cmdline",
});

define("cmdline.history", {
  completion: "hidden",
  label: "History",
  intent: "Recall a command from history. It puts an earlier or later command into the command line.",
  params: [{ name: "direction", type: "enum", values: ["prev", "next"], value_labels: { prev: "to older entry", next: "to newer entry" } }],
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["cmdline"],
  bundle: "cmdline",
});

define("cmdline.close", {
  completion: "hidden",
  label: "Close line",
  intent: "Close the command line. The default key Ctrl+C leaves the key to the browser while text in the line is selected, so it copies.",
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["cmdline", "list", ...LIST_KIND_MODES],
  bundle: "cmdline",
});

define("cmdline.clear", {
  completion: "hidden",
  label: "Clear line",
  intent: "Delete the text typed in the command line.",
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["cmdline"],
  bundle: "cmdline",
});

define("cmdline.help", {
  completion: "hidden",
  label: "Command help",
  intent: "Open help for the selected or typed command.",
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["cmdline"],
  bundle: "cmdline",
});

define("list.select", {
  completion: "hidden",
  label: "Select tabs",
  intent: "Select or deselect tabs: one, a range, all or the inverse.",
  params: [
    {
      name: "action",
      type: "enum",
      values: ["toggle", "clear", "range", "unmark_range", "all", "invert"],
      description: {
        toggle: "Select or deselect the highlighted tab, then move down.",
        clear: "Deselect every tab.",
        range: "Start or end a range that selects as the highlight moves.",
        unmark_range: "Start or end a range that deselects as the highlight moves.",
        all: "Select every tab the list shows.",
        invert: "Flip the selection of every tab the list shows.",
      },
    },
  ],
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["list", ...LIST_KIND_MODES],
  bundle: "cmdline",
});

define("list.move", {
  completion: "hidden",
  label: "Move in the list",
  intent: "Move the highlight in list mode. The row goes into the line.",
  params: [{ name: "to", type: "enum", values: ["next", "prev", "first", "last"], description: { next: "Go to the row below, stopping at the last.", prev: "Go to the row above, stopping at the first.", first: "Go to the first row.", last: "Go to the last row." } }],
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["list", ...LIST_KIND_MODES],
  bundle: "cmdline",
});

define("list.leave", {
  completion: "hidden",
  label: "Leave list mode",
  intent: "Leave list mode: back to typing, or close the line.",
  params: [{ name: "to", type: "enum", values: ["type", "close"], description: { type: "Go back to typing, with the caret at the end.", close: "Close the line." } }],
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["list", ...LIST_KIND_MODES],
  bundle: "cmdline",
});

define("list.keys", {
  completion: "hidden",
  label: "Show the list keys",
  intent: "Show the keys of list mode in a panel above the rows. The key or Escape closes it.",
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["list", ...LIST_KIND_MODES],
  bundle: "cmdline",
});
