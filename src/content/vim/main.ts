// The `vim` bundle: vim mode inside a textarea or an input. The key grammar is the engine in `src/shared/vim_edit/`, the edits land through `direct_adapter.ts`, and `session.ts` joins them. Behavior is in `docs/design/keys.md`, section "Vim mode".

import type { PageHostApi } from "../bundle_host.ts";
import { editor_root_of } from "../editor_roots.ts";
import { takes_vim_mode } from "../editable.ts";
import { is_secret_field } from "../lib/secret_field.ts";
import { real_exec } from "./direct_adapter.ts";
import type { Exec, TextBox } from "./direct_adapter.ts";
import { DEFAULT_EXPANDTAB, DEFAULT_SHIFTWIDTH } from "../../shared/default_settings.ts";
import { CONFIG_STATUS_STORAGE_KEY, watch_stored } from "../../shared/storage_watch.ts";
import type { BlockOps, Indent } from "../../shared/vim_edit/index.ts";
import { read_stored, write_stored } from "./registers.ts";
import { create_session } from "./session.ts";
import { block_typed_text } from "./typed_text.ts";

// `desertfox_virtual` is the `vim_virtual` bundle, once loaded: the box with a virtual caret for a field with no caret API, the edit command that lands on it, and the end of its state with the session. Its `exec_` answers undefined outside such a field.
// `desertfox_rich` is the `vim_rich` bundle, once loaded: the same for a contenteditable box, which has no `selectionStart` at all.
// `desertfox_editor` is the `vim_editor` bundle, once loaded: the same for a code editor, whose hidden textarea is no box of the text.
type BoxHook = { box_: (field: Element) => TextBox | undefined };
type EditHook = BoxHook & { exec_: (...args: Parameters<Exec>) => boolean | undefined };
type VimWindow = { desertfox_host?: PageHostApi; desertfox_vim_ready?: true; desertfox_virtual?: EditHook & { end_: () => void }; desertfox_rich?: EditHook; desertfox_editor?: EditHook; desertfox_block?: BlockOps };
const page = window as unknown as VimWindow;

// A field the direct adapter reads is its own box. For the other kinds the box comes from the bundle that holds it: `vim_virtual` where `selectionStart` is null, `vim_rich` where the field has none. Undefined until that bundle is in.
const NATIVE = { box_: (field: Element) => field as Element & TextBox } as BoxHook;
// The kind of bundle that holds a field's box, none for a native one.
const kind_of = (field: Element) => {
  const at = (field as HTMLInputElement).selectionStart;
  return editor_root_of(field) ? "editor" : at === null ? "virtual" : at === undefined && "rich";
};
const hook_of = (field: Element): BoxHook | undefined => {
  const kind = kind_of(field);
  return kind ? page[`desertfox_${kind}`] : NATIVE;
};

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
const VISUAL_KEYS: Record<string, string> = { char: "v", line: "V", block: "<C-v>" };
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

// The settings now in force, kept as they change so a key reads them with no wait.
let indent: Indent = { width: DEFAULT_SHIFTWIDTH, expand: DEFAULT_EXPANDTAB };
const follow_indent = (): void =>
  watch_stored<{ settings?: { shiftwidth?: number; expandtab?: boolean } }>(CONFIG_STATUS_STORAGE_KEY, (status) => {
    indent = { width: status?.settings?.shiftwidth ?? DEFAULT_SHIFTWIDTH, expand: status?.settings?.expandtab ?? DEFAULT_EXPANDTAB };
  });

// A handler for one command: the keys the args stand for go to the session with the register and count the key layer filled in.
function commands(host: PageHostApi): void {
  // True from the session's own step into its insert until the mode's exit. A session that ends falls back to plain insert mode through the same exit.
  let own_insert = false;
  const as_box = (element: Element | null) => (takes_vim_mode(element) && element!.isConnected ? (hook_of(element!)?.box_(element!) as (Element & TextBox) | undefined) : undefined);
  const session = create_session({
    focused: host.focused_,
    // A field with no caret API (its `selectionStart` is null) works through the box of `vim_virtual`, and has none until that bundle is in.
    as_box,
    // The focused field, not the box: `vim_virtual` makes a new box for each session, and a field seen as secret stays secret.
    is_secret: () => is_secret_field(host.focused_()),
    show_toast: (message) => host.show_toast_(message),
    set_mode: (mode) => {
      own_insert = mode === "insert";
      host.set_mode_(mode);
    },
    set_part: (part) => {
      host.vim_part_(part);
      if (part !== "vim_visual_block") page.desertfox_block?.clear_();
    },
    block: () => page.desertfox_block,
    indent: () => indent,
    load_block: () => (page.desertfox_block ? undefined : host.run_command_("vim_block.ready", "vim_block", {})),
    hold_keys: (until) => host.hold_keys_until_(until.then(() => []), true),
    drop_held: host.drop_held_,
    read_register: read_stored,
    write_registers: write_stored,
    exec: (command, text) => page.desertfox_editor?.exec_(command, text) ?? page.desertfox_rich?.exec_(command, text) ?? page.desertfox_virtual?.exec_(command, text) ?? real_exec(command, text),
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
    const field = host.focused_();
    // A field with no box (an editor with no instance, read-only, its own vim on or too large, or a field that left) answers a failure with no message: the entry handler ends the mode there and shows nothing, so the field types as plain insert.
    const begin = () => (host.get_mode() !== "vim" ? undefined : as_box(field) ? void session.start(args.back === 1) : { ok: false as const, message: "" });
    if (!field || hook_of(field) || !takes_vim_mode(field)) return begin();
    // A field with no caret API needs `vim_virtual` first, and a contenteditable box needs `vim_rich`. Keys wait until the session has started on it, and a load that fails ends the mode as a failed `vim` load does.
    // A failed load goes back to insert mode before the held keys replay, so they run no vim command. A printable one types into the field, since the key flow replays a key held in a field as typing.
    const bundle = `vim_${kind_of(field) as "rich"}` as const;
    const started = host.run_command_(`${bundle}.ready`, bundle, {}).then((outcome) => (outcome.ok ? begin() : (host.set_mode_("insert"), outcome)));
    // After a failed start the keys wait one more turn of the event loop: the entry handler ends the session when the answer reaches it, and a key that replayed before that would run in vim mode.
    host.hold_keys_until_(started.then((result) => (result && !result.ok ? new Promise<never[]>((resolve) => setTimeout(() => resolve([]))) : [])), true);
    return started;
  });
  host.register_sink_("vim", {
    on_token_: session.on_token,
    exit: (to) => {
      if (!own_insert) page.desertfox_virtual?.end_();
      own_insert = false;
      session.exit(to);
    },
  });
  window.addEventListener("focusout", session.focus_left, true);
  window.addEventListener("mouseup", session.mouse_up, true);
  window.addEventListener("keydown", session.caret_key, true);
  window.addEventListener("input", session.count_input, true);
}

// A second run would register again for nothing. With no host, content.js has not started here, and the load it asks for later registers.
const host = page.desertfox_host;
if (!page.desertfox_vim_ready && host) {
  page.desertfox_vim_ready = true;
  block_typed_text(host);
  follow_indent();
  commands(host);
}
