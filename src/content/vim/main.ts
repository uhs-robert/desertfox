// The `vim` bundle: vim mode inside a textarea or an input. The key grammar is the engine in `src/shared/vim_edit/`, the edits land through `direct_adapter.ts`, and `session.ts` joins them. Behavior is in `docs/design/keys.md`, section "Vim mode".

import type { PageHostApi } from "../bundle_host.ts";
import { editor_root_of, SLATE_HOST } from "../editor_roots.ts";
import { takes_vim_mode } from "../editable.ts";
import { is_secret_field } from "../lib/secret_field.ts";
import { row_boxes_of } from "../lib/text_boxes.ts";
import { real_exec } from "../../shared/vim_session/direct_adapter.ts";
import type { Exec, TextBox } from "../../shared/vim_session/direct_adapter.ts";
import type { Args } from "../../shared/vim_session/command_keys.ts";
import { COMMAND_KEYS } from "../../shared/vim_session/key_loop.ts";
import { DEFAULT_EXPANDTAB, DEFAULT_SHIFTWIDTH, DEFAULT_VIM_WRAPPED_ROWS } from "../../shared/default_settings.ts";
import { CONFIG_STATUS_STORAGE_KEY, watch_stored } from "../../shared/storage_watch.ts";
import type { BlockOps, Indent } from "../../shared/vim_edit/index.ts";
import { read_stored, write_stored } from "./registers.ts";
import type { RecordStep, ReplayEnd } from "../../shared/messages/content.ts";
import { create_vim_macro } from "../../shared/vim_session/vim_macro.ts";
import type { InsertView } from "../../shared/vim_session/vim_insert_record.ts";
import { create_insert_press } from "../../shared/vim_session/vim_insert_replay.ts";
import { create_replay_undo } from "../../shared/vim_session/vim_replay_undo.ts";
import type { ReplayUndo } from "../../shared/vim_session/vim_replay_undo.ts";
import { refused_as } from "../../shared/swallow.ts";
import { create_session } from "../../shared/vim_session/session.ts";
import { block_typed_text } from "./typed_text.ts";

declare const browser: MessagingBrowser;

// `desertfox_virtual` is the `vim_virtual` bundle, once loaded: the box with a virtual caret for a field with no caret API, the edit command that lands on it, and the end of its state with the session. Its `exec_` answers undefined outside such a field.
// `desertfox_rich` is the `vim_rich` bundle, once loaded: the same for a contenteditable box, which has no `selectionStart` at all.
// `desertfox_insert` is what the `text` bundle reads of the insert of the session, to record its keys for a macro, and where `vim_editor` reports the typing no `input` event follows.
// `desertfox_editor` is the `vim_editor` bundle, once loaded: the same for a code editor, whose hidden textarea is no box of the text, and for a Slate editor.
type BoxHook = { box_: (field: Element) => TextBox | undefined };
type EditHook = BoxHook & { exec_: (...args: Parameters<Exec>) => boolean | undefined };
type VimWindow = { desertfox_host?: PageHostApi; desertfox_vim_ready?: true; desertfox_virtual?: EditHook & { end_: () => void }; desertfox_rich?: EditHook; desertfox_editor?: EditHook; desertfox_block?: BlockOps; desertfox_insert?: InsertView & { count_input_: (event: Event) => void } };
const page = window as unknown as VimWindow;

// A field the direct adapter reads is its own box. For the other kinds the box comes from the bundle that holds it: `vim_virtual` where `selectionStart` is null, `vim_rich` where the field has none. Undefined until that bundle is in.
const NATIVE = { box_: (field: Element) => field as Element & TextBox } as BoxHook;
// The kind of bundle that holds a field's box, none for a native one.
const kind_of = (field: Element) => {
  const at = (field as HTMLInputElement).selectionStart;
  return field.matches(SLATE_HOST) || editor_root_of(field) ? "editor" : at === null ? "virtual" : at === undefined && "rich";
};
const hook_of = (field: Element): BoxHook | undefined => {
  const kind = kind_of(field);
  return kind ? page[`desertfox_${kind}`] : NATIVE;
};

// The settings now in force, kept as they change so a key reads them with no wait.
let indent: Indent = { width: DEFAULT_SHIFTWIDTH, expand: DEFAULT_EXPANDTAB };
let wrapped_rows: boolean = DEFAULT_VIM_WRAPPED_ROWS;
const follow_settings = (): void =>
  watch_stored<{ settings?: { shiftwidth?: number; expandtab?: boolean; vim_wrapped_rows?: boolean } }>(CONFIG_STATUS_STORAGE_KEY, (status) => {
    indent = { width: status?.settings?.shiftwidth ?? DEFAULT_SHIFTWIDTH, expand: status?.settings?.expandtab ?? DEFAULT_EXPANDTAB };
    wrapped_rows = status?.settings?.vim_wrapped_rows ?? DEFAULT_VIM_WRAPPED_ROWS;
  });

// Ahead of the page's own listeners.
const listen = <Type extends keyof WindowEventMap>(type: Type, run: (event: WindowEventMap[Type]) => void): void => window.addEventListener(type, run, true);

// A handler for one command: the keys the args stand for go to the session with the register and count the key layer filled in.
function commands(host: PageHostApi): void {
  // True from the session's own step into its insert until the mode's exit. A session that ends falls back to plain insert mode through the same exit.
  let own_insert = false;
  const as_box = (element: Element | null) => (takes_vim_mode(element) && element!.isConnected ? (hook_of(element!)?.box_(element!) as (Element & TextBox) | undefined) : undefined);
  const replay_undo: ReplayUndo = create_replay_undo({ focused_: host.focused_, as_box_: as_box, is_secret_: is_secret_field, session_: () => session });
  const exec: Exec = (command, text) => {
    replay_undo.before_edit_();
    const in_editor = page.desertfox_editor?.exec_(command, text);
    // An editor changes its own text, with no `input` event to count.
    if (in_editor) replay_undo.count_(command);
    return in_editor ?? page.desertfox_rich?.exec_(command, text) ?? page.desertfox_virtual?.exec_(command, text) ?? real_exec(command, text);
  };
  // A macro plays in the page.
  let is_playing: true | undefined;
  const is_secret = (_box?: TextBox, field = host.focused_()) => is_secret_field(field);
  const is_editor_ = () => kind_of(host.focused_()!) === "editor";
  page.desertfox_insert = { insert_: () => (is_secret() ? undefined : session.open_insert_()), is_playing_: () => !!is_playing, count_input_: (event) => session.count_input_(event) };
  const press = create_insert_press({
    exec_: exec,
    is_editor_,
    enter_: (shiftKey, ctrlKey) => {
      // The editor's own Enter would indent again, and the indent is in the macro as text.
      if (is_editor_()) return exec("insertText", "\n");
      const field = host.focused_()!;
      // A page that takes the key can edit with no `beforeinput`.
      replay_undo.before_edit_();
      const send = (type: string) => field.dispatchEvent(new KeyboardEvent(type, { key: "Enter", keyCode: 13, shiftKey, ctrlKey, bubbles: true, cancelable: true, composed: true }));
      const is_free = ["keydown", "keypress"].every(send) && host.focused_() === field;
      if (is_free && !ctrlKey) document.execCommand(shiftKey ? "insertLineBreak" : "insertParagraph");
      send("keyup");
      return !is_free || ctrlKey;
    },
  });
  const vim_macro = create_vim_macro({
    session_: () => session,
    press_insert_key_: (key) => press(session.open_insert_()!, key),
    vim_field_: () => host.get_mode() === "vim" && host.focused_(),
    // Sent for every command, because only the background knows whether a macro records. It leaves before anything the command causes, so the steps keep their order.
    record_: (keys) => void browser.runtime.sendMessage({ type: "record_step", invocations: [{ id: "vim.keys", args: { mode: "vim", keys } }], outcome: { ok: true } } satisfies RecordStep),
    hand_back_: (keys) => host.hold_keys_until_(Promise.resolve(keys), true),
  });
  const session = create_session({
    key_read_: vim_macro.key_read_,
    mouse_took_: vim_macro.mouse_took_,
    focused_: host.focused_,
    // A field with no caret API (its `selectionStart` is null) works through the box of `vim_virtual`, and has none until that bundle is in.
    as_box_: as_box,
    // The focused field, not the box: `vim_virtual` makes a new box for each session, and a field seen as secret stays secret.
    is_secret_: is_secret,
    show_toast_: (message) => host.show_toast_(message),
    set_mode_: (mode) => {
      own_insert = mode === "insert";
      if (own_insert && is_playing) hold_insert_keys();
      host.set_mode_(mode);
    },
    set_part_: host.vim_part_,
    block: () => page.desertfox_block,
    indent: () => indent,
    row_boxes_: row_boxes_of,
    wrapped_rows_: () => wrapped_rows,
    load_block_: () => (page.desertfox_block ? undefined : host.run_command_("vim_block.ready", "vim_block", {})),
    hold_keys_: (until) => host.hold_keys_until_(until.then(() => []), true),
    drop_held_: host.drop_held_,
    read_register_: read_stored,
    write_registers_: write_stored,
    exec,
  });
  // The key layer fills `register` and `count`. An empty register is none.
  const run = (keys: (args: Args) => string[]) => (args: Args) => session.run(keys(args), (args.register as string | undefined) || undefined, args.count as number | undefined);
  for (const id in COMMAND_KEYS) host.register_handler_(id, run(COMMAND_KEYS[id]!));
  // Keys typed into the insert of the session while a macro plays wait with the others: a mode with a sink holds its keys (`key_flow.ts`). Printable ones then type in the page, and the sink runs the others, which a page event cannot. It goes with the insert, because a field with no session takes its keys at once.
  const hold_insert_keys = (): void =>
    host.register_sink_("insert", {
      on_token_: (token, physical) => {
        const insert = session.open_insert_();
        // With no `physical` the keymap has passed the key and it has no text. An Enter the page left alone reached it all the same, so it is never sent again.
        return insert && physical === undefined && (press(insert, token) || token === "<Enter>") ? "handled" : "pass";
      },
      exit: () => host.register_sink_("insert", undefined),
    });
  const stop_playing = () => host.register_sink_("insert", (is_playing = undefined));
  const start_playing = (): void => {
    if (is_playing) return;
    is_playing = true;
    replay_undo.begin_();
    if (session.open_insert_()) hold_insert_keys();
    const ask_end = () => browser.runtime.sendMessage({ type: "replay_end" } satisfies ReplayEnd);
    // The one undo of the replay ends at the first answer. The content script can run the keys that waited before it, so they wait for this too.
    // A step that waits for a page makes the content script ask again, after this. So this asks a second time, and that answer comes after all of the content script's.
    const ended = refused_as(ask_end().then(replay_undo.end_, replay_undo.end_).then(ask_end), undefined).then(() => []);
    host.hold_keys_until_(ended, true);
    // The keys that waited run first, and the sink takes some of them.
    void ended.then(() => setTimeout(stop_playing));
  };
  // The replay reached this page. Steps other than `vim.keys` can edit a field too.
  browser.runtime.onMessage.addListener((message: { type: string }) => {
    if (message.type === "replay_hold") start_playing();
  });
  // A page in the back-forward cache never gets the answer.
  window.addEventListener("pagehide", () => (replay_undo.end_(), stop_playing()));
  // The replay of text in a field with no session comes through here alone.
  listen("beforeinput", replay_undo.before_edit_);
  listen("input", (event) => replay_undo.count_((event as InputEvent).inputType));
  // A start that still loads the bundle of its field. A macro runs `vim.enter` and the keys after it with no pause between them.
  let starting: Promise<unknown> | undefined;
  host.register_handler_("vim.keys", async (args) => {
    start_playing();
    await starting;
    return vim_macro.replay_(args.keys as string, args.mode === "insert");
  });
  // The mode began here, or began again. A mode left before the bundle was in has nothing to start.
  host.register_handler_("vim.start", (args) => {
    // The keys wait for the load, so no insert starts without its recorder.
    void host.run_command_("text.settle", "text", {});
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
    return (starting = started);
  });
  host.register_sink_("vim", {
    on_token_: vim_macro.on_token_,
    exit: (to) => {
      if (!own_insert) page.desertfox_virtual?.end_();
      own_insert = false;
      session.exit(to);
    },
  });
  listen("focusout", session.focus_left_);
  listen("mouseup", session.mouse_up_);
  listen("keydown", session.caret_key_);
  listen("input", session.count_input_);
}

// A second run would register again for nothing. With no host, content.js has not started here, and the load it asks for later registers.
const host = page.desertfox_host;
if (!page.desertfox_vim_ready && host) {
  page.desertfox_vim_ready = true;
  block_typed_text(host);
  follow_settings();
  commands(host);
}
