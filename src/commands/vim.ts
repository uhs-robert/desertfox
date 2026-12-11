import { define } from "../shared/registry/builtin.ts";

// The code of every command below sits in the `vim` bundle, and the keys of its mode are in the `vim` section of the default keymap.
const IN_VIM = { bridge: false, runs_in: "content", repeatable: false, modes: ["vim"], bundle: "vim" } as const;

define("vim.enter", {
  label: "Vim mode",
  intent: "Stop typing in the text box and keep the cursor there. This is normal mode inside the box, as in vim. It works in a text area and in a text, search, url, tel or password box, and does nothing in any other field. Escape leaves the box.",
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["insert"],
});

define("vim.enter_insert", {
  label: "Back to insert mode",
  intent: "Type in the text box again. The box keeps the focus and insert mode starts there. The place decides where the cursor goes first, and a new line opens below or above.",
  params: [
    {
      name: "where",
      type: "enum",
      values: ["here", "after", "line_start", "line_end", "below", "above"],
      default: "here",
      value_labels: { after: "after the cursor", line_start: "at the line start", line_end: "at the line end", below: "on a new line below", above: "on a new line above" },
      description: {
        after: "Start after the cursor.",
        line_start: "Start at the first character of the line that is not blank.",
        line_end: "Start at the end of the line.",
        below: "Open a new line below and start there.",
        above: "Open a new line above and start there.",
      },
    },
  ],
  ...IN_VIM,
});
