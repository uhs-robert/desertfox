import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compile_keymap,
  create_matcher,
  event_to_token,
  physical_token,
  is_chord,
  parse_sequence,
  to_firefox_shortcut,
} from "../src/shared/keys/index.ts";
import type { KeyEventLike } from "../src/shared/keys/index.ts";
import type { CompiledKeymap, KeymapConfig, TreeLeaf } from "../src/shared/index.ts";
import { capture_branch } from "../src/shared/prefix_tree.ts";
import { with_resolved_modes } from "../src/shared/keys/mode_parents.ts";
import { default_layer_of, merge_keymaps } from "../src/background/keymap_merge.ts";

const tokens_of = (sequence: string) => parse_sequence(sequence).tokens;

const press = (key: string, mods: Partial<KeyEventLike> = {}): KeyEventLike => ({
  key,
  code: "",
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

test("parse real key sequences", () => {
  assert.deepEqual(tokens_of("gx0"), ["g", "x", "0"]);
  assert.deepEqual(tokens_of("gx$"), ["g", "x", "$"]);
  assert.deepEqual(tokens_of("<<"), ["<", "<"]);
  assert.deepEqual(tokens_of(">>"), [">", ">"]);
  assert.deepEqual(tokens_of("<AC-Escape>"), ["<AC-Escape>"]);
  assert.deepEqual(tokens_of("<CA-Escape>"), ["<AC-Escape>"]);
  assert.deepEqual(tokens_of("<AC-`>"), ["<AC-`>"]);
  assert.deepEqual(tokens_of("<S-Insert>"), ["<S-Insert>"]);
  assert.deepEqual(tokens_of("<C-[>"), ["<C-[>"]);
  assert.deepEqual(tokens_of("<F1>"), ["<F1>"]);
  assert.deepEqual(tokens_of("<A-,>"), ["<A-,>"]);
  assert.deepEqual(tokens_of("sgth"), ["s", "g", "t", "h"]);
  assert.deepEqual(tokens_of("<C-x>g;,^"), ["<C-x>", "g", ";", ",", "^"]);
});

test("shift on a letter without other modifiers is the capital letter", () => {
  assert.deepEqual(tokens_of("<S-j>"), ["J"]);
  assert.deepEqual(tokens_of("J"), ["J"]);
  assert.deepEqual(tokens_of("<C-J>"), ["<C-j>"]);
  assert.deepEqual(tokens_of("<CS-j>"), ["<CS-j>"]);
});

test("notation errors", () => {
  assert.ok(parse_sequence("").error);
  assert.ok(parse_sequence("<S-1>").error);
  assert.ok(parse_sequence("g x").error);
});

test("event to token", () => {
  assert.equal(event_to_token(press("j")), "j");
  assert.equal(event_to_token(press("J", { shiftKey: true })), "J");
  assert.equal(event_to_token(press("$", { shiftKey: true })), "$");
  assert.equal(event_to_token(press("<", { shiftKey: true })), "<");
  assert.equal(event_to_token(press("j", { altKey: true })), "<A-j>");
  assert.equal(event_to_token(press("J", { altKey: true, shiftKey: true })), "<AS-j>");
  assert.equal(event_to_token(press("x", { ctrlKey: true })), "<C-x>");
  assert.equal(event_to_token(press("[", { ctrlKey: true })), "<C-[>");
  assert.equal(event_to_token(press("!", { ctrlKey: true, shiftKey: true })), "<C-!>");
  assert.equal(event_to_token(press("Escape")), "<Escape>");
  assert.equal(event_to_token(press("Escape", { shiftKey: true })), "<S-Escape>");
  assert.equal(event_to_token(press("Escape", { altKey: true, ctrlKey: true })), "<AC-Escape>");
  assert.equal(event_to_token(press("Insert", { shiftKey: true })), "<S-Insert>");
  assert.equal(event_to_token(press("F1")), "<F1>");
  assert.equal(event_to_token(press(" ")), "<Space>");
  assert.equal(event_to_token(press("Shift", { shiftKey: true })), null);
  assert.equal(event_to_token(press("Dead")), null);
});

test("chords on another script fall back to the physical letter", () => {
  assert.equal(event_to_token(press("в", { ctrlKey: true, code: "KeyD" })), "<C-d>");
  assert.equal(event_to_token(press("в", { code: "KeyD" })), "в");
});

test("layout fallback: a Cyrillic letter on a Latin key", () => {
  const { compiled } = compile({ normal: { j: { id: "scroll.down" }, J: { id: "scroll.top" }, "<C-d>": { id: "scroll.half" } } });
  const matcher = create_matcher(compiled);
  const cyrillic = (key: string, code: string, shiftKey = false) => press(key, { code, shiftKey });
  // The typed letter binds nothing, so the physical key stands in.
  assert.equal(physical_token(cyrillic("о", "KeyJ")), "j");
  assert.equal(physical_token(cyrillic("О", "KeyJ", true)), "J");
  assert.equal(matcher.binds_after_("normal", [], event_to_token(cyrillic("о", "KeyJ"))!), false);
  assert.equal(matcher.binds_after_("normal", [], physical_token(cyrillic("о", "KeyJ"))!), true);
  // A typed character that binds something stays: nothing asks for the physical key.
  assert.equal(matcher.binds_after_("normal", [], event_to_token(cyrillic("j", "KeyJ"))!), true);
  assert.equal(physical_token(cyrillic("j", "KeyJ")), null);
  // Greek and Hebrew letters, and keys that are not letters, have the same rule.
  assert.equal(physical_token(cyrillic("ξ", "KeyJ")), "j");
  assert.equal(physical_token(cyrillic("ח", "KeyJ")), "j");
  assert.equal(physical_token(cyrillic("ش", "KeyA")), "a");
  // A Latin letter outside ASCII is a Latin layout's own key, so it never swaps.
  assert.equal(physical_token(cyrillic("ı", "KeyI")), null);
  assert.equal(physical_token(cyrillic("ß", "KeyS")), null);
  assert.equal(physical_token(cyrillic("Enter", "Enter")), null);
  assert.equal(physical_token(cyrillic("1", "Digit1")), null);
});

test("event token equals the parsed notation token", () => {
  const cases: [string, KeyEventLike][] = [
    ["<A-j>", press("j", { altKey: true })],
    ["<AC-Escape>", press("Escape", { altKey: true, ctrlKey: true })],
    ["<AC-`>", press("`", { altKey: true, ctrlKey: true })],
    ["J", press("J", { shiftKey: true })],
    ["<C-[>", press("[", { ctrlKey: true })],
    ["<Space>", press(" ")],
  ];
  for (const [sequence, event] of cases) assert.deepEqual(tokens_of(sequence), [event_to_token(event)]);
});

const resolve = (id: string) =>
  id.startsWith("bad.") ? undefined : { runs_in: id.startsWith("scroll") ? ("content" as const) : ("background" as const), label: id.toUpperCase(), count: "ignore" as const };

const compile = (keymap: KeymapConfig, settings = {}) => compile_keymap(keymap, settings, resolve);

test("the compiler carries a set grab_step_px into the keymap", () => {
  assert.equal(compile({ normal: {} }, { grab_step_px: 12 }).compiled.grab_step_px, 12);
});

test("compiler builds the tree with steps, runs_in and label", () => {
  const { compiled, warnings } = compile({
    normal: { gg: { id: "scroll.to" }, "gx$": [{ id: "tab.a" }, { id: "scroll.b" }] },
    browser: { "<A-j>": { id: "tab.next" } },
  });
  assert.deepEqual(warnings, []);
  const g = compiled.modes.normal!.children["g"]!;
  assert.equal(g.kind, "branch");
  const gg = g.kind === "branch" ? g.children["g"] : undefined;
  assert.deepEqual(gg, { kind: "leaf", label: "SCROLL.TO", steps: [{ invocation: { id: "scroll.to" }, runs_in: "content", count_rule: "ignore" }] });
  assert.ok(compiled.modes.browser!.children["<A-j>"]);
  assert.equal(compiled.modes.insert, undefined);
  assert.equal(compiled.which_key_delay_ms, 300);
  assert.equal(compiled.toast_ms, 3000);
  assert.equal(compiled.grab_step_px, 3);
  assert.equal(compiled.toast_error_ms, 6000);
  assert.equal(compiled.mode_indicator, "always");
});

test("the compiled keymap carries bridge only when the setting is on", () => {
  assert.equal("bridge" in compile({}).compiled, false);
  assert.equal("bridge" in compile({}, { bridge: false }).compiled, false);
  assert.equal(compile({}, { bridge: true }).compiled.bridge, true);
});

test("the compiled keymap carries bridge_share_tabs only when the bridge is on as well", () => {
  assert.equal("bridge_share_tabs" in compile({}).compiled, false);
  assert.equal("bridge_share_tabs" in compile({}, { bridge_share_tabs: true }).compiled, false);
  assert.equal("bridge_share_tabs" in compile({}, { bridge: true }).compiled, false);
  assert.equal(compile({}, { bridge: true, bridge_share_tabs: true }).compiled.bridge_share_tabs, true);
});

test("compiler skips the longer entry when a shorter binding is its prefix", () => {
  const { compiled, warnings } = compile({ normal: { gg: { id: "a.b" }, g: { id: "c.d" }, gz: { id: "e.f" } } });
  assert.equal(warnings.length, 2);
  assert.ok(warnings.every((warning) => warning.includes("already a complete binding")));
  assert.equal(compiled.modes.normal!.children["g"]!.kind, "leaf");
});

test("a user key that extends a default leaf drops the default and warns once", () => {
  const defaults: KeymapConfig = { normal: { sg: { id: "a.b" }, x: { id: "a.b" } } };
  const user: KeymapConfig = { normal: { sgg: { id: "c.d" }, sgd: { id: "c.d" } } };
  const { compiled, warnings } = compile_keymap(merge_keymaps(defaults, user), {}, resolve, undefined, default_layer_of(defaults, user));
  assert.deepEqual(warnings, ['normal: dropped default keys that your keys extend: "sg" by sgg, sgd']);
  const s = compiled.modes.normal!.children["s"] as { children: Record<string, { kind: string; children: Record<string, { kind: string }> }> };
  assert.equal(s.children["g"]!.kind, "branch");
  assert.equal(s.children["g"]!.children["g"]!.kind, "leaf");
  assert.equal(s.children["g"]!.children["d"]!.kind, "leaf");
  assert.equal(compiled.modes.normal!.children["x"]!.kind, "leaf");
});

test("generated search_keys that extend a default leaf drop it", () => {
  const defaults: KeymapConfig = { normal: { s: { id: "a.b" } } };
  const user: KeymapConfig = { search_keys: { g: "github" } };
  const { compiled, warnings } = compile_keymap(merge_keymaps(defaults, user), {}, resolve, undefined, default_layer_of(defaults, user));
  assert.deepEqual(warnings, ['normal: dropped default keys that your keys extend: "s" by sg']);
  assert.equal((compiled.modes.normal!.children["s"] as { children: Record<string, { kind: string }> }).children["g"]!.kind, "leaf");
});

test("a default generated key keeps a default leaf it extends", () => {
  const defaults: KeymapConfig = { normal: { s: { id: "a.b" } }, search_keys: { g: "github" } };
  const { compiled, warnings } = compile_keymap(merge_keymaps(defaults, {}), {}, resolve, undefined, default_layer_of(defaults, {}));
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0]!.includes("already a complete binding"));
  assert.equal(compiled.modes.normal!.children["s"]!.kind, "leaf");
});

test("a null on the default leaf lets the user keys compile with no drop warning", () => {
  const defaults: KeymapConfig = { normal: { sg: { id: "a.b" } } };
  const user: KeymapConfig = { normal: { sg: null, sgg: { id: "c.d" } } };
  const { compiled, warnings } = compile_keymap(merge_keymaps(defaults, user), {}, resolve, undefined, default_layer_of(defaults, user));
  assert.deepEqual(warnings, []);
  assert.equal((compiled.modes.normal!.children["s"] as { children: Record<string, { children: Record<string, { kind: string }> }> }).children["g"]!.children["g"]!.kind, "leaf");
});

test("one warning per mode lists every dropped default", () => {
  const defaults: KeymapConfig = { normal: { sg: { id: "a.b" }, gt: { id: "a.b" } }, visual: { s: { id: "a.b" } } };
  const user: KeymapConfig = { normal: { sgg: { id: "c.d" }, gtx: { id: "c.d" } }, visual: { sx: { id: "c.d" } } };
  const { warnings } = compile_keymap(merge_keymaps(defaults, user), {}, resolve, undefined, default_layer_of(defaults, user));
  assert.deepEqual(warnings, ['normal: dropped default keys that your keys extend: "sg" by sgg; "gt" by gtx', 'visual: dropped default keys that your keys extend: "s" by sx']);
});

test("a default is kept when no user extender can compile", () => {
  const defaults: KeymapConfig = { normal: { sg: { id: "a.b" } } };
  const user: KeymapConfig = { normal: { sgg: { id: "bad.cmd" } } };
  const { compiled } = compile_keymap(merge_keymaps(defaults, user), {}, resolve, undefined, default_layer_of(defaults, user));
  assert.equal(compiled.modes.normal!.children["s"]!.kind, "branch");
  const s = compiled.modes.normal!.children["s"] as { children: Record<string, { kind: string }> };
  assert.equal(s.children["g"]!.kind, "leaf");
});

test("a user key extending a generated default variant replaces it", () => {
  const defaults: KeymapConfig = { normal: { ";l": { id: "a.b" } }, modifiers: { ";r": { rapid: true } } };
  const user: KeymapConfig = { normal: { ";rlx": { id: "c.d" } } };
  const { compiled, warnings } = compile_keymap(merge_keymaps(defaults, user), {}, resolve, undefined, default_layer_of(defaults, user));
  assert.deepEqual(warnings, ['normal: dropped default keys that your keys extend: ";rl" by ;rlx']);
  const rl = (compiled.modes.normal!.children[";"] as { children: Record<string, { kind: string; children: Record<string, { kind: string }> }> }).children["r"]!.children["l"]!;
  assert.equal(rl.kind, "branch");
});

test("a dropped default slot is not refilled by a modifier variant", () => {
  const defaults: KeymapConfig = { normal: { ";I": { id: "a.b" }, ";yI": { id: "a.b" } }, modifiers: { ";y": { copy: true } } };
  const user: KeymapConfig = { normal: { ";yIx": { id: "c.d" } } };
  const { compiled, warnings } = compile_keymap(merge_keymaps(defaults, user), {}, resolve, undefined, default_layer_of(defaults, user));
  assert.deepEqual(warnings, ['normal: dropped default keys that your keys extend: ";yI" by ;yIx']);
  const y = (compiled.modes.normal!.children[";"] as { children: Record<string, { children: Record<string, { kind: string }> }> }).children["y"]!;
  assert.equal(y.children["I"]!.kind, "branch");
});

test("a user leaf shorter than a default group keeps the user key and skips the default ones", () => {
  const defaults: KeymapConfig = { normal: { gg: { id: "a.b" }, gt: { id: "a.b" } } };
  const user: KeymapConfig = { normal: { g: { id: "c.d" } } };
  const { compiled, warnings } = compile_keymap(merge_keymaps(defaults, user), {}, resolve, undefined, default_layer_of(defaults, user));
  assert.equal(warnings.length, 2);
  assert.ok(warnings.every((warning) => warning.includes("already a complete binding")));
  assert.equal(compiled.modes.normal!.children["g"]!.kind, "leaf");
});

test("compiler warns on duplicates, unknown commands and bad notation, and honours null", () => {
  const { compiled, warnings } = compile({
    normal: { J: { id: "a.b" }, "<S-j>": { id: "c.d" }, x: { id: "bad.cmd" }, "<S-1>": { id: "a.b" }, k: null },
  });
  assert.equal(warnings.length, 3);
  assert.ok(warnings.some((warning) => warning.includes('unknown command "bad.cmd"')));
  assert.ok(warnings.some((warning) => warning.includes("<S-1>")));
  assert.equal((compiled.modes.normal!.children["J"] as { steps: { invocation: { id: string } }[] }).steps[0]!.invocation.id, "c.d");
});

test("search_keys and container_keys generate bindings, explicit ones win", () => {
  const { compiled, warnings } = compile({
    search_keys: { a: "arch" },
    container_keys: { a: "Family" },
    normal: { sa: { id: "custom.one" } },
  });
  assert.deepEqual(warnings, []);
  const children = compiled.modes.normal!.children;
  const s = children["s"];
  assert.equal(s?.kind === "branch" && (s.children["a"] as { steps: { invocation: { id: string } }[] }).steps[0]!.invocation.id, "custom.one");
  assert.ok(children["S"] && children["c"] && children["C"]);
});

test("a generated C key asks for the url, prefilled with the current page", () => {
  const { compiled, warnings } = compile({ container_keys: { a: "Family", b: "Work" } });
  assert.deepEqual(warnings, []);
  const c = compiled.modes.normal!.children["C"] as unknown as { children: Record<string, { steps: { invocation: { id: string; args: unknown; prompt: unknown } }[] }> };
  for (const [key, container] of [["a", "Family"], ["b", "Work"]]) {
    const invocation = c.children[key!]!.steps[0]!.invocation;
    assert.equal(invocation.id, "open.url");
    assert.deepEqual(invocation.args, { where: "tab", container });
    assert.deepEqual(invocation.prompt, { param: "url", prefill: { from: "current_url" } });
  }
});

const walk = (matcher: ReturnType<typeof create_matcher>, mode: string, keys: string[]) =>
  keys.map((key) => matcher.feed(mode, key));

const matcher_for = (keymap: KeymapConfig) => create_matcher(compile(keymap).compiled);
const leaf_id = (result: ReturnType<ReturnType<typeof create_matcher>["feed"]>) =>
  result.kind_ === "match" ? result.leaf.steps[0]!.invocation.id : result.kind_;

test("matcher: single key, sequence, pending and mismatch reset", () => {
  const matcher = matcher_for({ normal: { J: { id: "tab.next" }, gg: { id: "scroll.top" }, "g0": { id: "tab.first" } } });
  assert.equal(leaf_id(matcher.feed("normal", "J")), "tab.next");
  assert.equal(matcher.feed("normal", "g").kind_, "pending");
  assert.equal(leaf_id(matcher.feed("normal", "g")), "scroll.top");
  assert.equal(matcher.feed("normal", "g").kind_, "pending");
  assert.equal(matcher.feed("normal", "z").kind_, "no_match");
  assert.equal(leaf_id(matcher.feed("normal", "J")), "tab.next");
  assert.equal(matcher.feed("normal", "g").kind_, "pending");
  assert.equal(leaf_id(matcher.feed("normal", "0")), "tab.first");
  assert.equal(matcher.feed("normal", "q").kind_, "no_match");
});

test("matcher: binds_after_ reads ahead through keys not yet fed and leaves the walk as it was", () => {
  const matcher = matcher_for({ normal: { J: { id: "tab.next" }, zt: { id: "scroll.align" } }, ignore: { "<S-Escape>": { id: "mode.set" } } });
  assert.equal(matcher.binds_after_("normal", [], "J"), true);
  assert.equal(matcher.binds_after_("normal", [], "t"), false);
  assert.equal(matcher.binds_after_("normal", ["z"], "t"), true);
  // A key that breaks the sequence is tried again as a first key, in `feed` too.
  assert.equal(matcher.binds_after_("normal", ["z"], "J"), true);
  assert.equal(matcher.binds_after_("normal", ["z", "q"], "t"), false);
  assert.equal(matcher.binds_after_("normal", [], "3"), true);
  assert.equal(matcher.binds_after_("normal", ["3"], "0"), true);
  assert.equal(matcher.binds_after_("ignore", [], "J"), false);
  assert.equal(matcher.feed("normal", "z").kind_, "pending");
  assert.equal(matcher.binds_after_("normal", [], "t"), true);
  // After a completed binding the mode the keys replay in is unknown.
  assert.equal(matcher.binds_after_("normal", ["J"], "t"), true);
  assert.equal(leaf_id(matcher.feed("normal", "t")), "scroll.align");
  matcher.feed("normal", "z");
  assert.equal(leaf_id(matcher.feed("normal", "J")), "tab.next");
});

test("matcher: counts", () => {
  const matcher = matcher_for({ normal: { J: { id: "tab.next" }, "0": { id: "scroll.left" }, "g0": { id: "tab.first" } } });
  const first = matcher.feed("normal", "3");
  assert.deepEqual([first.kind_, first.kind_ === "pending" && first.count], ["pending", 3]);
  matcher.feed("normal", "1");
  const thirty_one = matcher.feed("normal", "J");
  assert.equal(thirty_one.kind_ === "match" && thirty_one.count, 31);
  assert.equal(leaf_id(matcher.feed("normal", "0")), "scroll.left");
  const ten = walk(matcher, "normal", ["1", "0", "J"]).at(-1)!;
  assert.equal(ten.kind_ === "match" && ten.count, 10);
  const after_g = walk(matcher, "normal", ["2", "g", "0"]).at(-1)!;
  assert.equal(after_g.kind_ === "match" && after_g.count, 2);
  assert.equal(leaf_id(after_g), "tab.first");
});

test("matcher: a bound digit wins at the start, a mismatch drops the count, other modes have no counts", () => {
  const matcher = matcher_for({ normal: { "1": { id: "bound.one" }, J: { id: "tab.next" } }, ignore: { "<S-Escape>": { id: "mode.set" }, "5": { id: "five" } } });
  assert.equal(leaf_id(matcher.feed("normal", "1")), "bound.one");
  matcher.feed("normal", "4");
  assert.equal(matcher.feed("normal", "z").kind_, "no_match");
  const plain = matcher.feed("normal", "J");
  assert.equal(plain.kind_ === "match" && plain.count, undefined);
  assert.equal(leaf_id(matcher.feed("ignore", "5")), "five");
  assert.equal(matcher.feed("hint", "a").kind_, "no_match");
});

test("matcher: caret and visual modes take counts, hint and cmdline modes do not", () => {
  const matcher = matcher_for({ caret: { w: { id: "caret.word" }, "0": { id: "caret.line_start" } }, visual: { w: { id: "visual.word" } }, hint: { w: { id: "hint.w" }, "3": { id: "hint.three" } } });
  const counted = matcher.feed("caret", "3");
  assert.equal(counted.kind_, "pending");
  const word = matcher.feed("caret", "w");
  assert.equal(word.kind_ === "match" && word.count, 3);
  assert.equal(leaf_id(matcher.feed("caret", "0")), "caret.line_start");
  matcher.feed("visual", "1");
  matcher.feed("visual", "2");
  const visual_word = matcher.feed("visual", "w");
  assert.equal(visual_word.kind_ === "match" && visual_word.count, 12);
  assert.equal(leaf_id(matcher.feed("hint", "3")), "hint.three");
});

test("matcher: a mode change resets the walk", () => {
  const matcher = matcher_for({ normal: { gg: { id: "a.b" } }, ignore: { g: { id: "c.d" } } });
  matcher.feed("normal", "g");
  assert.equal(leaf_id(matcher.feed("ignore", "g")), "c.d");
  assert.equal(matcher.feed("normal", "g").kind_, "pending");
});

test("firefox shortcut strings", () => {
  assert.equal(to_firefox_shortcut("<A-j>").shortcut, "Alt+J");
  assert.equal(to_firefox_shortcut("<A-,>").shortcut, "Alt+Comma");
  assert.ok(to_firefox_shortcut("<AC-Escape>").error);
  assert.equal(to_firefox_shortcut("<CS-k>").shortcut, "Ctrl+Shift+K");
  assert.equal(to_firefox_shortcut("<AC-5>").shortcut, "Ctrl+Alt+5");
  assert.equal(to_firefox_shortcut("<A-ArrowDown>").shortcut, "Alt+Down");
  assert.equal(to_firefox_shortcut("<F1>").shortcut, "F1");
  assert.ok(to_firefox_shortcut("j").error);
  assert.ok(to_firefox_shortcut("J").error);
  assert.ok(to_firefox_shortcut("<S-Insert>").error);
  assert.ok(to_firefox_shortcut("<M-j>").error);
  assert.ok(to_firefox_shortcut("<A-j>x").error);
  assert.ok(to_firefox_shortcut("<A-[>").error);
});

test("two notations for the same keys warn and the last one wins", () => {
  const { compiled, warnings } = compile({ normal: { J: { id: "a.b" }, "<S-j>": { id: "c.d" } } });
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0]!.includes('"<S-j>"') && warnings[0]!.includes('"J"'));
  assert.equal((compiled.modes.normal!.children["J"] as { steps: { invocation: { id: string } }[] }).steps[0]!.invocation.id, "c.d");
});

test("a chord is any token with Ctrl, Alt or Meta, alone or with other modifiers", () => {
  for (const token of ["<C-c>", "<A-j>", "<M-v>", "<CS-c>", "<AC-x>", "<ACMS-F5>"]) assert.equal(is_chord(token), true, token);
  for (const token of ["j", "J", "<S-Escape>", "<S-Tab>", "<Escape>", "<ArrowUp>", "<Space>"]) assert.equal(is_chord(token), false, token);
});

test("the compiled keymap carries the which-key skip list as typed tokens, and a bad entry is a warning", () => {
  assert.equal("which_key_skip" in compile({}).compiled, false);
  const { compiled, warnings } = compile({}, { which_key_skip: ["g", "<C-W>", "<S-1>"] });
  assert.deepEqual(compiled.which_key_skip, ["g", "<C-w>"]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /which_key_skip: skipped "<S-1>"/);
});

const HOLD_KEYMAP: KeymapConfig = { normal: { zi: { id: "zoom.in" }, "z<Space>": { id: "z.space" } } };

test("matcher: Space in a group holds it, and each leaf returns to the group", () => {
  const matcher = matcher_for({ normal: { zi: { id: "zoom.in" }, zo: { id: "zoom.out" }, J: { id: "tab.next" } } });
  assert.equal(matcher.feed("normal", "z").kind_, "pending");
  const held = matcher.feed("normal", "<Space>");
  assert.deepEqual([held.kind_, held.kind_ === "pending" && held.held_, held.kind_ === "pending" && held.typed_], ["pending", ["z"], ["z"]]);
  for (const key of ["i", "i", "o"]) {
    const result = matcher.feed("normal", key);
    assert.deepEqual([result.kind_, result.kind_ === "match" && result.held_], ["match", ["z"]]);
  }
  assert.equal(matcher.feed("normal", "i").kind_, "match");
});

test("matcher: a key outside the held group drops the hold and runs as a first key", () => {
  const matcher = matcher_for({ normal: { zi: { id: "zoom.in" }, J: { id: "tab.next" } } });
  walk(matcher, "normal", ["z", "<Space>", "i"]);
  const outside = matcher.feed("normal", "J");
  assert.equal(leaf_id(outside), "tab.next");
  assert.equal(outside.kind_ === "match" && outside.held_, undefined);
  assert.equal(matcher.feed("normal", "i").kind_, "no_match");
});

test("matcher: a second Space ends the hold and is spent, and a Space at the root is no hold", () => {
  const matcher = matcher_for({ normal: { zi: { id: "zoom.in" } } });
  walk(matcher, "normal", ["z", "<Space>"]);
  assert.deepEqual(matcher.feed("normal", "<Space>"), { kind_: "no_match", ended_: true });
  assert.equal(matcher.feed("normal", "i").kind_, "no_match");
  assert.equal(matcher.feed("normal", "<Space>").kind_, "no_match");
});

const RANGE_KEYMAP: KeymapConfig = {
  normal: { zi: { id: "zoom.in" }, J: { id: "tab.next" } },
  tab_visual: { d: { id: "tab.close" }, yy: { id: "tab.copy" }, "<Escape>": { id: "mode.escape" } },
  mode_parents: { tab_visual: { parent: "normal", leave: true } },
};

test("matcher: in a tab range a key a group does not bind is spent, not retried as a first key", () => {
  const matcher = matcher_for(RANGE_KEYMAP);
  matcher.feed("tab_visual", "y");
  assert.deepEqual(matcher.feed("tab_visual", "d"), { kind_: "no_match", ended_: true });
  assert.equal(leaf_id(matcher.feed("tab_visual", "d")), "tab.close", "the walk is back at the root");
  matcher.feed("tab_visual", "y");
  assert.deepEqual(matcher.feed("tab_visual", "<Escape>"), { kind_: "no_match", ended_: true });
  assert.equal(leaf_id(matcher.feed("tab_visual", "<Escape>")), "mode.escape", "the second Escape ends the range");
  assert.equal(matcher.binds_after_("tab_visual", ["y"], "d"), true, "a spent key counts as bound, so a loading page holds it");
  assert.equal(leaf_id(matcher.feed("tab_visual", "y")), "pending");
});

test("matcher: in a tab range a normal leaf still runs behind the leave step, and a stray key after its prefix is spent", async () => {
  await import("../src/background/command_modules.ts");
  const { compile_config } = await import("../src/background/compile.ts");
  const { empty_config } = await import("../src/shared/config/config_load.ts");
  const { DEFAULT_KEYMAP } = await import("../src/shared/keys/default_keymap.ts");
  const { registry } = await import("../src/shared/registry/builtin.ts");
  const { compiled } = compile_config({ config: empty_config(), default_keymap: DEFAULT_KEYMAP, get_command: (id) => registry.get(id), enum_sources: { search_engines: [], containers: [] } });
  const matcher = create_matcher(with_resolved_modes(compiled));
  matcher.feed("tab_visual", "g");
  const leaf = matcher.feed("tab_visual", "t");
  assert.ok(leaf.kind_ === "match" && leaf.leaf.steps.some((step) => step.leave), "gt is no leaf behind the leave step");
  matcher.feed("tab_visual", "w");
  assert.deepEqual(matcher.feed("tab_visual", "d"), { kind_: "no_match", ended_: true });
});

test("matcher: normal mode keeps the retry of a key a group does not bind", () => {
  const matcher = matcher_for(RANGE_KEYMAP);
  matcher.feed("normal", "z");
  assert.equal(leaf_id(matcher.feed("normal", "J")), "tab.next");
  assert.equal(leaf_id(matcher.feed("tab_visual", "d")), "tab.close", "no prefix is typed, so a first key runs");
});

test("matcher: a user Space child wins over the hold", () => {
  const matcher = matcher_for(HOLD_KEYMAP);
  matcher.feed("normal", "z");
  const result = matcher.feed("normal", "<Space>");
  assert.deepEqual([leaf_id(result), result.kind_ === "match" && result.held_], ["z.space", undefined]);
});

test("matcher: a capture group takes Space as its argument and holds nothing", () => {
  const mark: TreeLeaf = { kind: "leaf", steps: [{ invocation: { id: "mark.add" }, runs_in: "content", count_rule: "ignore", capture: "key" }] };
  const tree: CompiledKeymap = { ...compile({}).compiled, modes: { normal: { kind: "branch", children: { m: capture_branch(mark) } } } as CompiledKeymap["modes"] };
  const matcher = create_matcher(tree);
  assert.equal(matcher.feed("normal", "m").kind_, "pending");
  const result = matcher.feed("normal", "<Space>");
  assert.deepEqual([result.kind_, result.kind_ === "match" && result.held_], ["match", undefined]);
});

test("matcher: a nested group under a hold returns to the held group after its leaf", () => {
  const matcher = matcher_for({ normal: { zi: { id: "zoom.in" }, zab: { id: "deep" } } });
  walk(matcher, "normal", ["z", "<Space>", "a"]);
  const deep = matcher.feed("normal", "b");
  assert.deepEqual([leaf_id(deep), deep.kind_ === "match" && deep.held_], ["deep", ["z"]]);
  assert.equal(matcher.feed("normal", "i").kind_, "match");
});

test("matcher: a mode change drops the hold, and a count does not enter one", () => {
  const matcher = matcher_for({ normal: { zi: { id: "zoom.in" } }, caret: { zi: { id: "caret.zoom" } } });
  walk(matcher, "normal", ["z", "<Space>"]);
  assert.equal(matcher.feed("caret", "i").kind_, "no_match");
  walk(matcher, "normal", ["3", "z"]);
  assert.equal(matcher.feed("normal", "<Space>").kind_, "no_match");
});

test("matcher: binds_after_ leaves a hold as it was", () => {
  const matcher = matcher_for({ normal: { zi: { id: "zoom.in" } } });
  walk(matcher, "normal", ["z", "<Space>"]);
  assert.equal(matcher.binds_after_("normal", [], "i"), true);
  assert.equal(matcher.feed("normal", "i").kind_ === "match" && true, true);
});

test("matcher: binds_after_ counts a Space that ends a hold as binding", () => {
  const matcher = matcher_for({ normal: { zi: { id: "zoom.in" } } });
  walk(matcher, "normal", ["z", "<Space>"]);
  assert.equal(matcher.binds_after_("normal", [], "<Space>"), true);
  assert.equal(matcher.binds_after_("normal", ["i"], "<Space>"), true);
});
