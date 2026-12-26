import { define } from "../shared/registry/builtin.ts";
import { MAX_VIM_KEYS_CHARS } from "../shared/vim_session/vim_macro.ts";
import { REGISTER_PARAM } from "./register_param.ts";

// The names the vim session takes: a letter, the unnamed register, the black hole and the clipboard (`+`, and `*` for the same). The search registers are refused there.
const USE_REGISTER = { ...REGISTER_PARAM, pattern: '^\\s*[A-Za-z"_+*]\\s*$', description: "Use this register instead of the unnamed one." } as const;

// A typed count goes to the engine as digits, so `3G` is line 3 and `G` is the last line. A count of 0 stands for none.
const COUNT_PARAM = { name: "count", type: "int", default: 0, min: 0, description: "Repeat this many times. 0 means no count." } as const;

// The code of every command below sits in the `vim` bundle, and the keys of its mode are in the `vim` section of the default keymap.
const IN_VIM = { bridge: false, runs_in: "content", repeatable: false, modes: ["vim"], bundle: "vim" } as const;

define("vim.enter", {
  label: "Vim mode",
  intent: "Stop typing in the text box and keep the cursor there. This is normal mode inside the box, as in vim. It works in a text area, in a text, search, url, tel, password, email or number box, and in a rich text editing area other than a Draft.js or Slate editor, and does nothing in any other field. Escape leaves the box. In the command line it starts the same mode on the line, and Escape there closes the line.",
  bridge: false,
  runs_in: "content",
  repeatable: false,
  modes: ["insert", "cmdline"],
});

// The step a macro keeps for the keys of a vim mode session (`src/shared/vim_session/vim_macro.ts`).
define("vim.keys", {
  completion: "hidden",
  label: "Vim keys",
  intent: "Run recorded keys of vim mode in the focused text box. A key that finds nothing to act on stops the macro.",
  params: [
    { name: "mode", type: "enum", values: ["vim", "insert"], description: { vim: "Run them as keys of vim mode, not as typed text.", insert: "Type them in the insert mode of a vim mode session." } },
    { name: "keys", type: "string", main: true, blank: true, pattern: `^(?=[^]{1,${MAX_VIM_KEYS_CHARS}}$)[^ ]+(?: [^ ]+)*$`, pattern_message: `must be key names with one space between them, at most ${MAX_VIM_KEYS_CHARS} characters`, description: "Run these keys, with one space between them." },
  ],
  ...IN_VIM,
});

define("vim.enter_insert", {
  label: "Back to insert mode",
  intent: "Type in the text box again. The box keeps the focus and insert mode starts there. The place decides where the cursor goes first, and a new line opens below or above. A count repeats the typed text when the insert ends.",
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
    COUNT_PARAM,
  ],
  count: { param: "count" },
  ...IN_VIM,
});

define("vim.move", {
  label: "Move the cursor",
  intent: "Move the cursor in the text box, as in vim. A line is a line of the text, and a row is one of the rows it wraps to. In a text area or an editable box, moving by line without a count goes by rows unless vim_wrapped_rows is off.",
  params: [
    {
      name: "unit",
      type: "enum",
      values: ["char", "word", "word_end", "line", "row", "row_start", "row_first", "row_end", "line_start", "line_first", "line_end", "start", "end", "find_repeat", "pair", "paragraph"],
      value_labels: { char: "by character", word: "by word", word_end: "to word end", line: "by line", row: "by wrapped row", row_start: "to row start", row_first: "to first non-blank of the row", row_end: "to row end", line_start: "to line start", line_first: "to first non-blank", line_end: "to line end", start: "to text start", end: "to text end", find_repeat: "repeat the character find", pair: "to the matching bracket", paragraph: "by paragraph" },
      description: {
        char: "Move by character.",
        word: "Move by word.",
        word_end: "Move to the end of the word.",
        line: "Move by line.",
        row: "Move by wrapped row.",
        row_start: "Move to the start of the wrapped row.",
        row_first: "Move to the first non-blank of the wrapped row.",
        row_end: "Move to the end of the wrapped row.",
        line_start: "Move to the start of the line.",
        line_first: "Move to the first character that is not blank.",
        line_end: "Move to the end of the line.",
        start: "Move to the start of the text, or to the line of the count.",
        end: "Move to the end of the text, or to the line of the count.",
        find_repeat: "Repeat the last character find.",
        pair: "Move to the matching bracket.",
        paragraph: "Move to the next empty line.",
      },
    },
    { name: "direction", type: "enum", values: ["forward", "back"], default: "forward", value_labels: { back: "backward" }, description: { back: "Move backward." } },
    { name: "big", type: "bool", default: false, description: "Read a word as any run of non-blank characters." },
    COUNT_PARAM,
  ],
  count: { param: "count" },
  ...IN_VIM,
});

define("vim.search", {
  label: "Search for the word",
  intent: "Search the text box for the word under the cursor. With no word there, the next word to its right on the line is used. The search matches whole words with the same case and wraps around the text, as `*` and `#` do in vim. With last, repeat the previous search instead, as `n` and `N` do.",
  params: [
    { name: "direction", type: "enum", values: ["forward", "back"], default: "forward", value_labels: { back: "backward" }, description: { back: "Search backward." } },
    { name: "last", type: "bool", default: false, description: "Repeat the last search, and backward turns it around." },
    COUNT_PARAM,
  ],
  count: { param: "count" },
  ...IN_VIM,
});

// The target is a `key` param, so the key layer reads the character.
define("vim.find", {
  label: "Move to a character",
  intent: "Move to a typed character in the line, as `f` does in vim.",
  params: [
    { name: "char", type: "key", description: "Move to this character." },
    { name: "direction", type: "enum", values: ["forward", "back"], default: "forward", value_labels: { back: "backward" }, description: { back: "Search backward." } },
    { name: "till", type: "bool", default: false, description: "Stop before the match, or after it going backward." },
    COUNT_PARAM,
  ],
  count: { param: "count" },
  ...IN_VIM,
});

define("vim.operator", {
  label: "Operator",
  intent: "Start delete, change or yank. A motion or a text object follows and sets the text it acts on. The same key twice acts on whole lines.",
  params: [
    { name: "operator", type: "enum", values: ["delete", "change", "yank"], description: { delete: "Delete the text.", change: "Delete the text and start typing.", yank: "Copy the text." } },
    USE_REGISTER,
    COUNT_PARAM,
  ],
  count: { param: "count" },
  ...IN_VIM,
});

define("vim.edit", {
  label: "Edit the text",
  intent: "Change the text at the cursor with one key, as in vim.",
  params: [
    {
      name: "edit",
      type: "enum",
      values: ["delete_char", "delete_char_back", "delete_to_end", "change_to_end", "change_char", "change_line", "yank_line", "join", "toggle_case"],
      value_labels: {
        delete_char: "delete a character",
        delete_char_back: "delete the character before",
        delete_to_end: "delete to the line end",
        change_to_end: "change to the line end",
        change_char: "change a character",
        change_line: "change the line",
        yank_line: "yank the line",
        join: "join lines",
        toggle_case: "toggle the case",
      },
      description: {
        delete_char: "Delete the character under the cursor.",
        delete_char_back: "Delete the character before the cursor.",
        delete_to_end: "Delete to the end of the line.",
        change_to_end: "Delete to the end of the line and start typing.",
        change_char: "Delete the character under the cursor and start typing.",
        change_line: "Delete the line and start typing.",
        yank_line: "Copy the line.",
        join: "Join the line with the next one.",
        toggle_case: "Switch the case of the characters and move on.",
      },
    },
    USE_REGISTER,
    COUNT_PARAM,
  ],
  count: { param: "count" },
  ...IN_VIM,
});

// The new character is a `key` param, so the key layer reads it.
define("vim.replace", {
  label: "Replace characters",
  intent: "Replace the character under the cursor with a typed one.",
  params: [{ name: "char", type: "key", description: "Replace with this character." }, COUNT_PARAM],
  count: { param: "count" },
  ...IN_VIM,
});

define("vim.replace_mode", {
  label: "Replace mode",
  intent: "Type over the text from the cursor, as `R` does in vim. Backspace puts back what a character replaced, and the arrow keys move the cursor and stay in Replace. Escape ends it, and a count repeats the typed text then. Undo takes back the whole typed run.",
  params: [COUNT_PARAM],
  count: { param: "count" },
  ...IN_VIM,
});

define("vim.put", {
  label: "Put the register",
  intent: "Put a register into the box. Whole lines go on new lines.",
  params: [{ name: "where", type: "enum", values: ["after", "before"], default: "after", value_labels: { before: "before the cursor" }, description: { before: "Put before the cursor." } }, USE_REGISTER, COUNT_PARAM],
  count: { param: "count" },
  ...IN_VIM,
});

define("vim.visual", {
  label: "Select text",
  intent: "Select text in the box, as `v`, `V` and Ctrl-V do in vim. Motions then widen the selection, and delete, change, yank, put and the case change (`~`, `u`, `U`) act on it. A block takes no put. The same key or Escape ends the selection.",
  params: [{ name: "kind", type: "enum", values: ["char", "line", "block"], default: "char", value_labels: { line: "whole lines", block: "a block of columns" }, description: { line: "Select whole lines.", block: "Select a block of columns across rows." } }],
  ...IN_VIM,
});

define("vim.repeat", {
  label: "Repeat the last change",
  intent: "Run the last change again, with the text typed after it.",
  params: [COUNT_PARAM],
  count: { param: "count" },
  ...IN_VIM,
});

define("vim.undo", {
  label: "Undo",
  intent: "Undo with the page's own undo, which Ctrl+Z also uses.",
  params: [COUNT_PARAM],
  count: { param: "count" },
  ...IN_VIM,
});

define("vim.redo", {
  label: "Redo",
  intent: "Redo with the page's own redo.",
  params: [COUNT_PARAM],
  count: { param: "count" },
  ...IN_VIM,
});
