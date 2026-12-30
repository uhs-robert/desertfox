import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { ANY_KEY, LIVE_KEY } from "../../src/shared/prefix_tree.ts";
import type { TreeBranch, TreeLeaf, TreeNode } from "../../src/shared/prefix_tree.ts";
import { resolve_mode_parents } from "../../src/shared/keys/mode_parents.ts";
import type { KeymapConfig } from "../../src/shared/keymap.ts";
import { panel_after_prefix } from "../../src/background/list_keys.ts";
import { sidebar_rows_of } from "../../src/background/browser_module.ts";
import { check_args } from "../../src/shared/registry/index.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { make_fake } from "./fakes.ts";

const bindings_of = (keymap: KeymapConfig) => Object.entries(keymap).filter(([name]) => name !== "group_names" && name !== "site_keys" && name !== "modifiers" && name !== "mode_parents");

const ids_in = (keymap: KeymapConfig) =>
  bindings_of(keymap).flatMap(([, section]) => [section]).flatMap((section) =>
    Object.values(section as Record<string, unknown>).flatMap((binding) => (binding === null ? [] : ([binding].flat() as { id: string }[]))),
  ).map((invocation) => invocation.id);

const used_ids = [...new Set(ids_in(DEFAULT_KEYMAP))];
const missing_ids = used_ids.filter((id) => !registry.get(id));

function compile(keymap: KeymapConfig) {
  return compile_config({
    config: empty_config(),
    default_keymap: keymap,
    get_command: (id) => registry.get(id),
    enum_sources: { search_engines: ["site"], containers: [] },
  });
}

test("the default keymap compiles against the full registry with no warnings", () => {
  assert.deepEqual(missing_ids, []);
  const { warnings, compiled } = compile(DEFAULT_KEYMAP);
  assert.deepEqual(warnings, []);
  assert.ok(compiled.modes.normal && compiled.modes.ignore && compiled.modes.browser && compiled.modes.insert);
});

test("the default bindings of commands that exist compile with no warnings", () => {
  const present = (section: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(section).filter(([, binding]) => binding === null || [binding].flat().every((step) => registry.get((step as { id: string }).id))));
  const partial = Object.fromEntries([...bindings_of(DEFAULT_KEYMAP).map(([mode, section]) => [mode, present(section)]), ["group_names", DEFAULT_KEYMAP.group_names], ["site_keys", DEFAULT_KEYMAP.site_keys], ["modifiers", DEFAULT_KEYMAP.modifiers], ["mode_parents", DEFAULT_KEYMAP.mode_parents]]) as KeymapConfig;
  assert.deepEqual(compile(partial).warnings, []);
});

test("every prompting default names a real param", () => {
  for (const [, section] of bindings_of(DEFAULT_KEYMAP)) {
    for (const binding of Object.values(section as Record<string, unknown>)) {
      for (const step of (binding === null ? [] : [binding].flat()) as { id: string; prompt?: { param: string } }[]) {
        const command = registry.get(step.id);
        if (step.prompt && command) assert.ok(command.params?.some((param) => param.name === step.prompt!.param), step.id);
      }
    }
  }
});

test("the approved keys are all bound", () => {
  const normal = Object.keys(DEFAULT_KEYMAP.normal ?? {});
  for (const key of ["h", "j", "k", "l", "gg", "G", "<C-d>", "<C-u>", "<C-f>", "<C-g>", "<CS-g>", "H", "L", "J", "K", "gt", "gT", "rr", "rh", "R", "xx", "dd", "u", "yy", "gu", "gU", "gi", "zi", "zo", "zz", "zt", "zb", "<S-Escape>", "<Escape>", "<C-v>", "<F1>", "o", "O", "tt", "f", "F", ":", "g?"]) {
    assert.ok(normal.includes(key), key);
  }
  assert.deepEqual(Object.keys(DEFAULT_KEYMAP.browser ?? {}), ["<A-j>", "<A-k>", "<A-,>", "<A-o>"]);
  assert.deepEqual(DEFAULT_KEYMAP.ignore?.["<S-Escape>"], { id: "mode.set", args: { mode: "normal" } });
});

test("i enters insert mode with no field and gi focuses the first field", () => {
  assert.deepEqual(DEFAULT_KEYMAP.normal?.i, { id: "mode.insert" });
  assert.deepEqual(DEFAULT_KEYMAP.normal?.gi, { id: "page.focus_input" });
  assert.deepEqual(DEFAULT_KEYMAP.insert?.["<Escape>"], { id: "mode.escape" });
});

test("insert <C-o> opens the external editor and insert <C-i> is unbound", () => {
  assert.deepEqual(DEFAULT_KEYMAP.insert?.["<C-o>"], { id: "text.edit_external", label: "Edit the field in the external editor" });
  assert.equal(DEFAULT_KEYMAP.insert?.["<C-i>"], undefined);
});

test("a user binding of mode ignore still enters ignore mode on a dropped default key, and unbinding a dropped key warns about nothing", () => {
  const user_keys = ["<S-Insert>", "<AC-Escape>", ",i"];
  const bound = compile_config({ config: { ...empty_config(), keymap: { normal: Object.fromEntries(user_keys.map((key) => [key, { id: "mode.set", args: { mode: "ignore" } }])) } as KeymapConfig }, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: { search_engines: ["site"], containers: [] } });
  assert.deepEqual(bound.warnings, []);
  const tree = bound.compiled.modes.normal as TreeBranch;
  const leaf_ids = (keys: string[]) => {
    const node = keys.reduce<TreeNode | undefined>((at, key) => (at && "children" in at ? at.children[key] : undefined), tree);
    return node && "steps" in node ? node.steps.map((step) => `${step.invocation.id} ${JSON.stringify(step.invocation.args)}`) : undefined;
  };
  for (const keys of [["<S-Insert>"], ["<AC-Escape>"], [",", "i"]]) assert.deepEqual(leaf_ids(keys), ['mode.set {"mode":"ignore","keep":""}'], keys.join(""));
  const unbound = compile_config({ config: { ...empty_config(), keymap: { normal: Object.fromEntries(user_keys.map((key) => [key, null])) } as KeymapConfig }, default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: { search_engines: ["site"], containers: [] } });
  assert.deepEqual(unbound.warnings, []);
});

test("the , group holds the DesertFox commands", () => {
  const { warnings, compiled } = compile(DEFAULT_KEYMAP);
  assert.deepEqual(warnings, []);
  assert.deepEqual(DEFAULT_KEYMAP.normal?.[",r"], { id: "config.reload" });
  assert.deepEqual(DEFAULT_KEYMAP.normal?.[",h"], { id: "help.open" });
  for (const key of [",i", "<S-Insert>", "<AC-Escape>", "<AC-`>"]) assert.equal(DEFAULT_KEYMAP.normal?.[key], undefined, key);
  assert.deepEqual(DEFAULT_KEYMAP.normal?.["<S-Escape>"], { id: "mode.set", args: { mode: "ignore" } });
  assert.deepEqual(DEFAULT_KEYMAP.normal?.[",b"], { id: "page.blur" });
  assert.deepEqual(DEFAULT_KEYMAP.normal?.[",s"], { id: "help.open", args: { name: "settings" }, label: "Settings page" });
  assert.deepEqual(DEFAULT_KEYMAP.normal?.[",t"], { id: "settings.toggle", prompt: { param: "name" } });
  assert.equal(DEFAULT_KEYMAP.normal?.[",j"], undefined);
  assert.deepEqual(DEFAULT_KEYMAP.normal?.I, [{ id: "hint.run", args: { filter: "lists" }, label: "Pick a list for item mode" }, { id: "page.item", args: { direction: "current" } }]);
  assert.deepEqual(DEFAULT_KEYMAP.normal?.[",?"], { id: "help.whichkey" });
  for (const mode of ["normal", "caret", "visual", "visual_line", "media", "item", "item_visual", "insert", "hint"] as const) {
    assert.deepEqual(DEFAULT_KEYMAP[mode]?.["<A-?>"], { id: "help.whichkey", label: "Show the keys" }, mode);
  }
  assert.equal(DEFAULT_KEYMAP.ignore?.["<A-?>"], undefined);
  assert.equal(DEFAULT_KEYMAP.normal?.[","], undefined);
  assert.ok(compiled.modes.normal);
});

test("visual item mode: v enters it from item mode and v or Escape leaves it", () => {
  assert.deepEqual(DEFAULT_KEYMAP.item?.v, [{ id: "mode.set", args: { mode: "item_visual" }, label: "Select a range of items" }, { id: "page.item", args: { direction: "current", extend: true } }]);
  for (const key of ["j", "k", "h", "l", "gg", "G", "}", "{"]) assert.equal((DEFAULT_KEYMAP.item_visual?.[key] as { args?: { extend?: boolean } }).args?.extend, true, key);
  assert.deepEqual(DEFAULT_KEYMAP.item_visual?.o, { id: "page.item", args: { direction: "other_end", extend: true }, label: "Swap the ends of the selection" });
  assert.deepEqual(DEFAULT_KEYMAP.item_visual?.["<Space>"], { id: "page.item_action", args: { action: "toggle_range" }, label: "Toggle the checkboxes of the range" });
  assert.equal((DEFAULT_KEYMAP.item_visual?.o as { args?: { extend?: boolean } }).args?.extend, true);
  assert.equal(DEFAULT_KEYMAP.item?.v !== undefined && Array.isArray(DEFAULT_KEYMAP.item.v), true);
  assert.deepEqual(DEFAULT_KEYMAP.item?.V, DEFAULT_KEYMAP.item?.v, "V enters visual item mode as v does");
  assert.deepEqual(DEFAULT_KEYMAP.item_visual?.v, { id: "mode.set", args: { mode: "item" }, label: "End the selection" });
  assert.deepEqual(DEFAULT_KEYMAP.item_visual?.V, DEFAULT_KEYMAP.item_visual?.v, "V ends the selection as v does");
  assert.deepEqual(DEFAULT_KEYMAP.item_visual?.["<Escape>"], { id: "mode.escape" });
  assert.deepEqual(DEFAULT_KEYMAP.mode_parents, { item: { parent: "normal" }, media: { parent: "normal", only: ["f", ":", "A", ";M", ";m", ";ym"] }, item_visual: { parent: "item", leave: true }, tab_visual: { parent: "normal", leave: true }, list_tab: { parent: "list" }, list_mark: { parent: "list" }, list_quickmark: { parent: "list" }, list_session: { parent: "list" }, list_workspace: { parent: "list" }, list_bookmark: { parent: "list" }, list_history: { parent: "list" }, list_group: { parent: "list" }, list_window: { parent: "list" } });
});

test("visual item mode takes the other item keys, each after a step back to item mode", () => {
  const { compiled, warnings } = compile(DEFAULT_KEYMAP);
  assert.deepEqual(warnings, []);
  assert.equal(compiled.modes.item_visual?.children["f"], undefined, "the stored tree holds the own keys only");
  const resolved = resolve_mode_parents(compiled.modes, compiled.mode_parents);
  const visual = resolved.item_visual!;
  const leave = { invocation: { id: "mode.set", args: { mode: "item", keep: "" } }, runs_in: "content", count_rule: "ignore", leave: true };
  const leaf_at = (keys: string[]) => keys.reduce<TreeNode | undefined>((node, key) => (node?.kind === "branch" ? node.children[key] : undefined), visual) as TreeLeaf;
  const item_leaf = (keys: string[]) => keys.reduce<TreeNode | undefined>((node, key) => (node?.kind === "branch" ? node.children[key] : undefined), resolved.item) as TreeLeaf;
  for (const keys of [["f"], ["<Tab>"], ["J"], [":"], ["g", "t"], [";", "y", "l"], ["I"]]) {
    const leaf = leaf_at(keys);
    assert.deepEqual(leaf.steps[0], leave, keys.join(""));
    assert.deepEqual(leaf.steps.slice(1), item_leaf(keys).steps, keys.join(""));
    assert.equal(leaf.label, item_leaf(keys).label, keys.join(""));
  }
  assert.equal(leaf_at(["f"]).steps[1]!.invocation.id, "hint.run");
  assert.deepEqual(leaf_at(["I"]).steps.map((step) => step.invocation.id), ["mode.set", "hint.run", "page.item"]);
  // The own keys win, also inside a group both modes share.
  assert.equal(leaf_at(["g", "g"]).steps[0]!.invocation.args?.["extend"], true);
  assert.deepEqual(leaf_at(["V"]).steps.map((step) => step.invocation), [{ id: "mode.set", args: { mode: "item", keep: "" } }]);
  assert.equal(leaf_at(["V"]).steps[0]!.leave, undefined, "V is an own key, not a taken one");
  assert.ok(leaf_at([";", "B", "l"]), "the modifier variants of the hint group come too");
  for (const keys of [["z", "a"], ["z", "o"]]) {
    // A guarded key leaves only when its guard holds: without `otherwise` a failed guard sends the key to the page.
    const leaf = leaf_at(keys);
    assert.ok(leaf.when_present);
    assert.equal(leaf.steps[0]!.leave, true);
  }
  for (const keys of [["h"], ["}"]]) assert.equal(leaf_at(keys).steps[0]!.invocation.args?.["extend"], true, `${keys.join("")} stays the own key`);
});

test("plain r, t, x, tu and tU are prefixes only", () => {
  const normal = Object.keys(DEFAULT_KEYMAP.normal ?? {});
  for (const key of ["r", "t", "x", "tu", "tU", "tH"]) assert.ok(!normal.includes(key), key);
  for (const key of ["rr", "rh", "tt", "tT", "td", "tm", "tp", "ta", "t0", "t$", "tl", "gl", "tL", "gL", "tuu", "tuh", "tul", "tUh", "tUl", "xx", "xp"]) assert.ok(normal.includes(key), key);
  for (const key of ["tL", "gL"]) assert.deepEqual(DEFAULT_KEYMAP.normal?.[key], { id: "tab.alternate_any_window" });
  for (const prefix of ["tu", "tU"]) assert.ok(DEFAULT_KEYMAP.group_names?.[prefix], prefix);
});

test("zz, zt and zb align the focused field", () => {
  for (const [key, position] of Object.entries({ zz: "center", zt: "top", zb: "bottom" })) {
    assert.deepEqual(DEFAULT_KEYMAP.normal?.[key], { id: "scroll.align", args: { position } });
  }
  assert.deepEqual(DEFAULT_KEYMAP.normal?.["z="], { id: "zoom.set", args: { level: 1 }, label: "Reset zoom" });
});

test("the keys of the new modes compile and resolve to their commands", () => {
  const { warnings, compiled } = compile(DEFAULT_KEYMAP);
  assert.deepEqual(warnings, []);
  const leaf_id = (mode: "normal" | "hint" | "cmdline" | "list" | "list_tab" | "list_mark" | "list_quickmark" | "list_session" | "list_workspace" | "list_bookmark" | "list_history" | "list_group" | "list_window" | "caret" | "visual" | "visual_line", ...tokens: string[]) => {
    let node: { kind: string; children?: Record<string, unknown>; steps?: { invocation: { id: string; args?: Record<string, unknown> } }[] } | undefined = compiled.modes[mode];
    for (const token of tokens) node = node?.children?.[token] as typeof node;
    return node?.steps?.map((step) => `${step.invocation.id} ${JSON.stringify(step.invocation.args ?? {})}`).join(",");
  };
  assert.equal(leaf_id("normal", "g", "V"), 'mode.set {"mode":"caret","keep":"selection"}');
  assert.equal(leaf_id("normal", "v"), 'mode.set {"mode":"caret","keep":"selection"}');
  assert.equal(leaf_id("normal", "V"), 'mode.set {"mode":"visual","keep":""}');
  assert.equal(leaf_id("normal", ";", "v"), 'hint.run {"action":"caret","filter":"prose","text":"","frames":"same_origin","rapid":false,"register":""}');
  assert.equal(leaf_id("normal", ";", "b"), 'hint.run {"filter":"buttons","action":"here","text":"","frames":"same_origin","rapid":false,"register":""}');
  assert.equal(leaf_id("normal", ";", "V"), 'hint.run {"action":"visual","filter":"prose","text":"","frames":"same_origin","rapid":false,"register":""}');
  assert.equal(leaf_id("normal", "s", "h"), 'cmdline.open {"text":"heading "}');
  assert.equal(leaf_id("normal", ";", "#"), undefined);
  assert.equal(leaf_id("normal", "]", "h"), 'page.heading {"direction":"next","steps":1}');
  assert.equal(leaf_id("normal", "[", "h"), 'page.heading {"direction":"prev","steps":1}');
  assert.equal(leaf_id("normal", "]", "H"), 'page.heading {"direction":"last","steps":1}');
  assert.equal(leaf_id("normal", "[", "H"), 'page.heading {"direction":"first","steps":1}');
  assert.equal(leaf_id("normal", "}"), 'page.heading {"direction":"next_block","steps":1}');
  assert.equal(leaf_id("normal", "{"), 'page.heading {"direction":"prev_block","steps":1}');
  assert.equal(leaf_id("normal", "]", "'"), 'mark.step {"direction":"next","steps":1}');
  assert.equal(leaf_id("normal", "[", "'"), 'mark.step {"direction":"prev","steps":1}');
  assert.equal(leaf_id("normal", ";", ";"), 'cmdline.open {"text":"hint "}');
  assert.equal(leaf_id("normal", ";", "u"), 'cmdline.open {"text":"hint --custom "}');
  assert.equal(leaf_id("caret", "v"), 'mode.set {"mode":"visual","keep":""}');
  assert.equal(leaf_id("caret", "V"), 'mode.set {"mode":"visual_line","keep":""}');
  assert.equal(leaf_id("visual", "V"), 'mode.set {"mode":"visual_line","keep":""}');
  assert.equal(leaf_id("visual_line", "v"), 'mode.set {"mode":"visual","keep":""}');
  assert.equal(leaf_id("visual_line", "V"), 'mode.set {"mode":"caret","keep":""}');
  assert.equal(leaf_id("visual_line", "y"), 'visual.act {"action":"yank","register":"","prompt":""}');
  assert.equal(leaf_id("visual_line", "o"), 'visual.act {"action":"swap","register":"","prompt":""}');
  assert.equal(leaf_id("visual_line", "/"), leaf_id("visual", "/"));
  assert.equal(leaf_id("visual_line", "n"), "find.next {}");
  assert.equal(leaf_id("visual_line", "j"), leaf_id("visual", "j"));
  for (const mode of ["caret", "visual", "visual_line"] as const) {
    assert.equal(leaf_id(mode, "f", ANY_KEY), 'caret.find {}', mode);
    assert.equal(leaf_id(mode, "T", ANY_KEY), 'caret.find {"direction":"back","till":true}', mode);
    assert.equal(leaf_id(mode, ","), 'caret.move {"unit":"find_repeat","direction":"back","big":false}', mode);
  }
  for (const mode of ["hint", "cmdline", "caret", "visual", "visual_line"] as const) {
    assert.equal(leaf_id(mode, "<Escape>"), "mode.escape {}", mode);
  }
  assert.deepEqual(DEFAULT_KEYMAP.normal?.tp, { id: "tab.pin" });
  assert.equal(DEFAULT_KEYMAP.normal?.tn, undefined);
  assert.equal(DEFAULT_KEYMAP.normal?.["<A-p>"], undefined);
  for (const key of ["<A-ArrowDown>"]) assert.equal(leaf_id("cmdline", key), 'cmdline.next_completion {"into_list":false}', key);
  for (const key of ["<A-ArrowUp>"]) assert.equal(leaf_id("cmdline", key), 'cmdline.prev_completion {"into_list":false}', key);
  // Tab starts list mode on tab rows. The old Alt row keys and Ctrl+Space are gone, with no alias.
  assert.equal(leaf_id("cmdline", "<Tab>"), 'cmdline.next_completion {"into_list":true}');
  assert.equal(leaf_id("cmdline", "<S-Tab>"), 'cmdline.prev_completion {"into_list":true}');
  for (const key of ["<C-Space>", "<A-u>", "<A-x>", "<A-m>", "<A-p>", "<A-c>"]) assert.equal(DEFAULT_KEYMAP.cmdline?.[key], undefined, key);
  assert.equal(leaf_id("list_tab", "x"), 'tab.act {"action":"close"}');
  assert.equal(leaf_id("list_mark", "x"), "mark.delete {}");
  assert.equal(leaf_id("list_quickmark", "x"), "quickmark.delete {}");
  assert.equal(leaf_id("list_session", "x"), "session.delete {}");
  assert.equal(leaf_id("list_session", "r"), "session.rename {}");
  assert.equal(leaf_id("list_workspace", "x"), "workspace.close {}");
  assert.equal(leaf_id("list_workspace", "r"), "workspace.rename {}");
  assert.equal(leaf_id("list_workspace", "n"), "workspace.number {}");
  assert.equal(leaf_id("list_bookmark", "x"), "bookmark.remove {}");
  assert.equal(leaf_id("list_bookmark", "r"), "bookmark.rename {}");
  assert.equal(leaf_id("list_bookmark", "e"), "bookmark.edit_url {}");
  assert.equal(leaf_id("list_bookmark", "M"), "bookmark.move {}");
  assert.equal(leaf_id("list_history", "x"), "history.delete {}");
  assert.equal(leaf_id("list_group", "x"), "tabgroup.close {}");
  assert.equal(leaf_id("list_group", "r"), "tabgroup.name {}");
  assert.equal(leaf_id("list_window", "x"), "window.close {}");
  assert.equal(leaf_id("list_tab", "m"), 'tab.act {"action":"mute"}');
  assert.equal(leaf_id("list_tab", "p"), 'tab.act {"action":"pin"}');
  assert.equal(leaf_id("list_tab", "u"), 'tab.act {"action":"unload"}', "u only unloads");
  assert.equal(leaf_id("list_tab", "U"), 'tab.act {"action":"load"}');
  assert.equal(leaf_id("list_tab", "c"), 'tab.act {"action":"reopen"}', "c in list mode reopens any number of tabs");
  assert.equal(leaf_id("list_tab", "g", "a"), 'tab.act {"action":"group"}');
  assert.equal(leaf_id("list_tab", "w", "m"), 'tab.act {"action":"workspace"}');
  assert.equal(leaf_id("list", "g", "g"), 'list.move {"to":"first"}');
  // The list leaves and the range's leaves come from one table of verbs: a verb has the same action and args in both.
  const verb_args = (mode: "list_tab" | "tab_visual", keys: string[]) => {
    let node: { children?: Record<string, unknown>; steps?: { invocation: { id: string; args?: Record<string, unknown> } }[] } | undefined = compiled.modes[mode];
    for (const token of keys) node = node?.children?.[token] as typeof node;
    const step = node?.steps?.find((one) => one.invocation.id === "tab.act");
    assert.ok(step, `${mode} ${keys.join("")} runs tab.act`);
    return step.invocation.args;
  };
  for (const keys of [["d"], ["x"], ["p"], ["m"], ["r"], ["R"], ["u"], ["U"], ["g", "a"], ["g", "A"], ["g", "d"], ["g", "w"], ["y", "y"], ["y", "m"], ["y", "o"], ["y", "t"], ["w", "n"], ["w", "m"], ["W", "a"], ["W", "D"], ["b", "a"], ["b", "A"], ["b", "d"]]) {
    assert.deepEqual(verb_args("list_tab", keys), verb_args("tab_visual", keys), keys.join(""));
  }
  assert.equal(leaf_id("list", "<Space>"), 'list.select {"action":"toggle"}');
  assert.equal(leaf_id("list", "<C-[>"), "mode.escape {}", "Ctrl+[ takes the Escape step in list mode");
  for (const [key, action] of [["v", "range"], ["V", "unmark_range"], ["<C-a>", "all"], ["<C-r>", "invert"]] as const) {
    assert.equal(leaf_id("list", key), `list.select {"action":"${action}"}`, key);
    assert.equal(DEFAULT_KEYMAP.list_tab?.[key], undefined, `${key} comes to list_tab through its parent`);
  }
  assert.deepEqual(DEFAULT_KEYMAP.mode_parents?.list_tab, { parent: "list" });
});

test("no default binds a command that does not exist", () => {
  assert.deepEqual(missing_ids, []);
});

test("every command has a one-line description that ends with a period", () => {
  for (const command of registry.list()) {
    assert.match(command.intent, /^[^\r\n]*\.$/, command.id);
  }
});

test("the default keymap names places and hint actions by the new words", () => {
  const old_words = ["current", "new_tab", "new_window"];
  // The item keys have a direction named current, which is no place of a hint.
  const written = JSON.stringify(DEFAULT_KEYMAP).replaceAll('"direction":"current"', "");
  for (const word of old_words) assert.ok(!written.includes(`"${word}"`), word);
});

test("every default group name labels a real group, so a typo cannot go quiet", () => {
  const { compiled } = compile(DEFAULT_KEYMAP);
  const labeled: string[] = [];
  const walk = (node: TreeBranch, path: string) => {
    for (const [token, child] of Object.entries(node.children)) {
      if (child.kind !== "branch") continue;
      if (child.label) labeled.push(path + token);
      walk(child, path + token);
    }
  };
  for (const root of Object.values(compiled.modes)) walk(root, "");
  for (const prefix of Object.keys(DEFAULT_KEYMAP.group_names ?? {})) {
    if (!["s", "S", "c", "C"].includes(prefix)) assert.ok(labeled.includes(prefix), prefix);
  }
  assert.ok(!compiled.modes.normal?.children.g || (compiled.modes.normal.children.g as TreeBranch).label === "Go");
});

test("the [ and ] groups are named and bind the pairs that reuse existing commands", () => {
  assert.deepEqual([DEFAULT_KEYMAP.group_names?.["["], DEFAULT_KEYMAP.group_names?.["]"], DEFAULT_KEYMAP.group_names?.["<"], DEFAULT_KEYMAP.group_names?.[">"]], ["Previous", "Next", "Move Left", "Move Right"]);
  const normal = DEFAULT_KEYMAP.normal!;
  const bound = (key: string) => ({ id: (normal[key] as { id: string }).id, args: (normal[key] as { args?: unknown }).args });
  assert.deepEqual(bound("[g"), { id: "tabgroup.prev", args: undefined });
  assert.deepEqual(bound("]g"), { id: "tabgroup.next", args: undefined });
  assert.deepEqual(bound("[t"), { id: "tab.prev", args: undefined });
  assert.deepEqual(bound("]t"), { id: "tab.next", args: undefined });
  assert.deepEqual(bound("[T"), { id: "tab.goto", args: { index: 1 } });
  assert.deepEqual(bound("]T"), { id: "tab.goto", args: { index: -1 } });
  assert.deepEqual(bound("[j"), { id: "page.jump", args: { direction: "older" } });
  assert.deepEqual(bound("]j"), { id: "page.jump", args: { direction: "newer" } });
  assert.deepEqual(bound("[v"), { id: "media.act", args: { action: "skip", value: "previous" } });
  assert.deepEqual(bound("]v"), { id: "media.act", args: { action: "skip", value: "next" } });
  assert.deepEqual(bound("[l"), { id: "page.focus_link", args: { direction: "prev" } });
  assert.deepEqual(bound("]l"), { id: "page.focus_link", args: { direction: "next" } });
});

test("no default key searches the web: search keys come from the user's engines, and `sh` is the one page search", () => {
  const normal = Object.keys(DEFAULT_KEYMAP.normal ?? {});
  assert.deepEqual(normal.filter((key) => key.startsWith("s") || key === "ri"), ["sh"]);
  assert.equal(DEFAULT_KEYMAP.group_names?.sG, undefined);
});

test("a search binding on the selection opens the command line when nothing is selected", async () => {
  const { create_router } = await import("../../src/background/router.ts");
  const { no_repeat_memory } = await import("../../src/background/repeat_memory.ts");
  const log: string[] = [];
  const router = create_router({
    get_command: (id) => registry.get(id),
    get_enum_sources: async () => ({ search_engines: ["github.repo"] }),
    active_tab: async () => ({ tab_id: 3, window_id: 1, url: "https://github.com/a/b" }),
    get_tab: async () => undefined,
    has_content_script: async () => true,
    ask_selection: async () => "",
    runs_with_empty: async () => false,
    is_other_addon_page: () => false,
    read_clipboard: async () => "",
    read_offset: async () => undefined,
    record_jump: async () => undefined,
    bookmark_title: async () => undefined,
    search_query: async () => undefined,
    has_permission: async () => true,
    send_to_tab: async () => undefined,
    open_cmdline: async (_tab, _frame, text) => void log.push(text),
    show_refusal: async () => undefined,
    is_disabled: async () => false,
    repeat_memory: no_repeat_memory,
  });
  const binding = { id: "open.search", args: { query: { from: "selection" } } };
  await router.run({ invocations: [binding], mode: "normal", may_prompt: true });
  assert.deepEqual(log, ["search "]);
});

test("a prompt binding with a bad fixed arg is skipped with a warning", () => {
  const { warnings } = compile({ normal: { "q1": { id: "open.url", args: { where: "bogus" }, prompt: { param: "url" } }, "q2": { id: "open.url", args: { where: "tab" }, prompt: { param: "url" } } } } as KeymapConfig);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /skipped "q1".*where/);
});


test("`.` repeats the last command", () => {
  assert.deepEqual((DEFAULT_KEYMAP.normal as Record<string, unknown>)["."], { id: "command.repeat" });
});

test("the generated search and container keys compile against the full registry with no warnings", () => {
  const config = { ...empty_config(), keymap: { search_keys: { a: "arch" }, container_keys: { a: "Family" } } };
  const { warnings, compiled } = compile_config({
    config,
    default_keymap: DEFAULT_KEYMAP,
    get_command: (id) => registry.get(id),
    enum_sources: { search_engines: ["arch", "site"], containers: ["Family"] },
  });
  assert.deepEqual(warnings, []);
  for (const prefix of ["s", "S", "c", "C"]) assert.ok((compiled.modes.normal!.children[prefix] as TreeBranch).children.a, `${prefix}a is bound`);
});

test("the frames filter defaults to the focus action, and ;ff and gF are bound", () => {
  const hint = registry.get("hint.run")!;
  const action_of = (args: Record<string, unknown>) => (check_args(hint, args) as { args: Record<string, unknown> }).args.action;
  assert.equal(action_of({ filter: "frames" }), "focus");
  assert.equal(action_of({ filter: "frames", action: "tab" }), "tab");
  assert.equal(action_of({ filter: "links" }), "here");
  const normal = DEFAULT_KEYMAP.normal as Record<string, { id: string; args?: unknown; label?: string }>;
  assert.equal(normal[";f"], undefined);
  assert.deepEqual(normal[";ff"], { id: "hint.run", args: { filter: "frames" }, label: "Focus frame" });
  assert.equal(normal.gF!.id, "frame.exit");
  assert.equal(registry.get("frame.exit")!.label, "Focus top page");
});

test("hint modifier variants whose action needs another filter are not bound", () => {
  const { compiled } = compile(DEFAULT_KEYMAP);
  const is_bound = (keys: string) => {
    let node: TreeBranch | undefined = compiled.modes.normal as unknown as TreeBranch;
    for (const key of keys) node = node?.children?.[key] as TreeBranch | undefined;
    return node !== undefined;
  };
  const hidden = [";Bf", ";Bb", ";Bt", ";Bi", ";nb", ";nt", ";ni", ";yB", ";yp", ";YI", ";Yf", ";Ym", ";Yi", ";Yl", ";Yt", ";Ya"];
  const valid = [";Bl", ";BI", ";Bm", ";fl", ";fI", ";nl", ";yl", ";yI", ";yi", ";yf", ";ym", ";yt", ";yc", ";yh", ";rb", ";hb", ";xi"];
  for (const keys of hidden) assert.equal(is_bound(keys), false, `${keys} is bound`);
  for (const keys of valid) assert.equal(is_bound(keys), true, `${keys} is missing`);
});

test("the cmdline keys are single tokens and the selection keys each have one binding, so none shadows another", () => {
  const cmdline = DEFAULT_KEYMAP.cmdline ?? {};
  for (const key of Object.keys(cmdline)) assert.match(key, /^<[^<>]+>$/, key);
  const letters = ["x", "m", "p", "u", "c"];
  const list_tab = DEFAULT_KEYMAP.list_tab ?? {};
  for (const key of letters) assert.ok(!Array.isArray(list_tab[key]), key);
  assert.equal(new Set(letters.map((key) => JSON.stringify(list_tab[key]))).size, letters.length);
});

test("a user key that extends a real default leaf drops it with one warning", () => {
  const { warnings, compiled } = compile_config({
    config: { ...empty_config(), keymap: { normal: { gtx: { id: "tab.close" } } } },
    default_keymap: DEFAULT_KEYMAP,
    get_command: (id) => registry.get(id),
    enum_sources: { search_engines: ["site"], containers: [] },
  });
  assert.deepEqual(warnings, ['normal: dropped default keys that your keys extend: "gt" by gtx']);
  const t = (compiled.modes.normal!.children["g"] as TreeBranch).children["t"]!;
  assert.equal(t.kind, "branch");
});

const gt_prefix_config = (keymap: KeymapConfig) => ({
  config: { ...empty_config(), keymap, settings: { container_prefixes: { reopen: "gt", tab: "gT" }, search_prefixes: { here: "gt", tab: "gT" } } },
  default_keymap: DEFAULT_KEYMAP,
  get_command: (id: string) => registry.get(id),
  enum_sources: { search_engines: ["site"], containers: ["Work"] },
});

test("a container key that extends a real default leaf drops it", () => {
  const { compiled, warnings } = compile_config(gt_prefix_config({ container_keys: { x: "Work" } }));
  assert.equal(warnings.length, 1);
  assert.equal(((compiled.modes.normal!.children["g"] as TreeBranch).children["t"] as { kind: string }).kind, "branch");
});

test("a search key for an unknown engine leaves the default it would extend", () => {
  const { compiled } = compile_config(gt_prefix_config({ search_keys: { x: "nope" } }));
  assert.equal(((compiled.modes.normal!.children["g"] as TreeBranch).children["t"] as { kind: string }).kind, "leaf");
});

const live_of = (tree: TreeBranch, key: string) => ((tree.children[key] as TreeBranch).children[LIVE_KEY] as { steps: { invocation: { id: string; args?: Record<string, unknown> }; runs_in: string; count_rule: string }[] }).steps[0]!;

test("every caret find key carries a live repeat: f and t as ; and F and T as ,", () => {
  const { compiled } = compile(DEFAULT_KEYMAP);
  for (const mode of ["caret", "visual", "visual_line"] as const) {
    const tree = compiled.modes[mode]!;
    for (const [key, direction] of [["f", "forward"], ["t", "forward"], ["F", "back"], ["T", "back"]] as const) {
      const step = live_of(tree, key);
      assert.deepEqual(step.invocation, { id: "caret.move", args: { unit: "find_repeat", direction, big: false } }, `${mode} ${key}`);
      assert.equal(step.count_rule, "repeat");
      assert.equal(step.runs_in, "content");
    }
  }
  assert.equal((compiled.modes.caret!.children.l as { kind: string }).kind, "leaf");
});

test("a remapped find key gets its live repeat from the binding, not from its letter", () => {
  const { compiled } = compile({ caret: { q: { id: "caret.find", args: { direction: "back" } }, z: { id: "caret.find" }, f: { id: "caret.move", args: { unit: "char" } } } } as KeymapConfig);
  const tree = compiled.modes.caret!;
  assert.equal(live_of(tree, "q").invocation.args!.direction, "back");
  assert.equal(live_of(tree, "z").invocation.args!.direction, "forward");
  assert.equal((tree.children.f as { kind: string }).kind, "leaf");
});

test("which-key lists one <key> row under a find key and skips its live repeat", () => {
  const { compiled } = compile(DEFAULT_KEYMAP);
  const panel = panel_after_prefix(compiled.modes.caret, ["f"], (id) => registry.get(id) as never);
  assert.deepEqual(panel.rows.map((row) => row.keys), ["<key>"]);
});

test("which-key rows for the guarded tree keys carry their chain, and the unguarded align keys carry none", () => {
  const { compiled } = compile(DEFAULT_KEYMAP);
  const rows = panel_after_prefix(compiled.modes.item, ["z"], (id) => registry.get(id) as never).rows;
  const guarded = rows.filter((row) => row.chain);
  assert.deepEqual(guarded.map((row) => row.keys).sort(), ["a", "c", "o"]);
  for (const row of guarded) assert.equal(row.chain?.when_present, "[role=tree]:focus-within", row.keys);
  assert.deepEqual(rows.filter((row) => !row.chain).map((row) => row.keys).sort(), ["b", "t", "z"]);
  const h = panel_after_prefix(compiled.modes.item, [], (id) => registry.get(id) as never).rows.find((row) => row.keys === "h");
  assert.equal(h?.chain?.otherwise?.label, "Item to the left, or scroll left");
});

test("the e group is named Pane and binds the split commands that gp and gP also reach, and the module pane calls", () => {
  assert.equal(DEFAULT_KEYMAP.group_names?.e, "Pane");
  const normal = DEFAULT_KEYMAP.normal! as Record<string, { id: string; args?: Record<string, unknown> }>;
  assert.deepEqual([normal.ep!.id, normal.es!.id], ["tab.split_other", "tab.split_swap"]);
  const keys = Object.keys(normal).filter((key) => key.startsWith("e"));
  assert.deepEqual(keys.sort(), ["eD", "eH", "eJ", "eL", "eN", "ee", "e<", "e>", "e-", "e+", "e=", "eh", "ej", "ek", "el", "ep", "es", "eu", "ex", "eo", "en"].sort());
  const bound = (key: string) => `${normal[key]!.id} ${JSON.stringify(normal[key]!.args ?? {})}`;
  assert.equal(bound("en"), 'pane.split {"with":"new"}');
  assert.equal(bound("eN"), 'pane.split {"with":"next"}');
  assert.equal(bound("e<"), 'pane.resize {"direction":"narrow"}');
  assert.equal(bound("e>"), 'pane.resize {"direction":"widen"}');
  assert.equal(bound("e-"), 'pane.resize {"direction":"shorter"}');
  assert.equal(bound("e+"), 'pane.resize {"direction":"taller"}');
  assert.equal(bound("ej"), 'pane.focus_side {"direction":"down"}');
  assert.equal(bound("ek"), 'pane.focus_side {"direction":"up"}');
  assert.equal(bound("ee"), 'pane.focus {"region":"sidebar"}');
  assert.equal(bound("e="), "pane.equalize {}");
  assert.equal(bound("eh"), 'pane.focus_side {"direction":"left"}');
  assert.equal(bound("el"), 'pane.focus_side {"direction":"right"}');
  assert.equal(bound("eH"), 'pane.move {"direction":"left"}');
  assert.equal(bound("eL"), 'pane.move {"direction":"right"}');
  assert.equal(bound("eJ"), 'pane.move {"direction":"down"}');
  assert.equal(normal.eK, undefined);
});

test("the sidebar mode binds the keys of the browser module, and ,e focuses the sidebar through the pane command", () => {
  const sidebar = DEFAULT_KEYMAP.sidebar! as Record<string, { id: string }>;
  assert.deepEqual(Object.entries(sidebar).map(([key, binding]) => `${key} ${binding.id}`), [
    "j sidebar.down",
    "k sidebar.up",
    "gg sidebar.first",
    "G sidebar.last",
    "<Enter> sidebar.open",
    "l sidebar.expand",
    "h sidebar.collapse",
    "d sidebar.duplicate",
    "x sidebar.close_item",
    "D sidebar.inert",
    "/ sidebar.filter",
    "<Escape> sidebar.leave",
    "v sidebar.visual",
    "n sidebar.find_next",
    "N sidebar.find_prev",
    "<Space> sidebar.select",
    "J sidebar.move_down",
    "K sidebar.move_up",
    "M sidebar.drop",
  ]);
  const normal = DEFAULT_KEYMAP.normal! as Record<string, { id: string; args?: Record<string, unknown> }>;
  assert.deepEqual(normal[",e"], { id: "pane.focus", args: { region: "sidebar" }, label: "Focus the sidebar" });
  assert.deepEqual(registry.get("pane.focus")?.runs_in, "background");
});

test("the default keymap gives the browser module one sidebar row per sidebar key", () => {
  const { compiled } = compile(DEFAULT_KEYMAP);
  const rows = sidebar_rows_of(compiled, (id, args) => {
    const command = registry.get(id);
    const checked = command && check_args(command, args);
    return checked?.ok ? checked.args : undefined;
  });
  // A module without the `strip_find` feature gets neither n nor N.
  assert.ok(!rows.some((row) => row.id.startsWith("sidebar.find_")));
  const with_find = sidebar_rows_of(compiled, (id, args) => {
    const command = registry.get(id);
    const checked = command && check_args(command, args);
    return checked?.ok ? checked.args : undefined;
  }, true);
  assert.deepEqual(with_find.filter((row) => row.id.startsWith("sidebar.find_")).map((row) => `${row.keys.join(" ")} ${row.id}`).sort(), ["N sidebar.find_prev", "n sidebar.find_next"]);
  // A module without the `strip_marks` feature gets none of Space, J and K, so it keeps its whole table.
  const select_ids = ["sidebar.select", "sidebar.move_down", "sidebar.move_up"];
  assert.ok(!rows.some((row) => select_ids.includes(row.id)) && !with_find.some((row) => select_ids.includes(row.id)));
  const with_select = sidebar_rows_of(compiled, (id, args) => {
    const command = registry.get(id);
    const checked = command && check_args(command, args);
    return checked?.ok ? checked.args : undefined;
  }, false, true);
  assert.deepEqual(with_select.filter((row) => select_ids.includes(row.id)).map((row) => `${row.keys.join(" ")} ${row.id}`).sort(), ["<Space> sidebar.select", "J sidebar.move_down", "K sidebar.move_up"]);
  assert.deepEqual(rows.map((row) => `${row.keys.join(" ")} ${row.id}`).sort(), [
    "<Enter> sidebar.open",
    "<Escape> sidebar.leave",
    "G sidebar.last",
    "d sidebar.close_item",
    "g g sidebar.first",
    "h sidebar.collapse",
    "j sidebar.down",
    "k sidebar.up",
    "l sidebar.expand",
    "/ sidebar.filter",
    "v sidebar.visual",
    "x sidebar.close_item",
    "D sidebar.inert",
  ].sort());
  // A module without the `strip_tab_keys` feature cannot duplicate, so d keeps the close it had. D does nothing with any module.
  const with_tab_keys = sidebar_rows_of(compiled, (id, args) => {
    const command = registry.get(id);
    const checked = command && check_args(command, args);
    return checked?.ok ? checked.args : undefined;
  }, false, false, true);
  const tab_key_rows = (table: typeof rows) => table.filter((row) => ["d", "x", "D"].includes(row.keys.join(" "))).map((row) => `${row.keys.join(" ")} ${row.id}`).sort();
  assert.deepEqual(tab_key_rows(rows), ["D sidebar.inert", "d sidebar.close_item", "x sidebar.close_item"]);
  assert.deepEqual(tab_key_rows(with_tab_keys), ["D sidebar.inert", "d sidebar.duplicate", "x sidebar.close_item"]);
  // A module without the `strip_drop` feature gets no M row, so M stays the normal key `quickmark.add` there.
  const real = (id: string, args: Record<string, unknown> | undefined) => {
    const command = registry.get(id);
    const checked = command && check_args(command, args);
    return checked?.ok ? checked.args : undefined;
  };
  const m_rows = (table: typeof rows) => table.filter((row) => row.keys.join(" ") === "M").map((row) => row.id);
  assert.deepEqual(m_rows(sidebar_rows_of(compiled, real, true, true, true)), []);
  assert.deepEqual(m_rows(sidebar_rows_of(compiled, real, true, true, true, true)), ["sidebar.drop"]);
  assert.equal((DEFAULT_KEYMAP.normal as Record<string, { id: string }>)["M"]!.id, "quickmark.add");
});

test("which-key reads Focus left and Focus right for eh and el", () => {
  const { compiled } = compile(DEFAULT_KEYMAP);
  const rows = panel_after_prefix(compiled.modes.normal, ["e"], (id) => registry.get(id) as never).rows;
  assert.equal(rows.find((row) => row.keys === "h")?.command, "Focus left");
  assert.equal(rows.find((row) => row.keys === "l")?.command, "Focus right");
  assert.equal(rows.find((row) => row.keys === "j")?.command, "Focus down");
  assert.equal(rows.find((row) => row.keys === "k")?.command, "Focus up");
  assert.equal(rows.find((row) => row.keys === "e")?.command, "Focus sidebar");
  assert.equal(rows.find((row) => row.keys === "D")?.command, "Focus DevTools");
  assert.equal(rows.find((row) => row.keys === "h")!.description, "Focus the nearest pane on that side. Needs the browser module.");
});

test("which-key reads Move left, Move right and Dock DevTools at the bottom for eH, eL and eJ, and eK stays free", () => {
  const { compiled } = compile(DEFAULT_KEYMAP);
  const rows = panel_after_prefix(compiled.modes.normal, ["e"], (id) => registry.get(id) as never).rows;
  assert.equal(rows.find((row) => row.keys === "H")?.command, "Move left");
  assert.equal(rows.find((row) => row.keys === "L")?.command, "Move right");
  assert.equal(rows.find((row) => row.keys === "J")?.command, "Dock DevTools at the bottom");
  assert.equal(rows.find((row) => row.keys === "K"), undefined);
});

// A user key that the compile refuses must leave the shorter default key it extends in place. Each case binds default `j` and user `jx`, and `jx` is refused for a different reason.
const refused_user_key_cases = [
  { name: "a wrong mode", mode: "ignore", user: { id: "only.normal" }, default_id: "any.mode" },
  { name: "a devtools key", mode: "devtools", user: { id: "any.mode" }, user_key: "j<Enter>", default_id: "any.mode", mode_list: ["normal", "devtools"] as ("normal" | "devtools")[] },
  { name: "a prompt naming no param", mode: "normal", user: { id: "any.mode", prompt: { param: "nope" } }, default_id: "any.mode" },
  { name: "a captured key in a browser shortcut", mode: "browser", user: { id: "find.key", args: { other: "a" } }, default_id: "any.mode" },
];

for (const { name, mode, user, user_key = "jx", default_id, mode_list } of refused_user_key_cases) {
  test(`a user key refused for ${name} keeps the default key it extends`, () => {
    const { registry: fake } = make_fake({
      "any.mode": { label: "Any", intent: "x", runs_in: "background", modes: mode_list ?? (["normal", "ignore"] as ("normal" | "ignore")[]), run: () => {} },
      "only.normal": { label: "Only", intent: "x", runs_in: "background", run: () => {} },
      "find.key": { label: "Find", intent: "x", runs_in: "background", params: [{ name: "char", type: "key" as const }, { name: "other", type: "enum" as const, values: ["a"] }], run: () => {} },
    });
    const { compiled, warnings } = compile_config({
      config: { ...empty_config(), keymap: { [mode]: { [user_key]: user } } } as never,
      default_keymap: { [mode]: { j: { id: default_id } } } as never,
      get_command: (id) => fake.get(id),
      enum_sources: { search_engines: [], containers: [] },
    });
    assert.equal(compiled.modes[mode as "normal"]!.children.j?.kind, "leaf");
    assert.ok(warnings.some((warning) => warning.includes("skipped")));
    assert.ok(!warnings.some((warning) => warning.includes("dropped default keys")));
  });
}
