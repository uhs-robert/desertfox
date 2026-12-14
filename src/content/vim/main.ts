// The `vim` bundle: vim mode inside a textarea or an input. The key grammar is the engine in `src/shared/vim_edit/`, the edits land through `direct_adapter.ts`, and `session.ts` joins them. Behavior is in `docs/design/keys.md`, section "Vim mode".

import type { PageHostApi } from "../bundle_host.ts";
import { takes_vim_mode } from "../editable.ts";
import { is_secret_field } from "../lib/secret_field.ts";
import type { TextBox } from "./direct_adapter.ts";
import { read_stored, write_stored } from "./registers.ts";
import { create_session } from "./session.ts";
import { block_typed_text } from "./typed_text.ts";

type VimWindow = { desertfox_host?: PageHostApi; desertfox_vim_ready?: true };
const page = window as unknown as VimWindow;

// The keys of each command. `vim.move` reads its unit, direction and `big` flag, and the rest read one enum value.
// A unit has the key forward and the key back, and `big` makes the last letter a capital (`w` to `W`, `ge` to `gE`).
const MOVES: Record<string, readonly [forward: string, back?: string]> = {
  char: ["l", "h"],
  line: ["j", "k"],
  word: ["w", "b"],
  word_end: ["e", "ge"],
  line_start: ["0"],
  line_first: ["^"],
  line_end: ["$"],
  start: ["gg"],
  end: ["G"],
  find_repeat: [";", ","],
  pair: ["%"],
  paragraph: ["}", "{"],
};
const INSERT_KEYS: Record<string, string> = { here: "i", after: "a", line_start: "I", line_end: "A", below: "o", above: "O" };
const VISUAL_KEYS: Record<string, string> = { char: "v", line: "V" };
const OPERATOR_KEYS: Record<string, string> = { delete: "d", change: "c", yank: "y" };
const EDIT_KEYS: Record<string, string> = { delete_char: "x", delete_char_back: "X", delete_to_end: "D", change_to_end: "C", change_char: "s", change_line: "S", yank_line: "Y", join: "J", toggle_case: "~" };

type Args = Record<string, unknown>;

export function move_keys(args: Args): string[] {
  const [forward, back] = MOVES[args.unit as string]!;
  const key = (args.direction === "back" ? back : undefined) ?? forward;
  return [...(args.big === true && /^word/.test(args.unit as string) ? key.replace(/.$/, (last) => last.toUpperCase()) : key)];
}

// `*` and `#` search for the word under the caret, `n` and `N` repeat the search. Backward turns `*` into `#` and `n` into `N`.
export const search_keys = (args: Args): string[] => [(args.last === true ? "nN" : "*#")[args.direction === "back" ? 1 : 0]!];

const find_keys = (args: Args): string[] => [(args.direction === "back" ? "FT" : "ft")[args.till === true ? 1 : 0]!, args.char as string];

// A handler for one command: the keys the args stand for go to the session with the register and count the key layer filled in.
function commands(host: PageHostApi): void {
  const session = create_session({
    focused: host.focused_,
    as_box: (element) => (takes_vim_mode(element) && element!.isConnected ? (element as Element & TextBox) : undefined),
    is_secret: is_secret_field,
    show_toast: (message) => host.show_toast_(message),
    set_mode: (mode) => host.set_mode_(mode),
    // The badge has no label for the replace part, so it stays on plain vim mode.
    set_part: (part) => host.vim_part_(part === "vim_replace" ? undefined : part),
    hold_keys: (until) => host.hold_keys_until_(until.then(() => []), true),
    read_register: read_stored,
    write_registers: write_stored,
  });
  // The key layer fills `register` and `count`. An empty register is none.
  const run = (keys: (args: Args) => string[]) => (args: Args) => session.run(keys(args), (args.register as string | undefined) || undefined, args.count as number | undefined);
  host.register_handler_("vim.move", run(move_keys));
  host.register_handler_("vim.find", run(find_keys));
  host.register_handler_("vim.search", run(search_keys));
  host.register_handler_("vim.enter_insert", run((args) => [INSERT_KEYS[args.where as string]!]));
  host.register_handler_("vim.operator", run((args) => [OPERATOR_KEYS[args.operator as string]!]));
  host.register_handler_("vim.edit", run((args) => [EDIT_KEYS[args.edit as string]!]));
  host.register_handler_("vim.replace", run((args) => ["r", args.char as string]));
  host.register_handler_("vim.replace_mode", run(() => ["R"]));
  host.register_handler_("vim.put", run((args) => [args.where === "before" ? "P" : "p"]));
  host.register_handler_("vim.visual", run((args) => [VISUAL_KEYS[args.kind as string]!]));
  host.register_handler_("vim.repeat", run(() => ["."]));
  host.register_handler_("vim.undo", run(() => ["u"]));
  host.register_handler_("vim.redo", run(() => ["<C-r>"]));
  // The mode began here, or began again. A mode left before the bundle was in has nothing to start.
  host.register_handler_("vim.start", (args) => {
    if (host.get_mode() === "vim") session.start(args.back === 1);
  });
  host.register_sink_("vim", { on_token_: session.on_token, exit: session.exit });
  window.addEventListener("focusout", session.drop_secret, true);
  window.addEventListener("mouseup", session.mouse_up, true);
}

// A second run would register again for nothing. With no host, content.js has not started here, and the load it asks for later registers.
const host = page.desertfox_host;
if (!page.desertfox_vim_ready && host) {
  page.desertfox_vim_ready = true;
  block_typed_text(host);
  commands(host);
}
