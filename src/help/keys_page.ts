// Draws the Keys section of the settings page from a keys session (`keys_model.ts`), and holds the key capture that lets the capture box take keys the content script would otherwise run.

import { el } from "./dom.ts";
import { button } from "./transfer_page.ts";
import { actions_of, create_keys_session, is_read_only, matches_filter, READ_ONLY_ROW_NOTE, RESERVED_CHORDS_NOTE, freed_keys, window_key_runs, window_table_note, WINDOW_KEY_RUNS_NOTE } from "./keys_model.ts";
import type { CheckView, Editor, KeysDeps, KeysSession } from "./keys_model.ts";
import type { BindingRow } from "../shared/messages/page.ts";
import { mode_in_sentence, type KeymapMode } from "../shared/keymap.ts";
import { LISTED_KEYMAP_MODES } from "./model.ts";
import { event_to_token } from "../shared/keys/token.ts";
import { touches_settings } from "../shared/storage_watch.ts";
import { BROWSER_MODULE_STATUS_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import { moves_in_devtools, takes_window_keys } from "../shared/browser_module_protocol.ts";
import type { ModuleStatus } from "../shared/browser_module_protocol.ts";
import { warn_and_go } from "../shared/swallow.ts";

export type CaptureHandlers = { token: (token: string) => void; backspace: () => void; cancel: () => void; save: () => void };

// The one window keydown listener of the capture box, registered by `main.ts` before `content.js` and the drawer's Escape handler load, so it runs first.
// A listener added on focus would run after the content script's, which has already run the key. This one does nothing unless a box holds focus, and `bind` is the only way to make one active.
export function create_key_capture() {
  let active: { node: HTMLElement; handlers: CaptureHandlers } | undefined;

  const on_keydown = (event: KeyboardEvent): void => {
    // A box that left the page, or lost focus without a blur event, takes no key.
    if (!active || !active.node.isConnected || document.activeElement !== active.node) {
      active = undefined;
      return;
    }
    const { handlers } = active;
    const plain = !(event.ctrlKey || event.altKey || event.metaKey || event.shiftKey);
    // Tab and Shift+Tab move the focus as usual, so the box never traps the keyboard. The default stays, and the content script still must not run a binding of Tab here.
    if (event.key === "Tab" && !(event.ctrlKey || event.altKey || event.metaKey)) {
      event.stopImmediatePropagation();
      return;
    }
    const token = event_to_token(event);
    // A modifier on its own, a dead key and an IME key press end up here: swallowed, nothing captured.
    event.preventDefault();
    event.stopImmediatePropagation();
    if (plain && event.key === "Escape") handlers.cancel();
    else if (plain && event.key === "Backspace") handlers.backspace();
    else if (plain && event.key === "Enter") handlers.save();
    else if (token !== null) handlers.token(token);
  };

  // The box is active from its focus to its blur, and `release` ends that early. A second `bind` replaces the first.
  function bind(node: HTMLElement, handlers: CaptureHandlers): () => void {
    const own = { node, handlers };
    const take = () => {
      active = own;
    };
    const drop = () => {
      if (active === own) active = undefined;
    };
    node.addEventListener("focus", take);
    node.addEventListener("blur", drop);
    // A box that already has focus when it is bound.
    if (document.activeElement === node) take();
    return () => {
      node.removeEventListener("focus", take);
      node.removeEventListener("blur", drop);
      drop();
    };
  }

  return { on_keydown, bind };
}

export type KeyCapture = ReturnType<typeof create_key_capture>;

type StorageChangedEvents = { addListener: (listener: (changes: Record<string, unknown>, area: string) => void) => void; removeListener: (listener: (changes: Record<string, unknown>, area: string) => void) => void };

function check_lines(check: CheckView, saves_hint: boolean, freed: string | undefined): HTMLElement[] {
  switch (check.state) {
    case "waiting": return [];
    case "checking": return [el("div", "desertfox-help-muted", "Checking...")];
    case "failed": return [el("div", "desertfox-settings-error", check.message)];
    case "done": {
      const lines: HTMLElement[] = [];
      for (const problem of check.problems) lines.push(el("div", "desertfox-settings-error", problem));
      for (const warning of check.warnings) lines.push(el("div", "desertfox-settings-error", warning));
      for (const shadow of check.shadows) lines.push(el("div", "desertfox-help-muted", `This replaces the key ${shadow.keys}, which now runs ${shadow.text || "nothing"}.`));
      if (freed !== undefined) lines.push(el("div", "desertfox-help-muted", `The key ${freed} will have no command.`));
      if (check.problems.length === 0 && saves_hint && !check.saves) lines.push(el("div", "desertfox-help-muted", "DesertFox cannot save this key. The lines above say why."));
      return lines;
    }
  }
}

// Draws the section into `container`. The returned function stops the storage listener, the check timer and the capture, and the router calls it before it rebuilds the body.
export function mount_keys(container: HTMLElement, deps: Omit<KeysDeps, "on_change">, capture: KeyCapture, storage_changed: StorageChangedEvents, read_module_status: () => Promise<ModuleStatus | undefined>): () => void {
  let window_keys_taken = false;
  let window_keys_in_devtools = false;
  let session: KeysSession;
  let stopped = false;
  let release_capture: () => void = () => undefined;

  const filter = el("input", "desertfox-settings-input") as HTMLInputElement;
  filter.type = "search";
  filter.placeholder = "Filter by key, command or mode";
  filter.setAttribute("aria-label", "Filter keys");
  filter.addEventListener("input", () => session.set_filter(filter.value));
  const status = el("p", "desertfox-settings-error");
  status.setAttribute("role", "status");
  const tables = el("div", "desertfox-keys-tables");

  // The editor is built once and moved under the open row, so a refresh that redraws the rows never rebuilds a box the user is typing in.
  const capture_box = el("div", "desertfox-settings-input desertfox-keys-capture");
  capture_box.tabIndex = 0;
  capture_box.setAttribute("role", "group");
  capture_box.setAttribute("aria-label", "Key sequence, press the keys");
  const command = el("input", "desertfox-settings-input desertfox-keys-command") as HTMLInputElement;
  command.type = "text";
  command.setAttribute("aria-label", "Command to run");
  command.setAttribute("list", "desertfox-keys-names");
  command.setAttribute("autocomplete", "off");
  command.spellcheck = false;
  const names = el("datalist", undefined);
  names.id = "desertfox-keys-names";
  const check_box = el("div", "desertfox-keys-check");
  check_box.setAttribute("role", "status");
  const message_box = el("div", undefined);
  message_box.setAttribute("role", "status");
  const note_box = el("div", "desertfox-help-muted");
  const clear = button("Clear", () => {
    session.clear_keys();
    capture_box.focus();
  });
  const save = button("Save", () => void session.save());
  const remove = button("Remove", () => void session.remove());
  const reset = button("Reset", () => void session.reset());
  const close = button("Close", () => session.close());
  command.addEventListener("input", () => session.set_text(command.value));
  command.addEventListener("keydown", (event) => {
    if (event.key === "Enter") void session.save();
  });
  const editor_cell = el("td", "desertfox-keys-editor-cell", el("div", "desertfox-keys-editor-line", capture_box, clear), el("div", "desertfox-keys-editor-line", command, names), note_box, check_box, el("div", "desertfox-keys-editor-line", save, remove, reset, close), message_box);
  editor_cell.setAttribute("colspan", "3");
  const editor_row = el("tr", "desertfox-keys-editor", editor_cell);
  release_capture = capture.bind(capture_box, {
    token: (token) => session.capture(token),
    backspace: () => session.capture_backspace(),
    save: () => void session.save(),
    cancel: () => {
      session.cancel_capture();
      capture_box.blur();
    },
  });

  function sync_editor(editor: Editor): void {
    const shown = JSON.stringify(editor.tokens);
    if (capture_box.getAttribute("data-shown") !== shown) {
      capture_box.setAttribute("data-shown", shown);
      capture_box.replaceChildren(...(editor.tokens.length === 0 ? [el("span", "desertfox-help-muted", "Press the keys")] : editor.tokens.map((token) => el("kbd", undefined, token))));
    }
    // The typed text stays as typed. It is written only when the model changed it, for example a refresh of another tab's row.
    if (command.value !== editor.text) command.value = editor.text;
    const read_only = editor.original !== undefined && is_read_only(editor.original);
    command.readOnly = read_only;
    note_box.textContent = read_only ? READ_ONLY_ROW_NOTE : RESERVED_CHORDS_NOTE;
    const actions = actions_of(editor);
    save.disabled = !actions.save;
    remove.disabled = !actions.remove;
    reset.disabled = !actions.reset;
    remove.hidden = editor.original === undefined;
    reset.hidden = editor.original === undefined || !(editor.original.origin === "edit" || editor.original.origin === "removed");
    clear.disabled = editor.busy || read_only;
    check_box.replaceChildren(...check_lines(editor.check, editor.original === undefined || actions.save, freed_keys(editor)));
    message_box.textContent = editor.message?.text ?? "";
    message_box.className = editor.message?.ok === false ? "desertfox-settings-error" : "desertfox-help-muted";
    capture_box.setAttribute("aria-disabled", String(read_only));
  }

  const origin_label = (row: BindingRow): string => (row.origin === "default" ? "default" : row.origin === "removed" ? "removed" : "changed");
  // Reset is on the open editor, so the tag tells where the key comes from and why Reset may be missing.
  const origin_title = (row: BindingRow): string => (row.origin === "default" ? "The built-in default" : row.origin === "removed" ? "You removed this key on this page" : "Changed on this page or in a settings file");

  function row_node(row: BindingRow): HTMLElement {
    const open = button("Edit", () => session.open_row(row));
    open.setAttribute("aria-label", `Edit ${row.keys} in ${mode_in_sentence(row.mode)}`);
    open.className = "desertfox-settings-reset";
    const text = row.text === "" ? el("span", "desertfox-help-muted", "(unbound)") : el("code", undefined, row.text);
    const tag = el("span", "desertfox-help-badge", origin_label(row));
    tag.title = origin_title(row);
    const cells = [el("td", undefined, el("kbd", undefined, row.keys)), el("td", undefined, text, " ", tag, ...(row.skipped ? [el("div", "desertfox-settings-error", row.skipped)] : []), ...(window_key_runs(row, session.state.rows, window_keys_taken) ? [el("div", "desertfox-help-muted", WINDOW_KEY_RUNS_NOTE)] : [])), el("td", undefined, open)];
    const node = el("tr", "desertfox-keys-row", ...cells);
    node.addEventListener("click", (event) => {
      if (event.target instanceof Element && event.target.closest("button")) return;
      session.open_row(row);
    });
    return node;
  }

  function mode_section(mode: KeymapMode, open: Editor | undefined): HTMLElement {
    const rows = session.state.rows.filter((row) => row.mode === mode && matches_filter(row, session.state.filter));
    const body: HTMLElement[] = [];
    if (open && open.mode === mode && open.original === undefined) body.push(editor_row);
    for (const row of rows) {
      body.push(row_node(row));
      if (open?.original && open.mode === mode && open.original.keys === row.keys) body.push(editor_row);
    }
    const add = button("Add a key", () => session.open_new(mode));
    add.setAttribute("aria-label", `Add a key in ${mode_in_sentence(mode)}`);
    const heading = el("h3", undefined, mode, " ", el("span", "desertfox-help-muted", `(${rows.length})`));
    const note = mode === "window" ? [el("p", "desertfox-help-muted", window_table_note(window_keys_taken, window_keys_in_devtools))] : [];
    const section = el("div", "desertfox-keys-mode", heading, ...note, add, body.length === 0 ? el("p", "desertfox-help-muted", "No keys match.") : el("table", "desertfox-keys-table", ...body));
    return section;
  }

  let focused_open = 0;

  function draw_rows(): void {
    const { open } = session.state;
    // Moving a focused node drops its focus, so the box or field that had it takes it back after the redraw.
    const had_focus = [capture_box, command].find((node) => node === document.activeElement);
    const keeps_place = open && editor_row.isConnected;
    status.textContent = session.state.error ?? "";
    names.replaceChildren(...session.state.names.map((name) => el("option", undefined, name)));
    tables.replaceChildren(...LISTED_KEYMAP_MODES.map((mode) => mode_section(mode, open)));
    // An open row the filter hides leaves the editor out of the page, and the draft stays in the session.
    if (open) sync_editor(open);
    // A new open moves the focus into the capture box. A redraw of the same editor gives it back to what had it.
    if (open && session.state.opened !== focused_open && editor_row.isConnected) {
      focused_open = session.state.opened;
      capture_box.focus();
    } else if (had_focus && keeps_place && editor_row.isConnected) had_focus.focus();
  }

  session = create_keys_session({
    ...deps,
    on_change: (what) => {
      if (stopped) return;
      if (what === "rows") draw_rows();
      else if (session.state.open) sync_editor(session.state.open);
    },
  });
  container.replaceChildren(
    el("p", undefined, "Each row is a key and the command it runs. Keys are grouped by mode. A mode is a state, such as normal (keys run commands) or insert (keys type text). Click a row to change it, press the new keys in the box, type the command as you would in the command line and press Save. Remove takes the command off a key, and Reset undoes your change."),
    el("div", "desertfox-keys-tools", filter),
    status,
    tables,
  );

  const listener = (changes: Record<string, unknown>, area: string) => {
    if (touches_settings(changes, area)) void session.refresh();
    if (area === "session" && BROWSER_MODULE_STATUS_STORAGE_KEY in changes) void show_window_keys().catch(warn_and_go("keys_page.window_keys"));
  };
  async function show_window_keys(): Promise<void> {
    const status = await read_module_status();
    const [taken, in_devtools] = [takes_window_keys(status), moves_in_devtools(status)];
    if (stopped || (taken === window_keys_taken && in_devtools === window_keys_in_devtools)) return;
    window_keys_taken = taken;
    window_keys_in_devtools = in_devtools;
    draw_rows();
  }
  storage_changed.addListener(listener);
  void session.load();
  void show_window_keys().catch(warn_and_go("keys_page.window_keys"));
  return () => {
    stopped = true;
    storage_changed.removeListener(listener);
    session.dispose();
    release_capture();
    release_capture = () => undefined;
  };
}
