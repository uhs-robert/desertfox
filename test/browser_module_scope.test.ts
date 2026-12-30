import assert from "node:assert/strict";
import { test } from "node:test";
import "../src/background/command_modules.ts";
import { compile_config } from "../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../src/background/default_site_rows.ts";
import { site_rules_view } from "../src/shared/site/site_rules_view.ts";
import { page_keymap_of } from "../src/shared/site/page_keymap_resolve.ts";
import { site_columns_for } from "../src/shared/site/site_columns.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION, check_module_args, MAX_ADDRESS_TREES, MAX_COUNT, MAX_SEQUENCE_KEYS, MAX_TREE_BYTES, MODULE_TO_EXTENSION_KINDS, validate_message, validate_module_state, validate_scope_tree } from "../src/shared/browser_module_protocol.ts";
import type { ScopeNode, ScopeTree } from "../src/shared/browser_module_protocol.ts";
import { MODE_ENTRIES, START_MODE_ENTRIES } from "../src/shared/browser_module_mode_entries.ts";
import { START_MODES } from "../src/shared/browser_module_protocol.ts";
import { address_entry_of, address_trees_of_keymap, counted_steps, HINT_LINE_WORD, hint_features_of, keymap_for_page, line_text_of, locked_page_command_ids, matcher_keymap_of, native_allowed_by, native_leaf_of, page_hint_action_of, page_hint_choice_of, resolve_run, runs_on_locked_pages, scope_tree_of } from "../src/shared/browser_module_scope.ts";
import type { ModulePart } from "../src/shared/browser_module_levels.ts";
import { MODULE_FEATURES } from "../src/shared/browser_module_levels.ts";
import { has_hello_feature } from "../src/shared/browser_module_protocol.ts";
import type { HintFeatures, MatcherLeaf } from "../src/shared/browser_module_scope.ts";
import { empty_config } from "../src/shared/config/config_load.ts";
import type { KeymapConfig } from "../src/shared/keymap.ts";
import { DEFAULT_KEYMAP } from "../src/shared/keys/default_keymap.ts";
import { create_matcher } from "../src/shared/keys/matcher.ts";
import type { CompiledKeymap, TreeLeaf } from "../src/shared/prefix_tree.ts";
import { registry } from "../src/shared/registry/builtin.ts";
import { check_args } from "../src/shared/registry/check_args.ts";

const allowed = locked_page_command_ids(registry.list());
const real_check = (id: string, args: Record<string, unknown> | undefined) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};
const compiled = (keymap: KeymapConfig = {}): CompiledKeymap => compile_config({ config: { ...empty_config(), keymap }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;
const DEFAULT_TREE = scope_tree_of(compiled(), allowed, real_check);
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

const node_at = (tree: ScopeTree, keys: string[]): ScopeNode | undefined => {
  let node: ScopeNode | undefined = tree;
  for (const key of keys) node = typeof node === "object" && "children" in node ? node.children[key] : undefined;
  return node;
};

test("the locked-page set: background commands that need no page, minus the deny list", () => {
  // A new background command shows here in review. A command that needs a page must stay out.
  assert.deepEqual([...allowed].sort(), [
    "ai_chat.ask", "bookmark.add", "bookmark.edit_url", "bookmark.move", "bookmark.open", "bookmark.open_folder", "bookmark.remove", "bookmark.rename",
    "browser.close_all", "browser.focus_page", "browser.open_firefox_page", "browser_module.install", "browser_module.update", "command.repeat", "config.reload", "copy.page", "copy.page_links", "copy.tabs", "debug.perf", "debug.restart", "engine.show",
    "find.page", "find.page_next", "find.page_prev", "find.page_text", "find.strip", "help.issue", "help.key", "help.open", "hint.browser", "history.delete", "history.open", "macro.play", "macro.record", "macro.stop", "mark.clear", "mark.delete", "mark.list",
    "native.install", "native.update", "open.anything", "open.clipboard", "open.search", "open.tabs_list", "open.url",
    "page.back", "page.forward", "page.home", "page.print", "page.reader", "page.reload", "page.save_pdf", "page.screenshot",
    "pane.close_both", "pane.close_other", "pane.equalize", "pane.focus", "pane.focus_side", "pane.move", "pane.resize", "pane.split", "pane.unsplit", "permissions.grant",
    "quickmark.add", "quickmark.delete", "quickmark.list", "quickmark.open", "register.list",
    "session.delete", "session.open", "session.rename", "session.save", "settings.set", "settings.toggle", "settings.unset", "sidebar_panel.close", "sidebar_panel.toggle",
    "tab.act", "tab.alternate", "tab.alternate_any_window", "tab.attach", "tab.close", "tab.detach", "tab.duplicate", "tab.goto", "tab.goto_audible", "tab.load", "tab.move", "tab.mute", "tab.next", "tab.pin", "tab.prev", "tab.redo_close", "tab.reopen_in_container", "tab.split_other", "tab.split_swap", "tab.switch", "tab.undo_close", "tab.unload", "tab.visual",
    "tabgroup.add", "tabgroup.close", "tabgroup.close_others", "tabgroup.collapse", "tabgroup.color", "tabgroup.expand", "tabgroup.name", "tabgroup.next", "tabgroup.prev", "tabgroup.remove", "tabgroup.toggle", "tabgroup.workspace",
    "url.increment", "url.parent", "url.root", "window.close", "window.close_others", "window.new", "window.undo_close", "workspace.close", "workspace.close_others", "workspace.last", "workspace.move", "workspace.new", "workspace.number", "workspace.open", "workspace.rename", "workspace.shift", "workspace.slot", "workspace.switch", "zoom.by", "zoom.set",
  ]);
  for (const id of ["media.act", "frame.exit", "mode.insert", "hint.run", "scroll.lines", "page.stop", "sidebar.down", "sidebar.leave", "popup.move", "popup.close", "devtools.move", "devtools.hints"]) assert.equal(allowed.has(id), false, id);
  assert.equal(runs_on_locked_pages({ id: "x.y", runs_in: "background", needs: ["content"] }), false);
});

test("the default tree keeps the background keys and leaves the page's keys to the page", () => {
  for (const keys of [["H"], ["L"], ["x", "x"], ["u"], ["g", "t"], ["<", "<"], ["r", "r"], ["W", "n"], ["z", "i"], ["o"], ["T"], ["W", "w"]]) assert.equal(node_at(DEFAULT_TREE, keys), "forward", keys.join(""));
  // The module's own commands run natively, sequences too.
  assert.deepEqual(node_at(DEFAULT_TREE, ["J"]), { native: "tab.next", args: {}, count_rule: "repeat" });
  assert.deepEqual(node_at(DEFAULT_TREE, ["g", "g"]), { native: "scroll.to", args: { percent: 0, axis: "y" } });
  assert.deepEqual(node_at(DEFAULT_TREE, ["<C-d>"]), { native: "scroll.pages", args: { fraction: 0.5, count: 1 }, count_rule: { param: "count" } });
  // A capture key keeps its any-key child.
  assert.equal(node_at(DEFAULT_TREE, ["@", ""]), "forward");
  // The record key takes a register name, as `@` does. While a macro records it stops it instead (see macro_stop_key.test.ts).
  assert.equal(node_at(DEFAULT_TREE, ["q", ""]), "forward");
  // The mode keys run in the module: insert, ignore, and pass-next. A dropped ignore spelling is no leaf, so <S-Insert> stays plain paste. A mode that needs the page code stays out.
  assert.deepEqual(node_at(DEFAULT_TREE, ["i"]), { native: "mode.insert", args: {} });
  assert.deepEqual(node_at(DEFAULT_TREE, ["<S-Escape>"]), { native: "mode.set", args: { mode: "ignore" } });
  for (const keys of [["<S-Insert>"], ["<AC-Escape>"], ["<AC-`>"], [",", "i"]]) assert.equal(node_at(DEFAULT_TREE, keys), undefined, keys.join(""));
  assert.deepEqual(node_at(DEFAULT_TREE, ["<C-v>"]), { native: "mode.pass_next", args: {} });
  assert.deepEqual(node_at(DEFAULT_TREE, ["v"]), { native: "mode.caret", args: { keep: 1 } });
  // Hints and the page's own Escape need DesertFox's page code.
  for (const keys of [["f"], [";", "l"], ["<Esc>"], ["<Escape>"]]) assert.equal(node_at(DEFAULT_TREE, keys), undefined, keys.join(""));
  // The bare command line key stays, so the background opens the line as a panel. A line with typed text stays only when its command runs with no page (`tM`) or through the module (`sh`, `A`), not for `;;`.
  assert.equal(node_at(DEFAULT_TREE, [":"]), "forward");
  assert.equal(node_at(DEFAULT_TREE, ["t", "M"]), "forward");
  assert.equal(node_at(DEFAULT_TREE, ["s", "h"]), "forward");
  assert.equal(node_at(DEFAULT_TREE, ["A"]), "forward");
  assert.equal(node_at(DEFAULT_TREE, [";", ";"]), undefined);
  assert.ok(validate_scope_tree(DEFAULT_TREE).ok);
});

// The module drops a leaf or a path it does not run, so a leaf the extension builds wrong only vanishes there. This test fails on such a leaf: the checked tree must equal the sent one.
test("the checked value of the default tree equals the default tree, with and without the mode keys, while recording and in a site rule's tree", () => {
  const strict = (tree: ScopeTree, name: string) => assert.deepEqual(validate_scope_tree(tree), { ok: true, value: tree }, name);
  strict(DEFAULT_TREE, "the default tree");
  strict(scope_tree_of(compiled(), allowed, real_check, native_allowed_by(false)), "without the mode keys");
  strict({ ...DEFAULT_TREE, records_keys: true, records_private_keys: true }, "while recording");
  const about_rule = compile_config({ config: { ...empty_config(), settings: { site_rules: [{ site: "about:preferences*", bind: { Q: { id: "page.reload" }, T: { id: "tab.next" } }, pass: "H" }] } as never }, default_keymap: DEFAULT_KEYMAP, default_site_rows: [], get_command: (id) => registry.get(id), enum_sources: {} }).compiled;
  const site_trees = [...address_trees_of_keymap(about_rule, allowed, real_check), ...address_trees_of_keymap(about_rule, allowed, real_check, native_allowed_by(false), true)];
  assert.ok(site_trees.length > 0, "an about: site rule gives a tree");
  for (const entry of site_trees) strict(entry.tree, entry.sites.join(" "));
});

test("the page keys run in the module's frame script, with the count in `steps` where the key takes one", () => {
  const stepped = (native: string, direction: string) => ({ native, args: { direction, steps: 1 }, count_rule: { param: "steps" } });
  assert.deepEqual(node_at(DEFAULT_TREE, ["]", "i"]), stepped("page.focus_field", "next"));
  assert.deepEqual(node_at(DEFAULT_TREE, ["[", "i"]), stepped("page.focus_field", "prev"));
  assert.deepEqual(node_at(DEFAULT_TREE, ["]", "l"]), stepped("page.focus_link", "next"));
  assert.deepEqual(node_at(DEFAULT_TREE, ["[", "l"]), stepped("page.focus_link", "prev"));
  for (const [keys, direction] of [[["]", "h"], "next"], [["[", "h"], "prev"], [["}"], "next_block"], [["{"], "prev_block"], [["]", "H"], "last"], [["[", "H"], "first"]] as const) assert.deepEqual(node_at(DEFAULT_TREE, [...keys]), stepped("page.heading", direction), keys.join(""));
  for (const [key, position] of [["t", "top"], ["z", "center"], ["b", "bottom"]]) assert.deepEqual(node_at(DEFAULT_TREE, ["z", key!]), { native: "scroll.align", args: { position } }, `z${key}`);
  for (const keys of [["g", "i"], [";", "f", "e"]]) assert.deepEqual(node_at(DEFAULT_TREE, keys), { native: "page.focus_input", args: {} }, keys.join(""));
  assert.deepEqual(node_at(DEFAULT_TREE, [",", "b"]), { native: "page.blur", args: {} });
  // gF and ;fF hand the focus back from a frame, as the module's own command.
  for (const keys of [["g", "F"], [";", "f", "F"]]) assert.deepEqual(node_at(DEFAULT_TREE, keys), { native: "frame.exit", args: {} }, keys.join(" "));
});

test("]] and [[ run in the module in place only: a leaf that opens a tab stays the page code's", () => {
  const follow = (direction: string) => ({ native: "page.follow", args: { direction, steps: 1 }, count_rule: { param: "steps" } });
  assert.deepEqual(node_at(DEFAULT_TREE, ["]", "]"]), follow("next"));
  assert.deepEqual(node_at(DEFAULT_TREE, ["[", "["]), follow("prev"));
  const bound = scope_tree_of(compiled({ normal: { Q: { id: "page.follow", args: { direction: "next", where: "tab" } }, W: { id: "page.follow", args: { direction: "next", where: "here", steps: 4 } } } }), allowed, real_check);
  assert.equal(node_at(bound, ["Q"]), undefined);
  assert.deepEqual(node_at(bound, ["W"]), { ...follow("next"), args: { direction: "next", steps: 4 } });
  assert.equal(check_module_args("page.follow", { direction: "last", steps: 1 }).ok, false);
  assert.equal(check_module_args("page.follow", { direction: "next", steps: 1.5 }).ok, false);
});

test("the media keys run in the module, and a number value stays the page's", () => {
  const at = (keys: string[]) => JSON.parse(JSON.stringify(node_at(DEFAULT_TREE, keys)));
  const media = (action: string, value?: string, times?: number) => ({ native: "media.act", args: { action, ...(value !== undefined && { value }), ...(times !== undefined && { times }) }, count_rule: { param: "times" } });
  assert.deepEqual(at(["a", "p"]), media("play_pause"));
  assert.deepEqual(at(["a", ">"]), media("speed", "up", 1));
  assert.deepEqual(at(["a", "j"]), media("volume", "down", 1));
  assert.deepEqual(at(["a", "="]), media("speed", "reset"));
  assert.deepEqual(at(["a", "h"]), media("seek", "down", 1));
  assert.deepEqual(at(["a", "P"]), media("pip"));
  assert.deepEqual(at(["a", "m"]), media("mute"));
  assert.deepEqual(at(["a", "r"]), media("loop"));
  // A percent seek has no default count. The leaf keeps none, and the module fills the typed count (`50a%`) through the count rule, as the web page does.
  assert.deepEqual(at(["a", "%"]), media("seek", "percent"));
  assert.deepEqual(at(["a", "F"]), media("fullscreen"));
  assert.deepEqual(at(["]", "v"]), media("skip", "next"));
  // `aa` starts the module's media mode. The background keeps it, and the mode's actions, from a module that does not say `hint_media_mode`. media.act never goes to the extension from a locked page.
  assert.deepEqual(at(["a", "a"]), media("enter"));
  const numbered = scope_tree_of(compiled({ normal: { Q: { id: "media.act", args: { action: "seek", value: "+30" } }, W: { id: "media.act", args: { action: "mute" } }, E: { id: "media.act", args: { action: "info" } } } }), allowed, real_check);
  assert.equal(node_at(numbered, ["Q"]), undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(node_at(numbered, ["W"]))), media("mute"));
  assert.deepEqual(JSON.parse(JSON.stringify(node_at(numbered, ["E"]))), media("info"), "the background keeps info from a module without media_info");
});

test("the marks and the jump list run in the module: a capture leaf takes the typed key, and the rest take a count in `steps`", () => {
  assert.deepEqual(node_at(DEFAULT_TREE, ["m", ""]), { native: "mark.add", args: {}, capture: "key" });
  assert.deepEqual(node_at(DEFAULT_TREE, ["'", ""]), { native: "mark.jump", args: {}, capture: "key" });
  assert.deepEqual(node_at(DEFAULT_TREE, ["`", ""]), { native: "mark.jump", args: {}, capture: "key" });
  const stepped = (native: string, direction: string) => ({ native, args: { direction, steps: 1 }, count_rule: { param: "steps" } });
  assert.deepEqual(node_at(DEFAULT_TREE, ["]", "'"]), stepped("mark.step", "next"));
  assert.deepEqual(node_at(DEFAULT_TREE, ["[", "'"]), stepped("mark.step", "prev"));
  for (const keys of [["<C-o>"], ["[", "j"]]) assert.deepEqual(node_at(DEFAULT_TREE, keys), stepped("page.jump", "older"), keys.join(""));
  for (const keys of [["<C-i>"], ["]", "j"]]) assert.deepEqual(node_at(DEFAULT_TREE, keys), stepped("page.jump", "newer"), keys.join(""));
  assert.ok(validate_scope_tree(DEFAULT_TREE).ok);
});

test("a capture leaf runs only for a native that takes a typed key, under the capture token, naming that arg, and any other is dropped alone", () => {
  const leaf = { native: "mark.add", args: {}, capture: "key" };
  assert.ok(validate_scope_tree({ children: { m: { children: { "": leaf } } } }).ok);
  assert.ok(validate_scope_tree({ children: { m: { children: { a: { native: "mark.add", args: { key: "a" } } } } } }).ok, "a fixed key needs no capture");
  const dropped = [
    { children: { m: { children: { "": { ...leaf, capture: "direction" } } } } },
    { children: { m: { children: { "": { native: "mark.step", args: { direction: "next", steps: 1 }, capture: "direction" } } } } },
    { children: { m: { children: { x: leaf } } } },
    { children: { m: { children: { "": { ...leaf, native: "tab.next", args: {} } } } } },
    { children: { m: { children: { "": { ...leaf, args: { key: "ab" } } } } } },
    { children: { m: { children: { a: { native: "mark.add", args: {} } } } } },
  ];
  for (const tree of dropped) assert.deepEqual(validate_scope_tree({ ...tree, children: { ...tree.children, J: "forward" } }), { ok: true, value: { children: { J: "forward" } } }, JSON.stringify(tree));
});

test("a branch that only dropped leaves filled goes too, so its prefix key stays the page's, and a branch sent empty stays", () => {
  const bad = { native: "scroll.lines", args: { count: "x" } };
  const tree = { children: { g: { children: { x: bad, y: { children: { z: { native: "later.command", args: {} } } } } }, h: { children: { x: bad, j: { native: "tab.next", args: {} } } }, e: { children: {} } } };
  assert.deepEqual(validate_scope_tree(tree), { ok: true, value: { children: { h: { children: { j: { native: "tab.next", args: {} } } }, e: { children: {} } } } });
});

test("a module that does not know the page keys skips their leaves and keeps the rest of the tree", () => {
  // The older module's validator knows no page.heading: its table lacks the id, as the unknown id here does.
  const tree = { children: { J: { native: "tab.next", args: {} }, "]": { children: { h: { native: "page.heading_from_the_future", args: { direction: "next", steps: 1 } } } } } };
  const checked = validate_scope_tree(tree);
  assert.ok(checked.ok, "one unknown native does not refuse the tree");
  assert.deepEqual(checked.ok && node_at(checked.value, ["J"]), { native: "tab.next", args: {} });
  assert.equal(checked.ok && node_at(checked.value, ["]", "h"]), undefined);
});

test("the page keys take only the values of their arg kinds", () => {
  assert.equal(check_module_args("page.heading", { direction: "next_block", steps: 3 }).ok, true);
  assert.equal(check_module_args("page.heading", { direction: "sideways", steps: 1 }).ok, false);
  assert.equal(check_module_args("page.focus_field", { direction: "last", steps: 1 }).ok, false, "the control keys step next or prev only");
  assert.equal(check_module_args("page.focus_link", { direction: "prev", steps: 1.5 }).ok, false);
  assert.equal(check_module_args("scroll.align", { position: "middle" }).ok, false);
  assert.equal(check_module_args("scroll.align", { position: "bottom" }).ok, true);
});

test("the page yanks run on a locked page as their background variant, with their args and register", () => {
  for (const keys of [["y", "y"], ["y", "c"], ["y", "m"], ["y", "o"], ["y", "s"], ["y", "t"], ["y", "L"], ["y", "l"]]) assert.equal(node_at(DEFAULT_TREE, keys), "forward", keys.join(""));
  // The link yanks ask the module for the page's links, with the scope and format of the key.
  const links = resolve_run(compiled(), "y l", 0, allowed);
  assert.ok(links.ok);
  assert.deepEqual(counted_steps(links.leaf.steps, undefined).map(({ id, args }) => ({ id, ...args })), [{ id: "copy.page_links", scope: "viewport", format: "markdown", register: "" }]);
  const resolved = resolve_run(compiled(), "y m", 0, allowed);
  assert.ok(resolved.ok);
  assert.deepEqual(counted_steps(resolved.leaf.steps, undefined).map(({ id, args }) => ({ id, format: args?.["format"] })), [{ id: "copy.page", format: "markdown" }]);
  const bound = resolve_run(compiled({ normal: { e: { id: "copy.url", args: { format: "title", register: "a" } } } } as KeymapConfig), "e", 0, allowed);
  assert.ok(bound.ok);
  assert.deepEqual(counted_steps(bound.leaf.steps, undefined).map(({ id, args }) => ({ id, ...args })), [{ id: "copy.page", format: "title", register: "a" }]);
});

test("the find keys run on a locked page as their background variants, and only / and ? hold the keys for the line", () => {
  for (const keys of ["/", "?", "*", "#", "n", "N"]) assert.equal(node_at(DEFAULT_TREE, [keys]), "forward", keys);
  for (const keys of ["/", "?"]) assert.ok(DEFAULT_TREE.line_keys?.includes(keys), keys);
  for (const keys of ["*", "#", "n", "N"]) assert.equal(DEFAULT_TREE.line_keys?.includes(keys), false, keys);
  // A private window leaves the two line keys to Firefox's quick find.
  assert.deepEqual(DEFAULT_TREE.find_keys, ["<C-f>", "/", "?"]);
  assert.deepEqual(validate_scope_tree({ children: {}, find_keys: ["a  b", "/"] }), { ok: true, value: { children: {}, find_keys: ["/"] } }, "a bad path is dropped alone");
  const variants = (keys: string) => {
    const resolved = resolve_run(compiled(), keys, 0, allowed);
    assert.ok(resolved.ok, keys);
    return counted_steps(resolved.leaf.steps, undefined).map(({ id, args }) => ({ id, ...args }));
  };
  assert.deepEqual(variants("/"), [{ id: "find.page", direction: "forward", source: "typed" }]);
  assert.deepEqual(variants("#"), [{ id: "find.page", direction: "backward", source: "word" }]);
  assert.deepEqual(variants("n"), [{ id: "find.page_next" }]);
  assert.deepEqual(variants("N"), [{ id: "find.page_prev" }]);
});

test("the tree names the hint keys of the user's keymap, which the module claims where hints cannot run now", () => {
  for (const keys of ["f", "F", "; l", "W h"]) assert.ok(DEFAULT_TREE.hint_keys?.includes(keys), keys);
  // `;C` hints Firefox itself in the module, and `;;` only opens the line with text.
  for (const keys of ["; C", "; ;", "x x"]) assert.equal(DEFAULT_TREE.hint_keys?.includes(keys), false, keys);
  const rebound = scope_tree_of(compiled({ normal: { f: null, e: { id: "hint.run", args: { action: "here" } } } } as KeymapConfig), allowed, real_check);
  assert.ok(rebound.hint_keys?.includes("e"), "a remapped hint key");
  assert.equal(rebound.hint_keys?.includes("f"), false, "an unbound default");
  for (const junk of ["", "a  b", 3]) assert.deepEqual(validate_scope_tree({ children: {}, hint_keys: [junk, "f"] }), { ok: true, value: { children: {}, hint_keys: ["f"] } }, JSON.stringify(junk));
  const refused = resolve_run(compiled(), "f", 0, allowed);
  assert.deepEqual(refused, { ok: false, problem: "f needs a page DesertFox runs on", shown: true, hint: true });
  assert.equal((resolve_run(compiled(), "i", 0, allowed) as { hint?: true }).hint, undefined, "a key that needs a page but starts no hints");
});

test("the tree names the forward keys that open the line, so the module holds the keys after them", () => {
  // `:` opens the line, and `o`, `T` and `Ww` prompt for a value. The keys that run at once do not.
  for (const keys of [":", "o", "T", "W w", "t M", "s h"]) assert.ok(DEFAULT_TREE.line_keys?.includes(keys), keys);
  for (const keys of ["u", "x x", "g t"]) assert.equal(DEFAULT_TREE.line_keys?.includes(keys), false, keys);
  assert.equal(DEFAULT_TREE.line_keys?.some((keys) => keys.split(" ").includes("")), false, "a path through the capture key");
  for (const junk of ["", "a  b", 3, "a b c d e f g h i"]) assert.deepEqual(validate_scope_tree({ children: {}, line_keys: [junk, ":"] }), { ok: true, value: { children: {}, line_keys: [":"] } }, JSON.stringify(junk));
  for (const name of ["line_keys", "hint_keys", "find_keys"]) assert.equal(validate_scope_tree({ children: {}, [name]: ":" }).ok, false, `${name} that is not a list fails the tree`);
  // A module that predates the field reads the tree by `children` alone.
  assert.equal(validate_scope_tree({ children: {} }).ok, true);
});

test("the default tree is under 12 KB and a large keymap's stays under the cap", () => {
  const size = bytes(DEFAULT_TREE);
  assert.ok(size > 2000 && size < 12000, `default tree ${size} bytes`);
  // 400 more three-key sequences, far more than a large user keymap binds.
  const letters = "abcdefghijklmnopqrst";
  const extra: KeymapConfig["normal"] = {};
  for (const first of letters) for (const second of letters) extra[`<A-${first}>${second}x`] = { id: "tab.close" };
  const large = scope_tree_of(compiled({ normal: extra }), allowed, real_check);
  const large_size = bytes(large);
  assert.ok(large_size > 15000 && large_size < MAX_TREE_BYTES, `large tree ${large_size} bytes`);
  assert.ok(validate_scope_tree(large).ok);
});

test("a remapped key follows, and an unbound key leaves the tree", () => {
  const remapped = scope_tree_of(compiled({ normal: { J: { id: "tab.close" }, H: null } }), allowed, real_check);
  assert.equal(node_at(remapped, ["J"]), "forward");
  assert.equal(node_at(remapped, ["H"]), undefined);
  // A key bound to a page command leaves too.
  const to_page = scope_tree_of(compiled({ normal: { u: { id: "hint.run" } } }), allowed, real_check);
  assert.equal(node_at(to_page, ["u"]), undefined);
  // The key test's remap case binds a key to a page-only command (`hint.run`) to keep it out of the tree. It must compile into the normal keymap (a command of another mode is skipped with a warning) and stay out of the locked tree, so a later native port fails here first.
  assert.equal(allowed.has("hint.run"), false);
  const to_unlocked_key = compile_config({ config: { ...empty_config(), keymap: { normal: { xx: { id: "hint.run" } } } as KeymapConfig }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} });
  assert.deepEqual(to_unlocked_key.warnings, []);
  assert.equal(node_at(scope_tree_of(to_unlocked_key.compiled, allowed, real_check), ["x", "x"]), undefined);
  const in_normal = to_unlocked_key.compiled.modes.normal;
  const bound = in_normal?.kind === "branch" ? in_normal.children.x : undefined;
  assert.equal(bound?.kind === "branch" && bound.children.x?.kind, "leaf");
  assert.deepEqual(scope_tree_of(undefined, allowed, real_check), { children: {}, register_keys: true });
  assert.deepEqual(scope_tree_of({ ...compiled(), format_version: 1 as never }, allowed, real_check), { children: {}, register_keys: true });
});

test("a guarded leaf, a step of another mode and a multi-step leaf with a page step stay out", () => {
  const step = (id: string, runs_in: "background" | "content") => ({ invocation: { id }, runs_in, count_rule: "ignore" as const });
  const tree = (leaf: TreeLeaf) => scope_tree_of({ ...compiled(), modes: { normal: { kind: "branch", children: { a: leaf } } } }, allowed, real_check);
  assert.equal(node_at(tree({ kind: "leaf", steps: [step("tab.close", "background")], when_focus: "input" }), ["a"]), undefined);
  assert.equal(node_at(tree({ kind: "leaf", steps: [step("tab.close", "background"), step("hint.run", "content")] }), ["a"]), undefined);
  assert.equal(node_at(tree({ kind: "leaf", steps: [{ ...step("tab.close", "background"), leave: true }] }), ["a"]), undefined);
  assert.equal(node_at(tree({ kind: "leaf", steps: [step("tab.close", "background"), step("page.back", "background")] }), ["a"]), "forward");
});

test("the module's matcher walks the tree: sequences, counts and the any-key child", () => {
  const matcher = create_matcher(matcher_keymap_of(DEFAULT_TREE));
  const scope_of = (result: ReturnType<typeof matcher.feed>) => (result.kind_ === "match" ? (result.leaf as MatcherLeaf).scope : undefined);
  assert.equal(matcher.feed("normal", "g").kind_, "pending");
  assert.deepEqual(scope_of(matcher.feed("normal", "g")), { native: "scroll.to", args: { percent: 0, axis: "y" } });
  matcher.feed("normal", "5");
  const counted = matcher.feed("normal", "x");
  assert.equal(counted.kind_, "pending");
  const closed = matcher.feed("normal", "x");
  assert.equal(scope_of(closed), "forward");
  assert.equal(closed.kind_ === "match" && closed.count, 5);
  matcher.feed("normal", "@");
  assert.equal(scope_of(matcher.feed("normal", "a")), "forward");
  assert.equal(matcher.feed("normal", "f").kind_, "no_match");
});

test("the tree check refuses junk, depth, size and a native leaf that names no command", () => {
  for (const junk of [undefined, null, 3, "forward", [], { children: [] }, { children: { a: "run" } }, { children: { "a b": "forward" } }, { children: { a: { native: 3, args: {} } } }, { children: { a: { native: ["tab.next"], args: {} } } }]) {
    assert.equal(validate_scope_tree(junk).ok, false, JSON.stringify(junk));
  }
  let deep: ScopeTree = { children: { a: "forward" } };
  for (let depth = 0; depth < MAX_SEQUENCE_KEYS; depth++) deep = { children: { a: deep } };
  assert.equal(validate_scope_tree(deep).ok, false);
  const wide: ScopeTree = { children: Object.fromEntries(Array.from({ length: 3000 }, (_, index) => [`<F${index}>`, "forward" as const])) };
  assert.equal(validate_scope_tree(wide).ok, false);
  // The state carries a good tree and fails with a bad one. An older state without one still passes.
  const state = { v: 1, enabled: true, keys: [], tabs: {} };
  const carried = validate_module_state({ ...state, tree: DEFAULT_TREE });
  assert.deepEqual(carried.ok && carried.value.tree, DEFAULT_TREE);
  assert.equal(validate_module_state({ ...state, tree: { children: { a: 1 } } }).ok, false);
  assert.ok(validate_module_state(state).ok);
});

test("a native leaf of a command the module does not know is dropped and the rest of the tree stays, so an older module keeps its other keys", () => {
  const tree = { children: { a: "forward", b: { native: "tab.close", args: {} }, "<A-?>": { native: "help.whichkey", args: {} }, g: { children: { c: { native: "tab.next", args: {} }, d: { native: "later.command", args: {} } } } }, line_keys: ["a"] };
  const checked = validate_scope_tree(tree);
  assert.deepEqual(checked.ok && checked.value, { children: { a: "forward", "<A-?>": { native: "help.whichkey", args: {} }, g: { children: { c: { native: "tab.next", args: {} } } } }, line_keys: ["a"] });
  for (const bad of [{ native: "tab.next", args: { extra: 1 }, count_rule: { param: "evil" } }, { native: "tab.next", args: {}, count_rule: "twice" }, { native: "scroll.lines", args: { count: "x" } }, { native: "scroll.lines", args: [] }, { native: "scroll.lines" }]) {
    assert.deepEqual(validate_scope_tree({ children: { a: "forward", b: bad } }), { ok: true, value: { children: { a: "forward" } } }, `${JSON.stringify(bad)} drops its leaf alone`);
  }
  const state = validate_module_state({ v: 1, enabled: true, keys: [], tabs: {}, tree });
  assert.ok(state.ok && state.value.tree?.children.b === undefined);
});

test("a run request's keys are matched again against the full tree", () => {
  const keymap = compiled();
  const ran = (keys: string, count = 0) => resolve_run(keymap, keys, count, allowed);
  const xx = ran("x x");
  assert.ok(xx.ok && xx.leaf.steps[0]!.invocation.id === "tab.close" && xx.count === undefined);
  const counted = ran("x x", 3);
  assert.ok(counted.ok && counted.count === 3);
  // A capture key fills its param from the last key.
  const play = ran("@ a");
  assert.ok(play.ok && Object.values(play.leaf.steps[0]!.invocation.args ?? {}).includes("a"), JSON.stringify(play));
  // A prompt key resolves with its prompt, and the router opens the line.
  const open = ran("o");
  assert.ok(open.ok && open.leaf.steps[0]!.invocation.prompt !== undefined);
});

test("a register before a yank runs it and fills the register into its steps", () => {
  const keymap = compiled({ normal: { e: { id: "copy.url", args: { format: "title" } } } });
  const bound = resolve_run(keymap, "\" a e", 0, allowed);
  assert.equal(bound.ok, true);
  if (!bound.ok) return;
  assert.deepEqual(counted_steps(bound.leaf.steps, undefined).map(({ args }) => args?.register), ["a"]);
  const black_hole = resolve_run(keymap, "\" _ e", 0, allowed);
  assert.equal(black_hole.ok && counted_steps(black_hole.leaf.steps, undefined)[0]!.args?.register, "_");
});

test("a forged, stale or page key, a typed count or register and junk are refused", () => {
  const keymap = compiled();
  const refused = (keys: string, count = 0, at: CompiledKeymap | undefined = keymap) => {
    const result = resolve_run(at, keys, count, allowed);
    assert.equal(result.ok, false, `${keys} ran`);
    return result.ok ? undefined : result;
  };
  // Not bound, a prefix only, a sequence broken and retried as a first key, past the leaf.
  for (const keys of ["Q Q Q", "g", "g J", "x x x", "<C-S-F12>"]) assert.equal(refused(keys)?.shown, true, keys);
  // Bound, but to page code: hints, find, the command line, a mark.
  for (const keys of ["f", "m a"]) assert.match(refused(keys)!.problem, /needs a page/, keys);
  // A count or a hold belongs in `count` or nowhere, never in the keys. A register name the pattern refuses, or a register with no command, runs nothing.
  for (const keys of ["5 x x", "t <Space> n", "\" ! x x", "\"", "\" a", "x \" a x"]) refused(keys);
  // Junk keys text is no sequence and is not shown.
  for (const keys of ["", "x  x", "x\tx", "a".repeat(30), Array(MAX_SEQUENCE_KEYS + 1).fill("x").join(" "), "\u0000"]) assert.equal(refused(keys)?.shown, undefined, JSON.stringify(keys));
  for (const count of [-1, 1.5, MAX_COUNT + 1]) assert.equal(refused("x x", count)?.shown, undefined, String(count));
  // A tree the module still holds from before a remap: the keymap now unbinds xx.
  refused("x x", 0, compiled({ normal: { xx: null } }));
  assert.equal(resolve_run(undefined, "x x", 0, allowed).ok, false);
});

test("a hint key on one of Firefox's own pages maps to the page action of its binding, and any other hint is refused", () => {
  const keymap = compiled({ normal: { gF: { id: "hint.run", args: { action: "tab" } }, gY: { id: "hint.run", args: { action: "copy", filter: "links", rapid: true } }, gX: [{ id: "hint.run", args: {} }, { id: "page.item", args: { direction: "current" } }] } });
  const action = (keys: string) => page_hint_action_of(keymap, keys, {});
  assert.deepEqual(action("f"), { ok: true, action: "follow" });
  assert.deepEqual(action("F"), { ok: true, action: "background" });
  assert.deepEqual(action("g F"), { ok: true, action: "tab" });
  assert.deepEqual(action("; y l"), { ok: true, action: "yank" });
  const refused = { ok: false, problem: "This hint does not run on this page" };
  // A window, a filter that needs page code, a rapid copy, a second step, a caret start and a key that is no hint.
  for (const keys of ["W h", "; b", "; l", "g Y", "g X", "; v", "j"]) assert.deepEqual(action(keys), refused, keys);
  // Half a sequence or more keys than the binding reach no leaf.
  for (const keys of [";", "f f"]) assert.deepEqual(action(keys), refused, keys);
  assert.equal(page_hint_action_of(keymap, "a b".repeat(9), {}).ok, false);
  assert.equal(page_hint_action_of(undefined, "f", {}).ok, false);
});

test("the mode keys of the keymap become the module's own commands: v and gV caret, V visual, never item mode", () => {
  const caret = { native: "mode.caret", args: { keep: 1 } };
  assert.deepEqual(node_at(DEFAULT_TREE, ["v"]), caret);
  assert.deepEqual(node_at(DEFAULT_TREE, ["g", "V"]), caret);
  assert.deepEqual(node_at(DEFAULT_TREE, ["V"]), { native: "mode.visual", args: { line: 0 } });
  assert.equal(node_at(DEFAULT_TREE, ["I"]), undefined, "I is item mode");
  const line = compiled({ normal: { W: { id: "mode.set", args: { mode: "visual_line" } }, X: { id: "mode.set", args: { mode: "item" } }, Q: { id: "mode.set", args: { mode: "insert" } } } } as KeymapConfig);
  const tree = scope_tree_of(line, allowed, real_check);
  assert.deepEqual(node_at(tree, ["W"]), { native: "mode.visual", args: { line: 1 } });
  const plain_caret = compiled({ normal: { C: { id: "mode.set", args: { mode: "caret" } } } } as KeymapConfig);
  assert.deepEqual(node_at(scope_tree_of(plain_caret, allowed, real_check), ["C"]), { native: "mode.caret", args: {} }, "a caret leaf with no keep sends none");
  assert.equal(node_at(tree, ["X"]), undefined);
  assert.deepEqual(node_at(tree, ["Q"]), { native: "mode.set", args: { mode: "insert" } }, "insert mode is the module's older leaf");
  assert.equal(validate_scope_tree(DEFAULT_TREE).ok, true);
});

test("the mode table maps caret and the visual modes for keys, and adds insert and ignore for a typed line", () => {
  assert.deepEqual(MODE_ENTRIES, { caret: { native: "mode.caret", args: {} }, visual: { native: "mode.visual", args: { line: 0 } }, visual_line: { native: "mode.visual", args: { line: 1 } } });
  assert.deepEqual(START_MODE_ENTRIES, { ...MODE_ENTRIES, insert: { native: "mode.set", args: { mode: "insert" } }, ignore: { native: "mode.set", args: { mode: "ignore" } } });
  assert.deepEqual(Object.keys(START_MODE_ENTRIES), [...START_MODES], "every mode of the request has an entry");
  // The keep mapping stays on the key side: only a caret leaf with `keep` sends it, and the table has none.
  assert.deepEqual(node_at(DEFAULT_TREE, ["v"]), { native: "mode.caret", args: { keep: 1 } });
  assert.equal(Object.values(START_MODE_ENTRIES).some((entry) => "keep" in entry.args), false);
});

test("a check that refuses mode.set leaves the mode keys out, so a module without the feature sees none", () => {
  const without = scope_tree_of(compiled(), allowed, (id, args) => (id === "mode.set" ? undefined : real_check(id, args)));
  for (const keys of [["v"], ["V"], ["g", "V"]]) assert.equal(node_at(without, keys), undefined);
  assert.notEqual(node_at(without, ["J"]), undefined);
});

test("a module with the hb feature also maps links alone, images, a new window and a repeating session, and the rest stay refused", () => {
  const keymap = compiled({ normal: { gR: { id: "hint.run", args: { action: "here", filter: "links", rapid: true } }, gT: { id: "hint.run", args: { action: "tab", filter: "links", rapid: true } }, gM: { id: "hint.run", args: { filter: "media" } } } });
  const action = (keys: string) => page_hint_action_of(keymap, keys, { links: true });
  assert.deepEqual(action("; l"), { ok: true, action: "follow", filter: "links" });
  assert.deepEqual(action("; I"), { ok: true, action: "tab", filter: "images" });
  assert.deepEqual(action("; y I"), { ok: true, action: "yank", filter: "images" });
  assert.deepEqual(action("; y l"), { ok: true, action: "yank", filter: "links" });
  assert.deepEqual(action("; B I"), { ok: true, action: "background", filter: "images" });
  assert.deepEqual(action("; n l"), { ok: true, action: "window" });
  assert.deepEqual(action("W h"), { ok: true, action: "window" });
  assert.deepEqual(action("; Y"), { ok: true, action: "yank", filter: "links", rapid: true });
  // A rapid tab is accepted and runs one pick: its pick selects the new tab, which ends the session.
  assert.deepEqual(action("g T"), { ok: true, action: "tab" });
  assert.deepEqual(action("f"), { ok: true, action: "follow" });
  const refused = { ok: false, problem: "This hint does not run on this page" };
  // A rapid click, a filter that needs page code and a delete are refused still. So is every new mapping for a module without the feature.
  for (const keys of ["g R", "g M", "; b", "; x l", "; y h"]) assert.deepEqual(action(keys), refused, keys);
  for (const keys of ["; l", "; I", "W h", "; Y", "; y I", "; n l"]) assert.deepEqual(page_hint_action_of(keymap, keys, {}), refused, keys);
  assert.deepEqual(page_hint_action_of(keymap, "; y l", {}), { ok: true, action: "yank" });
});

test("a module with the hf feature also maps the click filters and the focus keys, and a module with hb alone refuses them", () => {
  const keymap = compiled({ normal: { gR: { id: "hint.run", args: { action: "here", filter: "buttons", rapid: true } }, gC: { id: "hint.run", args: { action: "copy_text", filter: "all" } }, gU: { id: "hint.run", args: { action: "here", filter: "custom" } } } });
  const action = (keys: string) => page_hint_action_of(keymap, keys, { links: true, filters: true });
  assert.deepEqual(action("; b"), { ok: true, action: "follow", filter: "buttons" });
  assert.deepEqual(action("; a"), { ok: true, action: "follow", filter: "every" });
  assert.deepEqual(action("; t"), { ok: true, action: "follow", filter: "prose" });
  assert.deepEqual(action("; i"), { ok: true, action: "follow", filter: "inputs" });
  assert.deepEqual(action("; f s"), { ok: true, action: "focus", filter: "scrollable" });
  assert.deepEqual(action("; f h"), { ok: true, action: "focus", filter: "headings" });
  assert.deepEqual(action("; f i"), { ok: true, action: "focus", filter: "inputs" });
  assert.deepEqual(action("; s"), { ok: true, action: "focus", filter: "swipeable" });
  assert.deepEqual(action("; l"), { ok: true, action: "follow", filter: "links" });
  const refused = { ok: false, problem: "This hint does not run on this page" };
  // A rapid click, the text copy and the custom filter stay refused: each needs more than a filter. Hover, double click and download need `hx`.
  for (const keys of ["g R", "g C", "g U", "; y t", "; u"]) assert.deepEqual(action(keys), refused, keys);
  for (const keys of ["; b", "; a", "; t", "; i", "; f s", "; f h", "; s"]) assert.deepEqual(page_hint_action_of(keymap, keys, { links: true }), refused, keys);
});

test("a module with the hx feature also maps hover, double click and download, and a module without it refuses each", () => {
  const keymap = compiled({ normal: { gR: { id: "hint.run", args: { action: "hover", filter: "buttons", rapid: true } } } });
  const action = (keys: string) => page_hint_action_of(keymap, keys, { links: true, filters: true, states: true });
  assert.deepEqual(action("; h b"), { ok: true, action: "hover", filter: "buttons" });
  assert.deepEqual(action("; h a"), { ok: true, action: "hover", filter: "every" });
  assert.deepEqual(action("; h t"), { ok: true, action: "hover", filter: "prose" });
  assert.deepEqual(action("; h i"), { ok: true, action: "hover", filter: "inputs" });
  assert.deepEqual(action("; h l"), { ok: true, action: "hover", filter: "links" });
  assert.deepEqual(action("; 2 b"), { ok: true, action: "double_click", filter: "buttons" });
  assert.deepEqual(action("; 2 a"), { ok: true, action: "double_click", filter: "every" });
  assert.deepEqual(action("; 2 t"), { ok: true, action: "double_click", filter: "prose" });
  assert.deepEqual(action("; 2 i"), { ok: true, action: "double_click", filter: "inputs" });
  assert.deepEqual(action("; d l"), { ok: true, action: "download", filter: "links" });
  assert.deepEqual(action("; d I"), { ok: true, action: "download", filter: "images" });
  // The keys of hf still map as before.
  assert.deepEqual(action("; b"), { ok: true, action: "follow", filter: "buttons" });
  const refused = { ok: false, problem: "This hint does not run on this page" };
  // A repeating hover, a hover on images or media, a frame hover, a download of media and the older keys with a rapid flag stay refused.
  for (const keys of ["g R", "; h I", "; h m", "; h f", "; d m", "; 2 l", "; 2 I", "; h s", "; x l"]) assert.deepEqual(action(keys), refused, keys);
  // An older module has no hx: nothing of the three maps, whichever other features it has.
  for (const keys of ["; h b", "; h l", "; 2 b", "; d l", "; d I"]) {
    for (const [extended, filters] of [[false, false], [true, false], [true, true]] as const) assert.deepEqual(page_hint_action_of(keymap, keys, { links: extended, filters }), refused, `${keys} ${extended} ${filters}`);
  }
});

test("a module with the ht feature maps the three text copies to the every filter and the picture copy to the images filter, and a module without it, a rapid copy or another filter is refused", () => {
  const keymap = compiled({ normal: { gT: { id: "hint.run", args: { action: "copy_text", filter: "all", rapid: true } }, gB: { id: "hint.run", args: { action: "copy_html", filter: "links" } }, gX: { id: "hint.run", args: { action: "copy_image", filter: "links" } }, gR: { id: "hint.run", args: { action: "copy_image", filter: "images", rapid: true } } } });
  const action = (keys: string) => page_hint_action_of(keymap, keys, { links: true, filters: true, states: true, texts: true });
  assert.deepEqual(action("; y t"), { ok: true, action: "copy_text", filter: "every" }, "the web's all filter maps to every");
  assert.deepEqual(action("; y h"), { ok: true, action: "copy_html", filter: "every" });
  assert.deepEqual(action("; y c"), { ok: true, action: "copy_selector", filter: "every" });
  const refused = { ok: false, problem: "This hint does not run on this page" };
  assert.deepEqual(action("; y i"), { ok: true, action: "copy_image", filter: "images" });
  // Repeat and another filter refuse.
  for (const keys of ["g T", "g B", "g X", "g R"]) assert.deepEqual(action(keys), refused, keys);
  // An older module has no ht, whichever other features it has.
  for (const keys of ["; y t", "; y h", "; y c", "; y i"]) {
    for (const [extended, filters, states] of [[false, false, false], [true, false, false], [true, true, false], [true, true, true]] as const) assert.deepEqual(page_hint_action_of(keymap, keys, { links: extended, filters, states }), refused, `${keys} ${extended} ${filters} ${states}`);
  }
  // The link copies and the hx keys keep their own mapping.
  assert.deepEqual(action("; y l"), { ok: true, action: "yank", filter: "links" });
  assert.deepEqual(action("; h b"), { ok: true, action: "hover", filter: "buttons" });
});

const with_rules = (site_rules: unknown[]): CompiledKeymap => compile_config({ config: { ...empty_config(), settings: { site_rules } as never }, default_keymap: DEFAULT_KEYMAP, default_site_rows: [], get_command: (id) => registry.get(id), enum_sources: {} }).compiled;
const published = (keymap: CompiledKeymap) => address_trees_of_keymap(keymap, allowed, real_check);
const address_trees = (site_rules: unknown[]) => address_trees_of_keymap(with_rules(site_rules), allowed, real_check);
const tree_of_site = (site_rules: unknown[], site: string) => address_trees(site_rules).find((entry) => entry.sites.includes(site));

test("an about: rule gives its pages a tree: a bind, a freed key and the other leaves as the global tree has them", () => {
  const entry = tree_of_site([{ site: "about:preferences*", bind: { Q: { id: "page.reload" }, T: { id: "tab.next" } }, pass: "H" }], "about:preferences*")!;
  assert.equal(node_at(entry.tree, ["Q"]), "forward");
  assert.deepEqual(node_at(entry.tree, ["T"]), { native: "tab.next", args: {}, count_rule: "repeat" });
  assert.equal(node_at(entry.tree, ["H"]), undefined);
  // The same leaf pass as the global tree: every other key is as there.
  assert.equal(node_at(entry.tree, ["x", "x"]), "forward");
  assert.deepEqual(node_at(entry.tree, ["g", "g"]), node_at(DEFAULT_TREE, ["g", "g"]));
  assert.equal(entry.off, undefined);
  assert.ok(validate_scope_tree(entry.tree).ok);
});

test("a bind with a focus or element guard is dropped, and a site mode and another keymap mode do not reach the tree", () => {
  const entry = tree_of_site([{ site: "about:config", bind: { Q: [{ run: "page.reload", when_present: "#a" }], R: { id: "page.reload" } }, keymap: { visual: { c: { id: "tab.next" } } }, modes: { m: { label: "M", bind: { X: { id: "tab.next" } } } } }], "about:config")!;
  assert.equal(node_at(entry.tree, ["Q"]), undefined);
  assert.equal(node_at(entry.tree, ["R"]), "forward");
  assert.equal(node_at(entry.tree, ["X"]), undefined);
  assert.equal(node_at(entry.tree, ["c"]), undefined);
});

test("an off rule gives an empty tree marked off", () => {
  const off = tree_of_site([{ site: "about:config", off: true }], "about:config")!;
  assert.deepEqual(off, { sites: ["about:config"], tree: { children: {} }, off: true });
});

test("rules merge on an address as on a web page: the first row that sets a key decides, and a shorter prefix rule reaches the longer address", () => {
  const rules = [{ site: "about:config*", bind: { Q: { id: "page.reload" } } }, { site: "about:conf*", bind: { Q: { id: "tab.next" }, W: { id: "page.reload" } } }];
  const trees = address_trees(rules);
  const long = trees.find((entry) => entry.sites.includes("about:config*"))!;
  const short = trees.find((entry) => entry.sites.includes("about:conf*"))!;
  assert.equal(node_at(long.tree, ["Q"]), "forward");
  assert.equal(node_at(long.tree, ["W"]), "forward");
  assert.deepEqual(node_at(short.tree, ["Q"]), { native: "tab.next", args: {}, count_rule: "repeat" });
});

test("rules that give the same tree share one entry, and past the cap the later patterns keep the global tree", () => {
  const same = address_trees([{ site: "about:config", pass: "H" }, { site: "about:support", pass: "H" }]);
  assert.deepEqual(same.map((entry) => entry.sites), [["about:config", "about:support"]]);
  const many = address_trees(Array.from({ length: MAX_ADDRESS_TREES + 3 }, (_, index) => ({ site: `about:p${index}`, pass: `${"abcdefghijk"[index]}` })));
  assert.equal(many.length, MAX_ADDRESS_TREES);
  assert.ok(many.every((entry) => validate_module_state({ v: 1, enabled: true, keys: [], tabs: {}, address_trees: [entry] }).ok));
});

test("a web rule makes no entry, and a keymap with no about: rule gives none", () => {
  assert.deepEqual(address_trees([{ site: "https://a.test/*", bind: { Q: { id: "page.reload" } } }]), []);
  assert.deepEqual(address_trees([]), []);
  assert.deepEqual(address_trees_of_keymap(undefined, allowed, real_check), []);
});

test("a run request on an about: page matches against the tree of its address, and a private tab or a web page keeps the full tree", () => {
  const keymap = with_rules([{ site: "about:config", bind: { Q: { id: "page.reload" } }, pass: "H" }, { site: "about:support", off: true }]);
  const run = (keys: string, url: string, incognito = false) => resolve_run(keymap_for_page(keymap, { url, incognito }, published(keymap)), keys, 0, allowed).ok;
  assert.equal(run("Q", "about:config"), true);
  assert.equal(run("Q", "about:config#x"), true);
  assert.equal(run("H", "about:config"), false);
  assert.equal(run("x x", "about:config"), true);
  assert.equal(run("x x", "about:support"), false);
  assert.equal(run("Q", "about:config", true), false);
  assert.equal(run("H", "about:config", true), true);
  assert.equal(run("Q", "https://a.test/"), false);
  assert.equal(run("H", "about:addons"), true);
  assert.equal(keymap_for_page(keymap, undefined, published(keymap)), keymap);
});

test("the state keeps the address trees, drops a bad entry and the extra ones, and a state without them is unchanged", () => {
  const entry = { sites: ["about:config"], tree: { children: { Q: "forward" } } };
  const checked = (address_trees: unknown) => {
    const state = validate_module_state({ v: 1, enabled: true, keys: [], tabs: {}, address_trees });
    assert.ok(state.ok);
    return state.ok ? state.value.address_trees : undefined;
  };
  assert.deepEqual(checked([entry, { ...entry, off: true }]), [entry, { ...entry, off: true }]);
  assert.deepEqual(checked([{ sites: ["about:*"], tree: entry.tree }, { sites: ["https://a.test/*"], tree: entry.tree }, { sites: [], tree: entry.tree }, { sites: ["about:config"], tree: { children: { "not a key": "forward" } } }, { sites: ["about:config"] }, entry]), [entry]);
  assert.equal(checked([{ sites: ["about:*"], tree: entry.tree }]), undefined);
  assert.equal(checked("junk"), undefined);
  assert.equal(checked(undefined), undefined);
  assert.equal(checked(Array(MAX_ADDRESS_TREES + 4).fill(entry))?.length, MAX_ADDRESS_TREES);
});

test("an about: rule changes nothing for a web page, its blank frames or Reader View under the shim", () => {
  const rules = [{ site: "about:blank", off: true }, { site: "about:b*", off: true }, { site: "about:srcdoc", pass: "H" }, { site: "about:reader*", off: true, zoom: 2 }];
  const [plain, ruled] = [with_rules([]), with_rules(rules)];
  for (const addresses of [["https://a.test/"], ["about:blank", "https://a.test/"], ["about:srcdoc", "https://a.test/"], ["about:reader?url=https%3A%2F%2Fa.test%2F"]]) {
    assert.deepEqual(site_columns_for(ruled, addresses), site_columns_for(plain, addresses), addresses.join(" "));
    assert.deepEqual(page_keymap_of(ruled, addresses)?.all_off, page_keymap_of(plain, addresses)?.all_off, addresses.join(" "));
  }
  assert.equal(site_columns_for(ruled, ["about:blank"]).off, undefined);
  assert.deepEqual(site_columns_for(ruled, ["about:reader?url=x"]).values, {});
});

test("an exact rule and a prefix rule on one base get their own trees, and an address with a query takes the prefix one", () => {
  const rules = [{ site: "about:reader", off: true }, { site: "about:reader*", bind: { Q: { id: "page.reload" } } }];
  const keymap = with_rules(rules);
  const entries = address_trees_of_keymap(keymap, allowed, real_check);
  assert.equal(entries.length, 2);
  assert.equal(address_entry_of(entries, "about:reader")?.off, true);
  assert.equal(address_entry_of(entries, "about:reader#x")?.off, true);
  const query = address_entry_of(entries, "about:reader?url=x")!;
  assert.equal(query.off, undefined);
  assert.equal(node_at(query.tree, ["Q"]), "forward");
  const run = (url: string) => resolve_run(keymap_for_page(keymap, { url, incognito: false }, published(keymap)), "Q", 0, allowed).ok;
  assert.equal(run("about:reader?url=x"), true);
  assert.equal(run("about:reader"), false);
  // An exact rule that binds a key does not reach the address with a query.
  const bound = with_rules([{ site: "about:config", pass: "H" }, { site: "about:config*", bind: { Q: { id: "page.reload" } } }]);
  const [exact, prefix] = address_trees_of_keymap(bound, allowed, real_check);
  assert.equal(node_at(exact!.tree, ["H"]), undefined);
  assert.equal(node_at(prefix!.tree, ["H"]), "forward");
});

test("past the cap the run check and the module both keep the global tree for the dropped address", () => {
  const rules = Array.from({ length: MAX_ADDRESS_TREES }, (_, index) => ({ site: `about:p${index}`, pass: ["H", "L", "u", "o", "J", "K", "T", "D"][index] }));
  rules.push({ site: "about:late", bind: { Q: { id: "tab.close" } } } as never);
  const keymap = with_rules(rules);
  assert.equal(address_entry_of(address_trees_of_keymap(keymap, allowed, real_check), "about:late"), undefined);
  assert.equal(resolve_run(keymap_for_page(keymap, { url: "about:late", incognito: false }, published(keymap)), "L", 0, allowed).ok, true);
  assert.equal(resolve_run(keymap_for_page(keymap, { url: "about:late", incognito: false }, published(keymap)), "Q", 0, allowed).ok, false);
});

test("two about: rules do not warn about each other's binds, and the Site Rules view lists the rules that cover an about: page", () => {
  const rules = [{ site: "about:config", bind: { Q: { id: "page.reload" } } }, { site: "about:support", bind: { QW: { id: "page.reload" } } }];
  const { compiled, warnings } = compile_config({ config: { ...empty_config(), settings: { site_rules: rules } as never }, default_keymap: DEFAULT_KEYMAP, default_site_rows: [], get_command: (id) => registry.get(id), enum_sources: {} });
  assert.deepEqual(warnings.filter((warning) => warning.includes("skipped bind")), []);
  assert.deepEqual(site_rules_view(compiled, "about:config#x").rows.map((row) => row.site), ["about:config"]);
  assert.deepEqual(site_rules_view(compiled, "about:addons").rows, []);
  assert.deepEqual(site_rules_view(compiled, "https://a.test/").rows, []);
});

test("the mode commands are in the tree only for a hello that says mode_keys, and every other native leaf stays", () => {
  const without = scope_tree_of(compiled(), allowed, real_check, native_allowed_by(false));
  const newer = scope_tree_of(compiled(), allowed, real_check, native_allowed_by(true));
  for (const keys of [["i"], ["<S-Escape>"], ["<C-v>"]]) {
    assert.equal(node_at(without, keys), undefined, `${keys.join("")} without mode_keys`);
    assert.notEqual(node_at(newer, keys), undefined, `${keys.join("")} with mode_keys`);
  }
  assert.deepEqual(node_at(without, ["J"]), node_at(newer, ["J"]));
  assert.deepEqual(node_at(without, ["g", "g"]), node_at(newer, ["g", "g"]));
  assert.deepEqual(scope_tree_of(compiled(), allowed, real_check), newer, "no filter is every command");
  assert.ok(validate_scope_tree(without).ok && validate_scope_tree(newer).ok);
});

test("the guarded default j and k stay on locked pages as their scroll fallback", () => {
  for (const [key, count] of [["j", 10], ["k", -10]] as const) {
    const node = node_at(DEFAULT_TREE, [key]);
    assert.deepEqual(node && typeof node === "object" && "native" in node ? [node.native, (node.args as { count?: number }).count] : node, ["scroll.lines", count], key);
  }
});

test("the list guard fallback and the copy.url variant reach an about: page's tree through the same leaf pass", () => {
  const entry = tree_of_site([{ site: "about:config", pass: "H" }], "about:config")!;
  for (const keys of [["j"], ["k"], ["y", "y"]]) {
    assert.notEqual(node_at(DEFAULT_TREE, keys), undefined, keys.join(""));
    assert.deepEqual(node_at(entry.tree, keys), node_at(DEFAULT_TREE, keys), keys.join(""));
  }
});

test("a mode key leaf reaches an about: page's tree only where the hello allows mode keys", () => {
  const keymap = with_rules([{ site: "about:config", pass: "H" }]);
  // The caret and visual leaves wait for the `v` hello code through the check, not through this gate, so they do not count here.
  const has_mode_leaf = (tree: ScopeTree) => /"native":"mode\.(?!caret"|visual")/.test(JSON.stringify(tree.children));
  for (const expected of [false, true]) {
    const gate = native_allowed_by(expected);
    assert.equal(has_mode_leaf(scope_tree_of(keymap, allowed, real_check, gate)), expected, "global");
    assert.equal(has_mode_leaf(address_trees_of_keymap(keymap, allowed, real_check, gate)[0]!.tree), expected, "about:config");
  }
});

test("the run check follows the trees published to the module: eight mode-key rules and a ninth that binds Q still run Q", () => {
  const gate = native_allowed_by(false);
  const rules = [...Array.from({ length: MAX_ADDRESS_TREES }, (_, index) => ({ site: `about:a${index}`, bind: { [`${"abcdfghi"[index]}`]: { id: "mode.pass_next" } } })), { site: "about:zz", bind: { Q: { id: "page.reload" } } }];
  const keymap = with_rules(rules);
  const published_gated = address_trees_of_keymap(keymap, allowed, real_check, gate);
  assert.equal(address_entry_of(address_trees_of_keymap(keymap, allowed, real_check), "about:zz"), undefined, "an ungated list would cut about:zz at the cap");
  assert.ok(address_entry_of(published_gated, "about:zz"), "the module has a tree for about:zz");
  assert.equal(resolve_run(keymap_for_page(keymap, { url: "about:zz", incognito: false }, published_gated), "Q", 0, allowed).ok, true);
});

test("a module with the hint_media feature maps ;m and ;ym to the media filter, and a module without it or ;M is refused", () => {
  const keymap = compiled();
  const refused = { ok: false, problem: "This hint does not run on this page" };
  const action = (keys: string, media: boolean) => page_hint_action_of(keymap, keys, { links: true, filters: true, states: true, texts: true, frames: true, media: media });
  assert.deepEqual(action("; m", true), { ok: true, action: "follow", filter: "media" });
  assert.deepEqual(action("; y m", true), { ok: true, action: "yank", filter: "media" });
  assert.deepEqual(action("; M", true), refused, "a module without the media mode");
  for (const keys of ["; m", "; y m"]) assert.deepEqual(action(keys, false), refused, keys);
  assert.deepEqual(page_hint_action_of(keymap, "; M", { links: true, filters: true, states: true, texts: true, frames: true, media: true, media_modes: true }), { ok: true, action: "media_mode", filter: "media" });
  assert.deepEqual(page_hint_action_of(keymap, "; M", { links: true, filters: true, states: true, texts: true, frames: true, media_modes: true }), refused, "the mode needs the media filter too");
});

test("a module with the hint_grab feature maps ;gg to the grab of a draggable element, and nothing maps the target pass, the other ;g variants or ;Gg", () => {
  const keymap = compiled();
  const refused = { ok: false, problem: "This hint does not run on this page" };
  const action = (keys: string, grabs: boolean) => page_hint_action_of(keymap, keys, { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: grabs });
  assert.deepEqual(action("; g g", true), { ok: true, action: "grab", filter: "draggable" });
  assert.deepEqual(action("; g g", false), refused, "a module without hint_grab got ;gg");
  for (const keys of ["; G g", "; g a", "; g b"]) assert.deepEqual(action(keys, true), refused, keys);
  // The `drop` pass is the module's own: neither a typed line nor a rapid grab maps.
  assert.deepEqual(page_hint_choice_of({ action: "grab", filter: "drop" }, { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: true }), refused);
  assert.deepEqual(page_hint_choice_of({ action: "grab", filter: "draggable", rapid: true }, { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: true }), refused);
});

test("the screenshot picks of ;S have no route on a locked page and keep the usual notice", () => {
  for (const action of ["screenshot", "screenshot_file"]) assert.equal(page_hint_choice_of({ action, filter: "blocks" }, { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: true, media_modes: true, grab_moves: true }).ok, false, action);
});

test("a module with the hint_grab_move feature also maps the other ;g sources and the ;G keys, and never a link, the target pass or a rapid grab", () => {
  const keymap = compiled();
  const refused = { ok: false, problem: "This hint does not run on this page" };
  const action = (keys: string, moves = true) => page_hint_action_of(keymap, keys, { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: true, media_modes: true, grab_moves: moves });
  const sources = { g: "draggable", b: "buttons", a: "every", t: "prose", i: "inputs", I: "images", m: "media" } as const;
  for (const [letter, filter] of Object.entries(sources)) {
    assert.deepEqual(action(`; g ${letter}`), { ok: true, action: "grab", filter }, `;g${letter}`);
    assert.deepEqual(action(`; G ${letter}`), { ok: true, action: "grab_move", filter }, `;G${letter}`);
    assert.deepEqual(action(`; G ${letter}`, false), refused, `;G${letter} without hint_grab_move`);
    if (letter !== "g") assert.deepEqual(action(`; g ${letter}`, false), refused, `;g${letter} without hint_grab_move`);
  }
  const choice = (args: Record<string, unknown>) => page_hint_choice_of(args, { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: true, media_modes: true, grab_moves: true });
  for (const args of [{ action: "grab_move", filter: "drop" }, { action: "grab", filter: "links" }, { action: "grab_move", filter: "links" }, { action: "grab_move", filter: "frames" }, { action: "grab_move", filter: "draggable", rapid: true }]) assert.deepEqual(choice(args), refused, JSON.stringify(args));
  assert.deepEqual(page_hint_action_of(keymap, "; G g", { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, media_modes: true, grab_moves: true }), refused, "a module with no hint_grab at all");
});

test("a module with the hint_frames feature maps ;ff, ;hf and ;yf to the frames filter, and a module without it, an inspect, a delete or a click on frames is refused", () => {
  const keymap = compiled({ normal: { gI: { id: "hint.run", args: { action: "here", filter: "frames" } }, gR: { id: "hint.run", args: { action: "copy", filter: "frames", rapid: true } } } });
  const action = (keys: string) => page_hint_action_of(keymap, keys, { links: true, filters: true, states: true, texts: true, frames: true });
  assert.deepEqual(action("; f f"), { ok: true, action: "focus", filter: "frames" }, "the registry's default action for frames is a focus");
  assert.deepEqual(action("; h f"), { ok: true, action: "hover", filter: "frames" });
  assert.deepEqual(action("; y f"), { ok: true, action: "yank", filter: "frames" });
  const refused = { ok: false, problem: "This hint does not run on this page" };
  for (const keys of ["; o f", "; x f", "g I"]) assert.deepEqual(action(keys), refused, keys);
  assert.deepEqual(action("g R"), refused, "a frame copy never repeats");
  // An older module has no hint_frames, whichever other features it has.
  for (const keys of ["; f f", "; h f", "; y f"]) {
    for (const [extended, filters, states, texts] of [[false, false, false, false], [true, false, false, false], [true, true, true, true]] as const) assert.deepEqual(page_hint_action_of(keymap, keys, { links: extended, filters, states, texts }), refused, `${keys} ${extended} ${filters}`);
  }
  // The keys of the other features keep their own mapping.
  assert.deepEqual(action("; f s"), { ok: true, action: "focus", filter: "scrollable" });
  assert.deepEqual(action("; y l"), { ok: true, action: "yank", filter: "links" });

});

test("a module with visual_hints and visual_mode maps ;v and ;V to the caret and visual actions on prose, and a module without both, a rapid pick or another filter is refused", () => {
  const keymap = compiled({ normal: { ";v": { id: "hint.run", args: { action: "caret", filter: "prose" } }, ";V": { id: "hint.run", args: { action: "visual", filter: "prose" } }, gC: { id: "hint.run", args: { action: "caret", filter: "all" } }, gR: { id: "hint.run", args: { action: "visual", filter: "prose", rapid: true } } } });
  const refused = { ok: false, problem: "This hint does not run on this page" };
  const action = (keys: string, visuals = true) => page_hint_action_of(keymap, keys, { links: true, filters: true, states: true, texts: true, visuals: visuals });
  assert.deepEqual(action("; v"), { ok: true, action: "caret", filter: "prose" });
  assert.deepEqual(action("; V"), { ok: true, action: "visual", filter: "prose" });
  for (const keys of ["g C", "g R"]) assert.deepEqual(action(keys), refused, keys);
  for (const keys of ["; v", "; V"]) {
    for (const [extended, filters, states, texts] of [[false, false, false, false], [true, true, true, true]] as const) assert.deepEqual(page_hint_action_of(keymap, keys, { links: extended, filters, states, texts }), refused, `${keys} ${extended}`);
  }
});

test("the typed line maps to the same page action as the key of the same args, for every hint key of the default keymap and every module feature set", () => {
  const keymap = compiled();
  const hint_keys = DEFAULT_TREE.hint_keys ?? [];
  assert.ok(hint_keys.length > 30, "the default keymap has the hint rows");
  const matcher = create_matcher(keymap);
  const args_of = (typed: string): Record<string, unknown> | undefined => {
    let found: TreeLeaf | undefined;
    for (const token of typed.split(" ")) {
      const result = matcher.feed("normal", token);
      if (result.kind_ === "match") found = result.leaf;
    }
    return found?.steps[0]?.invocation.args;
  };
  const mapped = new Set<string>();
  for (const typed of hint_keys) {
    const raw = args_of(typed);
    const checked = real_check("hint.run", raw);
    assert.ok(checked, typed);
    for (const flags of [{}, { links: true }, { links: true, filters: true }, { links: true, filters: true, states: true }, { links: true, filters: true, states: true, texts: true }, { links: true, filters: true, states: true, texts: true, frames: true }, { links: true, filters: true, states: true, texts: true, visuals: true }, { links: true, filters: true, states: true, texts: true, frames: true, visuals: true }] satisfies HintFeatures[]) {
      const choice = page_hint_choice_of(checked, flags);
      assert.deepEqual(choice, page_hint_action_of(keymap, typed, flags), `${typed} ${JSON.stringify(flags)}`);
      if (choice.ok && choice.filter === "frames") mapped.add("frames");
      if (choice.ok && (choice.action === "caret" || choice.action === "visual")) mapped.add(choice.action);
    }
  }
  assert.deepEqual([...mapped].sort(), ["caret", "frames", "visual"], "the frame and visual rows were compared as mapped choices");
});

test("a typed hint line with an arg the keys never map is refused, and a plain one maps", () => {
  const refused = { ok: false, problem: "This hint does not run on this page" };
  const choice = (args: Record<string, unknown>) => page_hint_choice_of(real_check("hint.run", args), { links: true, filters: true, states: true, texts: true });
  assert.deepEqual(choice({}), { ok: true, action: "follow" });
  assert.deepEqual(choice({ filter: "links" }), { ok: true, action: "follow", filter: "links" });
  assert.deepEqual(choice({ action: "background", filter: "links", rapid: true }), { ok: true, action: "background", rapid: true });
  for (const args of [{ action: "grab" }, { action: "prompt" }, { action: "delete" }, { action: "caret" }, { filter: "custom", selector: "a" }, { filter: "lists" }, { text: "x" }, { register: "a" }, { rapid: true }, { filter: "media" }, { filter: "frames" }]) assert.deepEqual(choice(args), refused, JSON.stringify(args));
  assert.deepEqual(page_hint_choice_of(undefined, {}), { ok: true, action: "follow" });
});

test("`;;` opens the line only when the word hint is allowed, and the word is no command of the locked-page set", () => {
  assert.equal(allowed.has(HINT_LINE_WORD), false);
  const grown = new Set([...allowed, HINT_LINE_WORD]);
  const tree = scope_tree_of(compiled(), grown, real_check);
  assert.equal(node_at(tree, [";", ";"]), "forward");
  assert.ok(tree.line_keys?.includes("; ;"));
  assert.equal(node_at(DEFAULT_TREE, [";", ";"]), undefined);
  const keymap = compiled();
  assert.deepEqual(resolve_run(keymap, "; ;", 0, grown).ok, true);
  assert.equal(resolve_run(keymap, "; ;", 0, allowed).ok, false);
  // The hint keys themselves stay page keys: only the line word joined.
  assert.equal(node_at(tree, [";", "l"]), undefined);
});

test("a module with hint_inspect maps ;of to the inspect action on frames, and one without it, or without hint_frames, refuses it", () => {
  const keymap = compiled({ normal: { gI: { id: "hint.run", args: { action: "inspect", filter: "links" } }, gR: { id: "hint.run", args: { action: "inspect", filter: "frames", rapid: true } } } });
  const refused = { ok: false, problem: "This hint does not run on this page" };
  assert.deepEqual(page_hint_action_of(keymap, "; o f", { links: true, filters: true, states: true, texts: true, frames: true, inspects: true }), { ok: true, action: "inspect", filter: "frames" });
  assert.deepEqual(page_hint_action_of(keymap, "; o f", { links: true, filters: true, states: true, texts: true, frames: true }), refused);
  assert.deepEqual(page_hint_action_of(keymap, "; o f", { links: true, filters: true, states: true, texts: true, inspects: true }), refused);
  assert.deepEqual(page_hint_action_of(keymap, "g I", { links: true, filters: true, states: true, texts: true, frames: true, inspects: true }), refused, "inspect on another filter");
  assert.deepEqual(page_hint_action_of(keymap, "g R", { links: true, filters: true, states: true, texts: true, frames: true, inspects: true }), refused, "an inspect never repeats");
  // The typed `hint --inspect --frames` line takes the same choice.
  assert.deepEqual(page_hint_choice_of({ action: "inspect", filter: "frames" }, { links: true, filters: true, states: true, texts: true, frames: true, inspects: true }), { ok: true, action: "inspect", filter: "frames" });
  assert.deepEqual(page_hint_choice_of({ action: "inspect", filter: "frames" }, { links: true, filters: true, states: true, texts: true, frames: true }), refused);
});

test("a hint line opens the panel only as the bare word, so `;u` stays with the page and an older module admits no hint line", () => {
  const grown = new Set([...allowed, HINT_LINE_WORD]);
  const line_leaf = (text: string): TreeLeaf => ({ kind: "leaf", steps: [{ invocation: { id: "cmdline.open", args: { text } }, runs_in: "background", count_rule: "ignore" }] });
  assert.equal(line_text_of(line_leaf("hint "), grown), "hint ");
  assert.equal(line_text_of(line_leaf("hint --links "), grown), undefined);
  assert.equal(line_text_of(line_leaf("hint --custom "), grown), undefined);
  assert.equal(line_text_of(line_leaf("hint "), allowed), undefined);
});

test("records_keys and records_private_keys stay on the root only as true, and a macro.step carries keys, a count and a tab and nothing else", () => {
  const tree = { children: { J: { native: "tab.next", args: {} } } };
  assert.deepEqual(validate_scope_tree({ ...tree, records_keys: true }), { ok: true, value: { ...tree, records_keys: true } });
  assert.deepEqual(validate_scope_tree({ ...tree, records_keys: "yes" }), { ok: true, value: tree });
  assert.deepEqual(validate_scope_tree({ ...tree, records_private_keys: true }), { ok: true, value: { ...tree, records_private_keys: true } });
  const message = (args: Record<string, unknown>) => validate_message({ v: BROWSER_MODULE_PROTOCOL_VERSION, id: "m1", kind: "macro.step", args }, MODULE_TO_EXTENSION_KINDS);
  assert.equal(message({ keys: "J", count: 0, tab_id: 3 }).ok, true);
  assert.equal(message({ keys: "J", count: 0 }).ok, false, "the tab is not optional");
  assert.equal(message({ keys: "J", count: "1", tab_id: 3 }).ok, false);
  assert.equal(message({ keys: "J".repeat(600), count: 0, tab_id: 3 }).ok, false, "the size cap of a run");
  assert.equal(MODULE_TO_EXTENSION_KINDS["macro.step"]?.reply, false);
});

test("native_leaf_of takes a native key and refuses a forwarded one, a register and a typed key the registry refuses", () => {
  const keymap = compiled();
  assert.equal(native_leaf_of(keymap, "J", 2, real_check)?.count, 2);
  assert.equal(native_leaf_of(keymap, "J", 0, real_check)?.count, undefined);
  assert.equal(native_leaf_of(keymap, "g t", 0, real_check), undefined);
  assert.equal(native_leaf_of(keymap, '" a J', 0, real_check), undefined);
  assert.equal(native_leaf_of(keymap, "m a", 0, real_check)?.leaf.steps[0]?.invocation.args?.["key"], "a");
  assert.equal(native_leaf_of(keymap, "m -", 0, real_check), undefined);
});

test("a module with hint_context_menu maps ;c and its filter keys, and a module without it refuses them", () => {
  const keymap = compiled();
  const action = (keys: string) => page_hint_action_of(keymap, keys, { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: true, media_modes: true, grab_moves: true, context_menus: true });
  assert.deepEqual(action("; c l"), { ok: true, action: "context_menu", filter: "links" });
  assert.deepEqual(action("; c b"), { ok: true, action: "context_menu", filter: "buttons" });
  assert.deepEqual(action("; c a"), { ok: true, action: "context_menu", filter: "every" });
  for (const keys of ["; c s", "; c m", "; c f"]) assert.equal(action(keys).ok, false, keys);
  assert.equal(page_hint_action_of(keymap, "; c l", { links: true, filters: true, states: true, texts: true, frames: true, visuals: true, media: true, inspects: true, grabs: true, media_modes: true, grab_moves: true }).ok, false);
  assert.equal(page_hint_choice_of({ action: "context_menu", filter: "clickable" }, { context_menus: true }).ok, true);
  assert.equal(page_hint_choice_of({ action: "context_menu", filter: "clickable", rapid: true }, { links: true, context_menus: true }).ok, false);
});

// No hello turns on one hint feature alone: features share a part and a level. So each field is held to the hello feature it names, over hellos that split the parts and the levels apart.
test("hint_features_of maps each field to its own hello feature, and item_mode is the items field", () => {
  const sources: Record<keyof HintFeatures, string[]> = {
    links: ["hint_links"], filters: ["hint_filters"], states: ["hint_states"], texts: ["hint_texts"], frames: ["hint_frames"], visuals: ["visual_hints", "visual_mode"], media: ["hint_media"], inspects: ["hint_inspect"],
    grabs: ["hint_grab"], media_modes: ["hint_media_mode"], grab_moves: ["hint_grab_move"], items: ["item_mode"], context_menus: ["hint_context_menu"],
  };
  const parts = Object.keys(MODULE_FEATURES) as ModulePart[];
  const hellos = [undefined, { level: 0 }, { level: 1 }, { level: 11 }, { level: 12 }, { level: 99 }, ...parts.flatMap((part) => [{ level: 99, off: [part] }, { level: 1, off: [part] }])];
  const fields = Object.keys(sources) as (keyof HintFeatures)[];
  assert.deepEqual(Object.keys(hint_features_of(undefined)), fields);
  for (const hello of hellos) {
    const got = hint_features_of(hello);
    for (const field of fields) assert.equal(got[field], sources[field]!.every((feature) => has_hello_feature(hello, feature as never)), `${field} for ${JSON.stringify(hello)}`);
  }
  assert.ok(Object.values(hint_features_of({ level: 99 })).every(Boolean));
  assert.ok(Object.values(hint_features_of(undefined)).every((on) => !on));
  const media_off = hint_features_of({ level: 99, off: ["media"] });
  assert.deepEqual([media_off.media, media_off.media_modes], [true, false]);
});
