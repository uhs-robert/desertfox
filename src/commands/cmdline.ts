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
  modes: ["cmdline", "list", "list_tab"],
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
  modes: ["cmdline", "list", "list_tab"],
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
  modes: ["cmdline", "list", "list_tab"],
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

define("list.act", {
  completion: "hidden",
  label: "Act on rows",
  intent: "Act on the selected tabs. With none selected, act on the highlighted row.",
  params: [
    {
      name: "action",
      type: "enum",
      values: ["unload", "close", "mute", "pin", "reopen"],
      description: {
        unload: "Unload the loaded tabs, or load all when none is loaded.",
        close: "Close the tabs and move the highlight to the next row.",
        mute: "Mute all when any is not muted, else unmute all.",
        pin: "Pin all when any is not pinned, else unpin all.",
        reopen: "Ask for a container, then reopen the tabs in it.",
      },
    },
  ],
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["list_tab"],
  bundle: "cmdline",
});

define("list.select", {
  completion: "hidden",
  label: "Select tabs",
  intent: "Select or deselect the highlighted tab. Or clear the selection.",
  params: [{ name: "action", type: "enum", values: ["toggle", "clear"], description: { toggle: "Select or deselect the highlighted tab, then move down.", clear: "Deselect every tab." } }],
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["list", "list_tab"],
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
  modes: ["list", "list_tab"],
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
  modes: ["list", "list_tab"],
  bundle: "cmdline",
});

define("list.keys", {
  completion: "hidden",
  label: "Show the list keys",
  intent: "Show the keys of list mode in a panel above the rows. The key or Escape closes it.",
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["list", "list_tab"],
  bundle: "cmdline",
});
