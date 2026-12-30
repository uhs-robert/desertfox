import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_PAGE_LINKS, MAX_PAGE_LINKS_BYTES } from "../../src/shared/browser_module_page_links.ts";
import { MODULE_FIREFOX_PAGES } from "../../src/shared/firefox_pages.ts";
import { MODULE_FEATURES, MODULE_LEVEL } from "../../src/shared/browser_module_levels.ts";
import type { HelloFeature, ModulePart } from "../../src/shared/browser_module_levels.ts";
import { hello_of } from "../support/module_hello.ts";
import {
  media_notice_of,
  MEDIA_KEY_ACTIONS,
  MEDIA_MODE_ACTIONS,
  MODULE_MEDIA_ACTIONS,
  BROWSER_MODULE_PROTOCOL_VERSION as V,
  MAX_NOTICE_COUNT,
  MODULE_COMMAND_ARGS,
  ROOT_LIST_COMMAND_ID,
  MODULE_NOTICES,
  MEDIA_REFUSAL_NOTICES,
  notice_refusal,
  refusal_text_of,
  MODULE_NOTICE_IDS,
  SIDEBAR_ONCE_KIND,
  POSITION_OPS,
  ABSENT_TAB,
  DEVTOOLS_ACTIONS,
  DEVTOOLS_TOOL_KEYS,
  DEVTOOLS_CMDLINE_KEY,
  DEVTOOLS_FLAGGED_KEYS,
  has_hello_feature,
  bar_config_of,
  CHAT_PROMPTS,
  CHAT_REFUSAL_TEXTS,
  MAX_CHAT_TEXT_CHARS,
  module_key_rows,
  module_which_key_limits,
  module_tab_range_rows,
  DEVTOOLS_HINT_KEY,
  DEVTOOLS_HINT_SEMICOLON_KEY,
  DEVTOOLS_SEARCH_KEYS,
  DEVTOOLS_TREE_KEYS,
  DEVTOOLS_VISUAL_KEY,
  DEVTOOLS_VISUAL_KEYS,
  MAX_DEVTOOLS_VISUAL_ROWS,
  wrong_shape_refusal,
  MAX_DEVTOOLS_KEY_ROWS,
  check_module_args,
  EXTENSION_TO_MODULE_KINDS,
  LINE_KEYS_TAKE_KIND,
  line_keys_of,
  MAX_LINE_KEYS,
  MAX_HISTORY_STEPS,
  MAX_ZOOM_TIMES,
  ZOOM_STEPS,
  MAX_HELLO_BYTES,
  module_toggles_rapid,
  MAX_INSERT_KEY_ROWS,
  insert_keys_of,
  tab_range_keys_of,
  sidebar_keys_of,
  item_keys_of,
  keymap_modes_of,
  caret_keys_of,
  media_keys_of,
  CARET_KEY_OPS,
  validate_scope_tree,
  MAX_HELLO_KEY_ROWS,
  MAX_KEY_ROWS,
  MAX_TAB_RANGE_ROWS,
  MAX_MESSAGE_LIST_BYTES,
  MAX_KIND_BYTES,
  MAX_SNAPSHOT_BYTES,
  MESSAGE_ENVELOPE_BYTES,
  LOCKED_PAGE_ROUTES,
  locked_route_of,
  message_list_bytes,
  SNAPSHOT_PART_NAMES,
  SNAPSHOT_PARTS,
  validate_snapshot,
  reply_fits,
  REGISTER_TEXT_CHARS,
  MAX_MESSAGES,
  MODULE_TO_EXTENSION_KINDS,
  PAGE_HINT_ACTIONS,
  status_of_hello,
  module_reads_style,
  module_runs_visual_hints,
  module_takes_window_keys,
  moves_in_devtools,
  takes_window_keys,
  tab_state_in,
  DEFAULT_MAX_AGE_MS,
  is_too_old,
  validate_message,
  validate_message_list,
  validate_module_hello,
  validate_module_state,
  bar_fields_of,
  which_key_table_of,
  MAX_WHICH_KEY_BYTES,
  MAX_WHICH_KEY_PANELS,
  MAX_WHICH_KEY_ROWS,
} from "../../src/shared/browser_module_protocol.ts";

const state = (patch: Record<string, unknown> = {}) => ({ v: V, enabled: true, keys: [{ key: "J", id: "tab.next", args: {} }], tabs: { "7": { mode: "normal", live: false } }, ...patch });

test("relative_tab_numbers is kept only when true, so anything else reads as off and fails nothing", () => {
  const on = validate_module_state(state({ relative_tab_numbers: true }));
  assert.ok(on.ok && on.value.relative_tab_numbers === true);
  for (const relative_tab_numbers of [undefined, false, "yes"]) {
    const checked = validate_module_state(state({ relative_tab_numbers }));
    assert.ok(checked.ok && !("relative_tab_numbers" in checked.value), String(relative_tab_numbers));
  }
});

test("blur_on_load is optional: kept when true or false, absent when not given, and any other value fails", () => {
  for (const blur_on_load of [true, false]) {
    const checked = validate_module_state(state({ blur_on_load }));
    assert.ok(checked.ok && checked.value.blur_on_load === blur_on_load);
  }
  const absent = validate_module_state(state());
  assert.ok(absent.ok && !("blur_on_load" in absent.value));
  assert.equal(validate_module_state(state({ blur_on_load: "yes" })).ok, false);
});


test("grab_step_px is kept only on the step ladder", () => {
  for (const grab_step_px of [3, 24, 192]) {
    const checked = validate_module_state(state({ grab_step_px }));
    assert.ok(checked.ok && checked.value.grab_step_px === grab_step_px, String(grab_step_px));
  }
  for (const grab_step_px of [0, 5, 2.5, 384, "24", null]) {
    const checked = validate_module_state(state({ grab_step_px }));
    assert.ok(checked.ok && !("grab_step_px" in checked.value), String(grab_step_px));
  }
});

test("a well formed state validates and keeps the args it was given", () => {
  const checked = validate_module_state(state({ keys: [{ key: "j", id: "scroll.lines", args: { count: 10001 } }] }));
  assert.ok(checked.ok, "the command schema owns the limits, so the protocol takes any whole number");
  assert.deepEqual(checked.value.keys[0]!.args, { count: 10001 });
});

test("pane_groups is a list of at most four one-key tokens, kept when valid and dropped when not", () => {
  const kept = validate_module_state(state({ pane_groups: ["e", "Q"] }));
  assert.ok(kept.ok && JSON.stringify(kept.value.pane_groups) === '["e","Q"]');
  for (const pane_groups of ["e", [], ["g e"], [""], [5], ["a", "b", "c", "d", "e"], null]) {
    const checked = validate_module_state(state({ pane_groups }));
    assert.ok(checked.ok && !("pane_groups" in checked.value), JSON.stringify(pane_groups));
  }
  const absent = validate_module_state(state());
  assert.ok(absent.ok && !("pane_groups" in absent.value));
});

test("sidebar_groups is a list of at most four one-key tokens, kept when valid and dropped when not", () => {
  const kept = validate_module_state(state({ sidebar_groups: ["c", "C"] }));
  assert.ok(kept.ok && JSON.stringify(kept.value.sidebar_groups) === '["c","C"]');
  for (const sidebar_groups of ["c", [], ["g c"], [""], [5], ["a", "b", "c", "d", "e"], null]) {
    const checked = validate_module_state(state({ sidebar_groups }));
    assert.ok(checked.ok && !("sidebar_groups" in checked.value), JSON.stringify(sidebar_groups));
  }
  const absent = validate_module_state(state());
  assert.ok(absent.ok && !("sidebar_groups" in absent.value));
});

test("an absent tab is in normal mode and not live", () => {
  const checked = validate_module_state(state({ tabs: undefined }));
  assert.ok(checked.ok);
  assert.deepEqual(tab_state_in(checked.value, 42), ABSENT_TAB);
  assert.deepEqual(ABSENT_TAB, { mode: "normal", live: false });
});

test("junk, a wrong version and oversize state are refused", () => {
  for (const junk of [undefined, null, 1, "x", [], state({ v: V + 1 }), state({ v: "1" }), state({ enabled: "yes" }), state({ keys: "J" }), state({ tabs: [] })]) assert.equal(validate_module_state(junk).ok, false);
  const rows = Array.from({ length: MAX_KEY_ROWS + 1 }, (_, index) => ({ key: String.fromCharCode(97 + (index % 26)) + (index >= 26 ? "1" : ""), id: "tab.next", args: {} }));
  assert.equal(validate_module_state(state({ keys: rows })).ok, false);
});

test("a row naming an unlisted command, a bad key or a bad arg is refused", () => {
  for (const row of [{ key: "x", id: "page.eval", args: {} }, { key: "", id: "tab.next", args: {} }, { key: "a b", id: "tab.next", args: {} }, { key: "x".repeat(25), id: "tab.next", args: {} }, { key: "j", id: "scroll.lines", args: { count: 1.5 } }, { key: "j", id: "scroll.lines", args: {} }, { key: "j", id: "scroll.to", args: {} }, { key: "j", id: "scroll.to", args: { percent: 5, axis: "z" } }, { key: "j", id: "scroll.pixels", args: { dx: "5" } }, "J"]) {
    assert.equal(validate_module_state(state({ keys: [row] })).ok, false, JSON.stringify(row));
  }
  assert.equal(validate_module_state(state({ keys: [{ key: "J", id: "tab.next", args: {} }, { key: "J", id: "tab.prev", args: {} }] })).ok, false);
});

test("a tab with a bad id, mode or live mark is refused", () => {
  for (const tabs of [{ x: { mode: "normal", live: false } }, { "1": { mode: "nope", live: false } }, { "1": { mode: "normal", live: 1 } }, { "1": "normal" }]) assert.equal(validate_module_state(state({ tabs })).ok, false);
});

test("the protocol stays backward compatible: unknown fields are ignored and later optional fields may be absent", () => {
  const newer = validate_module_state({ v: V, enabled: false, later: { a: 1 }, keys: [{ key: "J", id: "tab.next", args: { later_arg: 1 }, later_field: true }] });
  assert.ok(newer.ok, "a state with no tabs and with unknown fields");
  assert.deepEqual(newer.value, { v: V, enabled: false, keys: [{ key: "J", id: "tab.next", args: {} }], tabs: {} });
  assert.ok(validate_module_state({ v: V, enabled: true, keys: [{ key: "j", id: "scroll.lines", args: { count: 1 } }] }).ok, "a state without tabs");
  const older_hello = validate_module_hello({ v: V, module_version: "0.1" });
  assert.ok(older_hello.ok);
  assert.ok(validate_module_hello({ v: V, module_version: "9.9", later: "field" }).ok);
});

test("check_module_args checks the shape of each arg and ignores others", () => {
  assert.deepEqual(check_module_args("scroll.pages", { fraction: 0.5, count: 1, later: true }), { ok: true, value: { fraction: 0.5, count: 1 } });
  assert.equal(check_module_args("scroll.to", { percent: 5 }).ok, false);
  assert.equal(check_module_args("scroll.to", undefined).ok, false);
  assert.equal(check_module_args("scroll.lines", { count: Number.NaN }).ok, false);
});

test("a module whose hello says caret_keys reads 64 rows per caret table, and any other 32, whatever its k", () => {
  assert.equal(module_key_rows(undefined), 32);
  assert.equal(module_key_rows(hello_of()), 64);
  assert.equal(module_key_rows(hello_of({ off: ["visual"] })), 32);
  assert.equal(module_key_rows(hello_of({ level: null })), 32);
  const checked = validate_module_hello({ ...hello_of({ off: ["visual"] }), k: 64 });
  assert.ok(checked.ok);
  assert.equal(module_key_rows(checked.value), 32, "k is not read");
  assert.equal(Object.hasOwn(checked.value, "k"), false, "k is dropped");
});

test("the range table holds 64 rows for a module whose hello says strip_range_rows (level 3, part sidebar) and 32 for any other", () => {
  const read = (level: unknown, off?: unknown) => {
    const checked = validate_module_hello({ v: V, module_version: "1", level, ...(off !== undefined && { off }) });
    assert.ok(checked.ok);
    return module_tab_range_rows(checked.value);
  };
  assert.equal(module_tab_range_rows(undefined), 32);
  for (const level of [undefined, 1, 2, 0, -1, 2.5, "3", null]) assert.equal(read(level), 32, JSON.stringify(level));
  assert.equal(read(3), 64);
  assert.equal(read(4), 64);
  assert.equal(read(1e9), 64);
  assert.equal(read(3, ["sidebar"]), 32);
  assert.equal(read(3, ["whichkey"]), 64);
});

test("the which-key look goes to a module whose hello says which_key_ui_style (level 5, part whichkey), and a style with a feature row also needs that feature", () => {
  assert.equal(module_reads_style(undefined, "neovim"), false);
  assert.equal(module_reads_style(hello_of({ level: 4 }), "neovim"), false);
  assert.equal(module_reads_style(hello_of({ level: 5 }), "neovim"), true);
  assert.equal(module_reads_style(hello_of({ level: 5, off: ["whichkey"] }), "neovim"), false);
  assert.equal(module_reads_style(hello_of({ level: 5, off: ["sidebar"] }), "neovim"), true);
  assert.equal(module_reads_style(hello_of({ level: 9 }), "terminal"), false);
  assert.equal(module_reads_style(hello_of({ level: 10 }), "terminal"), true);
  assert.equal(module_reads_style(hello_of({ level: 10, off: ["whichkey"] }), "terminal"), false);
  assert.equal(module_reads_style(hello_of({ level: 10 }), "modern"), false);
  assert.equal(module_reads_style(hello_of({ level: 11 }), "modern"), true);
  assert.equal(module_reads_style(hello_of({ level: 11, off: ["whichkey"] }), "modern"), false);
});

test("a hello is checked as foreign input", () => {
  for (const junk of [undefined, null, "hi", [], {}, { v: 1.5, module_version: "1" }, { v: "1", module_version: "1" }, { v: 1 }, { v: 1, module_version: "" }, { v: 1, module_version: 5 }, { v: 1, module_version: "x".repeat(33) }, { v: 1, module_version: "a\u0000b" }, { v: 1, module_version: "a\u202eb" }, { v: 1, module_version: "1", pad: "p".repeat(MAX_HELLO_BYTES) }]) {
    assert.equal(validate_module_hello(junk).ok, false, JSON.stringify(junk)?.slice(0, 40));
  }
  const cyclic: Record<string, unknown> = { v: 1, module_version: "1" };
  cyclic.self = cyclic;
  assert.equal(validate_module_hello(cyclic).ok, false);
});

test("the status says waiting, matched, mismatch or invalid", () => {
  assert.deepEqual(status_of_hello(undefined), { result: "waiting" });
  assert.deepEqual(status_of_hello({ v: V, module_version: "1.0", level: 5, off: ["panes"] }), { result: "matched", module_version: "1.0", module_v: V, level: 5, off: ["panes"] });
  assert.deepEqual(status_of_hello({ v: V, module_version: "1.0", level: 4 }), { result: "matched", module_version: "1.0", module_v: V, level: 4, takes_window_keys: true, moves_in_devtools: true });
  assert.deepEqual(status_of_hello({ v: V, module_version: "1.0", pane_moves: true, p: 2 }), { result: "matched", module_version: "1.0", module_v: V }, "no level, so no feature, whatever the old fields say");
  assert.equal(status_of_hello({ v: V + 1, module_version: "2.0" }).result, "mismatch");
  assert.equal(status_of_hello({ v: "x" }).result, "invalid");
});

test("the hint.browser bindings are optional, and a bad list is left out without failing the state", () => {
  const base = { v: V, enabled: true, keys: [], tabs: {} };
  const keys_of = (chrome_hint_keys: unknown) => {
    const checked = validate_module_state({ ...base, chrome_hint_keys });
    assert.ok(checked.ok);
    return checked.value.chrome_hint_keys;
  };
  const without = validate_module_state(base);
  assert.ok(without.ok && without.value.chrome_hint_keys === undefined);
  assert.deepEqual(keys_of([[";", "c"], ["<C-b>"]]), [[";", "c"], ["<C-b>"]]);
  for (const bad of [";c", [[]], [["g", "B", "x", "y", "z"]], [["g"], ["g", "B"]], [["a"], ["b"], ["c"], ["d"], ["e"]], [["g b"]]]) assert.equal(keys_of(bad), undefined, JSON.stringify(bad));
});

const KINDS = { push: { args: { n: "int" as const }, reply: false }, ask: { args: { axis: "axis" as const }, reply: true } };
const msg = (patch: Record<string, unknown>) => ({ v: V, id: "m1", kind: "ask", args: { axis: "x" }, ...patch });

test("each direction lists only its own kinds, so any other request is refused", () => {
  assert.deepEqual(Object.keys(MODULE_TO_EXTENSION_KINDS), ["page_call", "page_gone", "run", "chrome_hints.targets", "chrome_hints.key", "chrome_hints.texts", "chrome_hints.end", "chrome_hints.want", "devtools_hints.ask", "devtools_cmdline.ask", "strip_find.ask", "strip_find.report", "tab_close.ask", "page_hints.want", "visual.report", "notice.show", "tab_range.start", "tab_range.key", "register.read", "page_position", "macro.step", "macro.mode_step", "macro.replay_stop", "workspaces.read", "vim_field.keys", "vim_field.end"]);
  assert.deepEqual(Object.keys(EXTENSION_TO_MODULE_KINDS), ["page_push", "pane.split_new_tab", "pane.split_next_tab", "pane.unsplit", "pane.close_both", "pane.resize", "pane.resize_focused", "pane.focus_region", "pane.focus_direction", "pane.focus_toward", "pane.equalize", "pane.move", "sidebar_panel.toggle", "sidebar_panel.close", "sidebar_panel.toggle_addon", "sidebar_panel.list", "ai_chat.ask", "chat_page.find", "chat_page.load", "chat_page.caret", "address_bar.open", "cmdline_panel.open", "cmdline_panel.take_keys", "chrome_hints.collect", "chrome_hints.collect_here", "chrome_hints.draw", "chrome_hints.pick", "chrome_hints.clear", "chrome_hints.reload", "page_hints.collect", "page_hints.start_line", "mode.start", "devtools.keys", "devtools_hints.collect", "devtools_hints.draw", "devtools_hints.pick", "devtools_hints.clear", "devtools_hints.reload", "devtools.visual_keys", "firefox_page.open", "selection.read", "sidebar.normal_once", "held_keys.take", "page_links.read", "page_box.read", "context_menu.open", "find.search", "find.again", "strip_find.search", "page_headings.read", "page_heading.go", "media.apply", "zoom.apply", "page_history.go", "macro.replay_step", "macro.mode_replay_step"]);
  assert.ok(MODULE_TO_EXTENSION_KINDS["page_call"]!.reply && EXTENSION_TO_MODULE_KINDS["page_push"]!.reply, "both answer in the reply");
  assert.equal(MODULE_TO_EXTENSION_KINDS["page_gone"]!.reply, false, "chrome's word that a document went away is a push");
  // A page waits on its first calls while it starts, so they may be older than the default.
  assert.equal(MODULE_TO_EXTENSION_KINDS["page_call"]!.max_age_ms, 10000);
  assert.equal(EXTENSION_TO_MODULE_KINDS["page_push"]!.max_age_ms, 10000);
  assert.equal(validate_message(msg({}), MODULE_TO_EXTENSION_KINDS).ok, false);
  assert.equal(validate_message(msg({}), EXTENSION_TO_MODULE_KINDS).ok, false);
});

test("a request and a reply validate, with unknown fields ignored and no later field required", () => {
  assert.deepEqual(validate_message(msg({ later: 1, args: { axis: "y", later_arg: 2 } }), KINDS), { ok: true, value: { v: V, id: "m1", kind: "ask", args: { axis: "y" } } });
  assert.deepEqual(validate_message({ v: V, id: "p", kind: "push" }, KINDS).ok, false, "a push still needs the args its kind names");
  assert.ok(validate_message({ v: V, id: "p", kind: "push", args: { n: 3 } }, KINDS).ok);
  assert.deepEqual(validate_message({ v: V, reply_to: "m1", ok: true, newer: {} }, KINDS), { ok: true, value: { v: V, reply_to: "m1", ok: true } });
  assert.ok(validate_message({ v: V, reply_to: "m1", ok: false, error: "no" }, KINDS).ok);
});

test("a message with junk, a wrong version, a bad id, an unlisted kind or bad args is refused", () => {
  for (const junk of [null, 1, "x", [], msg({ v: V + 1 }), msg({ v: "1" }), msg({ id: "" }), msg({ id: "a b" }), msg({ id: "x".repeat(33) }), msg({ kind: "eval" }), msg({ kind: 5 }), msg({ args: { axis: "z" } }), msg({ args: [] }), { v: V, reply_to: 5, ok: true }, { v: V, reply_to: "a", ok: "yes" }, { v: V, reply_to: "a", ok: true, error: "e".repeat(200) }]) {
    assert.equal(validate_message(junk, KINDS).ok, false, JSON.stringify(junk));
  }
});

test("a list is capped in count and bytes, and a bad message never takes a good one down", () => {
  assert.equal(validate_message_list("x", KINDS).ok, false);
  assert.equal(validate_message_list(Array.from({ length: MAX_MESSAGES + 1 }, (_, index) => msg({ id: `m${index}` })), KINDS).ok, false);
  assert.equal(validate_message_list([msg({ args: { axis: "x", pad: "p".repeat(message_list_bytes(KINDS)) } })], KINDS).ok, false);
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.equal(validate_message_list([cyclic], KINDS).ok, false);
  const list = validate_message_list([msg({ id: "a" }), "junk", msg({ id: "b", kind: "nope" }), msg({ id: "c", args: { axis: "q" } }), { v: V, id: "d", kind: "push", args: {} }, { v: V + 1, id: "e", kind: "ask" }, msg({ id: "f" })], KINDS);
  assert.ok(list.ok);
  assert.deepEqual(list.value.messages.map((m) => ("id" in m ? m.id : "")), ["a", "f"]);
  // An unlisted kind and a failed request that expects a reply are answered. A failed push and a wrong version are dropped.
  assert.deepEqual(list.value.refused.map((r) => r.id), ["b", "c"]);
});

test("an older module's list, with the fields of its own version only, still parses", () => {
  assert.ok(validate_message_list([{ v: V, id: "old", kind: "ask", args: { axis: "x" } }, { v: V, reply_to: "x1", ok: true }], KINDS).ok);
});

const page_call = (message: string, patch: Record<string, unknown> = {}, id = "c1") => ({ v: V, id, kind: "page_call", args: { tab_id: 7, document_id: 1, message, ...patch } });

test("a page call checks the shape of its args", () => {
  assert.ok(validate_message(page_call("{}"), MODULE_TO_EXTENSION_KINDS).ok);
  for (const args of [{ tab_id: "7" }, { tab_id: 1.5 }, { document_id: "1" }, { document_id: undefined }, { message: 5 }, { message: undefined }]) {
    assert.equal(validate_message(page_call("{}", args), MODULE_TO_EXTENSION_KINDS).ok, false, JSON.stringify(args));
  }
});

test("a message over its own kind's limit is refused, and a kind with no limit keeps the default list size", () => {
  const limited = { small: { args: { message: "text" as const }, reply: true, max_bytes: 100 }, plain: { args: { message: "text" as const }, reply: true } };
  const of = (kind: string, size: number) => ({ v: V, id: "s", kind, args: { message: "m".repeat(size) } });
  assert.ok(validate_message(of("small", 40), limited).ok);
  const over = validate_message(of("small", 100), limited);
  assert.deepEqual(over, { ok: false, problem: "a small message is over its size limit" });
  assert.ok(validate_message(of("plain", MAX_MESSAGE_LIST_BYTES - 100), limited).ok);
  assert.equal(validate_message(of("plain", MAX_MESSAGE_LIST_BYTES), limited).ok, false);
  // The refusal is answered when the kind expects a reply.
  const list = validate_message_list([of("small", 200)], limited);
  assert.ok(list.ok);
  assert.deepEqual(list.value.refused.map((r) => r.id), ["s"]);
  assert.equal(validate_message(page_call("m".repeat(MAX_KIND_BYTES)), MODULE_TO_EXTENSION_KINDS).ok, false);
  assert.ok(validate_message(page_call("m".repeat(MAX_KIND_BYTES - MESSAGE_ENVELOPE_BYTES)), MODULE_TO_EXTENSION_KINDS).ok);
});

test("the largest message of a panel fits with every fact chrome adds to it", () => {
  const most = Number.MAX_SAFE_INTEGER;
  const facts = { addon: 1, surface: most, surface_kind: 1, surface_private: 1, address: "moz-extension://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/" };
  const at = { v: V, id: "x".repeat(32), sent_at: most };
  assert.ok(validate_message({ ...at, kind: "page_call", args: { tab_id: most, document_id: most, message: "m".repeat(MAX_KIND_BYTES - MESSAGE_ENVELOPE_BYTES), ...facts } }, MODULE_TO_EXTENSION_KINDS).ok);
  assert.ok(validate_message({ ...at, kind: "page_gone", args: { tab_id: -1, document_id: most, surface: most } }, MODULE_TO_EXTENSION_KINDS).ok);
});

test("no kind passes the 64 KB ceiling, and a list makes room for its largest kind", () => {
  for (const kinds of [MODULE_TO_EXTENSION_KINDS, EXTENSION_TO_MODULE_KINDS]) {
    for (const row of Object.values(kinds)) assert.ok((row.max_bytes ?? 0) <= MAX_KIND_BYTES);
    assert.equal(message_list_bytes(kinds), 2 * MAX_KIND_BYTES + MESSAGE_ENVELOPE_BYTES);
  }
  assert.equal(message_list_bytes({}), MAX_MESSAGE_LIST_BYTES + MESSAGE_ENVELOPE_BYTES);
  assert.equal(message_list_bytes({ small: { args: {}, reply: false, max_bytes: 1000 } }), MAX_MESSAGE_LIST_BYTES + MESSAGE_ENVELOPE_BYTES);
  assert.equal(message_list_bytes({ huge: { args: {}, reply: false, max_bytes: 10 * MAX_KIND_BYTES } }), 2 * MAX_KIND_BYTES + MESSAGE_ENVELOPE_BYTES, "a row past the ceiling counts as the ceiling");
  const full_size = "m".repeat(MAX_KIND_BYTES - MESSAGE_ENVELOPE_BYTES);
  const full = validate_message_list([page_call(full_size), page_call(full_size, {}, "c2"), page_call("{}", {}, "c3")], MODULE_TO_EXTENSION_KINDS);
  assert.ok(full.ok && full.value.messages.length === 3, "two full-size calls and a small one fit in one list, so a full-size message survives the next write");
});

test("the locked page routes refuse every unlisted, page-only or junk type", () => {
  for (const type of ["change_setting", "export_config", "eval", "__proto__", "constructor", "", 5, undefined, null]) assert.equal(locked_route_of(type), "refused", String(type));
  assert.equal(locked_route_of("run"), "background");
  assert.equal(locked_route_of("load_bundle"), "module");
  assert.equal(locked_route_of("read_keymap"), "snapshot");
  for (const type of ["snippet_run", "inspect_pick", "quality_probe", "complete_items"]) assert.equal(LOCKED_PAGE_ROUTES[type as keyof typeof LOCKED_PAGE_ROUTES], "refused", type);
});

test("each snapshot part has its own check and cap, under the 512 KB ceiling", () => {
  assert.deepEqual(SNAPSHOT_PART_NAMES, ["keymap", "config", "theme", "which_key"]);
  for (const part of SNAPSHOT_PART_NAMES) assert.ok(SNAPSHOT_PARTS[part].max_bytes <= MAX_SNAPSHOT_BYTES);
  assert.deepEqual(new Set(SNAPSHOT_PART_NAMES.map((part) => SNAPSHOT_PARTS[part].key)).size, 4);
  const good = { keymap: { format_version: 1, modes: {} }, config: { settings: {} }, theme: { dark: {}, light: {} }, which_key: { title: [], rows: [] } };
  for (const part of SNAPSHOT_PART_NAMES) {
    assert.deepEqual(validate_snapshot(part, { v: V, value: good[part], later: 1 }), { ok: true, value: { v: V, value: good[part] } }, part);
    assert.deepEqual(validate_snapshot(part, { v: V }), { ok: true, value: { v: V } }, "every field but v is optional");
    for (const junk of [undefined, null, "x", [], { v: V + 1, value: good[part] }, { value: good[part] }, { v: V, value: 5 }]) assert.equal(validate_snapshot(part, junk).ok, false, `${part} ${JSON.stringify(junk)}`);
    // Only the keymap holds text: its encoded form, checked again once decoded.
    assert.equal(validate_snapshot(part, { v: V, value: "{}" }).ok, part === "keymap", `${part} text`);
    if (part === "keymap") for (const value of [{ modes: {} }, { format_version: "1", modes: {} }, { format_version: 1, modes: [] }, { format_version: 1, modes: {}, site_rules: {} }]) assert.equal(validate_snapshot(part, { v: V, value }).ok, false, JSON.stringify(value));
    assert.equal(validate_snapshot(part, { v: V, value: good[part], pad: "p".repeat(SNAPSHOT_PARTS[part].max_bytes) }).ok, false, `${part} over its cap`);
  }
  assert.equal(validate_snapshot("theme", { v: V, value: { dark: {} } }).ok, false);
  assert.equal(validate_snapshot("which_key", { v: V, value: { rows: "x", title: [] } }).ok, false);
  const cyclic: Record<string, unknown> = { v: V };
  cyclic.value = cyclic;
  assert.equal(validate_snapshot("config", cyclic).ok, false);
});

test("a reply may carry a value as text, which an older reader ignores, and junk or oversize values are refused", () => {
  assert.deepEqual(validate_message({ v: V, reply_to: "c1", ok: true, value: '{"value":1}' }, KINDS), { ok: true, value: { v: V, reply_to: "c1", ok: true, value: '{"value":1}' } });
  for (const value of [5, {}, null, "v".repeat(MAX_KIND_BYTES)]) assert.equal(validate_message({ v: V, reply_to: "c1", ok: true, value }, KINDS).ok, false, String(value).slice(0, 20));
  const row = { args: {}, reply: true, max_bytes: 200 };
  assert.ok(reply_fits({ v: V, reply_to: "c1", ok: true, value: "x".repeat(100) }, row));
  assert.equal(reply_fits({ v: V, reply_to: "c1", ok: true, value: "x".repeat(200) }, row), false, "the writer checks the answered kind's own limit");
});
const COLORS = { bg_core: "#101010", mode_normal: "#89b4fa", mode_insert: "#a6e3a1", mode_ignore: "#f38ba8", mode_caret: "#cba6f7", mode_visual: "#f9e2af", mode_item: "#94e2d5", mode_media: "#fab387", fg_core: "#cdd6f4", primary: "#89b4fa", secondary: "#b4befe" };

test("a tab keeps the bar fields it has and drops one of the wrong shape without failing the state", () => {
  const good = { mode: "normal", live: true, pending: ["g", "<Space>"], count: 3, pass: true, site: "GMAIL", recording: "a" };
  const kept = validate_module_state(state({ tabs: { "7": good } }));
  assert.ok(kept.ok);
  assert.deepEqual(kept.value.tabs["7"], good);
  const junk = validate_module_state(state({ tabs: { "7": { mode: "normal", live: true, pending: ["a b"], count: 1.5, pass: "yes", site: "s".repeat(25), recording: "ab", extra: 1 } } }));
  assert.ok(junk.ok, "a bad bar field never takes the keys down");
  assert.deepEqual(junk.value.tabs["7"], { mode: "normal", live: true });
  for (const pending of [Array.from({ length: 33 }, () => "g"), ["x".repeat(17)], "g", []]) {
    const checked = validate_module_state(state({ tabs: { "7": { mode: "normal", live: true, pending } } }));
    assert.ok(checked.ok);
    assert.deepEqual(Object.keys(checked.value.tabs["7"]!), ["mode", "live"]);
  }
  assert.deepEqual(tab_state_in(kept.value, 7).pending, ["g", "<Space>"]);
});

test("a state from an older extension, with no bar fields and no theme, still validates", () => {
  const checked = validate_module_state(state());
  assert.ok(checked.ok);
  assert.equal(checked.value.bar_theme, undefined);
  assert.deepEqual(checked.value.tabs["7"], { mode: "normal", live: false });
});

test("the bar theme needs both schemes with every role as a color, else it is left out", () => {
  const ok = validate_module_state(state({ bar_theme: { dark: { ...COLORS, extra: "#fff" }, light: COLORS } }));
  assert.ok(ok.ok);
  assert.deepEqual(ok.value.bar_theme, { dark: COLORS, light: COLORS });
  const with_command = validate_module_state(state({ bar_theme: { dark: { ...COLORS, mode_command: "#7fcf78" }, light: { ...COLORS, mode_command: "red; x" } } }));
  assert.ok(with_command.ok);
  assert.deepEqual(with_command.value.bar_theme, { dark: { ...COLORS, mode_command: "#7fcf78" }, light: COLORS }, "the optional role is kept when a color and dropped otherwise");
  for (const bar_theme of [{ dark: COLORS }, { dark: COLORS, light: { ...COLORS, mode_item: "red; x" } }, "x", { dark: COLORS, light: { ...COLORS, bg_core: undefined } }]) {
    const checked = validate_module_state(state({ bar_theme }));
    assert.ok(checked.ok && checked.value.bar_theme === undefined, JSON.stringify(bar_theme));
  }
});

test("the strip section roles are kept only when they are colors", () => {
  const strip = { bg_mantle: "#141c24", selection: "#1e2a38", fg_muted: "#8a96a3" };
  const kept = validate_module_state(state({ bar_theme: { dark: { ...COLORS, ...strip }, light: { ...COLORS, ...strip, selection: "red; x", fg_muted: undefined } } }));
  assert.ok(kept.ok);
  assert.deepEqual(kept.value.bar_theme, { dark: { ...COLORS, ...strip }, light: { ...COLORS, bg_mantle: "#141c24" } });
});

test("the bar look is kept when it is a known name and dropped otherwise", () => {
  const config = { left: ["mode"], right: [], border: "none" };
  assert.deepEqual(bar_config_of({ ...config, look: "strip" }), { ...config, look: "strip" });
  assert.deepEqual(bar_config_of({ ...config, look: "bar" }), { ...config, look: "bar" });
  assert.deepEqual(bar_config_of({ ...config, look: "neon" }), config);
  assert.deepEqual(bar_config_of(config), config);
});

test("the toast role colors are kept only when they are colors, and each optional role is checked alone", () => {
  const roles = { mode_command: "#7fcf78", error: "#ffa0a0", warn: "#f0e68c", info: "red; x", ok: "#a3e39a" };
  const checked = validate_module_state(state({ bar_theme: { dark: { ...COLORS, ...roles }, light: COLORS } }));
  assert.ok(checked.ok);
  assert.deepEqual(checked.value.bar_theme?.dark, { ...COLORS, mode_command: "#7fcf78", error: "#ffa0a0", warn: "#f0e68c", ok: "#a3e39a" });
});

test("a tab's toast is kept with its checked fields, an unknown kind becomes info, and a bad one is left out", () => {
  const toast = { id: 3, text: "Copied", kind: "success", until: 1_700_000_000_000 };
  const tab = (value: unknown) => {
    const checked = validate_module_state(state({ tabs: { "7": { mode: "normal", live: false, toast: value } } }));
    assert.ok(checked.ok, "a bad toast never fails the state");
    return checked.value.tabs["7"]!.toast;
  };
  assert.deepEqual(tab(toast), toast);
  assert.deepEqual(tab({ ...toast, kind: "fancy", extra: 1 }), { ...toast, kind: "info" });
  for (const bad of [{ ...toast, text: "" }, { ...toast, text: "x".repeat(201) }, { ...toast, text: "a\nb" }, { ...toast, id: -1 }, { ...toast, id: 1.5 }, { ...toast, until: "soon" }, { ...toast, until: 0 }, "Copied", null]) {
    assert.equal(tab(bad), undefined, JSON.stringify(bad));
  }
});

test("a toast is never read from the fields a page reports", () => {
  assert.deepEqual(bar_fields_of({ pending: ["g"], toast: { id: 1, text: "x", kind: "info", until: 5 } }), { pending: ["g"] });
});

test("bar_fields_of keeps once only when it is true", () => {
  assert.deepEqual(bar_fields_of({ once: true, pending: ["g"] }), { once: true, pending: ["g"] });
  for (const once of [false, "true", 1, null, {}]) assert.deepEqual(bar_fields_of({ once }), {});
});

test("a full bar state with the longest fields stays small beside the key rows", () => {
  const tab = { mode: "normal", live: true, pending: Array.from({ length: 8 }, () => "<C-S-Backspace>".slice(0, 16)), count: 999999, pass: true, site: "s".repeat(24), recording: "a" };
  const bytes = new TextEncoder().encode(JSON.stringify({ ...tab })).length;
  assert.ok(bytes < 300, `${bytes} bytes`);
});

test("the bar settings need both lists of known items without repeats and a known border, else they are left out", () => {
  const ok = validate_module_state(state({ bar: { left: ["mode", "pending"], right: [], border: "chamfer", extra: 1 } }));
  assert.ok(ok.ok);
  assert.deepEqual(ok.value.bar, { left: ["mode", "pending"], right: [], border: "chamfer" });
  for (const bar of [{ left: ["mode"], right: [] }, { left: ["mode", "mode"], right: [], border: "auto" }, { left: ["nope"], right: [], border: "auto" }, { left: [], right: [], border: "oval" }, "x", { left: "mode", right: [], border: "auto" }]) {
    const checked = validate_module_state(state({ bar }));
    assert.ok(checked.ok && checked.value.bar === undefined, JSON.stringify(bar));
  }
});

test("format characters are refused in a site label and a pending key", () => {
  const checked = validate_module_state(state({ tabs: { "7": { mode: "normal", live: true, site: "AB\u202eCD", pending: ["g\u202e"] } } }));
  assert.ok(checked.ok);
  assert.deepEqual(Object.keys(checked.value.tabs["7"]!), ["mode", "live"]);
});

test("a long pending sequence keeps its last keys", () => {
  const checked = validate_module_state(state({ tabs: { "7": { mode: "normal", live: true, pending: ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"] } } }));
  assert.ok(checked.ok);
  assert.deepEqual(checked.value.tabs["7"]!.pending, ["c", "d", "e", "f", "g", "h", "i", "j"]);
});

test("sent_at is optional: a missing one is accepted, a junk one fails, and a stale one is dropped at read time", () => {
  const kinds = { ...KINDS, quick: { args: {}, reply: false, max_age_ms: 100 } };
  assert.deepEqual(validate_message(msg({}), kinds), { ok: true, value: { v: V, id: "m1", kind: "ask", args: { axis: "x" } } }, "an older writer sends no sent_at");
  assert.deepEqual(validate_message(msg({ sent_at: 5000 }), kinds), { ok: true, value: { v: V, id: "m1", kind: "ask", args: { axis: "x" }, sent_at: 5000 } });
  for (const junk of ["5000", 1.5, -1, Number.NaN, Number.MAX_SAFE_INTEGER + 2, null]) assert.equal(validate_message(msg({ sent_at: junk }), kinds).ok, false, String(junk));

  const now = 10_000;
  const list = [msg({ id: "fresh", sent_at: now - DEFAULT_MAX_AGE_MS }), msg({ id: "stale", sent_at: now - DEFAULT_MAX_AGE_MS - 1 }), msg({ id: "old_writer" }), { v: V, id: "quick", kind: "quick", args: {}, sent_at: now - 101 }, { v: V, id: "stale_push", kind: "push", args: { n: 1 }, sent_at: 0 }];
  const read = validate_message_list(list, kinds, now);
  assert.ok(read.ok);
  assert.deepEqual(read.value.messages.map((message) => ("id" in message ? message.id : "")), ["fresh", "old_writer"]);
  assert.deepEqual(read.value.refused, [{ id: "stale", error: "the request is too old" }], "a stale request that expects a reply is refused, a stale push is dropped");
  const own = validate_message_list(list, kinds);
  assert.ok(own.ok && own.value.messages.length === 5, "the writer's own read keeps every request");
  assert.equal(is_too_old({ v: V, id: "c", kind: "ask", args: {}, sent_at: now + 60_000 }, kinds, now), false, "a clock that went back counts as fresh");
});

test("a reply error loses control and bidi characters before anyone shows it", () => {
  const checked = validate_message({ v: V, reply_to: "m1", ok: false, error: "no\u202e split\n\u0007here" }, KINDS);
  assert.deepEqual(checked, { ok: true, value: { v: V, reply_to: "m1", ok: false, error: "no splithere" } });
});

test("the DevTools key table is a push of one-character keys with actions from the list, well under the list cap", () => {
  const push = (keys: unknown) => validate_message({ v: V, id: "d1", kind: "devtools.keys", args: { keys } }, EXTENSION_TO_MODULE_KINDS);
  assert.equal(EXTENSION_TO_MODULE_KINDS["devtools.keys"]!.reply, false);
  assert.deepEqual(push([{ key: "j", action: "tree.down", later: 1 }]), { ok: true, value: { v: V, id: "d1", kind: "devtools.keys", args: { keys: [{ key: "j", action: "tree.down" }] } } });
  assert.ok(push(DEVTOOLS_TREE_KEYS).ok);
  const longest_action = [...DEVTOOLS_ACTIONS].sort((a, b) => b.length - a.length)[0]!;
  const full = Array.from({ length: MAX_DEVTOOLS_KEY_ROWS }, (_, index) => ({ key: "abcdefghijklmnop"[index]!, action: longest_action }));
  assert.ok(push(full).ok);
  const largest = { v: V, id: "x".repeat(32), kind: "devtools.keys", args: { keys: full }, sent_at: Number.MAX_SAFE_INTEGER };
  assert.ok(new TextEncoder().encode(JSON.stringify(largest)).length <= EXTENSION_TO_MODULE_KINDS["devtools.keys"]!.max_bytes!, "the largest table fits its kind");
  assert.ok(EXTENSION_TO_MODULE_KINDS["devtools.keys"]!.max_bytes! * 2 <= MAX_MESSAGE_LIST_BYTES);
  for (const bad of [undefined, "j", [], [...full, { key: "q", action: "tree.up" }], [{ key: "<C-j>", action: "tree.down" }], [{ key: "Escape", action: "tree.down" }], [{ key: "\t", action: "tree.down" }], [{ key: "j", action: 1 }], [{ key: "j", action: "tree.down" }, { key: "j", action: "eval" }], [null]]) {
    assert.equal(push(bad).ok, false, JSON.stringify(bad));
  }
});

test("a DevTools row with an action or op this version does not know is dropped alone, and a table of only such rows is empty", () => {
  const push = (kind: string, keys: unknown) => validate_message({ v: V, id: "d1", kind, args: { keys } }, EXTENSION_TO_MODULE_KINDS);
  const kept = (kind: string, keys: unknown) => {
    const checked = push(kind, keys);
    return checked.ok && "args" in checked.value ? checked.value.args.keys : undefined;
  };
  assert.deepEqual(kept("devtools.keys", [{ key: "j", action: "tree.down" }, { key: "x", action: "tree.later" }]), [{ key: "j", action: "tree.down" }]);
  assert.deepEqual(kept("devtools.keys", [{ key: "x", action: "eval" }]), []);
  assert.deepEqual(kept("devtools.visual_keys", [{ key: "y", op: "copy" }, { key: "p", op: "paste" }]), [{ key: "y", op: "copy" }]);
  assert.deepEqual(kept("devtools.visual_keys", [{ key: "p", op: "paste" }]), []);
});

test("the hint key is one more DevTools action", () => {
  const push = (keys: unknown) => validate_message({ v: V, id: "d1", kind: "devtools.keys", args: { keys } }, EXTENSION_TO_MODULE_KINDS);
  assert.ok(push([...DEVTOOLS_TREE_KEYS, DEVTOOLS_HINT_KEY, DEVTOOLS_HINT_SEMICOLON_KEY]).ok);
  // The reason for the flag: a table with an action the reader does not know fails whole, as it does in a module before hints.
  const older_actions = DEVTOOLS_ACTIONS.filter((action) => action !== "hints.start");
  const older_fit = (keys: { action: string }[]) => keys.every(({ action }) => (older_actions as readonly string[]).includes(action));
  assert.equal(older_fit([...DEVTOOLS_TREE_KEYS, DEVTOOLS_HINT_KEY, DEVTOOLS_HINT_SEMICOLON_KEY]), false);
  assert.deepEqual(push([...DEVTOOLS_TREE_KEYS, { key: "f", action: "hints.later" }]), push(DEVTOOLS_TREE_KEYS), "a module from level 1 on drops the row it does not know");
  const largest = { v: V, id: "x".repeat(32), kind: "devtools.keys", args: { keys: [...DEVTOOLS_TREE_KEYS, DEVTOOLS_HINT_KEY, DEVTOOLS_HINT_SEMICOLON_KEY] }, sent_at: Number.MAX_SAFE_INTEGER };
  assert.ok(new TextEncoder().encode(JSON.stringify(largest)).length <= EXTENSION_TO_MODULE_KINDS["devtools.keys"]!.max_bytes!);
});

test("visual mode is one more DevTools action with a push of its own keys", () => {
  const keys_push = (keys: unknown) => validate_message({ v: V, id: "d1", kind: "devtools.keys", args: { keys } }, EXTENSION_TO_MODULE_KINDS);
  const visual_push = (keys: unknown) => validate_message({ v: V, id: "d2", kind: "devtools.visual_keys", args: { keys } }, EXTENSION_TO_MODULE_KINDS);
  const table = [...DEVTOOLS_TREE_KEYS, DEVTOOLS_HINT_KEY, DEVTOOLS_HINT_SEMICOLON_KEY, DEVTOOLS_VISUAL_KEY];
  assert.ok(keys_push(table).ok);
  assert.equal(EXTENSION_TO_MODULE_KINDS["devtools.visual_keys"]!.reply, false);
  assert.deepEqual(visual_push([{ key: "y", op: "copy", text: "x" }]), { ok: true, value: { v: V, id: "d2", kind: "devtools.visual_keys", args: { keys: [{ key: "y", op: "copy" }] } } });
  assert.ok(visual_push(DEVTOOLS_VISUAL_KEYS).ok);
  const full = Array.from({ length: MAX_DEVTOOLS_VISUAL_ROWS }, (_, index) => ({ key: "abcdefghijklmnop"[index]!, op: "word.forward" }));
  assert.ok(visual_push(full).ok);
  for (const bad of [undefined, [], [...full, { key: "q", op: "copy" }], [{ key: "<C-c>", op: "copy" }], [{ key: "Escape", op: "copy" }], [{ key: "y", op: 1 }], [{ key: "y", action: "copy" }], [{ key: "y", op: "copy" }, { key: "y", op: "paste" }], [null]]) {
    assert.equal(visual_push(bad).ok, false, JSON.stringify(bad));
  }
  for (const [kind, keys] of [["devtools.keys", table], ["devtools.visual_keys", full]] as const) {
    const largest = { v: V, id: "x".repeat(32), kind, args: { keys }, sent_at: Number.MAX_SAFE_INTEGER };
    assert.ok(new TextEncoder().encode(JSON.stringify(largest)).length <= EXTENSION_TO_MODULE_KINDS[kind]!.max_bytes!, `the largest ${kind} fits its kind`);
  }
});

test("the search rows are three more DevTools actions behind devtools_search, and every flagged row together fits the table's cap and bytes", () => {
  const push = (keys: unknown) => validate_message({ v: V, id: "d1", kind: "devtools.keys", args: { keys } }, EXTENSION_TO_MODULE_KINDS);
  const every_row = [...DEVTOOLS_TREE_KEYS, ...DEVTOOLS_FLAGGED_KEYS.flatMap(({ keys }) => keys)];
  assert.deepEqual(DEVTOOLS_SEARCH_KEYS.map(({ key }) => key), ["/", "n", "N"]);
  assert.ok(push(every_row).ok);
  assert.ok(every_row.length <= MAX_DEVTOOLS_KEY_ROWS);
  const largest = { v: V, id: "x".repeat(32), kind: "devtools.keys", args: { keys: every_row }, sent_at: Number.MAX_SAFE_INTEGER };
  assert.ok(new TextEncoder().encode(JSON.stringify(largest)).length <= EXTENSION_TO_MODULE_KINDS["devtools.keys"]!.max_bytes!);
});

// The table the background builds for a hello, through the same gate (`has_hello_feature`).
const devtools_table_of = (hello: ReturnType<typeof hello_of>) => [...DEVTOOLS_TREE_KEYS, ...DEVTOOLS_FLAGGED_KEYS.flatMap(({ feature, keys }) => (has_hello_feature(hello, feature) ? keys : [])), ...(has_hello_feature(hello, "devtools_cmdline") ? [DEVTOOLS_CMDLINE_KEY] : [])];

// A module from before the search keys read the table with 8 rows and 512 bytes at most and without the search actions. The flag keeps its table to rows it knows, and the newer reader still takes that older table.
test("an older module never gets a table it refuses, and a newer module takes the table of an older extension", () => {
  const OLDER_ROWS = 8;
  const OLDER_BYTES = 512;
  const older_actions: readonly string[] = DEVTOOLS_ACTIONS.filter((action) => !action.startsWith("search."));
  const older_takes = (keys: { action: string }[]) => {
    const message = { v: V, id: "x".repeat(32), kind: "devtools.keys", args: { keys }, sent_at: Number.MAX_SAFE_INTEGER };
    return keys.length <= OLDER_ROWS && new TextEncoder().encode(JSON.stringify(message)).length <= OLDER_BYTES && keys.every(({ action }) => older_actions.includes(action));
  };
  const older_hello = hello_of({ off: ["devtools"] });
  assert.ok(older_takes(devtools_table_of(older_hello)), "the table for a hello with devtools off");
  assert.equal(older_takes(devtools_table_of(hello_of())), false, "the reason for the gate");
  assert.ok(validate_message({ v: V, id: "d1", kind: "devtools.keys", args: { keys: devtools_table_of(older_hello) } }, EXTENSION_TO_MODULE_KINDS).ok);
});

test("the tool and tab rows are behind devtools_tools, so a module that knows the search rows but not these keeps a table it takes", () => {
  assert.deepEqual(DEVTOOLS_TOOL_KEYS, [{ key: "g", action: "tool.prefix" }, { key: "J", action: "tab.next" }, { key: "K", action: "tab.prev" }]);
  const with_search_only: readonly string[] = DEVTOOLS_ACTIONS.filter((action) => !["tool.prefix", "tab.next", "tab.prev"].includes(action));
  assert.ok(devtools_table_of(hello_of({ off: ["devtools"] })).every(({ action }) => with_search_only.includes(action)));
  assert.equal(devtools_table_of(hello_of()).every(({ action }) => with_search_only.includes(action)), false, "the reason for the gate");
});

test("the : row is behind the devtools_cmdline feature, and the ask takes a tab id or none", () => {
  assert.deepEqual(DEVTOOLS_CMDLINE_KEY, { key: ":", action: "cmdline.open" });
  assert.equal(has_hello_feature(hello_of(), "devtools_cmdline"), true);
  assert.equal(has_hello_feature(hello_of({ off: ["devtools"] }), "devtools_cmdline"), false);
  assert.equal(devtools_table_of(hello_of({ off: ["devtools"] })).some(({ action }) => action === "cmdline.open"), false, "a module with devtools off gets no row it would refuse the table for");
  assert.ok(devtools_table_of(hello_of()).some(({ action }) => action === "cmdline.open"));
  assert.ok(devtools_table_of(hello_of()).length <= MAX_DEVTOOLS_KEY_ROWS);
  assert.ok(validate_message({ v: V, id: "c1", kind: "devtools.keys", args: { keys: devtools_table_of(hello_of()) } }, EXTENSION_TO_MODULE_KINDS).ok);
  assert.deepEqual(MODULE_TO_EXTENSION_KINDS["devtools_cmdline.ask"], { args: { tab_id: "optional_int" }, reply: true, max_bytes: 256 });
  const ask = (args: unknown) => validate_message({ v: V, id: "a1", kind: "devtools_cmdline.ask", args, sent_at: Date.now() }, MODULE_TO_EXTENSION_KINDS).ok;
  assert.ok(ask({ tab_id: 3 }));
  assert.ok(ask({}));
  assert.equal(ask({ tab_id: "3" }), false);
  assert.equal(ask({ tab_id: 3.5 }), false);
});

test("the root list's row, written as a literal, is the root list command", () => {
  assert.ok(Object.hasOwn(MODULE_COMMAND_ARGS, ROOT_LIST_COMMAND_ID));
  assert.equal(ROOT_LIST_COMMAND_ID, "help.whichkey");
});

test("a notice is a small push of a listed id and a capped count, so no page text fits", () => {
  assert.deepEqual(MODULE_TO_EXTENSION_KINDS["notice.show"], { args: { tab_id: "int", notice: "module_notice", n: "notice_count", ns: "notice_counts" }, reply: false, max_bytes: 256 });
  const show = (args: unknown) => validate_message({ v: V, id: "n1", kind: "notice.show", args, sent_at: Date.now() }, MODULE_TO_EXTENSION_KINDS);
  assert.deepEqual(MODULE_NOTICE_IDS.filter((id) => !id.startsWith("media_")), ["copied_chars", "grab_dropped", "grab_ignored", "grab_keys", "grab_step", "grab_step_range", "item_not_here", "item_no_link", "item_range_refused", "pane_none_left", "pane_none_right", "pane_none_up", "pane_none_down", "pane_stayed", "page_no_next", "page_no_previous", "chat_too_long", "chat_refused"]);
  assert.deepEqual([MODULE_NOTICES.grab_dropped.text(), MODULE_NOTICES.grab_ignored.text()], ["Grab dropped", "This page ignores a synthetic drag"]);
  // The grab mode's notices are the web grab's words (src/content/grab/main.ts).
  assert.deepEqual([MODULE_NOTICES.grab_keys.text(), MODULE_NOTICES.grab_step.text(12), MODULE_NOTICES.grab_step.text(undefined), MODULE_NOTICES.grab_step_range.text()], ["Grab: h j k l move, [ ] step, Enter drops, Escape cancels", "Grab step 12 px", undefined, "A range input keeps its own step"]);
  // The words of a web page with no such link (src/content/next_page/main.ts).
  assert.deepEqual([MODULE_NOTICES.page_no_next.text(), MODULE_NOTICES.page_no_previous.text()], ["No next page link", "No previous page link"]);
  // The ask of `ga` in the module's visual mode: the count of a too long selection, and the place of a refusal in CHAT_REFUSAL_TEXTS.
  assert.equal(MODULE_NOTICES.chat_too_long.text(8193), "The selection is too long (8193 of 8192 characters)");
  assert.equal(MODULE_NOTICES.chat_too_long.text(undefined), undefined);
  assert.equal(MODULE_NOTICES.chat_refused.text(2), "Choose a chatbot in Firefox first");
  assert.equal(MODULE_NOTICES.chat_refused.text(999), CHAT_REFUSAL_TEXTS.at(-1));
  for (const notice of MODULE_NOTICE_IDS) assert.ok(show({ tab_id: 3, notice, n: 1 }).ok, notice);
  assert.ok(show({ tab_id: 3, notice: "copied_chars" }).ok, "the count is optional");
  for (const n of [0, 1, MAX_NOTICE_COUNT]) assert.ok(show({ tab_id: 3, notice: "copied_chars", n }).ok, String(n));
  for (const n of [-1, 1.5, MAX_NOTICE_COUNT + 1, "12", Number.NaN, Number.POSITIVE_INFINITY, null]) assert.equal(show({ tab_id: 3, notice: "copied_chars", n }).ok, false, String(n));
  for (const notice of ["Copied some words", "toString", "__proto__", "", undefined, 1]) assert.equal(show({ tab_id: 3, notice, n: 1 }).ok, false, String(notice));
  for (const tab_id of ["3", 3.5, undefined, null]) assert.equal(show({ tab_id, notice: "copied_chars", n: 1 }).ok, false, String(tab_id));
  for (const ns of [[], [1, 2, 3, 4, 5, 6], [0, MAX_NOTICE_COUNT]]) assert.deepEqual(show({ tab_id: 3, notice: "media_info", n: 1, ns }).ok && (show({ tab_id: 3, notice: "media_info", n: 1, ns }) as { value: { args: { ns?: number[] } } }).value.args.ns, ns, JSON.stringify(ns));
  // `every` skips the holes of a sparse array and the count check takes undefined, so a list is read index by index.
  const sparse = [60, , 80]; // eslint-disable-line no-sparse-arrays
  for (const ns of [[60, undefined, 80], sparse]) assert.equal(show({ tab_id: 3, notice: "media_info", n: 1, ns }).ok, false, String(ns));
  for (const ns of [[1, 2, 3, 4, 5, 6, 7], [1.5], [-1], [MAX_NOTICE_COUNT + 1], ["1"], [null], "1", 1, {}]) assert.equal(show({ tab_id: 3, notice: "media_info", n: 1, ns }).ok, false, JSON.stringify(ns));
  const extra = show({ tab_id: 3, notice: "copied_chars", n: 1, text: "page words" });
  assert.ok(extra.ok && "args" in extra.value && !("text" in extra.value.args), "a field the kind does not take is dropped");
});

test("a media answer is a media notice and its count only, and the media notices read the numbers the module sends", () => {
  assert.deepEqual(media_notice_of(JSON.stringify({ notice: "media_speed", n: 125 })), { notice: "media_speed", n: 125 });
  assert.deepEqual(media_notice_of(JSON.stringify({ notice: "media_none", text: "page words" })), { notice: "media_none" });
  for (const text of [JSON.stringify({ notice: "copied_chars", n: 3 }), JSON.stringify({ notice: "media_toString" }), JSON.stringify({ notice: "media_seek", n: -1 }), JSON.stringify({ notice: "media_seek", n: 1.5 }), "{", "[]", JSON.stringify({ notice: "media_none", pad: "x".repeat(120) }), undefined]) assert.equal(media_notice_of(text), undefined, String(text));
  assert.equal(MODULE_NOTICES.media_speed.text(125), "Speed 1.25x");
  assert.equal(MODULE_NOTICES.media_volume_muted.text(35), "Volume 35%, muted");
  assert.equal(MODULE_NOTICES.media_seek.text(3725), "1:02:05");
  assert.equal(MODULE_NOTICES.media_playing.text(1), "Playing");
  assert.equal(MODULE_NOTICES.media_paused.text(3), "Paused, 3 players");
  for (const id of MODULE_NOTICE_IDS.filter((each) => each.startsWith("media_"))) assert.ok(["info", "warning"].includes(MODULE_NOTICES[id].kind), id);
});

test("the info notice reads its position and five numbers into the web page's line, and takes no other shape", () => {
  const info = (n: number | undefined, more?: number[]) => MODULE_NOTICES.media_info.text(n, more);
  assert.equal(MODULE_NOTICES.media_info.kind, "info");
  assert.equal(info(83, [3725, 125, 80, 0, 1]), "1:23 of 1:02:05, 1.25x, volume 80%");
  assert.equal(info(5, [0, 100, 100, 7, 1]), "0:05, 1x, volume 100%, muted, loop, paused");
  assert.equal(info(5, [60, 100, 35, 4, 2]), "0:05 of 1:00, 1x, volume 35%, paused, 2 players");
  assert.equal(info(5, [60, 100, 35, 0, 1]), "0:05 of 1:00, 1x, volume 35%");
  for (const bad of [undefined, [], [1, 2, 3, 4], [1, 2, 3, 4, 5, 6], [60, 100, 35, 8, 1]]) assert.equal(info(5, bad), undefined, JSON.stringify(bad));
  assert.equal(info(undefined, [60, 100, 35, 0, 1]), undefined);
  assert.deepEqual(media_notice_of(JSON.stringify({ notice: "media_info", n: 5, ns: [60, 100, 35, 4, 2], text: "page words" })), { notice: "media_info", n: 5, ns: [60, 100, 35, 4, 2] });
  for (const ns of [[1, 2, 3, 4, 5, 6, 7], [1.5], [-1], "1", [MAX_NOTICE_COUNT + 1]]) assert.equal(media_notice_of(JSON.stringify({ notice: "media_info", n: 5, ns })), undefined, JSON.stringify(ns));
  assert.equal(media_notice_of(JSON.stringify({ notice: "media_info", n: 1_000_000, ns: [1_000_000, 1600, 100, 7, 1000] })) !== undefined, true, "the largest answer fits its size cap");
  assert.ok(MODULE_MEDIA_ACTIONS.includes("info") && MEDIA_KEY_ACTIONS.includes("info") && MEDIA_MODE_ACTIONS.includes("info"));
  assert.ok(Object.hasOwn(MODULE_FEATURES.media, "media_info"));
  // An extension from before `ns` has no such arg in its kind, so it drops the list and keeps the rest.
  const older = { "notice.show": { ...MODULE_TO_EXTENSION_KINDS["notice.show"]!, args: { tab_id: "int", notice: "module_notice", n: "notice_count" } as const } };
  const dropped = validate_message({ v: V, id: "n1", kind: "notice.show", args: { tab_id: 3, notice: "media_info", n: 5, ns: [1, 2, 3, 4, 5] }, sent_at: Date.now() }, older as never);
  assert.ok(dropped.ok && "args" in dropped.value && !("ns" in dropped.value.args));
  assert.deepEqual(media_keys_of({ rows: [{ keys: ["i"], action: "info" }, { keys: ["z"], action: "future" }], pass: [] }), { rows: [{ keys: ["i"], action: "info" }], pass: [] });
});

test("each notice has a toast kind and a template that builds the text from the count alone", () => {
  assert.equal(MODULE_NOTICES.copied_chars.kind, "success");
  assert.equal(MODULE_NOTICES.copied_chars.text(12), "Copied 12 characters");
  assert.equal(MODULE_NOTICES.copied_chars.text(1), "Copied 1 character");
  assert.equal(MODULE_NOTICES.copied_chars.text(0), undefined);
  assert.equal(MODULE_NOTICES.copied_chars.text(undefined), undefined);
});

test("the DevTools hint rows match the chrome hint rows they stand beside, and the ask is a small call with a reply, as chrome_hints.want is", () => {
  for (const verb of ["draw", "pick", "clear"]) assert.deepEqual(EXTENSION_TO_MODULE_KINDS[`devtools_hints.${verb}`], EXTENSION_TO_MODULE_KINDS[`chrome_hints.${verb}`], verb);
  assert.deepEqual(EXTENSION_TO_MODULE_KINDS["devtools_hints.collect"], { args: { session: "int", ask: "int", colors: "text" }, reply: true, max_bytes: 1024 });
  assert.deepEqual(MODULE_TO_EXTENSION_KINDS["devtools_hints.ask"], { args: { ask: "int" }, reply: true, max_bytes: 256 });
  assert.equal(validate_message({ v: V, id: "a1", kind: "devtools_hints.ask", args: { ask: "1" } }, MODULE_TO_EXTENSION_KINDS).ok, false);
});

test("hints on Firefox's own pages: the want carries the token and the matched keys, the collect takes an action of the fixed list only, and the state flags are kept only when true", () => {
  assert.deepEqual(MODULE_TO_EXTENSION_KINDS["page_hints.want"], { args: { start: "int", keys: "text", count: "int" }, reply: true, max_bytes: 512 });
  const collect = (action: unknown, more: Record<string, unknown> = {}) => validate_message({ v: V, id: "p1", kind: "page_hints.collect", args: { session: 1, start: 2, action, colors: "", ...more } }, EXTENSION_TO_MODULE_KINDS);
  for (const action of PAGE_HINT_ACTIONS) assert.ok(collect(action).ok, action);
  for (const action of ["here", "copy", "delete", "", undefined, 1]) assert.equal(collect(action).ok, false, String(action));
  // The filter is a name of a list and the rapid flag a number, so a selector or an address still never fits: the only text is the colors.
  for (const filter of [undefined, "links", "images", "frames"]) assert.ok(collect("tab", { filter, rapid: 1 }).ok, String(filter));
  for (const filter of ["a[href]", "inspect", "", 1]) assert.equal(collect("tab", { filter }).ok, false, String(filter));
  assert.equal(collect("tab", { rapid: "yes" }).ok, false);
  assert.deepEqual(Object.keys(EXTENSION_TO_MODULE_KINDS["page_hints.collect"]!.args), ["session", "start", "action", "colors", "filter", "rapid"]);
  for (const name of ["page_hints", "hint_reload"] as const) {
    const kept = validate_module_state(state({ [name]: true }));
    assert.ok(kept.ok && kept.value[name] === true);
    for (const flag of [false, "true", 1, undefined]) {
      const checked = validate_module_state(state({ [name]: flag }));
      assert.ok(checked.ok && !(name in checked.value), `${name} ${flag}`);
    }
  }
});

test("a second read of a hint session: the reload carries a session and a read number only, and the read is optional on targets, texts, keys and draws", () => {
  assert.deepEqual(EXTENSION_TO_MODULE_KINDS["chrome_hints.reload"], { args: { session: "int", read: "int" }, reply: true, max_bytes: 256 });
  assert.deepEqual(EXTENSION_TO_MODULE_KINDS["devtools_hints.reload"], EXTENSION_TO_MODULE_KINDS["chrome_hints.reload"]);
  for (const [kinds, kind] of [[MODULE_TO_EXTENSION_KINDS, "chrome_hints.targets"], [MODULE_TO_EXTENSION_KINDS, "chrome_hints.texts"], [MODULE_TO_EXTENSION_KINDS, "chrome_hints.key"], [EXTENSION_TO_MODULE_KINDS, "chrome_hints.draw"]] as const) assert.equal(kinds[kind]!.args.read, "optional_int", kind);
  const key = (more: Record<string, unknown>) => validate_message({ v: V, id: "k1", kind: "chrome_hints.key", args: { session: 1, seq: 1, key: "a", ...more } }, MODULE_TO_EXTENSION_KINDS).ok;
  assert.deepEqual([key({}), key({ read: 2 }), key({ read: "2" })], [true, true, false]);
});

test("the leading count of a read is an optional whole number on the targets, and no new level or hello feature comes with it", () => {
  assert.equal(MODULE_TO_EXTENSION_KINDS["chrome_hints.targets"]!.args.first, "optional_int");
  const targets = (more: Record<string, unknown>) => validate_message({ v: V, id: "t1", kind: "chrome_hints.targets", args: { session: 1, part: 0, parts: 1, targets: "[]", ...more } }, MODULE_TO_EXTENSION_KINDS);
  assert.deepEqual([targets({}).ok, targets({ first: 2 }).ok, targets({ first: 2, read: 1 }).ok, targets({ first: "2" }).ok, targets({ first: 1.5 }).ok], [true, true, true, false, false]);
  // An older module sends none and an older extension drops the unknown arg, so the arg needs no level.
  const checked = targets({ first: 2 });
  assert.ok(checked.ok && (checked.value as { args: { first?: number } }).args.first === 2);
});

test("firefox_page.open takes a page name from the module's list, an optional where and tab id, and never an address", () => {
  const open = (args: Record<string, unknown>) => validate_message({ v: V, id: "f1", kind: "firefox_page.open", args }, EXTENSION_TO_MODULE_KINDS);
  for (const page of MODULE_FIREFOX_PAGES) assert.deepEqual(open({ page }), { ok: true, value: { v: V, id: "f1", kind: "firefox_page.open", args: { page } } }, page);
  assert.deepEqual(open({ page: "config", where: "here", tab_id: 4 }), { ok: true, value: { v: V, id: "f1", kind: "firefox_page.open", args: { page: "config", where: "here", tab_id: 4 } } });
  // A field the row does not list is dropped, so an address cannot ride along.
  assert.deepEqual(open({ page: "config", address: "https://example.com/" }), { ok: true, value: { v: V, id: "f1", kind: "firefox_page.open", args: { page: "config" } } });
  for (const page of ["logins", "about:config", "about:preferences#privacy", "Settings", "", undefined, 1]) assert.equal(open({ page }).ok, false, String(page));
  for (const where of ["window", "background", "", 1]) assert.equal(open({ page: "config", where }).ok, false, String(where));
  assert.equal(open({ page: "config", tab_id: "4" }).ok, false);
  assert.deepEqual(Object.keys(EXTENSION_TO_MODULE_KINDS["firefox_page.open"]!.args), ["page", "where", "tab_id"]);
  assert.equal(EXTENSION_TO_MODULE_KINDS["firefox_page.open"]!.reply, true);
  assert.equal(wrong_shape_refusal("firefox_page.open", "page"), "firefox_page.open page has the wrong shape");
});

test("the hello says firefox_pages while the firefox-pages part runs", () => {
  assert.equal(has_hello_feature(hello_of(), "firefox_pages"), true);
  assert.equal(has_hello_feature(hello_of({ off: ["firefox-pages"] }), "firefox_pages"), false);
  assert.deepEqual(validate_module_hello({ v: V, module_version: "1" }), { ok: true, value: { v: V, module_version: "1" } });
});

const WHICH_KEY = { delay_ms: 300, skip: ["g"], border: "round", panels: { g: { title: ["+Go"], rows: [{ keys: "g", command: "Scroll to top" }, { keys: "o", command: "+Open", more: true }] }, "g o": { title: ["+Go", "+Open"], rows: [{ keys: "<key>", command: "Open quickmark" }] } } };

test("a which-key table of known fields is kept, its unknown fields dropped, and it rides in the state", () => {
  const extra = { ...WHICH_KEY, extra: 1, panels: { ...WHICH_KEY.panels, g: { ...WHICH_KEY.panels.g, extra: 1, rows: [{ ...WHICH_KEY.panels.g.rows[0]!, description: "x", chain: {} }] } } };
  assert.deepEqual(which_key_table_of(extra), { ...WHICH_KEY, panels: { ...WHICH_KEY.panels, g: { title: ["+Go"], rows: [{ keys: "g", command: "Scroll to top" }] } } });
  const checked = validate_module_state(state({ which_key: WHICH_KEY }));
  assert.ok(checked.ok);
  assert.deepEqual(checked.value.which_key, WHICH_KEY);
});

test("a which-key root panel rides along when it is valid, and a bad one leaves the whole table out", () => {
  const root = { title: ["keys"], rows: [{ keys: "g", command: "+Go", more: true as const }] };
  const checked = validate_module_state(state({ which_key: { ...WHICH_KEY, root: { ...root, extra: 1 } } }));
  assert.ok(checked.ok);
  assert.deepEqual(checked.value.which_key, { ...WHICH_KEY, root });
  for (const bad of [{ title: ["keys"], rows: [] }, { title: "keys", rows: root.rows }, { title: [], rows: [{ keys: "g", command: "a\u202eb" }] }, "x", null]) {
    const refused = validate_module_state(state({ which_key: { ...WHICH_KEY, root: bad } }));
    assert.ok(refused.ok && refused.value.which_key === undefined, JSON.stringify(bad));
  }
});

test("a which-key hint panel rides along when it is valid, and a bad one leaves the whole table out", () => {
  const hint = { title: ["keys"], rows: [{ keys: "<Tab>", command: "Next label" }] };
  const checked = validate_module_state(state({ which_key: { ...WHICH_KEY, hint: { ...hint, extra: 1 } } }));
  assert.ok(checked.ok);
  assert.deepEqual(checked.value.which_key, { ...WHICH_KEY, hint });
  for (const bad of [{ title: ["keys"], rows: [] }, { title: [], rows: [{ keys: "g", command: "a\u202eb" }] }, "x", null]) {
    const refused = validate_module_state(state({ which_key: { ...WHICH_KEY, hint: bad } }));
    assert.ok(refused.ok && refused.value.which_key === undefined, JSON.stringify(bad));
  }
});

test("the media mode's root list in keymap_modes is kept, and a bad one refuses the table", () => {
  const root = { title: ["keys"], rows: [{ keys: "l", command: "Seek forward" }] };
  assert.deepEqual(which_key_table_of({ ...WHICH_KEY, keymap_modes: { media: { panels: {}, root } } })?.keymap_modes?.media, { panels: {}, root });
  assert.equal(which_key_table_of({ ...WHICH_KEY, keymap_modes: { media: { panels: {}, root: { title: ["keys"], rows: [{ keys: "l", command: "x\u202ey" }] } } } }), undefined);
});

test("a which-key table with a delay of 0 is kept, for the root list alone", () => {
  const root = { title: ["keys"], rows: [{ keys: "g", command: "+Go", more: true as const }] };
  assert.deepEqual(which_key_table_of({ delay_ms: 0, border: "square", panels: {}, root }), { delay_ms: 0, border: "square", panels: {}, root });
});

test("a bad which-key table is left out whole and never fails the state", () => {
  const panel = WHICH_KEY.panels.g;
  const row = panel.rows[0]!;
  const bad_tables = [
    "x",
    { ...WHICH_KEY, delay_ms: -1 },
    { ...WHICH_KEY, delay_ms: 1.5 },
    { ...WHICH_KEY, delay_ms: 600_000 },
    { ...WHICH_KEY, border: "dotted" },
    { ...WHICH_KEY, skip: "g" },
    { ...WHICH_KEY, panels: [] },
    { ...WHICH_KEY, panels: { "": panel } },
    { ...WHICH_KEY, panels: { "g  o": panel } },
    { ...WHICH_KEY, panels: { "a b c d e f g h i": panel } },
    { ...WHICH_KEY, panels: { g: { ...panel, rows: [] } } },
    { ...WHICH_KEY, panels: { g: { ...panel, rows: [{ ...row, keys: "" }] } } },
    { ...WHICH_KEY, panels: { g: { ...panel, rows: [{ ...row, keys: 7 }] } } },
    { ...WHICH_KEY, panels: { g: { ...panel, rows: [{ ...row, command: "a\u202eb" }] } } },
    { ...WHICH_KEY, panels: { g: { ...panel, rows: [{ ...row, command: "<img src=x>".repeat(10) }] } } },
    { ...WHICH_KEY, panels: { g: { ...panel, rows: [{ ...row, more: "yes" }] } } },
    { ...WHICH_KEY, panels: { g: { ...panel, title: ["+Go\n"] } } },
    { ...WHICH_KEY, panels: { g: { ...panel, title: "+Go" } } },
    { ...WHICH_KEY, panels: { g: { ...panel, rows: Array.from({ length: MAX_WHICH_KEY_ROWS + 1 }, () => row) } } },
    { ...WHICH_KEY, panels: Object.fromEntries(Array.from({ length: MAX_WHICH_KEY_PANELS + 1 }, (_, index) => [`<F${index}>`, panel])) },
    { ...WHICH_KEY, padding: "x".repeat(MAX_WHICH_KEY_BYTES) },
  ];
  for (const which_key of bad_tables) {
    const checked = validate_module_state(state({ which_key }));
    assert.ok(checked.ok && checked.value.which_key === undefined, JSON.stringify(which_key).slice(0, 120));
  }
});

test("a __proto__ panel path stays a plain key and sets no prototype", () => {
  const table = which_key_table_of({ ...WHICH_KEY, panels: JSON.parse(`{"__proto__": ${JSON.stringify(WHICH_KEY.panels.g)}}`) });
  assert.ok(table);
  assert.equal(Object.getPrototypeOf(table.panels), Object.prototype);
  assert.deepEqual(Object.keys(table.panels), ["__proto__"]);
});

test("sidebar.normal_once carries no arg", () => {
  const checked = validate_message({ v: V, id: "m1", kind: SIDEBAR_ONCE_KIND, args: { window_id: 3 } }, EXTENSION_TO_MODULE_KINDS);
  assert.deepEqual(checked.ok && checked.value, { v: V, id: "m1", kind: SIDEBAR_ONCE_KIND, args: {} });
});

test("pane.move takes left, right or down only", () => {
  const valid = (direction: unknown) => validate_message({ v: V, id: "m1", kind: "pane.move", args: { direction } }, EXTENSION_TO_MODULE_KINDS).ok;
  for (const direction of ["left", "right", "down"]) assert.equal(valid(direction), true, direction);
  for (const direction of ["up", "window", 1, undefined]) assert.equal(valid(direction), false, String(direction));
});

test("a key of a hint session may carry a token, a draw may carry text mode's fields, and texts come as their own push", () => {
  const key = (args: Record<string, unknown>) => validate_message({ v: V, id: "m1", kind: "chrome_hints.key", args: { session: 1, seq: 1, key: "Tab", ...args } }, MODULE_TO_EXTENSION_KINDS);
  assert.ok(key({}).ok, "an older module's key without a token was refused");
  assert.ok(key({ token: "<S-Tab>" }).ok);
  assert.equal(key({ token: 9 }).ok, false);
  const draw = (args: Record<string, unknown>) => validate_message({ v: V, id: "m1", kind: "chrome_hints.draw", args: { session: 1, gen: 1, part: 0, parts: 1, typed: "", labels: "[]", ...args } }, EXTENSION_TO_MODULE_KINDS);
  assert.ok(draw({}).ok);
  assert.ok(draw({ query: "se", active: 4, key_line: 1 }).ok);
  for (const bad of [{ query: 1 }, { active: "4" }, { key_line: 1.5 }]) assert.equal(draw(bad).ok, false, JSON.stringify(bad));
  assert.ok(validate_message({ v: V, id: "m1", kind: "chrome_hints.texts", args: { session: 1, part: 0, parts: 1, texts: '[[1,"Reload"]]' } }, MODULE_TO_EXTENSION_KINDS).ok);
});

test("selection.read takes a tab id only and answers with text, so no address or selector crosses", () => {
  const read = (args: Record<string, unknown>) => validate_message({ v: V, id: "s1", kind: "selection.read", args }, EXTENSION_TO_MODULE_KINDS);
  assert.deepEqual(read({ tab_id: 4 }), { ok: true, value: { v: V, id: "s1", kind: "selection.read", args: { tab_id: 4 } } });
  assert.deepEqual(read({ tab_id: 4, selector: "body", url: "https://example.com/" }), { ok: true, value: { v: V, id: "s1", kind: "selection.read", args: { tab_id: 4 } } });
  assert.equal(read({}).ok, false);
  assert.equal(read({ tab_id: "4" }).ok, false);
  assert.deepEqual(Object.keys(EXTENSION_TO_MODULE_KINDS["selection.read"]!.args), ["tab_id"]);
  assert.equal(EXTENSION_TO_MODULE_KINDS["selection.read"]!.reply, true);
});

test("page_box.read takes whole numbers only, so no address or selector crosses, and a module keeps the two box args it must refuse", () => {
  const read = (args: Record<string, unknown>) => validate_message({ v: V, id: "b1", kind: "page_box.read", args }, EXTENSION_TO_MODULE_KINDS);
  assert.deepEqual(read({ tab_id: 4, selector: "body", url: "https://example.com/" }), { ok: true, value: { v: V, id: "b1", kind: "page_box.read", args: { tab_id: 4 } } });
  assert.deepEqual(read({ tab_id: 4, session: 2, id: 3 }), { ok: true, value: { v: V, id: "b1", kind: "page_box.read", args: { tab_id: 4, session: 2, id: 3 } } });
  for (const bad of [{}, { tab_id: "4" }, { tab_id: 1.5 }, { tab_id: 4, session: "2" }, { tab_id: 4, id: null }]) assert.equal(read(bad).ok, false, JSON.stringify(bad));
  assert.ok(reply_fits({ v: V, reply_to: "b1", ok: true, value: JSON.stringify([-17895699.99, -17895699.99, 17895699.99, 17895699.99]) }, EXTENSION_TO_MODULE_KINDS["page_box.read"]!));
});

test("a hello over the cap is refused with the update advice", () => {
  assert.match((validate_module_hello({ v: V, module_version: "1", f: "z".repeat(1100) }) as { problem: string }).problem, /^hello is \d+ bytes, over the 1024 byte cap: a browser module newer than this DesertFox sends more, so update DesertFox$/);
});


test("mode.insert and mode.pass_next take no args, and mode.set takes ignore or insert only", () => {
  assert.deepEqual(check_module_args("mode.insert", {}), { ok: true, value: {} });
  assert.deepEqual(check_module_args("mode.pass_next", { junk: 1 }), { ok: true, value: {} });
  for (const mode of ["ignore", "insert"]) assert.deepEqual(check_module_args("mode.set", { mode }), { ok: true, value: { mode } }, mode);
  for (const mode of ["normal", "caret", "visual", "", undefined, 1, ["ignore"]]) assert.equal(check_module_args("mode.set", { mode }).ok, false, String(mode));
});

test("a tree with a mode leaf passes the check, and a mode value or a command the module does not know drops that leaf alone", () => {
  assert.ok(validate_scope_tree({ children: { i: { native: "mode.insert", args: {} }, ",": { children: { i: { native: "mode.set", args: { mode: "ignore" } } } } } }).ok);
  assert.deepEqual(validate_scope_tree({ children: { J: { native: "tab.next", args: {} }, v: { native: "mode.set", args: { mode: "caret" } } } }), { ok: true, value: { children: { J: { native: "tab.next", args: {} } } } });
  assert.ok(validate_scope_tree({ children: { x: { native: "mode.escape", args: {} } } }).ok, "a command the module does not know is skipped, not refused");
});

test("the insert table takes up to MAX_INSERT_KEY_ROWS key rows of the fixed commands and skips others", () => {
  assert.deepEqual(insert_keys_of([{ key: "<Escape>", id: "mode.escape" }, { key: "<A-Escape>", id: "page.send_key" }, { key: "<A-?>", id: "help.whichkey" }]), [{ key: "<Escape>", id: "mode.escape" }, { key: "<A-Escape>", id: "page.send_key" }, { key: "<A-?>", id: "help.whichkey" }]);
  assert.deepEqual(insert_keys_of([{ key: "<C-r>", id: "register.paste" }, { key: "<Escape>", id: "mode.escape" }, { key: "x", id: "later.command", extra: 1 }]), [{ key: "<C-r>", id: "register.paste" }, { key: "<Escape>", id: "mode.escape" }], "other commands are skipped");
  assert.deepEqual(insert_keys_of([]), []);
  const many = (count: number) => Array.from({ length: count }, (_, index) => ({ key: `<F${index + 1}>`, id: "mode.escape" }));
  assert.equal(insert_keys_of(many(MAX_INSERT_KEY_ROWS))?.length, MAX_INSERT_KEY_ROWS);
  assert.equal(insert_keys_of(many(MAX_INSERT_KEY_ROWS + 1)), undefined);
});

test("a bad insert table is undefined as a whole: junk rows, a bad key token, a duplicate key and a non-list", () => {
  for (const bad of [undefined, null, "x", {}, [null], [{ id: "mode.escape" }], [{ key: "", id: "mode.escape" }], [{ key: "a b", id: "mode.escape" }], [{ key: "x".repeat(25), id: "mode.escape" }], [{ key: "a", id: 5 }], [{ key: "a", id: "mode.escape" }, { key: "a", id: "page.send_key" }], [{ key: "a", id: "mode.escape" }, { key: "a", id: "unknown.command" }]]) {
    assert.equal(insert_keys_of(bad), undefined, JSON.stringify(bad));
  }
});

test("the state carries a valid insert table and drops a bad one without failing the state", () => {
  const rows = [{ key: "<Escape>", id: "mode.escape" }];
  const kept = validate_module_state(state({ insert_keys: rows }));
  assert.ok(kept.ok && JSON.stringify(kept.value.insert_keys) === JSON.stringify(rows));
  const dropped = validate_module_state(state({ insert_keys: [{ key: "a", id: "mode.escape" }, { key: "a", id: "mode.escape" }] }));
  assert.ok(dropped.ok && dropped.value.insert_keys === undefined);
  const absent = validate_module_state(state());
  assert.ok(absent.ok && absent.value.insert_keys === undefined);
});

test("page_links.read names a tab and a scope only, and a full-size reply fits the kind", () => {
  const read = (args: Record<string, unknown>) => validate_message({ v: V, id: "l1", kind: "page_links.read", args }, EXTENSION_TO_MODULE_KINDS);
  assert.deepEqual(read({ tab_id: 4, scope: "page", url: "https://example.com/", selector: "a" }), { ok: true, value: { v: V, id: "l1", kind: "page_links.read", args: { tab_id: 4, scope: "page" } } });
  assert.equal(read({ tab_id: 4 }).ok, false);
  assert.equal(read({ scope: "page" }).ok, false);
  assert.deepEqual(Object.keys(EXTENSION_TO_MODULE_KINDS["page_links.read"]!.args), ["tab_id", "scope"]);
  const row = EXTENSION_TO_MODULE_KINDS["page_links.read"]!;
  assert.equal(row.reply, true);
  const value = JSON.stringify(Array.from({ length: MAX_PAGE_LINKS }, (_, index) => [`https://a.com/${index}`, "x".repeat(90)]));
  assert.ok(new TextEncoder().encode(value).length <= MAX_PAGE_LINKS_BYTES);
  assert.equal(reply_fits({ v: V, reply_to: "l1", ok: true, value }, row), true);
});

const features_of = (part: ModulePart): string[] => Object.keys(MODULE_FEATURES[part]);
const every_feature = Object.values(MODULE_FEATURES).flatMap((row) => Object.keys(row)) as HelloFeature[];
const checked_hello = (fields: Record<string, unknown>) => {
  const checked = validate_module_hello({ v: V, module_version: "1", ...fields });
  assert.ok(checked.ok);
  return checked.value;
};

test("a hello with no level, a level of 0, a fraction or a string says no feature, and the old flags, bits, codes and numbers are dropped", () => {
  const old_fields = { bar: true, mode_keys: true, f: "hk v hb c hf hx ht rt", b: "ffffffff", k: 64, m: 16, r: 96, p: 2 };
  for (const level of [undefined, 0, 2.5, "5", null]) {
    const hello = checked_hello({ ...old_fields, ...(level !== undefined && { level }) });
    assert.equal(hello.level, undefined, JSON.stringify(level));
    assert.deepEqual(hello, { v: V, module_version: "1" }, JSON.stringify(level));
    assert.deepEqual(every_feature.filter((feature) => has_hello_feature(hello, feature)), [], JSON.stringify(level));
  }
  assert.equal(has_hello_feature(undefined, "bar"), false);
});

// An older module with a level still writes the old fields beside it. This extension drops them and reads the level alone.
test("a hello with a level and every old flag, bit, code and number says every feature and keeps no old field", () => {
  const old_fields = { bar: true, bar_message: true, mode_keys: true, pane_moves: true, which_key_root: true, firefox_pages: true, page_hints: true, devtools_hints: true, devtools_visual: true, devtools_search: true, devtools_tools: true, f: "hk v hb c hf hx ht rt", b: "ffffffff", k: 64, m: 16, r: 96, p: 2 };
  const hello = checked_hello({ ...old_fields, level: MODULE_LEVEL });
  assert.deepEqual(hello, { v: V, module_version: "1", level: MODULE_LEVEL });
  assert.deepEqual(every_feature.filter((feature) => !has_hello_feature(hello, feature)), []);
});

test("a level 1 hello with no off says every feature of minimum 1 and none above", () => {
  const hello = checked_hello({ level: 1 });
  assert.equal(hello.off, undefined);
  const said = every_feature.filter((feature) => has_hello_feature(hello, feature));
  assert.deepEqual(said, every_feature.filter((feature) => feature !== "cmdline_place" && feature !== "cmdline_escape" && feature !== "cmdline_keys" && feature !== "strip_line_hold" && feature !== "relative_tab_numbers" && feature !== "media_which_key_root" && feature !== "strip_range_rows" && feature !== "which_key_ui_style" && feature !== "strip_drop" && feature !== "addon_panels" && feature !== "chat_ask" && feature !== "firefox_page_cache" && feature !== "pdf_zoom" && feature !== "history_jump" && feature !== "bar_vim" && feature !== "bar_vim_replace" && feature !== "bar_vim_block" && feature !== "bar_strip" && feature !== "which_key_key_box" && feature !== "which_key_ui_style_terminal" && feature !== "which_key_ui_style_modern" && feature !== "context_menu" && feature !== "hint_context_menu" && feature !== "caret_keep" && feature !== "mode_start" && feature !== "insert_seq" && feature !== "chat_page" && feature !== "vim_field"));
  assert.equal(has_hello_feature(checked_hello({ level: 25 }), "vim_field"), false, "level 26 is its minimum");
  assert.equal(has_hello_feature(checked_hello({ level: 26 }), "vim_field"), true);
  assert.equal(has_hello_feature(checked_hello({ level: 26, off: ["vim-field"] }), "vim_field"), false, "a failed vim field part turns it off");
  assert.equal(has_hello_feature(checked_hello({ level: 24 }), "cmdline_escape"), false, "level 25 is its minimum");
  assert.equal(has_hello_feature(checked_hello({ level: 25 }), "cmdline_escape"), true);
  assert.equal(has_hello_feature(checked_hello({ level: 25, off: ["devtools"] }), "cmdline_escape"), true, "a failed DevTools part leaves it on");
  assert.equal(has_hello_feature(checked_hello({ level: 27 }), "cmdline_keys"), false, "level 28 is its minimum");
  assert.equal(has_hello_feature(checked_hello({ level: 28 }), "cmdline_keys"), true);
  assert.equal(has_hello_feature(checked_hello({ level: 28 }), "strip_line_hold"), false, "level 29 is its minimum");
  assert.equal(has_hello_feature(checked_hello({ level: 29 }), "strip_line_hold"), true);
  assert.equal(has_hello_feature(checked_hello({ level: 29 }), "relative_tab_numbers"), false, "level 30 is its minimum");
  assert.equal(has_hello_feature(checked_hello({ level: 30 }), "relative_tab_numbers"), true);
  assert.equal(has_hello_feature(checked_hello({ level: 26 }), "history_jump"), false, "level 27 is its minimum");
  assert.equal(has_hello_feature(checked_hello({ level: 27 }), "history_jump"), true);
  assert.equal(has_hello_feature(checked_hello({ level: 2 }), "strip_range_rows"), false, "level 3 is its minimum");
  assert.equal(has_hello_feature(checked_hello({ level: 4 }), "which_key_ui_style"), false, "level 5 is its minimum");
  assert.equal(has_hello_feature(checked_hello({ level: 5 }), "strip_drop"), false, "level 6 is its minimum");
  assert.equal(has_hello_feature(checked_hello({ level: 6 }), "strip_drop"), true);
  assert.equal(has_hello_feature(checked_hello({ level: 6 }), "addon_panels"), false, "level 7 is its minimum");
  assert.equal(has_hello_feature(checked_hello({ level: 7 }), "addon_panels"), true);
  const chat_ask_level = MODULE_FEATURES.panes.chat_ask;
  assert.equal(has_hello_feature(checked_hello({ level: chat_ask_level - 1 }), "chat_ask"), false, "the level before its minimum");
  assert.equal(has_hello_feature(checked_hello({ level: chat_ask_level }), "chat_ask"), true);
  const page_cache_level = MODULE_FEATURES["firefox-pages"].firefox_page_cache;
  assert.equal(has_hello_feature(checked_hello({ level: page_cache_level - 1 }), "firefox_page_cache"), false, "the level before its minimum");
  assert.equal(has_hello_feature(checked_hello({ level: page_cache_level }), "firefox_page_cache"), true);
  const context_menu_level = MODULE_FEATURES["context-menu"].context_menu;
  assert.equal(has_hello_feature(checked_hello({ level: context_menu_level - 1 }), "context_menu"), false, "the level before its minimum");
  assert.equal(has_hello_feature(checked_hello({ level: context_menu_level }), "context_menu"), true);
  assert.equal(has_hello_feature(checked_hello({ level: MODULE_FEATURES["chrome-hints"].hint_context_menu - 1 }), "hint_context_menu"), false);
  assert.equal(has_hello_feature(checked_hello({ level: MODULE_FEATURES.zoom.pdf_zoom - 1 }), "pdf_zoom"), false, "the level before its minimum");
  assert.equal(has_hello_feature(checked_hello({ level: MODULE_FEATURES.zoom.pdf_zoom }), "pdf_zoom"), true);
  const bar_vim_level = MODULE_FEATURES.statusbar.bar_vim;
  assert.equal(has_hello_feature(checked_hello({ level: bar_vim_level - 1 }), "bar_vim"), false, "an older module is not asked for the vim parts");
  assert.equal(has_hello_feature(checked_hello({ level: bar_vim_level }), "bar_vim"), true);
  assert.equal(has_hello_feature(checked_hello({ level: bar_vim_level, off: ["statusbar"] }), "bar_vim"), false, "with the bar off there is no bar to draw them");
  const replace_level = MODULE_FEATURES.statusbar.bar_vim_replace;
  assert.equal(has_hello_feature(checked_hello({ level: replace_level - 1 }), "bar_vim_replace"), false, "an older module is sent vim_insert for Replace");
  assert.equal(has_hello_feature(checked_hello({ level: replace_level }), "bar_vim_replace"), true);
  const block_level = MODULE_FEATURES.statusbar.bar_vim_block;
  assert.equal(has_hello_feature(checked_hello({ level: block_level - 1 }), "bar_vim_block"), false, "an older module is sent vim_visual for block visual");
  assert.equal(has_hello_feature(checked_hello({ level: block_level }), "bar_vim_block"), true);
  const strip_level = MODULE_FEATURES.statusbar.bar_strip;
  assert.equal(has_hello_feature(checked_hello({ level: strip_level - 1 }), "bar_strip"), false, "an older module draws the flat bar");
  assert.equal(has_hello_feature(checked_hello({ level: strip_level }), "bar_strip"), true);
  assert.deepEqual(every_feature.filter((feature) => !has_hello_feature(checked_hello({ level: MODULE_LEVEL }), feature)), []);
});

test("each part in off turns off all its own features and no other", () => {
  for (const part of Object.keys(MODULE_FEATURES) as ModulePart[]) {
    const hello = checked_hello({ level: MODULE_LEVEL, off: [part] });
    assert.deepEqual(hello.off, [part]);
    assert.deepEqual(every_feature.filter((feature) => !has_hello_feature(hello, feature)), features_of(part), part);
  }
});

test("off keeps the part names it knows, each once in table order, and anything that is not a list reads as empty", () => {
  assert.deepEqual(checked_hello({ level: 1, off: ["whichkey", "later-part", 7, "devtools", "whichkey"] }).off, ["devtools", "whichkey"]);
  assert.equal(checked_hello({ level: 1, off: ["later-part"] }).off, undefined, "an unknown name alone is ignored");
  for (const off of ["devtools", { devtools: true }, 1, null, true]) assert.equal(checked_hello({ level: 1, off }).off, undefined, JSON.stringify(off));
  assert.equal(has_hello_feature(checked_hello({ level: 1, off: "devtools" }), "devtools_tools"), true);
});

test("the caret and visual picks need visual_hints of chrome-hints and visual_mode of visual, so either part off turns them off", () => {
  assert.equal(module_runs_visual_hints(hello_of()), true);
  assert.equal(has_hello_feature(hello_of({ off: ["visual"] }), "visual_hints"), true);
  assert.equal(module_runs_visual_hints(hello_of({ off: ["visual"] })), false);
  assert.equal(module_runs_visual_hints(hello_of({ off: ["chrome-hints"] })), false);
});

test("the window keys and the panes in DevTools go to a module whose hello says pane_moves", () => {
  assert.equal(module_takes_window_keys(hello_of()), true);
  assert.equal(module_takes_window_keys(hello_of({ off: ["panes"] })), false);
  assert.equal(module_takes_window_keys(checked_hello({ p: 2 })), false, "p is not read");
  assert.equal(takes_window_keys(status_of_hello(hello_of({ off: ["panes"] }))), false);
  assert.equal(moves_in_devtools(status_of_hello(hello_of())), true);
});

test("register.read names a tab and a register key, and its reply fits the kind with a full text", () => {
  const read = (args: Record<string, unknown>) => validate_message({ v: V, id: "r1", kind: "register.read", args, sent_at: 1 }, MODULE_TO_EXTENSION_KINDS);
  assert.ok(read({ tab_id: 3, name: "a" }).ok);
  assert.equal(read({ tab_id: "3", name: "a" }).ok, false);
  assert.equal(read({ tab_id: 3 }).ok, false);
  const full = "\u{1F600}".repeat(REGISTER_TEXT_CHARS);
  assert.ok(reply_fits({ v: V, reply_to: "r1", ok: true, value: full }, MODULE_TO_EXTENSION_KINDS["register.read"]!), "2000 four-byte characters fit");
  assert.equal(reply_fits({ v: V, reply_to: "r1", ok: true, value: "\u0001".repeat(REGISTER_TEXT_CHARS * 2) }, MODULE_TO_EXTENSION_KINDS["register.read"]!), false, "a reply past the cap is refused");
});

test("page_position names a tab, one op of the list and whole offsets, and carries no address", () => {
  const position = (args: Record<string, unknown>) => validate_message({ v: V, id: "p1", kind: "page_position", args, sent_at: 1 }, MODULE_TO_EXTENSION_KINDS);
  assert.deepEqual(position({ tab_id: 3, op: "mark.set", key: "a", left: 0, top: 120, url: "https://evil.test/" }), { ok: true, value: { v: V, id: "p1", kind: "page_position", args: { tab_id: 3, op: "mark.set", key: "a", left: 0, top: 120 }, sent_at: 1 } });
  assert.ok(position({ tab_id: 3, op: "jump.older", steps: 2, left: 0, top: 0 }).ok);
  for (const op of POSITION_OPS) assert.ok(position({ tab_id: 3, op, left: 0, top: 0 }).ok, op);
  for (const bad of [{ op: "mark.delete" }, { op: 3 }, { op: "mark.set", left: 1.5 }, { op: "mark.set", top: "0" }, { op: "mark.set", key: 7 }, { op: "jump.older", steps: "1" }, { op: "mark.set", tab_id: "3" }]) assert.equal(position({ tab_id: 3, left: 0, top: 0, ...bad }).ok, false, JSON.stringify(bad));
  assert.equal(position({ tab_id: 3, op: "mark.set", key: "a".repeat(600), left: 0, top: 0 }).ok, false, "a message over the kind's cap is refused");
});

test("page_headings.read and page_heading.go name a tab and an index only", () => {
  const ask = (kind: string, args: Record<string, unknown>) => validate_message({ v: V, id: "h1", kind, args, sent_at: 1 }, EXTENSION_TO_MODULE_KINDS);
  assert.ok(ask("page_headings.read", { tab_id: 3 }).ok);
  assert.equal(ask("page_headings.read", {}).ok, false);
  assert.ok(ask("page_heading.go", { tab_id: 3, index: 0 }).ok);
  assert.equal(ask("page_heading.go", { tab_id: 3, index: 1.5 }).ok, false);
  assert.equal(ask("page_heading.go", { tab_id: 3, index: "0" }).ok, false);
});

test("a scope tree keeps register_keys only as true", () => {
  const kept = validate_scope_tree({ children: { x: "forward" }, register_keys: true });
  assert.ok(kept.ok && kept.value.register_keys === true);
  for (const register_keys of [false, "yes", 1]) {
    const checked = validate_scope_tree({ children: { x: "forward" }, register_keys });
    assert.ok(checked.ok && !("register_keys" in checked.value), String(register_keys));
  }
});

// ---- The tab range in the vertical strip.

test("the strip's range kinds carry key text only, and a run grows only the optional repeat", () => {
  for (const kind of ["tab_range.start", "tab_range.key"]) {
    assert.deepEqual(validate_message({ v: V, id: "r1", kind, args: { keys: "g a", later: 1 } }, MODULE_TO_EXTENSION_KINDS), { ok: true, value: { v: V, id: "r1", kind, args: { keys: "g a" } } });
    assert.equal(validate_message({ v: V, id: "r1", kind, args: { keys: 3 } }, MODULE_TO_EXTENSION_KINDS).ok, false, kind);
  }
  assert.deepEqual(Object.keys(MODULE_TO_EXTENSION_KINDS["run"]!.args), ["keys", "count", "repeat"]);
  assert.equal(validate_message({ v: V, id: "r1", kind: "run", args: { keys: "u", count: 0 } }, MODULE_TO_EXTENSION_KINDS).ok, true);
});

test("the range table takes key rows of a known kind, and a bad row, a kind it does not know or a row that begins another refuses it whole", () => {
  const rows = [{ keys: ["j"], kind: "move" }, { keys: ["g", "a"], kind: "act" }, { keys: ["<Escape>"], kind: "end" }];
  assert.deepEqual(tab_range_keys_of(rows), rows);
  for (const bad of ["j", [{ keys: ["j"], kind: "jump" }], [{ keys: ["j"] }], [{ keys: [], kind: "move" }], [{ keys: ["g", "g", "g"], kind: "move" }], [{ keys: ["two words"], kind: "move" }], [{ keys: ["g"], kind: "move" }, { keys: ["g", "g"], kind: "move" }], Array.from({ length: MAX_TAB_RANGE_ROWS + 1 }, (_, index) => ({ keys: [`<F${index + 1}>`], kind: "move" }))]) {
    assert.equal(tab_range_keys_of(bad), undefined, JSON.stringify(bad).slice(0, 60));
  }
  const marked = [{ keys: ["g", "a"], kind: "act", line: true }];
  assert.deepEqual(tab_range_keys_of(marked), marked);
  for (const line of [false, 1, "true", null]) assert.deepEqual(tab_range_keys_of([{ ...marked[0], line }]), [{ keys: ["g", "a"], kind: "act" }], `a line of ${JSON.stringify(line)} is no mark and costs no row`);
  const kept = validate_module_state(state({ tab_range_keys: rows }));
  assert.deepEqual(kept.ok && kept.value.tab_range_keys, rows);
  const without = validate_module_state(state({ tab_range_keys: [{ keys: ["j"], kind: "jump" }] }));
  assert.ok(without.ok && without.value.tab_range_keys === undefined, "a bad table is left out and the state stays");
});

test("the caret tables take rows per mode: an unknown op or an arrow key skips its row, and a bad table drops only its mode", () => {
  const caret = [{ keys: ["n"], op: "line_down" }, { keys: ["g", "g"], op: "text_start" }];
  const visual = [{ keys: ["o"], op: "swap" }, { keys: ["y"], op: "yank" }];
  assert.deepEqual(caret_keys_of({ caret, visual, later: 1 }), { caret, visual });
  assert.deepEqual(caret_keys_of({ caret: [] }), { caret: [] }, "an empty table is kept: the mode takes no move key");
  assert.deepEqual(caret_keys_of({ caret: [...caret, { keys: ["z"], op: "page_down" }, { keys: ["<ArrowDown>"], op: "line_down" }, { keys: ["<S-ArrowLeft>"], op: "char_back" }, { keys: ["<Escape>"], op: "line_down" }, { keys: ["<Escape>", "j"], op: "line_down" }] }), { caret });
  const bad_tables = [
    "n",
    [{ keys: ["n"], op: 3 }],
    [{ keys: ["n"] }],
    [{ keys: [], op: "line_down" }],
    [{ keys: ["g", "g", "g"], op: "text_start" }],
    [{ keys: ["two words"], op: "line_down" }],
    [{ keys: ["x\u0000"], op: "line_down" }],
    [{ keys: ["g"], op: "text_end" }, { keys: ["g", "g"], op: "text_start" }],
    [{ keys: ["g", "g"], op: "text_start" }, { keys: ["g"], op: "text_end" }],
    [{ keys: ["n"], op: "line_down" }, { keys: ["n"], op: "line_up" }],
    Array.from({ length: MAX_HELLO_KEY_ROWS + 1 }, (_, index) => ({ keys: [`<F${index + 1}>`], op: "line_down" })),
  ];
  for (const bad of bad_tables) assert.deepEqual(caret_keys_of({ caret: bad, visual }), { visual }, JSON.stringify(bad).slice(0, 60));
  assert.equal(caret_keys_of({ caret: "n" }), undefined);
  assert.equal(caret_keys_of([caret]), undefined);
  assert.deepEqual(caret_keys_of({ caret: Array.from({ length: MAX_HELLO_KEY_ROWS }, (_, index) => ({ keys: [`<F${index + 1}>`], op: CARET_KEY_OPS[index % CARET_KEY_OPS.length] })) })?.caret?.length, MAX_HELLO_KEY_ROWS);
  const kept = validate_module_state(state({ caret_keys: { caret, visual_line: [{ keys: ["n"], op: "fly" }] } }));
  assert.deepEqual(kept.ok && kept.value.caret_keys, { caret, visual_line: [] });
  const without = validate_module_state(state({ caret_keys: { caret: "n" } }));
  assert.ok(without.ok && without.value.caret_keys === undefined, "a bad field is left out and the state stays");
});

test("only the caret tables and the range table take more than 32 rows: every other table drops a 33rd", () => {
  const fkeys = (count: number) => Array.from({ length: count }, (_, index) => [`<F${index + 1}>`]);
  const rows_of = (count: number, row: (keys: string[]) => object) => fkeys(count).map(row);
  assert.equal(sidebar_keys_of(rows_of(MAX_KEY_ROWS, (keys) => ({ keys, id: "sidebar.down" })))?.length, MAX_KEY_ROWS);
  assert.equal(sidebar_keys_of(rows_of(MAX_KEY_ROWS + 1, (keys) => ({ keys, id: "sidebar.down" }))), undefined);
  assert.equal(tab_range_keys_of(rows_of(MAX_TAB_RANGE_ROWS, (keys) => ({ keys, kind: "move" })))?.length, MAX_TAB_RANGE_ROWS);
  assert.equal(tab_range_keys_of(rows_of(MAX_TAB_RANGE_ROWS + 1, (keys) => ({ keys, kind: "move" }))), undefined);
  assert.equal(item_keys_of({ item: rows_of(MAX_KEY_ROWS + 1, (keys) => ({ keys, op: "next" })) }), undefined);
  assert.equal(keymap_modes_of({ popup: rows_of(MAX_KEY_ROWS + 1, (keys) => ({ keys, op: "close" })) }), undefined);
  assert.equal(caret_keys_of({ caret: rows_of(MAX_KEY_ROWS + 1, (keys) => ({ keys, op: "line_down" })) })?.caret?.length, MAX_KEY_ROWS + 1);
});

test("the Space toggle needs a hello that says both hint_links and rapid_toggle", () => {
  assert.equal(module_toggles_rapid(hello_of()), true);
  assert.equal(module_toggles_rapid(hello_of({ off: ["chrome-hints"] })), false);
  assert.equal(module_toggles_rapid(hello_of({ level: null })), false);
  assert.equal(module_toggles_rapid(undefined), false);
});

test("mode.start names a tab and one mode the module enters itself, and only the extension may send it", () => {
  const ask = (args: Record<string, unknown>) => validate_message({ v: V, id: "s1", kind: "mode.start", args, sent_at: 1 }, EXTENSION_TO_MODULE_KINDS).ok;
  for (const mode of ["caret", "visual", "visual_line", "insert", "ignore"]) assert.equal(ask({ tab_id: 3, mode }), true, mode);
  for (const mode of ["item", "item_visual", "normal", "", 3, undefined]) assert.equal(ask({ tab_id: 3, mode }), false, String(mode));
  assert.equal(ask({ mode: "caret" }), false, "no tab");
  assert.equal(ask({ tab_id: 3, mode: "caret", extra: 1 }), true, "an unknown field is ignored");
  assert.equal(validate_message({ v: V, id: "s2", kind: "mode.start", args: { tab_id: 3, mode: "caret" }, sent_at: 1 }, MODULE_TO_EXTENSION_KINDS).ok, false, "a page or the module cannot send it");
  assert.equal(EXTENSION_TO_MODULE_KINDS["mode.start"]!.reply, true);
  assert.equal(has_hello_feature(hello_of({ level: 16 }), "mode_start"), false);
  assert.equal(has_hello_feature(hello_of({ level: 17 }), "mode_start"), true);
  assert.equal(has_hello_feature(hello_of({ level: 17, off: ["commands"] }), "mode_start"), false);
});

test("page_hints.start_line names a tab and nothing else, and only the extension may send it", () => {
  const ask = (args: Record<string, unknown>) => validate_message({ v: V, id: "l1", kind: "page_hints.start_line", args, sent_at: 1 }, EXTENSION_TO_MODULE_KINDS);
  assert.ok(ask({ tab_id: 3 }).ok);
  for (const bad of [{}, { tab_id: "3" }, { tab_id: 1.5 }, { tab: 3 }]) assert.equal(ask(bad).ok, false, JSON.stringify(bad));
  assert.equal(validate_message({ v: V, id: "l2", kind: "page_hints.start_line", args: { tab_id: 3 }, sent_at: 1 }, MODULE_TO_EXTENSION_KINDS).ok, false, "the module cannot send it to the extension");
  assert.equal(EXTENSION_TO_MODULE_KINDS["page_hints.start_line"]!.reply, true);
});

test("the media mode table keeps its rows and pass keys, skips a row it does not know, and is refused whole when a row hides another or a pass key is a row's", () => {
  const rows = [{ keys: ["l"], action: "seek", value: "up" }, { keys: ["a", "p"], action: "play_pause" }, { keys: ["<Escape>"], action: "leave" }];
  assert.deepEqual(media_keys_of({ rows, pass: [";", ":"] }), { rows, pass: [";", ":"] });
  const paths = ["; M", "; y m", "z b c d e f g h"];
  assert.deepEqual(media_keys_of({ rows, pass: paths }), { rows, pass: paths }, "paths of one to eight keys");
  assert.deepEqual(media_keys_of({ rows: [...rows, { keys: ["i"], action: "future" }, { keys: ["Q"], action: "seek", value: "+30" }], pass: [] }), { rows, pass: [] }, "a newer action or a number value is skipped");
  for (const bad of [
    { rows: [{ keys: ["a"], action: "mute" }, { keys: ["a", "p"], action: "play_pause" }], pass: [] },
    { rows, pass: ["a"] },
    { rows, pass: ["l"] },
    { rows, pass: ["a q"] },
    { rows, pass: [";", "; M"] },
    { rows, pass: ["; y", "; y m"] },
    { rows, pass: ["z b c d e f g h i"] },
    { rows, pass: [";  m"] },
    { rows, pass: ["; "] },
    { rows: [{ keys: ["a", "b", "c"], action: "mute" }], pass: [] },
    { rows: [{ keys: ["x y"], action: "mute" }], pass: [] },
    { rows: Array.from({ length: 65 }, (_, index) => ({ keys: [`<A-${index}>`], action: "mute" })), pass: [] },
    { rows, pass: Array.from({ length: 17 }, (_, index) => `<C-${index}>`) },
    { rows },
    { pass: [] },
    "rows",
  ]) assert.equal(media_keys_of(bad), undefined, JSON.stringify(bad).slice(0, 80));
});

test("the media refusals are the media notices of the warning kind", () => {
  assert.deepEqual(MEDIA_REFUSAL_NOTICES, MODULE_NOTICE_IDS.filter((id) => id.startsWith("media_") && MODULE_NOTICES[id].kind === "warning"));
  assert.equal(refusal_text_of(notice_refusal("media_no_video")), "No video on this page");
  assert.equal(refusal_text_of("notice:nothing"), "notice:nothing", "an unknown id stays as it came");
  assert.equal(refusal_text_of("No mark a"), "No mark a");
});

test("page_history.go takes a signed whole number of steps that is not 0 and at most MAX_HISTORY_STEPS either way, and nothing else crosses", () => {
  const ask = (args: Record<string, unknown>) => validate_message({ v: V, id: "h1", kind: "page_history.go", args: { tab_id: 4, steps: 3, ...args } }, EXTENSION_TO_MODULE_KINDS);
  for (const steps of [1, -1, 3, -3, MAX_HISTORY_STEPS, -MAX_HISTORY_STEPS]) assert.ok(ask({ steps }).ok, String(steps));
  for (const steps of [0, -0, 1.5, MAX_HISTORY_STEPS + 1, -MAX_HISTORY_STEPS - 1, Infinity, -Infinity, NaN, "3", null, undefined]) assert.equal(ask({ steps }).ok, false, String(steps));
  for (const tab_id of [1.5, "4", null, undefined]) assert.equal(ask({ tab_id }).ok, false, String(tab_id));
  const checked = ask({ index: 0, url: "https://example.com/" });
  assert.ok(checked.ok);
  assert.deepEqual((checked.value as { args: unknown }).args, { tab_id: 4, steps: 3 });
});

test("zoom.apply takes a step of the list and a whole number of 1 to MAX_ZOOM_TIMES, and nothing else crosses", () => {
  const ask = (args: Record<string, unknown>) => validate_message({ v: V, id: "z1", kind: "zoom.apply", args: { tab_id: 4, step: "in", times: 1, ...args } }, EXTENSION_TO_MODULE_KINDS);
  for (const step of ZOOM_STEPS) assert.ok(ask({ step, times: MAX_ZOOM_TIMES }).ok, step);
  for (const step of ["PDFJS:ZoomIn", "In", "", 1, null, undefined, ["in"]]) assert.equal(ask({ step }).ok, false, JSON.stringify(step));
  for (const times of [0, -1, 1.5, MAX_ZOOM_TIMES + 1, Infinity, "1", null, undefined]) assert.equal(ask({ times }).ok, false, String(times));
  for (const tab_id of [1.5, "4", null, undefined]) assert.equal(ask({ tab_id }).ok, false, String(tab_id));
  const checked = ask({ level: 3, message: "PDFJS:Save" });
  assert.ok(checked.ok);
  assert.deepEqual((checked.value as { args: unknown }).args, { tab_id: 4, step: "in", times: 1 });
});

test("a module whose hello says which_key_root reads 16 names and 96 root rows, and any other 8 and 80, whatever its m and r", () => {
  assert.deepEqual(module_which_key_limits(undefined), { modes: 8, root_rows: 80 });
  assert.deepEqual(module_which_key_limits(hello_of()), { modes: 16, root_rows: 96 });
  assert.deepEqual(module_which_key_limits(hello_of({ off: ["whichkey"] })), { modes: 8, root_rows: 80 });
  assert.deepEqual(module_which_key_limits(checked_hello({ m: 16, r: 96 })), { modes: 8, root_rows: 80 }, "m and r are not read");
});

test("the root list holds 96 rows and every other panel 80", () => {
  const panel = (rows: number) => ({ title: ["keys"], rows: Array.from({ length: rows }, (_, index) => ({ keys: `k${index}`, command: "x" })) });
  const table = { delay_ms: 0, border: "square", panels: {} };
  assert.equal(which_key_table_of({ ...table, root: panel(96) })?.root?.rows.length, 96);
  assert.equal(which_key_table_of({ ...table, root: panel(97) }), undefined);
  assert.equal(which_key_table_of({ ...table, hint: panel(81) }), undefined);
});

test("tab_range.start takes the focused tab id of a drop only as a whole number, and still starts with no id", () => {
  const start = (args: Record<string, unknown>) => validate_message({ v: V, id: "m1", kind: "tab_range.start", args }, MODULE_TO_EXTENSION_KINDS);
  assert.equal(start({ keys: "M", focus_tab_id: 12 }).ok, true);
  assert.equal(start({ keys: "v" }).ok, true);
  for (const bad of ["12", 1.5, null, {}, [12], true]) assert.equal(start({ keys: "M", focus_tab_id: bad }).ok, false, JSON.stringify(bad));
  assert.deepEqual(start({ keys: "M", focus_tab_id: 12, later_arg: "x" }), { ok: true, value: { v: V, id: "m1", kind: "tab_range.start", args: { keys: "M", focus_tab_id: 12 } } });
});

test("ai_chat.ask takes a listed prompt and plain text of at most 8192 characters whose line breaks stay, and its size cap holds the longest such text", () => {
  const ask = (args: Record<string, unknown>) => validate_message({ v: V, id: "m1", kind: "ai_chat.ask", args }, EXTENSION_TO_MODULE_KINDS).ok;
  for (const prompt of CHAT_PROMPTS) assert.equal(ask({ prompt, text: "a\nb" }), true, prompt);
  assert.equal(MAX_CHAT_TEXT_CHARS, 8192);
  assert.equal(ask({ prompt: "explain", text: "x".repeat(MAX_CHAT_TEXT_CHARS) }), true);
  for (const text of ["", "x".repeat(MAX_CHAT_TEXT_CHARS + 1), "a\tb", "a\rb", "a\u0000b", "a\u200bb", 7]) assert.equal(ask({ prompt: "explain", text }), false, JSON.stringify(text).slice(0, 12));
  for (const prompt of ["", "custom", "Explain", undefined]) assert.equal(ask({ prompt, text: "x" }), false, String(prompt));
  // Four-byte characters and a line break on every second character are the largest message the kind allows.
  const widest = validate_message({ v: V, id: "m1", kind: "ai_chat.ask", args: { prompt: "summarize", text: "\u{1f600}".repeat(MAX_CHAT_TEXT_CHARS) } }, EXTENSION_TO_MODULE_KINDS);
  assert.equal(widest.ok, true, "a text of four-byte characters went over the size cap");
});

test("mode.caret takes an optional keep, and only a module of the caret_keep level says the feature", () => {
  assert.ok(check_module_args("mode.caret", {}).ok);
  assert.deepEqual(check_module_args("mode.caret", { keep: 1 }), { ok: true, value: { keep: 1 } });
  assert.equal(check_module_args("mode.caret", { keep: "selection" }).ok, false);
  assert.equal(has_hello_feature(hello_of({ level: 15 }), "caret_keep"), false);
  assert.equal(has_hello_feature(hello_of({ level: 16 }), "caret_keep"), true);
  assert.equal(has_hello_feature(hello_of({ level: 16, off: ["visual"] }), "caret_keep"), false);
});

test("an insert row may carry `keys`, 2 to 4 tokens of a sequence, and a one-token `keys` reads as `key`", () => {
  assert.deepEqual(insert_keys_of([{ keys: ["j", "k"], id: "mode.escape" }, { keys: ["<A-x>"], id: "help.whichkey" }, { key: "<Escape>", id: "mode.escape" }]), [{ keys: ["j", "k"], id: "mode.escape" }, { key: "<A-x>", id: "help.whichkey" }, { key: "<Escape>", id: "mode.escape" }]);
  assert.equal(insert_keys_of([{ keys: ["a", "b", "c", "d"], id: "mode.escape" }])?.length, 1);
  assert.deepEqual(insert_keys_of([{ keys: ["j", "k"], id: "register.paste" }]), [], "a paste row has no sequence form, and is skipped");
});

test("a bad sequence row drops the whole insert table: too long, an empty list, a bad token, both shapes, an equal path or one that begins another", () => {
  const good = { key: "<Escape>", id: "mode.escape" };
  for (const bad of [{ keys: ["a", "b", "c", "d", "e"], id: "mode.escape" }, { keys: [], id: "mode.escape" }, { keys: ["j", "a b"], id: "mode.escape" }, { keys: ["j", 5], id: "mode.escape" }, { keys: "jk", id: "mode.escape" }, { key: "j", keys: ["j", "k"], id: "mode.escape" }]) {
    assert.equal(insert_keys_of([good, bad]), undefined, JSON.stringify(bad));
  }
  assert.equal(insert_keys_of([{ keys: ["j", "k"], id: "mode.escape" }, { keys: ["j", "k"], id: "help.whichkey" }]), undefined, "an equal path");
  assert.equal(insert_keys_of([{ key: "j", id: "mode.escape" }, { keys: ["j", "k"], id: "mode.escape" }]), undefined, "j begins jk");
  assert.equal(insert_keys_of([{ keys: ["j", "k", "l"], id: "mode.escape" }, { keys: ["j", "k"], id: "mode.escape" }]), undefined, "jk begins jkl");
});

test("insert_timeout_ms is a whole number of milliseconds up to the timeoutlen cap, and absent when timeout is off or the number is bad", () => {
  const base = { v: V, enabled: true, keys: [], tabs: {} };
  const read = (patch: Record<string, unknown>) => {
    const checked = validate_module_state({ ...base, ...patch });
    return checked.ok ? checked.value.insert_timeout_ms : "refused";
  };
  assert.equal(read({ insert_timeout_ms: 1000 }), 1000);
  assert.equal(read({ insert_timeout_ms: 0 }), 0);
  assert.equal(read({}), undefined, "timeout off leaves the field out");
  for (const bad of [-1, 10001, 1.5, "1000", null]) assert.equal(read({ insert_timeout_ms: bad }), undefined, String(bad));
});

test("only a module of level 19 with its commands part says insert_seq", () => {
  assert.equal(has_hello_feature(hello_of({ level: 18 }), "insert_seq"), false);
  assert.equal(has_hello_feature(hello_of({ level: 19 }), "insert_seq"), true);
  assert.equal(has_hello_feature(hello_of({ level: 19, off: ["commands"] }), "insert_seq"), false);
});

test("cmdline_panel.take_keys names its panel by key alone, and its answer is a capped list of key tokens or none at all", () => {
  const ask = (args: Record<string, unknown>) => validate_message({ v: V, id: "m1", kind: LINE_KEYS_TAKE_KIND, args }, EXTENSION_TO_MODULE_KINDS).ok;
  assert.equal(ask({ panel: "0f8fad5b-d9cb-469f-a165-70867728950e" }), true);
  for (const panel of [undefined, "", 7, "cmdline.html"]) assert.equal(ask({ panel }), false, String(panel));
  assert.deepEqual(line_keys_of("a <Enter> <C-w> \u00e9"), ["a", "<Enter>", "<C-w>", "\u00e9"]);
  for (const bad of [undefined, "", "a  b", " a", "a\u0007 b", "a\u202e", `<${"x".repeat(30)}>`, "a\nb"]) assert.deepEqual(line_keys_of(bad), [], JSON.stringify(bad));
  const full = Array.from({ length: MAX_LINE_KEYS }, () => "<CS-ArrowRight>");
  assert.equal(line_keys_of(full.join(" ")).length, MAX_LINE_KEYS);
  assert.deepEqual(line_keys_of([...full, "a"].join(" ")), []);
  assert.ok(reply_fits({ v: V, reply_to: "m1", ok: true, value: full.join(" ") }, EXTENSION_TO_MODULE_KINDS[LINE_KEYS_TAKE_KIND]!), "a full hold fits its answer");
});

test("cmdline_panel.open takes an optional place, and the hello feature that gates it starts at level 20", () => {
  const ask = (args: Record<string, unknown>) => validate_message({ v: V, id: "m1", kind: "cmdline_panel.open", args }, EXTENSION_TO_MODULE_KINDS);
  assert.deepEqual(ask({ tab_id: 7 }), { ok: true, value: { v: V, id: "m1", kind: "cmdline_panel.open", args: { tab_id: 7 } } });
  assert.deepEqual(ask({ tab_id: 7, strip: 1, place: "center" }), { ok: true, value: { v: V, id: "m1", kind: "cmdline_panel.open", args: { tab_id: 7, strip: 1, place: "center" } } });
  assert.equal(ask({ tab_id: 7, place: 3 }).ok, false);
  assert.equal(has_hello_feature(hello_of({ level: 19 }), "cmdline_place"), false);
  assert.equal(has_hello_feature(hello_of({ level: 20 }), "cmdline_place"), true);
  assert.equal(has_hello_feature(hello_of({ level: 20, off: ["devtools"] }), "cmdline_place"), true, "a failed DevTools part leaves the place on");
});
